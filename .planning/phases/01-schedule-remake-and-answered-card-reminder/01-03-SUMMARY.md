---
phase: 01-schedule-remake-and-answered-card-reminder
plan: 03
subsystem: testing
tags: [integration, node-test, tick-loop, docs]

requires:
  - phase: 01-schedule-remake-and-answered-card-reminder
    provides: "src/schedules.mjs (01-01) and src/reminder.mjs (01-02), both hooked into Relay.tick()"
provides:
  - "test/phase1-coexist.test.mjs: both features on one Relay, one tick, one relay restart"
  - "ARCHITECTURE.md covering both modules, the restart rule and its pitfalls"
  - "implementation-notes.md record of both features and their decisions"
  - "README routing row for the daily reminder"
affects: [phase-01-verification]

actuals:
  tokens: 6055
  tasks: 2
  commits: 4
commits: 4
plan_head_before: b25d126c8a2b5f752a7b1d1be94fa88eb88aa9f4
plan_head_after: ee527d12b7c3e7e2a22e09ba7ac41d3747f9326c

tech-stack:
  added: []
  patterns: ["An integration test drives Relay.tick() and waits on each feature's own busy flag"]

key-files:
  created:
    - test/phase1-coexist.test.mjs
  modified:
    - ARCHITECTURE.md
    - implementation-notes.md
    - README.md

key-decisions:
  - "The coexist test includes a tool with an answered card and asserts no tool adapter is called (T-01-15)"
  - "Each coexist test builds its own state, so neither depends on the other having run"

patterns-established: []

requirements-completed: [SCHED-03, CARD-03, SCHED-05, CARD-04]

coverage:
  - id: D1
    description: "One tick on one Relay remakes a lost schedule once and sends one reminder, with both state keys and the original keys saved"
    requirement: "SCHED-03"
    verification:
      - kind: integration
        ref: "test/phase1-coexist.test.mjs#a restart and a due reminder in the same tick both act once"
        status: pass
    human_judgment: false
  - id: D2
    description: "A restarted relay over the same state remakes and reminds nothing"
    requirement: "CARD-03"
    verification:
      - kind: integration
        ref: "test/phase1-coexist.test.mjs#a relay restart over the same state does neither again"
        status: pass
    human_judgment: false
  - id: D3
    description: "ARCHITECTURE.md and implementation-notes.md describe both features and the restart rule"
    requirement: "SCHED-05"
    verification:
      - kind: other
        ref: "the plan's grep and word-count acceptance checks (1,317 words)"
        status: pass
    human_judgment: true
    rationale: "The greps check that the sections exist, and only a reader can judge whether they are right and clear"
  - id: D4
    description: "README routing table has a row for the daily reminder that links its reference section"
    requirement: "CARD-04"
    verification:
      - kind: other
        ref: "node --test test/links.test.mjs"
        status: pass
    human_judgment: true
    rationale: "The link test checks the anchor, not the wording of the row"

duration: 5min
completed: 2026-12-02
status: complete
---

# Phase 1 Plan 03: Integration of the schedule remake and the reminder Summary

**A test shows one Relay remaking a lost schedule and sending the answered-card reminder in the same tick, neither repeating after a relay restart, and the architecture, notes and README now describe both.**

## Performance

- **Duration:** about 5 min
- **Completed:** 2026-12-02T21:44Z
- **Tasks:** 2 of 2
- **Files changed:** 4, with no `src/` or `bin/` file among them

## Accomplishments

- `test/phase1-coexist.test.mjs` has three tests. They cover one tick with both features due, a relay restart over the same `state.json`, and the position of the two hooks in `tick()`.
- `ARCHITECTURE.md` names both modules, their tick checks, busy flags and state keys, and replaces the old schedules pitfall. It is 1,317 words.
- `implementation-notes.md` moves both features out of "What was left out" and records the decisions and surprises from 01-01, 01-02 and the merge.
- `README.md` has the routing row for the daily reminder.
- `npm test` on the merged tree: 241 tests, 241 pass, Node 22.23.4, macOS.

## Task Commits

1. **Task 1: Tracer, both features in one tick** - `0086439` (test)
2. **Task 2: Docs and full suite** - `fa1e762` (docs), then `ee527d1` (docs: missing decisions and the test count)

The plan metadata commits (`5f1a55a` and the one after it) each hold this file alone. The `commits: 4` above is `git rev-list --count` from the plan's starting commit, so it includes `5f1a55a`.

The tracer's verify command was run again after its commit and passed (3 of 3), so execution continued to Task 2 without a checkpoint.

## Files Created/Modified

- `test/phase1-coexist.test.mjs` - fake board, spy adapters, three tests
- `ARCHITECTURE.md` - parts, tick checks, two design decisions, three pitfalls
- `implementation-notes.md` - two table rows removed, one section added
- `README.md` - one routing row

## Decisions Made

- The test's config includes a tool with an answered card and the tool as a non-recipient: its card is listed in the fallback's ping and no tool adapter is called.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing critical] Tool check in the coexist test**
- **Found during:** Task 1
- **Issue:** the threat register (T-01-15) assigns a tool check to this test, and the task's steps did not include one.
- **Fix:** added a webhook tool with an answered card and asserted that no tool adapter is called.
- **Files modified:** `test/phase1-coexist.test.mjs`
- **Committed in:** `0086439`

### Small additions to the docs

- The `vb schedule cancel` pitfall also says that a cancel clears `next`, which the 01-01 summary asked this plan to record.
- `implementation-notes.md` gives the merged test count, because its older "Tests" section still says 156.

**Total deviations:** 1 auto-fixed (missing critical), plus the two additions. No source file changed.

## Issues Encountered

- `node_modules` was missing in the worktree; `npm ci` was run and left the lockfile unchanged.
- The README routing row for an agent's own scheduled post says "(session agents only)", but `routeSchedule()` gates on the tool mark alone. The wording predates this phase and the plan limited the README edit to one row, so it was left. It is worth a one-line fix after the phase.
- Open from 01-02, now recorded in `implementation-notes.md`: whether a `resume` agent's reminder turn should be exempt from the "ended without replying" line. This is the owner's call.
- The upstream issue draft is not filed. Filing it is also the owner's call.

## Known Stubs

None.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- All three plans of phase 01 have summaries. The phase is ready for verification.
- `STATE.md`, `ROADMAP.md` and `REQUIREMENTS.md` were not edited; the orchestrator owns them.

## Self-Check: PASSED

- `test/phase1-coexist.test.mjs` exists, and `0086439`, `fa1e762`, `5f1a55a` and `ee527d1` are in the log.
- Task 1 checks: 3 `test(` calls; the schedules and reminder tests pass together (58 of 58).
- Task 2 checks: the old pitfall sentence is gone, both modules are named, the left-out rows are gone, the new heading appears once, README has one link to the reminder section, no reminder line names a wake-type gate, and no file under `src/` or `bin/` changed.
- Plan verification: `npm test` passed 241 of 241 on the content of `ee527d1`, the last change outside this file; the home path and session id scan found nothing.
