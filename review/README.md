# Local review workbench

The workbench is a dependency-free Node 18+ tool for LITE and FULL reviews of UTF-8 text. Start with the [example rubric](rubric.json). Work in a private directory; packets and full reports may quote sensitive material.

## Prepare

Before drafting, write three to six checks a reader can pass or fail, mark numeric checks, and freeze the rubric. Keep the frozen file somewhere your workflow records when it was saved. A fingerprint detects differing rubric content; it does not prove when the rubric was written.

```bash
node scripts/review.mjs freeze --rubric review/rubric.json > frozen.json
```

Once the artifact exists, route one packet at a time to a fresh reader. For a non-brief lens, the only payload fields are artifact, lens, and rubric. For the brief lens, provide `--lens brief --request request.txt`; that packet contains the exact request and artifact and no rubric or author notes. Never give any reader the coordinator's previous findings. LITE routes a single `all` lens.

```bash
node scripts/review.mjs packet --frozen frozen.json --artifact draft.md --round 1 --lens evidence > evidence-packet.json
node scripts/review.mjs template --frozen frozen.json --artifact draft.md --round 1 --lens evidence > evidence-receipt.json
```

Reader packets and coordinator receipt templates are intentionally separate. Ask the reviewer for PASS, FAIL, or UNCHECKED per criterion (or one overall brief finding for the brief lens), then fill the template. When generating a brief receipt template, pass the same `--request request.txt` as for the brief packet. Set a fresh opaque `reader` ID, keep the IDs and exact artifact bytes unchanged, supply the verbatim artifact `quote` for each FAIL, and record a `note` for every FAIL, UNCHECKED, and numeric finding. Put the completed receipt objects into one array in `receipts.json`; absent readers cannot produce a CLEAN verdict.

## Close and record

For numeric criteria, the operator runs the independent recompute outside this tool. Then record one entry per checked criterion in `numeric.json`: `criterion`, the current `artifactId` from the receipt template, a non-identifying `executionId`, and a `note` naming the evidence. The tool never executes reader-provided scripts, authenticates readers, or adjudicates whether a quote supports a claim.

```bash
node scripts/review.mjs assess --frozen frozen.json --artifact draft.md --round 1 --receipts receipts.json --numeric-evidence numeric.json --request request.txt > report.json
```

Omit `--request` when the rubric does not route the brief lens. Otherwise, its hash binds the brief receipt and any subsequent round to the original request. Preserve the supplied receipts and numeric records in your private audit store; the assessment is a verdict summary, not a substitute for that evidence.

Exit 1 means invalid input, exit 2 means BLOCKED, and exit 0 means CLEAN or PASS WITH NOTES. Add `--require-clean` to return exit 2 for PASS WITH NOTES too. Check the verdict before any delivery. A single quoted failure blocks; a missing numeric recompute also blocks paid arithmetic. For other work it remains explicitly unchecked.

For FULL round two, rerun against changed artifact bytes with `--round 2 --prior report.json`, different reader IDs, and a fresh recompute. The full report shows newly failing lens/criterion pairs and fixes only when the new receipt explicitly passes them. A previously failed check remains blocking if the new reader did not pass it or is missing. The workflow accepts no third round. The v2 format adds brief binding and does not accept earlier workbench receipts or verdicts; regenerate the templates and assess again against the preserved originals. DELTA eligibility, independence, the correctness of recomputes, out-of-band decisions and whether only necessary revisions were made still need human judgment.

Add `--ledger` to emit only the format, fingerprints, tier, round, verdict, and counts. A ledger record omits artifact text, requests, notes, quotes, and reader IDs. Treat artifact fingerprints as sensitive if their source text is easy to guess. This output is a record to save in your approved audit store, not an automatic write to it.
