import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { assess, freeze, ledger, packet, template } from "./review.mjs";

export function requireCase(ok, message) {
  if (!ok) throw new Error(message);
}

export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const equal = isDeepStrictEqual;
const id = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const nonblank = (value) => typeof value === "string" && value.trim().length > 0;

function fields(value, required, optional = []) {
  requireCase(value && typeof value === "object" && !Array.isArray(value), "expected object");
  requireCase(required.every((key) => Object.hasOwn(value, key)), "required field missing");
  requireCase(Object.keys(value).every((key) => [...required, ...optional].includes(key)), "unknown field");
}

export function current(state) {
  const revision = state.versions.at(-1);
  requireCase(revision, "add an artifact version first");
  return revision;
}

function assessment(state, version, receipts, numericEvidence) {
  const report = assess({
    frozen: state.frozen, round: version.round, artifact: version.artifact,
    request: state.request, receipts, numericEvidence: numericEvidence.map(({ criterion, artifactId, executionId, note }) => ({ criterion, artifactId, executionId, note })), prior: version.round === 2 ? state.versions[0].report : undefined
  });
  const mismatches = numericEvidence.filter((item) => !item.matchesArtifact);
  if (mismatches.length) {
    report.verdict = "BLOCKED";
    for (const { criterion } of mismatches) {
      report.unchecked.push({ criterion, note: "operator recompute differs from the artifact" });
    }
  }
  return report;
}

export function preview(state) {
  const v = current(state);
  return v.report ?? assessment(state, v, v.receipts, v.evidence);
}

export function handoff(state, lens, asTemplate = false) {
  const version = current(state);
  const make = asTemplate ? template : packet;
  return make(state.frozen, version.artifact, version.round, lens, lens === "brief" ? state.request : undefined);
}

// Every action, including a restored event, passes through the same transition checks.
export function transition(state, kind, data) {
  if (kind === "open") {
    requireCase(!state, "case already exists");
    fields(data, ["rubric"], ["request"]);
    const frozen = freeze(data.rubric);
    const brief = frozen.rubric.lenses.includes("brief");
    requireCase(brief ? nonblank(data.request) : !Object.hasOwn(data, "request"), "provide a request only for a routed brief lens");
    return { frozen, request: data.request, versions: [], closure: null };
  }
  requireCase(state && !state.closure, "case is missing or closed");
  if (kind === "version") {
    fields(data, ["artifact"]);
    requireCase(nonblank(data.artifact), "artifact must be nonblank text");
    const round = state.versions.length + 1;
    const version = { round, artifact: data.artifact, artifactId: hash(data.artifact), dispatched: [], receipts: [], evidence: [], report: null };
    if (round > 1) {
      requireCase(round === 2 && state.frozen.rubric.tier === "FULL", "version limit reached");
      // The existing assessor verifies the completed blocked prior, changed bytes and brief identity.
      assessment(state, version, [], []);
    }
    state.versions.push(version);
    return state;
  }
  const v = current(state);
  if (kind === "close") {
    fields(data, ["operator", "decision", "reason", "reportId", "acknowledgeNotes"]);
    const report = preview(state);
    requireCase(v.report || data.decision === "hold", "assess the round before release");
    requireCase(data.reportId === hash(JSON.stringify(report)), "closure must cite the current assessment fingerprint");
    requireCase(typeof data.operator === "string" && id.test(data.operator) && nonblank(data.reason), "closure needs operator ID and reason");
    requireCase(typeof data.acknowledgeNotes === "boolean" && ["release", "hold"].includes(data.decision), "invalid close decision");
    if (data.decision === "release") {
      requireCase(v.report.verdict !== "BLOCKED" && v.receipts.length === state.frozen.rubric.lenses.length, "release requires every receipt and a non-blocking assessment");
      requireCase(v.report.verdict === "CLEAN" || data.acknowledgeNotes, "operator must acknowledge open notes");
    }
    v.report = report;
    state.closure = data;
    return state;
  }
  requireCase(!v.report, "round already assessed");
  if (kind === "dispatch") {
    fields(data, ["lens"]);
    handoff(state, data.lens);
    requireCase(!v.dispatched.includes(data.lens), "lens already dispatched");
    v.dispatched.push(data.lens);
  } else if (kind === "receipt") {
    requireCase(v.dispatched.includes(data?.lens), "lens has no recorded handoff");
    assessment(state, v, [...v.receipts, data], v.evidence);
    v.receipts.push(data);
  } else if (kind === "evidence") {
    fields(data, ["criterion", "artifactId", "executionId", "note", "inputs", "method", "result", "matchesArtifact"]);
    requireCase(typeof data.matchesArtifact === "boolean", "record whether the result matches the artifact");
    requireCase([data.inputs, data.method, data.result].every(nonblank), "record the independent inputs, method and result");
    assessment(state, v, v.receipts, [...v.evidence, data]);
    v.evidence.push(data);
  } else if (kind === "assess") {
    fields(data, []);
    requireCase(v.receipts.length === state.frozen.rubric.lenses.length, "missing receipts; preview or explicitly close on hold");
    requireCase(!state.frozen.rubric.paidArithmetic || state.frozen.rubric.criteria.filter((c) => c.numeric).every((c) => v.evidence.some((e) => e.criterion === c.id)), "missing paid numeric evidence; preview or explicitly close on hold");
    v.report = preview(state);
  } else {
    throw new Error("unknown case action");
  }
  return state;
}

export function summary(state) {
  const v = state.versions.at(-1);
  const required = state.frozen.rubric.lenses;
  const pendingDispatch = required.filter((lens) => !v?.dispatched.includes(lens));
  const pendingReceipt = required.filter((lens) => !v?.receipts.some((r) => r.lens === lens));
  const pendingEvidence = state.frozen.rubric.criteria.filter((c) => c.numeric && !v?.evidence.some((e) => e.criterion === c.id)).map((c) => c.id);
  let next = "add an artifact version";
  if (state.closure) next = "closed";
  else if (v?.report) {
    const revisable = v.round === 1 && state.frozen.rubric.tier === "FULL" && v.report.failures.length && !pendingReceipt.length;
    next = revisable ? "revise the artifact or close the case on hold" : "record the operator closure";
  } else if (v) {
    if (pendingDispatch.length) next = "prepare the remaining lens handoffs";
    else if (pendingReceipt.length) next = "import the remaining receipts";
    else if (pendingEvidence.length) next = state.frozen.rubric.paidArithmetic
      ? "record the required independent recomputes or close on hold" : "record independent recomputes or assess with unchecked criteria";
    else next = "assess the round";
  }
  return { round: v?.round ?? 0, artifactId: v?.artifactId ?? null, pendingDispatch, pendingReceipt, pendingEvidence,
    reportId: v?.report ? hash(JSON.stringify(v.report)) : null, verdict: v?.report?.verdict ?? null, decision: state.closure?.decision ?? null, next };
}

export function exportLedger(state) {
  requireCase(state.closure, "close the case before exporting a ledger");
  return { format: "cold-read.case-ledger/1", rounds: state.versions.map((v) => ledger(v.report)),
    decision: state.closure.decision, reportId: state.closure.reportId, acknowledgedNotes: state.closure.acknowledgeNotes };
}

