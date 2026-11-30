import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = (name) => fileURLToPath(new URL("../scripts/" + name + ".mjs", import.meta.url));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const attestation = Buffer.from("PRIVATE_ATTESTATION\r\n");
const worksheetBytes = Buffer.concat([Buffer.from("PRIVATE_WORKSHEET\r\n"), Buffer.alloc(128 * 1024, 0xa5), Buffer.from([0, 255, 128, 16])]);
const operatorRef = digest(attestation);
const evidenceRef = digest(worksheetBytes);

function invoke(program, command, args, code = 0) {
  const r = spawnSync(process.execPath, [cli(program), command, ...args], { encoding: "utf8", timeout: 20000 });
  assert.ifError(r.error);
  assert.equal(r.status, code, command + "\n" + r.stderr + r.stdout);
  return code === 1 ? r.stderr : JSON.parse(r.stdout);
}

function sealedPair(t) {
  const root = mkdtempSync(join(tmpdir(), "cold-evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = (name) => join(root, name);
  const put = (name, value) => {
    writeFileSync(path(name), typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value));
    return path(name);
  };
  const read = (name) => JSON.parse(readFileSync(path(name)));
  const rubric = put("rubric", { tier: "LITE", lenses: ["all"],
    criteria: ["amount", "date", "scope"].map((id) => ({ id, rule: "Check " + id })) });
  const artifact = put("artifact", "PRIVATE_DRAFT requires five days.");
  function review(name, dispute) {
    const dir = path(name);
    const run = (command, args, code) => invoke("case", command, ["--case", dir, ...args], code);
    run("init", ["--rubric", rubric]);
    run("version", ["--artifact", artifact]);
    run("handoff", ["--lens", "all"]);
    const receipt = run("template", ["--lens", "all"]);
    receipt.reader = "PrivateReader" + name;
    receipt.findings = receipt.findings.map(({ criterion }) => ({ criterion, status: "PASS", note: "PRIVATE_NOTE" }));
    if (dispute) receipt.findings[0] = {criterion: "amount", status: "FAIL", quote: "five days", note: "PRIVATE_NOTE"};
    run("receipt", ["--file", put("receipt", receipt)]);
    const assessment = run("assess", [], dispute ? 2 : 0);
    const result = run("close", ["--file", put("close", { reportId: assessment.reportId, operator: "OperatorA",
      decision: dispute ? "hold" : "release", reason: "PRIVATE_REASON", acknowledgeNotes: false })]);
    return { dir, tip: result.tip };
  }
  const left = review("Left", false);
  const right = review("Right", true);
  const sources = ["--left", left.dir, "--left-tip", left.tip, "--right", right.dir, "--right-tip", right.tip];
  const run = (command, args, code) => invoke("reconcile", command, [...sources, ...args], code);
  const packet = run("prepare", ["--out", path("packet.json")]);
  const packetArgs = ["--packet", path("packet.json"), "--expect-id", packet.packetId];
  const form = invoke("reconcile", "worksheet", packetArgs);
  assert.equal(form.items.length, 3);
  function resolve(name, defer = false) {
    const items = form.items.map((item, index) => defer && index === 0 ? item :
      { row: item.row, action: "independent-check", evidenceRef });
    const decision = { ...form, disposition: defer ? "hold" : "reviewed", operatorRef, items };
    const file = path(name);
    const result = run("resolve", [...packetArgs, "--decision", put("decision", decision), "--out", file]);
    return ["--file", file, "--expect-id", result.resolutionId];
  }
  mkdirSync(path("holdings"));
  const holding = (name) => join(path("holdings"), name);
  const audit = () => [left, right].forEach(({ dir, tip }) => {
    assert.equal(invoke("case", "audit", ["--case", dir, "--expect-tip", tip]).tip, tip);
  });
  return { run, resolve, path, put, read, holding, audit, sources };
}

function challenge(t, deferred = false) {
  const ctx = sealedPair(t);
  const resolution = ctx.resolve("sealed.json", deferred);
  const request = ctx.run("evidence-request", resolution);
  const refs = request.references.map((r) => r.ref).sort();
  assert.deepEqual(refs, [operatorRef, evidenceRef].sort());
  const inventory = { ...request.inventory, files: [
    { ref: operatorRef, name: "PRIVATE_ATTESTATION.bin" },
    { ref: evidenceRef, name: "PRIVATE_WORKSHEET.bin" }
  ] };
  const selected = ctx.put("inventory", inventory);
  const holdings = ["--inventory", selected, "--dir", ctx.path("holdings")];
  const opFile = ctx.holding(inventory.files[0].name);
  const evidenceFile = ctx.holding(inventory.files[1].name);
  writeFileSync(opFile, attestation);
  writeFileSync(evidenceFile, worksheetBytes);
  function check(output, code = 0, sourceArgs = resolution) {
    return ctx.run("evidence-check", [...sourceArgs, ...holdings, "--out", ctx.path(output)], code);
  }
  function verify(output, pin, code = 0) {
    return ctx.run("evidence-verify", [...resolution, ...holdings, "--receipt", ctx.path(output), "--receipt-id", pin], code);
  }
  return { ...ctx, resolution, request, inventory, opFile, evidenceFile, check, verify };
}

test("a challenge hashes binary holdings, attributes one changed byte to every affected row, and reproduces on recovery", (t) => {
  const c = challenge(t);
  const claims = c.request.references.find((entry) => entry.ref === evidenceRef).uses;
  assert.deepEqual([...claims].sort(), ["all.1", "assessment", "decision"].sort());
  assert.deepEqual(c.request.references.find((entry) => entry.ref === operatorRef).uses, ["operator"]);
  assert.deepEqual(c.request.deferredRows, []);
  assert.equal(c.run("verify", c.resolution).verified, true);
  c.check("initial");
  const initial = c.read("initial");
  assert.equal(initial.resolutionId, c.resolution[3]);
  assert.equal(initial.status, "matched");
  assert.deepEqual(initial.deferredRows, []);
  assert.equal(initial.observations.length, 2);
  for (const item of initial.observations) {
    assert.equal(item.status, "matched");
    assert.equal(item.observedRef, item.ref);
  }
  assert.equal(statSync(c.path("initial")).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(initial), /PRIVATE_|PrivateReader|OperatorA|cold-evidence-/);
  c.verify("initial", initial.receiptId);

  const altered = Buffer.from(worksheetBytes);
  altered[altered.length - 1] ^= 1;
  writeFileSync(c.evidenceFile, altered);
  // The legacy command still verifies the sealed decision against its journals.
  assert.equal(c.run("verify", c.resolution).verified, true);
  c.check("different", 2);
  const disputed = c.read("different");
  assert.equal(disputed.status, "challenged");
  assert.notEqual(disputed.receiptId, initial.receiptId);
  const changed = disputed.observations.find((r) => r.ref === evidenceRef);
  assert.equal(changed.status, "different");
  assert.equal(changed.observedRef, digest(altered));
  assert.deepEqual(changed.uses, claims);
  assert.equal(disputed.observations.find((r) => r.ref === operatorRef).status, "matched");
  c.verify("different", disputed.receiptId, 2);
  c.verify("initial", initial.receiptId, 1);

  rmSync(c.evidenceFile);
  c.check("missing", 2);
  const missing = c.read("missing");
  assert.equal(missing.status, "incomplete");
  assert.equal(missing.observations.find((r) => r.ref === evidenceRef).observedRef, null);
  assert.equal(missing.observations.find((r) => r.ref === evidenceRef).status, "missing");
  c.verify("missing", missing.receiptId, 2);
  writeFileSync(c.evidenceFile, worksheetBytes);
  c.check("recovered");
  assert.deepEqual(c.read("recovered"), initial);
  c.verify("initial", initial.receiptId);
  c.verify("different", disputed.receiptId, 1);

  const forged = structuredClone(initial);
  forged.observations[0].status = "missing";
  c.put("forged", forged);
  c.verify("forged", initial.receiptId, 1);
  c.verify("initial", "1".repeat(64), 1);
  c.check("initial", 1);
  assert.deepEqual(c.read("initial"), initial);
  c.audit();
});

test("unmapped, deferred, and invalid holdings are distinct and invalid inventories write no receipt", (t) => {
  const c = challenge(t, true);
  c.check("deferred", 2);
  const deferred = c.read("deferred");
  assert.equal(deferred.status, "deferred");
  assert.deepEqual(deferred.deferredRows, ["all.1"]);
  assert.ok(deferred.observations.every((r) => r.status === "matched"));
  c.verify("deferred", deferred.receiptId, 2);

  c.put("inventory", { ...c.inventory, files: [c.inventory.files[0]] });
  c.check("unmapped", 2);
  const unmapped = c.read("unmapped");
  assert.deepEqual(unmapped.deferredRows, ["all.1"]);
  assert.equal(unmapped.observations.find((r) => r.ref === evidenceRef).status, "missing");

  const changeInventory = (overrides) => c.put("inventory", { ...c.inventory, ...overrides });
  const invalid = (name) => {
    c.check(name, 1);
    assert.equal(existsSync(c.path(name)), false);
  };
  changeInventory({ resolutionId: "1".repeat(64) });
  invalid("wrong-resolution");
  changeInventory({ files: [...c.inventory.files, c.inventory.files[1]] });
  invalid("duplicate");
  changeInventory({ files: [{ref:evidenceRef, name:"../inventory"}] });
  invalid("traversal");
  changeInventory({ files: [{ref: "0".repeat(64), name:"other.bin"}] });
  invalid("extra-reference");

  c.put("inventory", c.inventory);
  rmSync(c.evidenceFile);
  symlinkSync(c.opFile, c.evidenceFile);
  invalid("symlink");
  rmSync(c.evidenceFile);
  writeFileSync(c.evidenceFile, "");
  truncateSync(c.evidenceFile, 64 * 1024 * 1024 + 1);
  invalid("oversized");
  rmSync(c.evidenceFile);
  mkdirSync(c.evidenceFile);
  invalid("directory");

  const staleSources = [...c.sources];
  staleSources[3] = "0".repeat(64);
  invoke("reconcile", "evidence-request", [...staleSources, ...c.resolution], 1);
  c.check("bad-resolution-id", 1, [...c.resolution.slice(0, 3), "1".repeat(64)]);
  assert.equal(existsSync(c.path("bad-resolution-id")), false);
  c.audit();
});
