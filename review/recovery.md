# Recover a damaged case

Use this when every available copy of a case journal is incomplete, but different copies may still hold each other's missing events. Recovery reads the operator's local copies and creates a standard, private case backup. Preserve the originals throughout. If you already have a verified full backup, use the ordinary [case restore](cases.md) workflow.

## Retain a checkpoint while the case is healthy

```sh
node scripts/recovery.mjs checkpoint --case "$case_dir"
```

Save the genesis digest, current tip, event count and backup SHA-256 independently of the journal copies. Record a new checkpoint after important changes, especially a release or withdrawal. For older journals, the first digest in the retained case history supplies the genesis. The retained audit result supplies the tip and event count.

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
