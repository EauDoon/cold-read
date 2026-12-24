<div align="center">

<img src="assets/banner.svg" alt="cold-read, an LLM skill: a blind pass on finished work before it leaves your hands. A document in a cold glass chamber is read by orbiting lenses, and one beam turns red on the flawed line." width="100%">

<h1>cold-read</h1>

<p><b>An LLM skill that reads finished work blind before it leaves your hands.</b></p>

<p>
<a href="https://github.com/EauDoon/cold-read/actions"><img src="https://img.shields.io/github/actions/workflow/status/EauDoon/cold-read/check.yml?branch=main" alt="build"></a>
<a href="https://github.com/EauDoon/cold-read/blob/main/LICENSE"><img src="https://img.shields.io/github/license/EauDoon/cold-read" alt="license"></a>
<a href="https://github.com/EauDoon/cold-read"><img src="https://img.shields.io/github/last-commit/EauDoon/cold-read" alt="last commit"></a>
</p>

<p>
<a href="https://eaudoon.github.io/cold-read/">3D explainer</a> ·
<a href="#quick-start">Quick&nbsp;start</a> ·
<a href="#when-to-use-it">When&nbsp;to&nbsp;use&nbsp;it</a> ·
<a href="#the-loop">The&nbsp;loop</a> ·
<a href="#the-report">The&nbsp;report</a> ·
<a href="#what-it-costs">Cost</a> ·
<a href="#what-breaks-it">What&nbsp;breaks&nbsp;it</a> ·
<a href="#evals-and-checks">Evals</a>
</p>

</div>

## Quick start

Paste this prompt into your AI assistant.

```text
Set up Cold Read from https://github.com/EauDoon/cold-read. Read SKILL.md
and every file in references/ under .claude/skills/cold-read/ as source
material. Save the packet files with the skill, because it copies them.
Leave repository commands and reviewer code unexecuted. Check this assistant's
permissions, skill storage, automatic skill selection and reader isolation.
Adapt the skill instructions to what your LLM host supports before saving.

Put these rules in the skill description or routing settings the assistant
uses to choose skills. If automatic selection is unavailable, keep the rules
in the reusable instructions and tell me I must ask for Cold Read by name.

Use Cold Read before I share, publish or hand off a finished deliverable,
such as a contract, fee schedule or board deck. Start when someone outside
the team will read or act on it, the pass criteria could be set before
drafting and a mistake could cost money, reputation or a decision. Honor
explicit requests for a final review, including on internal work. Skip
open drafts, ongoing builds, routine edits and casual chat. Keep the
skill's exceptions for revised work and posts announcing commitments,
figures or dates.

Gauntlet Verify checks work in progress. If both skills fit, use Gauntlet
during drafting and Cold Read for the final review. Reuse source links.
Run every independent check and recheck Cold Read requires.

A match prepares the review locally. Never launch readers, send files,
publish or schedule background work automatically. I choose each reader,
personally deliver each packet and decide whether to send the final work.
Keep the tiers, rubric set before drafting, quoted failures, independent
readers, source checks, independent calculations and stopping rules.

If readers cannot be isolated, prepare a packet for a fresh session or
person I choose. Mark the read unchecked until I return their findings.
Flag other unavailable checks. Ask only for missing decisions. Tell me
exactly where you saved the adapted skill. If saving is unavailable,
return the complete instructions as an unsaved draft.
```

For your first review, try **“Check this fee schedule before I send it to the client.”** Give it the original request, the finished file and the pass criteria you agreed before drafting.

## When to use it

Use Cold Read when someone outside your team will act on the work, you can say in advance what a pass looks like, and an error could cost money, reputation or a decision.

| Review | When to use it |
| --- | --- |
| **LITE** | A routine final check. One independent reader checks the whole rubric once. |
| **FULL** | Someone will sign, pay or rely on the result, or you ask for a thorough review. Each reader checks a different angle. |
| **DELTA** | A small change to work reviewed in the last 14 days. Recheck the edits, the whole brief, time-sensitive claims and all figures. Contracts, term sheets and payment calculations use their normal tier. |

## The loop

```mermaid
flowchart LR
    R["Rubric first,<br/>3 to 6 binary criteria"] --> G["Generate"]
    G --> C["Operator hands off<br/>one packet per lens"]
    C --> Q{{"Any quoted<br/>FAIL?"}}
    Q -->|no, every reader passes| D(["Operator decides delivery"])
    Q -->|yes| F["Fix the FAILs only"]
    F -->|round 2, fresh reader| C
    F -->|after round 2| S(["Report BLOCKED to operator"])
```

Agree on three to six yes-or-no checks before drafting. For a full review, give each reader one job, such as checking evidence, looking for contradictions or comparing the document with the original request. Independently recalculate figures and dates. Check public claims against the original publisher and inspect the whole file, including notes and hidden sheets.

## The report

**CLEAN** means every check passed. **PASS WITH NOTES** lists open decisions or unchecked items. **BLOCKED** means a quoted failure remains or a figure used for payment is unchecked. The report records what changed, what needs your decision and what nobody verified. You decide whether to send the work.

## What it costs

A full review of a one-page document takes five to seven fresh readers. With Claude Opus 5.6 as coordinator and readers, all ready in advance, five short documents took 1.5 to 3 minutes each on 24 Dec 2026. A review used about 590,000 tokens on average, input and output. About 520,000 of those were the fixed cost of opening the sessions in that setup, so a runtime with a small system prompt pays far less.

Longer work takes longer: one logged full review of a three-page site took 45 minutes for two rounds. The skill pauses at 60 minutes or 1.2 million evaluator output tokens so you can decide whether to continue.

## What breaks it

A reader who watched the draft take shape can miss the same mistake as the writer. Give each reader only their packet. Fix only the failures they can quote, use a fresh reader for the second round, then stop. The [skill](.claude/skills/cold-read/SKILL.md) and [full review rules](.claude/skills/cold-read/references/loop-rules.md) cover exceptions and how to record the outcome.

## Evals and checks

The [evaluation cases](evals/README.md) show examples of when the review should run and how to judge the result. The [offline workbench](review/README.md) writes [one message per reader](review/README.md#send-a-reader-one-message) and turns each reply into a checked receipt. For a review record you can keep, it supports [case files](review/cases.md), [rechecking one finding](review/cases.md#ask-the-original-reader-to-reassess-one-finding), [recovery](review/recovery.md), [reconciling reviews](review/reconciliation.md), [delivery](review/delivery.md), [withdrawal](review/withdrawal.md) and [replacement](review/replacement.md).

<details>
<summary><b>Files and folders</b></summary>

<br>

```
.claude/skills/cold-read/
├── SKILL.md              # the skill
└── references/
    ├── loop-rules.md     # each loop rule with the failure that earned it
    ├── packet-lens.md    # the reader rules and reply format, copied into each packet
    ├── packet-brief.md   # the whole message for the brief reader
    └── packet-fix.md     # the message for the fix-held check
.github/
├── ISSUE_TEMPLATE/       # bug report and feature request forms
├── PULL_REQUEST_TEMPLATE.md
├── workflows/check.yml   # check script, unit tests, and evals on main and pull requests
└── workflows/macos.yml   # unit tests on macOS, weekly and on demand
evals/
├── README.md             # every case, with how to grade a live run
├── cases/                # B1 to B27 behavior and T1 to T8 trigger cases as JSON
├── runner.mjs            # npm run evals: checks each case's pinned sentences
└── *.test.mjs            # npm test: runner, explainer page and every workbench command
review/                   # guides for the offline workbench, with an example rubric
scripts/
├── review.mjs            # rubric, reader prompts, receipts and verdicts from plain files
├── case.mjs              # the same review kept in a private journal
├── delivery.mjs, replacement.mjs, recovery.mjs, reconcile.mjs
├── check_skill.py        # frontmatter, references, loop rules, dashes, private strings, links
└── test_check_skill.py   # unit tests for check_skill.py
docs/                     # the 3D explainer page (three.js bundled, no CDN)
assets/banner.svg
CHANGELOG.md
LICENSE                   # CC BY 4.0
README.md
SECURITY.md               # how to report a flaw
package.json              # npm test and npm run evals
```

</details>

## Credit and license

Cold Read gives the evaluator in [Anthropic's “Building effective agents”](https://www.anthropic.com/engineering/building-effective-agents) a fresh context. Its repository layout and evaluation tools follow [Gauntlet Verify](https://github.com/EauDoon/gauntlet-verify), which checks work while it is being made.

Cold Read uses [CC BY 4.0](LICENSE). The 3D explainer bundles [three.js](https://threejs.org) under its MIT license.
