#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { equal, requireCase } from "./case-model.mjs";
import { loadCase, readText, writeNew } from "./case-store.mjs";
import { checkEvidence, evidenceRequest } from "./adjudication-evidence.mjs";
import { followupStatement, followupSuites, historicalChallenge, signedResponse, signingStatement, statementId } from "./challenge-followup.mjs";
import { fingerprint, isDigest, prepare, resolve } from "./reconciliation.mjs";

const sourceFlags = ["left", "left-tip", "right", "right-tip"];
const resolutionFlags = [...sourceFlags, "file", "expect-id"];
const evidenceFlags = [...resolutionFlags, "dir", "inventory"];
const followupFlags = [...evidenceFlags, "challenge", "challenge-id", "successor", "successor-id"];
const signerFlags = ["public-key", "key-id"];
const commands = {
  prepare: [...sourceFlags, "out"],
  worksheet: ["packet", "expect-id"],
  resolve: [...sourceFlags, "packet", "expect-id", "decision", "out"],
  verify: resolutionFlags,
  "evidence-request": resolutionFlags,
  "evidence-check": [...evidenceFlags, "out"],
  "evidence-verify": [...evidenceFlags, "receipt", "receipt-id"],
  "followup-plan": [...followupFlags, "out"],
  "followup-record": [...followupFlags, ...signerFlags, "signature", "out"],
  "followup-verify": [...followupFlags, ...signerFlags, "response", "response-id"]
};
const help = `Offline case reconciliation, Node 18+, POSIX
  node scripts/reconcile.mjs prepare --left CASE --left-tip SHA --right CASE --right-tip SHA --out NEW
  node scripts/reconcile.mjs worksheet --packet PACKET --expect-id PACKET_ID
  node scripts/reconcile.mjs resolve --left CASE --left-tip SHA --right CASE --right-tip SHA --packet PACKET --expect-id PACKET_ID --decision JSON --out NEW
  node scripts/reconcile.mjs verify --left CASE --left-tip SHA --right CASE --right-tip SHA --file PACKET_OR_RESOLUTION --expect-id ID
  evidence-request: use the verify flags with a resolution; outputs the cited references and inventory template.
  evidence-check: add --dir DIRECTORY --inventory JSON --out NEW to the same resolution flags.
  evidence-verify: add --dir DIRECTORY --inventory JSON --receipt RECEIPT --receipt-id SHA.
  followup-plan: use original resolution flags, --challenge HISTORIC_RECEIPT --challenge-id SHA
    --successor NEXT_RESOLUTION --successor-id SHA --inventory NEXT_INVENTORY --dir NEXT_HOLDINGS --out NEW.
  followup-record: same flags, plus --public-key PEM --key-id SHA --signature BASE64_FILE.
  followup-verify: same source and evidence flags, plus --public-key PEM --key-id SHA --response FILE --response-id SHA.
All followup commands accept --signature-suite ed25519|ml-dsa-65. Default ed25519 reads historical v1.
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

function verifiedResolution(packet, file, expected) {
  requireCase(file?.format === "cold-read.reconciliation/1" && equal(file.packet, packet), "invalid resolution or mismatched comparison");
  const record = resolve(packet, file.decision);
  requireCase(expected === record.resolutionId && equal(record, file), "resolution differs from retained ID or sources");
  return record;
}

function followup(command, values, record) {
  const suite = values["signature-suite"]?.[0] ?? "ed25519";
  const spec = followupSuites[suite];
  const prior = historicalChallenge(record, readJSON(values.challenge), values["challenge-id"]);
  const successor = verifiedResolution(record.packet, readJSON(values.successor), values["successor-id"]);
  let retained;
  if (command === "followup-verify") {
    retained = readJSON(values.response);
    requireCase(retained?.format === spec.response && isDigest(values["response-id"]) &&
      retained.responseId === values["response-id"], "response differs from retained ID");
  }
  const current = checkEvidence(successor, readJSON(values.inventory), values.dir);
  const statement = signingStatement(followupStatement(record, prior, successor, current), suite);
  const result = { statementId: statementId(statement), status: statement.status, disposition: statement.disposition };
  if (command === "followup-plan") {
    writeOutput(values.out, statement);
    return result;
  }
  const signature = retained ? retained.signature : readText(values.signature, suite === "ed25519" ? 256 : 4 * Math.ceil(spec.bytes / 3) + 4);
  const response = signedResponse(statement, readText(values["public-key"], 4096), values["key-id"], signature, suite);
  if (command === "followup-record") writeOutput(values.out, response);
  else requireCase(equal(response, retained), "response does not reproduce from the supplied inputs");
  return { ...result, responseId: response.responseId, keyId: response.keyId, signatureVerified: true };
}

function run([command, ...args]) {
  if (!command || command === "--help") return help;
  requireCase(Object.hasOwn(commands, command), "unknown command; see --help");
  const options = Object.fromEntries(commands[command].map((k) => [k, { type: "string" }]));
  if (command.startsWith("followup-")) options["signature-suite"] = { type: "string", multiple: true };
  const { values } = parseArgs({ args, options });
  const selection = values["signature-suite"];
  requireCase(!selection || (selection.length === 1 && Object.hasOwn(followupSuites, selection[0])), "select one supported signature suite");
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
  if (command === "verify" && file?.format === "cold-read.comparison/1") {
    requireCase(expected === packet.packetId && equal(packet, file), "export differs from pinned comparison");
    return { verified: true, ...summary(packet) };
  }
  const record = verifiedResolution(packet, file, expected);
  if (command.startsWith("followup-")) return followup(command, values, record);
  if (command === "verify") return { verified: true, heldEvidence: "not-checked", resolutionId: record.resolutionId, disposition: record.decision.disposition, ...summary(packet) };
  if (command === "evidence-request") return evidenceRequest(record);
  let retained;
  if (command === "evidence-verify") {
    retained = readJSON(values.receipt);
    requireCase(retained && typeof retained === "object", "invalid evidence receipt");
    const { receiptId, ...body } = retained;
    requireCase(body.format === "cold-read.evidence-check/1" && body.resolutionId === record.resolutionId &&
      isDigest(values["receipt-id"]) && receiptId === values["receipt-id"] && fingerprint(body) === receiptId,
    "evidence receipt differs from the retained ID or pinned resolution");
  }
  const receipt = checkEvidence(record, readJSON(values.inventory), values.dir);
  if (command === "evidence-check") {
    writeOutput(values.out, receipt);
    return receipt;
  }
  requireCase(equal(receipt, retained),
    "evidence receipt does not reproduce against the current holdings and retained ID");
  return { receiptVerified: true, receiptId: receipt.receiptId, resolutionId: record.resolutionId,
    disposition: receipt.disposition, status: receipt.status, deferredRows: receipt.deferredRows };
}

try {
  const result = run(process.argv.slice(2));
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
  if ((process.argv[2] === "prepare" && result.status === "not-comparable") ||
    (process.argv[2]?.startsWith("followup-") && result.status === "open") ||
    (["evidence-check", "evidence-verify"].includes(process.argv[2]) && result.status !== "matched")) process.exitCode = 2;
} catch (error) {
  console.error("cold-read reconciliation:", error instanceof SyntaxError ? "invalid JSON input" : error.message);
  process.exitCode = 1;
}
