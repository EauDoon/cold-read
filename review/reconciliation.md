# Reconcile independent closed reviews

Two operators can finish reviews of the same draft and reach different decisions. Use the offline reconciliation CLI to compare the evidence they actually recorded. It reads two closed case journals. It writes a comparison packet or an adjudication record to a new file outside the journals. It performs no delivery or network operation.

## Prepare the handoff

Keep both journals in private storage. Obtain each closure's audit tip through the trusted handoff used for that case. Confirm which source is left and which is right. A copy of the same case, including a restored backup, cannot serve as the independent second source. Use `node scripts/case.mjs audit --case DIR --expect-tip SHA` to check a local journal against its separately retained tip.

```sh
node scripts/reconcile.mjs prepare \
  --left "$left_case" --left-tip "$left_tip" \
  --right "$right_case" --right-tip "$right_tip" \
  --out "$work/comparison.json"
```

Keep the returned `packetId` separately. Provide the recipient with the packet and its expected ID through your chosen channels. A recipient can draft a worksheet with only these two inputs.

The packet includes source lineage, audit, artifact, rubric, brief and assessment fingerprints. The case journal tip commits to the accepted receipts, evidence, corrections and operator decision. Treat the fingerprints as sensitive if a draft is predictable. Source paths, reader identities, artifact text, custom criterion names, notes, numerical results and failure quotes stay in the original cases.

## Read the comparison

| Status | Operator action |
| --- | --- |
| `not-comparable` | Read the reason codes. Check the source selection and request a comparable independent review if needed. The packet has zero comparison rows. |
| `needs-review` | Inspect the flagged rows against the retained evidence and document a disposition for each. |
| `aligned` | All included rows have matching, complete outcomes and both source decisions permit release. The operator can record a reviewed comparison with an empty item list. |

Comparison requires the same exact artifact, frozen rubric, routed brief and final round. Two second rounds also need the same starting artifact, first-round failed checks and quotes, and disputed numeric criteria and result strings. A brief can only be compared when the cases actually recorded it. A shared originating journal event or any shared reader label, including in an earlier round, makes the pair ineligible. Labels are compared case-insensitively. The operator verifies real-world identities, independence and evidence quality separately.

A row such as `evidence.2` refers to the second criterion in the frozen rubric for the evidence lens. `brief.1` covers the reader's brief assessment. `numeric.2` compares the operator computations for the second criterion. Use `case.mjs inspect` on each original case to investigate. Different outcome codes, missing checks, adverse findings, different failure quotes and distinct numeric result strings are flagged separately. Different numeric formatting can therefore require a look even when values are equivalent. PASS notes and calculation methods are not compared for semantic equivalence. `assessment` and `decision` capture the source verdicts and operator closures.

## Record an adjudication

```sh
node scripts/reconcile.mjs worksheet \
  --packet "$work/comparison.json" --expect-id "$packet_id" > "$work/decision.json"
```

Set `operatorRef` to the SHA-256 fingerprint of a separately retained operator attestation. For each flagged row, choose `use-left`, `use-right`, or `independent-check` and set `evidenceRef` to the SHA-256 fingerprint of the supporting evidence. Keep identifying notes and supporting material in your private records. A fingerprint lets someone compare retained bytes later. It does not authenticate their author. If an item needs further investigation, use `defer` with a null evidence reference and keep the disposition at `hold`. Use `reviewed` after all rows have evidence-backed dispositions. The comparison decision leaves each original case's release or hold decision intact.

```sh
node scripts/reconcile.mjs resolve \
  --left "$left_case" --left-tip "$left_tip" \
  --right "$right_case" --right-tip "$right_tip" \
  --packet "$work/comparison.json" --expect-id "$packet_id" \
  --decision "$work/decision.json" --out "$work/resolution.json"
```

Record the returned `resolutionId` separately. The resolver rebuilds the comparison before accepting the worksheet. A stale or swapped source, edited packet, missing item or duplicate item fails. Free-form fields are rejected. A later operator can write a new resolution to a fresh file and keep both fingerprints. Each records an adjudication of the specific pinned packet.

## Verify or recover

Restore a missing source with the case backup command and the original independently retained tip. Directory paths may change. Keep the left and right source assignments unchanged. Recreate a lost packet with `prepare` and compare its ID to the retained `packetId`. To recover a lost resolution, use the retained worksheet as well as the same packet and journals. The same inputs produce the same resolution ID. A digest by itself cannot recover lost evidence.

```sh
node scripts/reconcile.mjs verify \
  --left "$left_case" --left-tip "$left_tip" \
  --right "$right_case" --right-tip "$right_tip" \
  --file "$work/resolution.json" --expect-id "$resolution_id"
```

Verification also accepts a comparison packet with its expected packet ID. It replays the local cases and compares the complete output. Source journals and adjudication evidence should remain separately backed up. Exit 2 from `prepare` means the written packet records an ineligible pair. Exit 1 reports a failed command, including a stale pin or an existing destination. A successful `verify` means the exported material matches the supplied trusted pins and retained source journals.

## Check the evidence held by another operator

A successful resolution replay establishes that the adjudication matches both pinned case journals. An adjudication can still cite a worksheet that is missing or whose bytes have changed. A receiving operator can check the actual files by following these steps. The two source journals and the resolution from version 2.2 work directly.

1. **Request the evidence.** Obtain both audit tips and the expected resolution ID independently. From a Bash shell, set the variables as in the verification example above. Use these arguments for the rest of the check.

   ```bash
   pinned=(--left "$left_case" --left-tip "$left_tip"
           --right "$right_case" --right-tip "$right_tip"
           --file "$work/resolution.json" --expect-id "$resolution_id")
   node scripts/reconcile.mjs evidence-request "${pinned[@]}" > "$work/request.json"
   jq '.inventory' "$work/request.json" > "$work/inventory.json"
   ```

   The request lists each distinct SHA-256 reference and the rows that cite it. The `operator` entry identifies the operator attestation referenced by the resolution. A single retained file may support multiple rows. Deferred rows have no evidence reference and stay explicitly deferred. The template initially uses the digest as the filename.

2. **Select independently held files.** In the local inventory, replace each `name` with its actual filename inside a directory of your choosing. Keep the reference digest and resolution ID unchanged. If a file is unavailable, omit that inventory entry or leave its expected filename in place. Each name must be a single ordinary filename. Choose a directory of stable, regular files. Symbolic links, device files, directories and nested paths are rejected. The limits are 64 MiB per file and 256 MiB per check.

3. **Compare the bytes.** No text normalization, decompression or code execution is performed. A PDF or a spreadsheet is hashed as an opaque file.

   ```bash
   held=(--inventory "$work/inventory.json" --dir "$evidence_directory")
   node scripts/reconcile.mjs evidence-check "${pinned[@]}" "${held[@]}" --out "$work/receipt.json"
   ```

   Keep the receipt ID separately. In each observation, `ref` is the cited fingerprint and `observedRef` is the fingerprint of the actual bytes, or null if unavailable. The `uses` array identifies the affected rows. The receipt includes neither filenames nor file contents. A fingerprint can still identify a known document, including a wrong file accidentally presented as evidence.

   | Overall status | What the operator observed | Exit |
   | --- | --- | --- |
   | `matched` | Every cited file matched and every row has a recorded disposition with evidence. | 0 |
   | `challenged` | At least one held file had different bytes. Inspect each affected row. | 2 |
   | `incomplete` | At least one cited file was missing, with no observed mismatches. | 2 |
   | `deferred` | Available files matched, but the adjudication explicitly deferred one or more rows. | 2 |

   If several conditions occur together, the receipt retains every observation and deferred row. The overall status gives mismatches priority, followed by missing files and deferred rows. The source disposition remains part of the receipt. Matching files for a held adjudication do not grant a release.

4. **Recover and verify.** Keep a challenged or incomplete receipt before replacing any file. Use a fresh output path for each new check. Once the original evidence has been recovered, verify an earlier receipt against the current set of files.

   ```bash
   node scripts/reconcile.mjs evidence-verify "${pinned[@]}" "${held[@]}" \
     --receipt "$work/receipt.json" --receipt-id "$receipt_id"
   ```

   An exact replay reports `receiptVerified: true` and the original status, including exit 2 for an accurately reproduced challenge. Exit 1 means the command failed, for example because a retained ID differs, an input is unsafe or the current holdings no longer reproduce the receipt. A recovered set of identical bytes reproduces the same receipt ID even under different local filenames.

The check identifies byte equality for the files actually presented. The operator evaluates whether those files support the decision, checks the attestation's authorship through a trusted channel and retains the originals. A digest or receipt alone cannot reconstruct a missing file. Use an immutable snapshot if the entire evidence set needs an externally enforced point-in-time guarantee.

## Respond to an evidence challenge

A receiving operator may have a challenged receipt, a replacement worksheet and a new adjudication supported by that worksheet. The follow-up binds these records together without rewriting either case or decision. It also works when the original bytes were recovered and the original adjudication still applies. Use a new output path for each plan or response.

1. Retain the original resolution, its two case tips and the expected challenge receipt ID through a trusted channel. The historical receipt must record a discrepancy, missing file or deferred row. The CLI checks the receipt's structure and row attribution against the original resolution. The old receipt describes a past observation. Replaying it does not independently reobserve the old files.
2. Prepare and pin a successor resolution against the same comparison. For simple byte recovery, use the original resolution and its ID again. For a corrected adjudication, use the existing worksheet and resolve workflow. Keep each previously matched use's action and reference unchanged. Select the successor's inventory and independently held files.
3. Generate the exact statement bytes. The Bash variables below use the original resolution flags in `pinned` from the previous section. Set `challenge_id` and `successor_id` from separately retained records.

   ```bash
   follow=("${pinned[@]}" --challenge "$work/challenge.json" --challenge-id "$challenge_id"
           --successor "$work/successor.json" --successor-id "$successor_id"
           --inventory "$work/successor-inventory.json" --dir "$successor_holdings")
   node scripts/reconcile.mjs followup-plan "${follow[@]}" --out "$work/statement.json"
   ```

   Read the statement before signing. It names the original challenge and both decisions by fingerprint. For each affected use it shows the old and current actions, expected and observed file fingerprints, and the outcome. A recovered original file is `restored`, a verified change of evidence is `replaced`, and a previously deferred row with checked evidence is `completed`. Unresolved uses are `pending`. A newly missing or changed file that previously matched is a `new-exception`. Either condition keeps the statement `open`. A fully addressed challenge can still have a successor disposition of `hold`.

4. Have the responsible operator review and sign the **exact plan file bytes**, including its final newline, outside cold-read. Use an approved Ed25519 signer. Keep the public key's SHA-256 fingerprint (SPKI DER encoding) independently of the response. If the signer supplied a raw 64-byte signature, convert it to base64 text, for example with `openssl base64 -A -in statement.sig -out statement.sig.b64`. The CLI takes a PEM public key and a base64 signature. The signing key stays with the operator.

   ```bash
   signer=(--public-key "$public_key_pem" --key-id "$trusted_key_id")
   node scripts/reconcile.mjs followup-record "${follow[@]}" "${signer[@]}" \
     --signature "$work/statement.sig.b64" --out "$work/response.json"
   ```

   The CLI rebuilds the plan from the source records and the current evidence files before accepting the signature. Its `statementId` equals `sha256sum` of the exact plan file. Retain the returned `responseId` independently. If the files changed while the operator was reviewing the plan, generate a new plan and have the operator review it again.

5. Verify the response against the separately retained response ID, public-key fingerprint, source pins and successor holdings.

   ```bash
   node scripts/reconcile.mjs followup-verify "${follow[@]}" "${signer[@]}" \
     --response "$work/response.json" --response-id "$response_id"
   ```

   Exit 0 means the response records an addressed challenge. Exit 2 means the command produced or verified an open response that still needs work. Exit 1 means verification or an input failed. Preserve open responses, restore the evidence, then produce a new plan at a new path. The original receipt, standalone signed response and restored copies of both pinned journals can be retained without exposing source documents or local filenames in the response. To reproduce a response later you also need both pinned adjudications, the historical challenge receipt, the pinned public key and the successor holdings represented in its statement.

### Post-quantum follow-up responses

For new ML-DSA-65 evidence, add `--signature-suite ml-dsa-65` to each of `followup-plan`, `followup-record` and `followup-verify`. Pin that choice alongside the separately obtained SHA-256 fingerprint of the signer's SPKI DER public key and the response ID. Use a runtime/provider with FIPS 204 ML-DSA-65 support (native Node 24.6+). The suite uses pure ML-DSA with the empty context. Have the operator sign the exact emitted v2 plan bytes as the message. A raw signature is 3,309 bytes. Encode it as a single base64 line. The PEM input is an SPKI public key.

For an OpenSSL 3.5 fixture or operator-controlled signer, the interoperable signing operation is `openssl pkeyutl -sign -rawin -inkey OPERATOR_KEY -in PLAN -out RAW_SIGNATURE`; base64 encoding and independent key pinning work as above. Keep signing under the operator's control. A v2 plan explicitly binds the suite and the statement version. Both the v2 response and its independently retained ID also bind that suite. An unavailable provider, wrong key type or signature over a v1 plan fails verification.

The historical v1 contract remains available with no suite flag or with `--signature-suite ed25519`. Existing plans, Ed25519 responses, signatures and pins retain their byte representation. Each CLI invocation accepts only its selected suite. To renew reliance on an old response, independently verify it under v1, retain it, and have the authorized operator review and sign a newly generated v2 plan using current holdings. A historic v1 response does not acquire a post-quantum signature automatically.

The signature establishes control of the corresponding signing key for those exact bytes. The verifier determines who controlled that key and whether they had authority to decide. A valid signature supplies no independent timestamp, key revocation check, authorization decision or guarantee that the underlying worksheet is correct.

A [withdrawn release](withdrawal.md) appears as an adverse decision in a comparison made with its current case tip. Two withdrawn decisions still require review. Historical packets can be reproduced from their original pinned case snapshots.
