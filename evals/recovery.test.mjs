import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/case.mjs", import.meta.url));
const lenses = ["evidence", "brief"];
const request = "Check the line items privately.";

function openReview(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "cold-case-recovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "case");
  function input(name, value) {
    const path = join(root, name);
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
    return path;
  }
  function run(verb, args = [], expected = 0, target = dir) {
    const result = spawnSync(process.execPath, [cli, verb, "--case", target, ...args], { encoding: "utf8" });
    assert.equal(result.status, expected, verb + "\n" + result.stderr + result.stdout);
    return expected === 1 ? result.stderr : JSON.parse(result.stdout);
  }

  const rubric = { tier: "FULL", lenses, criteria: [
    { id: "total", rule: "The total is the sum of all line items.", numeric: true },
    { id: "currency", rule: "Every amount specifies currency." },
    { id: "due", rule: "The due date is specified." }
  ] };
  run("init", ["--rubric", input("rubric", rubric), "--request", input("request", request)]);
  function version(text, expected = 0) {
    return run("version", ["--artifact", input("artifact", text)], expected);
  }
  function importRecord(kind, record, expected = 0) {
    return run(kind, ["--file", input("record", record)], expected);
  }
  function receipts(round, quotedFailure = false) {
    const records = {};
    for (const lens of lenses) {
      const packet = run("handoff", ["--lens", lens]);
      assert.deepEqual(Object.keys(packet).sort(), lens === "brief" ? ["artifact", "request"] : ["artifact", "lens", "rubric"]);
      assert.doesNotMatch(JSON.stringify(packet), /ReaderPrivate|WorksheetPrivate|PrivateCorrection/);
      const form = run("template", ["--lens", lens]);
      form.reader = "ReaderPrivate" + lens + round;
      form.findings = form.findings.map(({ criterion }) => ({ criterion, status: "PASS", note: "ReaderPrivate checked the draft" }));
      if (quotedFailure && lens === "evidence") {
        form.findings[0] = { criterion: "total", status: "FAIL", quote: "6 USD", note: "The rows sum to 5." };
      }
      importRecord("receipt", form);
      records[lens] = form;
    }
    return records;
  }
  return { root, dir, input, run, importRecord, version, receipts };
}

const original = "Rows 2 USD and 3 USD. Total 6 USD, due Thursday.";
const revised = "Rows 2 USD and 3 USD. Total 5 USD, due Thursday.";
function calculation(artifactId, matchesArtifact, executionId) {
  return { criterion: "total", artifactId, executionId, inputs: "2 USD and 3 USD",
    method: "WorksheetPrivate independently added both rows", result: "5 USD",
    note: "WorksheetPrivate compared the stated total", matchesArtifact };
}

test("a FULL numeric-only block admits a revised artifact and requires the disputed calculation again", (t) => {
  const { root, run, input, importRecord, version, receipts } = openReview(t);
  const first = version(original);
  receipts(1);
  const firstCalc = calculation(first.artifactId, false, "RunOne");
  importRecord("evidence", firstCalc);
  const blocked = run("assess", [], 2);
  assert.equal(blocked.report.verdict, "BLOCKED");
  assert.deepEqual(blocked.report.failures, []);
  version(original, 1);
  const second = version(revised);
  assert.notEqual(second.artifactId, first.artifactId);
  receipts(2);
  importRecord("evidence", firstCalc, 1);
  const preview = run("preview", [], 2);
  assert.deepEqual(preview.report.numericRegression, { required: ["total"], fixed: [], unresolved: ["total"] });
  run("assess", [], 1);
  importRecord("evidence", calculation(second.artifactId, true, "RunOne"), 1);

  // Explore both outcomes from the same pinned second-round state.
  const backup = join(root, "before-recompute");
  const { tip } = run("backup", ["--file", backup]);
  const other = join(root, "still-disputed");
  run("restore", ["--file", backup, "--expect-tip", tip], 0, other);
  const renewedMismatch = calculation(second.artifactId, false, "RunMismatch");
  run("evidence", ["--file", input("mismatch", renewedMismatch)], 0, other);
  const disputed = run("assess", [], 2, other);
  assert.equal(disputed.report.verdict, "BLOCKED");
  assert.deepEqual(disputed.report.numericRegression, { required: ["total"], fixed: [], unresolved: ["total"] });
  run("version", ["--artifact", input("third", revised + " Updated.")], 1, other);

  importRecord("evidence", calculation(second.artifactId, true, "RunTwo"));
  const clean = run("assess");
  assert.equal(clean.report.verdict, "CLEAN");
  assert.deepEqual(clean.report.numericRegression, { required: ["total"], fixed: ["total"], unresolved: [] });
  assert.deepEqual(run("inspect", ["--round", "1"]).report, blocked.report);
  assert.equal(run("inspect", ["--round", "2"]).report.verdict, "CLEAN");
});

test("corrections preserve provenance, invalidate a finalized decision and restore exactly", (t) => {
  const { root, input, run, importRecord, version, receipts } = openReview(t);
  const { artifactId } = version(original);
  const first = receipts(1);
  const record = (target, key) => run("records").find((r) => r.target === target && r.key === key);
  const receiptRef = record("receipt", "evidence");
  assert.match(receiptRef.recordId, /^[0-9a-f]{64}$/);
  const correctedReceipt = structuredClone(first.evidence);
  correctedReceipt.findings[0].note = "PrivateCorrection verified the itemized figures.";
  function amend(target, previousId, replacement) {
    return { target, previousId, round: 1, artifactId, operator: "OperatorPrivate",
      reason: "PrivateCorrection transcribed the original evidence incorrectly.", replacement };
  }
  const receiptFix = amend("receipt", receiptRef.recordId, correctedReceipt);
  const originalTip = run("audit").tip;
  importRecord("correct", { ...receiptFix, previousId: "0".repeat(64) }, 1);
  importRecord("correct", { ...receiptFix, reason: "" }, 1);
  importRecord("correct", { ...receiptFix, artifactId: "0".repeat(64) }, 1);
  importRecord("correct", { ...receiptFix, replacement: first.brief }, 1);
  assert.equal(run("audit").tip, originalTip);
  run("correct", ["--file", input("fix", receiptFix), "--expect-tip", originalTip]);
  assert.notEqual(record("receipt", "evidence").recordId, receiptRef.recordId);
  run("correct", ["--file", input("stale-tip", receiptFix), "--expect-tip", originalTip], 1);
  importRecord("correct", { ...receiptFix, replacement: first.evidence }, 1);
  const packet = run("handoff", ["--lens", "evidence"]);
  assert.deepEqual(Object.keys(packet).sort(), ["artifact", "lens", "rubric"]);
  assert.doesNotMatch(JSON.stringify(packet), /ReaderPrivate|PrivateCorrection|OperatorPrivate|previousId|corrections/);

  const disputed = calculation(artifactId, false, "CalcA");
  importRecord("evidence", disputed);
  const initial = run("assess", [], 2);
  const calcRef = record("evidence", "total");
  const fixed = { ...disputed, inputs: "3 USD and 3 USD", result: "6 USD",
    note: "WorksheetPrivate verified corrected inputs.", executionId: "CalcB", matchesArtifact: true };
  const evidenceFix = amend("evidence", calcRef.recordId, fixed);
  importRecord("correct", evidenceFix);
  const reopened = run("preview");
  assert.equal(reopened.finalized, false);
  assert.equal(reopened.report.verdict, "CLEAN");
  assert.notEqual(reopened.reportId, initial.reportId);
  const decision = { reportId: initial.reportId, decision: "release", operator: "OperatorPrivate",
    reason: "PrivateCorrection checked the worksheet", acknowledgeNotes: false };
  importRecord("close", decision, 1);
  const current = run("assess");
  importRecord("close", decision, 1);
  importRecord("close", { ...decision, reportId: current.reportId });
  const sealed = run("audit");
  const activeEvidence = record("evidence", "total");
  importRecord("correct", amend("evidence", activeEvidence.recordId, disputed), 1);
  assert.deepEqual(run("audit"), sealed);

  const inspect = run("inspect", ["--round", "1"]);
  assert.equal(inspect.corrections.length, 2);
  for (const [i, correction, previous, savedReport] of [
    [0, receiptFix, first.evidence, null], [1, evidenceFix, disputed, initial.report]
  ]) {
    const entry = inspect.corrections[i];
    for (const field of ["target", "operator", "reason", "previousId", "replacement"]) {
      assert.deepEqual(entry[field], correction[field], field);
    }
    assert.deepEqual(entry.original, previous);
    assert.deepEqual(entry.savedReport, savedReport);
  }
  const ledger = run("ledger");
  assert.doesNotMatch(JSON.stringify(ledger), /PrivateCorrection|ReaderPrivate|WorksheetPrivate|OperatorPrivate|CalcA|CalcB|6 USD|previousId|corrections/);
  const log = run("history");
  assert.equal(log.filter((e) => e.kind === "correct").length, 2);
  const backup = join(root, "corrected-backup");
  run("backup", ["--file", backup]);
  const restored = join(root, "recovered");
  run("restore", ["--file", backup, "--expect-tip", sealed.tip], 0, restored);
  assert.deepEqual(run("history", [], 0, restored), log);
  assert.deepEqual(run("audit", [], 0, restored), sealed);
  assert.deepEqual(run("inspect", ["--round", "1"], 0, restored), inspect);
  assert.deepEqual(run("ledger", [], 0, restored), ledger);
});

test("resuming a 2.0 round in progress preserves the old journal and enforces fresh numeric evidence", (t) => {
  const { root, run, input, importRecord, version, receipts } = openReview(t);
  const first = version(original);
  receipts(1, true);
  importRecord("evidence", calculation(first.artifactId, false, "LegacyCalc"));
  run("assess", [], 2);
  const path = join(root, "before-upgrade");
  run("backup", ["--file", path]);
  const bundle = JSON.parse(readFileSync(path, "utf8"));
  // In 2.0 a second artifact had the same event kind as the first.
  const entry = { format: bundle.format, seq: bundle.events.length + 1, previous: bundle.tip,
    time: new Date().toISOString(), kind: "version", data: { artifact: revised } };
  const digest = createHash("sha256").update(JSON.stringify(entry)).digest("hex");
  bundle.events.push({ ...entry, digest });
  bundle.tip = digest;
  const target = join(root, "legacy-in-progress");
  run("restore", ["--file", input("legacy-backup", bundle), "--expect-tip", digest], 0, target);
  const before = run("history", [], 0, target);
  assert.equal(before.at(-1).digest, digest);
  assert.equal(run("status", [], 0, target).migrationRequired, true);
  run("handoff", ["--lens", "evidence"], 1, target);
  run("assess", [], 1, target);
  run("upgrade", ["--expect-tip", "0".repeat(64)], 1, target);
  const preserved = join(root, "archived-legacy");
  assert.equal(run("backup", ["--file", preserved], 0, target).tip, digest);
  assert.deepEqual(JSON.parse(readFileSync(preserved, "utf8")), bundle);
  run("upgrade", ["--expect-tip", digest], 0, target);
  assert.notEqual(run("status", [], 0, target).migrationRequired, true);
  const upgraded = run("history", [], 0, target);
  assert.deepEqual(upgraded.slice(0, -1), before);
  assert.equal(upgraded.at(-1).kind, "upgrade");
  for (const lens of lenses) {
    run("handoff", ["--lens", lens], 0, target);
    const form = run("template", ["--lens", lens], 0, target);
    form.reader = "Fresh" + lens;
    form.findings = form.findings.map(({ criterion }) => ({ criterion, status: "PASS", note: "checked revised draft" }));
    run("receipt", ["--file", input("legacy-receipt", form)], 0, target);
  }
  assert.equal(run("preview", [], 2, target).report.verdict, "BLOCKED");
  run("assess", [], 1, target);
  const second = run("status", [], 0, target);
  run("evidence", ["--file", input("fresh-run", calculation(second.artifactId, true, "NewCalc"))], 0, target);
  assert.equal(run("assess", [], 0, target).report.verdict, "CLEAN");
  assert.deepEqual(run("history", [], 0, target).slice(0, before.length), before);
});
