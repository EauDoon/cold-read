import { hash, requireCase } from "./case-model.mjs";
import { decodeBackup, encodeBackup, extendJournal, readBytes, recoveryLimits, writeNew } from "./case-store.mjs";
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
  // The base has already replayed. Check each new transition once, retaining
  // the full encoded backup comparison at every intermediate checkpoint.
  const restored = extendJournal(base,delta.events);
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

function replayUpdates(v, pairs) {
  requireCase(pairs.length >= 2 && pairs.length <= 32 && pairs.length % 2 === 0 && isDigest(v["expect-target"]),
    "provide one to sixteen update files with their retained SHA-256 values and a target");
  const updates = new Map();
  let remaining = maxFile;
  for (let i = 0; i < pairs.length; i += 2) {
    const text = pinnedText(pairs[i], pairs[i+1], remaining);
    remaining -= Buffer.byteLength(text);
    const delta = parseUpdate(text);
    requireCase(!updates.has(delta.baseId), "duplicate update or competing continuations");
    updates.set(delta.baseId,{delta,pin:pairs[i+1],position:i/2+1});
  }
  let current = v["expect-base"];
  let snapshot = decodeBackup(pinnedText(v.base,current));
  const initial = snapshot.events.length;
  const applied = [];
  while (current !== v["expect-target"] && updates.has(current)) {
    const entry = updates.get(current);
    updates.delete(current);
    snapshot = applyUpdate(snapshot,entry.delta);
    current = entry.delta.targetId;
    applied.push(entry.pin);
  }
  return {current,snapshot,initial,applied,updates};
}

export function planUpdates(v, pairs) {
  const {current,snapshot,applied,updates} = replayUpdates(v,pairs);
  const targetId = v["expect-target"];
  // Pending endpoints come from the supplied files. Only the contiguous prefix has replayed.
  const pending = [...updates.values()].map(({position,delta}) =>
    ({position,baseId:delta.baseId,targetId:delta.targetId}));
  const status = current !== targetId ? "incomplete" : pending.length ? "extra" : "ready";
  return {status,targetId,verifiedThrough:{backupId:current,tip:snapshot.tip,events:snapshot.events.length},
    applied,pending};
}

export function catchUp(v, pairs) {
  const {current,snapshot,initial,applied,updates} = replayUpdates(v,pairs);
  requireCase(!updates.size || current !== v["expect-target"],
    "additional updates exist beyond the selected target or outside its route");
  requireCase(!updates.size, "missing update or unrelated history");
  requireCase(current === v["expect-target"], "complete route does not reach the accepted target");
  writeNew(recoveryOutput(v.out),encodeBackup(snapshot));
  return {backupId:current,tip:snapshot.tip,events:snapshot.events.length,
    eventsAdded:snapshot.events.length - initial,applied};
}
