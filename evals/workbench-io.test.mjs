import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cli, fixture } from "./support/delivery-case.mjs";

const marked = (value) => "\uFEFF" + JSON.stringify(value) + "\r\n";
const artifact = "\uFEFFTotal 20. Due May 3.\r\n";
const limit = 5 * 1024 * 1024;

test("explicitly empty evidence and prior paths stop assessment before a verdict", (t) => {
  const f = fixture(t);
  const rubric = fileURLToPath(new URL("../review/rubric.json", import.meta.url));
  const options = {
    frozen: f.put("frozen", cli("review", "freeze", { rubric })),
    artifact: f.put("draft", artifact), request: f.put("request", "Check total"),
    round: "1", receipts: f.put("empty", [])
  };
  assert.equal(cli("review", "assess", options, 2).verdict, "BLOCKED");
  for (const key of ["numeric-evidence", "prior"]) {
    const error = cli("review", "assess", { ...options, [key]: "" }, 1);
    assert.ok(error.includes("missing --" + key));
  }
});

test("a checkout reached through a symlink still blocks and still runs the evals", (t) => {
  const f = fixture(t);
  const checkout = join(f.root, "checkout");
  symlinkSync(fileURLToPath(new URL("..", import.meta.url)), checkout);
  const run = (...args) => spawnSync(process.execPath, args, { encoding: "utf8" });
  const frozen = f.put("frozen", cli("review", "freeze", { rubric: join(checkout, "review/rubric.json") }));
  const blocked = run(join(checkout, "scripts/review.mjs"), "assess", "--frozen", frozen, "--artifact", f.put("draft", artifact),
    "--request", f.put("request", "Check total"), "--round", "1", "--receipts", f.put("empty", []));
  assert.equal(blocked.status, 2, blocked.stderr);
  assert.equal(JSON.parse(blocked.stdout).verdict, "BLOCKED");
  const evals = run(join(checkout, "evals/runner.mjs"));
  assert.equal(evals.status, 0, evals.stderr);
  assert.match(evals.stdout, /[1-9]\d* passed, 0 failed/);
});

for (const target of ["receipt", "evidence"]) {
  test("full-size " + target + " survives correction, retry and restore", (t) => {
    const f = fixture(t);
    const rubric = fileURLToPath(new URL("../review/rubric.json", import.meta.url));
    const run = (verb, options, code) => f.run("source", verb, options, code);
    run("init", { rubric, request: f.put("brief", "Check date and total") });
    run("version", { artifact: f.put("draft", artifact) });
    const isReceipt = target === "receipt";
    const selector = isReceipt ? { lens: "evidence" } : { criterion: "sum" };
    let record;
    if (isReceipt) {
      run("handoff", selector);
      record = run("template", selector);
      record.reader = "Reader";
      record.findings = record.findings.map(({ criterion }) => ({ criterion, status: "PASS", note: "Checked" }));
    } else {
      record = { ...run("evidence-template", selector), executionId: "Calc", inputs: "12,8",
        method: "Add", result: "20", matchesArtifact: true, note: "Checked" };
    }
    const row = isReceipt ? record.findings[0] : record;
    row.note += "n".repeat(limit - Buffer.byteLength(JSON.stringify(record)));
    const tip = run(target, { file: f.put("original", record) }).tip;
    const path = fileURLToPath(new URL("../scripts/case.mjs", import.meta.url));
    const form = spawnSync(process.execPath, [path, "correct-template", "--case", join(f.cases, "source"),
      ...Object.entries(selector).flatMap(([k, v]) => ["--" + k, v])], { encoding: "utf8", maxBuffer: 2 * limit });
    assert.equal(form.status, 0, form.stderr);
    assert.ok(Buffer.byteLength(form.stdout) > limit);
    const edit = JSON.parse(form.stdout);
    edit.operator = "Editor";
    edit.reason = "Clarified the note.";
    const replacement = isReceipt ? edit.replacement.findings[0] : edit.replacement;
    const original = replacement.note;
    replacement.note += "x".repeat(1024);
    run("correct", { file: f.put("oversize", edit) }, 1);
    assert.equal(run("audit").tip, tip);
    replacement.note = "A" + original.slice(1);
    const file = f.put("edit", JSON.stringify(edit, null, 2));
    assert.equal(run("correct-preview", { file }).wouldRecord, true);
    assert.equal(run("audit").tip, tip);
    const amended = run("correct", { file }).tip;
    assert.notEqual(amended, tip);
    const backup = join(f.root, "backup");
    run("backup", { file: backup });
    f.run("copy", "restore", { file: backup, "expect-tip": amended });
    assert.equal(f.run("copy", "correct", { file }).tip, amended);
  });
}

test("marked JSON manifest and backup preserve exact draft bytes and tip", (t) => {
  const f = fixture(t);
  const item = f.seal("memo", artifact);
  writeFileSync(join(f.files, item.name), artifact);
  f.descriptor([item]);
  const ready = f.check();
  f.put("manifest.json", marked({ format: "cold-read.delivery/1", entries: [item] }));
  assert.deepEqual(f.check(), ready);
  const file = join(f.root, "backup");
  f.run("memo", "backup", { file });
  const copy = f.put("marked", "\uFEFF" + readFileSync(file, "utf8"));
  f.run("copy", "restore", { file: copy, "expect-tip": item.tip });
  assert.equal(f.run("copy", "inspect", { round: "1" }).artifact, artifact);
});

test("a replacement accepts a marked edit plan and refuses two destinations before writing", (t) => {
  const f = fixture(t);
  const item = f.seal("memo", artifact);
  const evidence = f.put("reference", "Date changed");
  const form = f.run("memo", "withdraw-template", { "expect-tip": item.tip, "operator-record": f.put("operator", "Op"),
    "evidence-record": evidence, "reason-code": "artifact-error" });
  const { tip } = f.run("memo", "withdraw", { file: f.put("decision", form) });
  const plan = { changes: [{ criterion: "date", before: "May 3", after: "May 4" }] };
  const args = { prior: join(f.cases, item.case), "prior-tip": tip, evidence };
  const dirs = ["a", "b"].map((name) => join(f.cases, name));
  const error = cli("replacement", "start", { ...args, case: dirs, plan: f.put("plan", plan) }, 1);
  assert.match(error, /--case.*once/);
  assert.ok(dirs.every((dir) => !existsSync(dir)));
  const result = cli("replacement", "start", { ...args, case: dirs[0], plan: f.put("edited", marked(plan)) });
  assert.equal(result.withdrawalTip, tip);
});

test("reconciliation rejects repeated source options and accepts marked worksheet inputs", (t) => {
  const f = fixture(t);
  const left = f.seal("first", artifact, "release", "Left");
  const right = f.seal("second", artifact, "release", "Right");
  const args = { left: join(f.cases, left.case), "left-tip": left.tip,
    right: join(f.cases, right.case), "right-tip": right.tip };
  const out = join(f.root, "packet");
  const error = cli("reconcile", "prepare", { ...args, left: [args.right, args.left], out }, 1);
  assert.match(error, /--left.*once/);
  assert.equal(existsSync(out), false);
  const { packetId } = cli("reconcile", "prepare", { ...args, out });
  const packet = f.put("marked", "\uFEFF" + readFileSync(out, "utf8"));
  const worksheet = cli("reconcile", "worksheet", { packet, "expect-id": packetId });
  assert.deepEqual(worksheet.items, []);
  const decision = f.put("decision", marked({ ...worksheet, operatorRef: "a".repeat(64), disposition: "reviewed" }));
  const result = cli("reconcile", "resolve", { ...args, packet, "expect-id": packetId, decision, out: join(f.root, "result") });
  assert.equal(result.disposition, "reviewed");
});
