#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { equal, requireCase } from "./case-model.mjs";
import { loadCase, readText, writeNew } from "./case-store.mjs";
import { fingerprint, isDigest, prepare, resolve } from "./reconciliation.mjs";

const sourceFlags = ["left", "left-tip", "right", "right-tip"];
const commands = {
  prepare: [...sourceFlags, "out"],
  worksheet: ["packet", "expect-id"],
  resolve: [...sourceFlags, "packet", "expect-id", "decision", "out"],
  verify: [...sourceFlags, "file", "expect-id"]
};
const help = `Offline case reconciliation, Node 18+, POSIX
  node scripts/reconcile.mjs prepare --left CASE --left-tip SHA --right CASE --right-tip SHA --out NEW
  node scripts/reconcile.mjs worksheet --packet PACKET --expect-id PACKET_ID
  node scripts/reconcile.mjs resolve --left CASE --left-tip SHA --right CASE --right-tip SHA --packet PACKET --expect-id PACKET_ID --decision JSON --out NEW
  node scripts/reconcile.mjs verify --left CASE --left-tip SHA --right CASE --right-tip SHA --file PACKET_OR_RESOLUTION --expect-id ID
Keep the two tips and exported ID independently. Comparison artifacts contain fingerprints and structured outcomes.`;

function readJSON(path) { return JSON.parse(readText(path)); }

function writeOutput(path, value) {
  const directory = realpathSync(dirname(path));
  requireCase(!existsSync(join(directory, "00001.json")), "save exports outside case journals");
  writeNew(path, JSON.stringify(value, null, 2) + "\n");
}

function worksheet(packet, id) {
  const { packetId, ...body } = packet;
  requireCase(body.format === "cold-read.comparison/1" && packetId === id && fingerprint(body) === id, "packet fingerprint mismatch");
  requireCase(["aligned", "needs-review"].includes(body.status), "comparison is ineligible for adjudication");
  requireCase(Array.isArray(body.rows) && body.rows.length <= 64, "invalid packet rows");
  const items = [];
  for (const row of body.rows) {
    requireCase(typeof row?.id === "string" && /^(?:(?:all|evidence|consistency|style|hostile|names|brief|numeric)\.[1-6]|assessment|decision)$/.test(row.id) &&
      Array.isArray(row.issues), "invalid packet row");
    if (row.issues.length) items.push({ row: row.id, action: "defer", evidenceRef: null });
  }
  return { packetId, operatorRef: "", disposition: "hold", items };
}

function summary(packet) {
  return { packetId: packet.packetId, status: packet.status, reasons: packet.reasons,
    comparedRows: packet.rows.length, flaggedRows: packet.rows.filter((row) => row.issues.length).length };
}

function run([command, ...args]) {
  if (!command || command === "--help") return help;
  requireCase(Object.hasOwn(commands, command), "unknown command; see --help");
  const { values } = parseArgs({ args, options: Object.fromEntries(commands[command].map((k) => [k, { type: "string" }])) });
  for (const key of commands[command]) requireCase(values[key]?.trim(), "missing --" + key);
  const expected = values["expect-id"];
  if (expected !== undefined) requireCase(isDigest(expected), "invalid expected ID");
  if (command === "worksheet") return worksheet(readJSON(values.packet), expected);
  function pinned(side) {
    const tip = values[side + "-tip"];
    requireCase(isDigest(tip), side + " needs a SHA-256 audit tip");
    const snapshot = loadCase(values[side]);
    requireCase(snapshot.tip === tip, side + " case has a different audit tip");
    return snapshot;
  }
  const packet = prepare(pinned("left"), pinned("right"));
  if (command === "prepare") {
    writeOutput(values.out, packet);
    return summary(packet);
  }
  if (command === "resolve") {
    requireCase(expected === packet.packetId && equal(readJSON(values.packet), packet), "comparison does not match the two pinned sources");
    const record = resolve(packet, readJSON(values.decision));
    writeOutput(values.out, record);
    return { resolutionId: record.resolutionId, disposition: record.decision.disposition, ...summary(packet) };
  }
  const file = readJSON(values.file);
  if (file?.format === "cold-read.comparison/1") {
    requireCase(expected === packet.packetId && equal(packet, file), "export differs from pinned comparison");
    return { verified: true, ...summary(packet) };
  }
  requireCase(file?.format === "cold-read.reconciliation/1" && equal(file.packet, packet), "invalid resolution or mismatched comparison");
  const record = resolve(packet, file.decision);
  requireCase(expected === record.resolutionId && equal(record, file), "resolution differs from retained ID or sources");
  return { verified: true, resolutionId: record.resolutionId, disposition: record.decision.disposition, ...summary(packet) };
}

try {
  const result = run(process.argv.slice(2));
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
  if (process.argv[2] === "prepare" && result.status === "not-comparable") process.exitCode = 2;
} catch (error) {
  console.error("cold-read reconciliation:", error instanceof SyntaxError ? "invalid JSON input" : error.message);
  process.exitCode = 1;
}
