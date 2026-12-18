import { hash, requireCase } from "./case-model.mjs";
import { decodeBackup, encodeBackup, readBytes, recoveryLimits, replayJournal, writeNew } from "./case-store.mjs";
import { recoveryOutput } from "./recovery-model.mjs";
import { isDigest } from "./reconciliation.mjs";

const format = "cold-read.backup-update/1";
const maxFile = recoveryLimits.maxJournal + 1024 * 1024;

function pinnedText(file, expected, limit = maxFile) {
  requireCase(isDigest(expected), "supply an independently retained SHA-256");
  const bytes = readBytes(file,limit);
  requireCase(hash(bytes) === expected, "input differs from retained SHA-256");
  return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
}

export function makeUpdate(v) {
  const target = decodeBackup(pinnedText(v.target,v["expect-target"]));
  let base;
  if (v["base-events"] !== undefined) {
    const count = Number(v["base-events"]);
    requireCase(/^[1-9]\d*$/.test(v["base-events"]) && count < target.events.length,
      "choose a checkpoint before the target");
    // The full target already replayed. Reconstruct only the earlier backup envelope.
    const events = target.events.slice(0, count);
    base = { events, tip: events.at(-1).digest };
    requireCase(hash(encodeBackup(base)) === v["expect-base"], "checkpoint differs from retained backup");
  } else {
    base = decodeBackup(pinnedText(v.base,v["expect-base"]));
  }
  requireCase(base.events.length < target.events.length &&
    target.events[base.events.length - 1].digest === base.tip, "target must strictly extend the base journal");
  // Matching event pointers do not bind every serialization of the digest field.
  for (const [index,event] of base.events.entries()) {
    requireCase(JSON.stringify(event) === JSON.stringify(target.events[index]), "backup prefixes differ");
  }
  const events = target.events.slice(base.events.length);
  const delta = {format,baseId:v["expect-base"],baseTip:base.tip,targetId:v["expect-target"],tip:target.tip,events};
  requireCase(hash(encodeBackup(target)) === delta.targetId, "target must be a standard writer-produced backup");
  const bytes = JSON.stringify(delta) + "\n";
  writeNew(recoveryOutput(v.out),bytes);
  return {deltaId:hash(bytes),baseId:delta.baseId,targetId:delta.targetId,tip:delta.tip,eventsAdded:events.length};
}

function parseUpdate(text) {
  const delta = JSON.parse(text);
  requireCase(delta && Object.keys(delta).length === 6 && delta.format === format &&
    isDigest(delta.baseId) && isDigest(delta.targetId) && delta.baseId !== delta.targetId &&
    isDigest(delta.baseTip) && isDigest(delta.tip) && Array.isArray(delta.events) && delta.events.length > 0 &&
    delta.events.length < recoveryLimits.maxEvents, "invalid backup update");
  return delta;
}

function applyUpdate(base, delta) {
  requireCase(base.tip === delta.baseTip, "update does not extend the current case tip");
  requireCase(base.events.length + delta.events.length <= recoveryLimits.maxEvents, "combined case exceeds event limit");
  const restored = replayJournal([...base.events,...delta.events]);
  requireCase(restored.tip === delta.tip && hash(encodeBackup(restored)) === delta.targetId,
    "replayed backup differs from accepted target");
  return restored;
}

export function advanceBackup(v) {
  const delta = parseUpdate(pinnedText(v.delta,v["expect-delta"]));
  requireCase(delta.baseId === v["expect-base"] && delta.targetId === v["expect-target"],
    "update does not match the accepted base and target");
  const base = decodeBackup(pinnedText(v.base,v["expect-base"]),delta.baseTip);
  const restored = applyUpdate(base,delta);
  writeNew(recoveryOutput(v.out),encodeBackup(restored));
  return {backupId:delta.targetId,tip:restored.tip,events:restored.events.length,eventsAdded:delta.events.length};
}

export function catchUp(v, pairs) {
  requireCase(pairs.length >= 2 && pairs.length <= 32 && pairs.length % 2 === 0 && isDigest(v["expect-target"]),
    "provide one to sixteen update files with their retained SHA-256 values and a target");
  const updates = new Map();
  let remaining = maxFile;
  for (let i = 0; i < pairs.length; i += 2) {
    const text = pinnedText(pairs[i], pairs[i+1], remaining);
    remaining -= Buffer.byteLength(text);
    const delta = parseUpdate(text);
    requireCase(!updates.has(delta.baseId), "duplicate update or competing continuations");
    updates.set(delta.baseId,{delta,pin:pairs[i+1]});
  }
  let current = v["expect-base"];
  let snapshot = decodeBackup(pinnedText(v.base,current));
  const initial = snapshot.events.length;
  const applied = [];
  while (updates.size) {
    requireCase(current !== v["expect-target"], "additional updates exist beyond the selected target or outside its route");
    const entry = updates.get(current);
    requireCase(entry, "missing update or unrelated history");
    updates.delete(current);
    snapshot = applyUpdate(snapshot,entry.delta);
    current = entry.delta.targetId;
    applied.push(entry.pin);
  }
  requireCase(current === v["expect-target"], "complete route does not reach the accepted target");
  writeNew(recoveryOutput(v.out),encodeBackup(snapshot));
  return {backupId:current,tip:snapshot.tip,events:snapshot.events.length,
    eventsAdded:snapshot.events.length - initial,applied};
}
