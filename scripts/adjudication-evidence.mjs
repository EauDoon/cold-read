import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { basename, dirname, join, resolve as absolute } from "node:path";
import { equal, requireCase } from "./case-model.mjs";
import { fingerprint } from "./reconciliation.mjs";

const MiB = 1024 * 1024;
const maxFile = 64 * MiB;
const maxTotal = 256 * MiB;

export function evidenceRequest(record) {
  const byRef = new Map();
  function cite(ref, use) {
    if (!byRef.has(ref)) byRef.set(ref, []);
    byRef.get(ref).push(use);
  }
  cite(record.decision.operatorRef, "operator");
  const deferredRows = [];
  for (const { row, action, evidenceRef } of record.decision.items) {
    if (action === "defer") deferredRows.push(row);
    else cite(evidenceRef, row);
  }
  const references = [...byRef.keys()].sort().map((ref) => ({ ref, uses: byRef.get(ref) }));
  return {
    format: "cold-read.evidence-request/1", resolutionId: record.resolutionId, references, deferredRows,
    inventory: { format: "cold-read.evidence-files/1", resolutionId: record.resolutionId,
      files: references.map(({ ref }) => ({ ref, name: ref })) }
  };
}

function fields(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) && equal(Object.keys(value).sort(), [...keys].sort());
}

function checkedInventory(inventory, request) {
  requireCase(fields(inventory, ["format", "resolutionId", "files"]) && inventory.format === "cold-read.evidence-files/1" &&
    inventory.resolutionId === request.resolutionId, "inventory must belong to the pinned resolution");
  const allowed = new Set(request.references.map(({ ref }) => ref));
  const names = new Map();
  requireCase(Array.isArray(inventory.files) && inventory.files.length <= allowed.size, "invalid inventory length");
  for (const file of inventory.files) {
    requireCase(fields(file, ["ref","name"]) && allowed.has(file.ref) && !names.has(file.ref), "unknown or repeated inventory reference");
    requireCase(typeof file.name === "string" && file.name.trim() && Buffer.byteLength(file.name) <= 255 &&
      !/[\x00-\x1f\x7f/\\]/u.test(file.name) && ![".", ".."].includes(file.name),
    "inventory requires flat filenames in the selected evidence directory");
    names.set(file.ref, file.name);
  }
  return names;
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function fileDigest(root, name, remaining) {
  const path = join(root, name);
  let initial;
  try { initial = lstatSync(path, { bigint: true }); } catch (error) {
    if (error.code === "ENOENT") return { digest: null, size: 0 };
    throw new Error("evidence entry could not be inspected");
  }
  requireCase(initial.isFile(), "evidence entry must be a regular file");
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch (error) {
    throw new Error("evidence entry could not be opened as a local regular file");
  }
  try {
    const before = fstatSync(fd, { bigint: true });
    requireCase(before.isFile() && sameFile(initial, before), "evidence entry changed before hashing");
    requireCase(before.size <= BigInt(maxFile) && before.size <= BigInt(remaining), "evidence size limit exceeded");
    const sha = createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    const size = Number(before.size);
    let offset = 0;
    while (offset < size) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), null);
      requireCase(count > 0, "evidence changed while reading; retry with a stable copy");
      sha.update(buffer.subarray(0, count));
      offset += count;
    }
    const after = fstatSync(fd, { bigint: true });
    let entry;
    try { entry = lstatSync(path, { bigint: true }); } catch { throw new Error("evidence changed while reading"); }
    requireCase(sameFile(before, after) && sameFile(after, entry), "evidence changed while reading; retry with a stable copy");
    return { digest: sha.digest("hex"), size, stable: after };
  } finally { closeSync(fd); }
}

export function heldEvidenceRef(path) {
  const root = dirname(absolute(path));
  const observed = fileDigest(root, basename(path), maxFile);
  requireCase(observed.digest && observed.size > 0, "supply a nonempty regular evidence file");
  return observed.digest;
}

export function checkEvidence(record, inventory, directory) {
  const root = absolute(directory);
  const request = evidenceRequest(record);
  const names = checkedInventory(inventory, request);
  const dir = lstatSync(root, { bigint: true });
  requireCase(dir.isDirectory(), "choose an evidence directory directly");
  const observations = [];
  let remaining = maxTotal;
  const checked = [];
  for (const { ref, uses } of request.references) {
    const name = names.get(ref);
    const { digest, size, stable } = name === undefined ? { digest: null, size: 0 } : fileDigest(root, name, remaining);
    if (stable) checked.push({ name, stable });
    remaining -= size;
    const status = digest === null ? "missing" : digest === ref ? "matched" : "different";
    observations.push({ ref, uses, status, observedRef: digest });
  }
  for (const { name, stable } of checked) {
    let current;
    try { current = lstatSync(join(root, name), { bigint: true }); } catch { throw new Error("evidence changed during the check"); }
    requireCase(sameFile(stable, current), "evidence changed during the check; retry");
  }
  requireCase(sameFile(dir, lstatSync(root, { bigint: true })), "evidence directory changed during the check; retry");
  let status = "matched";
  if (observations.some((item) => item.status === "different")) status = "challenged";
  else if (observations.some((item) => item.status === "missing")) status = "incomplete";
  else if (request.deferredRows.length) status = "deferred";
  const body = { format: "cold-read.evidence-check/1", resolutionId: record.resolutionId,
    disposition: record.decision.disposition, status, deferredRows: request.deferredRows, observations };
  return { ...body, receiptId: fingerprint(body) };
}
