# Withdraw a release

Use this workflow when new evidence changes an operator's decision to release an approved artifact. It adds one terminal event to the local case journal. The original review, artifact, report and closure stay available for audit. The effective decision becomes `withdrawn`. For an artifact error, [review the corrected draft](replacement.md) in a new case bound to this withdrawal.

## Record the decision

Retrieve the audit tip retained at closure, then confirm the case, artifact ID and report ID.

```sh
node scripts/case.mjs status --case "$case_dir" --expect-tip "$closure_tip"
```

Keep a private record of the operator's authority and the evidence that led to withdrawal. The reason codes are `artifact-error`, `review-error` and `authorization-change`.

Prepare the decision from those two records and the retained closure tip. Choose a new private filename for the output.

```sh
node scripts/case.mjs withdraw-template --case "$case_dir" --expect-tip "$closure_tip" \
  --operator-record authority.pdf --evidence-record findings.txt --reason-code artifact-error > decision.json
```

Check the command succeeded. It hashes the exact bytes of each nonempty regular file up to 5 MiB and fills in the release fingerprints. It prints only the decision fields. The release stays in effect until you submit the decision. Confirm the records, authority and reason before submission.

For larger records, hash each file separately with a trusted tool such as `sha256sum` and prepare the same JSON by hand.

```json
{
  "closureTip": "<audit tip retained at release>",
  "reportId": "<released report fingerprint>",
  "artifactId": "<released artifact fingerprint>",
  "reasonCode": "artifact-error",
  "operatorRef": "<SHA-256 of the operator record>",
  "evidenceRef": "<SHA-256 of the supporting evidence>"
}
```

```sh
node scripts/case.mjs withdraw --case "$case_dir" --expect-tip "$closure_tip" --file decision.json
```

Retain the returned tip independently. Only a released case accepts a withdrawal. A held case, a stale closure, an unrelated artifact or a different report is rejected. The ordinary journal capacity reserves space for one terminal event even when the release used the last ordinary slot. Retrying the identical decision against the current case leaves the tip unchanged.

`status` and `ledger` report the effective decision. `inspect` retains the original closure and includes the withdrawal. `preview` and `assess` return the original report with the withdrawal tip and exit 2. In a current comparison, a withdrawn decision counts as adverse even if both cases were withdrawn.

## Update a restored copy

An operator holding a pre-withdrawal backup needs just the notice and its independently trusted tip to reproduce the terminal event. Export the notice outside the journal. Choose a new destination for the redirected output.

```sh
node scripts/case.mjs withdrawal-notice --case "$case_dir" --expect-tip "$withdrawal_tip" > withdrawal.json
node scripts/case.mjs restore --case "$restored" --file case-before-withdrawal.json --expect-tip "$closure_tip"
node scripts/case.mjs apply-withdrawal --case "$restored" --file withdrawal.json --expect-withdrawal "$withdrawal_tip"
node scripts/case.mjs audit --case "$restored" --expect-tip "$withdrawal_tip"
```

The notice carries the original event sequence, timestamp, reason code and fingerprints. It omits the draft, reader notes, operator name, evidence contents and file paths. It exports as data. Verify the withdrawal tip from the authorized operator through a separate trusted channel. The hash binds the event bytes; the operator and evidence references identify locally held records. Their contents and the operator's authority need independent verification.

A valid notice applies only to its original release. An identical retry reproduces its tip. An altered notice, another lineage, a conflicting terminal event or a wrong pin fails before a new event is written. A full backup taken after withdrawal restores the same effective decision directly.

## Check an existing delivery

Against the current journal, a manifest pinned at the old release returns `source-tip-mismatch`. A manifest updated to the withdrawal tip returns `source-withdrawn`. Both exit 2 for delivery check, pack and verify. A blocked member stops the whole package. Existing archives keep their original bytes.

For a historical audit, the pre-withdrawal backup, original manifest and retained pins can still reproduce a previously prepared archive. An offline copy only knows about events it has received. Before authorizing another handoff, obtain the current trusted case tip and apply any missing withdrawal. Coordinate packing and withdrawals when operators share a case directory. The CLI sends no notices and makes no claim about copies already delivered.

Use version 2.7 or newer to read a case containing a withdrawal. Earlier journals, backups and package pins keep their original meaning.
