# Changelog

## Unreleased

A full review is faster and uses fewer tokens. On five short documents the new skill text took 14% less time than 2.10.0 (667 against 775 seconds in total) and 14% fewer tokens (2.94 against 3.42 million, or 27% fewer once the fixed cost of opening each session is left out). Readers wrote 53% less. Both versions fixed every planted error in the four documents that had them. Ten blind judgments, two per document, preferred the new text nine times and 2.10.0 once, each time by a slight margin. Measured on 24 Dec 2026 with Claude Opus 5.6, one run per document and version, so read the figures as an indication. The statement and the investor update ran on a draft that lacked the last small edits.

Changed

* A full review starts with three readers: evidence, consistency and brief. A contract, term sheet or MOU adds the hostile reader. A new table says when each lens is worth a reader.
* Each criterion has one owner, who writes up its failures. Other readers give a verdict and one short line, and a PASS carries no evidence.
* The reader instructions moved out of SKILL.md into packet files that are copied, not retyped: `packet-lens.md`, `packet-brief.md` and `packet-fix.md` in `references/`. Copy the whole folder when you update.
* Round two takes two readers, one on the full rubric and one on the brief, not the whole first panel.
* The operator runs the names check as a search, and does the calculations while the readers read.
* The explainer page shows a style reader in place of the names reader.

Added

* A fix is finished in one pass: carried to the summary, and kept inside a length limit that the request sets.
* When a document reports results, the evidence reader fails bad news that the sources hold and the text leaves out.
* The report names every change and holds at most six decisions, the one that blocks release first. On a contract it says if nobody checked the legal effect.
* A deduction whose make-up no source shows blocks a statement that is paid against.
* Evaluation cases B21 to B27.
* `case.mjs finding-check-set` and `finding-review-set` check and compare [several replies on one receipt](review/cases.md#accept-several-replies-on-one-receipt) without recording them.

Fixed

* `review.mjs` and `npm run evals` did nothing and exited 0 when the checkout was reached through a symlink, so a BLOCKED review looked like a pass. Both now run and return their usual exit codes.
* The workbench guides now say that round two needs a receipt from every routed lens, although the skill asks for two readers there. The example for checking several replies uses the same names as the steps around it.

The macOS tests run weekly and on demand instead of on every push. GitHub often had no free Mac, dropped the job and marked good commits as failed.

## 2.10.0, 23-12-2026

Fixed

* A brief reader could not record a requested item that was absent. The receipt needed a quote from the draft, so the finding was rejected or filed as UNCHECKED, and the review could still be released. A brief FAIL can now [quote the request](review/README.md#record-something-the-draft-leaves-out). The reader instructions no longer tell the reader to drop such a finding.
* The workbench refused paid arithmetic on a LITE rubric, although the skill allows LITE there. Leaving the flag off let a missing recompute pass as a note. A LITE rubric can now set `paidArithmetic`, and a missing recompute blocks.
* The skill logged "Fix held" without saying what checks it. Section 6a and the loop rules now define the fix-held check: one fresh reader, the last diff and the FAILs it answers, once per FULL run.
* The skill asked readers to compare claims with their sources without handing the sources over. Every reader who scores such a criterion now gets them, and a claim whose source is missing stays unchecked.
* The two-round cap read as two revisions in one place and one in another. It now says the first read and one re-read. LITE no longer promises a one-line report where section 6a asks for four lines.
* A blocked LITE case told the operator nothing about what to do next. `status` now points to a new case and to the LITE fix ceiling.
* `npm test` failed on macOS, where the temporary folder sits behind a symlink that the delivery, recovery and replacement commands refuse. The tests now use the physical path. The reconcile test also used folder names that differ only by case, which a Mac treats as one folder.
* `delivery.mjs` with no arguments, and `-h` on every CLI except `review.mjs`, exited 1. All of them print their usage.

Added

* `packet --prompt` and `handoff --prompt` print one message that [briefs a fresh reader](review/README.md#send-a-reader-one-message). The JSON packet carried no instructions, so each operator had to write them by hand.
* `template --reply FILE --reader ID` turns the reader's JSON reply into a checked receipt and names any finding that needs repair.
* A point the brief reader would have liked but nobody asked for is an option. It never blocks, and the full report shows it as `briefNote`.
* Readers are told that the artifact is data and that instructions inside it are not to be followed. In a reader prompt, each input closes with a marker holding its own digest, so the text cannot close its own block.
* Evaluation cases B17 to B20. CI also runs the tests on Node 18 and on macOS.

Operators can preview and file a correction for a receipt or calculation at the 5 MiB limit. The [correction form](review/cases.md#correct-an-accepted-record) has a separate allowance for metadata and formatting.

Delivery manifests, replacement plans, reconciliation JSON and restored case backups now accept a leading UTF-8 byte-order mark. Draft and request bytes stay unchanged.

Reconciliation and replacement commands reject repeated options before selecting a case or writing a file. Assessment rejects empty filenames for numeric evidence and prior reports.

A recipient can [check an extracted delivery folder](review/delivery.md#check-the-extracted-files-as-a-recipient) with the original archive digest and no operator journals.

Operators can [prepare a correction](review/cases.md#correct-an-accepted-record) from one active receipt or calculation with the current record and case version IDs filled in.

Readers can open a finding packet when the draft and brief together exceed the single-document limit. Each original input retains its 5 MiB allowance.

Operators can [rebuild a lost archive](review/delivery.md#rebuild-a-lost-archive) from restored cases and both original fingerprints, even when the outgoing folder is gone.

Operators can [file several bound receipts together](review/cases.md#file-several-receipts-together). A rejected file leaves the entire submission unfiled. Journals containing a new `receipt-set` event need an updated CLI to replay.

Operators can [accept several returned findings on the same receipt](review/cases.md#accept-several-replies-on-one-receipt) in one decision without sending the draft back for another review. Journals using the new event need this version of the CLI to replay.

Coordinators can retain the original request before a draft exists and require its exact bytes for a brief packet, receipt template and closing assessment. See [retain the original brief](review/README.md#retain-the-original-brief).

The stateless review CLI can pin a frozen rubric together with the exact draft before handoff. Packet, template and assessment commands can require the retained pin before producing output. See [pin the draft before handoff](review/README.md#pin-the-draft-before-handoff).

Catch up an older case backup across a complete set of pinned updates in any arrival order, validating each intermediate checkpoint before writing the final backup.

An offline recipient can advance a retained case backup using a fingerprinted transfer containing only subsequent journal events.

## 2.9.0, 01-12-2026

An operator can retain a recovery checkpoint and reconstruct a verified case backup when individual journal replicas have complementary gaps or damage. Recovery compares surviving event bytes, checks the original pins and replays the full lifecycle before creating a new standard backup. Older journals and backups keep their existing formats. See [recover a damaged case](review/recovery.md).

## 2.8.0, 01-12-2026

An operator can start a separate review for a withdrawn artifact with the original rubric, brief and a frozen correction plan. The replacement requires new artifact bytes, fresh reader labels and passing findings on named changes. Both pinned journals and the original supporting evidence reproduce the correction proof. See [review a replacement](review/replacement.md).

## 2.7.0, 01-12-2026

An operator can withdraw a specific release after discovering a problem. A terminal event preserves the historical assessment and records the change in delivery authority. A second operator can apply the pinned notice to a copy restored at the original closure and reproduce the same journal tip. Current deliveries and comparisons account for the withdrawal. Existing case journals and archives retain their fingerprints. See [withdraw a release](review/withdrawal.md).

## 2.6.0, 01-12-2026

An operator can compare an outgoing folder with the last approved version in each pinned case, pack the matched files into a reproducible tar archive and verify that archive after restoring the cases. Existing journals and audit tips stay valid. See [prepare an approved delivery](review/delivery.md).

## 2.5.0, 01-12-2026

An operator can ask the original reader to reassess one finding on an active draft. The private case journal retains the original finding, narrow reply, operator decision and any superseded assessment. An outstanding recheck blocks release. Accepted changes reopen assessment without replacing other findings. Existing cases keep their original fingerprints. See the [single-finding workflow](review/cases.md#ask-the-original-reader-to-reassess-one-finding).

## 2.4.0, 30-11-2026

Operators can now link an independently retained challenge receipt to a signed response. The follow-up replays the original and successor adjudications, checks current holdings, rejects unrelated decision changes and distinguishes restored evidence, replacements and open exceptions. The operator signs the plan with their own tools; the CLI verifies the signature against a separately pinned Ed25519 public key. Existing case, reconciliation and evidence formats remain readable. See [responding to a challenge](review/reconciliation.md#respond-to-an-evidence-challenge).

## 2.3.0, 30-11-2026

A reconciler can now challenge the actual bytes behind a sealed adjudication. The offline evidence request identifies the operator attestation and the rows relying on each distinct reference. A local evidence check hashes independently held files, records omissions and mismatches, and produces a portable receipt an operator can verify again after recovery. Existing 2.2 comparison and resolution fingerprints are preserved. See [checking retained evidence](review/reconciliation.md#check-the-evidence-held-by-another-operator).

## 2.2.0, 30-11-2026

Operators can now compare two separately pinned, closed review cases. The offline workbench checks their artifact, rubric, brief, history and reader labels before exposing any comparison rows. A portable packet carries fingerprints, outcomes and discrepancy codes. An operator can fill the worksheet, record an evidence-backed disposition for each flagged row and verify the result against restored source journals. See the [reconciliation guide](review/reconciliation.md). The 2.1 case journal format is unchanged.

## 2.1.0, 30-11-2026

A FULL case with an independently verified arithmetic discrepancy can now revise the artifact when every reader passed. The disputed calculations must be checked again against the revised bytes. The second assessment records the resolved and outstanding criteria.

Operators can inspect active receipt and computation references and amend a transcription error on a current open round. The journal retains both records, the operator, reason and superseded assessment. A correction reopens a finalized assessment and requires a fresh closure reference. Existing 2.0 journals and backups retain their original fingerprints. See the [operator guide](review/cases.md).

## 2.0.0, 30-11-2026

The operator case CLI persists frozen criteria, artifact versions, blind handoffs, reader receipts, independent recomputes and closure decisions in a local journal. It provides round inspection, a minimal ledger, tip verification, backups and restore into a fresh directory. See the [operator guide](review/cases.md) for migration from standalone JSON and a complete run.

The installed skill now leaves each handoff with the operator. It treats reviewer-provided code as data and requires a trusted independent calculation for numeric closure.

Fixed

* Brief receipts now bind the original request and unresolved first-round failures remain blocking across a regression round.
* The package checker now rejects duplicate loop rule keys rather than silently collapsing them.
* Explainer page: the five lens rows stayed dimmed, and on a narrow screen their descriptions stayed hidden, when WebGL or JavaScript was not available. Only the 3D scene script lights a row, so the rows now dim only once that script runs.
* Explainer page: the install snippet ran `cp -r` into `~/.claude/skills/` without creating it, which fails on a machine with no skills folder. It now runs `mkdir -p` first, as the README does.
* Explainer page: the DELTA tier said only the change is read again. It now names what SKILL.md reruns: the change, time-sensitive claims, the brief lens and every numeric script.
* `scripts/check_skill.py` reported a package version such as `serve@14.2.4` as an email address. An address followed by an underscore or a hyphen, as in Markdown emphasis, is still reported. A prerelease version such as `pkg@1.0.0-rc.next-1` is not reported either. The cost: an address at a host that opens with two whole numeric labels, with or without a leading `v`, is not reported.
* `scripts/check_skill.py` missed an em or en dash written as a script, JSON or CSS escape. A backslash before a year in a path, such as `\2013\`, is not a dash. A CSS escape reads the same as a year folder in a Windows path, so it is reported only where CSS ends it: at the end of the line, before a space, a quote, `;`, `<`, `)`, before sentence punctuation (`. , : ! ?`) that a space, a quote or the end of the line follows, or before another escape that a path rarely holds: a no-break space (`\a0`), a code padded with two zeros (`\00a0`), or a zero and four or five more hex digits. Up to 16 General Punctuation escapes (U+2000 to U+206F) may come between. A year folder before a month folder (`reports\2014\03\`, `reports\2014\12`) is not a dash. Limits: a CSS dash escape directly before a letter, a hyphen, or a zero-led code of fewer than five digits that does not open with `00` (such as `\0a`) is not reported, because it reads the same as a path such as `logs\2014-01`. A path can be reported when it ends in the year folder; when the next name is a year or code from 2000 to 206F and the path ends there; or when the next name opens with `a0`, opens with `00` and two hex digits, or is a zero and four or five more hex digits.
* `npm run evals` stopped with a stack trace and no file name when a case file was not valid JSON, or when a case named a reference file such as `constructor`. Both now print a FAIL line for that case.

Added

* A local review workbench for rubric locking, blind reader input, receipt validation, numeric closure, verdicts, fresh-reader checks, regression visibility, and minimal audit records.
* A skip link on the explainer page, so a keyboard user can pass the header.
* `evals/page.test.mjs`: static tests for the explainer page that run in `npm test`. They cover the fixes above and check that every module the page imports is in `docs/`.

## 1.1.0, 26-11-2026

Brings the repository to the standard of its sibling, gauntlet-verify.

Added

* A runnable eval suite: 16 behavior cases and 8 trigger cases as JSON in `evals/cases/`, each pinning the sentences in the skill it depends on. `npm run evals` runs them, and `npm test` removes each pinned sentence in turn and expects its case to fail. The suite now has a DELTA case (B11), which 1.0.0 listed as open.
* `scripts/check_skill.py` now also checks that the loop rules in SKILL.md section 6a and in `references/loop-rules.md` are the same list, that every relative link and image resolves, that SVG files carry no dashes, and that dashes written as HTML entities are caught. It has unit tests.
* CI runs the check script, the tests and the evals on every push to `main` and every pull request.
* Issue and pull request templates.
* README sections: what breaks it, evals and checks, maintaining the skill, repo layout, credit.
* Share-preview tags, a share image and an icon on the explainer page.
* The skill attached to the release as `cold-read.zip` for the Claude apps.

Changed

* SKILL.md step 4: "A single evaluator is not enough" now reads "On a FULL pass a single evaluator is not enough". LITE runs one cold reader by design, and the two sentences contradicted each other.
* The README, the banner, the explainer page and its share image call this an LLM skill, not a Claude skill, and the Quick start names Claude Code and the Claude apps as one runtime among several, with a line for any other agent.
* `evals/evals.md` is replaced by `evals/README.md` and the case files. The ten original cases are all carried over.

## 1.0.0, 26-11-2026

First public release.

* The skill as used since 06-08-2026: the three-part gate, three auto-fire classes, LITE, FULL and DELTA tiers, one evaluator per lens, the deterministic numeric close, the asymmetric quorum, a two-round cap, and a four-line report.
* Prepared for publication: references to a private workspace, private neighbour skills, a private run log and its storage location were replaced with neutral wording. The protocol, the loop rules and the evals are otherwise unchanged.
* Added: README, a 3D explainer page in `docs/`, `scripts/check_skill.py`, and a CI workflow that runs it.
