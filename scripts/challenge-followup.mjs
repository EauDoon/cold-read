import { createHash, createPublicKey, verify } from "node:crypto";
import { equal, requireCase } from "./case-model.mjs";
import { evidenceRequest } from "./adjudication-evidence.mjs";
import { fingerprint, isDigest } from "./reconciliation.mjs";

export const signingBytes = (statement) => Buffer.from(JSON.stringify(statement, null, 2) + "\n");

export const statementId = (statement) => createHash("sha256").update(signingBytes(statement)).digest("hex");

// A retained receipt can be validated as a historical observation after the files have changed.
export function historicalChallenge(record, receipt, expectedId) {
  const request = evidenceRequest(record);
  requireCase(isDigest(expectedId) && receipt?.receiptId === expectedId && Array.isArray(receipt.observations) &&
    receipt.observations.length === request.references.length, "invalid historical challenge receipt or pin");
  const observations = request.references.map(({ ref, uses }, i) => {
    const observedRef = receipt.observations[i]?.observedRef;
    requireCase(observedRef === null || isDigest(observedRef), "invalid historical observed fingerprint");
    const status = observedRef === null ? "missing" : observedRef === ref ? "matched" : "different";
    return { ref, uses, status, observedRef };
  });
  const status = observations.some((row) => row.status === "different") ? "challenged"
    : observations.some((row) => row.status === "missing") ? "incomplete" : request.deferredRows.length ? "deferred" : "matched";
  const body = { format: "cold-read.evidence-check/1", resolutionId: record.resolutionId, disposition: record.decision.disposition,
    status, deferredRows: request.deferredRows, observations };
  requireCase(fingerprint(body) === expectedId && equal({ ...body, receiptId: expectedId }, receipt), "historical receipt does not match the original resolution and retained ID");
  requireCase(status !== "matched", "original receipt has no unresolved challenge");
  return receipt;
}

function usesOf(record, receipt) {
  const uses = new Map();
  const observations = new Map(receipt.observations.map((o) => [o.ref, o]));
  function add(use, action, ref) {
    const observed = ref === null ? null : observations.get(ref);
    uses.set(use, { action, ref, observedRef: observed?.observedRef ?? null, status: observed?.status ?? "deferred" });
  }
  add("operator", "attestation", record.decision.operatorRef);
  for (const item of record.decision.items) add(item.row, item.action, item.evidenceRef);
  return uses;
}

export function followupStatement(original, prior, successor, current) {
  requireCase(original.packet.packetId === successor.packet.packetId, "successor must concern the same comparison");
  const before = usesOf(original, prior);
  const after = usesOf(successor, current);
  const uses = [];
  for (const [use, old] of before) {
    const next = after.get(use);
    requireCase(next, "successor is missing a comparison use");
    if (old.status === "matched") {
      requireCase(old.ref === next.ref && old.action === next.action, "successor changed a previously matched use");
      if (next.status === "matched") continue;
    }
    let outcome = "pending";
    if (old.status === "matched") outcome = "new-exception";
    else if (next.status === "matched") {
      if (old.status === "deferred") outcome = "completed";
      else outcome = old.ref === next.ref ? "restored" : "replaced";
    }
    uses.push({ use, issue: old.status, beforeAction: old.action, beforeRef: old.ref, beforeObservedRef: old.observedRef,
      afterAction: next.action, afterRef: next.ref, afterObservedRef: next.observedRef, afterStatus: next.status, outcome });
  }
  return { format: "cold-read.followup-statement/1", packetId: original.packet.packetId,
    originalResolutionId: original.resolutionId, challengeReceiptId: prior.receiptId,
    challengeStatus: prior.status, priorDisposition: original.decision.disposition,
    successorResolutionId: successor.resolutionId, successorReceiptId: current.receiptId,
    disposition: successor.decision.disposition, status: current.status === "matched" ? "addressed" : "open", uses };
}

export const followupSuites = Object.freeze({
  ed25519: { bytes: 64, response: "cold-read.followup-response/1" },
  "ml-dsa-65": { bytes: 3309, response: "cold-read.followup-response/2" }
});

export function signingStatement(statement, suite) {
  return suite === "ed25519" ? statement : {
    ...statement, format: "cold-read.followup-statement/2", algorithm: suite
  };
}

export function signedResponse(statement, pem, expectedKeyId, encodedSignature, suite = "ed25519") {
  requireCase(Object.hasOwn(followupSuites, suite), "unsupported signature suite");
  const spec = followupSuites[suite];
  requireCase(suite === "ed25519" ? statement.format === "cold-read.followup-statement/1" :
    statement.format === "cold-read.followup-statement/2" && statement.algorithm === suite, "statement differs from signing policy");
  requireCase(isDigest(expectedKeyId), "invalid pinned public-key fingerprint");
  requireCase(/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(pem), "supply an SPKI public key in PEM format");
  let key;
  try { key = createPublicKey(pem); } catch { throw new Error("invalid or unsupported public key for this runtime"); }
  requireCase(key.asymmetricKeyType === suite, "public key differs from signing policy");
  const keyId = createHash("sha256").update(key.export({ format: "der", type: "spki" })).digest("hex");
  requireCase(keyId === expectedKeyId, "public key differs from independently retained fingerprint");
  requireCase(typeof encodedSignature === "string" && encodedSignature.length <= (suite === "ed25519" ? 256 : 4 * Math.ceil(spec.bytes / 3) + 4),
    "invalid detached signature length");
  const signature = encodedSignature.trim();
  const raw = Buffer.from(signature, "base64");
  requireCase(raw.length === spec.bytes && raw.toString("base64") === signature, "invalid detached signature encoding");
  requireCase(verify(null, signingBytes(statement), key, raw), "signature does not verify for the current statement");
  const body = { format: spec.response, statement, statementId: statementId(statement), keyId, signature };
  if (suite !== "ed25519") body.algorithm = suite;
  return { ...body, responseId: fingerprint(body) };
}
