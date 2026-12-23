import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { append, openCase } from "../scripts/case-store.mjs";

const cli = fileURLToPath(new URL("../scripts/case.mjs", import.meta.url));
const full = JSON.parse(readFileSync(new URL("../review/rubric.json", import.meta.url)));
const lite = { tier: "LITE", lenses: ["all"], criteria: full.criteria.map(({ id, rule }) => ({ id, rule })) };

function workspace(t, rubric = lite, draft = "Evidence total 3 on Monday") {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "cold-case-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "case");
  function file(name, value) {
    const path = join(root, name);
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
    return path;
  }
  function run(command, args = [], code = 0, target = dir) {
    const result = spawnSync(process.execPath, [cli, command, "--case", target, ...args], { encoding: "utf8" });
    assert.equal(result.status, code, command + " " + result.stderr + " " + result.stdout);
    return code === 1 ? result.stderr : JSON.parse(result.stdout);
  }
  run("init", ["--rubric", file("rubric", "\uFEFF" + JSON.stringify(rubric)), ...(rubric.lenses.includes("brief") ? ["--request", file("brief", "private original request")] : [])]);
  run("version", ["--artifact", file("draft", draft)]);
  function receipt(lens, reader, fail) {
    const r = run("template", ["--lens", lens]);
    r.reader = reader;
    r.findings = r.findings.map(({ criterion }) => ({ criterion, status: "PASS", note: "operator kept the inputs" }));
    if (fail) r.findings[0] = { criterion: r.findings[0].criterion, status: "FAIL", note: "wrong total", quote: "total 3" };
    return r;
  }
  return { root, dir, file, run, receipt };
}

function checkCorrectionAfterRestore({ root, run, file }, input, tip) {
  const backup = join(root, "corrected-backup");
  const copy = join(root, "corrected-copy");
  run("backup", ["--file", backup]);
  run("restore", ["--file", backup, "--expect-tip", tip], 0, copy);
  const before = run("audit", [], 0, copy);
  const records = run("records", [], 0, copy);
  const change = JSON.parse(readFileSync(input[1], "utf8"));
  const reverse = (value) => Object.fromEntries(Object.entries(value).reverse());
  const retry = (data, code = 0) => run("correct", ["--file", file("retry", data), "--bind-case"], code, copy);
  assert.equal(retry(reverse(change)).tip, tip);
  const nested = { ...change, replacement: reverse(change.replacement) };
  if (nested.replacement.findings) nested.replacement.findings = nested.replacement.findings.map(reverse);
  assert.equal(retry(nested).tip, tip);
  for (const edit of [{ reason: "Another reason" }, { operator: "Other" }, { extra: true }]) {
    retry({ ...nested, ...edit }, 1);
  }
  const replacement = nested.replacement;
  retry({ ...nested, replacement: { ...replacement, caseVersionId: "0".repeat(64) } }, 1);
  if (replacement.findings) {
    retry({ ...nested, replacement: { ...replacement, findings: [...replacement.findings].reverse() } }, 1);
  } else {
    retry({ ...nested, replacement: { ...replacement, result: "4" } }, 1);
  }
  assert.deepEqual(run("records", [], 0, copy), records);
  assert.deepEqual(run("audit", [], 0, copy), before);
}

test("a numeric criterion named brief does not block an independent brief note after restore", (t) => {
  const criteria = [{ ...lite.criteria[0], id: "brief", numeric: true }, ...lite.criteria.slice(1)];
  const { root, run, receipt, file } = workspace(t, { tier: "FULL", paidArithmetic: true, lenses: ["evidence", "brief"], criteria });
  for (const lens of ["evidence", "brief"]) {
    run("handoff", ["--lens", lens]);
    const item = receipt(lens, lens);
    if (lens === "brief") item.findings[0].status = "UNCHECKED";
    run("receipt", ["--file", file(lens + ".json", item)]);
  }
  const form = run("evidence-template", ["--criterion", "brief"]);
  const evidence = { ...form, executionId: "Sum1", inputs: "2 and 1", method: "sum", result: "3",
    matchesArtifact: true, note: "Added line items" };
  run("evidence", ["--file", file("numbers", evidence), "--bind-case"]);
  const report = run("assess");
  assert.equal(report.report.verdict, "PASS WITH NOTES");
  const backup = join(root, "backup");
  const copy = join(root, "copy");
  const { tip } = run("backup", ["--file", backup]);
  run("restore", ["--file", backup, "--expect-tip", tip], 0, copy);
  assert.deepEqual(run("preview", [], 0, copy), report);

  // Replay the same inputs with the original, artifact-only version event.
  const legacy = join(root, "legacy");
  const { events } = JSON.parse(readFileSync(backup, "utf8"));
  const snapshot = openCase(legacy, events[0].data);
  for (const { kind, data } of events.slice(1)) {
    append(legacy, snapshot, kind, kind === "version" ? { artifact: data.artifact } : data);
  }
  assert.equal(run("preview", [], 2, legacy).report.verdict, "BLOCKED");
});

test("bound receipts stay with their case version across handoffs, retries and restore", (t) => {
  const left = workspace(t);
  const right = workspace(t);
  const lens = ["--lens", "all"];
  const template = (ws) => ws.run("template", [...lens, "--bind-case"]);
  const pin = template(left).caseVersionId;
  const other = template(right).caseVersionId;
  assert.equal(pin, left.run("audit").tip);
  assert.notEqual(pin, other);
  assert.deepEqual(left.run("handoff", lens), right.run("handoff", lens));
  assert.equal(template(left).caseVersionId, pin);
  const legacy = left.receipt("all", "ReaderA");
  assert.equal(Object.hasOwn(legacy, "caseVersionId"), false);
  const bound = { ...legacy, caseVersionId: pin };
  const input = ["--file", left.file("completed", bound)];
  const before = right.run("audit");
  assert.match(right.run("receipt", [...input, "--expect-tip", before.tip], 1), /case version/);
  assert.match(right.run("receipt", ["--file", right.file("legacy", legacy), "--bind-case"], 1), /caseVersionId/);
  assert.deepEqual(right.run("audit"), before);
  const accepted = left.run("receipt", [...input, "--bind-case"]);
  const backup = join(left.root, "backup");
  const copy = join(left.root, "copy");
  left.run("backup", ["--file", backup]);
  left.run("restore", ["--file", backup, "--expect-tip", accepted.tip], 0, copy);
  assert.equal(left.run("receipt", input, 0, copy).tip, accepted.tip);
  assert.deepEqual(left.run("inspect", ["--round", "1"]).receipts, [legacy]);

  const change = { round: 1, target: "receipt", previousId: left.run("records")[0].recordId,
    artifactId: bound.artifactId, operator: "Op", reason: "Transcription error", replacement: bound };
  bound.findings[0].note = "Checked the source twice.";
  const correction = (id) => {
    change.replacement.caseVersionId = id;
    return ["--file", left.file("correction", change)];
  };
  assert.match(left.run("correct", correction(other), 1), /case version/);
  assert.equal(left.run("audit").tip, accepted.tip);
  const corrected = left.run("correct", [...correction(pin), "--bind-case"]);
  assert.equal(left.run("correct", correction(pin)).tip, corrected.tip);
  checkCorrectionAfterRestore(left, correction(pin), corrected.tip);
  assert.match(left.run("correct", correction(other), 1), /case version/);
  assert.equal(left.run("audit").tip, corrected.tip);
});

test("calculation templates bind evidence and corrections to one case version", (t) => {
  const left = workspace(t, full);
  const right = workspace(t, full);
  const args = ["--criterion", "sum"];
  const version = left.run("audit");
  const other = right.run("audit");
  const form = left.run("evidence-template", args);
  assert.equal(form.caseVersionId, version.tip);
  assert.equal(form.artifactId, right.run("status").artifactId);
  assert.equal(form.criterion, "sum");
  assert.equal(form.matchesArtifact, null);
  for (const id of ["due", "unknown"]) {
    assert.match(left.run("evidence-template", ["--criterion", id], 1), /numeric criterion/);
  }
  left.run("evidence", ["--file", left.file("blank", form)], 1);
  assert.deepEqual(left.run("audit"), version);
  const record = { ...form, executionId: "RunA", inputs: "1 and 2", method: "addition",
    result: "3", matchesArtifact: true, note: "Confirmed the total" };
  const input = ["--file", left.file("completed", record)];
  assert.match(right.run("evidence", [...input, "--expect-tip", other.tip], 1), /case version/);
  const { caseVersionId, ...legacy } = record;
  const plain = ["--file", right.file("legacy", legacy)];
  assert.match(right.run("evidence", [...plain, "--bind-case"], 1), /caseVersionId/);
  assert.deepEqual(right.run("audit"), other);
  right.run("evidence", plain);
  const accepted = left.run("evidence", [...input, "--bind-case"]);
  assert.equal(left.run("evidence", input).tip, accepted.tip);
  assert.deepEqual(left.run("inspect", ["--round", "1"]).evidence, [legacy]);
  const change = { round: 1, target: "evidence", previousId: left.run("records")[0].recordId,
    artifactId: form.artifactId, operator: "Op", reason: "Correct the recorded inputs" };
  const correction = (pin) => ["--file", left.file("change", { ...change,
    replacement: { ...record, inputs: "2 and 1", caseVersionId: pin } })];
  assert.match(left.run("correct", correction(other.tip), 1), /case version/);
  assert.match(left.run("correct", [...correction(undefined), "--bind-case"], 1), /caseVersionId/);
  assert.equal(left.run("audit").tip, accepted.tip);
  const corrected = left.run("correct", [...correction(caseVersionId), "--bind-case"]);
  assert.equal(left.run("correct", correction(caseVersionId)).tip, corrected.tip);
  checkCorrectionAfterRestore(left, correction(caseVersionId), corrected.tip);
  assert.match(left.run("correct", correction(other.tip), 1), /case version/);
  assert.equal(left.run("audit").tip, corrected.tip);
});

test("matching reports cannot exchange decisions bound to different journal tips", (t) => {
  const left = workspace(t);
  const right = workspace(t);
  for (const { run, file, receipt } of [left, right]) {
    run("handoff", ["--lens", "all"]);
    run("receipt", ["--file", file("review", receipt("all", "ReaderA"))]);
    run("assess");
  }
  const form = left.run("decision-template");
  const other = right.run("decision-template");
  assert.equal(form.reportId, other.reportId);
  assert.notEqual(form.caseTip, other.caseTip);
  assert.equal(form.caseTip, left.run("audit").tip);
  assert.equal(form.decision, null);
  const decision = { ...form, operator: "Op", decision: "release", reason: "Checked the evidence" };
  const input = ["--file", left.file("final", decision)];
  const before = right.run("audit");
  assert.match(right.run("close", [...input, "--expect-tip", before.tip], 1), /case tip/);
  const { caseTip, ...legacy } = decision;
  const plain = ["--file", right.file("legacy", legacy)];
  assert.match(right.run("close", [...plain, "--bind-case"], 1), /caseTip/);
  assert.deepEqual(right.run("audit"), before);
  const closed = left.run("close", [...input, "--bind-case", "--expect-tip", caseTip]);
  assert.equal(left.run("close", input).tip, closed.tip);
  assert.match(left.run("close", ["--file", left.file("wrong", { ...decision, caseTip: other.caseTip })], 1), /case tip/);
  assert.deepEqual(left.run("inspect", ["--round", "1"]).closure, legacy);
  assert.match(left.run("decision-template", [], 1), /closed/);
  right.run("close", plain);
});

test("a hold template expires on dispatch even while the report fingerprint stays the same", (t) => {
  const { run, file } = workspace(t);
  const pending = run("decision-template");
  const hold = { operator: "Op", decision: "hold", reason: "Awaiting reader" };
  run("handoff", ["--lens", "all"]);
  const fresh = run("decision-template");
  assert.equal(fresh.reportId, pending.reportId);
  assert.notEqual(fresh.caseTip, pending.caseTip);
  const close = (data, code) => run("close", ["--file", file("decision", data), "--bind-case"], code);
  assert.match(close({ ...pending, ...hold }, 1), /case tip/);
  assert.match(close({ ...fresh, ...hold, decision: "release" }, 1), /assess the round before release/);
  assert.equal(run("audit").tip, fresh.caseTip);
  close({ ...fresh, ...hold });
  assert.equal(run("ledger").decision, "hold");
});

test("ambiguous case options cannot select another journal or record a handoff", (t) => {
  const left = workspace(t, full);
  const right = workspace(t, full);
  const original = left.run("audit");
  const other = right.run("audit");
  const handoff = ["handoff", "--case", left.dir, "--lens", "evidence"];
  function refuses(option, ...args) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, new RegExp("--" + option + " only once"));
  }
  refuses("case", ...handoff, "--case=" + right.dir);
  refuses("lens", ...handoff, "--lens", "brief");
  refuses("lens", ...handoff, "--lens=evidence");
  for (const [first, second] of [[other.tip, original.tip], [original.tip, other.tip]]) {
    refuses("expect-tip", ...handoff, "--expect-tip", first, "--expect-tip=" + second);
  }
  const rubric = left.file("checks", lite);
  const dest = join(left.root, "new-case");
  refuses("rubric", "init", "--case", dest, "--rubric", rubric, "--rubric=" + rubric);
  left.run("init", ["--rubric", rubric], 0, dest);
  const initial = left.run("audit", [], 0, dest);
  refuses("artifact", "version", "--case", dest, "--artifact", left.file("a", "First"),
    "--artifact=" + left.file("b", "Second"));
  assert.deepEqual(left.run("audit", [], 0, dest), initial);
  assert.deepEqual(left.run("audit"), original);
  assert.deepEqual(right.run("audit"), other);
  const args = ["--lens=evidence", "--expect-tip", original.tip];
  assert.equal(left.run("handoff", args).lens, "evidence");
  assert.equal(left.run("audit").events, original.events + 1);
  assert.match(left.run("handoff", args, 1), /tip differs/);
});

test("status distinguishes a final block from a release needing note acknowledgment", (t) => {
  for (const blocked of [true, false]) {
    const { run, receipt, file } = workspace(t);
    assert.deepEqual(run("status").availableDecisions, ["hold"]);
    run("handoff", ["--lens", "all"]);
    const review = receipt("all", "ReaderA", blocked);
    if (!blocked) review.findings[0].status = "UNCHECKED";
    run("receipt", ["--file", file("review", review)]);
    const { reportId } = run("assess", [], blocked ? 2 : 0);
    const status = run("status");
    assert.equal(status.reportId, reportId);
    assert.deepEqual(status.availableDecisions, blocked ? ["hold"] : ["hold", "release"]);
    assert.match(status.next, blocked ? /no revisions/ : /acknowledge/);
    const decision = run("decision-template");
    Object.assign(decision, { decision:"release", operator:"Op", reason:"Reviewed" });
    const close = (code) => run("close", ["--bind-case", "--file", file("decision", decision)], code);
    close(1);
    assert.deepEqual(run("status"), status);
    if (blocked) decision.decision = "hold";
    else decision.acknowledgeNotes = true;
    close(0);
    assert.deepEqual(run("status").availableDecisions, []);
  }
});

test("a manual LITE review survives early assessment, retries, close and verified restore", (t) => {
  const { dir, root, file, run, receipt } = workspace(t);
  const early = run("preview");
  assert.equal(early.finalized, false);
  assert.match(run("assess", [], 1), /missing receipts/);
  const fresh = receipt("all", "Reader", false);
  const imported = ["--file", file("receipt", fresh)];
  assert.match(run("receipt", imported, 1), /no recorded handoff/);
  const packet = run("handoff", ["--lens", "all"]);
  assert.deepEqual(Object.keys(packet).sort(), ["artifact","lens","rubric"]);
  const issued = run("audit");
  run("handoff", ["--lens","all"]);
  assert.deepEqual(run("audit"), issued);
  run("receipt", imported);
  const afterImport = run("audit");
  run("receipt", imported);
  assert.deepEqual(run("audit"), afterImport);
  assert.match(run("audit", ["--expect-tip",issued.tip], 1), /differs/);
  const { reportId, report } = run("assess");
  assert.equal(report.verdict, "CLEAN");
  const closing = { reportId, operator: "OperatorA", decision: "release", reason: "Private closure note", acknowledgeNotes: false };
  run("close", ["--file", file("close", closing)]);
  assert.equal(run("status").next, "closed");
  assert.deepEqual(run("inspect", ["--round","1"]).closure, closing);
  const ledger = run("ledger");
  assert.equal(ledger.decision, "release");
  assert.doesNotMatch(JSON.stringify(ledger), /Private closure|Evidence total|Reader|OperatorA/);
  const { tip, events } = run("audit");
  const saved = join(root, "backup.json");
  assert.match(run("backup", ["--file",join(dir, "nested")],1), /outside/);
  assert.equal(run("backup", ["--file",saved]).tip, tip);
  run("backup", ["--file",saved],1);
  run("restore", ["--file",saved],1);
  const target = join(root,"restored");
  run("restore", ["--file",saved,"--expect-tip",tip],0,target);
  assert.deepEqual(run("audit",[],0,target), { verified: true, events, tip });
  assert.deepEqual(run("ledger",[],0,target), ledger);
  assert.equal(run("history").length,events);
});

test("FULL case freezes the brief, validates quoted failures, retains both rounds and binds operator recomputes", (t) => {
  const { file, run, receipt } = workspace(t, full);
  function evidence(artifactId, matchesArtifact = true) {
    return { artifactId, criterion: "sum", executionId: matchesArtifact ? "RecheckedCalc" : "FirstCalc", note: "operator worksheet",
      matchesArtifact, inputs: "two plus two", method: "manual addition", result: "four" };
  }
  let prior;
  for (const round of [1,2]) {
    if (round === 2) {
      run("version", ["--artifact", file("same", "Evidence total 3 on Monday")],1);
      run("version", ["--artifact", file("revised", "Evidence total 4 on Monday")]);
    }
    for (const [index,lens] of full.lenses.entries()) {
      const handoff = run("handoff", ["--lens",lens]);
      if (lens === "brief") assert.deepEqual(Object.keys(handoff).sort(), ["artifact","request"]);
      else assert.ok(!Object.hasOwn(handoff,"request"));
      assert.doesNotMatch(JSON.stringify(handoff), /wrong total|Reader1/);
      const r = receipt(lens, "Reader" + round + index, round === 1 && index === 0);
      if (round === 2 && index === 0) run("receipt", ["--file",file("reuse",{ ...r,reader:"Reader10" })],1);
      if (round === 1 && index === 0) {
        const bad = structuredClone(r);
        bad.findings[0].quote = "never in draft";
        run("receipt", ["--file",file("badquote",bad)],1);
      }
      run("receipt", ["--file", file("r",r)]);
    }
    const state = run("status");
    assert.match(run("assess",[],1), /missing paid numeric/);
    const e = evidence(state.artifactId, round === 2);
    if (prior) run("evidence", ["--file",file("stale",evidence(prior))],1);
    run("evidence", ["--file", file("unknown",{ ...e, script: "process.exit(88)" })],1);
    run("evidence", ["--file",file("record",e)]);
    const { reportId, report } = run("assess",[], round === 1 ? 2 : 0);
    const close = { reportId, decision:"release", operator:"Operator", reason:"verified in worksheet", acknowledgeNotes:false };
    if (round === 1) {
      assert.equal(report.verdict,"BLOCKED");
      assert.deepEqual(run("status").availableDecisions, ["hold"]);
      assert.match(run("status").next, /revise/);
      assert.equal(report.numericRunHistory, undefined); // Execution IDs already live in the case journal.
      assert.ok(report.unchecked.some((item) => item.note.includes("differs from the artifact")));
      run("close", ["--file",file("close",close)],1);
    } else {
      assert.deepEqual(run("status").availableDecisions, ["hold", "release"]);
      assert.equal(report.regression.fixed,1);
      assert.equal(report.verdict,"CLEAN");
      assert.equal(run("inspect", ["--round","1"]).artifactId,prior);
      run("close", ["--file",file("close",close)]);
      assert.equal(run("ledger").rounds.length,2);
    }
    prior = state.artifactId;
  }
});

test("a date correction requires fresh executions even when the first calculation matched", (t) => {
  const { root, file, run, receipt } = workspace(t, full);
  function readers(round) {
    for (const lens of full.lenses) {
      run("handoff", ["--lens", lens]);
      const form = receipt(lens, "R" + round + lens);
      if (round === 1 && lens === "consistency") {
        form.findings[1] = { criterion: "due", status: "FAIL", quote: "Monday", note: "Which Monday?" };
      }
      run("receipt", ["--file", file("reader", form)]);
    }
  }
  const submit = (kind, data, code = 0) => run(kind, ["--file", file("record", data)], code);
  const calculation = (artifactId, executionId) => ({ artifactId, executionId, criterion: "sum",
    inputs: "1 and 2", method: "addition", result: "3", matchesArtifact: true, note: "Total checked" });
  function correction(round, replacement) {
    const previousId = run("records").find((item) => item.target === "evidence").recordId;
    return { round, previousId, artifactId: replacement.artifactId, target: "evidence",
      operator: "Coordinator", reason: "Corrected run reference", replacement };
  }
  readers(1);
  const first = run("status").artifactId;
  submit("evidence", calculation(first, "Original"));
  submit("correct", correction(1, calculation(first, "Updated")));
  run("assess", [], 2);
  const { artifactId, tip: revisionTip } = run("version", ["--artifact", file("revision", "Evidence total 3 on Monday 10 June")]);
  assert.equal(run("template", ["--bind-case", "--lens", "evidence"]).caseVersionId, revisionTip);
  assert.equal(run("evidence-template", ["--criterion", "sum"]).caseVersionId, revisionTip);
  readers(2);
  const tip = run("audit");
  for (const id of ["original", "UPDATED"]) {
    assert.match(submit("evidence", calculation(artifactId, id), 1), /fresh operator/);
    assert.deepEqual(run("audit"), tip);
  }
  // Earlier versions accepted a reused calculation and finalized this round.
  const path = join(root, "prior-version");
  run("backup", ["--file", path]);
  const legacy = JSON.parse(readFileSync(path, "utf8"));
  for (const [kind, data] of [["evidence", calculation(artifactId, "Updated")], ["assess", {}]]) {
    const event = { format: legacy.format, seq: legacy.events.length + 1, previous: legacy.tip,
      time: new Date().toISOString(), kind, data };
    legacy.tip = createHash("sha256").update(JSON.stringify(event)).digest("hex");
    legacy.events.push({ ...event, digest: legacy.tip });
  }
  const resumed = join(root, "resumed");
  run("restore", ["--file", file("previous", legacy), "--expect-tip", legacy.tip], 0, resumed);
  assert.deepEqual(run("status", [], 0, resumed).staleCalculations, ["sum"]);
  assert.deepEqual(run("status", [], 0, resumed).availableDecisions, ["hold"]);
  const old = run("preview", [], 2, resumed);
  assert.deepEqual(old.releaseBlockedByCalculations, ["sum"]);
  assert.match(run("assess", [], 1, resumed), /correct reused/);
  const release = { decision: "release", operator: "Owner", reason: "Reviewed", reportId: old.reportId, acknowledgeNotes: false };
  assert.match(run("close", ["--file", file("release", release)], 1, resumed), /correct reused/);
  assert.equal(run("audit", [], 0, resumed).tip, legacy.tip);

  const fresh = calculation(artifactId, "NewRun");
  submit("evidence", fresh);
  const clean = run("assess");
  assert.equal(clean.report.verdict, "CLEAN");
  const assessed = run("audit");
  assert.match(submit("correct", correction(2, calculation(artifactId, "Updated")), 1), /fresh operator/);
  assert.deepEqual(run("audit"), assessed);
  assert.deepEqual(run("assess"), clean);
  const backup = join(root, "saved");
  const restored = join(root, "restored");
  run("backup", ["--file", backup]);
  run("restore", ["--file", backup, "--expect-tip", assessed.tip], 0, restored);
  assert.deepEqual(run("audit", [], 0, restored), assessed);
  assert.deepEqual(run("assess", [], 0, restored), clean);
});

test("incomplete work can be closed explicitly on hold; journal damage fails closed", (t) => {
  const { dir, root, run, file } = workspace(t);
  const { reportId } = run("preview");
  const hold = { reportId, decision:"hold", operator:"Reviewer", reason:"missing receipt", acknowledgeNotes:true };
  run("close", ["--file", file("hold",hold)]);
  const bookmark = run("audit");
  assert.equal(run("ledger").decision,"hold");
  const saved = join(root,"backup");
  run("backup", ["--file",saved]);
  const bundle = JSON.parse(readFileSync(saved));
  bundle.events[1].data.artifact = "changed";
  run("restore",["--file",file("damaged",bundle)],1,join(root,"badrestore"));
  rmSync(join(dir, "00003.json"));
  assert.match(run("audit",["--expect-tip",bookmark.tip],1), /differs/);
  rmSync(join(dir,"00001.json"));
  assert.match(run("audit",[],1), /gap/);
});

test("audit refuses an event alias to the same valid bytes inside its journal", (t) => {
  const { dir, run } = workspace(t);
  const first = join(dir, "00001.json");
  const pending = ".pending-" + randomUUID();
  const verified = run("audit");
  copyFileSync(first, join(dir, pending));
  assert.deepEqual(run("audit"), verified);
  rmSync(first);
  symlinkSync(pending, first);
  const diagnostic = run("audit", [], 1);
  assert.match(diagnostic, /^cold-read case: ELOOP:/);
  assert.ok(diagnostic.includes(first));
});

test("concurrent dispatch with a pinned tip has one winner and creates a replayable journal",async (t) => {
  const { dir, run } = workspace(t);
  const tip = run("audit").tip;
  const execute = () => new Promise((resolve,reject) => {
    const child = spawn(process.execPath,[cli,"handoff","--case",dir,"--lens","all","--expect-tip",tip],{stdio:"ignore"});
    child.once("error",reject);
    child.once("exit",resolve);
  });
  const statuses = await Promise.all([execute(),execute(),execute()]);
  assert.deepEqual(statuses.sort(),[0,1,1]);
  assert.equal(run("audit").events,3);
});


test("bound receipts are filed together or not at all, including on a restored journal", (t) => {
  const { root, run, file, receipt } = workspace(t, full);
  const inputs = full.lenses.map((lens) => {
    run("handoff", ["--lens", lens]);
    const { caseVersionId } = run("template", ["--lens", lens, "--bind-case"]);
    return { ...receipt(lens, lens), caseVersionId };
  });
  const [first, second, third] = inputs;
  const before = run("audit");
  const submit = (rows, code = 0, dir) => run("receipt-set", rows.flatMap((row, i) =>
    ["--receipt", file("row-" + i, row)]), code, dir);
  for (const bad of [first, { ...third, reader: first.reader.toUpperCase() },
    { ...third, caseVersionId: "0".repeat(64) }, receipt(third.lens, third.reader), "incomplete"]) {
    submit([first, second, bad], 1);
    assert.deepEqual(run("audit"), before);
  }
  submit([first], 1);
  const saved = submit(inputs);
  assert.deepEqual(saved.pendingReceipt, []);
  assert.equal(run("audit").events, before.events + 1);
  assert.equal(run("history").at(-1).kind, "receipt-set");
  const backup = join(root, "receipts-backup");
  const copy = join(root, "restored");
  run("backup", ["--file", backup]);
  run("restore", ["--file", backup, "--expect-tip", saved.tip], 0, copy);
  assert.equal(submit([third, first, second], 0, copy).tip, saved.tip);
  submit([first, first], 1, copy);
  submit([first, { ...third, reader: "Changed" }], 1, copy);
  assert.deepEqual(run("audit", [], 0, copy), run("audit"));
  assert.deepEqual(run("inspect", ["--round", "1"], 0, copy).receipts,
    inputs.map(({ caseVersionId, ...item }) => item));
});

test("a calculation set commits once, survives restore and checks every revised run", (t) => {
  const rubric = { ...full, criteria: [...full.criteria, { id: "tax", rule: "Check the tax.", numeric: true }] };
  const { root, run, file, receipt } = workspace(t, rubric);
  const record = (criterion, executionId, matchesArtifact = true) => ({
    ...run("evidence-template", ["--criterion", criterion]), executionId, inputs: "1 and 2",
    method: "addition", result: "3", matchesArtifact, note: "Recalculated independently"
  });
  const submit = (items, code = 0, dir) => run("evidence-set", items.flatMap((row, i) =>
    ["--evidence", file("calculation-" + i, row)]), code, dir);
  const sum = record("sum", "Total");
  const tax = record("tax", "Tax", false);
  const before = run("audit");
  for (const bad of [sum, { ...tax, caseVersionId: undefined }, { ...tax, caseVersionId: "0".repeat(64) },
    { ...tax, matchesArtifact: null }, { ...tax, criterion: "due" }, "incomplete"]) {
    submit([sum, bad], 1);
    assert.deepEqual(run("audit"), before);
  }
  const saved = submit([sum, tax]);
  assert.deepEqual(saved.pendingEvidence, []);
  assert.equal(run("audit").events, before.events + 1);
  assert.equal(run("history").at(-1).kind, "evidence-set");
  const backup = join(root, "backup");
  const copy = join(root, "restored");
  run("backup", ["--file", backup]);
  run("restore", ["--file", backup, "--expect-tip", saved.tip], 0, copy);
  assert.equal(submit([tax, sum], 0, copy).tip, saved.tip);
  submit([{ ...tax, matchesArtifact: true }, sum], 1, copy);
  assert.deepEqual(run("audit", [], 0, copy), run("audit"));
  for (const lens of rubric.lenses) {
    run("handoff", ["--lens", lens]);
    run("receipt", ["--file", file("reader", receipt(lens, lens))]);
  }
  assert.equal(run("assess", [], 2).report.verdict, "BLOCKED");
  run("version", ["--artifact", file("revised", "Total 3 plus tax 3")]);
  const fresh = record("tax", "NewTax");
  const revised = run("audit");
  assert.match(submit([fresh, record("sum", "TOTAL")], 1), /fresh operator/);
  assert.deepEqual(run("audit"), revised);
  run("evidence", ["--file", file("single", fresh)]);
  assert.deepEqual(submit([fresh, record("sum", "NewSum")]).pendingEvidence, []);
  assert.equal(run("history").at(-1).kind, "evidence");
});

test("a receipt set can finish an intake started with a single file", (t) => {
  const { run, file, receipt } = workspace(t, full);
  const files = full.lenses.map((lens) => {
    run("handoff", ["--lens", lens]);
    const { caseVersionId } = run("template", ["--lens", lens, "--bind-case"]);
    return file(lens, { ...receipt(lens, lens), caseVersionId });
  });
  run("receipt", ["--file", files[0]]);
  const submit = (...paths) => run("receipt-set", paths.flatMap((path) => ["--receipt", path]));
  assert.deepEqual(submit(...files.slice(0, 2)).pendingReceipt, ["brief"]);
  assert.deepEqual(submit(...files).pendingReceipt, []);
  assert.deepEqual(run("history").slice(-3).map((r) => r.kind), ["receipt", "receipt", "receipt"]);
});

test("a correction form retrieves only the selected active record and follows a correction after restore", (t) => {
  const { root, run, receipt, file } = workspace(t, full);
  for (const lens of full.lenses) {
    run("handoff", ["--lens", lens]);
    run("receipt", ["--file", file(lens, receipt(lens, "Reader" + lens))]);
  }
  const calculation = { ...run("evidence-template", ["--criterion", "sum"]), executionId: "CalcA",
    inputs: "2 and 1", method: "sum", result: "3", matchesArtifact: true, note: "ADDITION" };
  run("evidence", ["--file", file("numbers", calculation)]);
  const { reportId } = run("assess");
  const before = run("audit");
  const args = ["--lens", "brief"];
  const form = run("correct-template", args);
  assert.equal(form.previousId, run("records").find((r) => r.key === "brief").recordId);
  assert.equal(form.replacement.reader, "Readerbrief");
  assert.equal(form.operator, "");
  assert.equal(form.reason, "");
  assert.doesNotMatch(JSON.stringify(form), /Readerconsistency|Readerevidence|ADDITION|private original request|Evidence total/);
  assert.deepEqual(run("correct-template", ["--criterion", "sum"]).replacement, calculation);
  for (const invalid of [[], ["--criterion", "due"], ["--lens", "all"], [...args, "--criterion", "sum"]]) {
    run("correct-template", invalid, 1);
  }
  assert.deepEqual(run("audit"), before);
  form.operator = "Operator";
  form.reason = "Transcribed the original note.";
  form.replacement.findings[0].note = "The brief includes all terms.";
  const edit = ["--file", file("edit", form), "--bind-case"];
  const forecast = run("correct-preview", edit);
  assert.equal(forecast.wouldRecord, true);
  assert.equal(forecast.wouldReopenAssessment, true);
  assert.deepEqual(forecast.wouldMakeStale, []);
  assert.deepEqual(run("audit"), before);
  const numeric = { ...run("correct-template", ["--criterion", "sum"]), operator: "Op", reason: "Wrong sum" };
  Object.assign(numeric.replacement, { matchesArtifact: false, result: "4" });
  const mismatch = run("correct-preview", ["--file", file("numeric-edit", numeric), "--bind-case"]);
  assert.equal(mismatch.projectedVerdict, "BLOCKED");
  assert.equal(mismatch.wouldChangeReceipt, false);
  assert.deepEqual(run("audit"), before);
  const { tip } = run("correct", [...edit, "--expect-tip", forecast.caseTip]);
  assert.equal(run("correct-preview", edit).wouldRecord, false);
  const backup = join(root, "changed");
  const copy = join(root, "copy");
  run("backup", ["--file", backup]);
  run("restore", ["--file", backup, "--expect-tip", tip], 0, copy);
  const active = run("correct-template", args, 0, copy);
  assert.deepEqual(active.replacement, form.replacement);
  assert.notEqual(active.previousId, form.previousId);
  assert.equal(active.previousId, run("records", [], 0, copy).find((r) => r.key === "brief").recordId);
  assert.notEqual(run("assess").reportId, reportId);
  const decision = { ...run("decision-template"), operator:"Operator", decision:"hold", reason:"Completed review" };
  run("close", ["--file", file("close", decision)]);
  run("correct-template", args, 1);
});

test("recover only the requested review input from a pinned restore before drafting", (t) => {
  const { root, file, run } = workspace(t);
  const from = join(root, "before-draft");
  const copy = join(root, "restored");
  const brief = "\uFEFFInclude a total.\r\n";
  const rubric = file("full.json", full);
  run("init", ["--rubric", rubric, "--request", file("request", brief)], 0, from);
  const backup = join(root, "retained");
  const { tip } = run("backup", ["--file", backup], 0, from);
  run("restore", ["--file", backup, "--expect-tip", tip], 0, copy);
  const out = join(root, "recovered");
  const args = ["--input", "brief", "--out", out];
  const pin = ["--expect-tip", tip];
  run("recover-input", args, 1, copy);
  run("recover-input", [...args, "--expect-tip", "0".repeat(64)], 1, copy);
  run("recover-input", [...args, "--expect-tip", run("audit").tip], 1); // LITE has no brief.
  assert.deepEqual(run("recover-input", [...args, ...pin], 0, copy), {
    tip, briefId: createHash("sha256").update(brief).digest("hex")
  });
  const frozen = ["--input", "frozen", ...pin, "--out"];
  run("recover-input", [...frozen, out], 1, copy);
  assert.deepEqual(readFileSync(out), Buffer.from(brief));
  const result = run("recover-input", [...frozen, out + ".json"], 0, copy);
  const freeze = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/review.mjs", import.meta.url)), "freeze", "--rubric", rubric]);
  assert.equal(freeze.status, 0);
  assert.deepEqual(readFileSync(out + ".json"), freeze.stdout);
  assert.deepEqual(result, { tip, rubricId: JSON.parse(freeze.stdout).rubricId });
  assert.deepEqual(run("audit", [], 0, copy), { tip, verified: true, events: 1 });
});

test("recover a private draft byte for byte from a pinned restore without exporting the journal", (t) => {
  const draft = "\uFEFFTotal 420\r\nDue 7 May\r\n";
  const { root, dir, file, run } = workspace(t, full, draft);
  const backup = join(root, "retained");
  const copy = join(root, "copy");
  const { tip } = run("backup", ["--file", backup]);
  run("restore", ["--file", backup, "--expect-tip", tip], 0, copy);
  const out = join(root, "recovered.md");
  const recover = (args, code) => run("recover-draft", args, code, copy);
  const args = ["--round", "1", "--out", out];
  const pin = ["--expect-tip", tip];
  recover(args, 1);
  recover([...args, "--expect-tip", "0".repeat(64)], 1);
  recover(["--round", "2", "--out", out, ...pin], 1);
  recover(["--round", "1", "--out", join(dir, "extra"), ...pin], 1);
  assert.equal(run("audit").tip, tip);
  assert.deepEqual(recover([...args, ...pin], 0), {
    tip, round: 1, artifactId: createHash("sha256").update(draft).digest("hex")
  });
  assert.deepEqual(readFileSync(out), Buffer.from(draft));
  file("recovered.md", "newer work");
  recover([...args, ...pin], 1);
  assert.equal(readFileSync(out, "utf8"), "newer work");
  assert.equal(run("audit", [], 0, copy).tip, tip);
});

test("preview a correction that changes the verdict and invalidates a pending request", (t) => {
  const { run, file, receipt } = workspace(t);
  run("handoff", ["--lens", "all"]);
  run("receipt", ["--file", file("receipt", receipt("all", "Reader"))]);
  assert.equal(run("assess").report.verdict, "CLEAN");
  const { requestId } = run("finding-request", ["--lens", "all", "--criterion", "sum"]);
  const before = run("audit");
  const form = { ...run("correct-template", ["--lens", "all"]), operator: "Op", reason: "Missed failure" };
  const finding = form.replacement.findings[0];
  Object.assign(finding, { status: "FAIL", quote: "not in draft", note: "wrong total" });
  const args = () => ["--file", file("edit", form), "--bind-case"];
  run("correct-preview", args(), 1);
  finding.quote = "total 3";
  const forecast = run("correct-preview", args());
  assert.equal(forecast.projectedVerdict, "BLOCKED");
  assert.equal(forecast.wouldReopenAssessment, true);
  assert.deepEqual(forecast.wouldMakeStale.map((r) => r.requestId), [requestId]);
  assert.deepEqual(run("audit"), before);
  const { tip, ...status } = run("correct", [...args(), "--expect-tip", forecast.caseTip]);
  assert.deepEqual(status, forecast.projectedStatus);
  assert.equal(run("preview", [], 2).report.verdict, forecast.projectedVerdict);
  run("correct-preview", [...args(), "--expect-tip", before.tip], 1);
  assert.equal(run("audit").tip, tip);
});
