import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const executable = fileURLToPath(new URL("../scripts/case.mjs", import.meta.url));
const draft = "The total is 12 USD. Payment is due Thursday.";
const brief = "PRIVATE_BRIEF Compare the deadline to the request.";
const criteria = [
  {id:"total", rule:"The total uses the correct currency."},
  {id:"dates", rule:"PRIVATE_OTHER_RULE Dates match the calendar."},
  {id:"scope", rule:"PRIVATE_SCOPE_RULE The parties agree."}
];
function call(dir, verb, args = [], code = 0) {
  const result = spawnSync(process.execPath, [executable, verb, "--case", dir, ...args], {encoding:"utf8", timeout: 20000});
  assert.ifError(result.error);
  assert.equal(result.status, code, verb + "\n" + result.stderr + result.stdout);
  return code === 1 ? result.stderr : JSON.parse(result.stdout);
}

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "cold-finding-recheck-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  function file(name, data) {
    const path = join(root, name);
    writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
    return path;
  }
  function access(dir) {
    const run = (verb, args, code) => call(dir, verb, args, code);
    const submit = (verb, data, code) => run(verb, ["--file", file("input.json", data)], code);
    const request = (lens, criterion, code) => run("finding-request", ["--lens", lens, "--criterion", criterion], code);
    const reply = (req, reader, finding, code) => submit("finding-submit", {requestId:req.requestId, reader, finding}, code);
    const decide = (req, decision, code) => submit("finding-decide", {
      requestId:req.requestId, decision, operator:"PrivateOperator", reason:"PRIVATE_DECISION_REASON"
    }, code);
    const close = (reportId, decision, code) => submit("close", {
      reportId, decision, operator:"PrivateOperator", reason:"PRIVATE_CLOSE_REASON", acknowledgeNotes:false
    }, code);
    const inspect = () => run("inspect", ["--round", "1"]);
    return {dir, run, request, submit, reply, decide, close, inspect};
  }
  function open(name, full = false) {
    const c = access(join(root, name));
    const rubric = {tier:full ? "FULL" : "LITE", lenses:full ? ["evidence","brief"] : ["all"], criteria};
    const options = ["--rubric", file("rubric", rubric)];
    if (full) options.push("--request", file("brief", brief));
    c.run("init", options);
    c.run("version", ["--artifact", file("draft", draft)]);
    for (const lens of rubric.lenses) {
      c.run("handoff", ["--lens", lens]);
      const receipt = c.run("template", ["--lens", lens]);
      receipt.reader = "PrivateOriginal" + lens;
      receipt.findings = receipt.findings.map(({criterion}) => ({criterion, status:"PASS", note:"PRIVATE_ORIGINAL_NOTE"}));
      c.submit("receipt", receipt);
    }
    const initial = c.run("assess");
    assert.equal(initial.report.verdict, "CLEAN");
    return {...c, initial};
  }
  return {root, file, open, access};
}

test("a blind request binds a case and finding; only a valid reply from the original reader accepted by the operator changes the assessment", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("primary");
  const separate = ctx.open("independent");
  const request = c.request("all", "total");
  assert.equal(request.artifact, draft);
  assert.deepEqual(request.criterion, {...criteria[0], numeric:false});
  assert.match(request.requestId, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(request), /PRIVATE_|PrivateOriginal|PrivateOperator|previousId|findings|verdict|reportId/);
  const opened = c.run("audit");
  assert.deepEqual(c.request("all","total"), request);
  assert.deepEqual(c.run("audit"), opened);
  assert.deepEqual(c.run("status").availableDecisions, ["hold"]);
  assert.match(c.run("status").next, /reader/);
  const pending = c.run("status").pendingRechecks;
  assert.equal(pending.find((p) => p.requestId === request.requestId).phase, "awaiting-reader");
  c.close(c.initial.reportId, "release", 1);
  const otherRequest = separate.request("all", "total");
  assert.notEqual(otherRequest.requestId, request.requestId);
  const changed = {criterion:"total", status:"FAIL", quote:"12 USD", note:"PRIVATE_FRESH_FINDING"};
  separate.reply(request, "PrivateOriginalall", changed, 1);
  c.reply(otherRequest, "PrivateOriginalall", changed, 1);
  c.reply(request, "UnassignedReader", changed, 1);
  c.reply(request, "privateoriginalALL", changed, 1);
  c.reply(request, "PrivateOriginalall", {...changed, criterion:"dates"}, 1);
  c.reply(request, "PrivateOriginalall", {...changed,quote:"not present in the draft"}, 1);
  assert.deepEqual(c.run("audit"), opened);

  c.reply(request, "PrivateOriginalall", changed);
  assert.equal(c.run("status").pendingRechecks[0].phase, "awaiting-operator");
  for (const verb of ["preview", "assess"]) {
    const preview = c.run(verb, [], 2);
    assert.equal(preview.releaseBlockedByRechecks, 1);
    assert.equal(preview.reportId, c.initial.reportId);
    assert.deepEqual(preview.report, c.initial.report);
  }
  c.close(c.initial.reportId, "release", 1);
  const submitted = c.run("audit");
  const backup = join(ctx.root, "pending-backup.json");
  c.run("backup", ["--file", backup]);
  const restored = ctx.access(join(ctx.root, "recovered"));
  restored.run("restore", ["--file", backup, "--expect-tip", submitted.tip]);
  assert.deepEqual(restored.run("audit"), submitted);
  assert.deepEqual(restored.inspect(), c.inspect());
  assert.match(restored.run("status").next, /decide/);

  const beforeFindings = c.inspect().receipts[0].findings;
  restored.decide(request, "accept");
  const after = restored.inspect();
  assert.equal(after.report, null);
  assert.deepEqual(after.receipts[0].findings, [changed, ...beforeFindings.slice(1)]);
  assert.deepEqual(after.rechecks[0].original, beforeFindings[0]);
  assert.equal(after.rechecks[0].reply.reader, "PrivateOriginalall");
  assert.equal(after.rechecks[0].decision.decision, "accept");
  assert.equal(after.rechecks[0].decision.operator, "PrivateOperator");
  assert.deepEqual(c.run("audit"), submitted);
  const revised = restored.run("assess", [], 2);
  assert.notEqual(revised.reportId, c.initial.reportId);
  assert.equal(revised.report.verdict, "BLOCKED");
  restored.close(c.initial.reportId, "release", 1);
  restored.close(revised.reportId, "release", 1);
  restored.close(revised.reportId, "hold");
  const closed = restored.run("audit");
  restored.request("all", "scope", 1);
  restored.reply(request, "LateReader", changed, 1);
  assert.deepEqual(restored.run("audit"), closed);
  assert.doesNotMatch(JSON.stringify(restored.run("ledger")), /PrivateOriginal|PrivateOperator|PRIVATE_|FreshReader|12 USD/);
});

test("brief-only disclosure, confirmation, dismissal and sealing preserve finalized source evidence", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("full", true);
  const b = c.request("brief", "brief");
  assert.equal(b.request, brief);
  assert.equal(b.artifact, draft);
  assert.deepEqual(b.criterion, {id:"brief"});
  assert.doesNotMatch(JSON.stringify(b), /PRIVATE_OTHER_RULE|PRIVATE_SCOPE_RULE|correct currency|PRIVATE_ORIGINAL_NOTE|PrivateOriginal/);
  c.reply(b, "PrivateOriginalbrief", {criterion:"brief",status:"PASS",note:"PRIVATE_ORIGINAL_NOTE"});
  c.decide(b, "accept");
  assert.deepEqual(c.run("preview"), c.initial);
  const other = c.request("evidence", "total");
  assert.doesNotMatch(JSON.stringify(other), /PRIVATE_BRIEF|PRIVATE_OTHER_RULE|PRIVATE_SCOPE_RULE|PRIVATE_ORIGINAL_NOTE|FreshBrief/);
  c.reply(other, "PrivateOriginalevidence", {criterion:"total",status:"FAIL",quote:"12 USD",note:"PRIVATE_NEW"});
  c.decide(other, "dismiss");
  assert.deepEqual(c.run("preview"), c.initial);
  assert.equal(c.inspect().receipts.find((r) => r.lens === "evidence").findings[0].status, "PASS");
  c.close(c.initial.reportId, "release");
  const sealed = c.run("audit");
  c.request("brief","brief",1);
  assert.deepEqual(c.run("audit"), sealed);

  const held = ctx.open("open-hold");
  const outstanding = held.request("all", "total");
  held.close(held.initial.reportId, "hold");
  const heldTip = held.run("audit");
  const sealedRequest = held.run("status").pendingRechecks[0];
  assert.equal(sealedRequest.phase, "sealed");
  assert.equal(sealedRequest.hasReply, false);
  held.reply(outstanding,"FreshReader",{criterion:"total",status:"PASS",note:"fresh"},1);
  held.decide(outstanding,"dismiss",1);
  assert.deepEqual(held.run("audit"), heldTip);
});

test("stale pending rechecks cannot overwrite a newer receipt revision", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("stale");
  const first = c.request("all", "total");
  const sibling = c.request("all", "dates");
  const unanswered = c.request("all", "scope");
  c.reply(first,"PrivateOriginalall",{criterion:"total",status:"FAIL",quote:"12 USD",note:"private problem"});
  c.reply(sibling,"PrivateOriginalall",{criterion:"dates",status:"FAIL",quote:"Thursday",note:"private calendar"});
  c.decide(first,"accept");
  const snapshot = c.run("audit");
  const backup = join(ctx.root, "stale-backup.json");
  c.run("backup", ["--file", backup]);
  const restored = ctx.access(join(ctx.root, "stale-restored"));
  restored.run("restore", ["--file", backup, "--expect-tip", snapshot.tip]);
  const status = restored.run("status");
  assert.deepEqual(status, c.run("status"));
  assert.match(status.next, /dismiss/);
  assert.deepEqual(status.pendingRechecks.map(({requestId, phase, stale, hasReply}) =>
    [requestId, phase, stale, hasReply]), [
    [sibling.requestId, "stale", true, true],
    [unanswered.requestId, "stale", true, false]
  ]);
  restored.reply(unanswered,"PrivateOriginalall",{criterion:"scope",status:"PASS",note:"checked"},1);
  restored.decide(sibling,"accept",1);
  assert.deepEqual(restored.run("audit"), snapshot);
  restored.close(restored.run("preview",[],2).reportId, "hold");
  assert.deepEqual(restored.run("status").pendingRechecks.map((r) => r.phase), ["sealed", "sealed"]);
  c.decide(sibling,"accept",1);
  assert.deepEqual(c.run("audit"), snapshot);
  c.decide(sibling,"dismiss");
  c.decide(unanswered,"dismiss");
  const next = c.request("all", "dates");
  assert.notEqual(next.requestId, sibling.requestId);
  c.reply(sibling,"PrivateOriginalall",{criterion:"dates",status:"PASS",note:"fresh"},1);
  c.reply(next,"PrivateOriginalall",{criterion:"dates",status:"PASS",note:"fresh"});
  c.decide(next,"accept");
  assert.equal(c.run("assess",[],2).report.failures.length, 1);
});
