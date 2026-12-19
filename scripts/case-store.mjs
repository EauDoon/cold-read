import { closeSync, constants, fsyncSync, fstatSync, linkSync, lstatSync, mkdtempSync, openSync, readSync,
  readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { checkRevisionWrite, hash, requireCase, transition } from "./case-model.mjs";
import { parseInputJson } from "./review.mjs";

const format = "cold-read.case/1";
const MiB = 1024 * 1024;
const maxJournal = 96 * MiB;
const maxEvent = 40 * MiB;
const maxEvents = 256;
// A release at the ordinary journal limit still has room for its single terminal notice.
const withdrawalReserve = 2048;
const filename = (seq) => String(seq).padStart(5, "0") + ".json";
const encoded = (event) => JSON.stringify(event) + "\n";

export function readBytes(file, limit) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    requireCase(stat.isFile() && stat.size <= limit, "input must be a size-limited regular file");
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const size = readSync(fd, buffer, offset, buffer.length - offset);
      if (!size) break;
      offset += size;
    }
    requireCase(offset === stat.size, "input changed during read");
    return buffer.subarray(0, offset);
  } finally { closeSync(fd); }
}

export function readText(file, limit = 5 * MiB) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readBytes(file, limit));
}

export const recoveryLimits = { maxEvents: maxEvents + 1, maxJournal: maxJournal + withdrawalReserve, maxEvent };

function syncDir(dir) {
  const fd = openSync(dir, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// Commit with a hard link: two operators targeting the same next sequence cannot overwrite one another.
export function writeNew(file, body, beforePublish) {
  const dir = dirname(file);
  const tmp = join(dir, ".pending-" + randomUUID());
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try { writeFileSync(fd, body); fsyncSync(fd); } finally { closeSync(fd); }
    if (beforePublish) beforePublish();
    linkSync(tmp, file);
    syncDir(dir);
  } finally { unlinkSync(tmp); }
}

function envelope(seq, previous, kind, data) {
  const entry = { format, seq, previous, time: new Date().toISOString(), kind, data };
  return { ...entry, digest: hash(JSON.stringify(entry)) };
}

function fresh() {
  return { events: [], state: null, tip: null, bytes: 0 };
}

function consume(snapshot, event) {
  const { digest, ...entry } = event;
  requireCase(Object.keys(entry).length === 6 && entry.format === format &&
    entry.seq === snapshot.events.length + 1 && entry.previous === snapshot.tip &&
    typeof entry.time === "string" && new Date(entry.time).toISOString() === entry.time &&
    typeof entry.kind === "string" && Object.hasOwn(entry, "data") &&
    digest === hash(JSON.stringify(entry)), "journal chain mismatch");
  const bytes = Buffer.byteLength(encoded(event));
  const terminal = entry.kind === "withdraw";
  // The digest is excluded from its own hash. Pin its serialized position as written by envelope().
  if (terminal) requireCase(Object.keys(event).at(-1) === "digest", "noncanonical withdrawal event");
  requireCase(bytes <= (terminal ? withdrawalReserve : maxEvent) &&
    snapshot.bytes + bytes <= maxJournal + (terminal ? withdrawalReserve : 0) &&
    entry.seq <= maxEvents + Number(terminal), "case size limit reached");
  snapshot.state = transition(snapshot.state, entry.kind, entry.data, digest, entry.previous);
  snapshot.events.push(event);
  snapshot.tip = digest;
  snapshot.bytes += bytes;
}

export function replayJournal(events) {
  return extendJournal(fresh(), events);
}

// Recovery owns this in-memory snapshot. Discard it on any replay error.
export function extendJournal(snapshot, events) {
  for (const event of events) consume(snapshot, event);
  return snapshot;
}

export function encodeBackup(snapshot) {
  return JSON.stringify({ format, tip: snapshot.tip, events: snapshot.events }) + "\n";
}

export function loadCase(dir) {
  const stat = lstatSync(dir);
  requireCase(stat.isDirectory() && !(stat.mode & 0o077), "case must be a private directory (0700)");
  const files = readdirSync(dir).filter((name) => !/^\.pending-[a-f0-9-]{36}$/.test(name)).sort();
  requireCase(files.length > 0 && files.length <= maxEvents + 1, "empty or oversized case journal");
  const snapshot = fresh();
  for (const [i, file] of files.entries()) {
    requireCase(file === filename(i + 1), "unexpected file or gap in journal");
    const remaining = snapshot.state?.closure ? withdrawalReserve : Math.min(maxEvent, maxJournal - snapshot.bytes);
    const entry = readText(join(dir, file), remaining);
    const event = JSON.parse(entry);
    requireCase(entry === encoded(event), "noncanonical journal entry");
    consume(snapshot, event);
  }
  return snapshot;
}

function install(dir, events) {
  requireCase(!readdirSync(dirname(dir)).includes(filename(1)), "create cases outside existing journals");
  try {
    lstatSync(dir);
    throw new Error("case destination already exists");
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const stage = mkdtempSync(join(dirname(dir), "." + basename(dir) + "-"));
  try {
    for (const event of events) writeNew(join(stage, filename(event.seq)), encoded(event));
    renameSync(stage, dir);
    syncDir(dirname(dir));
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

export function openCase(dir, data) {
  const snapshot = fresh();
  consume(snapshot, envelope(1, null, "open", data));
  install(dir, snapshot.events);
  return snapshot;
}

export function append(dir, snapshot, kind, data) {
  checkRevisionWrite(snapshot.state, kind, data);
  commitEvent(dir, snapshot, envelope(snapshot.events.length + 1, snapshot.tip, kind, data));
}

export function applyWithdrawal(dir, snapshot, notice, pin) {
  requireCase(notice?.format === "cold-read.withdrawal/1" && Object.keys(notice).length === 2 &&
    notice.event?.kind === "withdraw" && notice.event.digest === pin, "withdrawal notice differs from retained pin");
  if (snapshot.tip === pin) {
    requireCase(encoded(notice.event) === encoded(snapshot.events.at(-1)), "withdrawal differs from recorded event");
    return;
  }
  commitEvent(dir, snapshot, notice.event);
}

function commitEvent(dir, snapshot, event) {
  consume(snapshot, event);
  try { writeNew(join(dir, filename(event.seq)), encoded(event)); }
  catch (e) {
    if (e.code === "EEXIST") throw new Error("case changed concurrently; check status and retry");
    throw e;
  }
}

export function backup(dir, snapshot, file) {
  requireCase(realpathSync(dirname(file)) !== realpathSync(dir), "write backups outside the journal directory");
  writeNew(file, encodeBackup(snapshot));
}

export function decodeBackup(text, expected) {
  const bundle = parseInputJson(text);
  requireCase(bundle?.format === format && Array.isArray(bundle.events) && bundle.events.length > 0 &&
    bundle.events.length <= maxEvents + 1, "invalid case backup");
  const snapshot = replayJournal(bundle.events);
  requireCase(bundle.tip === snapshot.tip && (!expected || expected === snapshot.tip), "backup tip mismatch");
  return snapshot;
}

export function restore(dir, file, expected) {
  const snapshot = decodeBackup(readText(file, maxJournal + MiB), expected);
  install(dir, snapshot.events);
  return snapshot;
}

