import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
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
  const root = mkdtempSync(join(realpathSync(tmpdir()), "cold-finding-recheck-"));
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
  const unchanged = c.submit("finding-preview", {requestId:b.requestId, decision:"accept", operator:"Op", reason:"Confirmed"});
  assert.equal(unchanged.wouldChangeReceipt, false);
  assert.equal(unchanged.wouldReopenAssessment, false);
  assert.deepEqual(unchanged.wouldMakeStale, []);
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

test("retrieving a pending packet by request ID cannot start or redirect a recheck", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("retry");
  const original = c.request("all", "total");
  const retrieve = (id, ...args) =>
    ["--lens", "all", "--criterion", "total", "--expect-request", id, ...args];
  const refuse = (args) => {
    const audit = c.run("audit");
    const result = spawnSync(process.execPath, [executable, "finding-request", "--case", c.dir, ...args],
      { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(!result.stderr.includes(draft) && !result.stderr.includes(original.requestId));
    assert.deepEqual(c.run("audit"), audit);
  };
  c.decide(original, "dismiss");
  const reviewed = c.run("audit");
  refuse(retrieve(original.requestId, "--expect-tip", reviewed.tip));
  assert.ok(c.run("status").availableDecisions.includes("release"));

  const current = c.request("all", "total");
  const sibling = c.request("all", "dates");
  const pending = c.run("audit");
  assert.deepEqual(c.run("finding-request", retrieve(current.requestId, "--expect-tip", pending.tip)), current);
  assert.deepEqual(c.run("audit"), pending);
  refuse(retrieve(original.requestId));
  refuse(retrieve(sibling.requestId));
  refuse(retrieve(""));
  refuse(retrieve(current.requestId, "--expect-request", current.requestId));
  refuse(retrieve(current.requestId, "--expect-tip", reviewed.tip));

  c.reply(current, "PrivateOriginalall", {criterion:"total", status:"PASS", note:"Checked again"});
  refuse(retrieve(current.requestId));
  assert.deepEqual(c.request("all", "total"), current);
  c.decide(current, "accept");
  refuse(retrieve(current.requestId));
  refuse(["--lens", "all", "--criterion", "dates", "--expect-request", sibling.requestId]);
});

test("a reader can pin the reissued finding request for the same draft", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("reissued", true);
  const first = c.request("brief", "brief");
  c.decide(first, "dismiss");
  const current = c.request("brief", "brief");
  const id = c.run("status").pendingRechecks[0].requestId;
  assert.notEqual(id, first.requestId);
  assert.deepEqual({ ...first, requestId: id }, current);
  const audit = c.run("audit");
  const standalone = join(ctx.root, "review.mjs");
  copyFileSync(fileURLToPath(new URL("../scripts/review.mjs", import.meta.url)), standalone);
  function read(command, packet, ...flags) {
    const args = [standalone, command, "--file", ctx.file("request", packet), ...flags];
    if (command === "check-finding-reply") {
      args.push("--reply", ctx.file("reply", { requestId: packet.requestId, reader: "PrivateOriginalbrief",
        finding: { criterion: "brief", status: "PASS" } }));
    }
    return spawnSync(process.execPath, args, { cwd: ctx.root, encoding: "utf8" });
  }
  for (const command of ["finding-reply-template", "check-finding-reply"]) {
    const pin = ["--expect-request", id];
    const pinned = read(command, current, ...pin);
    assert.equal(pinned.status, 0, pinned.stderr);
    assert.equal(pinned.stdout, read(command, current).stdout);
    assert.equal(read(command, first).status, 0);
    for (const invalid of [[first, ...pin], [current, ...pin, ...pin], [current, "--expect-request", ""]]) {
      const result = read(command, ...invalid);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.ok(!result.stderr.includes(id) && !result.stderr.includes(first.requestId));
    }
  }
  assert.deepEqual(c.run("audit"), audit);
});

test("a reader checks a completed finding reply offline before the operator records it", (t) => {
  const ctx = sandbox(t);
  const standalone = join(ctx.root, "review.mjs");
  copyFileSync(fileURLToPath(new URL("../scripts/review.mjs", import.meta.url)), standalone);
  const check = (packet, data, code = 0) => {
    const args = [standalone, "check-finding-reply", "--file", ctx.file("packet.json", packet),
      "--reply", ctx.file("reply.json", "\ufeff" + JSON.stringify(data))];
    const result = spawnSync(process.execPath, args, {encoding:"utf8", cwd:ctx.root, timeout:20000});
    assert.ifError(result.error);
    assert.equal(result.status, code, result.stderr);
    if (code) {
      assert.equal(result.stdout, "");
      return result.stderr;
    }
    assert.deepEqual(JSON.parse(result.stdout), {checked:true});
  };
  const c = ctx.open("reader-check", true);
  const req = c.request("evidence", "total");
  const briefReq = c.request("brief", "brief");
  const audit = c.run("audit");
  const finding = {criterion:"total", status:"FAIL", quote:"12 USD", note:"Check the amount."};
  const reply = {requestId:req.requestId, reader:"PrivateOriginalevidence", finding};
  check(req, reply);
  for (const invalid of [
    {...reply, requestId:briefReq.requestId}, {...reply, reader:""}, {...reply, extra:true},
    ...[{criterion:"dates"}, {quote:undefined}, {quote:"13 USD"}, {note:" "}, {status:"PASS"},
      {status:"UNCHECKED", quote:undefined, note:undefined}].map((changes) => ({...reply, finding:{...finding, ...changes}}))
  ]) {
    check(req, invalid, 1);
    c.submit("finding-submit", invalid, 1);
  }
  assert.match(check({...req, artifact:draft + " edited"}, reply, 1), /draft differs/);
  const pass = {...reply, finding:{criterion:"total", status:"PASS"}};
  const numeric = {...req, criterion:{...req.criterion, numeric:true}};
  assert.match(check(numeric, pass, 1), /require a note/);
  check(numeric, {...pass, finding:{...pass.finding, note:"Recomputed the total."}});
  check(req, pass);
  check(briefReq, {requestId:briefReq.requestId, reader:"PrivateOriginalbrief", finding:{criterion:"brief", status:"PASS"}});
  assert.deepEqual(c.run("audit"), audit);
  c.submit("finding-submit", reply);
  assert.equal(c.run("status").pendingRechecks.find((r) => r.requestId === req.requestId).phase, "awaiting-operator");
});

test("a reader prepares a finding reply from the delivered packet alone", (t) => {
  const ctx = sandbox(t);
  const standalone = join(ctx.root, "review.mjs");
  copyFileSync(fileURLToPath(new URL("../scripts/review.mjs", import.meta.url)), standalone);
  const form = (packet, code = 0) => {
    const file = ctx.file("request.json", "\ufeff" + JSON.stringify(packet));
    const result = spawnSync(process.execPath, [standalone, "finding-reply-template", "--file", file],
      {encoding:"utf8", cwd:ctx.root, timeout:20000});
    assert.ifError(result.error);
    assert.equal(result.status, code, result.stderr);
    if (code) return assert.equal(result.stdout, "");
    return JSON.parse(result.stdout);
  };

  const c = ctx.open("reader", true);
  for (const [lens, criterion] of [["brief", "brief"], ["evidence", "total"]]) {
    const earlier = c.request(lens, criterion);
    c.decide(earlier, "dismiss");
    const packet = c.request(lens, criterion);
    const before = c.run("audit");
    const blank = form(packet);
    assert.deepEqual(blank, {requestId:packet.requestId, reader:"", finding:{criterion, status:null, note:""}});
    assert.notEqual(blank.requestId, earlier.requestId);
    form({...packet, artifact:"A different version."}, 1);
    form({...packet, requestId:""}, 1);
    form({...packet, criterion:{}}, 1);
    if (lens === "brief") form({...packet, request:""}, 1);
    c.submit("finding-submit", blank, 1);
    assert.deepEqual(c.run("audit"), before);

    blank.reader = "PrivateOriginal" + lens;
    Object.assign(blank.finding, {status:"PASS", note:"PRIVATE_ORIGINAL_NOTE"});
    c.submit("finding-submit", blank);
    c.decide(packet, "accept");
  }
  assert.deepEqual(c.run("preview"), c.initial);
});

test("a finding decision follows the reviewed reply across restores of the same request", (t) => {
  const ctx = sandbox(t);
  const original = ctx.open("reviewed");
  const request = original.request("all", "total");
  const args = ["--lens", "all", "--criterion", "total"];
  const form = (c) => c.run("finding-decision-template", args);
  const copy = (source, name) => {
    const file = join(ctx.root, name + ".json");
    source.run("backup", ["--file", file]);
    const restored = ctx.access(join(ctx.root, name));
    restored.run("restore", ["--file", file, "--expect-tip", source.run("audit").tip]);
    return restored;
  };
  const other = copy(original, "diverged");
  const waiting = form(original);
  original.reply(request, "PrivateOriginalall", {criterion:"total", status:"FAIL", quote:"12 USD", note:"Check total"});
  other.reply(request, "PrivateOriginalall", {criterion:"total", status:"PASS", note:"Checked"});
  const reviewed = original.run("audit");
  const template = form(original);
  assert.deepEqual(template, {requestId:request.requestId, caseTip:reviewed.tip, operator:"", reason:"", decision:null});
  assert.notEqual(template.caseTip, form(other).caseTip);
  assert.deepEqual(original.run("audit"), reviewed);

  const decision = {...template, operator:"Op", reason:"Checked the reply", decision:"accept"};
  const submit = (c, input, code = 0, bind = true) => c.run("finding-decide",
    ["--file", ctx.file("decision", input), ...(bind ? ["--bind-case"] : [])], code);
  const before = other.run("audit");
  assert.match(submit(other, decision, 1, false), /case tip/);
  assert.deepEqual(other.run("audit"), before);
  const {caseTip, ...legacy} = decision;
  assert.match(submit(original, legacy, 1), /caseTip/);
  assert.match(submit(original, {...decision, caseTip:waiting.caseTip}, 1), /case tip/);
  assert.deepEqual(original.run("audit"), reviewed);

  const exact = copy(original, "exact");
  submit(exact, decision);
  assert.deepEqual(exact.inspect().rechecks[0].decision, legacy);
  exact.run("finding-decision-template", args, 1);
  assert.equal(exact.run("assess", [], 2).report.verdict, "BLOCKED");
  const done = copy(exact, "decided");
  const final = done.run("audit");
  submit(done, decision);
  assert.match(submit(done, {...decision, caseTip:final.tip}, 1), /case tip/);
  assert.deepEqual(done.run("audit"), final);
  assert.deepEqual(original.run("audit"), reviewed);
});

test("finding-preview predicts stale siblings and assessment changes without writing a decision", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("projection", true);
  const selected = c.request("evidence", "total");
  const answered = c.request("evidence", "dates");
  const waiting = c.request("evidence", "scope");
  const independent = c.request("brief", "brief");
  c.reply(selected, "PrivateOriginalevidence", {criterion:"total", status:"FAIL", quote:"12 USD", note:"PRIVATE_AMOUNT"});
  c.reply(answered, "PrivateOriginalevidence", {criterion:"dates", status:"PASS", note:"PRIVATE_CALENDAR"});
  const form = (lens, criterion) => ({...c.run("finding-decision-template", ["--lens", lens, "--criterion", criterion]),
    decision:"accept", operator:"PrivateOperator", reason:"PRIVATE_DECISION"});
  const preview = (input, code) => c.run("finding-preview", ["--file", ctx.file("decision", input), "--bind-case"], code);
  const before = c.run("audit");
  const decision = form("evidence", "total");
  const forecast = preview(decision);
  assert.equal(forecast.caseTip, before.tip);
  assert.equal(forecast.requestId, selected.requestId);
  assert.equal(forecast.wouldChangeReceipt, true);
  assert.equal(forecast.wouldReopenAssessment, true);
  assert.deepEqual(forecast.wouldMakeStale.map((r) => [r.requestId, r.hasReply]),
    [[answered.requestId, true], [waiting.requestId, false]]);
  assert.doesNotMatch(JSON.stringify(forecast), /PRIVATE_|PrivateOriginal|PrivateOperator|12 USD/);
  const dismissal = preview({...decision, decision:"dismiss"});
  assert.deepEqual(dismissal.wouldMakeStale, []);
  assert.equal(dismissal.wouldReopenAssessment, false);
  assert.equal(dismissal.projectedVerdict, "CLEAN");
  preview({...decision, caseTip:undefined}, 1);
  preview({...decision, caseTip:"0".repeat(64)}, 1);
  preview(form("brief", "brief"), 1);
  assert.deepEqual(c.run("audit"), before);
  c.submit("finding-decide", decision);
  const actual = c.run("status");
  assert.equal(actual.reportId, null);
  assert.deepEqual(actual.pendingRechecks.filter((r) => r.stale), forecast.wouldMakeStale);
  assert.equal(actual.pendingRechecks.find((r) => r.requestId === independent.requestId).phase, "awaiting-reader");
  assert.equal(c.run("preview", [], 2).report.verdict, forecast.projectedVerdict);
  assert.equal(forecast.projectedVerdict, "BLOCKED");
  preview(form("evidence", "dates"), 1);
  const dismissStale = preview({...form("evidence", "dates"), decision:"dismiss"});
  assert.deepEqual(dismissStale.wouldMakeStale, []);
  assert.equal(dismissStale.wouldReopenAssessment, false);
  preview(decision, 1);
  assert.deepEqual(c.run("status"), actual);
});

test("finding retries name the original request after dismissal, reissue and restore", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("retry");
  const original = c.request("all", "dates");
  const other = c.request("all", "total");
  const finding = {criterion:"dates", status:"FAIL", quote:"Thursday", note:"PRIVATE_CALENDAR"};
  const send = (target, request) => target.reply(request, "PrivateOriginalall", finding);
  function verify(target, result, request, recorded, phase) {
    const {findingResult, ...status} = result;
    assert.deepEqual(findingResult, {requestId:request.requestId, recorded, phase});
    assert.deepEqual(status, target.run("status"));
  }
  verify(c, send(c, original), original, true, "awaiting-operator");
  verify(c, send(c, original), original, false, "awaiting-operator");
  c.reply(other, "PrivateOriginalall", {criterion:"total", status:"FAIL", quote:"12 USD", note:"Check total"});
  verify(c, c.decide(other, "accept"), other, true, "accepted");
  verify(c, send(c, original), original, false, "stale");
  verify(c, c.decide(original, "dismiss"), original, true, "dismissed");
  const current = c.request("all", "dates");
  const backup = join(ctx.root, "retry.json");
  const tip = c.run("backup", ["--file", backup]).tip;
  const restored = ctx.access(join(ctx.root, "retry-restored"));
  restored.run("restore", ["--file", backup, "--expect-tip", tip]);
  const before = restored.run("audit");
  verify(restored, send(restored, original), original, false, "dismissed");
  verify(restored, restored.decide(original, "dismiss"), original, false, "dismissed");
  verify(restored, restored.decide(other, "accept"), other, false, "accepted");
  restored.reply(original, "PrivateOriginalall", {...finding, note:"Different finding"}, 1);
  assert.deepEqual(restored.run("audit"), before);
  assert.equal(restored.run("status").pendingRechecks[0].phase, "awaiting-reader");
  verify(restored, send(restored, current), current, true, "awaiting-operator");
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

test("an operator can pin the intended finding when filing replies and making decision forms", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("interleaved");
  const total = c.request("all", "total");
  const dates = c.request("all", "dates");
  const file = ctx.file("reply", {requestId:dates.requestId, reader:"PrivateOriginalall",
    finding:{criterion:"dates", status:"PASS", note:"Checked Thursday"}});
  const submit = (id, code, extra = []) => c.run("finding-submit", ["--file", file, "--expect-request", id, ...extra], code);
  const form = (id, code) => c.run("finding-decision-template",
    ["--lens", "all", "--criterion", "dates", "--expect-request", id], code);
  const before = c.run("audit");
  assert.match(submit(total.requestId, 1, ["--expect-tip", before.tip]), /reply.*expected request/);
  submit("", 1);
  submit(dates.requestId, 1, ["--expect-request", dates.requestId]);
  form(total.requestId, 1);
  assert.deepEqual(c.run("audit"), before);
  assert.equal(submit(dates.requestId).findingResult.recorded, true);
  const after = c.run("audit");
  assert.equal(after.events, before.events + 1);
  assert.equal(submit(dates.requestId).findingResult.recorded, false);
  assert.equal(form(dates.requestId).caseTip, after.tip);
  assert.deepEqual(c.run("audit"), after);
  c.decide(dates, "dismiss");
  const reissued = c.request("all", "dates");
  const pending = c.run("audit");
  form(dates.requestId, 1);
  submit(reissued.requestId, 1);
  assert.equal(form(reissued.requestId).requestId, reissued.requestId);
  assert.deepEqual(c.run("audit"), pending);
});

test("one finding comparison shows only the requested evidence across restores and stale replies", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("compare", true);
  const a = c.request("evidence", "total");
  const b = c.request("evidence", "dates");
  const d = c.request("brief", "brief");
  const view = (target, req, extra = [], code) =>
    target.run("finding-review", ["--expect-request", req.requestId, ...extra], code);
  const waiting = view(c, a);
  assert.equal(waiting.phase, "awaiting-reader");
  assert.equal(waiting.proposed, null);
  assert.deepEqual(waiting.original, c.inspect().rechecks[0].original);
  const proposal = {criterion:"total", status:"FAIL", quote:"12 USD", note:"Check currency"};
  c.reply(a, "PrivateOriginalevidence", proposal);
  c.reply(b, "PrivateOriginalevidence", {criterion:"dates", status:"PASS", note:"PRIVATE_CALENDAR"});
  const tip = c.run("audit").tip;
  const comparison = view(c, a, ["--expect-tip", tip]);
  assert.deepEqual(comparison, {caseTip:tip, requestId:a.requestId, lens:"evidence", criterion:"total",
    phase:"awaiting-operator", original:waiting.original, current:waiting.original, proposed:proposal});
  assert.doesNotMatch(JSON.stringify(comparison), /PRIVATE_CALENDAR|PRIVATE_BRIEF|PrivateOriginal|Payment is due/);
  assert.equal(view(c, d).criterion, "brief");
  view(c, a, ["--expect-tip", waiting.caseTip], 1);
  view(c, {requestId:"0".repeat(64)}, [], 1);
  assert.equal(c.run("audit").tip, tip);

  c.decide(b, "accept");
  const stale = view(c, a);
  assert.equal(stale.phase, "stale");
  assert.deepEqual(stale.proposed, proposal);
  view(c, b, [], 1);
  const file = join(ctx.root, "backup.json");
  c.run("backup", ["--file", file]);
  const restored = ctx.access(join(ctx.root, "restored"));
  restored.run("restore", ["--file", file, "--expect-tip", stale.caseTip]);
  assert.deepEqual(view(restored, a), stale);
  restored.close(restored.run("preview", [], 2).reportId, "hold");
  view(restored, a, [], 1);
});

test("clean forecasts distinguish pending work, reassessment and release", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("forecast");
  const a = c.request("all", "total");
  const b = c.request("all", "dates");
  c.reply(b, "PrivateOriginalall", {criterion:"dates", status:"PASS", note:"PRIVATE_NEW_NOTE"});
  function compare(req, decision, canRelease) {
    const before = c.run("audit");
    const input = {requestId:req.requestId, operator:"PrivateOperator", reason:"PRIVATE_DECISION",
      decision, caseTip:before.tip};
    const forecast = c.submit("finding-preview", input);
    assert.equal(forecast.projectedVerdict, "CLEAN");
    assert.deepEqual(c.run("audit"), before);
    assert.deepEqual(forecast.projectedStatus.availableDecisions, canRelease ? ["hold", "release"] : ["hold"]);
    assert.doesNotMatch(JSON.stringify(forecast), /PRIVATE_|PrivateOperator|PrivateOriginal|12 USD/);
    c.submit("finding-decide", input);
    const {tip, ...actual} = c.run("status");
    assert.notEqual(tip, before.tip);
    assert.deepEqual(forecast.projectedStatus, actual);
    return actual;
  }
  assert.equal(compare(a, "dismiss", false).pendingRechecks[0].requestId, b.requestId);
  assert.equal(compare(b, "accept", false).reportId, null);
  const report = c.run("assess");
  const last = c.request("all", "scope");
  assert.equal(compare(last, "dismiss", true).reportId, report.reportId);
  c.close(report.reportId, "release");
});

test("the case checks a reply without filing it and distinguishes retries after restore", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("before");
  const total = c.request("all", "total");
  const dates = c.request("all", "dates");
  const scope = c.request("all", "scope");
  const file = join(ctx.root, "backup.json");
  const tip = c.run("backup", ["--file", file]).tip;
  const copy = ctx.access(join(ctx.root, "restored"));
  copy.run("restore", ["--file", file, "--expect-tip", tip]);
  const reply = {requestId:total.requestId, reader:"PrivateOriginalall",
    finding:{criterion:"total", status:"FAIL", quote:"12 USD", note:"PRIVATE_AMOUNT"}};
  const check = (data, code, id = total.requestId, extra = []) => copy.run("finding-check",
    ["--file", ctx.file("incoming", data), "--expect-request", id, ...extra], code);
  const before = copy.run("audit");
  check({...reply, reader:"AnotherReader"}, 1);
  check({...reply, finding:{...reply.finding, quote:"13 USD"}}, 1);
  check(reply, 1, dates.requestId);
  copy.run("finding-check", ["--file", ctx.file("incoming", reply)], 1);
  const forecast = check(reply, 0, total.requestId, ["--expect-tip", tip]);
  assert.deepEqual(forecast, {caseTip:tip, requestId:total.requestId, wouldRecord:true, phase:"awaiting-operator"});
  assert.deepEqual(copy.run("audit"), before);
  const result = copy.submit("finding-submit", reply).findingResult;
  assert.equal(result.recorded, forecast.wouldRecord);
  assert.equal(result.phase, forecast.phase);
  const after = copy.run("audit");
  assert.equal(check(reply).wouldRecord, false);
  check({...reply, finding:{...reply.finding, note:"Updated"}}, 1);
  check(reply, 1, total.requestId, ["--expect-tip", tip]);
  assert.deepEqual(copy.run("audit"), after);
  copy.decide(total, "accept");
  const changed = copy.run("audit");
  assert.deepEqual(check(reply), {caseTip:changed.tip, requestId:total.requestId, wouldRecord:false, phase:"accepted"});
  check({...reply, requestId:scope.requestId, finding:{criterion:"scope", status:"PASS"}}, 1, scope.requestId);
  assert.deepEqual(copy.run("audit"), changed);
  assert.deepEqual(c.run("audit"), before);
});

test("a checked finding file can be matched byte for byte on a restored case", async (t) => {
  const {createHash} = await import("node:crypto");
  const ctx = sandbox(t);
  const c = ctx.open("checked-file");
  const req = c.request("all", "total");
  const backup = join(ctx.root, "backup.json");
  const tip = c.run("backup", ["--file", backup]).tip;
  const reply = {requestId:req.requestId, reader:"PrivateOriginalall",
    finding:{criterion:"total", status:"PASS", note:"Checked café total"}};
  const original = "\ufeff" + JSON.stringify(reply) + "\r\n";
  const path = ctx.file("reply.json", original);
  const args = ["--file", path, "--expect-request", req.requestId, "--expect-tip", tip];
  const check = c.run("finding-check", [...args, "--pin-reply"]);
  assert.equal(check.replyId, createHash("sha256").update(original).digest("hex"));
  assert.equal(check.wouldRecord, true);
  c.run("finding-check", [...args, "--pin-reply", "--pin-reply"], 1);
  const restored = ctx.access(join(ctx.root, "restored"));
  restored.run("restore", ["--file", backup, "--expect-tip", tip]);
  const pin = ["--expect-reply", check.replyId];
  const before = restored.run("audit");
  for (const replacement of [JSON.stringify(reply), JSON.stringify({...reply,
    finding:{criterion:"total", status:"FAIL", quote:"12 USD", note:"Updated"}})]) {
    writeFileSync(path, replacement);
    assert.equal(restored.run("finding-check", args).wouldRecord, true);
    assert.match(restored.run("finding-submit", [...args, ...pin], 1), /checked reply/);
  }
  writeFileSync(path, original);
  restored.run("finding-submit", [...args, ...pin, ...pin], 1);
  restored.run("finding-submit", [...args, "--expect-reply", ""], 1);
  assert.deepEqual(restored.run("audit"), before);
  assert.equal(restored.run("finding-submit", [...args, ...pin]).findingResult.recorded, true);
  const filed = restored.run("audit");
  assert.equal(restored.run("finding-submit", ["--file", path, ...pin]).findingResult.recorded, false);
  assert.deepEqual(restored.run("audit"), filed);
  assert.deepEqual(restored.inspect().rechecks[0].reply, reply);
  assert.deepEqual(c.run("audit"), before);
});

test("one shared draft preserves each open request without mixing readers or changing the case", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("selections", true);
  const a = c.request("evidence", "total");
  const b = c.request("evidence", "dates");
  const d = c.request("evidence", "scope");
  const other = c.request("brief", "brief");
  const before = c.run("audit");
  const readSet = (target, ids, code, extra = []) => target.run("finding-set",
    ["--lens", "evidence", "--requests", ids.map(r => r.requestId).join(","), ...extra], code);
  const packet = readSet(c, [b, a], 0, ["--expect-tip", before.tip]);
  assert.deepEqual(packet, {format:"cold-read.finding-set/1", artifact:draft, artifactId:a.artifactId,
    lens:"evidence", round:1, requests:[b, a].map(({requestId, criterion}) => ({requestId, criterion}))});
  assert.doesNotMatch(JSON.stringify(packet), /PRIVATE_SCOPE|PRIVATE_BRIEF|PrivateOriginal|PRIVATE_ORIGINAL_NOTE/);
  for (const invalid of [[a], [a, a], [other, a], [a, {requestId:"0".repeat(64)}]]) readSet(c, invalid, 1);
  readSet(c, [a, b], 1, ["--requests", a.requestId]);
  assert.deepEqual(c.run("audit"), before);
  const file = join(ctx.root, "copy.json");
  c.run("backup", ["--file", file]);
  const copy = ctx.access(join(ctx.root, "restored"));
  copy.run("restore", ["--file", file, "--expect-tip", before.tip]);
  assert.deepEqual(readSet(copy, [b, a]), packet);

  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const read = (data, id, reply) => spawnSync(process.execPath, [cli,
    reply ? "check-finding-reply" : "finding-reply-template", "--file", ctx.file("packet", data),
    ...(id ? ["--expect-request", id] : []), ...(reply ? ["--reply", ctx.file("reply", reply)] : [])],
    { encoding:"utf8" });
  for (const request of [b, a]) {
    const result = read(packet, request.requestId);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, read(request, request.requestId).stdout);
    const reply = JSON.parse(result.stdout);
    reply.reader = "PrivateOriginalevidence";
    Object.assign(reply.finding, {status:"PASS", note:"Rechecked"});
    assert.equal(read(packet, request.requestId, reply).status, 0);
    assert.equal(read(packet, request === a ? b.requestId : a.requestId, reply).status, 1);
    copy.submit("finding-submit", reply);
  }
  for (const result of [read(packet), read(packet, d.requestId),
    read({...packet, artifact:"Edited"}, a.requestId),
    read({...packet, requests:[packet.requests[0], packet.requests[0]]}, b.requestId)]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
  }
  const answered = copy.run("audit");
  readSet(copy, [a, d], 1);
  assert.deepEqual(copy.run("audit"), answered);
  c.reply(d, "PrivateOriginalevidence", {criterion:"scope", status:"PASS", note:"Amended"});
  c.decide(d, "accept");
  const changed = c.run("audit");
  readSet(c, [a, b], 1);
  assert.deepEqual(c.run("audit"), changed);
});

test("two accepted replies yield one replayable correction without reissuing the second finding", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("combined", true);
  const original = c.inspect();
  const a = c.request("evidence", "total");
  const b = c.request("evidence", "dates");
  const other = c.request("brief", "brief");
  const waiting = c.request("evidence", "scope");
  const amount = {criterion:"total", status:"FAIL", quote:"12 USD", note:"PRIVATE_AMOUNT"};
  const date = {criterion:"dates", status:"FAIL", quote:"Thursday", note:"PRIVATE_DATE"};
  c.reply(a, "PrivateOriginalevidence", amount);
  const form = (ids, code, extra = []) => c.run("finding-decision-template",
    ["--lens", "evidence", "--requests", ids.map((r) => r.requestId).join(","), ...extra], code);
  form([b, a], 1);
  c.reply(b, "PrivateOriginalevidence", date);
  c.reply(other, "PrivateOriginalbrief", {criterion:"brief", status:"PASS"});
  const audit = c.run("audit");
  for (const bad of [[a], [a, a], [a, other], [a, waiting]]) form(bad, 1);
  form([a, b], 1, ["--criterion", "dates"]);
  form([a, b], 1, ["--expect-request", a.requestId]);
  const template = form([b, a], 0, ["--expect-tip", audit.tip]);
  const requests = [{requestId:b.requestId, criterion:"dates"}, {requestId:a.requestId, criterion:"total"}];
  assert.deepEqual(template, {caseTip:audit.tip, lens:"evidence", requests, operator:"", reason:"", decision:null});
  const input = {...template, operator:"PrivateOperator", reason:"PRIVATE_REASON", decision:"accept"};
  for (const bad of [template, {...input, decision:"dismiss"}, {...input, caseTip:undefined},
    {...input, operator:""}, {...input, reason:" "}, {...input, requests:[requests[0], requests[0]]},
    {...input, requests:[requests[0], {...requests[1], criterion:"scope"}]},
    {...input, requests:[requests[0], {requestId:waiting.requestId, criterion:"scope"}]},
    {...input, requests:[requests[0], {requestId:other.requestId, criterion:"brief"}]}]) {
    c.submit("finding-preview", bad, 1);
    c.submit("finding-decide", bad, 1);
  }
  const forecast = c.submit("finding-preview", input);
  assert.deepEqual(forecast.requestIds, [b.requestId, a.requestId]);
  assert.equal(forecast.wouldReopenAssessment, true);
  assert.deepEqual(forecast.wouldMakeStale.map((r) => r.requestId), [waiting.requestId]);
  assert.equal(forecast.projectedVerdict, "BLOCKED");
  assert.doesNotMatch(JSON.stringify(forecast), /PRIVATE_|PrivateOriginal|PrivateOperator|12 USD/);
  assert.deepEqual(c.run("audit"), audit);
  const {findingResult, tip, ...status} = c.run("finding-decide", ["--file", ctx.file("joint", input), "--bind-case"]);
  assert.deepEqual(findingResult, {requestIds:[b.requestId, a.requestId], recorded:true, phase:"accepted"});
  assert.deepEqual(status, forecast.projectedStatus);
  assert.equal(status.pendingRechecks.find((r) => r.requestId === other.requestId).phase, "awaiting-operator");
  const amended = c.inspect();
  assert.equal(amended.corrections.length, 1);
  assert.deepEqual(amended.corrections[0].original, original.receipts[0]);
  assert.deepEqual(amended.corrections[0].savedReport, original.report);
  assert.deepEqual(amended.receipts[0].findings, [amount, date, original.receipts[0].findings[2]]);
  assert.deepEqual(amended.receipts[1], original.receipts[1]);
  for (const check of amended.rechecks.slice(0, 2)) {
    assert.deepEqual(check.decision, input);
    assert.equal(check.changeId, amended.corrections[0].changeId);
  }
  const saved = c.run("audit");
  assert.equal(saved.events, audit.events + 1);
  assert.equal(saved.tip, tip);
  const file = join(ctx.root, "combined.json");
  c.run("backup", ["--file", file]);
  const copy = ctx.access(join(ctx.root, "restored"));
  copy.run("restore", ["--file", file, "--expect-tip", tip]);
  assert.deepEqual(copy.inspect(), amended);
  assert.equal(copy.submit("finding-decide", input).findingResult.recorded, false);
  assert.equal(copy.reply(b, "PrivateOriginalevidence", date).findingResult.recorded, false);
  copy.decide(a, "accept", 1);
  copy.submit("finding-decide", {...input, reason:"Different"}, 1);
  copy.submit("finding-preview", input, 1);
  assert.deepEqual(copy.run("audit"), saved);
  copy.decide(other, "dismiss");
  copy.decide(waiting, "dismiss");
  const report = copy.run("assess", [], 2);
  assert.deepEqual(report.report.failures.map((f) => f.criterion).sort(), ["dates", "total"]);
  copy.close(report.reportId, "release", 1);
});

test("joint acceptance requires the reviewed state and leaves a confirmed receipt finalized", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("confirmed");
  const requests = ["dates", "total"].map((key) => c.request("all", key));
  for (const req of requests) c.reply(req, "PrivateOriginalall",
    {criterion:req.criterion.id, status:"PASS", note:"PRIVATE_ORIGINAL_NOTE"});
  const args = ["--lens", "all", "--requests", requests.map((r) => r.requestId).join(",")];
  const form = () => ({...c.run("finding-decision-template", args),
    operator:"Op", reason:"Read both confirmations", decision:"accept"});
  const outdated = form();
  const sibling = c.request("all", "scope");
  const before = c.run("audit");
  c.submit("finding-decide", outdated, 1);
  assert.deepEqual(c.run("audit"), before);
  const decision = form();
  const prediction = c.submit("finding-preview", decision);
  assert.equal(prediction.wouldChangeReceipt, false);
  assert.equal(prediction.wouldReopenAssessment, false);
  assert.deepEqual(prediction.wouldMakeStale, []);
  const status = c.submit("finding-decide", decision);
  assert.equal(status.reportId, c.initial.reportId);
  assert.equal(status.pendingRechecks[0].phase, "awaiting-reader");
  c.decide(sibling, "dismiss");
  assert.deepEqual(c.run("preview"), c.initial);
  c.close(c.initial.reportId, "release");
  c.submit("finding-decide", decision, 1);
});

test("a later correction of the same receipt also invalidates an entire selection of replies", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("changed");
  const all = criteria.map(({id}) => c.request("all", id));
  for (const r of all) c.reply(r, "PrivateOriginalall", {criterion:r.criterion.id, status:"PASS", note:"Rechecked"});
  const args = ["--lens", "all", "--requests", all.slice(0, 2).map((r) => r.requestId).join(",")];
  const template = c.run("finding-decision-template", args);
  c.decide(all[2], "accept");
  const changed = c.run("audit");
  c.run("finding-decision-template", args, 1);
  c.submit("finding-decide", {...template, caseTip:changed.tip, decision:"accept", reason:"Confirmed", operator:"Op"}, 1);
  assert.deepEqual(c.run("audit"), changed);
});

test("a standalone reader can use a combined packet larger than either original input", (t) => {
  const ctx = sandbox(t);
  const standalone = join(ctx.root, "review.mjs");
  copyFileSync(fileURLToPath(new URL("../scripts/review.mjs", import.meta.url)), standalone);
  const hash = (text) => createHash("sha256").update(text).digest("hex");
  const c = ctx.open("reader-large", true);
  const request = c.request("brief", "brief");
  const artifact = "A quoted row.\r\n".repeat(300000);
  const packet = { ...request, artifact, artifactId: hash(artifact), request: brief.repeat(20000) };
  assert.ok(Buffer.byteLength(JSON.stringify(packet)) > 5 * 1024 * 1024);
  function invoke(input, reply, code = 0) {
    const args = [standalone, reply ? "check-finding-reply" : "finding-reply-template",
      "--file", ctx.file("packet.json", input), "--expect-request", request.requestId];
    if (reply) args.push("--reply", ctx.file("reply.json", reply));
    const result = spawnSync(process.execPath, args, {encoding:"utf8", cwd:ctx.root, timeout:20000});
    assert.ifError(result.error);
    assert.equal(result.status, code, result.stderr);
    if (code) {
      assert.equal(result.stdout, "");
      return result.stderr;
    }
    return JSON.parse(result.stdout);
  }
  const reply = invoke(packet);
  assert.equal(reply.requestId, request.requestId);
  reply.reader = "PrivateOriginalbrief";
  reply.finding = { criterion:"brief", status:"PASS", note:"Checked the quoted rows." };
  assert.deepEqual(invoke(packet, reply), { checked:true });
  assert.match(invoke({ ...packet, artifact: artifact + "!" }, reply, 1), /draft differs/);
  assert.match(invoke({ ...packet, request: "é".repeat(2621441) }, null, 1), /brief exceeds 5 MiB/);
  const large = "a".repeat(5 * 1024 * 1024 + 1);
  assert.match(invoke({ ...packet, artifact:large, artifactId:hash(large) }, null, 1), /draft exceeds 5 MiB/);
});

test("preflight and compare ordered replies at one case tip without journal changes", (t) => {
  const ctx = sandbox(t);
  const c = ctx.open("grouped", true);
  const a = c.request("evidence", "total"), b = c.request("evidence", "dates");
  const other = c.request("brief", "brief");
  const x = {requestId:a.requestId, reader:"PrivateOriginalevidence",
    finding:{criterion:"total", status:"FAIL", quote:"12 USD", note:"amount"}};
  const y = {requestId:b.requestId, reader:"PrivateOriginalevidence",
    finding:{criterion:"dates", status:"FAIL", quote:"Thursday", note:"date"}};
  const ids = [b.requestId, a.requestId];
  const options = ["--lens","evidence","--requests",ids.join(",")];
  const check = (rows, code) => c.run("finding-check-set", [...options,"--file",ctx.file("batch",rows)],code);
  const before = c.run("audit");
  assert.deepEqual(check([y,x]), {caseTip:before.tip, lens:"evidence", checked:ids});
  assert.match(check([y,{...x,reader:"Other"}],1), /reply 2/);
  check([x,y],1);
  check([y],1);
  c.run("finding-review-set",options,1);
  assert.deepEqual(c.run("audit"),before);
  c.submit("finding-submit",x);
  c.submit("finding-submit",y);
  c.reply(other, "PrivateOriginalbrief", {criterion:"brief",status:"PASS"});
  const audit = c.run("audit");
  const result = c.run("finding-review-set",[...options,"--expect-tip",audit.tip]);
  assert.deepEqual(result.comparisons.map(row => row.proposed),[y.finding,x.finding]);
  assert.deepEqual(result.comparisons.map(row => row.requestId),ids);
  assert.ok(result.comparisons.every(row => row.original.status === "PASS" && row.current.status === "PASS"));
  assert.equal(result.caseTip,audit.tip);
  c.run("finding-review-set",[...options,"--expect-tip",before.tip],1);
  c.run("finding-review-set",["--lens","evidence","--requests",ids[0]+","+other.requestId],1);
  check([y,x],1);
  assert.deepEqual(c.run("audit"),audit);
});
