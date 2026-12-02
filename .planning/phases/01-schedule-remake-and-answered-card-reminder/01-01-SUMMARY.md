---
phase: 01-schedule-remake-and-answered-card-reminder
plan: 01
subsystem: schedules
tags: [vb-serve, schedules, restart, crash-replay, node-test]
requires: []
provides:
  - src/schedules.mjs (restart probe, reconcile, journaled remake, reports, late-send note)
  - four schedules hooks in src/relay.mjs
  - unit tests over a fake board and a real vb serve restart test
  - README and docs/reference.md text on what a restart remakes
  - draft upstream issue, not filed
affects: [01-03 integration, ARCHITECTURE.md, implementation-notes.md]
actuals:
  tokens: 30000
  tasks: 3
  commits: 4
  plan_head_before: 13dcce2
tech-stack:
  added: []
  patterns: [journal-before-act plans in state.schedules, cancel verified by re-read before create, replacement search before create]
key-files:
  created: [src/schedules.mjs, test/schedules.test.mjs, test/e2e-restart.test.mjs, .planning/phases/01-schedule-remake-and-answered-card-reminder/01-UPSTREAM-ISSUE.md]
  modified: [src/relay.mjs, README.md, docs/reference.md]
key-decisions:
  - "The board clears `next` when it cancels a schedule, so the plan stores `next` before the cancel"
  - "Schedule text is never stored in state, notes, lines or argv; it goes on stdin and is re-read from the canceled record"
requirements-completed: [SCHED-01, SCHED-02, SCHED-03, SCHED-04, SCHED-05]
coverage:
  - id: D1
    description: "A not-yet-due agent schedule is canceled and made again at the same time, thread and profile after a real vb serve restart"
    requirement: SCHED-01
    verification:
      - kind: e2e
        ref: "test/e2e-restart.test.mjs#a not-yet-due agent schedule survives a real board restart, under its own profile"
        status: pass
    human_judgment: false
  - id: D2
    description: "Late one-offs, repeats, the person's and unknown schedules, asks channel, attachments follow one documented rule"
    requirement: SCHED-02
    verification:
      - kind: unit
        ref: "test/schedules.test.mjs (28 tests)"
        status: pass
      - kind: e2e
        ref: "test/e2e-restart.test.mjs#a late one-off is sent once with its thread line..."
        status: pass
    human_judgment: false
  - id: D3
    description: "Crash replay and repeated restarts never remake or send twice"
    requirement: SCHED-03
    verification:
      - kind: unit
        ref: "test/schedules.test.mjs#crash replay: exactly one create, none when a replacement exists, none when the old one fired"
        status: pass
    human_judgment: false
  - id: D4
    description: "Only configured agents' schedules are remade; profile case kept for --as, looked up lowercase"
    requirement: SCHED-04
    verification:
      - kind: unit
        ref: "test/schedules.test.mjs#the create runs as the original profile with its case kept"
        status: pass
    human_judgment: false
  - id: D5
    description: "README and docs/reference.md say what is remade and what is not"
    requirement: SCHED-05
    verification:
      - kind: other
        ref: "node --test test/links.test.mjs"
        status: pass
    human_judgment: true
    rationale: "Wording and tone of the docs need a reader's judgment; the links test checks only anchors"
duration: 95min
completed: 2026-12-02
status: complete
---

# Phase 1 Plan 01: Schedules after a board restart Summary

**The relay notices a `vb serve` restart from a changed `expiresAt`, cancels and verifies each lost agent schedule, and makes it again under the same profile, with late sends, repeat skipping, once-only reports and crash-safe replay.**

## Performance

- **Duration:** about 95 min
- **Tasks:** 3 (tracer, TDD expansion, docs)
- **Files modified:** 9

## Accomplishments
- `src/schedules.mjs` plus four one-line hooks in `src/relay.mjs` (no existing line changed).
- 28 unit tests over a fake board that mirrors the board's quirks, and a real `vb serve` stop/start test that pins the 30-day constant to within 10 s.
- Docs section `Schedules after a board restart`, a Limits bullet, a README bullet, and the draft upstream issue.
- `npm test`: 200 pass, 0 fail (full run about 73 s).

## Task Commits

1. **Task 1: Tracer** - `12627e6` (feat)
2. **Task 2: Expansion** - `c2f68d7` (test, RED: 18 failing) then `36e39da` (feat, GREEN)
3. **Task 3: Docs and draft issue** - `97c3ead` (docs)

## Files Created/Modified
- `src/schedules.mjs` - probe, reconcile, plans, remakeTiming, lostLine, asksWhy, onSent
- `src/relay.mjs` - import, `streamEnded`, `tick`, `await onSent` hooks
- `test/schedules.test.mjs`, `test/e2e-restart.test.mjs` - tests
- `README.md`, `docs/reference.md` - what a restart remakes
- `.planning/.../01-UPSTREAM-ISSUE.md` - draft, not filed

## Decisions Made
- `next` is cleared by the board on cancel (measured on 0.56.1), contrary to the plan's note that old fields can be re-read. The plan keeps `next` (saved before the cancel). Text, labels, `every`, `until`, `times` and `sent` survive the cancel and are re-read.
- A failed `whoami` or an unresolved plan retries after 3 s (`relay.sched.retryAt`), not on every tick, so a board that is down is not hit with a process per second.
- A repeat occurrence within 5 s of now counts as missed, strictly: `skipped = floor((now + 5 s - due) / every) + 1`. This differs from the plan's `ceil` formula only at an exact boundary.
- Duplicate-replacement search excludes ids already recorded as another plan's `newId`, so two identical schedules cannot claim one replacement.
- A thread read that fails (not "missing") is retried up to 3 times before the schedule is treated as gone.
- A create refused 5 times is given up with a note (the old one is already canceled; a limit so it cannot loop).
- Attachments are downloaded before the cancel and kept in a private temp folder in `relay.sched.files` until the create, then removed.
- For 01-03: `ARCHITECTURE.md` should name `relay.sched`, `state.schedules.plans`, and the rule that `next` is cleared on cancel.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Board clears `next` on cancel**
- **Found during:** Task 1 (real restart e2e)
- **Issue:** the remade schedule was skipped as "later" because the canceled record has `next: null`
- **Fix:** plan stores `next` before the cancel; fake board mirrors the quirk
- **Files modified:** src/schedules.mjs, test/schedules.test.mjs
- **Committed in:** 12627e6

**2. [Rule 1 - Bug] `--times` passed as a number in argv**
- **Found during:** Task 2
- **Fix:** `String(remaining)`; test updated
- **Committed in:** 36e39da

**3. [Rule 2 - Missing critical] Retry gap and give-up limits**
- **Issue:** the plan retried on every tick, and a refused create or an unreadable thread could loop forever
- **Fix:** 3 s retry gap, 3 tries for a thread read, 5 for a create
- **Committed in:** 36e39da

**4. Test interpretation:** the plan's "next 3 periods ago returns skipped 3" holds for 2.5 periods ago; at exactly 3 periods the occurrence at now is within 5 s and is also skipped (4). The test uses 2.5.

**5. E2E timing:** late schedule uses `--in 3s` with 4.5 s of downtime (plan: 6 s and about 10 s) so the file runs about 53 s and stays inside the 120 s test timeout under load. The first full `npm test` run with the longer timings hit that timeout.

**Total deviations:** 3 auto-fixed (2 Rule 1, 1 Rule 2), 2 test-level adjustments. **Impact:** no scope change.

## Issues Encountered
- `agent-board finds the session from a file a real parent process holds open` failed once in a full run under load while the 100 s e2e file was running; it passes alone and in the later full run. Not caused by this plan, noted for 01-03.
- Plan says the relay's own `vb tail` exits within seconds after a restart; the e2e confirms the stream-end note and reconnect.

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- Ready for 01-03 integration. Shared edit points are free: this plan touched only the four schedules lines in `src/relay.mjs`.
- The draft upstream issue is not filed (SCHED-06 is Justin's call).

## Self-Check: PASSED
- `src/schedules.mjs`, both test files and the upstream draft exist; commits `12627e6`, `c2f68d7`, `36e39da`, `97c3ead` are in the log.
- `npm test`: 200 pass, 0 fail. No existing `src/relay.mjs` line changed; no file owned by 01-02 or 01-03 touched.
