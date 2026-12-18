# Prepare an approved delivery

A release decision records the version the operator approved. Before handing over a folder, compare every outgoing file with its approved version. The delivery CLI works offline and takes case journals produced by version 2.0 and later. It reads the journals without writing new events.

## Map the handoff

Put the files intended for delivery in one flat folder. Put the source case directories under a separate case root. Each entry in a local manifest names the approved journal and the outgoing filename. Take the final audit tip from the record retained at closure and keep the manifest private.

```json
{
  "format": "cold-read.delivery/1",
  "entries": [
    { "case": "memo", "name": "memo.md", "tip": "<64 lowercase hex digits retained at closure>" },
    { "case": "summary", "name": "summary.txt", "tip": "<second retained audit tip>" }
  ]
}
```

Case directory names and filenames start with an ASCII letter or digit and may contain letters, digits, dots, underscores and hyphens. The limit is 100 characters. Trailing dots, device names, case-insensitive filename collisions, repeated case lineages, nested files and symlinks are rejected. Use ordinary directories and regular files. There may be 1 to 32 artifacts totaling at most 32 MiB. Case artifacts use the UTF-8 bytes that the case approved, including any byte-order mark and line endings.

## Check the candidate files

```sh
node scripts/delivery.mjs check --manifest manifest.json --cases cases --files outbox
```

A ready result includes a plan fingerprint. Save it independently before packing. A blocked result exits with status 2 and gives a status for each manifest slot, numbered from 1, and a count of unexpected directory entries. A missing, changed or unreadable file blocks the entire delivery. A stale tip, invalid journal, open case, case closed on hold or withdrawn release also blocks it. See [withdraw a release](withdrawal.md) if a defect surfaces after closure. The CLI counts every unexpected entry, including hidden files and subdirectories. It reads only the candidate files named in the manifest.

Correct the candidate or select the intended approved case and rerun the check. If a different artifact is required, review it through the case workflow. Changing a case tip in the manifest requires independent confirmation of that closure. Preserve the original plan when comparing replacements.

## Pack and verify

```sh
node scripts/delivery.mjs pack --manifest manifest.json --cases cases --files outbox \
  --expect-plan "$approved_plan" --out approved.tar

node scripts/delivery.mjs verify --manifest manifest.json --cases cases \
  --archive approved.tar --expect-plan "$approved_plan" --expect-archive "$archive_sha256"
```

Pack checks the folder again and replays each source immediately before publishing a new file atomically. Serialize local withdrawals with packing if multiple operators share a case store. Choose a destination outside the outbox and case journals. An existing destination is preserved. Save the returned archive SHA-256 independently. The standard ustar file contains the approved filenames and verified artifact bytes, with fixed metadata and ASCII filename order. The archive itself contains the private draft text; handle it according to its intended audience. CLI receipts include slot numbers, counts and digests. They omit filenames, reader identities, notes and artifact contents.

Verify replays the sealed journals, reconstructs the exact expected archive, and checks both retained fingerprints. It works with the archive and source cases alone, without extracting archive members or opening the outbox. A malformed input, unsafe destination, mismatched plan or failed archive check exits with status 1. A source that cannot qualify returns the blocked result and exits with status 2.

## Check the extracted files as a recipient

With the CLI checkout, the extracted folder and the archive SHA-256 retained separately from the sender, you can check your copy without the original archive, manifest or case journals.

```sh
node scripts/delivery.mjs received --files extracted --expect-archive "$archive_sha256"
```

The command recreates the delivery archive in memory and compares its digest. It writes nothing. A match returns `matched` and the file count. A different name, missing file, extra delivery file or changed byte returns `different` and exit 2. Invalid input, including unsupported names or files outside the delivery limits, exits 1. Keep extracted files in one folder without unrelated entries.

The comparison covers the names and exact bytes from this CLI’s deterministic archive. Local file dates and permissions do not affect it. Check with the operator for current release status and any later withdrawal.

## Recover and inspect independently

Restore each case backup into a new case directory with the audit tip retained at closure. Update the manifest's local case directory names as necessary. With the same outgoing names, sealed cases and bytes, a changed manifest order or a restored case directory reproduces the plan and archive exactly. The original `pack` command also needs a matching outgoing directory. An independent tar reader can list the regular members and hash their contents. For example, run `tar -tf approved.tar` and `sha256sum approved.tar` locally.

### Rebuild a lost archive

If the original archive and outbox are both gone, restore the cases and confirm there are no later withdrawals before rebuilding. Use the plan ID and archive SHA-256 retained from the original delivery.

```sh
node scripts/delivery.mjs rebuild --manifest manifest.json --cases cases \
  --expect-plan "$approved_plan" --expect-archive "$archive_sha256" --out recovered.tar
```

The command reconstructs the archive from the approved artifacts. Both pins must match before a new file is written. An existing destination stays intact. A changed or withdrawn source blocks recovery. An offline copy cannot reveal a later withdrawal it has never received. Keep the recovered file private. To prepare a new delivery, use `check` and `pack` with the actual outgoing files.

The operator determines which cases belong in the manifest and who may receive the archive. The result proves the selected sealed versions match the package under the supplied pins. It does not identify the reviewer, judge the artifact's factual accuracy, or record delivery to a recipient. Keep the case store, outbox and destination under local operator control while packing.
