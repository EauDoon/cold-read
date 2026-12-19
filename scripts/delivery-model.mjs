import { constants, closeSync, fstatSync, lstatSync, opendirSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { hash, requireCase } from "./case-model.mjs";
import { parseInputJson } from "./review.mjs";
import { loadCase, readText, writeNew } from "./case-store.mjs";
import { deliveryArchive } from "./delivery-format.mjs";

const MiB = 1024 * 1024;
const maxTotal = 32 * MiB;
const maxArchive = maxTotal + 33 * 1024;
export const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const portable = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(v)
  && !v.endsWith(".") && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(v);
const fields = (o, keys) => !!o && typeof o === "object" && !Array.isArray(o) &&
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

function physical(path) {
  const resolved = resolve(path);
  requireCase(realpathSync(resolved) === resolved, "use a physical path without symlinks");
  return resolved;
}

function directory(path) {
  const root = physical(path);
  requireCase(lstatSync(root).isDirectory(), "expected a directory");
  return root;
}

function manifest(path) {
  const m = parseInputJson(readText(physical(path), 16384));
  requireCase(fields(m, ["format","entries"]) && m.format === "cold-read.delivery/1" &&
    Array.isArray(m.entries) && m.entries.length > 0 && m.entries.length <= 32, "invalid manifest");
  const names = new Set();
  for (const entry of m.entries) {
    requireCase(fields(entry, ["case","name","tip"]) && portable(entry.case) && portable(entry.name) && digest(entry.tip),
      "invalid manifest entry");
    const name = entry.name.toLowerCase();
    requireCase(!names.has(name), "duplicate output name");
    names.add(name);
  }
  return m.entries;
}

export function sources(file, cases) {
  const entries = manifest(file);
  const root = directory(cases);
  const seen = new Set();
  let size = 0;
  return entries.map((entry, index) => {
    const member = { slot:index + 1, name:entry.name, dir:join(root, entry.case), status:"source-invalid" };
    let source;
    try { source = loadCase(physical(member.dir)); }
    catch { return member; }
    if (source.tip !== entry.tip) return { ...member, status:"source-tip-mismatch" };
    if (source.state.withdrawal) return { ...member, status:"source-withdrawn" };
    if (source.state.closure?.decision !== "release") return { ...member, status:"source-unreleased" };
    const lineage = source.events[0].digest;
    requireCase(!seen.has(lineage), "duplicate source lineage");
    seen.add(lineage);
    const revision = source.state.versions.at(-1);
    const bytes = Buffer.from(revision.artifact, "utf8");
    size += bytes.length;
    requireCase(size <= maxTotal, "approved bytes exceed delivery limit");
    return { ...member, status:"matched", bytes, pin:{ name:entry.name, lineage, tip:entry.tip,
      artifactId:revision.artifactId, reportId:source.state.closure.reportId } };
  });
}

function same(a, b) {
  return ["dev","ino","size","mtimeNs","ctimeNs"].every((key) => a[key] === b[key]);
}

const stat = (path) => lstatSync(path, {bigint:true});
function readFile(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd, {bigint:true});
    requireCase(before.isFile() && before.size <= BigInt(limit), "invalid or oversized regular file");
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const size = readSync(fd, bytes, offset, bytes.length - offset);
      requireCase(size > 0, "file changed during read");
      offset += size;
    }
    requireCase(same(before, fstatSync(fd, {bigint:true})) && same(before, stat(path)), "file changed during read");
    return {bytes, before};
  } finally { closeSync(fd); }
}

export function inspect(members, folder) {
  const root = directory(folder);
  const before = stat(root);
  const names = new Set();
  const expected = new Set(members.map((m) => m.name));
  let extra = 0;
  const entries = opendirSync(root);
  try {
    for (let entry; (entry = entries.readSync()) !== null;) {
      if (expected.has(entry.name)) names.add(entry.name);
      else extra++;
    }
  } finally { entries.closeSync(); }
  const snapshots = [];
  for (const m of members) {
    if (m.status !== "matched") continue;
    if (!names.has(m.name)) { m.status = "missing"; continue; }
    const path = join(root, m.name);
    try {
      const outgoing = readFile(path, m.bytes.length);
      snapshots.push({path, before:outgoing.before});
      if (!m.bytes.equals(outgoing.bytes)) m.status = "different";
      else m.bytes = outgoing.bytes;
    } catch {
      const local = stat(path);
      m.status = local.isFile() && local.size > BigInt(m.bytes.length) ? "different" : "unreadable";
    }
  }
  requireCase(same(before, stat(root)) && snapshots.every((s) => same(s.before, stat(s.path))),
    "outbox changed during preflight");
  return result(members, extra);
}

function ordered(members) {
  return members.slice().sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

// A recipient has the extracted files and the original digest, without the private case store.
export function received(folder, archiveId) {
  const root = directory(folder);
  const before = stat(root);
  const members = [];
  const names = new Set();
  let size = 0;
  const entries = opendirSync(root);
  try {
    for (let entry; (entry = entries.readSync()) !== null;) {
      const name = entry.name;
      requireCase(members.length < 32 && portable(name) && !names.has(name.toLowerCase()),
        "expected up to 32 distinct delivery filenames");
      names.add(name.toLowerCase());
      const path = join(root, name);
      const file = readFile(path, maxTotal - size);
      size += file.bytes.length;
      members.push({ name, path, ...file });
    }
  } finally { entries.closeSync(); }
  requireCase(same(before, stat(root)) && members.every((m) => same(m.before, stat(m.path))),
    "received files changed during comparison");
  const matched = members.length > 0 && hash(deliveryArchive(ordered(members))) === archiveId;
  return { status: matched ? "matched" : "different", files: members.length };
}

export function result(members, extra) {
  const ready = !extra && members.every((m) => m.status === "matched");
  const slots = members.map(({slot,status}) => ({slot,status}));
  const planId = ready ? hash(JSON.stringify({format:"cold-read.delivery-plan/1", entries:ordered(members).map((m) => m.pin)})) : null;
  return {status:ready ? "ready" : "blocked", slots, extra, planId};
}

export function publish(members, folder, out) {
  return writeArchive(members, out, [directory(folder)]);
}

export function rebuild(members, out, archiveId) {
  requireCase(digest(archiveId), "supply the original archive digest");
  return writeArchive(members, out, [], archiveId);
}

function writeArchive(members, out, excluded, expected) {
  const dest = resolve(out);
  const parent = directory(dirname(dest));
  const forbidden = [...excluded, ...members.map((m) => m.dir)];
  requireCase(forbidden.every((root) => parent !== root && !parent.startsWith(root + sep)),
    "write archive outside the outbox and source journals");
  // Protect other journals as well, including ones outside the supplied case root.
  for (let path = parent; ; path = dirname(path)) {
    requireCase(!lstatSync(join(path, "00001.json"), {throwIfNoEntry:false}), "write archive outside case journals");
    if (dirname(path) === path) break;
  }
  const archive = deliveryArchive(ordered(members));
  const archiveId = hash(archive);
  requireCase(expected === undefined || archiveId === expected, "rebuilt archive differs from retained digest");
  writeNew(dest, archive, () => {
    for (const member of members) {
      let tip;
      try { tip = loadCase(physical(member.dir)).tip; }
      catch { throw new Error("source unavailable before archive publication"); }
      requireCase(tip === member.pin.tip, "source changed before archive publication");
    }
  });
  return archiveId;
}

export function verify(members, path, archiveId) {
  const expected = deliveryArchive(ordered(members));
  const {bytes} = readFile(physical(path), maxArchive);
  requireCase(hash(bytes) === archiveId && bytes.equals(expected), "archive does not match retained pins and approved sources");
}
