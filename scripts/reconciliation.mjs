import { effectiveDecision, equal, hash, requireCase } from "./case-model.mjs";

export const fingerprint = (value) => hash(JSON.stringify(value));
export const isDigest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function source(snapshot) {
  const state = snapshot.state;
  requireCase(state.closure, "both cases must be closed");
  const round = state.versions.at(-1);
  return {
    lineage: snapshot.events[0].digest, tip: snapshot.tip, round: round.round,
    artifactId: round.artifactId, rubricId: state.frozen.rubricId, briefId: round.report.briefId,
    reportId: state.closure.reportId
  };
}

// Round-two results can depend on the first draft, its failed checks and the rules used to clear them.
function priorScope(state) {
  if (state.versions.length === 1) return null;
  const [first, second] = state.versions;
  const disputes = first.evidence.filter((e) => !e.matchesArtifact)
    .map(({ criterion, result }) => fingerprint([criterion, result])).sort();
  return {
    artifactId: first.artifactId,
    failedChecks: first.report.failures.map(({ lens, criterion, quote }) => fingerprint([lens, criterion, quote])).sort(),
    disputes, carriesDisputes: disputes.length > 0 && Boolean(second.trackRecomputes)
  };
}

function readers(state) {
  return new Set(state.versions.flatMap((v) => v.receipts.map((r) => r.reader.toLowerCase())));
}

function observed(id, left, right, extra = []) {
  const issues = [...extra];
  if (left !== right) issues.push("different-outcomes");
  if ([left, right].some((v) => ["MISSING", "UNCHECKED", "PASS WITH NOTES"].includes(v))) issues.push("incomplete");
  if ([left, right].some((v) => ["FAIL", "MISMATCH", "BLOCKED", "hold", "withdrawn"].includes(v))) issues.push("adverse");
  return { id, left, right, issues };
}

function comparisonRows(left, right) {
  const rubric = left.frozen.rubric;
  const rounds = [left.versions.at(-1), right.versions.at(-1)];
  const rows = [];
  for (const lens of rubric.lenses) {
    const criteria = lens === "brief" ? ["brief"] : rubric.criteria.map((c) => c.id);
    for (const [i, criterion] of criteria.entries()) {
      const findings = rounds.map((v) => v.receipts.find((r) => r.lens === lens)?.findings.find((f) => f.criterion === criterion));
      const differentQuotes = findings.every((f) => f?.status === "FAIL") && findings[0].quote !== findings[1].quote;
      rows.push(observed(lens + "." + (i + 1), ...findings.map((f) => f?.status ?? "MISSING"), differentQuotes ? ["different-quotes"] : []));
    }
  }
  for (const [i, criterion] of rubric.criteria.entries()) {
    if (!criterion.numeric) continue;
    const checks = rounds.map((v) => v.evidence.find((e) => e.criterion === criterion.id));
    const differentResults = checks.every(Boolean) && checks[0].result !== checks[1].result;
    rows.push(observed("numeric." + (i + 1), ...checks.map((e) => e ? (e.matchesArtifact ? "MATCH" : "MISMATCH") : "MISSING"),
      differentResults ? ["different-result-text"] : []));
  }
  rows.push(observed("assessment", rounds[0].report.verdict, rounds[1].report.verdict));
  rows.push(observed("decision", effectiveDecision(left), effectiveDecision(right)));
  return rows;
}

export function prepare(left, right) {
  const sources = { left: source(left), right: source(right) };
  const reasons = [];
  if (sources.left.lineage === sources.right.lineage) reasons.push("shared-lineage");
  for (const [key, label] of [["artifactId","different-artifacts"],["rubricId","different-rubrics"],["briefId","different-briefs"],["round","different-rounds"]]) {
    if (sources.left[key] !== sources.right[key]) reasons.push(label);
  }
  if (!equal(priorScope(left.state), priorScope(right.state))) reasons.push("different-review-history");
  const seen = readers(left.state);
  if ([...readers(right.state)].some((label) => seen.has(label))) reasons.push("shared-reader-label");
  const rows = reasons.length ? [] : comparisonRows(left.state, right.state);
  const status = reasons.length ? "not-comparable" : rows.some((row) => row.issues.length) ? "needs-review" : "aligned";
  const body = { format: "cold-read.comparison/1", sources, status, reasons, rows };
  return { ...body, packetId: fingerprint(body) };
}

function exactFields(value, fields) {
  return value && typeof value === "object" && !Array.isArray(value) && equal(Object.keys(value).sort(), [...fields].sort());
}

// The operator cites retained evidence by digest. The portable record cannot accept free-form case contents.
export function resolve(packet, decision) {
  requireCase(packet.status !== "not-comparable", "match scope and establish distinct sources before resolving");
  requireCase(exactFields(decision, ["packetId", "operatorRef", "disposition", "items"]), "invalid resolution fields");
  requireCase(decision.packetId === packet.packetId, "resolution refers to a different comparison");
  requireCase(isDigest(decision.operatorRef), "operatorRef must be a SHA-256 reference");
  requireCase(["reviewed", "hold"].includes(decision.disposition), "expected reviewed or hold");
  const flagged = packet.rows.filter((row) => row.issues.length);
  const work = flagged.map((row) => row.id);
  requireCase(Array.isArray(decision.items) && decision.items.length === work.length, "address every flagged row exactly once");
  const byRow = new Map();
  for (const item of decision.items) {
    requireCase(exactFields(item, ["row", "action", "evidenceRef"]) && work.includes(item.row) && !byRow.has(item.row), "unknown or repeated resolution row");
    requireCase(["use-left", "use-right", "independent-check", "defer"].includes(item.action), "invalid resolution action");
    if (item.action === "defer") {
      requireCase(decision.disposition === "hold" && item.evidenceRef === null, "a deferred row needs a hold and a null reference");
    } else {
      if (item.action === "use-left" || item.action === "use-right") {
        const row = flagged.find((entry) => entry.id === item.row);
        const selected = item.action === "use-left" ? row.left : row.right;
        requireCase(!["MISSING", "UNCHECKED"].includes(selected), "selected side has no checked outcome for this row");
      }
      requireCase(isDigest(item.evidenceRef), "cite the retained adjudication evidence by SHA-256");
    }
    byRow.set(item.row, { row: item.row, action: item.action, evidenceRef: item.evidenceRef });
  }
  const canonical = { packetId: packet.packetId, operatorRef: decision.operatorRef,
    disposition: decision.disposition, items: work.map((row) => byRow.get(row)) };
  const body = { format: "cold-read.reconciliation/1", packet, decision: canonical };
  return { ...body, resolutionId: fingerprint(body) };
}
