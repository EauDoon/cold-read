# Recover a damaged case

Use this when every available copy of a case journal is incomplete, but different copies may still hold each other's missing events. Recovery reads the operator's local copies and creates a standard, private case backup. Preserve the originals throughout. If you already have a verified full backup, use the ordinary [case restore](cases.md) workflow.

## Retain a checkpoint while the case is healthy

```sh
node scripts/recovery.mjs checkpoint --case "$case_dir"
```

Save the genesis digest, current tip, event count and backup SHA-256 independently of the journal copies. Record a new checkpoint after important changes, especially a release or withdrawal. For older journals, the first digest in the retained case history supplies the genesis. The retained audit result supplies the tip and event count.

## Transfer only the events added since an earlier backup

An operator who already holds an older case backup can receive the later events without receiving the earlier artifact and review entries again. On the sending machine, make an ordinary backup of the later journal and retain its SHA-256. Use the earlier backup held by the recipient or its retained checkpoint as described below. Both backups must belong to one case, with the earlier events intact.

```sh
node scripts/recovery.mjs delta --base earlier.backup --expect-base "$EARLIER_SHA" \
  --target later.backup --expect-target "$LATER_SHA" --out update.json
```

If only the recipient still has the earlier standard backup, use its independently retained event count and backup SHA-256. For example, to send changes since event six, run

```sh
node scripts/recovery.mjs delta --base-events 6 --expect-base "$EARLIER_SHA" \
  --target later.backup --expect-target "$LATER_SHA" --out update.json
```

The sender reconstructs that earlier snapshot in memory and checks the exact backup digest before writing the update. A wrong count, a different history or a backup with nonstandard formatting fails the comparison. Use the original `--base` file for a nonstandard backup. The recipient still needs their original file for `advance`.

Transfer the update privately. Give the recipient the approved later backup digest and update digest through a trusted channel. Later events may themselves contain private artifact or review content. On the receiving machine, use a fresh backup filename outside case directories.

```sh
node scripts/recovery.mjs advance --base earlier.backup --expect-base "$EARLIER_SHA" \
  --delta update.json --expect-delta "$UPDATE_SHA" --expect-target "$LATER_SHA" --out recovered.backup
node scripts/case.mjs restore --case new-case --file recovered.backup --expect-tip "$LATER_TIP"
```

The sender checks the complete common prefix and exports only events after it. The recipient replays every case transition and recreates the standard backup bytes before writing. The earlier backup is preserved. Identical tips, divergent histories and missing suffix events fail. A later withdrawal is carried like every other event. This recreates the accepted target snapshot. An offline operator still needs independent information to learn of subsequent decisions.

## Catch up across multiple transfers

To find a gap before writing a backup, check the files that arrived and their retained digests.

```sh
node scripts/recovery.mjs plan-updates --base earlier.backup --expect-base "$EARLIER_SHA" \
  --expect-target "$FINAL_SHA" last-update.json "$LAST_SHA" first-update.json "$FIRST_SHA"
```

The command writes no files. `verifiedThrough` identifies the last backup the recipient could reconstruct. `applied` lists update digests in replay order. If the first file you supplied requires a backup through event six and replay reached only event three, use the reported event count and backup ID to request an update from that checkpoint. The sender can use `delta --base-events` above. Confirm the intended continuation with the sender before using it.

* `ready` exits 0. Every supplied update replayed through the target.
* `incomplete` exits 2. The target is still out of reach. Each `pending` entry gives the file's position in the input pairs, counting from one, and the endpoints it claims. The file digest was checked but its events have yet to replay. A disconnected file could belong to a different history.
* `extra` exits 2. Replay reached the selected target with files left over. Check for a newer decision, including a withdrawal, before choosing a target.

Invalid inputs, competing continuations and failed replay exit 1 without a plan. When the plan is ready, use the same files and digests with `catch-up`, which repeats the checks.

When several update files arrive between backups, supply their paths and separately retained update digests in any order. Choose the exact intended final backup digest.

```sh
node scripts/recovery.mjs catch-up --base earlier.backup --expect-base "$EARLIER_SHA" \
  --expect-target "$FINAL_SHA" --out recovered.backup \
  second-update.json "$SECOND_SHA" first-update.json "$FIRST_SHA"
```

The operator receives the digest of each applied update in journal order. Every update must belong to one continuous route from the retained base to the final target. Each intermediate backup digest and case transition is verified in memory. Missing links, competing continuations, duplicate transfers, and supplied events beyond the target prevent output. On refusal, retain the original inputs and obtain the correct updates and pins. The resulting backup works with the ordinary restore command. The limit is 16 update files and the standard journal byte allowance plus framing overhead across all updates. The recipient cannot discover decisions absent from its inputs.

## Inspect the surviving events

Select two to six private, stationary copies of the same journal. Use physical directory paths, normal journal filenames and regular files. Work from read-only snapshots when other operators may be editing the originals.

```sh
node scripts/recovery.mjs scan \
  --replica "$copy_a" --replica "$copy_b" \
  --genesis "$genesis" --tip "$tip" --events "$count"
```

The report identifies the available, missing and damaged copies by event number and argument position, starting at 1. For example, if event 2 exists only in copy 2 and event 4 exists only in copy 1, both can contribute to the same recovery. A file with an unverifiable checksum or unreadable JSON can be bypassed when another copy supplies the original event. Scan returns `recoverable` and a plan fingerprint only after it verifies both retained pins, every event link, and the original lifecycle rules. The plan also binds the observed replica bytes, including damaged bytes. Relocating the snapshots or reversing their argument order preserves that fingerprint.

A blocked scan exits 2. `no-valid-copy` identifies an event to seek in another snapshot. `conflicting-events` means checksum-valid copies disagree. `ambiguous-encoding` means a checksum-valid record has different serialization from the journal writer, including a moved digest field. `misnumbered`, `pin-mismatch` and `invalid-journal` identify sequence, checkpoint or lifecycle problems. A `later-events` issue means a copy extends beyond the supplied count. Obtain current trusted pins and check for later decisions before proceeding. Recovery never votes among conflicts, invents missing events or truncates a visible withdrawal. Invalid paths, unsafe file types, oversized inputs and other usage errors exit 1.

## Assemble and restore

Retain the successful plan fingerprint. Use a new backup filename in a separate private directory. The backup carries the complete private case contents.

```sh
node scripts/recovery.mjs assemble \
  --replica "$copy_a" --replica "$copy_b" \
  --genesis "$genesis" --tip "$tip" --events "$count" \
  --expect-plan "$plan_id" --expect-backup "$backup_sha256" --out "$new_backup"

node scripts/case.mjs restore --case "$new_case" --file "$new_backup" --expect-tip "$tip"
node scripts/case.mjs audit --case "$new_case" --expect-tip "$tip"
```

Use `--expect-backup` when the original checkpoint or separate backup record includes the backup SHA-256. Assembly repeats the scan, checks the retained plan, rechecks the sources before publication and exclusively creates the backup. A changed plan, changed source or existing destination stops publication. Compare the returned backup SHA-256 with `sha256sum` if desired.

Resume an open case through the normal case CLI. For a sealed case, verify its original ledger, withdrawal or [replacement proof](replacement.md) from the recovered journal. This works with existing case formats, including the terminal withdrawal at event 257. The recovery CLI uses the standard case size limits.

An independently retained checkpoint identifies one historical snapshot. A disconnected set of replicas can lack a later event. Confirm current authority separately before making a new delivery. The report omits directory names, case text, labels and notes. Keep checkpoints and reports with the operator's audit records.
