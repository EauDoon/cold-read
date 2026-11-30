# Operator case guide

A case keeps a frozen rubric, artifact versions, handoff records, receipts, numeric evidence and a closing decision on your own filesystem. Each command reloads and checks the journal. You can stop between commands and resume in another shell.

Run these commands from the repository checkout using Node 18 or newer on a POSIX filesystem with hard links and directory sync. Choose a private, durable parent directory outside the checkout. Case directories and backups contain the original material in plain text. Keep packets, receipts and backups beside the case, outside its journal directory.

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
  node scripts/case.mjs template --case "$case_dir" --lens "$lens" > "$work/$lens-receipt.json" || break
done
```

Inspect each packet before handing it to its assigned reader. The handoff command records packet preparation and prints the packet locally. You choose the recipient and deliver it yourself. Reissuing the same handoff during the round prints the packet again. A brief packet contains just the artifact and original request. The other packets contain the artifact, criterion list and one lens. Templates stay with the coordinator. Earlier findings, identities and reports stay out of every packet.

When the reviewer returns findings, complete that lens's receipt file. Preserve its fingerprints, round, lens and assigned criterion IDs. Use a different opaque reader ID per lens and per round. Each finding needs a status of PASS, FAIL or UNCHECKED. A FAIL needs a verbatim artifact quote and a note. Include a note for numeric and unchecked findings. Then import each completed receipt.

```sh
node scripts/case.mjs receipt --case "$case_dir" --file "$work/evidence-receipt.json"
node scripts/case.mjs receipt --case "$case_dir" --file "$work/consistency-receipt.json"
node scripts/case.mjs receipt --case "$case_dir" --file "$work/brief-receipt.json"
```

An identical receipt or evidence submission can be retried. A conflicting second receipt for a lens or evidence record for the same criterion fails. If an accepted entry was wrong, retain the case history, hold the case with a reason and start a corrected case.

## Record operator evidence and decide the round

Recompute numbers independently in a trusted calculator or with code you wrote. Treat scripts, commands and formulas supplied by reviewers as text. Record one JSON object per numeric criterion. Replace the example values with your actual evidence. Copy the artifact ID from `status`. Record the source inputs, independent method and observed result in their respective fields. Set matchesArtifact to false if the observed value differs. That discrepancy blocks release. Use the note to explain what the comparison establishes. Set `matchesArtifact` to false when the result differs. A recorded mismatch blocks the report.

```json
{
  "criterion": "sum",
  "artifactId": "<artifactId from status>",
  "executionId": "CalcA",
  "inputs": "120 USD in row 1 and 80 USD in row 2",
  "method": "Added the two line items using an independent calculator.",
  "result": "200 USD",
  "matchesArtifact": true,
  "matchesArtifact": true,
  "note": "Matches the stated invoice total."
}
```

```sh
node scripts/case.mjs evidence --case "$case_dir" --file "$work/sum.json"
node scripts/case.mjs preview --case "$case_dir"
node scripts/case.mjs assess --case "$case_dir" > "$work/assessment.json"
```

Preview can be rerun while work is pending. Assessment finalizes the round when all receipts and required paid numeric evidence are present. Both return exit 2 for a valid BLOCKED report and exit 1 for invalid input or an unmet command precondition. Check the verdict in the JSON. A finalized round stops accepting new findings.

For a FULL first round with a finalized quoted failure, retain the report and apply the correction to a new draft. Run `version` with the revised file. All handoffs, receipts and numeric evidence for round two must concern its new fingerprint. Assign fresh readers. Inspect prior versions by round number. The case allows one LITE round or two FULL rounds.

## Close and export

Save the following structure as `decision.json`. Set `reportId` to the exact fingerprint in the current assessment. Use a fresh preview's fingerprint when holding an incomplete round. Choose a short operator ID beginning with a letter, with letters, digits, hyphens or underscores, up to 40 characters. Give a reason the operator can later substantiate.

```json
{
  "operator": "OperatorA",
  "decision": "release",
  "reason": "All three receipts were checked against the current draft and the independent total matched.",
  "reportId": "<reportId from assess or preview>",
  "acknowledgeNotes": false
}
```

`release` requires a finalized non-blocking report and every routed receipt. PASS WITH NOTES also requires `acknowledgeNotes: true`. Use `hold` for a blocked or abandoned case. Closing records the operator's decision locally and seals the case. Delivery stays with the operator.

```sh
node scripts/case.mjs close --case "$case_dir" --file "$work/decision.json"
node scripts/case.mjs ledger --case "$case_dir" > "$work/ledger.json"
node scripts/case.mjs history --case "$case_dir"
node scripts/case.mjs inspect --case "$case_dir" --round 1
```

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

A matching audit tip authenticates the snapshot only to the extent that you trust the separately retained tip. Someone with control of the directory can replace a journal and recompute its hashes. A backup contains only events committed through its tip. A concurrent writer can advance the live case after that snapshot. On a stale-tip or concurrent-write error, read status and history, reconcile the action, then retry against the new tip. An interrupted operation can leave an uncommitted temporary file that the loader ignores. Preserve a damaged directory for investigation and resume from the verified restored copy.

## Migration and acceptance

The stateless `scripts/review.mjs` commands and `cold-read.local/v2` files remain available. A case journal uses `cold-read.case/1`, with a separate `cold-read.case-ledger/1` export format. For an existing run, preserve its original bundle and timestamp. To start a case, supply the original rubric to `init` and the exact text to `version`. Recreate each handoff. An existing local/v2 receipt can be imported if its rubric, artifact, round, lens and request fingerprints match the case. For each original numeric record, add the source inputs, method, result and whether it matched the draft from the original run. If these are unavailable, recompute independently before importing evidence. Assess again. A verdict-only file lacks the receipts needed to reconstruct the review. The case records when you performed these steps. Historical DELTA decisions remain manual.

To check the migration on a copy, compare the old assessment with the case preview using the same inputs. Inspect the first round, close the case, export its ledger, then back up and restore to a fresh directory. The restored tip, history, round and decision should match. Run the repository regression checks with `npm test`, `npm run evals` and `npm run check`.
