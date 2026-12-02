import { lstatSync, opendirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { hash, requireCase } from "./case-model.mjs";
import { encodeBackup, loadCase, readBytes, recoveryLimits as limits, replayJournal, writeNew } from "./case-store.mjs";
import { isDigest } from "./reconciliation.mjs";

const fileAt = (sequence) => String(sequence).padStart(5,"0") + ".json";
const stat = (path) => lstatSync(path,{bigint:true});
const stamp = (s) => [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join("/");
const pending = /^\.pending-[a-f0-9-]{36}$/;
const canonicalName = /^\d{5}\.json$/;

function physical(path) {
  const root = resolve(path);
  requireCase(realpathSync(root) === root, "use physical paths without symlinks");
  return root;
}

export function checkpoint(path) {
  const snapshot = loadCase(physical(path));
  return {format:"cold-read.recovery-checkpoint/1",genesis:snapshot.events[0].digest,tip:snapshot.tip,
    events:snapshot.events.length,backupId:hash(encodeBackup(snapshot))};
}

function inventory(path) {
  const root = physical(path);
  const dir = stat(root);
  requireCase(dir.isDirectory() && !(dir.mode & 0o077n), "replica must be a private directory");
  const files = new Map();
  let bytes = 0;
  let examined = 0;
  const listing = opendirSync(root);
  try {
    for (let entry; (entry = listing.readSync()) !== null;) {
      requireCase(++examined <= limits.maxEvents + 32, "replica has too many entries");
      if (pending.test(entry.name)) continue;
      const seq = Number.parseInt(entry.name,10);
      requireCase(canonicalName.test(entry.name) && seq >= 1 && seq <= limits.maxEvents, "unexpected replica entry");
      const file = join(root,entry.name);
      const s = stat(file);
      requireCase(s.isFile() && s.size <= BigInt(limits.maxEvent), "replica event must be a size-limited regular file");
      bytes += Number(s.size);
      requireCase(bytes <= limits.maxJournal, "replica exceeds journal size limit");
      files.set(seq,{file,stamp:stamp(s)});
    }
  } finally { listing.closeSync(); }
  return {root,dirStamp:stamp(dir),identity:[dir.dev,dir.ino].join("/"),files,observations:[]};
}

function stable(replicas) {
  for (const source of replicas) {
    requireCase(physical(source.root) === source.root && stamp(stat(source.root)) === source.dirStamp, "replica changed during recovery");
    for (const f of source.files.values()) {
      requireCase(stamp(stat(f.file)) === f.stamp, "replica event changed during recovery");
    }
  }
}

function candidate(bytes, sequence) {
  try {
    const raw = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
    const event = JSON.parse(raw);
    if (!event || typeof event !== "object" || Array.isArray(event)) return {status:"damaged"};
    const {digest,...body} = event;
    if (!isDigest(digest) || hash(JSON.stringify(body)) !== digest) return {status:"damaged"};
    // An event ID excludes its digest field and cannot distinguish every serialization with that ID.
    if (raw !== JSON.stringify(event) + "\n" || Object.keys(event).at(-1) !== "digest") return {status:"ambiguous-encoding"};
    if (event.seq !== sequence) return {status:"misnumbered"};
    return {status:"available",event};
  } catch { return {status:"damaged"}; }
}

export function scan(paths, genesis, tip, count) {
  requireCase(isDigest(genesis) && isDigest(tip) && Number.isSafeInteger(count) && count >= 1 && count <= limits.maxEvents,
    "supply independently retained genesis, tip and event count");
  requireCase(paths.length >= 2 && paths.length <= 6, "provide two to six replica directories");
  const replicas = paths.map(inventory);
  requireCase(new Set(replicas.map((r) => r.identity)).size === replicas.length, "replica directories must be distinct");
  const issues = [];
  const repairs = [];
  const events = [];
  let bytesUsed = 0;
  for (const [i,replica] of replicas.entries()) {
    if ([...replica.files.keys()].some((n) => n > count)) issues.push({code:"later-events",replica:i + 1});
  }
  for (let sequence = 1; sequence <= count; sequence++) {
    let selected;
    let selectedId;
    const available = [];
    const damaged = [];
    const missing = [];
    const conflicts = new Set();
    for (const [i,replica] of replicas.entries()) {
      const file = replica.files.get(sequence);
      if (!file) { missing.push(i + 1); replica.observations.push(null); continue; }
      const bytes = readBytes(file.file,limits.maxEvent);
      requireCase(stamp(stat(file.file)) === file.stamp, "replica event changed during recovery");
      const rawId = hash(bytes);
      replica.observations.push(rawId);
      const observed = candidate(bytes,sequence);
      if (observed.status === "damaged") { damaged.push(i + 1); continue; }
      if (observed.status !== "available") { conflicts.add(observed.status); continue; }
      available.push(i + 1);
      if (selectedId && selectedId !== rawId) { conflicts.add("conflicting-events"); continue; }
      if (!selected) {
        selected = observed.event;
        selectedId = rawId;
        bytesUsed += bytes.length;
        requireCase(bytesUsed <= limits.maxJournal, "combined journal exceeds size limit");
      }
    }
    if (!selected) conflicts.add("no-valid-copy");
    for (const code of conflicts) issues.push({code,sequence});
    if (damaged.length || missing.length || conflicts.size) repairs.push({sequence,available,damaged,missing});
    if (selected) events.push(selected);
  }
  stable(replicas);
  let snapshot;
  if (!issues.length) {
    if (events[0].digest !== genesis || events.at(-1).digest !== tip) issues.push({code:"pin-mismatch"});
    else {
      try { snapshot = replayJournal(events); }
      catch { issues.push({code:"invalid-journal"}); }
    }
  }
  const info = {format:"cold-read.recovery-scan/1",genesis,tip,events:count,replicas:replicas.length,repairs,issues};
  if (!snapshot) return {report:{...info,status:"blocked",planId:null}};
  // Inventory IDs bind raw bytes, including damage, while allowing relocation and a different argument order.
  const inventories = replicas.map((r) => hash(JSON.stringify(r.observations))).sort();
  const planId = hash(JSON.stringify({format:"cold-read.recovery-plan/1",genesis,tip,count,inventories}));
  return {replicas,snapshot,report:{...info,status:"recoverable",planId}};
}

export function recoveryOutput(output, roots = []) {
  const dest = resolve(output);
  const parent = physical(dirname(dest));
  requireCase(!canonicalName.test(basename(dest)) && !basename(dest).startsWith(".pending-"), "choose a backup filename outside journal conventions");
  requireCase(roots.every((root) => parent !== root && !parent.startsWith(root + sep)), "save the backup outside replica directories");
  for (let dir = parent; ; dir = dirname(dir)) {
    requireCase(!lstatSync(join(dir,fileAt(1)),{throwIfNoEntry:false}), "save the backup outside journals");
    if (dirname(dir) === dir) break;
  }
  return dest;
}

export function assemble(result, expected, output, expectedBackup) {
  requireCase(result.snapshot && isDigest(expected) && expected === result.report.planId, "recovery plan differs from retained fingerprint");
  const dest = recoveryOutput(output,result.replicas.map(({root}) => root));
  const encoded = encodeBackup(result.snapshot);
  const backupId = hash(encoded);
  if (expectedBackup !== undefined) requireCase(backupId === expectedBackup, "backup differs from retained fingerprint");
  writeNew(dest,encoded,() => stable(result.replicas));
  return {status:"assembled",planId:expected,backupId,tip:result.snapshot.tip,events:result.snapshot.events.length};
}
