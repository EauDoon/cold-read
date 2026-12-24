# Operator case guide

A case keeps a frozen rubric, artifact versions, handoff records, receipts, numeric evidence and a closing decision on your own filesystem. Each command reloads and checks the journal. You can stop between commands and resume in another shell.

Run these commands from the repository checkout using Node 18 or newer on a POSIX filesystem with hard links and directory sync. Choose a private, durable parent directory outside the checkout. Case directories and backups contain the original material in plain text. Keep packets, receipts and backups beside the case, outside its journal directory.

Supply each option once per command, except for the separate `--receipt` files on `receipt-set`. If a saved command already includes `--case`, `--artifact` or `--expect-tip`, replace the existing value when you change it. A repeated option exits 1 before the command opens a case or writes a record, even when both values match.

## Open a case before drafting

For this example, the included FULL rubric has three lenses (evidence, consistency and brief) and a paid numeric criterion named `sum`. Put the exact original request in `request.txt` inside the private directory. In your own review, write the three to six criteria before you draft.

```sh
umask 077
work="$HOME/private-reviews/fee-review"
mkdir -p "$work"
case_dir="$work/case"
node scripts/case.mjs init --case "$case_dir" --rubric review/rubric.json --request "$work/request.txt"
```

The case path must be new. Supply a request exactly when the rubric routes the brief lens. LITE uses a single `all` lens. Once the draft is ready, add its exact UTF-8 text and check what is due.

```sh
node scripts/case.mjs version --case "$case_dir" --artifact "$work/draft.md"
node scripts/case.mjs status --case "$case_dir"
```

Status reports the current draft hash and pending lenses, receipts and computations. Save the audit tip in a separate trusted location when you need to detect rollback. You can pass the observed tip as `--expect-tip` to bind a later command to that journal state.

## Prepare a blind handoff

```sh
for lens in evidence consistency brief; do
  node scripts/case.mjs handoff --case "$case_dir" --lens "$lens" > "$work/$lens-packet.json" || break
  node scripts/case.mjs template --case "$case_dir" --lens "$lens" --bind-case > "$work/$lens-receipt.json" || break
done
```

Inspect each packet before handing it to its assigned reader. The handoff command records packet preparation and prints the packet locally. You choose the recipient and deliver it yourself. Reissuing the same handoff during the round prints the packet again. A brief packet contains just the artifact and original request. The other packets contain the artifact, criterion list and one lens. Templates stay with the coordinator. Earlier findings, identities and reports stay out of every packet.

When two cases use the same draft and rubric, `template --bind-case` adds `caseVersionId` to the coordinator's receipt so a mix-up is caught at import. It identifies the journal event that added this draft. Later handoffs and a restored copy of that history share the same ID. A revised draft gets a new one. Keep the ID with the template. It does not identify the reader.

The case CLI checks any supplied ID before saving or retrying a receipt. Adding `--bind-case` at import also rejects missing IDs. The same check applies to calculation records and corrections. Omit the flag for older records without an ID. The check leaves the blind packet and stored record format unchanged.

To brief a person or a fresh LLM session with one message, add `--prompt` to `handoff`. It prints the same packet as plain text with the reader instructions and the reply format, and records the handoff in the same way. Save the reader's JSON reply and let `template` fill the receipt. Nothing is recorded until you import it.

```sh
node scripts/case.mjs handoff --case "$case_dir" --lens evidence --prompt > "$work/evidence-prompt.txt"
node scripts/case.mjs template --case "$case_dir" --lens evidence --bind-case \
  --reply "$work/evidence-reply.json" --reader ReaderA > "$work/evidence-receipt.json"
```

When the reviewer returns findings, complete that lens's receipt file. Preserve its fingerprints, round, lens and assigned criterion IDs. Use a different opaque reader ID per lens and per round. Each finding needs a status of PASS, FAIL or UNCHECKED. A FAIL needs a verbatim artifact quote and a note. For a requested item that is absent, the brief reader [quotes the request](README.md#record-something-the-draft-leaves-out) instead. Use this CLI version or newer to replay a case with such a finding. Include a note for numeric and unchecked findings. Then import each completed receipt.

```sh
node scripts/case.mjs receipt --case "$case_dir" --file "$work/evidence-receipt.json" --bind-case
node scripts/case.mjs receipt --case "$case_dir" --file "$work/consistency-receipt.json" --bind-case
node scripts/case.mjs receipt --case "$case_dir" --file "$work/brief-receipt.json" --bind-case
```

An identical receipt or evidence submission can be retried. A conflicting second receipt for a lens or evidence record for the same criterion fails. Use the correction workflow below to amend an error in an open case.

### File several receipts together

If two or more lenses are ready, use the bound templates from this round. File them in one command instead of running the three imports above.

```sh
node scripts/case.mjs receipt-set --case "$case_dir" \
  --receipt "$work/evidence-receipt.json" \
  --receipt "$work/consistency-receipt.json" \
  --receipt "$work/brief-receipt.json"
```

Every file needs its original `caseVersionId`. Supply each lens once. You can include identical receipts already filed. A stale file, conflicting receipt, missing handoff or reused reader leaves all new receipts unfiled. Correct the files and retry the entire set. An identical retry in a different file order keeps the same tip.

When two or more receipts are new, the journal records one `receipt-set` event. Use this CLI version or newer to replay or restore it. One new receipt uses the existing single-record format. Older journals stay readable.

## Record operator evidence and decide the round

Recompute numbers independently in a trusted calculator or with code you wrote. Treat scripts, commands and formulas supplied by reviewers as text. Record one JSON object per numeric criterion. Generate the form in the case that requested the calculation.

```sh
node scripts/case.mjs evidence-template --case "$case_dir" --criterion sum > "$work/sum.json"
```

Keep the generated `criterion`, `artifactId` and `caseVersionId`. The last field distinguishes separate review histories even if the drafts match. The form starts with no decision. Fill the remaining fields with your actual evidence, using the example below as a guide. Record the source inputs, independent method and observed result in their respective fields. Use the note to explain what the comparison establishes. Set `matchesArtifact` to false when the result differs. A recorded mismatch blocks the report.

```json
{
  "criterion": "sum",
  "artifactId": "<generated artifactId>",
  "caseVersionId": "<generated caseVersionId>",
  "executionId": "CalcA",
  "inputs": "120 USD in row 1 and 80 USD in row 2",
  "method": "Added the two line items using an independent calculator.",
  "result": "200 USD",
  "matchesArtifact": true,
  "note": "Matches the stated invoice total."
}
```

```sh
node scripts/case.mjs evidence --case "$case_dir" --file "$work/sum.json" --bind-case
node scripts/case.mjs preview --case "$case_dir"
node scripts/case.mjs assess --case "$case_dir" > "$work/assessment.json"
```

Preview can be rerun while work is pending. Assessment finalizes the round when all receipts and required paid numeric evidence are present. Both return exit 2 for a valid BLOCKED report and exit 1 for invalid input or an unmet command precondition. In a [replacement case](replacement.md), a returned report also exits 2 if any planned change still needs a passing finding or a matching calculation. Check `releaseBlockedByReplacement` alongside the verdict in the JSON. A finalized round stops accepting new findings.

A finalized FULL first round can start a revision when a reader quotes a failure or an operator records a calculation that differs from the artifact. Each disputed numeric criterion carries into the revised round even if every reader passed it. Recompute it on the revised artifact with a fresh execution ID. The new assessment lists required, fixed and unresolved criteria under `numericRegression`. A missing recompute blocks finalization. A second mismatch produces a BLOCKED report. Keep the first-round report and apply the fix to a new draft. Run `version` with the revised file. All handoffs, receipts and numeric evidence for round two must concern its new fingerprint. Assign fresh readers, one for every lens in the frozen rubric. The skill asks for two readers in round two, but the case refuses `assess` until each routed lens has a receipt. Inspect prior versions by round number. The case allows one LITE round or two FULL rounds.

A blocked LITE case has no revision. Close it on hold and review the fixed draft in a new case. Use a FULL rubric there when more than three findings failed or a fix needs more than one line, as the skill's LITE fix ceiling says. The fix-held check on fixes made after round two also runs outside the case. The case keeps its blocked report, so open a new case if you need a sealed release of the fixed draft.

Give every round-two calculation a fresh execution ID, even if the only change was a date or wording. The case checks new records and corrections against all first-round IDs, including superseded ones, ignoring letter case. A reused ID exits 1 and leaves the journal unchanged.

When you resume an older open revision, check `status` for `staleCalculations`. These criteria have a reused first-round ID. A previous report remains available for inspection. Until you correct the affected records, `preview` exits 2 and lists them under `releaseBlockedByCalculations`. Assessment and release are blocked. Rerun those calculations, use `correct` below to replace their records and reassess, or close on hold. Closed cases retain their original audit tips and decisions.

### File calculations together

If the rubric has several numeric criteria, complete one `evidence-template` per calculation. For a rubric with both `sum` and `tax`, submit the two files together.

```sh
node scripts/case.mjs evidence-set --case "$case_dir" \
  --evidence "$work/sum.json" --evidence "$work/tax.json"
```

Keep each form's `caseVersionId` and submit each criterion once. A missing decision, stale record or conflicting calculation leaves every new file unfiled. Fix the files and retry the set. A recorded mismatch is valid evidence and still blocks assessment. An identical retry in any order preserves the case tip.

Two or more new calculations create one `evidence-set` journal event. Use this CLI version or newer to restore it. If only one file is new, the case keeps the single-record format.

## Correct an accepted record

When the draft is correct but an operator transcribed a source record incorrectly, prepare a private correction for that record. Select a receipt by lens or a calculation by criterion.

```sh
node scripts/case.mjs correct-template --case "$case_dir" --lens consistency > "$work/receipt-edit.json"
node scripts/case.mjs correct-template --case "$case_dir" --criterion sum > "$work/sum-edit.json"
```

A correction file can be up to 5 MiB plus 4 KiB for the form fields and formatting. The replacement record still has a 5 MiB limit when saved as compact JSON without the case version ID. If an editor adds too much indentation, save the form as compact JSON.

The form contains the current record, its `previousId` and the draft’s `caseVersionId`. Fill in `operator` and `reason`, edit the fields that need correcting inside `replacement`, and keep the IDs unchanged. Submit that file using `correct --bind-case` as shown below. If another correction superseded it, generate a fresh form and compare the active record with your source before retrying.

Before recording an edit, check its effect on the verdict, finalized assessment and pending reader requests.

```sh
node scripts/case.mjs correct-preview --case "$case_dir" --file "$work/receipt-edit.json" --bind-case
```

Review `projectedVerdict`, `wouldReopenAssessment` and `wouldMakeStale`. A retry of the latest saved correction shows `wouldRecord: false`. Preview leaves the journal unchanged. To record the same edit, use `correct` and supply the preview’s `caseTip` as `--expect-tip`. Preview again if you change the file or the case advances.

For the complete list, run `records`. Use `inspect` for the full round’s private contents. A correction is an additional journal event on the current, open artifact version. It preserves the previous record, operator, reason and any finalized assessment it superseded.

```sh
node scripts/case.mjs records --case "$case_dir"
node scripts/case.mjs inspect --case "$case_dir" --round 1
node scripts/case.mjs audit --case "$case_dir"
```

For example, construct the following JSON from the active evidence row and the verified source. Use the live `recordId` as `previousId`. For a receipt set `target` to `receipt` and use the complete amended receipt with its original lens and reader. A calculation keeps its criterion. For either kind of bound record, keep `caseVersionId` inside `replacement` and pass `--bind-case` to `correct`. You can generate a fresh calculation form for an open case even after assessment. The replacement passes the same intake checks as a new record. A genuine error in the draft requires a revised artifact.

```json
{
  "round": 1,
  "artifactId": "<active artifact fingerprint>",
  "target": "evidence",
  "previousId": "<recordId from records>",
  "operator": "OperatorA",
  "reason": "The worksheet was transcribed with row two entered twice.",
  "replacement": {
    "criterion": "sum",
    "artifactId": "<active artifact fingerprint>",
    "caseVersionId": "<generated caseVersionId>",
    "executionId": "VerifiedCalcB",
    "inputs": "120 USD and 80 USD from rows 1 and 2",
    "method": "Independent addition against the two source rows.",
    "result": "200 USD",
    "matchesArtifact": true,
    "note": "Matches the total printed on the unchanged draft."
  }
}
```

After replacing the example values, save the object to `correction.json`. Use the audit tip you just reviewed as `saved_tip`.

```sh
node scripts/case.mjs correct --case "$case_dir" --file "$work/correction.json" --bind-case --expect-tip "$saved_tip"
node scripts/case.mjs preview --case "$case_dir"
node scripts/case.mjs assess --case "$case_dir"
```

The previous record ID expires when its correction is applied. Retrying the most recent identical correction without an old tip leaves the journal intact, even after a restore. You may reorder JSON object keys, including inside the replacement. Keep every value and the order of findings unchanged. A retry preserves the corrected record's ID and the current audit tip.

Reassessment issues a new fingerprint even when a corrected note leaves the verdict unchanged. Close against that new fingerprint. Inspect the round to see its original and replacement records and superseded assessments. The ledger exports amendment counts, and blind packets retain their original fields. Earlier artifact versions and the original closure stay sealed. To end delivery authority after closure, [withdraw the release](withdrawal.md).

## Close and export

Check `status` before closing. The `availableDecisions` list shows which decisions the operator can record now. It stays empty before the first draft, while an upgrade is required and after closure or withdrawal. An open draft can be put on `hold` even if review is incomplete. A blocked first FULL round may allow revision. When `next` says no revisions are available, resolve outstanding issues on the same draft or close on hold. If `release` is available with notes, acknowledge them in the decision.

After reviewing the assessment, prepare a decision for that exact journal state. For an incomplete round, review the preview before preparing a hold.

```sh
node scripts/case.mjs decision-template --case "$case_dir" > "$work/decision.json"
```

Keep the generated `reportId` and `caseTip`. The form leaves the decision blank. Fill in the remaining fields as in this example. Choose a short operator ID beginning with a letter, with letters, digits, hyphens or underscores, up to 40 characters. Give a reason the operator can later substantiate.

```json
{
  "operator": "OperatorA",
  "decision": "release",
  "reason": "All three receipts were checked against the current draft and the independent total matched.",
  "reportId": "<generated reportId>",
  "caseTip": "<generated caseTip>",
  "acknowledgeNotes": false
}
```

`release` requires a finalized non-blocking report and every routed receipt. PASS WITH NOTES also requires `acknowledgeNotes: true`. Use `hold` for a blocked or abandoned case. Closing records the operator's decision locally and seals the case. Delivery stays with the operator.

```sh
node scripts/case.mjs close --case "$case_dir" --file "$work/decision.json" --bind-case
node scripts/case.mjs ledger --case "$case_dir" > "$work/ledger.json"
node scripts/case.mjs history --case "$case_dir"
node scripts/case.mjs inspect --case "$case_dir" --round 1
```

Two journals may have matching reports. The CLI checks any supplied `caseTip` before closing. `--bind-case` also requires it. If the journal has advanced, review the latest state and generate a new form. An identical retry after a successful close uses the original form, including on a restored copy. Older decisions without a tip still work when you omit the flag. The stored decision and backup formats are unchanged.

The ledger contains round fingerprints, verdicts, counts, the decision and closure reference. It omits draft text, original requests, operator reasons, reader identities, quotes and notes. Hashes can reveal a match to a known draft. Keep the ledger in an approved store. Round inspection exposes the original draft, receipts and evidence. History lists event metadata without those contents.

## Backup, recovery and concurrent edits

```sh
node scripts/case.mjs audit --case "$case_dir"
node scripts/case.mjs backup --case "$case_dir" --file "$work/case-backup.json"
```

Keep the backup private and record its returned `tip` separately. Supply that trusted value as `saved_tip` for the following commands. Restore verifies event order, hashes, schema and lifecycle transitions before installing the new case. The destination must be new, even if the original is damaged.

```sh
node scripts/case.mjs restore --case "$work/recovered" --file "$work/case-backup.json" --expect-tip "$saved_tip"
node scripts/case.mjs audit --case "$work/recovered" --expect-tip "$saved_tip"
node scripts/case.mjs status --case "$work/recovered"
```

### Recover the original brief or frozen rubric

If the working files are gone, restore the backup first or use the existing case. Supply the audit tip you saved for that snapshot. Either command works even before the first draft.

```sh
node scripts/case.mjs recover-input --case "$case_dir" --input brief --expect-tip "$saved_tip" --out "$work/request.txt"
node scripts/case.mjs recover-input --case "$case_dir" --input frozen --expect-tip "$saved_tip" --out "$work/frozen.json"
```

Choose a new private filename outside the journals. The brief keeps its exact UTF-8 bytes, including the marker and line endings. A case without a brief lens has no request to recover. The frozen file uses the [workbench](README.md) freeze format with its rubric fingerprint. The original JSON spacing is not retained. Each command prints only the tip and the selected input's fingerprint. Neither appends a handoff or changes the case.

### Recover a lost working draft

To recover only the reviewed text from a verified case or restored backup, choose the round and supply the audit tip retained for that snapshot.

```sh
node scripts/case.mjs recover-draft --case "$case_dir" --round 1 --expect-tip "$saved_tip" --out "$work/recovered.md"
```

Use a new private filename outside the journals. The command preserves the UTF-8 marker and line endings, leaves existing files alone and prints only the tip, round and artifact fingerprint. The recovered text can be an earlier, blocked or withdrawn draft. Check the case status and use the [delivery workflow](delivery.md) for any release.

A matching audit tip authenticates the snapshot only to the extent that you trust the separately retained tip. Someone with control of the directory can replace a journal and recompute its hashes. A backup contains only events committed through its tip. A concurrent writer can advance the live case after that snapshot. On a stale-tip or concurrent-write error, read status and history, reconcile the action, then retry against the new tip. An interrupted operation can leave an uncommitted temporary file that the loader ignores. Preserve a damaged directory for investigation and resume from the verified restored copy. If every available directory contains a gap or unreadable event, [recover a damaged case](recovery.md) from complementary replicas and the pins retained while it was healthy.

## Migration and acceptance

When a rubric includes both the brief lens and a numeric criterion named `brief`, new draft versions record `separateBrief`. Use this version of the CLI to read those journals and backups. Older drafts keep their original scoring on replay, including any decision already tied to the report. If you need the independent brief rule for an earlier draft, retain its backup and start a new case. Other rubrics keep their existing format.

Opening a 2.0 journal or restoring its backup with 2.1 preserves its events, audit tip, report fingerprints and closure references. An open 2.0 second round that started with both a reader failure and a disputed calculation needs an explicit upgrade before work continues. Status shows `migrationRequired`. Save a backup and its tip, then run `node scripts/case.mjs upgrade --case "$case_dir" --expect-tip "$saved_tip"`. The new event preserves the previous finalized report under `migration.previousReport`, reopens that round and requires a fresh recompute for each disputed criterion. A previously accepted recompute with a reused execution ID needs an attributed correction. Closed cases keep their original assessments and decisions. New revision, upgrade and correction events require the 2.1 reader. Keep a pinned backup before writing with the new version if you also need to read the original snapshot with 2.0.

The stateless `scripts/review.mjs` commands and `cold-read.local/v2` files remain available. A case journal uses `cold-read.case/1`, with a separate `cold-read.case-ledger/1` export format. For an existing run, preserve its original bundle and timestamp. To start a case, supply the original rubric to `init` and the exact text to `version`. Recreate each handoff. An existing local/v2 receipt can be imported if its rubric, artifact, round, lens and request fingerprints match the case. For each original numeric record, add the source inputs, method, result and whether it matched the draft from the original run. If these are unavailable, recompute independently before importing evidence. Assess again. A verdict-only file lacks the receipts needed to reconstruct the review. The case records when you performed these steps. Historical DELTA decisions remain manual.

To check the migration on a copy, compare the old assessment with the case preview using the same inputs. Inspect the first round, close the case, export its ledger, then back up and restore to a fresh directory. The restored tip, history, round and decision should match. Run the repository regression checks with `npm test`, `npm run evals` and `npm run check`.

If two independent cases reviewed the same work, use the [reconciliation guide](reconciliation.md) to compare their sealed outcomes and preserve both decisions.

## Ask the original reader to reassess one finding

Use this workflow when an accepted receipt needs a second look on the **same draft**. For example, a reader who passed a quoted total may reconsider what the source actually supports. A case operator selects the finding, gives the packet to the original reader, imports their reply and explicitly decides whether to apply it.

1. Read the case status and audit tip. Generate the packet from the current round and accepted receipt. In this example the lens is `evidence` and the criterion is `sum`.

   ```sh
   node scripts/case.mjs finding-request --case "$case_dir" --lens evidence --criterion sum \
     --expect-tip "$saved_tip" > "$work/recheck.json"
   ```

   Inspect the packet before sharing it. It contains the exact artifact, one frozen criterion and routing metadata. A brief-lens request uses criterion `brief` and includes the original request. Other rubric rules, earlier findings, operator notes, identities and prior verdicts remain in the journal. This packet still contains the full draft. Send it through the approved channel yourself. Reissuing an outstanding, current request returns the same packet. Starting a new request after a decision creates a new ID.

   To replace a lost packet without starting another request, use the `requestId` you retained for the original request. Check `status` for the same ID under `pendingRechecks` in the `awaiting-reader` phase. Save the current tip as `reviewed_tip` and the ID as `REQUEST_ID`. Write to a new file and check that the command succeeded before sharing it.

   ```sh
   (
     set -C
     node scripts/case.mjs finding-request --case "$case_dir" --lens evidence --criterion sum \
       --expect-request "$REQUEST_ID" --expect-tip "$reviewed_tip" > "$work/replacement.json"
   )
   ```

   With `--expect-request`, this command only reads the case. It exits 1 without a packet if the ID, lens or criterion differs, the receipt changed, a reply arrived or the request ended. A current case tip alone still allows a new request after dismissal. Omit `--expect-request` when you intend to open a new recheck.

2. The original reader can prepare a reply from the delivered packet alone using Node and `scripts/review.mjs`. They do not need the case directory. Use the latest packet for the requested criterion.

   When the same reader needs to revisit several findings on one receipt, the operator can send the full draft once. Choose two to six distinct IDs from `status` for one lens in the `awaiting-reader` phase. Use the current tip. Keep separate assignments for independent readers.

   ```sh
   node scripts/case.mjs finding-set --case "$case_dir" --lens evidence \
     --requests "$FIRST_ID,$SECOND_ID" --expect-tip "$reviewed_tip" > rechecks.json
   ```

   This reads the case without opening any requests. The file contains the shared draft and only the selected criteria in request order. A stale, answered, repeated or different-lens request stops the entire export. Use a new filename and check the exit status before sharing it. For a single request or the brief lens, use the original packet.

   The reader can use `rechecks.json` with both reader commands below. Supply `--expect-request "$FIRST_ID"` for the first reply, then repeat with the next ID and a fresh reply file. Return a separate finding per request. The operator should record all replies before deciding. To apply several changes without asking for a second reading, [accept the selected replies together](#accept-several-replies-on-one-receipt).

   If the operator reissued a request for the same draft, the old packet and its reply can still match each other. The operator can use `case.mjs status` to find the current `requestId` under `pendingRechecks` for this lens and criterion in the `awaiting-reader` phase. Give the reader that ID separately. The reader can add `--expect-request "$REQUEST_ID"` to both commands below. A mismatch exits 1 without a form or check result. Copying the ID from the packet itself would miss a superseded request. The operator still confirms that the request is current at submission.

   ```sh
   (
     set -C
     node scripts/review.mjs finding-reply-template --file recheck.json > reader-reply.json
   )
   ```

   Both reader commands accept a generated packet larger than 5 MiB when it combines valid inputs or contains JSON escapes. The 5 MiB limit still applies separately to the draft, original brief, rubric and reply. Keep the complete packet from the operator.

   The command checks the draft against the packet fingerprint and copies the request ID and criterion ID into a blank reply. Only the operator's journal can confirm the request is still current. Keep both IDs, fill in the assigned reader label, status and note, and add a quote for a failure. Return only the completed reply. For a draft containing the quoted total, a reader might return the following finding.

   ```json
   {
     "requestId": "<ID from recheck.json>",
     "reader": "ReaderA",
     "finding": {
       "criterion": "sum",
       "status": "FAIL",
       "quote": "Total: 250 USD",
       "note": "The quoted total differs from the sum of the two source rows."
     }
   }
   ```

   A FAIL requires a verbatim draft quote and a note. On the brief lens, quote the request for an item that is absent. Include a note for UNCHECKED and for numeric findings, even a numeric PASS. Omit `quote` for PASS and UNCHECKED. For a nonnumeric PASS, fill in the note or remove that field. Before returning the reply, check both files locally.

   ```sh
   node scripts/review.mjs check-finding-reply --file recheck.json --reply reader-reply.json
   ```

   `{"checked":true}` means the reply matches the supplied request ID, criterion and evidence format. A mismatch exits 1 with an explanation. This reads only those two files and records nothing. The operator still checks who returned the reply through their chosen channel. Submission checks the original reader label and current journal state.

   To check a reply before filing it, use the request ID you retained and save the latest `tip` from `status` as `reviewed_tip`. This also checks the original reader label and the case history, which the standalone reader command cannot see.

   ```sh
   node scripts/case.mjs finding-check --case "$case_dir" --file "$work/reader-reply.json" \
     --expect-request "$REQUEST_ID" --expect-tip "$reviewed_tip"
   ```

   `wouldRecord` distinguishes a new reply from an identical retry. `phase` shows the state that request would reach. The check writes nothing and reserves no journal space. Use the same file, ID and tip with `finding-submit` to record the reply. If the case advances, review the new state before retrying.

   ```sh
   node scripts/case.mjs finding-submit --case "$case_dir" --file "$work/reader-reply.json" \
     --expect-request "$REQUEST_ID" --expect-tip "$reviewed_tip"
   ```

   If a reader may send a correction for the same request, add `--pin-reply` to `finding-check` and save the returned `replyId`. Add `--expect-reply "$REPLY_ID"` to `finding-submit` alongside the request ID and case tip. This compares the exact file bytes, including a UTF-8 marker, indentation and line endings. A mismatch leaves the journal unchanged. Review and check a revised file again before using its new ID.

   When several replies arrive together, also add `--expect-request "$REQUEST_ID"` to `finding-decision-template`. Use the ID you saved for that assignment. A mismatched reply exits 1 without recording an event. A template for a reissued request needs its new ID. The ID selects the request, while `--expect-tip` checks the whole case. An identical submission for the old ID can still report a retry. Check `findingResult` before continuing.

3. Read `status` and save its `tip` as `reviewed_tip`. Compare the returned finding with the original and the currently accepted finding for that assignment.

   ```sh
   node scripts/case.mjs finding-review --case "$case_dir" \
     --expect-request "$REQUEST_ID" --expect-tip "$reviewed_tip"
   ```

   Keep the output private. It contains the selected quotes and notes. `proposed` is null until the reader replies. Check `phase` even if `original` and `current` match. A change elsewhere on the same receipt can make the request stale. Dismiss stale requests before reissuing. This read-only view covers pending requests in an open case. For historical decisions, use `inspect` on the relevant round.

   Submitting evidence leaves the accepted findings intact. Generate the decision form in a new file. The subshell uses `set -C` to avoid replacing an earlier decision.

   ```sh
   (
     set -C
     node scripts/case.mjs finding-decision-template --case "$case_dir" --lens evidence --criterion sum \
       --expect-tip "$reviewed_tip" > "$work/recheck-decision.json"
   )
   ```

   Keep the generated `requestId` and `caseTip`. Fill in the operator, reason and decision. For example, to accept a reply, use the following form.

   ```json
   {
     "requestId": "<keep the generated request ID>",
     "caseTip": "<keep the generated case tip>",
     "decision": "accept",
     "operator": "CoordinatorA",
     "reason": "Checked the revised reading against the two source rows."
   }
   ```

   Preview the completed decision before recording it. This runs the decision on a copy in memory and leaves the case unchanged.

   ```sh
   node scripts/case.mjs finding-preview --case "$case_dir" --file "$work/recheck-decision.json" --bind-case
   ```

   Check `wouldChangeReceipt` and `wouldReopenAssessment`. Each entry in `wouldMakeStale` identifies another request that would need dismissal and, if still needed, reissue. Check `hasReply` to see whether the reader has already answered it. `projectedVerdict` describes the hypothetical assessment only.

   A `CLEAN` draft may still need another reply or a new assessment. Read `projectedStatus.availableDecisions` and `projectedStatus.next` to see what the operator could do after recording this decision. The projected status omits the future journal tip. A successful preview grants no release authority. If the case changes, review the new tip and generate a fresh decision form.

   To record the reviewed decision, use the same file.

   ```sh
   node scripts/case.mjs finding-decide --case "$case_dir" --file "$work/recheck-decision.json" --bind-case
   node scripts/case.mjs assess --case "$case_dir"
   ```

   Restored copies can share a request ID and receive different replies. The command checks any supplied `caseTip` and `--bind-case` requires it. If the journal advanced, review the current reply and generate a fresh form. An identical retry in the same open round uses the original form, including after restore. Older decisions without a tip still work when you omit the flag. The journal format is unchanged.

   An accepted change creates an attributed correction of that one finding. Reassessment issues a new report ID. Inspect the original finding, returned reply, decision and superseded assessment in the private journal. A matching reply can be accepted without changing the receipt or its assessment. To decline or cancel a request, use `dismiss` with a reason. Dismissal is available before a reply arrives.

While a request is outstanding, release and draft revision are blocked. Preview and assessment report the currently accepted findings, include `releaseBlockedByRechecks`, and exit 2. The operator can still close explicitly on hold, which seals all outstanding work and keeps it available for inspection. A closed case accepts no more responses.

Check `findingResult` in the output of `finding-submit` and `finding-decide`. Its `requestId` identifies the submitted request. `recorded` is true when the command added a journal event and false on an identical retry. The `phase` describes that request, including `accepted` or `dismissed` after a decision.

For example, replaying a reply after dismissal and reissue returns `recorded: false` and `phase: dismissed` for the old ID. The new request still needs its own reply. Match the ID against `pendingRechecks` before following up.

After a restore, check `status` before following up. Each row in `pendingRechecks` includes `hasReply` and a `phase`. For open cases, `next` prioritizes stale requests, then returned findings, then requests still with readers.

| Phase | What to do |
| --- | --- |
| `awaiting-reader` | Wait for the original reader or dismiss an unneeded request. |
| `awaiting-operator` | Review the reply and accept or dismiss it. |
| `stale` | Dismiss the old request, then reissue if needed. |
| `sealed` | Inspect the history only. Closing on hold ended the review. |

Requests bind the exact accepted receipt. If a normal correction or another accepted recheck changes that receipt, other outstanding requests on it become stale. Dismiss the stale request and issue a fresh one. A change to another lens leaves the selected receipt alone. Identical submissions and decisions can be retried without duplicating the event. Backup and restore retain the request IDs, replies and decisions. Use 2.5 or newer to replay a journal containing these events; pre-existing journals retain their original audit tips and closure references.

### Accept several replies on one receipt

Suppose the same reader flags both a missing currency code and an ambiguous due date. Accepting the first correction on its own makes the second request stale. You can apply both in one decision.

For a set of two to six replies on one receipt, save the reply objects in a JSON array in request order. Before submitting, save the current audit tip as `before_tip` and check the whole array in one read. After submitting each reply with the usual individual command, use the current audit tip to compare the original, current and proposed findings together. Keep the comparisons private.

```sh
node scripts/case.mjs finding-check-set --case "$case_dir" --lens evidence \
  --requests "$FIRST_ID,$SECOND_ID" --file "$work/replies.json" --expect-tip "$before_tip"
# Submit the individual replies, then save the new audit tip as reviewed_tip.
node scripts/case.mjs finding-review-set --case "$case_dir" --lens evidence \
  --requests "$FIRST_ID,$SECOND_ID" --expect-tip "$reviewed_tip"
```

Neither command records a reply or decision. The check expects new replies. A wrong order or invalid reply stops the check, and the comparison requires every selected request to have a current answer. For individual comparisons, use `finding-review` for each reply at the same `reviewed_tip`. Select two to six distinct request IDs in the `awaiting-operator` phase on one receipt. They can come from separate packets or a shared draft. If you need to dismiss a reply, decide it separately and review the remaining selection at the new tip.

```sh
(
  set -C
  node scripts/case.mjs finding-decision-template --case "$case_dir" --lens evidence \
    --requests "$FIRST_ID,$SECOND_ID" --expect-tip "$reviewed_tip" > "$work/combined.json"
)
```

Check each criterion and request ID in `requests`. Keep the list, lens and case tip intact. Set `decision` to `"accept"` only if you agree with every selected reply. Fill in `operator` and a `reason` covering the whole selection.

```sh
node scripts/case.mjs finding-preview --case "$case_dir" --file "$work/combined.json"
```

Check `requestIds`, `projectedVerdict` and `wouldMakeStale`. An unselected request on a changed receipt still becomes stale. A reply on a different lens stays current. If the preview matches your intent, use the same file to record the decision.

```sh
node scripts/case.mjs finding-decide --case "$case_dir" --file "$work/combined.json"
node scripts/case.mjs assess --case "$case_dir"
```

The group always requires its original `caseTip`. A missing reply, stale request or mismatched case stops the whole decision before any write. A successful decision records one event. Changes share one correction and reopen assessment once. Confirmations alone preserve the existing assessment. The operator still decides separately whether to release. An identical retry of the complete file in the same open round returns `findingResult.recorded: false` with all selected `requestIds`.

**Compatibility.** Back up the case before the first joint acceptance if an older installation still needs it. Journals and backups containing a `finding-decide-set` event require a CLI with this feature to replay. Existing journals and single decisions keep their formats.

## Prepare the outgoing files

After release, compare the actual delivery folder with the sealed artifacts and retain a reproducible archive. Follow the [approved delivery guide](delivery.md).
