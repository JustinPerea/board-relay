---
phase: 01-schedule-remake-and-answered-card-reminder
verified: 2026-12-02T23:59:00Z
status: passed
score: 5/5 must-haves verified
covered_files:
  - ".planning/phases/01-schedule-remake-and-answered-card-reminder/01-01-PLAN.md"
  - ".planning/phases/01-schedule-remake-and-answered-card-reminder/01-01-SUMMARY.md"
  - ".planning/phases/01-schedule-remake-and-answered-card-reminder/01-02-PLAN.md"
  - ".planning/phases/01-schedule-remake-and-answered-card-reminder/01-02-SUMMARY.md"
  - ".planning/phases/01-schedule-remake-and-answered-card-reminder/01-03-PLAN.md"
  - ".planning/phases/01-schedule-remake-and-answered-card-reminder/01-03-SUMMARY.md"
  - "README.md"
  - "bin/board-relay.mjs"
  - "docs/reference.md"
  - "src/config.mjs"
  - "src/ping.mjs"
  - "src/relay.mjs"
  - "src/reminder.mjs"
  - "src/schedules.mjs"
  - "src/vb.mjs"
  - "src/wake/resume.mjs"
  - "test/e2e-reminder.test.mjs"
  - "test/e2e-restart.test.mjs"
covered_digest: "v4:sha256:a43d944b09d142d0c3bec6d1dd90b4f2340eec012baf01b93a9f2326fd9df30a"
behavior_unverified: 0
overrides_applied: 0
resolved_human_items:
  - item: "IN-02: reminder-only resume wake and the 'ended without replying here' line"
    resolution: "Owner decided in 01-UAT.md: log it, post nothing in the card thread; implemented in 070ed60"
  - item: "SCHED-06 / D-02: file the upstream issue"
    resolution: "Owner decided in 01-UAT.md: not filed; duplicate of vercel/board#830, fixed by PR #842 (unreleased)"
---

# Phase 1: Schedule remake and answered-card reminder Verification Report

**Phase Goal:** A person running the relay no longer loses scheduled posts to a board restart, and agents are reminded once a day to close decision cards the person has answered, without the relay ever starting a paid model run on a timer.
**Status:** passed (all must-haves verified; both owner questions resolved in 01-UAT.md)
**Re-verification:** No, initial verification of the code as it is after the review fixes.

## Goal Achievement

### Observable Truths (ROADMAP success criteria)

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | After a board restart a pending, not-yet-due schedule is pending again for the same time, target and profile, and is never remade or sent twice across relay and board restarts | VERIFIED | `src/schedules.mjs` remakes from the board's own `vb schedules --json` list under `rec.by.profile`; plans are kept in relay state and replayed idempotently; restart is detected from `vb whoami` `expiresAt` (D-19). `test/e2e-restart.test.mjs` runs a real `vb serve` restart: schedule survives under its own profile; a second restart remakes once. |
| 2 | A schedule that came due while the board was down follows one documented rule and the thread says what happened; only agent-profile schedules are remade and a remake gives no writer more than the original | VERIFIED | `remakeTiming()` sends a one-off late once with a "sent late" thread line (`onSent`); repeats skip missed runs. The person's and unconfigured profiles' schedules are reported via `lostLine()`, not remade. A different principal, or a missing principal on either side (fail closed since ffa4d80), is reported, not remade (WR-04). Cancel results are read with `--json` so an owner-canceled schedule is not remade (CR-03). e2e test covers the late one-off and the person's report. |
| 3 | With the reminder on (off by default), each agent that asked answered, unclosed cards gets one ping per day at the configured time and zone naming those cards, at most one per day across relay restarts | VERIFIED | `src/reminder.mjs`: cards read from the board (`kind=decision`, `replied=yes`); `dueDay()` plus `state.reminders.sent[agent]` written and saved before the send; one-hour grace; example config has `enabled:false`. `test/reminder.test.mjs` (486 lines) and `e2e-reminder.test.mjs` cover it. |
| 4 | The reminder never starts a tool's run, and `board-relay check` reports the setting | VERIFIED | `eligible()` requires `!entry.tool` and an enabled wake, checked again at send time; a tool's cards go to a non-tool fallback or are skipped. `reminderLine()` in `bin/board-relay.mjs` prints off, or the time, zone and next send; `test/check-reminder.test.mjs` covers it. `test/setup/no-live-models.mjs` blocks model calls in every test. |
| 5 | README and `docs/reference.md` say what is remade after a restart and what isn't, and document the reminder setting | VERIFIED | README line 144; `docs/reference.md` sections "Schedules after a board restart" (limits: own and unnamed-profile schedules, other principal, non-`vb serve` boards, first-look miss) and "Reminder to close answered cards"; settings table row for `reminders.answeredCards`. |

**Score:** 5/5 truths verified (0 present, behavior-unverified)

### Requirements Coverage

| Requirement | Status | Evidence |
|-------------|--------|----------|
| SCHED-01 | SATISFIED | Real-restart e2e test; remake under the same channel/thread and profile |
| SCHED-02 | SATISFIED | Late-send rule plus thread line; documented in reference.md |
| SCHED-03 | SATISFIED | Persisted plans; e2e second-restart remakes once; unit tests for crash replay |
| SCHED-04 | SATISFIED | Only configured agent profiles remade; person's reported; principal check (limited on `vb serve`, see Notes) |
| SCHED-05 | SATISFIED | README and reference.md Limits |
| CARD-01 | SATISFIED | `reminders.answeredCards` in `src/config.mjs`; off by default; `at` and `timeZone` validated (explicit `null` timeZone accepted, IN-01) |
| CARD-02 | SATISFIED | `recipients()` and `check()` in `src/reminder.mjs` |
| CARD-03 | SATISFIED | `eligible()` gate; day saved before sending |
| CARD-04 | SATISFIED | reference.md section; `reminderLine()` in `check` |

No orphaned requirements: all nine IDs in REQUIREMENTS.md map to Phase 1 and appear in the plans. SCHED-06 is v2 and deferred by D-02.

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Full suite, including the real-board e2e restart and reminder tests | `npm test` (run once) | 267 tests, 267 pass, 0 fail (after 070ed60) | PASS |

### Anti-Patterns Found

None. `TODO`, `FIXME`, `XXX` and `TBD` do not appear in `src/reminder.mjs`, `src/schedules.mjs` or `src/config.mjs`. Review findings CR-01..03, WR-01..05, IN-01, IN-03 and IN-05 are recorded as fixed in `01-REVIEW-FIX.md`; the code and tests reflect them.

### Notes

- The principal check (WR-04) never reports on a local `vb serve` board, where both sides show the same principal, so local remakes still run. Since ffa4d80 it fails closed: a record or `whoami` that shows no principal is reported as `principal`, not remade. It also protects boards with distinct principals. A deleted thread is recognized by `messageNotFound()` (JSON or plain-text reason), and the first failed thread read is logged once; this keeps D-08 (never remade or sent twice) intact, since the cancel/create ordering is unchanged. The limit is documented in `docs/reference.md`.
- Decisions D-01..D-19 were checked against the code and docs for the points above (restart signal D-19, late send D-07, report-not-remake D-06/D-16, tool exclusion D-10, grace hour D-12, one-per-day D-13, check output D-14). The upstream issue draft (D-02) exists as `01-UPSTREAM-ISSUE.md` and is not filed.
- Working tree was clean; nothing was committed by this verification.

### Human Verification

Resolved, see `01-UAT.md`:

1. **IN-02:** a resume wake started only by the reminder posts no 'ended without replying here' line in the card thread; it logs it. Checked in `src/wake/resume.mjs` (`quiet` in `startWake()`, skipped in `checkWakes()`): threads that also carry a post for the agent are still told. The reminder ping still quotes no post text (items carry card numbers only), and tools are still excluded by `eligible()`, so CARD-02 and CARD-03 hold.
2. **Upstream issue:** not filed; duplicate of vercel/board#830 (PR #842, merged, unreleased). SCHED-06 notes this.

### Gaps Summary

No gaps. The phase goal is achieved in the code as it stands after the review fixes. Nothing is open.

---

_Verified: 2026-12-02_
_Verifier: Claude (gsd-verifier)_
