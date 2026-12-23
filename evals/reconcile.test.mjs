import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const caseCLI = fileURLToPath(new URL("../scripts/case.mjs", import.meta.url));
const reconcileCLI = fileURLToPath(new URL("../scripts/reconcile.mjs", import.meta.url));
const artifact = "PRIVATE_MATERIAL: The total is 5 USD, due tomorrow.";
const request = "PRIVATE_BRIEF: Verify currency and due date.";
const rubric = {
  tier: "FULL", lenses: ["brief","evidence"], criteria: [
    { id: "PrivateSum", rule: "PRIVATE_RULE verify the amount", numeric: true },
    { id: "PrivateDue", rule: "verify due date" }, { id: "PrivateCurrency", rule: "verify currency" }
  ]
};
const tag = "a".repeat(64);
function call(cli, args, expected = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.equal(result.status, expected, args[0] + " " + result.stderr + result.stdout);
  return expected === 1 ? result.stderr : JSON.parse(result.stdout);
}

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "cold-comparison-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const names = new Map();
  // macOS folders ignore case, so "Draft" and "draft" would be the same path there.
  function path(name) {
    const key = name.toLowerCase();
    assert.equal(name, names.get(key) ?? name, "test paths differ only by case");
    names.set(key, name);
    return join(root, name);
  }
  function file(name, value) {
    writeFileSync(path(name), typeof value === "string" ? value : JSON.stringify(value));
    return path(name);
  }
  const read = (name) => JSON.parse(readFileSync(path(name)));
  function caseCall(dir, cmd, args = [], code = 0) { return call(caseCLI, [cmd,"--case",dir,...args],code); }
  function create(name, options = {}) {
    const dir = path("case-" + name);
    const r = structuredClone(rubric);
    if (options.rule) r.criteria[1].rule = options.rule;
    caseCall(dir,"init",["--rubric",file("rubric",r),"--request",file("request",options.request ?? request)]);
    function reviewRound(settings) {
      const { artifactId, round } = caseCall(dir,"version",["--artifact",file("draft",settings.artifact ?? artifact)]);
      if (settings.open) return null;
      for (const lens of r.lenses) {
        if (settings.missing && lens === "brief") continue;
        caseCall(dir,"handoff",["--lens",lens]);
        const receipt = caseCall(dir,"template",["--lens",lens]);
        receipt.reader = (settings.reader ?? name) + "Private" + lens;
        receipt.findings = receipt.findings.map(({criterion}) => ({
          criterion, status:"PASS", note:"PRIVATE_FINDING was checked"
        }));
        if (settings.fail && lens === "evidence") {
          receipt.findings[0] = { criterion:"PrivateSum",status:"FAIL",quote:"PRIVATE_MATERIAL",note:"PRIVATE_FAILURE" };
        }
        caseCall(dir,"receipt",["--file",file("receipt",receipt)]);
      }
      caseCall(dir,"evidence",["--file",file("calc",{ artifactId, criterion:"PrivateSum", executionId:"PrivateRun" + name + round,
        inputs:"PRIVATE_INPUT", method:"PRIVATE_METHOD",result:settings.result ?? "PRIVATE_RESULT",note:"PRIVATE_NOTE",matchesArtifact:true })]);
      return caseCall(dir,settings.missing ? "preview" : "assess",[],settings.fail ? 2 : 0);
    }
    if (options.prior) reviewRound({ ...options.prior, fail: true });
    const result = reviewRound(options);
    if (!result) return { dir, tip: caseCall(dir,"audit").tip };
    const { reportId } = result;
    caseCall(dir,"close",["--file",file("decision",{ reportId, operator:"PrivateOperator", reason:"PRIVATE_REASON",
      decision:options.fail || options.missing ? "hold" : "release", acknowledgeNotes:false })]);
    return { dir, tip:caseCall(dir,"audit").tip };
  }
  const sources = (a,b) => ["--left",a.dir,"--left-tip",a.tip,"--right",b.dir,"--right-tip",b.tip];
  function prepare(a,b,name,expected = 0) {
    return call(reconcileCLI,["prepare",...sources(a,b),"--out",path(name)],expected);
  }
  return { path,file,read,create,sources,prepare,caseCall };
}

test("independent sealed cases produce a portable, reproducible comparison and pinned resolution", (t) => {
  const { path,file,read,create,sources,prepare,caseCall } = fixture(t);
  const left = create("Left");
  const right = create("Right",{fail:true,result:"PRIVATE_OTHER_RESULT"});
  const scopes = sources(left,right);
  const prepared = prepare(left,right,"packet");
  assert.equal(prepared.status,"needs-review");
  const packet = read("packet");
  assert.deepEqual(prepare(left,right,"replay"),prepared);
  assert.ok(readFileSync(path("packet")).equals(readFileSync(path("replay"))));
  assert.equal(statSync(path("packet")).mode & 0o777,0o600);
  assert.equal(packet.rows.find((r) => r.id === "evidence.1").left,"PASS");
  assert.equal(packet.rows.find((r) => r.id === "evidence.1").right,"FAIL");
  assert.deepEqual(packet.rows.find((r) => r.id === "numeric.1").issues,["different-result-text"]);
  assert.doesNotMatch(JSON.stringify(packet), /PRIVATE_|Private|cold-comparison-/);
  const idArgs = ["--expect-id",prepared.packetId];
  const decision = call(reconcileCLI,["worksheet","--packet",path("packet"),...idArgs]);
  const resolveArgs = ["resolve",...scopes,"--packet",path("packet"),...idArgs];
  decision.operatorRef = tag;
  decision.disposition = "reviewed";
  const adjudicate = (doc,dest,expected) => call(reconcileCLI,[...resolveArgs,"--decision",file("input",doc),"--out",path(dest)],expected);
  adjudicate(decision,"deferred",1);
  decision.items = decision.items.map((item) => ({...item,action:"independent-check",evidenceRef:tag}));
  adjudicate({...decision,items:[...decision.items.slice(1),decision.items.at(-1)]},"dupe",1);
  adjudicate({...decision,packetId:tag},"wrong",1);
  adjudicate({...decision,comment:"PRIVATE_FINDING"},"extra",1);
  const result = adjudicate(decision,"resolved",0);
  assert.equal(result.disposition,"reviewed");
  assert.doesNotMatch(JSON.stringify(read("resolved")), /PRIVATE_|Private|cold-comparison-/);
  const verify = (sourceArgs,filename,id,code = 0) => call(reconcileCLI,["verify",...sourceArgs,"--file",path(filename),"--expect-id",id],code);
  assert.ok(verify(scopes,"packet",prepared.packetId).verified);
  assert.ok(verify(scopes,"resolved",result.resolutionId).verified);
  verify(scopes,"resolved",tag,1);
  const altered = read("resolved");
  altered.decision.items[0].evidenceRef = "b".repeat(64);
  file("modified",altered);
  verify(scopes,"modified",result.resolutionId,1);
  file("otherpacket",{...packet,rows:[]});
  call(reconcileCLI,["worksheet","--packet",path("otherpacket"),...idArgs],1);
  adjudicate(decision,"resolved",1);
  call(reconcileCLI,["prepare",...scopes,"--out",join(left.dir,"mistake")],1);
  assert.equal(caseCall(left.dir,"audit").tip,left.tip);
  assert.equal(caseCall(right.dir,"audit").tip,right.tip);
  caseCall(left.dir,"backup",["--file",path("backup")]);
  const restored = { dir:path("restored"),tip:left.tip };
  caseCall(restored.dir,"restore",["--file",path("backup"),"--expect-tip",left.tip]);
  assert.ok(verify(sources(restored,right),"resolved",result.resolutionId).verified);
  assert.ok(prepare(left,restored,"copy",2).reasons.includes("shared-lineage"));
});

test("scope differences and shared labels yield no rows, and incomplete reviews stay visible", (t) => {
  const { create,prepare,read,path,sources } = fixture(t);
  const left = create("First");
  for (const [name,options,reason] of [
    ["Draft",{artifact:artifact+" amended"},"different-artifacts"],
    ["Rubric",{rule:"Check private holiday dates"},"different-rubrics"],
    ["Brief",{request:request+" updated"},"different-briefs"],
    ["Alias",{reader:"fIrSt"},"shared-reader-label"]
  ]) {
    const right = create(name,options);
    const out = name+"-packet";
    const summary = prepare(left,right,out,2);
    assert.equal(summary.status,"not-comparable");
    assert.ok(summary.reasons.includes(reason));
    assert.deepEqual(read(out).rows,[]);
    call(reconcileCLI,["worksheet","--packet",path(out),"--expect-id",summary.packetId],1);
  }
  const open = create("Open",{open:true});
  prepare(left,open,"open-packet",1);
  prepare({...left,tip:tag},open,"wrong-tip",1);
  const aligned = create("Aligned");
  assert.equal(prepare(left,aligned,"aligned-packet").status,"aligned");
  const held = create("Held",{missing:true});
  const heldSummary = prepare(left,held,"held-packet");
  assert.equal(heldSummary.status,"needs-review");
  assert.equal(read("held-packet").rows.find((r) => r.id === "brief.1").right,"MISSING");
  const form = call(reconcileCLI,["worksheet","--packet",path("held-packet"),"--expect-id",heldSummary.packetId]);
  assert.ok(form.items.some((r) => r.row === "brief.1" && r.action === "defer"));
  const heldDecision = {...form,operatorRef:tag};
  writeFileSync(path("held-form"), JSON.stringify(heldDecision));
  const decision = call(reconcileCLI,["resolve",...sources(left,held),"--packet",path("held-packet"),"--expect-id",heldSummary.packetId,
    "--decision",path("held-form"),"--out",path("held-record")]);
  assert.equal(decision.disposition,"hold");
});


test("earlier reader labels and regression scope are checked across the full case history", (t) => {
  const { create,prepare,read } = fixture(t);
  const baseline = artifact + " prior";
  const a = create("Alpha",{ prior:{artifact:baseline,reader:"FirstReviewer"} });
  const b = create("Beta",{ prior:{artifact:baseline,reader:"OtherReviewer"} });
  assert.equal(prepare(a,b,"comparable").status,"aligned");
  const overlap = create("Shared",{reader:"firstreviewer",prior:{artifact:baseline,reader:"FreshOriginal"}});
  assert.ok(prepare(a,overlap,"overlap",2).reasons.includes("shared-reader-label"));
  const different = create("Delta",{prior:{artifact:baseline+" draft",reader:"DeltaFirst"}});
  assert.ok(prepare(a,different,"history",2).reasons.includes("different-review-history"));
  assert.deepEqual(read("history").rows,[]);
});
