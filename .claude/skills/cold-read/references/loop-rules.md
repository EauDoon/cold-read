# cold-read loop rules, full text

The compact list in SKILL.md section 6a is binding; this file carries each rule with the failure that earned it.

- **One lens, one evaluator.** Two lenses in one brief is one evaluator, and
  the second brief loses. A merged panel passed a risk paper that a re-run with
  separated lenses failed on two blockers. Round two is the exception: one
  regression reader takes every criterion, and a second reader takes the brief.
- **LITE fix ceiling.** If a LITE round returns more than three FAILs, or any
  FAIL whose fix is more than a one-line edit (one figure, date, name, label or
  sentence), lift to FULL from the fix pass on and say so in the report. A
  contract review once ran LITE, rewrote nine clauses in one pass, and shipped
  with no regression read.
- **Dates are figures.** The operator recomputes every date, weekday,
  window, deadline and phrase like "the same weekend" with `datetime`.
- **The public record is the source.** A claim about the public record is
  checked against the publisher's own page, never a summary of it. A figure its
  publisher contradicts is a FAIL (a post once said 91 percent; the publisher
  said 43). No web access means the check is unchecked, and CLEAN is barred.
- **Regulatory status.** For every claim that something is licensed,
  regulated, approved, exempt or in force, name the level the source supports:
  entity, activity, instrument or token. A claim at a different level fails.
  Read for implicature: a regulator's name beside a product can assert a status
  no sentence states. Check on the regulator's own site whether the framework
  is in force, in consultation or superseded.
- **Sample, never hand-pick.** Consequential items (payment figures, trigger
  dates, parties, cross-references, quotes) get a census. For the rest, count,
  take every Nth by position for about ten items, and list what was not read.
- **Read the whole container** before an external send: comments, speaker
  notes, document properties, tracked changes, hidden text, hidden sheets and
  named ranges. Anything internal found there fails. A deck once shipped a
  colleague's request in its speaker notes.
- **Mechanism lens, when the artifact has economics.** Who profits from
  behaving badly, and how much. Stale or manipulated oracle, depeg, a 90
  percent drawdown, 10x and 0.1x the assumed volume, day one and the final day,
  a threshold exactly met, whether a cap limits a balance at rest or a flow,
  and what the counterparty does the day the incentive stops. A finding is a
  scenario with a loss, never a risk category.
- **An evaluator's finding is a claim, not a source.** Before any fact an
  evaluator supplied enters the artifact, open the primary source and quote it.
- **Round two is a regression read.** A fresh evaluator reads every changed
  section whole, plus the sources, without the finding list or the before
  text. The brief lens and every independent operator calculation always rerun on the whole
  artifact. Fix passes have introduced errors only the blind round caught.
- **Fix-held check.** A FULL run can end with fixes no cold reader has read,
  usually round two's fixes at the cap. One fresh reader, chosen by the
  operator, then checks that last fix pass, once per run. It takes no lens and
  no rubric, raises no new criteria and is not a round, so the cap stands.
  - The reader gets the diff of the last fix pass with the lines around each
    change, and the FAILs it answers: the criterion, the quote and one line on
    what was wrong. It also gets any source that criterion rests on. No other
    finding, no full report and no reasoning behind a fix.
  - Per FAIL the reader returns HELD (the defect is gone), NOT HELD (still
    there, quoted) or BROKE (a new defect, quoted). Uncertain is NOT HELD.
  - A numeric fix closes only on a new operator calculation over the whole
    artifact.
  - A NOT HELD or BROKE fix leaves its FAIL open and the verdict BLOCKED. Revert
    a BROKE fix. The operator may still edit the line, but nobody has read that
    edit, so report it under Changed and keep the FAIL open.
  - Log Fix held as yes only when every fix came back HELD, and as n/a when
    the check did not apply. LITE and DELTA runs always log n/a.

  Runs that skipped this check logged fixes as done that a later read found
  still broken.
- **Divergence stop.** If round two raises at least as many new FAILs as round
  one did, stop: the brief or the source set is wrong, not the prose. Say which.
- **Checkpoint.** At 60 minutes from the first handoff or 1.2M evaluator output
  tokens, pause handoffs, write what is open, and ask the operator whether to continue
  with the cost stated. Unattended, the run ends as it stands and the report's
  first line says so.
- **A blocked post never stays queued.** If a scheduled post comes back
  BLOCKED, ask the operator to remove it from the schedule and confirm.
  Advisory blocks once let two blocked posts publish on schedule.

