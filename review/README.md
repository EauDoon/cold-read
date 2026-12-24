# Local review workbench

The workbench is a dependency-free Node 18+ tool for LITE and FULL reviews of UTF-8 text. Start with the [example rubric](rubric.json). Work in a private directory; packets and full reports may quote sensitive material.

## Prepare

Before drafting, write three to six checks a reader can pass or fail, mark numeric checks, and freeze the rubric. Keep the frozen file somewhere your workflow records when it was saved. A fingerprint detects differing rubric content; it does not prove when the rubric was written.

```bash
node scripts/review.mjs freeze --rubric review/rubric.json > frozen.json
```

Keep the output of `freeze` intact. The source rubric can be up to 5 MiB. Commands that read `--frozen` allow an extra 4 KiB for the fingerprint, defaults and formatting. The combined rule text still has a 5 MiB limit.

Once the artifact exists, route one packet at a time to a fresh reader. For a non-brief lens, the only payload fields are artifact, lens, and rubric. For the brief lens, provide `--lens brief --request request.txt`; that packet contains the exact request and artifact and no rubric or author notes. Never give any reader the coordinator's previous findings. LITE routes a single `all` lens.

```bash
node scripts/review.mjs packet --frozen frozen.json --artifact draft.md --round 1 --lens evidence > evidence-packet.json
node scripts/review.mjs template --frozen frozen.json --artifact draft.md --round 1 --lens evidence > evidence-receipt.json
```

Reader packets and coordinator receipt templates are intentionally separate. Ask the reviewer for PASS, FAIL, or UNCHECKED per criterion (or one overall brief finding for the brief lens), then fill the template. When generating a brief receipt template, pass the same `--request request.txt` as for the brief packet. Set a fresh opaque `reader` ID, keep the IDs and exact artifact bytes unchanged, supply the verbatim artifact `quote` for each FAIL, and record a `note` for every FAIL, UNCHECKED, and numeric finding. Keep each completed receipt file for assessment. Missing receipts remain visible in the verdict.

If a criterion rests on a source, hand that source to every reader who scores it. The packet does not carry it, and a reader who cannot open it should return UNCHECKED.

### Send a reader one message

The JSON packet holds the inputs and no instructions. To brief a person or a fresh LLM session, add `--prompt` to `packet`. The output is one plain text message with the reader instructions from the skill, the assigned lens, the criteria or the brief questions, the reply format and the exact artifact between marked lines. It adds no fingerprint of your rubric, no reader ID and no earlier finding.

```bash
node scripts/review.mjs packet --frozen frozen.json --artifact draft.md --round 1 --lens evidence --prompt > evidence-prompt.txt
```

Inspect the message, then paste it into a session you choose. The reader answers with a JSON array. Save that answer as it is, with or without a code fence around it, and let `template` fill the receipt.

```bash
node scripts/review.mjs template --frozen frozen.json --artifact draft.md --round 1 --lens evidence \
  --reply evidence-reply.json --reader ReaderA > evidence-receipt.json
```

The command checks the reply before it prints a receipt. A missing criterion, an altered quote or a missing note exits 1 and names the finding. Ask the reader to repair it. Do not rewrite the finding yourself.

### Record something the draft leaves out

The brief reader compares the draft with the request, so a requested item can be absent. Quote the whole line of the request that asked for it, and name the absent item in the note. The failure blocks like any other. The report marks it `quotedFrom: "request"` when the quoted words occur only in the request, so a short phrase that the draft also uses stays unmarked. Other lenses quote the draft only. For a criterion that needs something to be present, quote the line where it belongs.

A brief FAIL means the request asked for the item in words and it is absent, or the draft answers a different question. Record any other point as a PASS with the point in `note`. The full report repeats it as `briefNote`, so you can list it as an open decision. It never changes the verdict, and the ledger omits it.

Reports and receipts that use `quotedFrom` or `briefNote` need this version of the CLI or newer.

## Pin the draft before handoff

When the draft is ready, record its identity together with the frozen rubric. Keep the returned `inputsId` in your review log before handing the work to another operator.

```bash
node scripts/review.mjs pin-inputs --frozen frozen.json --artifact draft.md
```

At handoff, copy the saved 64-character `inputsId` into `INPUTS_ID`. Use the same pin for each lens and for the closing assessment of this draft.

```bash
node scripts/review.mjs packet --frozen frozen.json --artifact draft.md --round 1 --lens evidence --expect-inputs "$INPUTS_ID"
node scripts/review.mjs template --frozen frozen.json --artifact draft.md --round 1 --lens evidence --expect-inputs "$INPUTS_ID"
```

`assess` accepts the same option. A mismatched or invalid pin exits 1 before any packet, template or report is printed. Matching inputs produce the usual output, including the usual assessment verdict and exit code. After an intentional revision, inspect the new draft and retain a new pin.

In `cold-read.inputs/v1`, `artifactId` is SHA-256 of the draft's UTF-8 bytes, including a leading byte-order mark, line endings and final newline. `rubricId` is the validated frozen rubric fingerprint, so formatting the frozen JSON preserves it. `inputsId` is SHA-256 of the UTF-8 encoding of the compact JSON array `["cold-read.inputs/v1",rubricId,artifactId]`, using the two lowercase hexadecimal digests as strings. The pin covers those two inputs. Round, lens, reader identity and original request retain their existing checks. Keep fingerprints private when the source text is easy to guess.

## Retain the original brief

A rubric criterion named `brief` and the brief reader’s overall finding are separate checks. If that criterion is numeric, the rubric readers still need calculation notes and paid arithmetic still needs an operator recompute. An unchecked overall brief adds a note when every other check passes.

For a review with a brief lens, record the request as soon as the coordinator accepts it. Run the following command before the draft exists and keep its `briefId` in the review log. It is SHA-256 of the exact UTF-8 request, including the byte-order mark, line endings and final newline when present.

```bash
node scripts/review.mjs pin-brief --request request.txt
```

At handoff, copy that saved digest into `BRIEF_ID`. Retain the draft pin separately as described above.

```bash
node scripts/review.mjs packet --frozen frozen.json --artifact draft.md --round 1 --lens brief --request request.txt --expect-brief "$BRIEF_ID" --expect-inputs "$INPUTS_ID"
```

Pass the same `--request` and `--expect-brief` pair when preparing the brief receipt template and when assessing the review. A missing or changed request exits 1 before output. Other lenses receive only their usual packet. A revised draft needs a fresh draft pin while the original request keeps its brief pin across rounds.

## Check incoming receipts

To see which readers still owe a response without opening their findings, check the files received so far. Include the original request when the brief lens is routed, even if that receipt is missing.

```bash
node scripts/review.mjs check-receipts --frozen frozen.json --artifact draft.md --round 1 \
  --request request.txt --receipt evidence.json --receipt brief.json
```

The output lists `received` and `missing` lenses. With the example rubric, only consistency is missing. Omit the receipt options to see the starting list or use `--receipts receipts.json` for an array. Supply at most as many receipts as routed lenses. Each run checks only the current inputs and saves nothing.

Exit 0 means the supplied receipts are valid. Even with `complete` true, a reader could have reported a failure. Run `assess` with the full evidence to get a verdict. The check shows no verdict, reader IDs, notes or quotes. It accepts the same draft and brief pins as assessment. For round two, supply `--round 2 --prior report.json` and the revised draft.

After checking the shared inputs, the command reports the first error for each invalid receipt by position and exits 1 without a progress report. Fix the affected files and check the set again. A malformed array file must be repaired before its entries can be checked.

### Keep the checked receipts through assessment

If another operator will assess the review, add `--pin-receipts` to the blind check. Keep the returned `receiptsId` privately and give it to the operator separately. For a complete receipt array, the handoff looks like this.

```sh
node scripts/review.mjs check-receipts --frozen frozen.json --artifact draft.md --round 1 \
  --request request.txt --receipts receipts.json --pin-receipts
node scripts/review.mjs assess --frozen frozen.json --artifact draft.md --round 1 \
  --request request.txt --receipts receipts.json --expect-receipts "$RECEIPTS_ID" --numeric-evidence numeric.json
```

The ID covers the rubric, draft, brief if routed, round, reader labels and findings. It also works with separate receipt files. Reordering files, findings or JSON fields keeps the ID. A changed note, corrected reading, missing file or additional receipt stops `assess` or `check-receipts` with exit 1 and no report. Check the revised set and retain a new ID after confirming a change.

The ID can describe an incomplete set. Check `complete` separately. Keep the prior report and operator calculations separately too, since the receipt ID covers neither.

## Close and record

To prepare the operator's calculation file, use the draft and frozen rubric from handoff. Choose a new output filename for each revision. Omit `--expect-inputs` if you did not retain a draft pin.

```bash
node scripts/review.mjs numeric-template --frozen frozen.json --artifact draft.md --expect-inputs "$INPUTS_ID" > numeric.json
```

The array has one row per numeric criterion in rubric order, or no rows if none are numeric. Each row carries the criterion ID and the exact draft fingerprint. Keep both fields. Run the independent recompute outside this tool, then add a non-identifying `executionId` and a `note` naming the evidence. Fill in the decision for each checked row. Remove any row you did not check so the assessment records the missing recompute. A blank row cannot count as evidence.

The tool never executes reader-provided scripts, authenticates readers, or adjudicates whether a quote supports a claim.

If a calculation record is invalid, `assess` identifies its position in the `--numeric-evidence` array, counting from 1 in file order. A repeated criterion names both rows. Correct the input and rerun with the full array. An invalid record exits 1 without a verdict.

Set `matchesArtifact` to `true` or `false` in each new calculation record. For example, if two line items add to 299 and the draft shows 300, record `false` and explain the difference in the note. The assessment exits 2 with a BLOCKED verdict even if every reader passed. The full report includes the open calculation under `numericDisputes`. The compact ledger gives its count.

```bash
node scripts/review.mjs assess --frozen frozen.json --artifact draft.md --round 1 \
  --receipt evidence-receipt.json --receipt consistency-receipt.json --receipt brief-receipt.json \
  --numeric-evidence numeric.json --request request.txt > report.json
```

Omit `--request` when the rubric does not route the brief lens. Otherwise, its hash binds the brief receipt and any subsequent round to the original request. Preserve the supplied receipts and numeric records in your private audit store; the assessment is a verdict summary, not a substitute for that evidence.

Use one `--receipt` per completed file, in any order. For an existing JSON array of receipts, use `--receipts receipts.json`. Both input forms apply the same checks and produce the same report for the same receipts.

If a receipt fails validation, count from 1 in the supplied file list or JSON array. For example, `receipt 3: duplicate receipt lens with receipt 1` points to the third and first inputs, regardless of rubric order. Correct the affected input and rerun the full assessment.

Exit 1 means invalid input, exit 2 means BLOCKED, and exit 0 means CLEAN or PASS WITH NOTES. Add `--require-clean` to return exit 2 for PASS WITH NOTES too. Check the verdict before any delivery. A single quoted failure blocks; a missing numeric recompute also blocks paid arithmetic, in LITE and in FULL. For other work it remains explicitly unchecked.

For FULL round two, rerun against changed artifact bytes with `--round 2 --prior report.json`, different reader IDs, and a fresh recompute. The full report shows newly failing lens/criterion pairs and fixes only when the new receipt explicitly passes them. A previously failed check remains blocking if the new reader did not pass it or is missing. Hand out a packet for every lens in the frozen rubric. The skill asks for two readers in round two, but this tool reports each lens without a receipt as unchecked. The workflow accepts no third round. The v2 format adds brief binding and does not accept earlier workbench receipts or verdicts; regenerate the templates and assess again against the preserved originals. DELTA eligibility, independence, the correctness of recomputes, out-of-band decisions and whether only necessary revisions were made still need human judgment.

Save the full first-round output intact for `--prior`. Its limit is 35 MiB plus 64 KiB for report fields and formatting, enough to carry findings from up to six separate receipts and the numeric evidence file. Each individual receipt, receipt array, numeric evidence file and draft keeps its 5 MiB limit.

A completed FULL first round with a numeric discrepancy can also start round two. Recalculate each disputed criterion on the revised text, give it a fresh execution ID, and set `matchesArtifact` explicitly. A matching result clears that dispute. A missing, unflagged or mismatched result keeps it open. Existing calculation files without the flag still work for the original workflow. Use this version of the CLI when continuing a report that contains `numericDisputes`.

When a FULL first round has a quoted failure or a calculation dispute, the report records the criterion and execution ID of each submitted calculation. Give every calculation on the revised draft a fresh execution ID, even if only a date or wording changed and the total previously matched. Reusing any recorded first-round ID exits 1 before a verdict is printed. The final report lists cleared criteria in `resolvedCalculations` with their original artifact and run IDs and their replacement run IDs. The compact ledger gives only the number cleared.

Older reports can continue directly when no calculations were recorded or their disputes account for every recorded calculation. If the CLI asks for the missing run history, reassess the first round with the original draft, receipts and numeric evidence using this version. Supply that regenerated report as `--prior` for the revised draft.

Add `--ledger` to emit only the format, fingerprints, tier, round, verdict, and counts. A ledger record omits artifact text, requests, notes, quotes, and reader IDs. Treat artifact fingerprints as sensitive if their source text is easy to guess. This output is a record to save in your approved audit store, not an automatic write to it.
