#!/usr/bin/env node
import { parseArgs } from "node:util";
import { append, backup, loadCase, openCase, readText, restore } from "./case-store.mjs";
import { current, equal, exportLedger, handoff, hash, preview, requireCase, summary } from "./case-model.mjs";

const commands = {
  init: ["rubric", "request"], version: ["artifact"], handoff: ["lens"], template: ["lens"],
  receipt: ["file"], evidence: ["file"], preview: [], assess: [], close: ["file"],
  status: [], history: [], inspect: ["round"], ledger: [], audit: [], backup: ["file"], restore: ["file"]
};
const usage = `cold-read case commands (offline; Node 18+ on a POSIX filesystem)
  init --case NEW --rubric FILE [--request FILE]
  version --case DIR --artifact FILE
  handoff|template --case DIR --lens LENS
  receipt|evidence|close --case DIR --file FILE
  preview|assess|status|history|ledger|audit --case DIR
  inspect --case DIR --round 1|2
  backup --case DIR --file NEW
  restore --case NEW --file BACKUP [--expect-tip DIGEST]
All existing-case operations accept --expect-tip DIGEST. Save the audit tip separately.
Private outputs: handoff contains the draft, inspect contains all original round evidence.`;

function run([command, ...args]) {
  if (!command || command === "--help") return usage;
  requireCase(Object.hasOwn(commands, command), "unknown command; see --help");
  const keys = ["case", ...commands[command], ...(command === "init" ? [] : ["expect-tip"])];
  const { values } = parseArgs({ args, options: Object.fromEntries(keys.map((k) => [k, { type: "string" }])) });
  const required = (k) => {
    requireCase(values[k]?.trim(), "missing --" + k);
    return values[k];
  };
  const dir = required("case");
  const expected = values["expect-tip"];
  if (expected !== undefined) requireCase(/^[a-f0-9]{64}$/.test(expected), "invalid expected tip");
  const jsonFile = (k) => JSON.parse(readText(required(k)));
  if (command === "init") {
    const data = { rubric: jsonFile("rubric") };
    if (values.request !== undefined) data.request = readText(required("request"));
    return summary(openCase(dir, data).state);
  }
  if (command === "restore") {
    const restored = restore(dir, required("file"), expected);
    return { tip: restored.tip, ...summary(restored.state) };
  }

  const snapshot = loadCase(dir);
  requireCase(!expected || snapshot.tip === expected, "case tip differs from expected tip");
  const { state } = snapshot;
  const save = (kind, data) => append(dir, snapshot, kind, data);
  switch (command) {
    case "status": return { tip: snapshot.tip, ...summary(state) };
    case "audit": return { verified: true, events: snapshot.events.length, tip: snapshot.tip };
    case "history": return snapshot.events.map(({ seq, time, kind, digest }) => ({ seq, time, kind, digest }));
    case "inspect": {
      const round = required("round");
      requireCase(["1", "2"].includes(round) && state.versions[Number(round) - 1], "unknown artifact version");
      const v = state.versions[Number(round) - 1];
      return { ...v, ...(v === state.versions.at(-1) && state.closure ? { closure: state.closure } : {}) };
    }
    case "backup":
      backup(dir, snapshot, required("file"));
      return { tip: snapshot.tip, events: snapshot.events.length };
    case "ledger": return exportLedger(state);
    case "version":
      save("version", { artifact: readText(required("artifact")) });
      break;
    case "handoff":
    case "template": {
      const lens = required("lens");
      const v = current(state);
      requireCase(!v.report && !state.closure, "round already finalized");
      const output = handoff(state, lens, command === "template");
      if (command === "handoff" && !v.dispatched.includes(lens)) save("dispatch", { lens });
      return output;
    }
    case "receipt":
    case "evidence": {
      const data = jsonFile("file");
      const v = current(state);
      const previous = command === "receipt" ? v.receipts : v.evidence;
      if (!previous.some((item) => equal(item, data))) save(command, data);
      break;
    }
    case "preview":
    case "assess": {
      if (command === "assess" && !current(state).report) save("assess", {});
      const report = preview(state);
      return { reportId: hash(JSON.stringify(report)), report, finalized: Boolean(current(state).report) };
    }
    case "close": {
      const decision = jsonFile("file");
      if (!equal(state.closure, decision) || !state.closure) save("close", decision);
      break;
    }
  }
  return { tip: snapshot.tip, ...summary(state) };
}

try {
  const result = run(process.argv.slice(2));
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
  if (["assess", "preview"].includes(process.argv[2]) && result.report?.verdict === "BLOCKED") process.exitCode = 2;
} catch (error) {
  console.error("cold-read case:", error instanceof SyntaxError ? "invalid JSON input" : error.message);
  process.exitCode = 1;
}

