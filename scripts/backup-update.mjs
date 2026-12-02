import { hash, requireCase } from "./case-model.mjs";
import { decodeBackup, encodeBackup, readBytes, recoveryLimits, replayJournal, writeNew } from "./case-store.mjs";
import { recoveryOutput } from "./recovery-model.mjs";
import { isDigest } from "./reconciliation.mjs";

const format = "cold-read.backup-update/1";
const maxFile = recoveryLimits.maxJournal + 1024 * 1024;

function pinnedText(file, expected) {
  requireCase(isDigest(expected), "supply an independently retained SHA-256");
  const bytes = readBytes(file,maxFile);
  requireCase(hash(bytes) === expected, "input differs from retained SHA-256");
  return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
}

export function makeUpdate(v) {
  const base = decodeBackup(pinnedText(v.base,v["expect-base"]));
  const target = decodeBackup(pinnedText(v.target,v["expect-target"]));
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

export function advanceBackup(v) {
  const delta = JSON.parse(pinnedText(v.delta,v["expect-delta"]));
  requireCase(delta && Object.keys(delta).length === 6 && delta.format === format &&
    delta.baseId === v["expect-base"] && delta.targetId === v["expect-target"] && isDigest(delta.targetId) &&
    isDigest(delta.baseTip) && isDigest(delta.tip) && Array.isArray(delta.events) && delta.events.length > 0 &&
    delta.events.length < recoveryLimits.maxEvents, "update does not match the accepted base and target");
  const base = decodeBackup(pinnedText(v.base,v["expect-base"]),delta.baseTip);
  requireCase(base.events.length + delta.events.length <= recoveryLimits.maxEvents, "combined case exceeds event limit");
  const restored = replayJournal([...base.events,...delta.events]);
  const bytes = encodeBackup(restored);
  requireCase(restored.tip === delta.tip && hash(bytes) === delta.targetId, "replayed backup differs from accepted target");
  writeNew(recoveryOutput(v.out),bytes);
  return {backupId:delta.targetId,tip:restored.tip,events:restored.events.length,eventsAdded:delta.events.length};
}
