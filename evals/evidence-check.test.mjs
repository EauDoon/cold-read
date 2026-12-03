import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, verify as verifySignature } from "node:crypto";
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

function followupFixture(t) {
  const c = sealedPair(t);
  const corrected = Buffer.from(worksheetBytes);
  corrected[corrected.length - 1] ^= 1;
  const changedRef = digest(corrected);
  const stable = Buffer.from("PRIVATE_OTHER_CHECK");
  const stableRef = digest(stable);
  const packet = c.read("packet.json");
  const form = invoke("reconcile", "worksheet", ["--packet", c.path("packet.json"), "--expect-id", packet.packetId]);
  const firstItems = form.items.map(({row}) => ({row, action: "independent-check", evidenceRef: row === "all.1" ? evidenceRef : stableRef}));
  function adjudicate(name, items) {
    const decision = {...form, disposition: "reviewed", operatorRef, items};
    const r = c.run("resolve", ["--packet", c.path("packet.json"), "--expect-id", packet.packetId,
      "--decision", c.put(name + "-decision", decision), "--out", c.path(name)]);
    return { file: c.path(name), id: r.resolutionId };
  }
  const original = adjudicate("parent", firstItems);
  const originalArgs = ["--file", original.file, "--expect-id", original.id];
  const successorItems = firstItems.map((item) => item.row === "all.1" ? {...item, evidenceRef: changedRef} : item);
  const successor = adjudicate("successor", successorItems);
  function inventory(resolution, name) {
    const request = c.run("evidence-request", ["--file", resolution.file, "--expect-id", resolution.id]);
    const inventory = request.inventory;
    const names = new Map([[operatorRef, "private-operator"], [stableRef, "private-other"], [changedRef, "private-sheet"], [evidenceRef, "private-sheet"]]);
    inventory.files = inventory.files.map(({ref}) => ({ref, name: names.get(ref)}));
    return ["--inventory", c.put(name, inventory), "--dir", c.path("holdings")];
  }
  const parentInventory = inventory(original, "parent-inventory");
  const successorInventory = inventory(successor, "successor-inventory");
  writeFileSync(c.holding("private-operator"), attestation);
  writeFileSync(c.holding("private-other"), stable);
  writeFileSync(c.holding("private-sheet"), corrected);
  c.run("evidence-check", [...originalArgs, ...parentInventory, "--out", c.path("exception")], 2);
  const exception = c.read("exception");
  assert.equal(exception.status, "challenged");
  assert.deepEqual(exception.observations.find((r) => r.status === "different").uses, ["all.1"]);
  function inputs(resolution = successor, holdings = successorInventory) {
    return [...originalArgs, "--challenge", c.path("exception"), "--challenge-id", exception.receiptId,
      "--successor", resolution.file, "--successor-id", resolution.id, ...holdings];
  }
  function plan(args, name, code = 0) {
    return c.run("followup-plan", [...args, "--out", c.path(name)], code);
  }
  function signer(label) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const id = digest(publicKey.export({ format: "der", type: "spki" }));
    const keyArgs = ["--public-key", c.put(label + "-public.pem", publicKey.export({format: "pem", type: "spki"})), "--key-id", id];
    function signature(statementFile, filename) {
      const bytes = readFileSync(c.path(statementFile));
      const signature = sign(null, bytes, privateKey);
      // Independently verify the bytes this test signs, outside the application.
      assert.ok(verifySignature(null, bytes, publicKey, signature));
      return c.put(filename, signature.toString("base64"));
    }
    return { id, keyArgs, signature };
  }
  return { ...c, original, successor, corrected, changedRef, stableRef, firstItems, successorItems,
    adjudicate, inventory, parentInventory, originalArgs, exception, inputs, plan, signer };
}

const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const supportsMLDSA = nodeMajor > 24 || (nodeMajor === 24 && nodeMinor >= 6);

test("a pinned ML-DSA-65 response reproduces on the real CLI and refuses a different policy", {skip:!supportsMLDSA}, t => {
  const c = followupFixture(t);
  const suite = ["--signature-suite", "ml-dsa-65"];
  const inputs = c.inputs();
  const plan = c.plan([...inputs, ...suite], "pq-plan");
  const obj = c.read("pq-plan");
  assert.equal(obj.format, "cold-read.followup-statement/2");
  assert.equal(obj.algorithm, "ml-dsa-65");
  const bytes = readFileSync(c.path("pq-plan"));
  assert.equal(digest(bytes), plan.statementId);
  const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
  const der = publicKey.export({format:"der",type:"spki"});
  const pem = c.put("pq-pub",publicKey.export({format:"pem",type:"spki"}));
  const trust = ["--public-key",pem,"--key-id",digest(der)];
  const sig = sign(null, bytes, privateKey);
  assert.equal(sig.length,3309);
  const file = c.put("pq-sig",sig.toString("base64"));
  const signed = c.run("followup-record",[...inputs,...suite,...trust,"--signature",file,"--out",c.path("pq-response")]);
  const archived = c.read("pq-response");
  assert.equal(archived.format,"cold-read.followup-response/2");
  const pins = [...inputs,...trust,"--response",c.path("pq-response"),"--response-id",signed.responseId];
  assert.equal(c.run("followup-verify",[...pins,...suite]).signatureVerified,true);
  c.run("followup-verify",pins,1);
  c.run("followup-verify",[...pins,...suite,...suite],1);
  c.plan(inputs,"v1-plan");
  const signedV1 = c.put("wrong-document",sign(null,readFileSync(c.path("v1-plan")),privateKey).toString("base64"));
  for (const invalid of [signedV1, c.put("long", "A".repeat(4417)), c.put("short","AAAA")]) {
    c.run("followup-record",[...inputs,...suite,...trust,"--signature",invalid,"--out",c.path("absent")],1);
    assert.equal(existsSync(c.path("absent")),false);
  }
  assert.deepEqual(c.read("pq-response"),archived);
  c.audit();
});

test("a signed followup binds the original exception, revised decision, holdings and independently pinned public key", (t) => {
  const c = followupFixture(t);
  const args = c.inputs();
  const summary = c.plan(args, "statement");
  const statement = c.read("statement");
  assert.equal(summary.statementId, digest(readFileSync(c.path("statement"))));
  assert.equal(statement.status, "addressed");
  assert.equal(statement.originalResolutionId, c.original.id);
  assert.equal(statement.challengeReceiptId, c.exception.receiptId);
  assert.equal(statement.successorResolutionId, c.successor.id);
  const row = statement.uses.find((v) => v.use === "all.1");
  assert.equal(row.outcome, "replaced");
  assert.equal(row.beforeRef, evidenceRef);
  assert.equal(row.afterRef, c.changedRef);
  const signer = c.signer("team-one");
  const signature = signer.signature("statement", "signature");
  const record = (args, keyArgs, sig, dest, code) => c.run("followup-record",
    [...args, ...keyArgs, "--signature", sig, "--out", c.path(dest)], code);
  const response = record(args, signer.keyArgs, signature, "response");
  const stored = c.read("response");
  assert.equal(stored.responseId, response.responseId);
  assert.equal(stored.keyId, signer.id);
  assert.equal(stored.statementId, summary.statementId);
  assert.deepEqual(stored.statement, statement);
  assert.equal(statSync(c.path("response")).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(stored), /PRIVATE_|private-operator|private-sheet|BEGIN (?:PUBLIC|PRIVATE) KEY|cold-evidence-/);
  const check = (args, keyArgs, file = "response", pin = response.responseId, code = 0) =>
    c.run("followup-verify", [...args, ...keyArgs, "--response", c.path(file), "--response-id", pin], code);
  check(args, signer.keyArgs);

  const otherKey = c.signer("team-two");
  check(args, otherKey.keyArgs, "response", response.responseId, 1);
  check(args, [...signer.keyArgs.slice(0, 3), otherKey.id], "response", response.responseId, 1);
  const wrongSignature = otherKey.signature("statement", "wrong-signature");
  record(args, signer.keyArgs, wrongSignature, "wrong-record", 1);
  assert.equal(existsSync(c.path("wrong-record")), false);
  c.put("modified-statement", {...statement, status:"open"});
  record(args, signer.keyArgs, signer.signature("modified-statement", "altered-signature"), "altered-record", 1);

  const alteredHistory = structuredClone(c.exception);
  alteredHistory.observations[0].observedRef = null;
  c.put("altered-challenge", alteredHistory);
  const historyArgs = [...args];
  historyArgs[historyArgs.indexOf("--challenge") + 1] = c.path("altered-challenge");
  c.plan(historyArgs, "untrusted-plan", 1);
  assert.equal(existsSync(c.path("untrusted-plan")), false);

  const swapped = [...args];
  swapped[1] = c.successor.file;
  swapped[3] = c.successor.id;
  swapped[swapped.indexOf("--successor") + 1] = c.original.file;
  swapped[swapped.indexOf("--successor-id") + 1] = c.original.id;
  check(swapped, signer.keyArgs, "response", response.responseId, 1);
  c.put("response-edited", { ...stored, statement: {...statement, challengeReceiptId: "0".repeat(64)} });
  check(args, signer.keyArgs, "response-edited", response.responseId, 1);
  check(args, signer.keyArgs, "response", "0".repeat(64), 1);

  writeFileSync(c.holding("private-sheet"), worksheetBytes);
  check(args, signer.keyArgs, "response", response.responseId, 1);
  writeFileSync(c.holding("private-sheet"), c.corrected);
  check(args, signer.keyArgs);
  c.audit();
});

test("restoration, open issues and new exceptions remain distinct, and unaffected row decisions stay pinned", (t) => {
  const c = followupFixture(t);
  const originalArgs = c.inputs(c.original, c.parentInventory);
  rmSync(c.holding("private-sheet"));
  c.plan(originalArgs, "pending", 2);
  const pending = c.read("pending");
  assert.equal(pending.status, "open");
  assert.equal(pending.uses.find((u) => u.use === "all.1").outcome, "pending");
  const witness = c.signer("pending-key");
  const sig = witness.signature("pending", "pending-sig");
  const signedPending = c.run("followup-record", [...originalArgs, ...witness.keyArgs, "--signature", sig, "--out", c.path("pending-response")], 2);
  c.run("followup-verify", [...originalArgs, ...witness.keyArgs, "--response", c.path("pending-response"), "--response-id", signedPending.responseId], 2);

  writeFileSync(c.holding("private-sheet"), worksheetBytes);
  c.plan(originalArgs, "restored");
  const restored = c.read("restored");
  assert.equal(restored.status, "addressed");
  assert.equal(restored.successorResolutionId, c.original.id);
  assert.equal(restored.uses.find((u) => u.use === "all.1").outcome, "restored");

  rmSync(c.holding("private-other"));
  c.plan(originalArgs, "new-exception", 2);
  const newlyOpen = c.read("new-exception");
  assert.equal(newlyOpen.status, "open");
  assert.ok(newlyOpen.uses.some((u) => u.use === "assessment" && u.outcome === "new-exception"));
  assert.equal(newlyOpen.uses.find((u) => u.use === "all.1").outcome, "restored");

  // An otherwise valid decision changed the unaffected assessment row.
  const changed = c.successorItems.map((item) => item.row === "assessment" ? { ...item, action: "use-left" } : item);
  const substitution = c.adjudicate("unrelated-edit", changed);
  c.plan(c.inputs(substitution, c.inventory(substitution, "invalid-inventory")), "invalid-statement", 1);
  assert.equal(existsSync(c.path("invalid-statement")), false);
  c.audit();
});
