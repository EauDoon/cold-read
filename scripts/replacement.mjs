#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { current, effectiveDecision, equal, hash, occursOnce, readerRef, requireCase, validateReplacement } from "./case-model.mjs";
import { parseInputJson } from "./review.mjs";
import { loadCase, openCase, readText } from "./case-store.mjs";
import { heldEvidenceRef } from "./adjudication-evidence.mjs";
import { fingerprint, isDigest } from "./reconciliation.mjs";

const usage = `Offline artifact-error replacement review
  node scripts/replacement.mjs start --prior DIR --prior-tip SHA --case NEW --plan JSON --evidence FILE
  node scripts/replacement.mjs verify --prior DIR --prior-tip SHA --case DIR --case-tip SHA --evidence FILE [--expect-proof SHA]`;

function physical(path) {
  const absolute = resolve(path);
  requireCase(realpathSync(absolute) === absolute, "use physical paths without symlinks");
  return absolute;
}

function pinned(dir, tip) {
  requireCase(isDigest(tip), "expected a retained SHA-256 case tip");
  const snapshot = loadCase(physical(dir));
  requireCase(snapshot.tip === tip, "case differs from retained tip");
  return snapshot;
}

function basis(prior, changes, evidence) {
  const { state } = prior;
  const w = state.withdrawal;
  requireCase(w?.reasonCode === "artifact-error", "source requires a recorded artifact-error withdrawal");
  requireCase(heldEvidenceRef(physical(evidence)) === w.evidenceRef, "held evidence differs from the withdrawal");
  const readers = state.versions.flatMap((v) => v.receipts.map((r) => readerRef(prior.tip, r.reader)));
  const plan = { lineage:prior.events[0].digest, withdrawalTip:prior.tip, artifactId:w.artifactId, reportId:w.reportId,
    evidenceRef:w.evidenceRef, readerRefs:[...new Set(readers)].sort(), changes };
  validateReplacement(plan, state.frozen.rubric);
  const old = current(state).artifact;
  for (const { before, after } of changes) {
    requireCase(occursOnce(old, before) && !old.includes(after) && !after.includes(before),
      "old excerpt must identify one location and new excerpt must be distinct");
  }
  return plan;
}

function run([command, ...args]) {
  if (!command || command === "--help" || command === "-h") return usage;
  requireCase(["start","verify"].includes(command), "unknown command (see --help)");
  const required = ["prior","prior-tip","case","evidence", ...(command === "start" ? ["plan"] : ["case-tip"])];
  const keys = [...required, ...(command === "verify" ? ["expect-proof"] : [])];
  const { values:v, tokens } = parseArgs({args, tokens:true, options:Object.fromEntries(keys.map((key) => [key,{type:"string"}]))});
  for (const key of keys) {
    requireCase(tokens.filter((t) => t.name === key).length <= 1, "provide --" + key + " only once");
  }
  requireCase(required.every((key) => v[key]?.trim()), "missing required option (see --help)");
  const prior = pinned(v.prior,v["prior-tip"]);
  if (command === "start") {
    const input = parseInputJson(readText(physical(v.plan), 65536));
    requireCase(input && equal(Object.keys(input),["changes"]), "plan must contain only changes");
    const replacement = basis(prior,input.changes,v.evidence);
    const dir = resolve(v.case);
    physical(dirname(dir));
    const data = {rubric:prior.state.frozen.rubric,replacement};
    if (prior.state.request !== undefined) data.request = prior.state.request;
    const started = openCase(dir,data);
    return {status:"opened",tip:started.tip,withdrawalTip:prior.tip,changes:replacement.changes.length};
  }
  const successor = pinned(v.case,v["case-tip"]);
  const { state } = successor;
  requireCase(state.replacement && effectiveDecision(state) === "release", "successor must be a released replacement case");
  const plan = basis(prior,state.replacement.changes,v.evidence);
  requireCase(equal(plan,state.replacement) && prior.events[0].digest !== successor.events[0].digest &&
    equal(prior.state.frozen,state.frozen) && prior.state.request === state.request, "replacement has another predecessor or review scope");
  const revision = current(state);
  const body = { format:"cold-read.replacement-proof/1",
    predecessor:{lineage:plan.lineage,withdrawalTip:prior.tip,closureTip:prior.state.withdrawal.closureTip,
      artifactId:plan.artifactId,reportId:plan.reportId,evidenceRef:plan.evidenceRef},
    successor:{lineage:successor.events[0].digest,releaseTip:successor.tip,artifactId:revision.artifactId,
      reportId:state.closure.reportId,verdict:revision.report.verdict,round:revision.round},
    rubricId:state.frozen.rubricId,
    changes:plan.changes.map(({criterion,before,after}) => ({
      criterionSlot:state.frozen.rubric.criteria.findIndex((c) => c.id === criterion) + 1,
      beforeRef:hash(before),afterRef:hash(after)
    })) };
  const proofId = fingerprint(body);
  if (v["expect-proof"] !== undefined) requireCase(proofId === v["expect-proof"], "proof differs from retained fingerprint");
  return { ...body, proofId };
}

try {
  const output = run(process.argv.slice(2));
  console.log(typeof output === "string" ? output : JSON.stringify(output,null,2));
} catch (e) {
  console.error("cold-read replacement:", e.code || e.name !== "Error" ? "invalid or unavailable local input or destination" : e.message);
  process.exitCode = 1;
}
