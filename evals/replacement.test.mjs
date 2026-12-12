import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { fixture, cli } from "./support/delivery-case.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const before = "PRIVATE_OLD amount 12 USD.";
const after = "PRIVATE_NEW amount 21 USD.";
const evidence = Buffer.from([255,0,7,10]);
function withdraw(f, entry, reasonCode = "artifact-error") {
  const {reportId,artifactId} = f.run(entry.case,"status");
  return f.run(entry.case,"withdraw",{file:f.put("withdraw.json",{closureTip:entry.tip,reportId,artifactId,
    operatorRef:sha("PRIVATE_OPERATOR"),reasonCode,evidenceRef:sha(evidence)})}).tip;
}
function receipt(f, name, lens, label, unchecked = false) {
  const r = f.run(name,"template",{lens});
  r.reader = label;
  r.findings = r.findings.map(({criterion}) => ({criterion,status:unchecked && criterion === "intake" ? "UNCHECKED" : "PASS",note:"PRIVATE_READER_NOTE"}));
  return r;
}
function close(f, name, reportId, code = 0) {
  return f.run(name,"close",{file:f.put("close.json",{operator:"Operator",reason:"PRIVATE_CLOSURE",decision:"release",reportId,acknowledgeNotes:true})},code);
}
function setup(f, prior, successor, changes) {
  const pinned = {prior:join(f.cases,prior.case),"prior-tip":prior.tip,case:join(f.cases,successor),evidence:f.put("input.bin",evidence)};
  const plan = f.put("plan.json",{changes});
  return {
    start:(overrides={},code=0) => cli("replacement","start",{...pinned,plan,...overrides},code),
    verify:(tip,overrides={},code=0) => cli("replacement","verify",{...pinned,"case-tip":tip,...overrides},code)
  };
}

test("restore a pre-existing 2.7 withdrawal and start a linked review at its retained tip", (t) => {
  const f = fixture(t);
  const tip = "9bd9e82aa536434501eb28f99a306a9abbbae38ebb46a318bec62a02555a4868";
  const file = fileURLToPath(new URL("./support/withdrawn-2.7.json",import.meta.url));
  const old = f.run("legacy","restore",{file,"expect-tip":tip});
  assert.equal(old.decision,"withdrawn");
  assert.equal(f.run("legacy","audit").events,7);
  const w = setup(f,{case:"legacy",tip},"fresh",[{criterion:"intake",before:"Fee is 12 USD.",after:"Fee is 21 USD."}]);
  assert.equal(w.start({evidence:f.put("old-evidence","Private evidence")}).withdrawalTip,tip);
  assert.equal(f.run("legacy","audit").tip,tip);
});

test("a withdrawn artifact starts a separate scoped review and two restored cases reproduce its correction proof", (t) => {
  const f = fixture(t);
  const prior = f.seal("source",before);
  prior.tip = withdraw(f,prior);
  const sourceDir = join(f.cases,"source");
  const sourceBytes = () => readdirSync(sourceDir).sort().map((n) => sha(readFileSync(join(sourceDir,n))));
  const previous = sourceBytes();
  const next = "next";
  const workflow = setup(f,prior,next,[{criterion:"intake",before,after}]);
  const wrongEvidence = f.put("wrong.bin",Buffer.from([255,0,6,10]));
  workflow.start({evidence:wrongEvidence},1);
  workflow.start({"prior-tip":"0".repeat(64)},1);
  for (const changes of [[{criterion:"other",before,after}],[{criterion:"intake",before:"USD!",after}],
    [{criterion:"intake",before:"amount",after:"12"}],[{criterion:"intake",before,after},{criterion:"intake",before,after}]]) {
    workflow.start({plan:f.put("bad-plan.json",{changes})},1);
  }
  assert.equal(existsSync(join(f.cases,next)),false);
  const opened = workflow.start();
  workflow.start({},1);
  for (const text of [before,"Something else",before+" "+after,after+" "+after]) {
    f.run(next,"version",{artifact:f.put("candidate",text)},1);
    assert.equal(f.run(next,"audit").tip,opened.tip);
  }
  f.run(next,"version",{artifact:f.put("candidate",after)});
  const handoff = f.run(next,"handoff",{lens:"all"});
  assert.equal(handoff.artifact,after);
  assert.doesNotMatch(JSON.stringify(handoff),/PRIVATE_OLD|PRIVATE_OPERATOR|PrivateReader|withdrawalTip|readerRefs|evidenceRef/);
  const bad = receipt(f,next,"all","pRIVATErEADER");
  const beforeReceipt = f.run(next,"audit").tip;
  f.run(next,"receipt",{file:f.put("response",bad)},1);
  assert.equal(f.run(next,"audit").tip,beforeReceipt);
  const unchecked = receipt(f,next,"all","FreshReader",true);
  f.run(next,"receipt",{file:f.put("response",unchecked)});
  const missingPass = [{criterion:"intake",lens:"all",status:"UNCHECKED"}];
  const notes = f.run(next,"assess",{},2);
  assert.equal(notes.report.verdict,"PASS WITH NOTES");
  assert.deepEqual(notes.releaseBlockedByReplacement,missingPass);
  const status = f.run(next,"status");
  assert.match(status.next,/replacement/);
  assert.deepEqual(status.availableDecisions,["hold"]);
  assert.deepEqual(status.releaseBlockedByReplacement,missingPass);
  assert.deepEqual(f.run(next,"preview",{},2),notes);
  assert.doesNotMatch(JSON.stringify(status),/PRIVATE_|FreshReader/);
  close(f,next,notes.reportId,1);
  assert.equal(f.run(next,"audit").tip,status.tip);
  const [{recordId}] = f.run(next,"records");
  const updated = {...unchecked,findings:unchecked.findings.map((row) => ({...row,status:"PASS"}))};
  f.run(next,"correct",{file:f.put("amend.json",{round:1,artifactId:sha(after),previousId:recordId,target:"receipt",operator:"Operator",reason:"Reader checked",replacement:updated})});
  const report = f.run(next,"assess");
  assert.equal(report.releaseBlockedByReplacement,undefined);
  assert.equal(f.run(next,"status").releaseBlockedByReplacement,undefined);
  const released = close(f,next,report.reportId);
  assert.equal(f.run(next,"ledger").replacementOf,prior.tip);
  const proof = workflow.verify(released.tip);
  assert.equal(proof.predecessor.artifactId,sha(before));
  assert.equal(proof.successor.artifactId,sha(after));
  assert.deepEqual(proof.changes,[{criterionSlot:1,beforeRef:sha(before),afterRef:sha(after)}]);
  assert.doesNotMatch(JSON.stringify(proof),/PRIVATE_|FreshReader|PrivateReader|intake/);
  assert.deepEqual(previous,sourceBytes());
  const oracle = spawnSync("python3",["-c",`import sys,hashlib,json
proof=json.load(open(sys.argv[1]))
pin=proof.pop("proofId")
assert hashlib.sha256(json.dumps(proof,separators=(',',':')).encode()).hexdigest()==pin
assert hashlib.sha256(open(sys.argv[2],'rb').read()).hexdigest()==proof['predecessor']['evidenceRef']`,f.put("proof.json",proof),join(f.root,"input.bin")]);
  assert.equal(oracle.status,0,oracle.stderr?.toString());
  workflow.verify(released.tip,{evidence:wrongEvidence},1);
  workflow.verify(released.tip,{"expect-proof":"1".repeat(64)},1);
  const unrelated = f.seal("ordinary",after,"release","FreshReader");
  workflow.verify(unrelated.tip,{case:join(f.cases,unrelated.case)},1);
  for (const [name,tip] of [["source",prior.tip],[next,released.tip]]) {
    const file = join(f.root,name+".backup");
    f.run(name,"backup",{file,"expect-tip":tip});
    f.run(name+"Copy","restore",{file,"expect-tip":tip});
  }
  const restored = workflow.verify(released.tip,{prior:join(f.cases,"sourceCopy"),case:join(f.cases,"nextCopy"),"expect-proof":proof.proofId});
  assert.deepEqual(restored,proof);
  const later = withdraw(f,{case:next,tip:released.tip});
  workflow.verify(released.tip,{},1);
  workflow.verify(later,{},1);
});

test("inherits the FULL brief and requires an independent recompute for the selected numeric change", (t) => {
  const f = fixture(t);
  const form = {tier:"FULL",paidArithmetic:false,lenses:["evidence","brief"],
    criteria:[{id:"total",rule:"Correct amount",numeric:true},{id:"date",rule:"Correct date"},{id:"name",rule:"Correct name"}]};
  const brief = "PRIVATE_BRIEF Compare to invoice.";
  f.run("old","init",{rubric:f.put("rubric",form),request:f.put("brief",brief)});
  const approve = (name,text,createNumber) => {
    f.run(name,"version",{artifact:f.put("artifact",text)});
    for (const lens of form.lenses) {
      const packet = f.run(name,"handoff",{lens});
      if (lens === "brief") assert.equal(packet.request,brief);
      else assert.equal(packet.request,undefined);
      f.run(name,"receipt",{file:f.put("reader",receipt(f,name,lens,name+lens))});
    }
    if (createNumber) {
      const tip=f.run(name,"audit").tip;
      const missingNumber = [{criterion:"total",calculation:"MISSING"}];
      assert.deepEqual(f.run(name,"status").releaseBlockedByReplacement,missingNumber);
      assert.deepEqual(f.run(name,"preview",{},2).releaseBlockedByReplacement,missingNumber);
      f.run(name,"assess",{},1);
      assert.equal(f.run(name,"audit").tip,tip);
    }
    f.run(name,"evidence",{file:f.put("computation",{criterion:"total",artifactId:sha(text),executionId:name+"Run",note:"Verified",
      inputs:"Read invoice",method:"Sum inputs",result:"Total checked",matchesArtifact:true})});
    assert.equal(f.run(name,"status").releaseBlockedByReplacement,undefined);
    return close(f,name,f.run(name,"assess").reportId).tip;
  };
  const initial = approve("old",before,false);
  const withdrawn = withdraw(f,{case:"old",tip:initial});
  const workflow = setup(f,{case:"old",tip:withdrawn},"new",[{criterion:"total",before,after}]);
  workflow.start();
  const next = approve("new",after,true);
  assert.equal(workflow.verify(next).successor.releaseTip,next);
  const ordinary = f.seal("authority",before);
  ordinary.tip=withdraw(f,ordinary,"authorization-change");
  setup(f,ordinary,"other",[{criterion:"intake",before,after}]).start({},1);
});
