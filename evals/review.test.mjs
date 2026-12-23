import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, truncateSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { assess, freeze, ledger, packet, template } from "../scripts/review.mjs";

const request = "Prepare a short invoice.";
const artifact = "Price: 300\nPay by Friday.\n";
const criteria = [
  { id: "price", rule: "Price matches its inputs.", numeric: true },
  { id: "date", rule: "Deadline is unambiguous." },
  { id: "scope", rule: "The agreement names the work." },
];
const full = { tier: "FULL", criteria, lenses: ["evidence", "consistency", "brief"], paidArithmetic: true };
const frozen = freeze(full);
const good = (lens, reader, text = artifact, round = 1) => {
  const t = template(frozen, text, round, lens, lens === "brief" ? request : undefined);
  return { ...t, reader, findings: t.findings.map(({ criterion }) => ({ criterion, status: "PASS", note: "Reviewed" })) };
};
const successful = () => [good("evidence", "Reader1"), good("consistency", "Reader2"), good("brief", "Reader3")];
const run = (changes = {}) => assess({ frozen, artifact, round: 1, receipts: successful(), request,
  numericEvidence: [{ criterion: "price", artifactId: template(frozen, artifact, 1, "evidence").artifactId, executionId: "Operator1", note: "Verified independently" }],
  ...changes });

test("assess accepts separate returned receipts with the same verdict as the combined array", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "cold-read-separate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  save("frozen.json", frozen);
  writeFileSync(join(dir, "draft.md"), artifact);
  writeFileSync(join(dir, "request.txt"), request);
  const receipts = successful();
  save("all.json", receipts);
  for (const receipt of receipts) save(receipt.lens + ".json", receipt);
  save("numeric.json", [{ criterion: "price", artifactId: receipts[0].artifactId,
    executionId: "Calc1", note: "Compared against the source.", matchesArtifact: true }]);
  const assessFiles = (...args) => spawnSync(process.execPath, [cli, "assess", "--frozen", "frozen.json",
    "--artifact", "draft.md", "--request", "request.txt", "--round", "1", "--numeric-evidence", "numeric.json",
    ...args], { cwd: dir, encoding: "utf8" });
  const separate = [...receipts].reverse().flatMap(({ lens }) => ["--receipt", lens + ".json"]);
  for (const mode of [[], ["--ledger"]]) {
    const combined = assessFiles("--receipts", "all.json", ...mode);
    const oneAtATime = assessFiles(...separate, ...mode);
    assert.equal(oneAtATime.status, 0, oneAtATime.stderr);
    assert.equal(oneAtATime.stdout, combined.stdout);
    assert.equal(JSON.parse(oneAtATime.stdout).verdict, "CLEAN");
  }
  const partial = assessFiles("--receipt", "evidence.json", "--receipt", "consistency.json", "--require-clean");
  assert.equal(partial.status, 2);
  assert.equal(JSON.parse(partial.stdout).verdict, "PASS WITH NOTES");
  save("old.json", { ...receipts[0], artifactId: "0".repeat(64) });
  for (const args of [[], ["--receipts", "all.json", ...separate], ["--receipt", "all.json"],
    ["--receipt", "evidence.json", "--receipt", "evidence.json"], ["--receipt", "old.json"], ["--receipt", "missing.json"]]) {
    const result = assessFiles(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
  }
});

test("assess errors identify receipt positions in file and array order", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "cold-read-positions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  save("frozen", frozen);
  writeFileSync(join(dir, "draft"), artifact);
  writeFileSync(join(dir, "request"), request);
  const [first, second, last] = successful().reverse();
  save("first", first);
  save("second", second);
  const files = ["--receipt", "first", "--receipt", "second", "--receipt", "last"];
  function refused(args, pattern) {
    const result = spawnSync(process.execPath, [cli, "assess", "--frozen", "frozen", "--artifact", "draft",
      "--request", "request", "--round", "1", "--ledger", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(result.stderr, /Reader|Private/);
  }
  for (const [invalid, pattern] of [
    [{ ...last, artifactId: "0".repeat(64) }, /receipt 3: .*artifactId/],
    [first, /receipt 3: .*duplicate receipt lens.*receipt 1/],
    [{ ...last, reader: second.reader.toLowerCase() }, /receipt 3: .*fresh reader.*receipt 2/],
  ]) {
    save("last", invalid);
    save("all", [first, second, invalid]);
    refused(files, pattern);
    refused(["--receipts", "all"], pattern);
  }
  writeFileSync(join(dir, "last"), "Private unfinished receipt");
  refused(files, /receipt 3: invalid JSON input/);
});

test("blind intake checks every receipt and lists missing lenses without a verdict", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "review-intake-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  save("frozen", frozen);
  writeFileSync(join(dir, "draft"), artifact);
  writeFileSync(join(dir, "request"), request);
  const check = (...args) => spawnSync(process.execPath, [cli, "check-receipts", "--frozen", "frozen",
    "--artifact", "draft", "--request", "request", "--round", "1", ...args], { cwd: dir, encoding: "utf8" });
  const [first, second, last] = successful();
  first.findings[0] = { criterion: "price", status: "FAIL", quote: "300", note: "Private concern" };
  save("first", first);
  assert.deepEqual(JSON.parse(check().stdout), { complete: false, received: [], missing: ["brief", "consistency", "evidence"] });
  assert.deepEqual(JSON.parse(check("--receipt", "first").stdout),
    { complete: false, received: ["evidence"], missing: ["brief", "consistency"] });
  save("all", [last, first, second]);
  const complete = check("--receipts", "all");
  assert.equal(complete.status, 0);
  assert.deepEqual(JSON.parse(complete.stdout), { complete: true, received: ["brief", "consistency", "evidence"], missing: [] });
  assert.equal(run({ receipts: [first, second, last] }).verdict, "BLOCKED");
  save("invalid", [first, { ...second, reader: first.reader.toLowerCase() }, { ...last, briefId: "0".repeat(64) }]);
  const invalid = check("--receipts", "invalid");
  assert.match(invalid.stderr, /receipt 2: .*fresh reader.*receipt 1.*\nreceipt 3: .*briefId/);
  save("stale", { ...second, artifactId: "0".repeat(64) });
  writeFileSync(join(dir, "malformed"), "Private unfinished receipt");
  const files = check("--receipt", "stale", "--receipt", "malformed", "--receipt", "absent");
  assert.match(files.stderr, /receipt 1: .*artifactId\nreceipt 2: invalid JSON input\nreceipt 3: cannot read/);
  for (const bad of [invalid, files, check("--expect-inputs", "0".repeat(64)), check("--receipt", "first", "--receipts", "all")]) {
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, "");
    assert.doesNotMatch(bad.stderr, /Private|Reader[123]|300|BLOCKED/);
  }
});

test("blind receipt pins catch late corrections before assessment across file formats", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "review-pin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  save("frozen", frozen);
  writeFileSync(join(dir, "draft"), artifact);
  writeFileSync(join(dir, "request"), request);
  const invoke = (command, ...args) => spawnSync(process.execPath, [cli, command, "--frozen", "frozen",
    "--artifact", "draft", "--request", "request", "--round", "1", ...args], { cwd: dir, encoding: "utf8" });
  const rows = successful();
  rows[0].findings[0] = { criterion: "price", status: "FAIL", quote: "300", note: "Check the number" };
  save("all", rows);
  const check = invoke("check-receipts", "--receipts", "all", "--pin-receipts");
  assert.equal(check.status, 0, check.stderr);
  assert.doesNotMatch(check.stdout, /Check the number|Reader1|FAIL|BLOCKED/);
  const { receiptsId } = JSON.parse(check.stdout);
  assert.match(receiptsId, /^[0-9a-f]{64}$/);
  const pin = ["--expect-receipts", receiptsId];
  const files = [...rows].reverse().flatMap((row) => {
    const { findings, ...fields } = row;
    save(row.lens, { findings: [...findings].reverse(), ...fields });
    return ["--receipt", row.lens];
  });
  const checked = invoke("check-receipts", ...files, ...pin, "--pin-receipts");
  assert.equal(checked.stdout, check.stdout);
  const assessed = invoke("assess", ...files, ...pin);
  assert.equal(assessed.status, 2, assessed.stderr);
  assert.equal(JSON.parse(assessed.stdout).verdict, "BLOCKED");
  const refuse = (command, ...args) => {
    const result = invoke(command, ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /Check the number|Reader1|FAIL|BLOCKED/);
  };
  refuse("assess", ...files.slice(2), ...pin);
  refuse("assess", ...files, ...pin, ...pin);
  refuse("check-receipts", ...files, "--expect-receipts", "invalid");
  for (const change of [{ reader: "Other" }, { findings: successful()[0].findings },
    { findings: rows[0].findings.map((item) => ({ ...item, note: "Changed note" })) }]) {
    save("evidence", { ...rows[0], ...change });
    refuse("assess", ...files, ...pin);
    refuse("check-receipts", ...files, ...pin);
  }
});

test("blind intake counts independent calculations without revealing their results", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "check-numbers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  save("frozen", frozen);
  writeFileSync(join(dir, "draft"), artifact);
  writeFileSync(join(dir, "brief"), request);
  save("receipts", successful());
  const check = (...args) => spawnSync(process.execPath, [cli, "check-receipts", "--frozen", "frozen",
    "--artifact", "draft", "--round", "1", "--request", "brief", "--receipts", "receipts", ...args],
  { cwd: dir, encoding: "utf8" });
  const original = JSON.parse(check("--pin-receipts").stdout);
  const pin = ["--expect-receipts", original.receiptsId, "--pin-receipts"];
  const starting = JSON.parse(check("--check-numeric", ...pin).stdout);
  assert.deepEqual(starting, { ...original, complete: false, numeric: { received: [], missing: ["price"] } });
  const args = ["--numeric-evidence", "numbers", ...pin];
  const row = { criterion: "price", artifactId: successful()[0].artifactId, executionId: "Run1", note: "Private run" };
  for (const matchesArtifact of [true, false]) {
    save("numbers", [{ ...row, matchesArtifact }]);
    const result = check(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { ...original, numeric: { received: ["price"], missing: [] } });
    assert.doesNotMatch(result.stdout, /Private run|Run1|matchesArtifact|BLOCKED|CLEAN/);
  }
  for (const bad of [[row, row], [{ ...row, artifactId: "0".repeat(64) }], [{ ...row, matchesArtifact: null }]]) {
    save("numbers", bad);
    const result = check(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /Private run|Run1/);
  }
});

test("intake returns separate blank coordinator forms for missing lenses only", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "check-missing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  save("frozen", frozen);
  writeFileSync(join(dir, "draft"), artifact);
  writeFileSync(join(dir, "brief"), request);
  const rows = successful();
  rows[0].findings[0] = { criterion: "price", status: "FAIL", quote: "300", note: "Private concern" };
  save("first", rows[0]);
  save("all", rows);
  const check = (...args) => spawnSync(process.execPath, [cli, "check-receipts", "--frozen", "frozen",
    "--artifact", "draft", "--request", "brief", "--round", "1", "--missing-templates", ...args],
  { cwd: dir, encoding: "utf8" });
  const result = check("--receipt", "first", "--check-numeric");
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.templates, {
    brief: template(frozen, artifact, 1, "brief", request),
    consistency: template(frozen, artifact, 1, "consistency"),
  });
  assert.deepEqual(output.missing, ["brief", "consistency"]);
  assert.deepEqual(output.numeric.missing, ["price"]);
  assert.doesNotMatch(result.stdout, /Private concern|Reader1|FAIL|BLOCKED|Prepare a short invoice|Pay by Friday/);
  assert.deepEqual(JSON.parse(check("--receipts", "all").stdout).templates, {});
  const stale = check("--receipt", "first", "--expect-inputs", "0".repeat(64));
  assert.equal(stale.status, 1);
  assert.equal(stale.stdout, "");
});

test("numeric-template prepares a pinned evidence array without making operator decisions", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "review-numbers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const run = (command, ...args) => spawnSync(process.execPath, [cli, command,
    "--frozen", "frozen", "--artifact", "draft", ...args], { cwd: dir, encoding: "utf8" });
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  const rules = freeze({ ...full, criteria: [criteria[0], criteria[1], { ...criteria[2], id: "brief", numeric: true }] });
  save("frozen", rules);
  const draft = "\uFEFFTwo rows total 300.\r\n";
  writeFileSync(join(dir, "draft"), draft);
  const pin = ["--expect-inputs", JSON.parse(run("pin-inputs").stdout).inputsId];
  const records = JSON.parse(run("numeric-template", ...pin).stdout);
  const artifactId = createHash("sha256").update(draft).digest("hex");
  assert.deepEqual(records, ["price", "brief"].map((criterion) => ({
    criterion, artifactId, executionId: "", note: "", matchesArtifact: null
  })));
  const receipts = rules.rubric.lenses.map((lens) => {
    const item = template(rules, draft, 1, lens, lens === "brief" ? request : undefined);
    return { ...item, reader: lens, findings: item.findings.map(({ criterion }) => ({ criterion, status: "PASS", note: "Checked" })) };
  });
  save("receipts", receipts);
  writeFileSync(join(dir, "request"), request);
  const check = () => {
    save("numbers", records);
    return run("assess", "--request", "request", "--round", "1", "--receipts", "receipts", "--numeric-evidence", "numbers");
  };
  records.forEach((row, i) => Object.assign(row, { executionId: "Run" + i, note: "Recomputed" }));
  assert.equal(check().status, 1);
  records.forEach((row) => { row.matchesArtifact = true; });
  const intake = (...args) => run("check-receipts", "--request", "request", "--round", "1",
    "--receipts", "receipts", "--numeric-evidence", "numbers", ...pin, ...args);
  save("numbers", [records[0]]);
  assert.equal(JSON.parse(intake().stdout).numericTemplates, undefined);
  const remaining = intake("--missing-templates");
  assert.deepEqual(JSON.parse(remaining.stdout).numericTemplates, [{
    criterion: "brief", artifactId, executionId: "", note: "", matchesArtifact: null
  }]);
  assert.doesNotMatch(remaining.stdout, /Recomputed|Run0/);
  assert.equal(JSON.parse(check().stdout).verdict, "CLEAN");
  assert.deepEqual(JSON.parse(intake("--missing-templates").stdout).numericTemplates, []);
  records[0].matchesArtifact = false;
  assert.equal(check().status, 2);
  writeFileSync(join(dir, "draft"), draft.trim());
  const stale = run("numeric-template", ...pin);
  assert.equal(stale.status, 1);
  assert.equal(stale.stdout, "");
  save("frozen", freeze({ ...full, paidArithmetic: false, criteria: criteria.map(({ id, rule }) => ({ id, rule })) }));
  assert.deepEqual(JSON.parse(run("numeric-template").stdout), []);
});

test("assess identifies numeric evidence rows in supplied order", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "cold-read-numbers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  const rubric = freeze({ ...full, lenses: ["evidence", "style"],
    criteria: criteria.map((entry) => ({ ...entry, numeric: true })) });
  save("frozen", rubric);
  writeFileSync(join(dir, "draft"), artifact);
  const receipts = rubric.rubric.lenses.map((lens) => {
    const item = template(rubric, artifact, 1, lens);
    return { ...item, reader: lens, findings: item.findings.map((f) => ({ ...f, status: "PASS", note: "Checked" })) };
  });
  save("receipts", receipts);
  const numbers = [...criteria].reverse().map(({ id }) => ({ criterion: id, artifactId: receipts[0].artifactId,
    executionId: "Private" + id, note: "Private calculation", matchesArtifact: true }));
  function check(rows) {
    save("numbers", rows);
    return spawnSync(process.execPath, [cli, "assess", "--frozen", "frozen", "--artifact", "draft",
      "--receipts", "receipts", "--round", "1", "--numeric-evidence", "numbers", "--ledger"],
    { cwd: dir, encoding: "utf8" });
  }
  const [first, second, last] = numbers;
  for (const [invalid, pattern] of [
    [{ ...last, artifactId: "0".repeat(64) }, /numeric evidence row 3: .*different artifact/],
    [{ ...last, matchesArtifact: "true" }, /numeric evidence row 3: .*boolean/],
    [first, /numeric evidence row 3: .*duplicate.*row 1/],
  ]) {
    const result = check([first, second, invalid]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(result.stderr, /Private/);
  }
  assert.equal(JSON.parse(check(numbers).stdout).verdict, "CLEAN");
});

test("freeze checks tier, cardinality, duplicated rules and distinct lenses", () => {
  assert.equal(freeze({ ...full, criteria: criteria.map((c) => ({ ...c, numeric: c.numeric ?? false })) }).rubricId, frozen.rubricId);
  assert.throws(() => freeze({ ...full, criteria: criteria.slice(1) }), /3 to 6/);
  assert.throws(() => freeze({ ...full, lenses: ["evidence", "evidence"] }), /unique/);
  assert.throws(() => freeze({ ...full, criteria: [criteria[0], criteria[0], criteria[1]] }), /IDs/);
  assert.throws(() => freeze({ ...full, criteria: [criteria[0], { ...criteria[0], id: "number" }, criteria[1]] }), /rules/);
  assert.throws(() => freeze({ ...full, tier: "DELTA" }), /manual/);
  assert.throws(() => freeze({ ...full, tier: "LITE", lenses: ["all"], criteria: criteria.slice(1).concat({ id: "x", rule: "x" }) }), /numeric criterion/);
  const lite = freeze({ tier: "LITE", criteria, lenses: ["all"] });
  assert.throws(() => packet(lite, artifact, 2, "all"), /round/);
});

test("blind packets isolate the brief and reject rubric drift", () => {
  assert.deepEqual(packet(frozen, artifact, 1, "brief", "original request"), { artifact, request: "original request" });
  assert.deepEqual(Object.keys(packet(frozen, artifact, 1, "evidence")), ["artifact", "lens", "rubric"]);
  assert.throws(() => packet(frozen, artifact, 1, "evidence", "private brief"), /only the brief/);
  const wrong = structuredClone(frozen);
  wrong.rubric.criteria[0].rule = "Rubric changed.";
  assert.throws(() => packet(wrong, artifact, 1, "brief", "x"), /fingerprint/);
});

test("quorum is asymmetric and only verbatim FAIL closes as a failure", () => {
  assert.equal(run().verdict, "CLEAN");
  const receipts = successful();
  receipts[0].findings[0] = { criterion: "price", status: "FAIL", quote: "Price: 300", note: "Should be 299" };
  const report = run({ receipts });
  assert.equal(report.verdict, "BLOCKED");
  assert.deepEqual(report.failures.map((x) => x.quote), ["Price: 300"]);
  assert.equal(ledger(report).failures, 1);
  assert.doesNotMatch(JSON.stringify(ledger(report)), /Price|Reader|Should be/i);
  receipts[0].findings[0].quote = "price: 300";
  assert.throws(() => run({ receipts }), /verbatim/);
});

test("a numeric criterion named brief stays distinct from the brief lens", () => {
  const checks = freeze({ ...full, criteria: [{ ...criteria[0], id: "brief" }, ...criteria.slice(1)] });
  const receipts = checks.rubric.lenses.map((lens) => {
    const item = template(checks, artifact, 1, lens, lens === "brief" ? request : undefined);
    return { ...item, reader: lens, findings: item.findings.map(({ criterion }) =>
      ({ criterion, status: "PASS", ...(lens === "brief" ? {} : { note: "Checked" }) })) };
  });
  const evidence = [{ criterion: "brief", artifactId: receipts[0].artifactId, executionId: "Run1", note: "Verified" }];
  const verdict = (numericEvidence = evidence) =>
    assess({ frozen: checks, artifact, request, receipts, round: 1, numericEvidence }).verdict;
  assert.equal(verdict(), "CLEAN");
  Object.assign(receipts[2].findings[0], { status: "UNCHECKED", note: "Needs brief review" });
  assert.equal(verdict(), "PASS WITH NOTES");
  assert.equal(verdict([]), "BLOCKED");
  receipts[0].findings[0].status = "UNCHECKED";
  assert.equal(verdict(), "BLOCKED");
  receipts[0].findings[0] = { criterion: "brief", status: "PASS" };
  assert.throws(() => verdict(), /require a note/);
});

test("numeric records and all non-brief receipts are needed for paid arithmetic", () => {
  assert.equal(run({ numericEvidence: [] }).verdict, "BLOCKED");
  assert.equal(run({ receipts: successful().slice(0, 2) }).verdict, "PASS WITH NOTES");
  assert.equal(run({ receipts: successful().slice(1) }).verdict, "BLOCKED");
  const receipts = successful();
  receipts[0].findings[0].status = "UNCHECKED";
  assert.equal(run({ receipts }).verdict, "BLOCKED");
  assert.throws(() => run({ artifact: artifact + "extra" }), /different artifact|artifactId/);
  assert.throws(() => run({ receipts: [receipts[0], receipts[0]] }), /duplicate receipt/);
});

test("a stateless operator can block an incorrect total and explicitly recheck its revision", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "cold-read-calculation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  save("rubric.json", frozen);
  writeFileSync(join(dir, "brief.txt"), request);
  const recomputed = 250 + 49;
  const revised = artifact.replace("300", String(recomputed));
  const digestOf = (value) => createHash("sha256").update(value).digest("hex");
  function check(round, text, records, ...options) {
    writeFileSync(join(dir, "draft.md"), text);
    save("receipts.json", full.lenses.map((lens, index) => good(lens, `Round${round}Reader${index}`, text, round)));
    save("evidence.json", records);
    const args = ["assess", "--frozen", "rubric.json", "--request", "brief.txt", "--artifact", "draft.md",
      "--round", String(round), "--receipts", "receipts.json", "--numeric-evidence", "evidence.json"];
    if (round === 2) args.push("--prior", "first.json");
    return spawnSync(process.execPath, [cli, ...args, ...options], { cwd: dir, encoding: "utf8" });
  }
  const firstRun = { criterion: "price", artifactId: digestOf(artifact), executionId: "CalcA",
    note: `Line items sum to ${recomputed}; draft shows 300.` };
  const mismatch = { ...firstRun, matchesArtifact: false };
  assert.equal(check(1, artifact, [firstRun]).status, 0); // Existing unflagged evidence stays compatible.
  const first = check(1, artifact, [mismatch]);
  assert.equal(first.status, 2, first.stderr);
  const report = JSON.parse(first.stdout);
  assert.equal(report.verdict, "BLOCKED");
  assert.deepEqual(report.numericDisputes, [firstRun]);
  save("first.json", report);
  const summary = JSON.parse(check(1, artifact, [mismatch], "--ledger").stdout);
  assert.equal(summary.numericDisputes, 1);
  assert.doesNotMatch(JSON.stringify(summary), /CalcA|Line items/);
  const next = { ...firstRun, artifactId: digestOf(revised), executionId: "CalcB", note: "Recomputed on the revision." };
  for (const records of [[], [next], [{ ...next, matchesArtifact: false }]]) {
    const open = check(2, revised, records);
    assert.equal(open.status, 2, open.stderr);
    assert.equal(JSON.parse(open.stdout).numericDisputes.length, 1);
  }
  for (const bad of [{ ...next, matchesArtifact: true, executionId: "calca" },
    { ...next, matchesArtifact: "true" }, { ...mismatch, matchesArtifact: true }]) {
    const invalid = check(2, revised, [bad]);
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, "");
  }
  const corrected = check(2, revised, [{ ...next, matchesArtifact: true }]);
  assert.equal(corrected.status, 0, corrected.stderr);
  assert.equal(JSON.parse(corrected.stdout).verdict, "CLEAN");
  assert.equal(JSON.parse(corrected.stdout).numericDisputes, undefined);
});

test("clearing one operator discrepancy leaves the other one open on an unpaid review", () => {
  const checks = freeze({ ...full, paidArithmetic: false, lenses: ["evidence", "consistency"],
    criteria: criteria.map((criterion) => ({ ...criterion, numeric: criterion.id !== "scope" })) });
  const assessText = (round, text, prior, numericEvidence) => {
    const receipts = checks.rubric.lenses.map((lens, index) => {
      const form = template(checks, text, round, lens);
      return { ...form, reader: `R${round}L${index}`,
        findings: form.findings.map((f) => ({ ...f, status: "PASS", note: "Reviewed" })) };
    });
    return assess({ frozen: checks, artifact: text, receipts, round, prior,
      numericEvidence: numericEvidence.map((e) => ({ ...e, artifactId: receipts[0].artifactId, note: "Compared with source." })) });
  };
  const before = [{ criterion: "price", executionId: "Price1", matchesArtifact: false },
    { criterion: "date", executionId: "Date1", matchesArtifact: false }];
  const first = assessText(1, artifact, undefined, before);
  assert.equal(first.verdict, "BLOCKED");
  assert.equal(first.numericDisputes.length, 2);
  const revised = artifact.replace("300", "299");
  const second = assessText(2, revised, first, [{ criterion: "price", executionId: "Price2", matchesArtifact: true }]);
  assert.equal(second.verdict, "BLOCKED");
  assert.deepEqual(second.numericDisputes.map((e) => [e.criterion, e.artifactId]), [["date", first.artifactId]]);
  assert.equal(ledger(second).numericDisputes, 1);
  assert.throws(() => assessText(2, revised, { ...first, numericDisputes: [first.numericDisputes[0], first.numericDisputes[0]] }, []), /duplicate prior/);

  const mixed = assessText(1, artifact, undefined, [before[0], { ...before[1], matchesArtifact: true }]);
  const matching = [{ criterion: "price", executionId: "Price2", matchesArtifact: true },
    { criterion: "date", executionId: "Date2", matchesArtifact: true }];
  assert.throws(() => assessText(2, revised, mixed, [{ ...matching[0], executionId: "dAtE1" }, matching[1]]), /fresh operator run/);
  for (const stale of ["date1", "PRICE1"]) {
    assert.throws(() => assessText(2, revised, mixed, [matching[0], { ...matching[1], executionId: stale }]), /fresh operator run/);
  }
  const corrected = assessText(2, revised, mixed, matching);
  assert.equal(corrected.verdict, "CLEAN");
  assert.deepEqual(corrected.resolvedCalculations, [{ criterion: "price", priorArtifactId: mixed.artifactId,
    priorExecutionId: "Price1", executionId: "Price2" }]);
  const compact = ledger(corrected);
  assert.equal(compact.resolvedCalculations, 1);
  assert.doesNotMatch(JSON.stringify(compact), /Price1|Price2/);

  const legacy = { ...first };
  delete legacy.numericRunHistory;
  assert.equal(assessText(2, revised, legacy, matching).verdict, "CLEAN");
  const incomplete = { ...mixed };
  delete incomplete.numericRunHistory;
  assert.throws(() => assessText(2, revised, incomplete, matching), /reassess round 1/);
  assert.equal(assessText(2, revised, incomplete, []).verdict, "BLOCKED");
});

test("a quoted failure also requires fresh calculations when the total had matched", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "cold-read-quoted-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  save("frozen.json", frozen);
  writeFileSync(join(dir, "brief.txt"), request);
  const first = successful();
  first[1].findings[1] = { criterion: "date", status: "FAIL", quote: "Friday", note: "Which Friday?" };
  const prior = run({ receipts: first });
  const revised = artifact.replace("Friday", "4 December");
  const receipts = full.lenses.map((lens, i) => good(lens, "Fresh" + i, revised, 2));
  save("second.json", receipts);
  writeFileSync(join(dir, "revision.md"), revised);
  function recheck(report, executionId) {
    save("first.json", report);
    save("numbers.json", executionId ? [{ criterion: "price", executionId, artifactId: receipts[0].artifactId,
      note: "Recomputed the sum.", matchesArtifact: true }] : []);
    return spawnSync(process.execPath, [cli, "assess", "--round", "2", "--prior", "first.json",
      "--frozen", "frozen.json", "--request", "brief.txt", "--artifact", "revision.md",
      "--receipts", "second.json", "--numeric-evidence", "numbers.json"], { cwd: dir, encoding: "utf8" });
  }
  const stale = recheck(prior, "oPERATOR1");
  assert.equal(stale.status, 1);
  assert.equal(stale.stdout, "");
  assert.match(stale.stderr, /numeric evidence row 1: .*fresh operator run/);
  assert.deepEqual(prior.numericRunHistory, [{ criterion: "price", executionId: "Operator1" }]);
  assert.doesNotMatch(JSON.stringify(ledger(prior)), /Operator1/);
  assert.equal(JSON.parse(recheck(prior, "Operator2").stdout).verdict, "CLEAN");
  const legacy = { ...prior };
  delete legacy.numericRunHistory;
  const missing = recheck(legacy, "Operator2");
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /reassess round 1/);
  assert.match(recheck({ ...prior, numericRunHistory: [] }, "Operator2").stderr, /incomplete prior/);
  assert.equal(recheck(legacy).status, 2);
  assert.equal(recheck(run({ receipts: first, numericEvidence: [] }), "Operator1").status, 0);
  assert.equal(run().numericRunHistory, undefined);
});

test("round two demands real revision and fresh distinct reader IDs", () => {
  const first = successful();
  first[1].findings[1] = { criterion: "date", status: "FAIL", quote: "Friday", note: "Date ambiguous" };
  const prior = run({ receipts: first });
  const revised = artifact.replace("Friday", "4 December");
  const second = (a, b, c) => [
    good("evidence", a, revised, 2), good("consistency", b, revised, 2), good("brief", c, revised, 2),
  ];
  const evidence = [{ criterion: "price", artifactId: template(frozen, revised, 2, "evidence").artifactId, executionId: "Operator2", note: "Reran against the revision" }];
  const opts = { artifact: revised, round: 2, prior, numericEvidence: evidence };
  const passed = run({ ...opts, receipts: second("Reader4", "Reader5", "Reader6") });
  assert.equal(passed.verdict, "CLEAN");
  assert.deepEqual(passed.regression, { fixed: 1, newlyFailing: 0, divergence: false });
  assert.equal(ledger(prior).findingChanges, undefined);
  assert.deepEqual(ledger(passed).findingChanges, { new: 0, repeated: 0, unresolved: 0, fixed: 1 });
  const divergent = second("Reader4", "Reader5", "Reader6");
  divergent[1].findings[1].status = "UNCHECKED";
  divergent[0].findings[2] = { criterion: "scope", status: "FAIL", quote: "4 December", note: "Unexpected scope impact" };
  assert.deepEqual(run({ ...opts, receipts: divergent }).regression, { fixed: 0, newlyFailing: 1, divergence: true });
  const mixed = ledger(run({ ...opts, receipts: divergent }));
  assert.equal(mixed.failures, 2);
  assert.deepEqual(mixed.findingChanges, { new: 1, repeated: 0, unresolved: 1, fixed: 0 });
  assert.doesNotMatch(JSON.stringify(mixed), /December|Reader|scope|Date ambiguous/);
  divergent[1].findings[1] = { criterion: "date", status: "FAIL", quote: "4 December", note: "Still ambiguous" };
  assert.deepEqual(ledger(run({ ...opts, receipts: divergent })).findingChanges,
    { new: 1, repeated: 1, unresolved: 0, fixed: 0 });
  const missed = second("Reader4", "Reader5", "Reader6");
  missed[1].findings[1].status = "UNCHECKED";
  assert.equal(run({ ...opts, receipts: missed }).verdict, "BLOCKED");
  assert.equal(run({ ...opts, receipts: [missed[0], missed[2]] }).verdict, "BLOCKED");
  assert.deepEqual(run({ ...opts, receipts: missed }).unresolvedPrior, [{ lens: "consistency", criterion: "date" }]);
  assert.throws(() => run({ request: "Different scope." }), /briefId/);
  assert.equal(ledger(run()).briefId, undefined);
  assert.throws(() => run({ ...opts, receipts: second("reader1", "Reader5", "Reader6") }), /fresh reader/);
  assert.throws(() => run({ ...opts, receipts: second("Reader5", "reader5", "Reader6") }), /fresh reader/);
  assert.throws(() => run({ ...opts, prior: run(), receipts: [] }), /completed first-round/);
  assert.throws(() => run({ ...opts, artifact, receipts: [] }), /revised artifact/);
});

test("installed-style CLI pipeline refuses malformed input and disambiguates exit codes", () => {
  const tmp = mkdtempSync(join(realpathSync(tmpdir()), "cold-read-review-"));
  const cliPath = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const invoke = (...args) => spawnSync(process.execPath, [cliPath, ...args], { cwd: tmp, encoding: "utf-8" });
  try {
    const save = (name, obj) => writeFileSync(join(tmp, name), JSON.stringify(obj));
    writeFileSync(join(tmp, "rubric.json"), "\uFEFF" + JSON.stringify(full));
    const prep = invoke("freeze", "--rubric", "rubric.json");
    assert.equal(prep.status, 0);
    assert.equal(JSON.parse(prep.stdout).rubricId, frozen.rubricId);
    const markedDraft = "\uFEFF" + artifact;
    writeFileSync(join(tmp, "frozen.json"), prep.stdout);
    writeFileSync(join(tmp, "draft.md"), markedDraft);
    const preserved = invoke("packet", "--frozen", "frozen.json", "--artifact", "draft.md", "--round", "1", "--lens", "evidence");
    assert.equal(preserved.status, 0, preserved.stderr);
    assert.equal(JSON.parse(preserved.stdout).artifact, markedDraft);
    writeFileSync(join(tmp, "revised.md"), "Delivery moved to Monday.");
    for (const [first, second] of [["draft.md", "revised.md"], ["revised.md", "draft.md"]]) {
      const ambiguous = invoke("packet", "--frozen", "frozen.json", "--artifact", first,
        "--artifact=" + second, "--round", "1", "--lens", "evidence");
      assert.equal(ambiguous.status, 1);
      assert.equal(ambiguous.stdout, "");
      assert.match(ambiguous.stderr, /--artifact.*once/);
    }
    writeFileSync(join(tmp, "draft.md"), artifact);
    const options = ["--frozen", "frozen.json", "--artifact", "draft.md", "--round", "1"];
    const one = invoke("template", ...options, "--lens", "evidence");
    assert.equal(one.status, 0);
    assert.deepEqual(JSON.parse(one.stdout), template(frozen, artifact, 1, "evidence"));
    save("receipts.json", []);
    writeFileSync(join(tmp, "request.txt"), request);
    const blocked = invoke("assess", ...options, "--receipts", "receipts.json", "--ledger", "--request", "request.txt");
    assert.equal(blocked.status, 2);
    assert.equal(JSON.parse(blocked.stdout).verdict, "BLOCKED");
    assert.equal(invoke("packet", ...options, "--lens", "brief").status, 1);
    assert.equal(invoke("packet", ...options, "--lens", "evidence").status, 0);
    truncateSync(join(tmp, "draft.md"), 5 * 1024 * 1024 + 1);
    assert.match(invoke("packet", ...options, "--lens", "evidence").stderr, /5 MiB/);
    writeFileSync(join(tmp, "rubric.json"), "{x:");
    const malformed = invoke("freeze", "--rubric", "rubric.json");
    assert.equal(malformed.status, 1);
    assert.equal(malformed.stdout, "");
    assert.match(malformed.stderr, /invalid JSON/);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("the coordinator can pin the exact inputs before preparing or assessing a handoff", () => {
  const tmp = mkdtempSync(join(realpathSync(tmpdir()), "cold-read-pin-"));
  const cliPath = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const invoke = (...args) => spawnSync(process.execPath, [cliPath, ...args], { cwd: tmp, encoding: "utf8" });
  const save = (name, value) => writeFileSync(join(tmp, name), value);
  const inputs = ["--frozen", "frozen.json", "--artifact", "draft.md"];
  const digestOf = bytes => createHash("sha256").update(bytes).digest("hex");
  const exactDraft = "\uFEFFDelivery on Friday.\r\n";
  const commands = [
    ["packet", "--round", "1", "--lens", "evidence"],
    ["packet", "--round", "1", "--lens", "brief", "--request", "request.txt"],
    ["template", "--round", "1", "--lens", "evidence"],
    ["assess", "--round", "1", "--receipts", "receipts.json", "--request", "request.txt", "--ledger"],
  ];
  try {
    save("draft.md", exactDraft);
    save("frozen.json", "\uFEFF" + JSON.stringify(frozen, null, 2));
    save("request.txt", request);
    save("receipts.json", "[]");
    const retainedBrief = digestOf(Buffer.from(request));
    const briefPin = invoke("pin-brief", "--request", "request.txt");
    assert.equal(briefPin.status, 0, briefPin.stderr);
    assert.deepEqual(JSON.parse(briefPin.stdout), { briefId: retainedBrief });
    const briefStages = [
      ["packet", "--lens", "brief"], ["template", "--lens", "brief"], ["assess", "--receipts", "receipts.json"],
    ];
    for (const [cmd, ...opts] of briefStages) {
      const args = [cmd, ...inputs, "--round", "1", ...opts, "--request", "request.txt"];
      const ordinary = invoke(...args);
      const pinned = invoke(...args, "--expect-brief", retainedBrief);
      assert.equal(pinned.status, cmd === "assess" ? 2 : 0, pinned.stderr);
      assert.equal(pinned.stdout, ordinary.stdout);
      save("request.txt", request + "\n");
      const changed = invoke(...args, "--expect-brief", retainedBrief);
      assert.equal(changed.status, 1);
      assert.equal(changed.stdout, "");
      assert.match(changed.stderr, /brief pin/);
      save("request.txt", request);
    }
    const pin = invoke("pin-inputs", ...inputs);
    assert.equal(pin.status, 0, pin.stderr);
    const format = "cold-read.inputs/v1";
    const artifactId = digestOf(Buffer.from(exactDraft));
    const inputsId = digestOf(Buffer.from(JSON.stringify([format, frozen.rubricId, artifactId])));
    assert.deepEqual(JSON.parse(pin.stdout), { format, rubricId: frozen.rubricId, artifactId, inputsId });
    save("frozen.json", JSON.stringify(frozen));
    assert.equal(invoke("pin-inputs", ...inputs).stdout, pin.stdout);
    for (const [cmd, ...rest] of commands) {
      const ordinary = invoke(cmd, ...inputs, ...rest);
      const checked = invoke(cmd, ...inputs, ...rest, "--expect-inputs", inputsId);
      assert.equal(ordinary.status, cmd === "assess" ? 2 : 0);
      assert.equal(checked.status, ordinary.status, checked.stderr);
      assert.equal(checked.stdout, ordinary.stdout);
    }
    const refuses = (args) => {
      const result = invoke(...args);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /input pin|expect-inputs/i);
    };
    for (const edited of [exactDraft.slice(1), exactDraft.replace("\r\n", "\n"), exactDraft.replace("Friday", "Monday")]) {
      save("draft.md", edited);
      for (const [cmd, ...rest] of commands) refuses([cmd, ...inputs, ...rest, "--expect-inputs", inputsId]);
    }
    save("draft.md", exactDraft);
    for (const invalid of ["", "abc", "Z".repeat(64)]) {
      refuses(["packet", ...inputs, "--round", "1", "--lens", "evidence", "--expect-inputs", invalid]);
    }
    refuses(["packet", ...inputs, "--round", "1", "--lens", "evidence", "--expect-inputs", inputsId, "--expect-inputs", inputsId]);
    const other = structuredClone(full);
    other.criteria[0].rule = "Use the revised price check.";
    save("frozen.json", JSON.stringify(freeze(other)));
    for (const [cmd, ...rest] of commands) refuses([cmd, ...inputs, ...rest, "--expect-inputs", inputsId]);
    save("frozen.json", JSON.stringify({ ...freeze(other), rubricId: frozen.rubricId }));
    const inconsistent = invoke("pin-inputs", ...inputs);
    assert.equal(inconsistent.status, 1);
    assert.equal(inconsistent.stdout, "");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("a full-size rubric survives freeze, handoff and assessment without editing the frozen file", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "cold-read-frozen-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const limit = 5 * 1024 * 1024;
  const save = (name, text) => writeFileSync(join(dir, name), text);
  const run = (...args) => spawnSync(process.execPath, [cli, ...args],
    { cwd: dir, encoding: "utf8", maxBuffer: limit + 8192 });
  const rubric = { tier: "LITE", lenses: ["all"], criteria: criteria.map(({ id, rule }) => ({ id, rule })) };
  rubric.criteria[0].rule += "x".repeat(limit - Buffer.byteLength(JSON.stringify(rubric)));
  const source = JSON.stringify(rubric);
  assert.equal(Buffer.byteLength(source), limit);
  save("source", source);
  const result = run("freeze", "--rubric", "source");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(Buffer.byteLength(result.stdout) > limit);
  save("frozen", result.stdout);
  save("draft", artifact);
  const inputs = ["--frozen", "frozen", "--artifact", "draft"];
  const pinned = run("pin-inputs", ...inputs);
  assert.equal(pinned.status, 0, pinned.stderr);
  const { inputsId, rubricId } = JSON.parse(pinned.stdout);
  const round = [...inputs, "--round", "1", "--expect-inputs", inputsId];
  const packet = run("packet", ...round, "--lens", "all");
  assert.equal(packet.status, 0, packet.stderr);
  assert.equal(JSON.parse(packet.stdout).rubric[0].rule, rubric.criteria[0].rule);
  const receipt = JSON.parse(run("template", ...round, "--lens", "all").stdout);
  assert.equal(receipt.rubricId, rubricId);
  receipt.reader = "Reader";
  receipt.findings = receipt.findings.map(({ criterion }) => ({ criterion, status: "PASS" }));
  save("receipt", JSON.stringify(receipt));
  const report = run("assess", ...round, "--receipt", "receipt");
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).verdict, "CLEAN");
  save("source", source + " ");
  assert.match(run("freeze", "--rubric", "source").stderr, /5 MiB/);
  rubric.criteria[0].rule += "x".repeat(1024);
  save("frozen", JSON.stringify(freeze(rubric)));
  assert.match(run("pin-inputs", ...inputs).stderr, /rules exceed/);
  truncateSync(join(dir, "frozen"), limit + 4097);
  assert.match(run("pin-inputs", ...inputs).stderr, /frozen rubric size limit/);
});

test("a full first-round report assembled from separate receipts can be used intact in round two", (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "cold-read-prior-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/review.mjs", import.meta.url));
  const save = (name, value) => writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
  save("frozen", frozen);
  save("request", request);
  function review(round, text) {
    save("draft", text);
    const files = full.lenses.flatMap((lens) => {
      const r = good(lens, lens + round, text, round);
      if (round === 1 && lens !== "brief") {
        Object.assign(r.findings[1], { status: "FAIL", quote: "Friday", note: "a".repeat(2750000) });
      }
      save(lens, r);
      return ["--receipt", lens];
    });
    save("numbers", [{ criterion: "price", artifactId: createHash("sha256").update(text).digest("hex"),
      executionId: "Calc" + round, note: "Checked", matchesArtifact: true }]);
    return spawnSync(process.execPath, [cli, "assess", "--frozen", "frozen", "--artifact", "draft",
      "--request", "request", "--round", String(round), "--numeric-evidence", "numbers", ...files,
      ...(round === 2 ? ["--prior", "prior"] : [])], {cwd: dir, encoding: "utf8", maxBuffer: 8 * 1024 * 1024});
  }
  const first = review(1, artifact);
  assert.equal(first.status, 2, first.stderr);
  assert.ok(Buffer.byteLength(first.stdout) > 5 * 1024 * 1024);
  save("prior", first.stdout);
  const revised = artifact.replace("Friday", "Thursday");
  const second = review(2, revised);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(JSON.parse(second.stdout).regression.fixed, 2);
  assert.match(review(2, artifact).stderr, /revised artifact/);
  truncateSync(join(dir, "prior"), 36 * 1024 * 1024);
  assert.match(review(2, revised).stderr, /prior report size limit/);
});
