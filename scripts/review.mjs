#!/usr/bin/env node
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const format = "cold-read.local/v2";
const lenses = ["evidence", "consistency", "style", "hostile", "names", "brief", "all"];
const id = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const digest = /^[a-f0-9]{64}$/;
const hash = (s) => createHash("sha256").update(s).digest("hex");
const json = (s) => JSON.stringify(s);
const isText = (s) => typeof s === "string" && s.trim() !== "";
function must(ok, message) { if (!ok) throw new Error(message); }
function record(o, name, required, optional = []) {
  must(o && typeof o === "object" && !Array.isArray(o), name + " must be an object");
  for (const k of required) must(Object.hasOwn(o, k), name + " is missing " + k);
  must(Object.keys(o).every((k) => required.includes(k) || optional.includes(k)), name + " has unknown fields");
}

export function freeze(input) {
  record(input, "rubric", ["tier", "criteria", "lenses"], ["paidArithmetic"]);
  const { tier, criteria, lenses: routed, paidArithmetic = false } = input;
  must(tier === "LITE" || tier === "FULL", "tier must be LITE or FULL; DELTA needs a manual review of the earlier run");
  must(typeof paidArithmetic === "boolean", "paidArithmetic must be boolean");
  must(!paidArithmetic || tier === "FULL", "paid arithmetic requires FULL");
  must(Array.isArray(criteria) && criteria.length >= 3 && criteria.length <= 6, "provide 3 to 6 criteria");
  const normalized = criteria.map((criterion) => {
    record(criterion, "criterion", ["id", "rule"], ["numeric"]);
    const { id: key, rule, numeric = false } = criterion;
    must(typeof key === "string" && id.test(key) && isText(rule), "a criterion needs a short id and a rule");
    must(typeof numeric === "boolean", "numeric must be boolean");
    return { id: key, rule, numeric };
  });
  must(new Set(normalized.map((c) => c.id)).size === normalized.length, "criterion IDs must be unique");
  must(new Set(normalized.map((c) => c.rule.trim())).size === normalized.length, "criterion rules must be unique");
  must(!paidArithmetic || normalized.some((c) => c.numeric), "paid arithmetic requires a numeric criterion");
  must(Array.isArray(routed) && routed.every((x) => lenses.includes(x)), "unknown lens");
  must(new Set(routed).size === routed.length, "lenses must be unique");
  if (tier === "LITE") must(routed.length === 1 && routed[0] === "all", "LITE uses the all lens");
  else must(!routed.includes("all") && routed.length >= 2, "FULL needs at least two specific lenses");
  const rubric = { tier, paidArithmetic, criteria: normalized, lenses: [...routed] };
  return { format, rubric, rubricId: hash(json(rubric)) };
}

function checkedFreeze(frozen) {
  record(frozen, "frozen rubric", ["format", "rubric", "rubricId"]);
  const current = freeze(frozen.rubric);
  must(frozen.format === format && frozen.rubricId === current.rubricId, "rubric does not match its fingerprint");
  return current;
}

function inputPin(frozen, artifact) {
  const { rubricId } = checkedFreeze(frozen);
  must(isText(artifact), "artifact must be nonblank UTF-8 text");
  const format = "cold-read.inputs/v1";
  const artifactId = hash(artifact);
  return { format, rubricId, artifactId, inputsId: hash(json([format, rubricId, artifactId])) };
}

export function packet(frozen, artifact, round, lens, request) {
  const { rubric } = checkedFreeze(frozen);
  must(isText(artifact), "artifact must be nonblank UTF-8 text");
  must(round === 1 || (round === 2 && rubric.tier === "FULL"), "round is outside the local workflow limit");
  must(rubric.lenses.includes(lens), "lens is not routed by the rubric");
  if (lens === "brief") {
    must(isText(request), "brief lens needs the original request");
    return { artifact, request };
  }
  must(request === undefined, "only the brief lens may receive the original request");
  return { artifact, lens, rubric: rubric.criteria.map(({ id, rule, numeric }) => ({ id, rule, numeric })) };
}

export function template(frozen, artifact, round, lens, request) {
  packet(frozen, artifact, round, lens, request);
  const { rubric, rubricId } = checkedFreeze(frozen);
  return {
    rubricId, artifactId: hash(artifact), round, lens, reader: "",
    ...(lens === "brief" ? { briefId: hash(request) } : {}),
    findings: (lens === "brief" ? ["brief"] : rubric.criteria.map((c) => c.id))
      .map((criterion) => ({ criterion, status: "UNCHECKED", note: "not yet assessed" })),
  };
}

function selectFinding(packet, expected) {
  if (packet?.format !== "cold-read.finding-set/1") return packet;
  record(packet, "finding set", ["format", "artifactId", "artifact", "round", "lens", "requests"]);
  const { artifactId, artifact, round, lens, requests } = packet;
  must(expected !== undefined, "select one request with --expect-request");
  must(lens !== "brief" && Array.isArray(requests) && requests.length >= 2 && requests.length <= 6,
    "invalid finding set");
  const ids = new Set();
  const criteria = new Set();
  let selected;
  for (const row of requests) {
    record(row, "finding assignment", ["requestId", "criterion"]);
    const single = { format: "cold-read.finding-request/1", artifactId, artifact, round, lens, ...row };
    findingReplyTemplate(single);
    must(!ids.has(row.requestId) && !criteria.has(row.criterion.id), "duplicate finding assignment");
    ids.add(row.requestId);
    criteria.add(row.criterion.id);
    if (row.requestId === expected) selected = single;
  }
  must(selected, "finding set has no matching request");
  return selected;
}

function findingReplyTemplate(packet) {
  record(packet, "finding request", ["format", "requestId", "artifactId", "artifact", "round", "lens", "criterion"], ["request"]);
  const { format, requestId, artifactId, artifact, round, lens, criterion, request } = packet;
  must(format === "cold-read.finding-request/1" && typeof requestId === "string" && digest.test(requestId),
    "use the finding request from the operator");
  must(isText(artifact) && hash(artifact) === artifactId, "draft differs from the finding request");
  must(Buffer.byteLength(artifact) <= inputLimit, "finding draft exceeds 5 MiB");
  must(lenses.includes(lens) && (round === 1 || (round === 2 && lens !== "all")), "invalid finding lens or round");
  if (lens === "brief") {
    record(criterion, "brief criterion", ["id"]);
    must(criterion.id === "brief" && isText(request), "brief finding needs the original request");
    must(Buffer.byteLength(request) <= inputLimit, "finding brief exceeds 5 MiB");
  } else {
    record(criterion, "finding criterion", ["id", "rule", "numeric"]);
    must(request === undefined && typeof criterion.id === "string" && id.test(criterion.id) &&
      isText(criterion.rule) && typeof criterion.numeric === "boolean", "invalid finding criterion");
  }
  return { requestId, reader: "", finding: { criterion: criterion.id, status: null, note: "" } };
}

function atInput(kind, number, operation, issues) {
  if (number === null) return operation();
  try {
    return operation();
  } catch (error) {
    const reason = error instanceof SyntaxError ? "invalid JSON input"
      : error.path !== undefined ? "cannot read file (" + error.code + ")" : error.message;
    const message = kind + " " + number + ": " + reason;
    if (!issues) throw new Error(message, { cause: error });
    issues.set(number, message);
  }
}

function receipt(item, expected, artifact, numericIds) {
  record(item, "receipt", ["rubricId", "artifactId", "round", "lens", "reader", "findings", ...(expected.lens === "brief" ? ["briefId"] : [])]);
  for (const k of ["rubricId", "artifactId", "round", "lens", "briefId"]) {
    must(item[k] === expected[k], "receipt does not match " + k);
  }
  checkFindings(item.reader, item.findings, expected.findings, artifact, numericIds);
  return item;
}

// Called only after validation, when each lens and criterion occurs at most once.
function receiptPin(report, receipts) {
  const { rubricId, artifactId, briefId, round, received } = report;
  const rows = received.map((lens) => {
    const { reader, findings } = receipts.find((item) => item.lens === lens);
    const checks = findings.map(({ criterion, status, quote, note }) => [criterion, status, quote, note]);
    checks.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return [lens, reader, checks];
  });
  return hash(json(["cold-read.receipts/v1", rubricId, artifactId, briefId, round, rows]));
}

function checkFindings(reader, findings, assigned, artifact, numericIds) {
  must(typeof reader === "string" && id.test(reader), "receipt needs an opaque reader ID");
  must(Array.isArray(findings) && findings.length === assigned.length, "receipt needs one finding per assigned criterion");
  const rules = new Set(assigned.map((f) => f.criterion));
  for (const f of findings) {
    record(f, "finding", ["criterion", "status"], ["quote", "note"]);
    must(rules.delete(f.criterion), "finding repeats or is outside the assigned criteria");
    must(["PASS", "FAIL", "UNCHECKED"].includes(f.status), "invalid finding status");
    must(f.note === undefined || isText(f.note), "finding note must be nonblank text");
    if (f.status === "FAIL") must(isText(f.quote) && artifact.includes(f.quote), "FAIL requires a verbatim artifact quote");
    else must(f.quote === undefined, "only a FAIL includes an artifact quote");
    if (f.status !== "PASS" || numericIds.has(f.criterion)) must(isText(f.note), "failure, unchecked, and numeric findings require a note");
  }
}

function checkFindingReply(packet, reply) {
  const expected = findingReplyTemplate(packet);
  record(reply, "finding reply", ["requestId", "reader", "finding"]);
  must(reply.requestId === expected.requestId, "reply does not match the supplied request ID");
  const numericIds = new Set(packet.criterion.numeric ? [packet.criterion.id] : []);
  checkFindings(reply.reader, [reply.finding], [expected.finding], packet.artifact, numericIds);
  return { checked: true };
}

const numericRecordFields = ["criterion", "artifactId", "executionId", "note"];
const missingRecompute = "no operator recompute recorded";

function checkNumericRecord(entry, artifactId, numericIds, optionalFields = []) {
  record(entry, "numeric evidence", numericRecordFields, optionalFields);
  must(numericIds.has(entry.criterion), "unexpected numeric criterion");
  must(entry.artifactId === artifactId, "numeric evidence refers to a different artifact");
  must(typeof entry.executionId === "string" && id.test(entry.executionId) && isText(entry.note),
    "numeric evidence needs an operator run ID and note");
}

function priorRunHistory(prior, numericIds, disputes) {
  must(Array.isArray(prior.unchecked), "invalid prior unchecked findings");
  const expected = new Set(numericIds);
  for (const item of prior.unchecked) {
    if (item && !item.lens && item.note === missingRecompute) expected.delete(item.criterion);
  }
  const hasHistory = Object.hasOwn(prior, "numericRunHistory");
  // Older reports only saved execution IDs for disputed criteria.
  const history = hasHistory ? prior.numericRunHistory
    : [...disputes.values()].map(({ criterion, executionId }) => ({ criterion, executionId }));
  must(Array.isArray(history), "invalid prior numeric run history");
  const byCriterion = new Map();
  for (const entry of history) {
    record(entry, "prior numeric run", ["criterion", "executionId"]);
    must(expected.has(entry.criterion) && !byCriterion.has(entry.criterion) &&
      typeof entry.executionId === "string" && id.test(entry.executionId), "invalid prior numeric run");
    byCriterion.set(entry.criterion, entry.executionId);
  }
  for (const dispute of disputes.values()) {
    must(byCriterion.get(dispute.criterion) === dispute.executionId, "prior numeric run differs from the dispute");
  }
  const complete = byCriterion.size === expected.size;
  must(!hasHistory || complete, "incomplete prior numeric run history");
  return { ids: new Set([...byCriterion.values()].map((value) => value.toLowerCase())), complete };
}

// Case journals track executions separately. Their report bytes must stay stable on replay.
export function assess({ frozen, artifact, round, receipts, numericEvidence = [], prior, request },
  priorRecomputes = [], { journal = false, legacyBrief = false, receiptIssues } = {}) {
  const { rubric, rubricId } = checkedFreeze(frozen);
  must(Array.isArray(receipts) && Array.isArray(numericEvidence), "receipts and numericEvidence must be arrays");
  const usesBrief = rubric.lenses.includes("brief");
  must(usesBrief || request === undefined, "only a routed brief lens uses an original request");
  const expected = new Map(rubric.lenses.map((lens) => [lens, template(frozen, artifact, round, lens, lens === "brief" ? request : undefined)]));
  const briefId = usesBrief ? expected.get("brief").briefId : null;
  const artifactId = hash(artifact);
  const numericIds = new Set(rubric.criteria.filter((c) => c.numeric).map((c) => c.id));
  // The brief lens receives only the request and draft, never the rubric.
  const briefIds = legacyBrief ? numericIds : new Set();
  const numericFor = (lens) => lens === "brief" ? briefIds : numericIds;
  const disputes = new Map();
  const resolvedCalculations = [];
  let history;
  if (round === 1) must(prior === undefined, "prior review is only allowed for round 2");
  else {
    record(prior, "prior review", ["format", "rubricId", "artifactId", "tier", "round", "verdict", "readers", "received", "required", "failures", "unchecked", "regression", "briefId", "unresolvedPrior"], ["numericDisputes", "numericRunHistory"]);
    if (Object.hasOwn(prior, "numericDisputes")) {
      must(Array.isArray(prior.numericDisputes) && prior.numericDisputes.length > 0, "invalid prior numeric disputes");
      for (const dispute of prior.numericDisputes) {
        checkNumericRecord(dispute, prior.artifactId, numericIds);
        must(!disputes.has(dispute.criterion), "duplicate prior numeric dispute");
        disputes.set(dispute.criterion, dispute);
      }
    }
    must(prior.format === format && prior.rubricId === rubricId && prior.round === 1 && prior.tier === "FULL" && prior.briefId === briefId &&
      prior.verdict === "BLOCKED" && Array.isArray(prior.failures) && (prior.failures.length > 0 || priorRecomputes.length > 0 || disputes.size > 0) &&
      Array.isArray(prior.received) && prior.received.length === rubric.lenses.length &&
      rubric.lenses.every((lens) => prior.received.includes(lens)), "round 2 requires a completed first-round report with a quoted failure or numeric discrepancy");
    must(priorRecomputes.every((e) => e && e.matchesArtifact === false && e.artifactId === prior.artifactId &&
      rubric.criteria.some((c) => c.numeric && c.id === e.criterion)), "invalid prior operator discrepancy");
    must(prior.failures.every((f) => f && expected.has(f.lens) &&
      expected.get(f.lens).findings.some(({ criterion }) => criterion === f.criterion) && isText(f.quote) && isText(f.note)) &&
      new Set(prior.failures.map((f) => json([f.lens, f.criterion]))).size === prior.failures.length,
    "prior review has invalid failures");
    if (!journal || disputes.size) history = priorRunHistory(prior, numericIds, disputes);
    must(typeof prior.artifactId === "string" && digest.test(prior.artifactId) && prior.artifactId !== artifactId, "round 2 requires revised artifact text");
    must(Array.isArray(prior.readers) && prior.readers.length === rubric.lenses.length &&
      prior.readers.every((reader) => typeof reader === "string" && id.test(reader)) &&
      new Set(prior.readers.map((reader) => reader.toLowerCase())).size === prior.readers.length, "prior review has invalid reader IDs");
  }
  const seen = new Map();
  const readers = new Map();
  const priorIds = new Set((prior?.readers ?? []).map((reader) => reader.toLowerCase()));
  const failures = [];
  const unchecked = [];
  const passes = new Set();
  const findingKey = (f) => json([f.lens, f.criterion]);
  for (const [index, item] of receipts.entries()) {
    const number = journal ? null : index + 1;
    if (receiptIssues?.has(number)) continue; // File could not be read or parsed.
    const valid = atInput("receipt", number, () => {
      must(expected.has(item?.lens), "unexpected receipt lens");
      const previous = seen.get(item.lens);
      must(!seen.has(item.lens), "duplicate receipt lens" + (previous ? " with receipt " + previous : ""));
      const checked = receipt(item, expected.get(item.lens), artifact, numericFor(item.lens));
      const readerKey = checked.reader.toLowerCase();
      const earlier = readers.get(readerKey);
      must(!readers.has(readerKey) && !priorIds.has(readerKey),
        "each lens and round needs a fresh reader ID" + (earlier ? " (also used in receipt " + earlier + ")" : ""));
      readers.set(readerKey, number);
      seen.set(checked.lens, number);
      return checked;
    }, receiptIssues);
    if (receiptIssues?.has(number)) continue;
    for (const { criterion, status, quote, note } of valid.findings) {
      if (status === "FAIL") failures.push({ lens: valid.lens, criterion, quote, note });
      if (status === "UNCHECKED") unchecked.push({ lens: valid.lens, criterion, note });
      if (status === "PASS") passes.add(findingKey({ lens: valid.lens, criterion }));
    }
  }
  if (receiptIssues?.size) {
    throw new Error([...receiptIssues].sort(([a], [b]) => a - b).map(([, message]) => message).join("\n"));
  }
  for (const lens of expected.keys()) if (!seen.has(lens)) unchecked.push({ lens, note: "missing reader receipt" });
  const closed = new Map();
  if (history && numericEvidence.length) {
    must(history.complete, "reassess round 1 with its original inputs to retain all operator run IDs before rechecking calculations");
  }
  for (const [index, evidence] of numericEvidence.entries()) {
    const row = journal ? null : index + 1;
    atInput("numeric evidence row", row, () => {
      checkNumericRecord(evidence, artifactId, numericIds, ["matchesArtifact"]);
      const earlier = closed.get(evidence.criterion);
      must(!closed.has(evidence.criterion), "duplicate numeric evidence" + (earlier ? " for the criterion in row " + earlier : ""));
      must(!Object.hasOwn(evidence, "matchesArtifact") || typeof evidence.matchesArtifact === "boolean", "matchesArtifact must be boolean");
      if (history) {
        must(!history.ids.has(evidence.executionId.toLowerCase()), "rechecking the revised artifact needs a fresh operator run ID");
      }
    });
    const previous = disputes.get(evidence.criterion);
    if (previous && evidence.matchesArtifact === true) {
      resolvedCalculations.push({ criterion: evidence.criterion, priorArtifactId: previous.artifactId,
        priorExecutionId: previous.executionId, executionId: evidence.executionId });
    }
    if (evidence.matchesArtifact === false) {
      const { criterion, artifactId, executionId, note } = evidence;
      disputes.set(criterion, { criterion, artifactId, executionId, note });
    } else if (evidence.matchesArtifact === true) {
      disputes.delete(evidence.criterion);
    }
    closed.set(evidence.criterion, row);
  }
  for (const criterion of numericIds) if (!closed.has(criterion)) unchecked.push({ criterion, note: missingRecompute });
  const numericUnchecked = unchecked.some((f) => numericFor(f.lens).has(f.criterion) || (!f.criterion && f.lens !== "brief"));
  const order = (a, b) => json(a) < json(b) ? -1 : json(a) > json(b) ? 1 : 0;
  let regression = null;
  let unresolvedPrior = [];
  if (prior) {
    const previous = new Set(prior.failures.map(findingKey));
    const current = new Set(failures.map(findingKey));
    const newlyFailing = [...current].filter((key) => !previous.has(key)).length;
    const fixed = [...previous].filter((key) => passes.has(key)).length;
    unresolvedPrior = prior.failures
      .filter((f) => !current.has(findingKey(f)) && !passes.has(findingKey(f)))
      .map(({ lens, criterion }) => ({ lens, criterion })).sort(order);
    regression = { fixed, newlyFailing, divergence: newlyFailing > 0 && newlyFailing >= previous.size };
  }
  const verdict = failures.length || unresolvedPrior.length || disputes.size || (rubric.paidArithmetic && numericUnchecked)
    ? "BLOCKED" : unchecked.length ? "PASS WITH NOTES" : "CLEAN";
  const keepRuns = round === 1 && (disputes.size || (!journal && rubric.tier === "FULL" && failures.length && numericEvidence.length));
  return {
    format, rubricId, artifactId, briefId, tier: rubric.tier, round, verdict,
    readers: [...readers.keys()].sort(), received: [...seen.keys()].sort(), required: [...expected.keys()].sort(),
    failures: failures.sort(order), unchecked: unchecked.sort(order), unresolvedPrior, regression,
    ...(disputes.size ? { numericDisputes: [...disputes.values()].sort(order) } : {}),
    ...(keepRuns ? { numericRunHistory: numericEvidence
      .map(({ criterion, executionId }) => ({ criterion, executionId })).sort(order) } : {}),
    ...(resolvedCalculations.length ? { resolvedCalculations: resolvedCalculations.sort(order) } : {}),
  };
}

export function ledger(report) {
  const summary = Object.fromEntries(["format", "rubricId", "artifactId", "tier", "round", "verdict"]
    .map((k) => [k, report[k]]));
  summary.failures = report.failures.length + report.unresolvedPrior.length;
  if (report.regression) {
    // Fixed findings are historical. Only the other three counts still block.
    const { fixed, newlyFailing } = report.regression;
    summary.findingChanges = {
      new: newlyFailing,
      repeated: report.failures.length - newlyFailing,
      unresolved: report.unresolvedPrior.length,
      fixed,
    };
  }
  summary.unchecked = report.unchecked.length;
  if (report.numericDisputes) summary.numericDisputes = report.numericDisputes.length;
  if (report.resolvedCalculations) summary.resolvedCalculations = report.resolvedCalculations.length;
  return summary;
}

const inputLimit = 5 * 1024 * 1024;
// freeze adds a fingerprint, defaults and indentation for up to six criteria.
const frozenLimit = inputLimit + 4096;
// A FULL report can include notes from six separate receipts and numeric evidence.
// Reserve space for the CLI's report fields and pretty printing.
const priorLimit = 7 * inputLimit + 64 * 1024;
// A finding packet combines a draft with a brief or selected rubric rules.
// JSON escaping can expand each source byte to six, plus the envelope and IDs.
const packetLimit = 2 * 6 * inputLimit + 8192;

function readText(path, limit = inputLimit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    must(stat.isFile() && stat.size <= limit, limit === packetLimit
      ? "expected a regular file within the finding packet size limit"
      : limit === frozenLimit ? "expected a regular file within the frozen rubric size limit"
      : limit === priorLimit ? "expected a regular file within the prior report size limit"
      : "each input must be a regular file no larger than 5 MiB");
    const data = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, null);
      if (!n) break;
      offset += n;
    }
    must(offset === stat.size, "input size changed while reading");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data.subarray(0, offset));
  } finally {
    closeSync(fd);
  }
}
// Editors may mark a JSON document as UTF-8. Draft and request hashes still include their exact text.
export function parseInputJson(text) { return JSON.parse(text.replace(/^\uFEFF/, "")); }
function readJson(path, limit) { return parseInputJson(readText(path, limit)); }
const usage = `Usage:
  node scripts/review.mjs freeze --rubric rubric.json
  node scripts/review.mjs finding-reply-template --file recheck.json [--expect-request REQUEST_ID]
  node scripts/review.mjs check-finding-reply --file recheck.json --reply reader-reply.json [--expect-request REQUEST_ID]
  node scripts/review.mjs pin-brief --request request.txt
  node scripts/review.mjs pin-inputs --frozen frozen.json --artifact draft.md
  node scripts/review.mjs numeric-template --frozen frozen.json --artifact draft.md
  node scripts/review.mjs packet --frozen frozen.json --artifact draft.md --round 1 --lens evidence
  node scripts/review.mjs template --frozen frozen.json --artifact draft.md --round 1 --lens evidence
  node scripts/review.mjs check-receipts --frozen frozen.json --artifact draft.md --round 1 --receipt evidence.json
  node scripts/review.mjs assess --frozen frozen.json --artifact draft.md --round 1 --receipts receipts.json
  check-receipts and assess accept separate --receipt files or one --receipts array.
  check-receipts --pin-receipts returns a receiptsId. Use --expect-receipts ID on check-receipts or assess.
  By default complete covers reader receipts only. Add --check-numeric to include operator calculations.
  --numeric-evidence evidence.json enables that check and supplies the returned calculations.
  A discrepancy counts as received. Only assess reports a verdict. The receipt ID excludes calculations.
  --missing-templates returns blank forms keyed by outstanding lens for the coordinator.
  With a numeric check it also returns numericTemplates for outstanding calculations only.
  Keep this report private. Share only the individual form and packet for each assigned reader.
Options: packet/template/numeric-template/check-receipts/assess accept --expect-inputs INPUTS_ID from pin-inputs.
  For a routed brief, pass --request request.txt --expect-brief BRIEF_ID from pin-brief.
  --request brief.txt (when producing a brief packet/template or assessing a routed brief); assess --numeric-evidence evidence.json --prior report.json --ledger --require-clean.`;

export function cli(argv) {
  const [command, ...args] = argv;
  if (!command || command === "--help" || command === "-h") return { help: usage, exit: 0 };
  const commandOptions = {
    freeze: ["rubric"],
    "finding-reply-template": ["file", "expect-request"],
    "check-finding-reply": ["file", "reply", "expect-request"],
    "pin-brief": ["request"],
    "pin-inputs": ["frozen", "artifact"],
    "numeric-template": ["frozen", "artifact", "expect-inputs"],
    packet: ["frozen", "artifact", "round", "lens", "request", "expect-inputs", "expect-brief"],
    template: ["frozen", "artifact", "round", "lens", "request", "expect-inputs", "expect-brief"],
    "check-receipts": ["frozen", "artifact", "round", "receipts", "receipt", "prior", "request", "expect-inputs", "expect-brief", "pin-receipts", "expect-receipts",
      "numeric-evidence", "check-numeric", "missing-templates"],
    assess: ["frozen", "artifact", "round", "receipts", "receipt", "numeric-evidence", "prior", "request", "ledger", "require-clean", "expect-inputs", "expect-brief", "expect-receipts"],
  };
  must(Object.hasOwn(commandOptions, command), "unknown command; use --help");
  const options = Object.fromEntries(commandOptions[command].map((key) => [key, {
    type: ["ledger", "require-clean", "pin-receipts", "check-numeric", "missing-templates"].includes(key) ? "boolean" : "string", multiple: key === "receipt",
  }]));
  const { values, tokens } = parseArgs({ args, options, tokens: true });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== "option" || options[token.name].type === "boolean" || options[token.name].multiple) continue;
    must(!seen.has(token.name), "provide --" + token.name + " only once");
    seen.add(token.name);
  }
  const required = (key) => {
    must(isText(values[key]), "missing --" + key);
    return values[key];
  };
  if (command === "freeze") return { output: freeze(readJson(required("rubric"))), exit: 0 };
  if (command === "finding-reply-template" || command === "check-finding-reply") {
    const expected = values["expect-request"];
    const input = parseInputJson(readText(required("file"), packetLimit));
    const packet = selectFinding(input, expected);
    const rules = input?.format === "cold-read.finding-set/1"
      ? input.requests.map((row) => row.criterion.rule) : [packet?.criterion?.rule];
    must(rules.reduce((total, rule) => total + (typeof rule === "string" ? Buffer.byteLength(rule) : 0), 0)
      <= inputLimit, "finding rules exceed 5 MiB");
    if (expected !== undefined) {
      must(digest.test(expected), "--expect-request needs one lowercase SHA-256 digest");
      must(packet?.requestId === expected, "finding packet differs from the expected request ID");
    }
    const output = command === "finding-reply-template"
      ? findingReplyTemplate(packet) : checkFindingReply(packet, readJson(required("reply")));
    return { output, exit: 0 };
  }
  if (command === "pin-brief") {
    const request = readText(required("request"));
    must(isText(request), "brief lens needs the original request");
    return { output: { briefId: hash(request) }, exit: 0 };
  }
  const frozen = checkedFreeze(readJson(required("frozen"), frozenLimit));
  must(frozen.rubric.criteria.reduce((n, c) => n + Buffer.byteLength(c.rule), 0) <= inputLimit,
    "rubric rules exceed 5 MiB");
  const artifact = readText(required("artifact"));
  if (command === "pin-inputs") return { output: inputPin(frozen, artifact), exit: 0 };
  const expected = values["expect-inputs"];
  const pin = expected !== undefined || command === "numeric-template" ? inputPin(frozen, artifact) : undefined;
  if (expected !== undefined) {
    must(digest.test(expected), "--expect-inputs needs one lowercase SHA-256 digest");
    must(pin.inputsId === expected, "input pin differs from the retained rubric and draft");
  }
  if (command === "numeric-template") {
    const output = frozen.rubric.criteria.filter((c) => c.numeric).map(({ id }) => ({
      criterion: id, artifactId: pin.artifactId, executionId: "", note: "", matchesArtifact: null,
    }));
    return { output, exit: 0 };
  }
  const roundString = required("round");
  must(roundString === "1" || roundString === "2", "--round must be 1 or 2");
  const round = Number(roundString);
  const request = values.request === undefined ? undefined : readText(required("request"));
  const expectedBrief = values["expect-brief"];
  if (expectedBrief !== undefined) {
    must(digest.test(expectedBrief), "--expect-brief needs one lowercase SHA-256 digest");
    must(isText(request), "--expect-brief needs the original --request");
    must(hash(request) === expectedBrief, "brief pin differs from the retained request");
  }
  if (command === "packet") return { output: packet(frozen, artifact, round, required("lens"), request), exit: 0 };
  if (command === "template") return { output: template(frozen, artifact, round, required("lens"), request), exit: 0 };
  // Only a blind intake check collects errors. Assessment and journal replay
  // still stop on the first bad input.
  const receiptIssues = command === "check-receipts" ? new Map() : undefined;
  let receipts;
  if (values.receipt) {
    must(values.receipts === undefined, "choose either --receipt files or one --receipts array");
    must(values.receipt.every(isText), "each --receipt needs a filename");
    must(values.receipt.length <= checkedFreeze(frozen).rubric.lenses.length, "provide at most one receipt per routed lens");
    receipts = values.receipt.map((path, i) => atInput("receipt", i + 1, () => readJson(path), receiptIssues));
  } else if (receiptIssues && values.receipts === undefined) {
    receipts = [];
  } else {
    must(values.receipts !== undefined, "provide --receipt FILE for each returned receipt or --receipts ARRAY_FILE");
    receipts = readJson(required("receipts"));
  }
  if (receiptIssues && Array.isArray(receipts)) {
    must(receipts.length <= frozen.rubric.lenses.length, "provide at most one receipt per routed lens");
  }
  const numericEvidence = values["numeric-evidence"] === undefined ? undefined : readJson(required("numeric-evidence"));
  const report = assess({
    frozen, artifact, round, request, receipts, numericEvidence,
    prior: values.prior === undefined ? undefined : readJson(required("prior"), priorLimit),
  }, [], { receiptIssues });
  const expectedReceipts = values["expect-receipts"];
  const receiptsId = values["pin-receipts"] || expectedReceipts !== undefined ? receiptPin(report, receipts) : undefined;
  if (expectedReceipts !== undefined) {
    must(digest.test(expectedReceipts), "--expect-receipts needs one lowercase SHA-256 digest");
    must(receiptsId === expectedReceipts, "receipts differ from the checked set");
  }
  if (receiptIssues) {
    const missing = report.required.filter((lens) => !report.received.includes(lens));
    const output = { complete: !missing.length, received: report.received, missing };
    if (values["pin-receipts"]) output.receiptsId = receiptsId;
    if (values["check-numeric"] || numericEvidence !== undefined) {
      // assess has validated each supplied calculation against this draft and round.
      // Report coverage only, never the result or the operator's notes.
      const received = (numericEvidence ?? []).map((row) => row.criterion).sort();
      const missingNumbers = frozen.rubric.criteria
        .filter((c) => c.numeric && !received.includes(c.id)).map((c) => c.id).sort();
      output.numeric = { received, missing: missingNumbers };
      if (values["missing-templates"]) {
        const { artifactId } = inputPin(frozen, artifact);
        output.numericTemplates = frozen.rubric.criteria
          .filter((c) => missingNumbers.includes(c.id))
          .map(({ id }) => ({ criterion: id, artifactId, executionId: "", note: "", matchesArtifact: null }));
      }
      if (missingNumbers.length) output.complete = false;
    }
    if (values["missing-templates"]) {
      output.templates = Object.fromEntries(missing.map((lens) =>
        [lens, template(frozen, artifact, round, lens, lens === "brief" ? request : undefined)]));
    }
    return { output, exit: 0 };
  }
  return { output: values.ledger ? ledger(report) : report, exit: report.verdict === "BLOCKED" || (values["require-clean"] && report.verdict !== "CLEAN") ? 2 : 0 };
}

try {
  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const result = cli(process.argv.slice(2));
    console.log(result.help ?? JSON.stringify(result.output, null, 2));
    process.exitCode = result.exit;
  }
} catch (error) {
  console.error("cold-read:", error instanceof SyntaxError ? "invalid JSON input" : error.message);
  process.exitCode = 1;
}
