import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { append, loadCase } from "../scripts/case-store.mjs";
import { inspect, publish, sources } from "../scripts/delivery-model.mjs";
import { cli, fixture } from "./support/delivery-case.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
function decision(f, entry) {
  const {reportId,artifactId} = f.run(entry.case,"status");
  return {closureTip:entry.tip,reportId,artifactId,reasonCode:"artifact-error",
    operatorRef:sha("PRIVATE_OPERATOR_RECORD"),evidenceRef:sha("PRIVATE_EVIDENCE")};
}

test("withdraw a sealed release, stop its delivery and apply its pinned notice to a legacy backup", (t) => {
  const f = fixture(t);
  const text = "PRIVATE_APPROVED Draft with a newly discovered defect.";
  const a = f.seal("draft",text);
  const b = f.seal("second",text,"release","OtherReader");
  const impacted = join(f.cases,a.case);
  for (const entry of [a,b]) writeFileSync(join(f.files,entry.name),text);
  f.descriptor([a,b]);
  const {planId} = f.check();
  const archive = join(f.root,"prior.tar");
  const {archiveId} = f.pack(planId,archive);
  const original = f.run(a.case,"inspect",{round:"1"});
  const before = new Map(readdirSync(impacted).map((name) => [name,readFileSync(join(impacted,name))]));
  const saved = join(f.root,"backup.json");
  f.run(a.case,"backup",{file:saved,"expect-tip":a.tip});
  const earlier = sources(join(f.root,"manifest.json"),f.cases);
  assert.equal(inspect(earlier,f.files).status,"ready");
  const input = decision(f,a);
  const submit = (data,code) => f.run(a.case,"withdraw",{file:f.put("decision",data)},code);
  for (const invalid of [{closureTip:b.tip},{reportId:"0".repeat(64)},{artifactId:"0".repeat(64)},
    {evidenceRef:"private details"},{operatorRef:1},{reasonCode:"unknown"},{unexpected:"field"}]) {
    submit({...input,...invalid},1);
  }
  assert.equal(f.run(a.case,"audit").tip,a.tip);
  const withdrawn = submit(input);
  const newTip = withdrawn.tip;
  assert.equal(withdrawn.decision,"withdrawn");
  assert.notEqual(newTip,a.tip);
  assert.deepEqual(submit(input),withdrawn);
  submit({...input,reasonCode:"review-error"},1);
  f.run(a.case,"close",{file:f.put("close-again",original.closure)},1);
  assert.equal(f.run(a.case,"audit").events,before.size + 1);
  const after = f.run(a.case,"inspect",{round:"1"});
  const {withdrawal,...history} = after;
  assert.deepEqual(history,original);
  assert.deepEqual(withdrawal,{...input,withdrawalTip:newTip});
  assert.deepEqual(f.run(a.case,"preview",{},2).report,original.report);
  assert.equal(f.run(a.case,"assess",{},2).withdrawalTip,newTip);
  const {decision:effective,originalDecision,reportId,reasonCode} = f.run(a.case,"ledger");
  assert.deepEqual([effective,originalDecision,reportId,reasonCode],["withdrawn","release",input.reportId,input.reasonCode]);
  for (const [name,bytes] of before) assert.deepEqual(readFileSync(join(impacted,name)),bytes);
  const output = join(f.root,"should-not-exist.tar");
  assert.throws(() => publish(earlier,f.files,output),/changed before archive publication/);
  assert.equal(readdirSync(f.root).some((n) => n.startsWith(".pending-")),false);
  for (const [tip,why] of [[a.tip,"source-tip-mismatch"],[newTip,"source-withdrawn"]]) {
    f.descriptor([{...a,tip},b]);
    assert.deepEqual(f.check(2).slots.map((s) => s.status),[why,"matched"]);
    assert.equal(f.pack(planId,output,2).slots[0].status,why);
    assert.equal(f.verify(planId,archiveId,archive,2).slots[0].status,why);
    const rebuild = f.delivery("rebuild", {"expect-plan":planId,"expect-archive":archiveId,out:output},2);
    assert.equal(rebuild.slots[0].status,why);
    assert.equal(existsSync(output),false);
  }
  const notice = f.run(a.case,"withdrawal-notice",{"expect-tip":newTip});
  const noticePath = f.put("notice.json",notice);
  assert.doesNotMatch(JSON.stringify(notice), /PRIVATE|PrivateReader|PrivateOperator|draft\.md/);
  const python = spawnSync("python3",["-c",`import hashlib,json,sys,tarfile
e=json.load(open(sys.argv[1]))['event']
pin=e.pop('digest')
assert pin==hashlib.sha256(json.dumps(e,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
with tarfile.open(sys.argv[2], 'r:') as tar:
    assert [m.name for m in tar]==['draft.md','second.md']`,noticePath,archive],{encoding:"utf8"});
  assert.ifError(python.error); assert.equal(python.status,0,python.stderr);
  const replica = "recovered";
  f.run(replica,"restore",{file:saved,"expect-tip":a.tip});
  f.descriptor([{...a,case:replica},b]);
  assert.equal(f.verify(planId,archiveId,archive).status,"verified");
  const apply = (name,file,pin,code) => f.run(name,"apply-withdrawal",{file,"expect-withdrawal":pin},code);
  apply(b.case,noticePath,newTip,1);
  apply(replica,noticePath,a.tip,1);
  const damaged = structuredClone(notice);
  damaged.event.data.reasonCode = "review-error";
  apply(replica,f.put("wrong.json",damaged),newTip,1);
  const {digest, ...fields} = notice.event;
  const moved = {...notice, event:{digest, ...fields}};
  apply(replica,f.put("reordered.json",moved),newTip,1);
  assert.equal(f.run(replica,"audit").tip,a.tip);
  assert.equal(f.run(b.case,"audit").tip,b.tip);
  assert.deepEqual(apply(replica,noticePath,newTip),withdrawn);
  assert.deepEqual(apply(replica,noticePath,newTip),withdrawn);
  apply(replica,f.put("wrong.json",damaged),newTip,1);
  const lastFile = [...readdirSync(impacted)].sort().at(-1);
  assert.deepEqual(readFileSync(join(f.cases,replica,lastFile)),readFileSync(join(impacted,lastFile)));
  const withdrawnBackup = join(f.root,"withdrawn.json");
  f.run(replica,"backup",{file:withdrawnBackup});
  assert.deepEqual(f.run("fresh","restore",{file:withdrawnBackup,"expect-tip":newTip}),withdrawn);
  f.descriptor([{...a,tip:newTip,case:"fresh"},b]);
  assert.equal(f.check(2).slots[0].status,"source-withdrawn");

  const compare = (rightTip,name) => {
    const out=join(f.root,name);
    cli("reconcile","prepare",{left:impacted,"left-tip":newTip,right:join(f.cases,b.case),"right-tip":rightTip,out});
    return JSON.parse(readFileSync(out));
  };
  const compareRow = (packet) => packet.rows.find((r) => r.id === "decision");
  assert.deepEqual(compareRow(compare(b.tip,"one.json")),{id:"decision",left:"withdrawn",right:"release",issues:["different-outcomes","adverse"]});
  const peer = f.run(b.case,"withdraw",{file:f.put("peer-decision",decision(f,b))});
  const both = compare(peer.tip,"both.json");
  assert.equal(both.status,"needs-review");
  assert.deepEqual(compareRow(both).issues,["adverse"]);
});

test("only a current release can be withdrawn, even when it has used all 256 ordinary events", (t) => {
  const f = fixture(t);
  const hold = f.seal("held","Text","hold");
  f.run(hold.case,"withdraw",{file:f.put("decision",decision(f,hold))},1);
  const open = f.seal("full","Text","open");
  f.run(open.case,"withdraw",{file:f.put("decision",decision(f,open))},1);
  f.run(open.case,"handoff",{lens:"all"});
  const receipt = f.run(open.case,"template",{lens:"all"});
  receipt.reader = "Reader";
  receipt.findings = receipt.findings.map(({criterion}) => ({criterion,status:"PASS",note:"Checked"}));
  f.run(open.case,"receipt",{file:f.put("reader",receipt)});
  const {reportId} = f.run(open.case,"assess");
  const dir = join(f.cases,open.case);
  const snapshot = loadCase(dir);
  for (let i=0; i<125; i++) {
    append(dir,snapshot,"finding-request",{lens:"all",criterion:"intake",nonce:i.toString(16).padStart(32,"0")});
    append(dir,snapshot,"finding-decide",{requestId:snapshot.tip,decision:"dismiss",operator:"Operator",reason:"Resolved"});
  }
  const {tip} = f.run(open.case,"close",{file:f.put("closure",{reportId,decision:"release",operator:"Operator",reason:"Ready",acknowledgeNotes:false})});
  assert.equal(f.run(open.case,"audit").events,256);
  const terminal = f.run(open.case,"withdraw",{file:f.put("decision",decision(f,{...open,tip}))});
  assert.equal(f.run(open.case,"audit").events,257);
  const file = join(f.root,"max-backup.json");
  f.run(open.case,"backup",{file});
  assert.deepEqual(f.run("restored","restore",{file,"expect-tip":terminal.tip}),terminal);
  const checkpoint = cli("recovery","checkpoint",{case:dir});
  const options = {replica:[dir,join(f.cases,"restored")],genesis:checkpoint.genesis,tip:terminal.tip,events:"257"};
  const {planId} = cli("recovery","scan",options);
  const assembled = join(f.root,"assembled-257.json");
  cli("recovery","assemble",{...options,"expect-plan":planId,"expect-backup":checkpoint.backupId,out:assembled});
  assert.deepEqual(readFileSync(assembled),readFileSync(file));
});

test("prepare a withdrawal from original record bytes without changing release status", (t) => {
  const f = fixture(t);
  const entry = f.seal("draft","Approved wording.");
  const evidence = Buffer.from([0,255,42,13,10]);
  const options = {"expect-tip":entry.tip, "operator-record":f.put("operator","PRIVATE_OPERATOR_RECORD"),
    "evidence-record":f.put("evidence",evidence), "reason-code":"artifact-error"};
  const before = f.run(entry.case,"audit");
  const prepare = (args,code) => f.run(entry.case,"withdraw-template",args,code);
  const form = prepare(options);
  assert.deepEqual(form,{...decision(f,entry),evidenceRef:sha(evidence)});
  for (const wrong of [{"expect-tip":"0".repeat(64)},{"reason-code":"unknown"},{"operator-record":f.put("empty","")}]) {
    prepare({...options,...wrong},1);
  }
  const { "expect-tip": tip, ...unpinned } = options;
  prepare(unpinned,1);
  assert.deepEqual(f.run(entry.case,"audit"),before);
  const recorded = f.run(entry.case,"withdraw",{"expect-tip":tip,file:f.put("decision",form)});
  assert.equal(recorded.decision,"withdrawn");
  prepare({...options,"expect-tip":recorded.tip},1);
  assert.equal(f.run(entry.case,"audit").tip,recorded.tip);
});
