import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { assess, freeze, ledger, packet, template } from "./review.mjs";

export function requireCase(ok, message) {
  if (!ok) throw new Error(message);
}

export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const equal = isDeepStrictEqual;
const recordId = (data) => hash(JSON.stringify(data));
const id = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const nonblank = (value) => typeof value === "string" && value.trim().length > 0;

function fields(value, required, optional = []) {
  requireCase(value && typeof value === "object" && !Array.isArray(value), "expected object");
  requireCase(required.every((key) => Object.hasOwn(value, key)), "required field missing");
  requireCase(Object.keys(value).every((key) => [...required, ...optional].includes(key)), "unknown field");
}

const isPin = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const readerRef = (tip, label) => recordId([tip, label.toLowerCase()]);
export function occursOnce(text, quote) {
  const index = text.indexOf(quote);
  return index >= 0 && text.indexOf(quote, index + 1) < 0;
}

export function validateReplacement(plan, rubric) {
  fields(plan, ["lineage", "withdrawalTip", "artifactId", "reportId", "evidenceRef", "readerRefs", "changes"]);
  requireCase([plan.lineage, plan.withdrawalTip, plan.artifactId, plan.reportId, plan.evidenceRef].every(isPin), "invalid predecessor pins");
  requireCase(Array.isArray(plan.readerRefs) && plan.readerRefs.length > 0 && plan.readerRefs.length <= 12 &&
    plan.readerRefs.every(isPin) && equal(plan.readerRefs, [...new Set(plan.readerRefs)].sort()), "invalid predecessor reader references");
  requireCase(Array.isArray(plan.changes) && plan.changes.length > 0 && plan.changes.length <= rubric.criteria.length, "select one or more original criteria");
  const used = new Set();
  for (const change of plan.changes) {
    fields(change, ["criterion", "before", "after"]);
    const { criterion, before, after } = change;
    requireCase(rubric.criteria.some((c) => c.id === criterion) && !used.has(criterion), "unknown or repeated replacement criterion");
    requireCase([before, after].every((s) => nonblank(s) && Buffer.byteLength(s) <= 4096) && before !== after, "invalid replacement excerpts");
    used.add(criterion);
  }
}

function missingReplacementNumbers(state, v) {
  return state.replacement?.changes.filter(({ criterion }) => state.frozen.rubric.criteria.find((c) => c.id === criterion).numeric &&
    !v.evidence.some((e) => e.criterion === criterion)).map((c) => c.criterion) ?? [];
}

function replacementBlockers(state, v) {
  const blockers = [];
  for (const { criterion } of state.replacement?.changes ?? []) {
    for (const lens of state.frozen.rubric.lenses.filter((l) => l !== "brief")) {
      const receipt = v.receipts.find((r) => r.lens === lens);
      const status = receipt?.findings.find((f) => f.criterion === criterion)?.status ?? "MISSING";
      if (status !== "PASS") blockers.push({ criterion, lens, status });
    }
    if (state.frozen.rubric.criteria.find((c) => c.id === criterion).numeric) {
      const evidence = v.evidence.find((e) => e.criterion === criterion && e.artifactId === v.artifactId);
      if (!evidence?.matchesArtifact) blockers.push({ criterion, calculation: evidence ? "MISMATCH" : "MISSING" });
    }
  }
  return blockers;
}

export function current(state) {
  const revision = state.versions.at(-1);
  requireCase(revision, "add an artifact version first");
  return revision;
}

function disputedInFirstRound(state) {
  return state.versions[0].evidence.filter((item) => !item.matchesArtifact);
}

function freshRun(state, entry) {
  const first = state.versions[0];
  const historical = [...first.evidence, ...(first.corrections ?? [])
    .filter((change) => change.target === "evidence").map((change) => change.original)];
  return !historical.some((old) => old.executionId.toLowerCase() === entry.executionId.toLowerCase());
}

// Retain the historical rule when replaying sealed reports and earlier backups.
function checkRecompute(state, version, entry) {
  if (version.trackRecomputes && disputedInFirstRound(state).some((item) => item.criterion === entry.criterion)) {
    requireCase(typeof entry.executionId === "string" && freshRun(state, entry), "record a fresh operator execution for the revised artifact");
  }
}

function staleCalculations(state) {
  const v = state.versions.at(-1);
  if (state.closure || v?.round !== 2) return [];
  return v.evidence.filter((entry) => !freshRun(state, entry)).map((entry) => entry.criterion);
}

// Enforce the stricter rule on new writes without rewriting historical events.
export function checkRevisionWrite(state, kind, data) {
  if (state.closure || state.versions.at(-1)?.round !== 2) return;
  if (kind === "evidence" || (kind === "correct" && data?.target === "evidence")) {
    const entry = kind === "evidence" ? data : data.replacement;
    requireCase(typeof entry?.executionId === "string" && freshRun(state, entry), "record a fresh operator execution for the revised artifact");
  }
  if (kind === "assess" || (kind === "close" && data?.decision === "release")) {
    requireCase(!staleCalculations(state).length, "correct reused first-round executions with fresh calculations before assessment or release");
  }
}

export function needsUpgrade(state) {
  const v = state.versions.at(-1);
  return !state.closure && v?.round === 2 && !v.trackRecomputes && disputedInFirstRound(state).length > 0;
}

export function hasNumericBrief(rubric) {
  return rubric.lenses.includes("brief") && rubric.criteria.some((c) => c.numeric && c.id === "brief");
}

function assessment(state, version, receipts, numericEvidence) {
  const previous = version.round === 2 ? state.versions[0] : null;
  const carried = version.trackRecomputes ? disputedInFirstRound(state) : [];
  // The stateless report schema predates case correction references.
  const prior = previous?.report ? { ...previous.report } : undefined;
  if (prior) delete prior.correctionId;
  const checks = numericEvidence.map(({ criterion, artifactId, executionId, note }) => ({ criterion, artifactId, executionId, note }));
  const report = assess({
    frozen: state.frozen, round: version.round, artifact: version.artifact,
    request: state.request, receipts, numericEvidence: checks, prior
  }, carried, { journal: true, legacyBrief: !version.separateBrief });
  const mismatches = numericEvidence.filter((item) => !item.matchesArtifact);
  if (mismatches.length) {
    report.verdict = "BLOCKED";
    for (const { criterion } of mismatches) {
      report.unchecked.push({ criterion, note: "operator recompute differs from the artifact" });
    }
  }
  if (carried.length) {
    const required = carried.map((item) => item.criterion).sort();
    const fixed = required.filter((key) => numericEvidence.some((item) => item.criterion === key && item.matchesArtifact && freshRun(state, item)));
    const unresolved = required.filter((key) => !fixed.includes(key));
    report.numericRegression = { required, fixed, unresolved };
    if (unresolved.length) report.verdict = "BLOCKED";
  }
  if (version.corrections?.length) report.correctionId = recordId(version.corrections.map((event) => event.changeId));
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

function activeRecordId(version, target, item) {
  const key = target === "receipt" ? "lens" : "criterion";
  const changes = version.corrections ?? [];
  for (let i = changes.length - 1; i >= 0; i--) {
    const change = changes[i];
    if (change.target === target && change.replacement[key] === item[key]) return change.changeId;
  }
  return recordId(item);
}

export function records(version) {
  return [
    ...version.receipts.map((item) => ({ target: "receipt", key: item.lens, recordId: activeRecordId(version, "receipt", item) })),
    ...version.evidence.map((item) => ({ target: "evidence", key: item.criterion, recordId: activeRecordId(version, "evidence", item) }))
  ];
}

function checkEvidence(data) {
  fields(data, ["criterion", "artifactId", "executionId", "note", "inputs", "method", "result", "matchesArtifact"]);
  requireCase(typeof data.matchesArtifact === "boolean", "record whether the result matches the artifact");
  requireCase([data.inputs, data.method, data.result].every(nonblank), "record the independent inputs, method and result");
}

function correct(state, v, data) {
  fields(data, ["round", "artifactId", "target", "previousId", "operator", "reason", "replacement"]);
  requireCase(data.round === v.round && data.artifactId === v.artifactId, "correction refers to another artifact version");
  requireCase(typeof data.operator === "string" && id.test(data.operator) && nonblank(data.reason), "correction needs an operator ID and reason");
  requireCase(["receipt", "evidence"].includes(data.target), "unknown correction target");
  const isReceipt = data.target === "receipt";
  const entries = isReceipt ? v.receipts : v.evidence;
  const index = entries.findIndex((item) => activeRecordId(v, data.target, item) === data.previousId);
  requireCase(index >= 0, "previous record fingerprint is stale or unknown");
  const original = entries[index];
  const replacement = data.replacement;
  requireCase(!equal(original, replacement), "correction must change the record");
  if (isReceipt) {
    requireCase(replacement?.lens === original.lens && replacement?.reader === original.reader, "correction must retain its lens and reader");
  } else {
    checkEvidence(replacement);
    checkRecompute(state, v, replacement);
    requireCase(replacement.criterion === original.criterion, "correction must retain its criterion");
  }
  const updated = entries.map((entry, i) => i === index ? replacement : entry);
  assessment(state, v, isReceipt ? updated : v.receipts, isReceipt ? v.evidence : updated);
  // Keep the superseded record and finalized report available to the operator.
  v.corrections ??= [];
  v.corrections.push({ ...data, original, savedReport: v.report, changeId: recordId(data) });
  entries[index] = replacement;
  v.report = null;
}

function pending(version) {
  return (version?.rechecks ?? []).filter((r) => !r.decision);
}

function activeReceipt(version, lens) {
  const receipt = version.receipts.find((item) => item.lens === lens);
  requireCase(receipt, "recheck requires an accepted receipt for that lens");
  return receipt;
}

export function findingPacket(state, request) {
  const version = current(state);
  const { requestId, lens, criterion } = request;
  const packet = { format: "cold-read.finding-request/1", requestId, artifactId: version.artifactId,
    artifact: version.artifact, round: version.round, lens };
  if (lens === "brief") return { ...packet, criterion: { id: "brief" }, request: state.request };
  return { ...packet, criterion: state.frozen.rubric.criteria.find((item) => item.id === criterion) };
}

// Every answer must refer to the same unchanged receipt, including during replay.
export function answeredFindings(v, lens, ids) {
  requireCase(ids.length >= 2 && ids.length <= 6 && new Set(ids).size === ids.length && ids.every(isPin),
    "select two to six distinct finding requests");
  const receipt = activeReceipt(v, lens);
  const previousId = activeRecordId(v, "receipt", receipt);
  const open = pending(v);
  return ids.map((id, index) => {
    const request = open.find((r) => r.requestId === id);
    requireCase(request?.lens === lens && request?.reply && request.previousId === previousId,
      "request " + (index + 1) + " must have a reply on the current receipt for this lens");
    return request;
  });
}

function decideSet(state, v, data, previous) {
  fields(data, ["caseTip", "lens", "requests", "operator", "reason", "decision"]);
  requireCase(isPin(previous) && data.caseTip === previous, "finding decisions refer to a different case tip");
  requireCase(data.decision === "accept", "use accept for the selected replies or decide them separately");
  requireCase(typeof data.operator === "string" && id.test(data.operator) && nonblank(data.reason),
    "decision needs an operator ID and reason");
  requireCase(Array.isArray(data.requests), "supply the reviewed requests");
  const selected = answeredFindings(v, data.lens, data.requests.map((row) => row?.requestId));
  const changes = new Map();
  for (const [index, request] of selected.entries()) {
    const row = data.requests[index];
    fields(row, ["requestId", "criterion"]);
    requireCase(row.criterion === request.criterion, "criterion differs from the reviewed request");
    if (!equal(request.original, request.reply.finding)) changes.set(request.criterion, request.reply.finding);
  }
  // A single correction preserves the superseded assessment and never exposes a partial receipt.
  if (changes.size) {
    const receipt = activeReceipt(v, data.lens);
    const replacement = { ...receipt, findings: receipt.findings.map((f) => changes.get(f.criterion) ?? f) };
    correct(state, v, { round: v.round, artifactId: v.artifactId, target: "receipt", previousId: selected[0].previousId,
      operator: data.operator, reason: data.reason, replacement });
  }
  for (const request of selected) {
    if (changes.has(request.criterion)) request.changeId = v.corrections.at(-1).changeId;
    request.decision = data;
  }
}

function applyRecheck(state, v, kind, data, eventId) {
  if (kind === "finding-request") {
    fields(data, ["lens", "criterion", "nonce"]);
    requireCase(typeof eventId === "string" && /^[a-f0-9]{64}$/.test(eventId), "request requires a journal event fingerprint");
    requireCase(typeof data.nonce === "string" && /^[a-f0-9]{32}$/.test(data.nonce), "invalid request nonce");
    const receipt = activeReceipt(v, data.lens);
    const original = receipt.findings.find((f) => f.criterion === data.criterion);
    requireCase(original, "criterion was not assigned to this receipt");
    requireCase(!pending(v).some((r) => r.lens === data.lens && r.criterion === data.criterion), "finding already has an outstanding request");
    v.rechecks ??= [];
    v.rechecks.push({ requestId: eventId, lens: data.lens, criterion: data.criterion, previousId: activeRecordId(v, "receipt", receipt),
      original, reply: null, decision: null, changeId: null });
    return;
  }
  const recheck = v.rechecks?.find((r) => r.requestId === data?.requestId);
  requireCase(recheck && !recheck.decision, "request is unknown or already decided");
  if (kind === "finding-submit") fields(data, ["requestId", "reader", "finding"]);
  else {
    fields(data, ["requestId", "operator", "reason", "decision"]);
    requireCase(typeof data.operator === "string" && id.test(data.operator) && nonblank(data.reason), "decision needs an operator ID and reason");
    requireCase(["accept", "dismiss"].includes(data.decision), "unknown recheck decision");
    if (data.decision === "dismiss") {
      recheck.decision = data;
      return;
    }
  }
  const receipt = activeReceipt(v, recheck.lens);
  requireCase(activeRecordId(v, "receipt", receipt) === recheck.previousId, "receipt changed; dismiss this stale request and reissue");
  const reply = kind === "finding-submit" ? data : recheck.reply;
  requireCase(reply && reply.reader === receipt.reader && reply.finding?.criterion === recheck.criterion, "reply must use the original reader label and assigned criterion");
  const replacement = { ...receipt, findings: receipt.findings.map((item) => item.criterion === recheck.criterion ? reply.finding : item) };
  if (kind === "finding-submit") {
    requireCase(!recheck.reply, "request already has a reply");
    const updated = v.receipts.map((item) => item === receipt ? replacement : item);
    assessment(state, v, updated, v.evidence);
    recheck.reply = data;
    return;
  }
  if (!equal(replacement, receipt)) {
    correct(state, v, { round: v.round, artifactId: v.artifactId, target: "receipt", previousId: recheck.previousId,
      operator: data.operator, reason: data.reason, replacement });
    recheck.changeId = v.corrections.at(-1).changeId;
  }
  recheck.decision = data;
}

// Every action, including a restored event, passes through the same transition checks.
export function transition(state, kind, data, eventId, previous) {
  if (kind === "open") {
    requireCase(!state, "case already exists");
    fields(data, ["rubric"], ["request", "replacement"]);
    const frozen = freeze(data.rubric);
    const brief = frozen.rubric.lenses.includes("brief");
    requireCase(brief ? nonblank(data.request) : !Object.hasOwn(data, "request"), "provide a request only for a routed brief lens");
    const opened = { frozen, request: data.request, versions: [], closure: null };
    if (Object.hasOwn(data, "replacement")) {
      validateReplacement(data.replacement, frozen.rubric);
      opened.replacement = data.replacement;
    }
    return opened;
  }
  if (kind === "withdraw") {
    requireCase(state?.closure?.decision === "release" && !state.withdrawal, "withdrawal requires a current release");
    fields(data, ["closureTip", "reportId", "artifactId", "reasonCode", "operatorRef", "evidenceRef"]);
    requireCase(data.closureTip === previous && data.reportId === state.closure.reportId &&
      data.artifactId === current(state).artifactId, "withdrawal differs from the sealed release");
    requireCase(["artifact-error", "review-error", "authorization-change"].includes(data.reasonCode), "unknown withdrawal reason");
    for (const ref of [data.operatorRef, data.evidenceRef]) {
      requireCase(typeof ref === "string" && /^[a-f0-9]{64}$/.test(ref), "cite the retained records by SHA-256");
    }
    state.withdrawal = { ...data, withdrawalTip: eventId };
    return state;
  }
  requireCase(state && !state.closure, "case is missing or closed");
  if (kind === "version" || kind === "revise") {
    fields(data, ["artifact"], ["separateBrief"]);
    requireCase(nonblank(data.artifact), "artifact must be nonblank text");
    if (state.replacement) {
      requireCase(hash(data.artifact) !== state.replacement.artifactId, "replacement requires changed artifact bytes");
      for (const { before, after } of state.replacement.changes) {
        requireCase(!data.artifact.includes(before) && occursOnce(data.artifact, after), "replacement text does not satisfy the frozen change");
      }
    }
    const round = state.versions.length + 1;
    const version = { round, artifact: data.artifact, artifactId: hash(data.artifact), dispatched: [], receipts: [], evidence: [], report: null };
    // Older versions used the rubric's numeric flag for the brief lens. Replay their exact reports.
    if (Object.hasOwn(data, "separateBrief")) {
      requireCase(data.separateBrief === true && hasNumericBrief(state.frozen.rubric), "unexpected brief lens marker");
      version.separateBrief = true;
    }
    if (kind === "revise") {
      requireCase(round === 2, "only round two is a revision");
      version.trackRecomputes = true;
    }
    if (round > 1) {
      requireCase(!pending(current(state)).length, "resolve outstanding rechecks before starting another version");
      requireCase(round === 2 && state.frozen.rubric.tier === "FULL", "version limit reached");
      // The existing assessor verifies the completed blocked prior, changed bytes and brief identity.
      assessment(state, version, [], []);
    }
    state.versions.push(version);
    return state;
  }
  const v = current(state);
  if (kind === "finding-decide-set") {
    decideSet(state, v, data, previous);
    return state;
  }
  if (["finding-request", "finding-submit", "finding-decide"].includes(kind)) {
    applyRecheck(state, v, kind, data, eventId);
    return state;
  }
  if (kind === "upgrade") {
    fields(data, []);
    requireCase(needsUpgrade(state), "this case does not need an upgrade");
    v.migration = { previousReport: v.report };
    v.report = null;
    v.trackRecomputes = true;
    return state;
  }
  if (kind === "close") {
    fields(data, ["operator", "decision", "reason", "reportId", "acknowledgeNotes"]);
    const report = preview(state);
    requireCase(v.report || data.decision === "hold", "assess the round before release");
    requireCase(data.reportId === hash(JSON.stringify(report)), "closure must cite the current assessment fingerprint");
    requireCase(typeof data.operator === "string" && id.test(data.operator) && nonblank(data.reason), "closure needs operator ID and reason");
    requireCase(typeof data.acknowledgeNotes === "boolean" && ["release", "hold"].includes(data.decision), "invalid close decision");
    if (data.decision === "release") {
      const [blocked] = replacementBlockers(state, v);
      requireCase(!blocked, blocked?.lens ? "every assigned lens must pass each replacement criterion"
        : "replacement numeric criterion needs a matching recompute");
      requireCase(!pending(v).length, "release requires a decision on each outstanding recheck");
      requireCase(v.report.verdict !== "BLOCKED" && v.receipts.length === state.frozen.rubric.lenses.length, "release requires every receipt and a non-blocking assessment");
      requireCase(v.report.verdict === "CLEAN" || data.acknowledgeNotes, "operator must acknowledge open notes");
    }
    v.report = report;
    state.closure = data;
    return state;
  }
  if (kind === "correct") {
    correct(state, v, data);
    return state;
  }
  requireCase(!v.report, "round already assessed");
  if (kind === "dispatch") {
    fields(data, ["lens"]);
    handoff(state, data.lens);
    requireCase(!v.dispatched.includes(data.lens), "lens already dispatched");
    v.dispatched.push(data.lens);
  } else if (kind === "evidence-set") {
    fields(data, ["evidence"]);
    requireCase(Array.isArray(data.evidence) && data.evidence.length >= 2 &&
      data.evidence.length <= state.frozen.rubric.criteria.filter((c) => c.numeric).length, "invalid calculation count");
    for (const item of data.evidence) {
      // This event format has always required fresh runs, including during replay.
      checkRevisionWrite(state, "evidence", item);
      transition(state, "evidence", item);
    }
  } else if (kind === "receipt-set") {
    fields(data, ["receipts"]);
    requireCase(Array.isArray(data.receipts) && data.receipts.length >= 2 &&
      data.receipts.length <= state.frozen.rubric.lenses.length, "invalid receipt count");
    // Reuse the individual intake rules for every prefix before publishing the one event.
    for (const receipt of data.receipts) transition(state, "receipt", receipt);
  } else if (kind === "receipt") {
    requireCase(v.dispatched.includes(data?.lens), "lens has no recorded handoff");
    assessment(state, v, [...v.receipts, data], v.evidence);
    if (state.replacement) {
      requireCase(!state.replacement.readerRefs.includes(readerRef(state.replacement.withdrawalTip, data.reader)), "replacement requires a fresh reader label");
    }
    v.receipts.push(data);
  } else if (kind === "evidence") {
    checkEvidence(data);
    checkRecompute(state, v, data);
    assessment(state, v, v.receipts, [...v.evidence, data]);
    v.evidence.push(data);
  } else if (kind === "assess") {
    fields(data, []);
    requireCase(v.receipts.length === state.frozen.rubric.lenses.length, "missing receipts; preview or explicitly close on hold");
    requireCase(!state.frozen.rubric.paidArithmetic || state.frozen.rubric.criteria.filter((c) => c.numeric).every((c) => v.evidence.some((e) => e.criterion === c.id)), "missing paid numeric evidence; preview or explicitly close on hold");
    requireCase(!missingReplacementNumbers(state, v).length, "record the replacement numeric evidence before assessing");
    const report = preview(state);
    requireCase(!report.numericRegression?.required.some((key) => !v.evidence.some((e) => e.criterion === key && freshRun(state, e))), "recompute every prior numeric discrepancy before finalizing");
    v.report = report;
  } else {
    throw new Error("unknown case action");
  }
  return state;
}

export function effectiveDecision(state) {
  return state.withdrawal ? "withdrawn" : state.closure?.decision ?? null;
}

export function summary(state) {
  const v = state.versions.at(-1);
  const required = state.frozen.rubric.lenses;
  const pendingDispatch = required.filter((lens) => !v?.dispatched.includes(lens));
  const pendingReceipt = required.filter((lens) => !v?.receipts.some((r) => r.lens === lens));
  const carried = v?.trackRecomputes ? disputedInFirstRound(state).map((item) => item.criterion) : [];
  const stale = staleCalculations(state);
  const pendingEvidence = state.frozen.rubric.criteria.filter((c) => c.numeric &&
    (stale.includes(c.id) || !v?.evidence.some((e) => e.criterion === c.id))).map((c) => c.id);
  const migrationRequired = needsUpgrade(state);
  const replacement = v && !state.closure ? replacementBlockers(state, v) : [];
  const pendingRechecks = pending(v).map((r) => {
    const stale = activeRecordId(v, "receipt", activeReceipt(v, r.lens)) !== r.previousId;
    const hasReply = Boolean(r.reply);
    const phase = state.closure ? "sealed" : stale ? "stale" : hasReply ? "awaiting-operator" : "awaiting-reader";
    return { requestId: r.requestId, lens: r.lens, criterion: r.criterion, phase, stale, hasReply };
  });
  const availableDecisions = v && !state.closure && !migrationRequired ? ["hold"] : [];
  let next = "add an artifact version";
  if (state.withdrawal) next = "keep this release withdrawn and review any replacement in a new case";
  else if (state.closure) next = "closed";
  else if (migrationRequired) next = "upgrade the open 2.0 round before continuing";
  else if (stale.length) next = "correct reused execution IDs with fresh calculations or close on hold";
  else if (pendingRechecks.some((r) => r.stale)) next = "dismiss stale finding requests and reissue any still needed";
  else if (pendingRechecks.some((r) => r.hasReply)) next = "decide whether to accept or dismiss the returned findings";
  else if (pendingRechecks.length) next = "wait for reader replies or dismiss unneeded finding requests";
  else if (v?.report) {
    const revisable = v.round === 1 && state.frozen.rubric.tier === "FULL" && (v.report.failures.length || v.evidence.some((e) => !e.matchesArtifact)) && !pendingReceipt.length;
    if (revisable) next = "revise the artifact or close the case on hold";
    else if (replacement.length) next = "resolve the outstanding replacement checks or close on hold";
    else if (v.report.verdict === "BLOCKED" || pendingReceipt.length) {
      next = "resolve the block on this draft or close on hold (no revisions available for this assessment)";
      if (state.frozen.rubric.tier === "LITE") next += ". Review a fixed draft in a new case, FULL if more than three findings failed or a fix needs more than one line";
    } else {
      availableDecisions.push("release");
      next = v.report.verdict === "CLEAN" ? "release or close on hold" : "acknowledge notes to release or close on hold";
    }
  } else if (v) {
    if (pendingDispatch.length) next = "prepare the remaining lens handoffs";
    else if (pendingReceipt.length) next = "import the remaining receipts";
    else if (pendingEvidence.length) next = (state.frozen.rubric.paidArithmetic || missingReplacementNumbers(state, v).length || carried.some((key) => pendingEvidence.includes(key)))
      ? "record the required independent recomputes or close on hold" : "record independent recomputes or assess with unchecked criteria";
    else next = "assess the round";
  }
  return { ...(stale.length ? { staleCalculations: stale } : {}),
    ...(replacement.length ? { releaseBlockedByReplacement: replacement } : {}),
    ...(state.replacement ? { replacementOf: state.replacement.withdrawalTip } : {}), ...(migrationRequired ? { migrationRequired } : {}), ...(v?.rechecks ? { pendingRechecks } : {}), round: v?.round ?? 0, artifactId: v?.artifactId ?? null, pendingDispatch, pendingReceipt, pendingEvidence,
    reportId: v?.report ? hash(JSON.stringify(v.report)) : null, verdict: v?.report?.verdict ?? null, decision: effectiveDecision(state), availableDecisions, next };
}

export function exportLedger(state) {
  requireCase(state.closure, "close the case before exporting a ledger");
  return { format: "cold-read.case-ledger/1", ...(state.replacement ? { replacementOf: state.replacement.withdrawalTip } : {}), rounds: state.versions.map((v) => ({
    ...ledger(v.report),
    ...(v.rechecks ? { recheckCount: v.rechecks.length, undecidedRechecks: pending(v).length } : {}),
    ...(v.corrections?.length ? { amendmentCount: v.corrections.length } : {}),
    ...(v.report.numericRegression ? { openPriorCalculations: v.report.numericRegression.unresolved.length } : {})
  })),
    ...(state.withdrawal ? { originalDecision: "release", closureTip: state.withdrawal.closureTip,
      withdrawalTip: state.withdrawal.withdrawalTip, reasonCode: state.withdrawal.reasonCode } : {}),
    decision: effectiveDecision(state), reportId: state.closure.reportId, acknowledgedNotes: state.closure.acknowledgeNotes };
}

