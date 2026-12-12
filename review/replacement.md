# Review a corrected draft

Use this workflow when an operator has withdrawn a release for an `artifact-error` and knows which edits a fresh reviewer must check. It creates a separate review case and binds the correction plan to its first journal event. The withdrawn case stays closed. Use the ordinary case workflow for a new authorization or a re-review of unchanged bytes.

## Open the replacement case

Retain the withdrawal tip through a trusted channel and locate the exact evidence file referenced in that withdrawal. The CLI reads it as bytes. Keep the source, new case and private correction plan under operator control.

Choose one or more original criteria and write the expected text substitution for each to a local file. For example:

```json
{
  "changes": [
    {
      "criterion": "fee",
      "before": "The fee is 12 USD.",
      "after": "The fee is 21 USD."
    }
  ]
}
```

Each original excerpt must occur exactly once in the withdrawn artifact. Each proposed excerpt must be absent from that artifact. Use enough surrounding text to distinguish repeated numbers or names. Each criterion may occur once in the plan and each excerpt may contain up to 4,096 UTF-8 bytes. The operator selects the changes that address the defect. Keep private information out of filenames used for shared materials.

```sh
node scripts/replacement.mjs start --prior "$withdrawn" --prior-tip "$withdrawal_tip" \
  --case "$new_case" --plan changes.json --evidence "$evidence"
```

Retain the returned opening tip before handing the draft to readers. The new case inherits the rubric, lens routing, numeric requirements and routed brief. The operator can inspect the correction plan locally with `case.mjs inspect` after adding a version. Blind reader handoffs follow their ordinary lens scope.

## Review and close

Continue with the [case workflow](cases.md), starting with `version --case "$new_case" --artifact corrected.txt`. The corrected bytes must differ, every original excerpt must be gone, and each proposed excerpt must appear exactly once. A rejected version leaves the opening tip intact. If the planned remedy itself changes, start a fresh replacement case.

Use fresh reader labels across the predecessor's full review history. Request fresh findings through the operator's normal channel. For each selected criterion, every assigned non-brief lens must report PASS. A selected numeric criterion also needs a matching independent recompute for the corrected artifact. Resolve any failed or unchecked finding through ordinary case review or close on hold. The operator still makes the release decision. Independently retain the new release tip.

Run `node scripts/case.mjs status --case "$new_case"` to see which checks still prevent release. The `releaseBlockedByReplacement` list identifies each affected criterion and lens with its current finding or `MISSING`. For a numeric check, `calculation` shows `MISSING` or `MISMATCH`.

While this list is present, `preview` and `assess` return exit 2 with the list alongside the report, even for PASS WITH NOTES. Acknowledging notes cannot substitute for a required PASS. Missing mandatory inputs still prevent assessment with exit 1. Complete the outstanding checks, reassess after any correction, and review the new status before preparing a release decision.

## Verify and recover

```sh
node scripts/replacement.mjs verify --prior "$withdrawn" --prior-tip "$withdrawal_tip" \
  --case "$new_case" --case-tip "$release_tip" --evidence "$evidence"
```

Save the proof and its fingerprint. The output identifies the two case lineages, tips, reports, artifacts, evidence reference, rubric and corrected criterion positions. It carries excerpt hashes. The text, private brief, local paths, reader labels and operator notes stay in local custody. Treat fingerprints of short or guessable excerpts as potentially identifying.

Restore both backups to fresh directories with their independently retained tips. Repeat verification with the restored paths, the evidence bytes and `--expect-proof "$proof_id"`. An unrelated release, changed evidence, a wrong tip or an updated journal showing a withdrawn successor fails verification. Earlier unlinked cases and their delivery archives retain their original formats. Use version 2.8 or later to replay a replacement case.

The proof establishes the selected text changes, accepted findings and operator release at the supplied tips. Reader labels record local assignments. The operator verifies human identity, factual correctness and whether the selected edits cover the whole defect. A disconnected, older backup represents its historical state. Several separate remedies can exist for one withdrawal. Use the [delivery check](delivery.md) when verifying files selected for an actual handoff.
