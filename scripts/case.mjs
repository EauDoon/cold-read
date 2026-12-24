#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { recoveryOutput } from "./recovery-model.mjs";
import { parseArgs } from "node:util";
import { briefNote, fillTemplate, parseInputJson, parseReply, readerPrompt } from "./review.mjs";
import { append, applyWithdrawal, backup, loadCase, openCase, readBytes, readText, restore, writeNew } from "./case-store.mjs";
import { answeredFindings, checkRevisionWrite, current, equal, exportLedger, findingPacket, handoff, hasNumericBrief, hash, needsUpgrade, preview, records, requireCase, summary, transition } from "./case-model.mjs";

// Reserve space for the correction form, case binding and pretty printing.
const recordLimit = 5 * 1024 * 1024;
const correctionLimit = recordLimit + 4096;

const commands = {
  init: ["rubric", "request"], version: ["artifact"], handoff: ["lens", "prompt"], template: ["lens", "bind-case", "reply", "reader"],
  "recover-draft": ["round", "out"],
  "recover-input": ["input", "out"],
  "receipt-set": ["receipt"],
  "evidence-set": ["evidence"],
  "correct-preview": ["file", "bind-case"],
  "correct-template": ["lens", "criterion"],
  "evidence-template": ["criterion"],
  "finding-request": ["lens", "criterion", "expect-request"], "finding-submit": ["file", "expect-request", "expect-reply"],
  "finding-decision-template": ["lens", "criterion", "expect-request", "requests"], "finding-decide": ["file", "bind-case"],
  "finding-set": ["lens", "requests"],
  "finding-check-set": ["lens", "requests", "file"],
  "finding-review-set": ["lens", "requests"],
  "finding-check": ["file", "expect-request", "pin-reply"],
  "finding-review": ["expect-request"], "finding-preview": ["file", "bind-case"],
  upgrade: [], records: [], correct: ["file", "bind-case"], receipt: ["file", "bind-case"], evidence: ["file", "bind-case"], preview: [], assess: [],
  "decision-template": [], close: ["file", "bind-case"],
  "withdraw-template": ["operator-record", "evidence-record", "reason-code"],
  withdraw: ["file"], "withdrawal-notice": [], "apply-withdrawal": ["file", "expect-withdrawal"],
  status: [], history: [], inspect: ["round"], ledger: [], audit: [], backup: ["file"], restore: ["file"]
};
const usage = `cold-read case commands (offline; Node 18+ on a POSIX filesystem)
  init --case NEW --rubric FILE [--request FILE]
  version --case DIR --artifact FILE
  handoff --case DIR --lens LENS [--prompt] (with --prompt, plain text with reader instructions to paste into a fresh session)
  template --case DIR --lens LENS [--bind-case] [--reply FILE --reader ID] (with a reply, fill and check the receipt without recording it)
  evidence-template --case DIR --criterion ID
  receipt-set --case DIR --receipt FILE --receipt FILE [...] (record bound receipts together)
  evidence-set --case DIR --evidence FILE --evidence FILE [...] (record bound calculations together)
  correct-template --case DIR (--lens LENS | --criterion ID) (private active record)
  correct-preview --case DIR --file FILE [--bind-case] (simulate a correction without saving)
  receipt|evidence|correct --case DIR --file FILE [--bind-case] (require a case version ID)
  decision-template --case DIR
  close --case DIR --file FILE [--bind-case] (require the reviewed case tip)
  finding-request --case DIR --lens LENS --criterion ID [--expect-request REQUEST_ID] (with --expect-request, read the pending packet without creating a request)
  finding-set --case DIR --lens LENS --requests ID,ID[,ID...] (share one draft across pending requests)
  finding-check-set --case DIR --lens LENS --requests ID,ID[,ID...] --file REPLIES_JSON (check an ordered array without saving)
  finding-review-set --case DIR --lens LENS --requests ID,ID[,ID...] (private comparisons for one receipt)
  finding-check --case DIR --file FILE --expect-request REQUEST_ID [--pin-reply] (check against the case without recording)
  finding-submit --case DIR --file FILE [--expect-request REQUEST_ID] [--expect-reply REPLY_ID]
  finding-review --case DIR --expect-request REQUEST_ID (private comparison for one pending request)
  finding-decision-template --case DIR --lens LENS --criterion ID [--expect-request REQUEST_ID]
  finding-decision-template --case DIR --lens LENS --requests ID,ID[,ID...] (accept selected replies together)
  finding-preview --case DIR --file FILE [--bind-case]
  finding-decide --case DIR --file FILE [--bind-case]
  withdraw-template --case DIR --expect-tip CLOSURE_TIP --operator-record FILE --evidence-record FILE --reason-code CODE
  withdraw --case DIR --file DECISION
  withdrawal-notice --case DIR [--expect-tip WITHDRAWAL_TIP]
  apply-withdrawal --case DIR --file NOTICE --expect-withdrawal WITHDRAWAL_TIP
  preview|assess|records|status|history|ledger|audit --case DIR
  recover-draft --case DIR --round 1|2 --expect-tip DIGEST --out NEW
  recover-input --case DIR --input brief|frozen --expect-tip DIGEST --out NEW
  inspect --case DIR --round 1|2
  upgrade --case DIR (for an affected open 2.0 round)
  backup --case DIR --file NEW
  restore --case NEW --file BACKUP [--expect-tip DIGEST]
Repeat --receipt for receipt-set or --evidence for evidence-set. Supply each other option only once. All existing-case operations accept --expect-tip DIGEST. Save the audit tip separately.
Private outputs: handoff contains the draft, inspect contains all original round evidence.`;

function run([command, ...args]) {
  if (!command || command === "--help" || command === "-h") return usage;
  requireCase(Object.hasOwn(commands, command), "unknown command; see --help");
  const keys = ["case", ...commands[command], ...(command === "init" ? [] : ["expect-tip"])];
  const options = Object.fromEntries(keys.map((k) => [k, { type: ["bind-case", "pin-reply", "prompt"].includes(k) ? "boolean" : "string", multiple: k === "receipt" || k === "evidence" }]));
  const { values, tokens } = parseArgs({ args, options, tokens: true });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== "option" || options[token.name].multiple) continue;
    requireCase(!seen.has(token.name), "provide --" + token.name + " only once");
    seen.add(token.name);
  }
  const required = (k) => {
    requireCase(values[k]?.trim(), "missing --" + k);
    return values[k];
  };
  const dir = required("case");
  const expected = values["expect-tip"];
  if (expected !== undefined) requireCase(/^[a-f0-9]{64}$/.test(expected), "invalid expected tip");
  const expectedRequest = values["expect-request"];
  if (expectedRequest !== undefined) requireCase(/^[a-f0-9]{64}$/.test(expectedRequest), "invalid expected request ID");
  const jsonFile = (k, limit) => parseInputJson(readText(required(k), limit));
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
  // The event that added the draft stays fixed across dispatches and backup/restore.
  const versionId = () => snapshot.events.findLast(({ kind }) => kind === "version" || kind === "revise").digest;
  function checkBinding(record, kind, required = values["bind-case"]) {
    const bound = record != null && Object.hasOwn(record, "caseVersionId");
    const source = kind === "evidence" ? "evidence-template" : "template --bind-case";
    requireCase(!required || bound, kind + " needs caseVersionId from " + source);
    if (bound) {
      requireCase(record.caseVersionId === versionId(), kind + " belongs to a different case version");
      // Keep the journal format, retry comparison and correction IDs unchanged.
      delete record.caseVersionId;
    }
  }
  const save = (kind, data) => append(dir, snapshot, kind, data);
  function project(action, input, wouldRecord = true) {
    const projected = wouldRecord ? transition(structuredClone(state), action, input, undefined, snapshot.tip) : state;
    const before = current(state);
    const after = current(projected);
    const projectedStatus = summary(projected);
    const stale = new Set(summary(state).pendingRechecks?.filter((r) => r.stale).map((r) => r.requestId));
    return {
      caseTip: snapshot.tip,
      wouldChangeReceipt: !equal(before.receipts, after.receipts),
      wouldReopenAssessment: Boolean(before.report && !after.report),
      wouldMakeStale: (projectedStatus.pendingRechecks ?? []).filter((r) => r.stale && !stale.has(r.requestId)),
      projectedVerdict: preview(projected).verdict, projectedStatus,
    };
  }
  if (needsUpgrade(state)) {
    requireCase(["upgrade", "status", "records", "history", "inspect", "recover-draft", "recover-input", "audit", "backup"].includes(command), "upgrade this open 2.0 round before continuing");
  }
  switch (command) {
    case "withdraw-template": {
      const closureTip = required("expect-tip");
      requireCase(state.closure?.decision === "release" && !state.withdrawal, "withdrawal requires a current release");
      const recordHash = (option) => {
        const bytes = readBytes(required(option), 5 * 1024 * 1024);
        requireCase(bytes.length, "empty --" + option);
        return hash(bytes);
      };
      const decision = { closureTip, reportId: state.closure.reportId, artifactId: current(state).artifactId,
        reasonCode: required("reason-code"), operatorRef: recordHash("operator-record"), evidenceRef: recordHash("evidence-record") };
      // Validate the same decision as withdraw without appending a terminal event.
      transition({ ...state }, "withdraw", decision, undefined, closureTip);
      return decision;
    }
    case "withdraw": {
      const data = jsonFile("file");
      if (!state.withdrawal || !equal(snapshot.events.at(-1).data, data)) save("withdraw", data);
      break;
    }
    case "withdrawal-notice":
      requireCase(state.withdrawal, "case has no withdrawal to export");
      return { format: "cold-read.withdrawal/1", event: snapshot.events.at(-1) };
    case "apply-withdrawal": {
      const pin = required("expect-withdrawal");
      requireCase(/^[a-f0-9]{64}$/.test(pin), "invalid withdrawal fingerprint");
      applyWithdrawal(dir, snapshot, parseInputJson(readText(required("file"), 4096)), pin);
      break;
    }
    case "status": return { tip: snapshot.tip, ...summary(state) };
    case "audit": return { verified: true, events: snapshot.events.length, tip: snapshot.tip };
    case "history": return snapshot.events.map(({ seq, time, kind, digest }) => ({ seq, time, kind, digest }));
    case "recover-input": {
      const input = required("input");
      required("expect-tip");
      requireCase(input === "brief" || input === "frozen", "choose --input brief or frozen");
      const out = recoveryOutput(required("out"));
      if (input === "brief") {
        requireCase(state.request !== undefined, "case has no original brief");
        writeNew(out, state.request);
        return { tip: snapshot.tip, briefId: hash(state.request) };
      }
      writeNew(out, JSON.stringify(state.frozen, null, 2) + "\n");
      return { tip: snapshot.tip, rubricId: state.frozen.rubricId };
    }
    case "recover-draft":
    case "inspect": {
      const round = required("round");
      requireCase(["1", "2"].includes(round) && state.versions[Number(round) - 1], "unknown artifact version");
      const v = state.versions[Number(round) - 1];
      if (command === "recover-draft") {
        required("expect-tip");
        writeNew(recoveryOutput(required("out")), v.artifact);
        return { tip: snapshot.tip, round: v.round, artifactId: v.artifactId };
      }
      return { ...v, ...(state.replacement ? { replacement: state.replacement } : {}), ...(v === state.versions.at(-1) && state.closure ? { closure: state.closure, ...(state.withdrawal ? { withdrawal: state.withdrawal } : {}) } : {}) };
    }
    case "backup":
      backup(dir, snapshot, required("file"));
      return { tip: snapshot.tip, events: snapshot.events.length };
    case "ledger": return exportLedger(state);
    case "upgrade":
      if (!current(state).migration) save("upgrade", {});
      break;
    case "records": return records(current(state));
    case "finding-set": {
      requireCase(!state.closure, "case is closed");
      const lens = required("lens");
      const ids = required("requests").split(",");
      requireCase(ids.length >= 2 && ids.length <= 6 && new Set(ids).size === ids.length &&
        ids.every((id) => /^[a-f0-9]{64}$/.test(id)), "supply two to six distinct request IDs separated by commas");
      const pending = summary(state).pendingRechecks ?? [];
      const requests = ids.map((id, index) => {
        const row = pending.find((r) => r.requestId === id);
        requireCase(row?.lens === lens && row.phase === "awaiting-reader",
          "request " + (index + 1) + " must be awaiting this lens on the current receipt");
        const { requestId, criterion } = findingPacket(state, row);
        return { requestId, criterion };
      });
      const { artifact, artifactId, round } = current(state);
      return { format: "cold-read.finding-set/1", artifact, artifactId, round, lens, requests };
    }
    case "finding-check-set":
    case "finding-review-set": {
      requireCase(!state.closure, "case is closed");
      const lens = required("lens");
      const ids = required("requests").split(",");
      const v = current(state);
      if (command === "finding-check-set") {
        requireCase(ids.length >= 2 && ids.length <= 6 && new Set(ids).size === ids.length,
          "select two to six distinct finding requests");
        const replies = jsonFile("file");
        requireCase(Array.isArray(replies) && replies.length === ids.length,
          "supply an array with one reply per selected request");
        // Use the normal submission checks on this process's in-memory case only.
        for (const [i, reply] of replies.entries()) {
          requireCase(reply?.requestId === ids[i], "reply " + (i + 1) + " differs from the requested order");
          const request = v.rechecks?.find((r) => r.requestId === ids[i]);
          requireCase(request?.lens === lens, "reply " + (i + 1) + " must belong to this lens");
          try {
            transition(state, "finding-submit", reply);
          } catch (error) {
            throw new Error("reply " + (i + 1) + ": " + error.message);
          }
        }
        answeredFindings(v, lens, ids);
        return { caseTip: snapshot.tip, lens, checked: ids };
      }
      const selected = answeredFindings(v, lens, ids);
      const receipt = v.receipts.find((r) => r.lens === lens);
      return { caseTip: snapshot.tip, lens, comparisons: selected.map(({requestId, criterion, original, reply}) => ({
        requestId, criterion, original, current: receipt.findings.find((f) => f.criterion === criterion),
        proposed: reply.finding
      })) };
    }
    case "finding-review": {
      requireCase(!state.closure, "case is closed");
      const requestId = required("expect-request");
      const v = current(state);
      const request = v.rechecks?.find((r) => r.requestId === requestId && !r.decision);
      requireCase(request, "no pending finding for the expected request ID");
      const { lens, criterion, original, reply } = request;
      const receipt = v.receipts.find((r) => r.lens === lens);
      const { phase } = summary(state).pendingRechecks.find((r) => r.requestId === requestId);
      return { caseTip: snapshot.tip, requestId, lens, criterion, phase, original,
        current: receipt.findings.find((f) => f.criterion === criterion), proposed: reply?.finding ?? null };
    }
    case "finding-decision-template":
    case "finding-request": {
      requireCase(!state.closure, "case is closed");
      const v = current(state);
      const lens = required("lens");
      if (values.requests !== undefined) {
        requireCase(values.criterion === undefined && expectedRequest === undefined,
          "choose --requests or a single --criterion");
        const selected = answeredFindings(v, lens, required("requests").split(","));
        const requests = selected.map(({ requestId, criterion }) => ({ requestId, criterion }));
        return { lens, requests, caseTip: snapshot.tip, operator: "", reason: "", decision: null };
      }
      const criterion = required("criterion");
      let request = v.rechecks?.find((r) => r.lens === lens && r.criterion === criterion && !r.decision);
      if (expectedRequest !== undefined) {
        requireCase(request?.requestId === expectedRequest, "no matching pending request for this lens and criterion");
      }
      if (command === "finding-decision-template") {
        requireCase(request, "no outstanding request for this lens and criterion");
        return { requestId: request.requestId, caseTip: snapshot.tip, operator: "", reason: "", decision: null };
      }
      if (expectedRequest !== undefined) requireCase(!request.reply, "request already has a reply, review it before deciding");
      if (!request) {
        save(command, { lens, criterion, nonce: randomBytes(16).toString("hex") });
        request = v.rechecks.at(-1);
      } else {
        const pending = summary(state).pendingRechecks.find((row) => row.requestId === request.requestId);
        requireCase(!pending.stale, "dismiss the stale request before reissuing");
      }
      return findingPacket(state, request);
    }
    case "finding-check":
    case "finding-submit":
    case "finding-preview":
    case "finding-decide": {
      requireCase(!state.closure, "case is closed");
      const checking = command === "finding-check";
      const submitting = checking || command === "finding-submit";
      if (checking) required("expect-request");
      // Check and parse the same bytes, including a UTF-8 marker and any final newline.
      const text = readText(required("file"));
      const expectedReply = values["expect-reply"];
      if (expectedReply !== undefined) requireCase(hash(text) === expectedReply, "file differs from the checked reply");
      const input = parseInputJson(text);
      if (expectedRequest !== undefined) requireCase(input?.requestId === expectedRequest, "reply differs from the expected request ID");
      const grouped = !submitting && input != null && Object.hasOwn(input, "requests");
      const requestId = grouped ? input.requests?.[0]?.requestId : input?.requestId;
      const existing = current(state).rechecks?.find((r) => r.requestId === requestId);
      const saved = submitting ? existing?.reply : existing?.decision;
      if (!submitting && !grouped) {
        requireCase(!saved?.requests, "retry the complete set of decisions");
        if (command === "finding-preview") requireCase(!saved, "request already decided");
        const bound = input != null && Object.hasOwn(input, "caseTip");
        requireCase(!values["bind-case"] || bound, "decision needs caseTip from finding-decision-template");
        if (bound) {
          // A retry still refers to the snapshot reviewed before this request was decided.
          const reviewedTip = saved ? snapshot.events.find((event) =>
            event.kind === command && event.data.requestId === input.requestId).previous : snapshot.tip;
          requireCase(input.caseTip === reviewedTip, "finding decision refers to a different case tip");
          delete input.caseTip;
        }
      }
      const action = grouped ? "finding-decide-set" : "finding-decide";
      const selection = () => grouped ? { requestIds: input.requests.map((r) => r.requestId) } : { requestId };
      if (command === "finding-preview") {
        return { ...project(action, input), ...selection(), decision: input.decision };
      }
      const recorded = !saved || !equal(saved, input);
      if (recorded) {
        // Only this command's in-memory snapshot changes during a check.
        if (checking) transition(state, "finding-submit", input);
        else save(submitting ? command : action, input);
      }
      // A retry can refer to an older request even when the same finding is pending again.
      const status = summary(state);
      const phase = existing.decision ? (existing.decision.decision === "accept" ? "accepted" : "dismissed")
        : status.pendingRechecks.find((r) => r.requestId === requestId).phase;
      if (checking) return { caseTip: snapshot.tip, requestId, wouldRecord: recorded, phase,
        ...(values["pin-reply"] ? { replyId: hash(text) } : {}) };
      return { tip: snapshot.tip, ...status, findingResult: { ...selection(), recorded, phase } };
    }
    case "correct-template": {
      requireCase(!state.closure, "case is closed");
      const v = current(state);
      const isReceipt = values.lens !== undefined;
      requireCase(isReceipt !== (values.criterion !== undefined), "choose one --lens or --criterion");
      const key = required(isReceipt ? "lens" : "criterion");
      const target = isReceipt ? "receipt" : "evidence";
      const active = records(v).find((row) => row.target === target && row.key === key);
      requireCase(active, "no current " + target + " for that selection");
      const item = isReceipt ? v.receipts.find((r) => r.lens === key) : v.evidence.find((e) => e.criterion === key);
      return { round: v.round, artifactId: v.artifactId, target, previousId: active.recordId,
        operator: "", reason: "", replacement: { ...item, caseVersionId: versionId() } };
    }
    case "correct-preview":
    case "correct": {
      const change = jsonFile("file", correctionLimit);
      const v = current(state);
      requireCase(!state.closure, "case is closed");
      if (change?.target === "receipt" || change?.target === "evidence") {
        checkBinding(change.replacement, change.target);
        requireCase(change.replacement && Buffer.byteLength(JSON.stringify(change.replacement)) <= recordLimit,
          "provide a replacement record no larger than 5 MiB");
      }
      const latest = v.corrections?.at(-1);
      let wouldRecord = true;
      if (latest) {
        // Compare the submitted fields, keeping the original serialized event and its fingerprint intact.
        const { original, savedReport, changeId, ...submitted } = latest;
        wouldRecord = !equal(submitted, change);
      }
      if (command === "correct-preview") {
        if (wouldRecord) checkRevisionWrite(state, "correct", change);
        return { wouldRecord, target: change.target, ...project("correct", change, wouldRecord) };
      }
      if (wouldRecord) save("correct", change);
      break;
    }
    case "version": {
      const data = { artifact: readText(required("artifact")) };
      if (hasNumericBrief(state.frozen.rubric)) data.separateBrief = true;
      save(state.versions.length ? "revise" : "version", data);
      break;
    }
    case "handoff":
    case "template": {
      const lens = required("lens");
      const v = current(state);
      requireCase(!v.report && !state.closure, "round already finalized");
      let output = handoff(state, lens, command === "template");
      if (values.reply !== undefined || values.reader !== undefined) {
        output = fillTemplate(output, required("reader"), parseReply(readText(required("reply"))), v.artifact, state.frozen,
          lens === "brief" ? state.request : undefined);
      }
      if (values["bind-case"]) output.caseVersionId = versionId();
      if (command === "handoff" && !v.dispatched.includes(lens)) save("dispatch", { lens });
      return values.prompt ? readerPrompt(output) : output;
    }
    case "evidence-template": {
      const criterion = required("criterion");
      const v = current(state);
      requireCase(!state.closure, "case is closed");
      requireCase(state.frozen.rubric.criteria.some((c) => c.id === criterion && c.numeric), "choose a numeric criterion");
      return { criterion, artifactId: v.artifactId, caseVersionId: versionId(), executionId: "",
        inputs: "", method: "", result: "", matchesArtifact: null, note: "" };
    }
    case "receipt-set":
    case "evidence-set": {
      const receipt = command === "receipt-set";
      const kind = receipt ? "receipt" : "evidence";
      const files = values[kind] ?? [];
      const limit = receipt ? state.frozen.rubric.lenses.length : state.frozen.rubric.criteria.filter((c) => c.numeric).length;
      requireCase(files.length >= 2 && files.length <= limit, receipt ?
        "supply at least two receipts and at most one per routed lens" :
        "supply at least two calculations and at most one per numeric criterion");
      const v = current(state);
      const keys = new Set();
      const incoming = files.map((path, index) => {
        try {
          const item = parseInputJson(readText(path));
          checkBinding(item, kind, true);
          const key = receipt ? item.lens : item.criterion;
          requireCase(!keys.has(key), receipt ? "repeated receipt lens" : "repeated calculation criterion");
          keys.add(key);
          return item;
        } catch (error) {
          throw new Error("--" + kind + " " + (index + 1) + ": " + (error instanceof SyntaxError ? "invalid JSON" : error.message));
        }
      });
      // Preserve single-file retry semantics when a subset has already arrived.
      const existing = receipt ? v.receipts : v.evidence;
      const fresh = incoming.filter((item) => !existing.some((previous) => equal(previous, item)));
      if (fresh.length === 1) save(kind, fresh[0]);
      if (fresh.length > 1) save(command, receipt ? { receipts: fresh } : { evidence: fresh });
      break;
    }
    case "receipt":
    case "evidence": {
      const data = jsonFile("file");
      const v = current(state);
      checkBinding(data, command);
      const previous = command === "receipt" ? v.receipts : v.evidence;
      if (!previous.some((item) => equal(item, data))) save(command, data);
      break;
    }
    case "preview":
    case "assess": {
      if (command === "assess") {
        if (current(state).report) checkRevisionWrite(state, "assess", {});
        else save("assess", {});
      }
      const report = preview(state);
      const status = summary(state);
      const outstanding = state.closure ? 0 : (status.pendingRechecks?.length ?? 0);
      return { reportId: hash(JSON.stringify(report)), report, finalized: Boolean(current(state).report),
        ...briefNote(current(state).receipts),
        ...(state.withdrawal ? { decision: "withdrawn", withdrawalTip: state.withdrawal.withdrawalTip } : {}),
        ...(status.staleCalculations ? { releaseBlockedByCalculations: status.staleCalculations } : {}),
        ...(status.releaseBlockedByReplacement ? { releaseBlockedByReplacement: status.releaseBlockedByReplacement } : {}),
        ...(outstanding ? { releaseBlockedByRechecks: outstanding } : {}) };
    }
    case "decision-template":
      requireCase(!state.closure, "case is closed");
      return { operator: "", decision: null, reason: "", reportId: hash(JSON.stringify(preview(state))),
        caseTip: snapshot.tip, acknowledgeNotes: false };
    case "close": {
      requireCase(!state.withdrawal, "withdrawn release cannot be closed again");
      const decision = jsonFile("file");
      const bound = decision != null && Object.hasOwn(decision, "caseTip");
      requireCase(!values["bind-case"] || bound, "decision needs caseTip from decision-template");
      if (bound) {
        // An identical retry still refers to the journal immediately before the close.
        const reviewedTip = state.closure ? snapshot.events.at(-1).previous : snapshot.tip;
        requireCase(decision.caseTip === reviewedTip, "decision refers to a different case tip");
        delete decision.caseTip;
      }
      if (!equal(state.closure, decision) || !state.closure) save("close", decision);
      break;
    }
  }
  return { tip: snapshot.tip, ...summary(state) };
}

try {
  const result = run(process.argv.slice(2));
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
  if (["assess", "preview"].includes(process.argv[2]) && (result.report?.verdict === "BLOCKED" || result.releaseBlockedByRechecks ||
    result.releaseBlockedByCalculations || result.releaseBlockedByReplacement || result.decision === "withdrawn")) process.exitCode = 2;
} catch (error) {
  console.error("cold-read case:", error instanceof SyntaxError ? "invalid JSON input" : error.message);
  process.exitCode = 1;
}

