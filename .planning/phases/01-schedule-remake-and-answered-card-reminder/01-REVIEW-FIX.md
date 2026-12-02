---
phase: 01-schedule-remake-and-answered-card-reminder
fixed_at: 2026-12-02T23:30:00Z
review_path: .planning/phases/01-schedule-remake-and-answered-card-reminder/01-REVIEW.md
iteration: 1
findings_in_scope: 11
fixed: 11
skipped: 0
status: all_fixed
---

# Phase 1: Code Review Fix Report

**Fixed at:** 2026-12-02
**Source review:** `.planning/phases/01-schedule-remake-and-answered-card-reminder/01-REVIEW.md`
**Iteration:** 1

**Summary:**
- Findings in scope: 11 (CR-01..03, WR-01..05, plus IN-01, IN-03, IN-05 as directed)
- Fixed: 11 (plus one addition outside the review)
- Skipped: 0 in scope; IN-02, IN-04 and IN-06 were left out of scope as directed (below)

**Verification:** every fix has a test. `npm test` was run in the main checkout (no worktree: the hand-rolled worktree has no `node_modules`) after the last code change: 265 tests, 265 pass, including `test/e2e-restart.test.mjs` against a real `vb serve`. Measurements were taken on a throwaway `vb serve` (port 4300, `@vercel/board` 0.56.1), stopped by its PID with its folder deleted. No model CLI was run.

## Measurements (0.56.1)

- **Stops:** the board refuses more than one of `--until`, `--for`, `--times` at create ("pick one stop"). `--for 3h` is stored as `until` with `times: null`. A stored record therefore never holds both `times` and `until`.
- **Cancel:** `vb schedule cancel <id> --json` prints `{schedule, outcome}`. `outcome` is `canceled` for a pending schedule and `unchanged` for an already-canceled or a done one (exit 0 each time). A canceled record holds `canceled: {by: {actor, principal, profile}, reason}` naming whoever canceled it (the relay, the agent, or the person with `profile: null`).
- **Principal:** a record carries `by: {actor, principal, profile}` and no stored `can`. On a `vb serve` board every profile has the same principal (the signed-in user's), whether it was made by the relay or another profile. `vb whoami --json` returns the relay's `principal` and its `can`.
- **Deleted thread:** `vb read <missing id> --json` exits 1 with `reason: message_not_found` on stderr.

## Fixed Issues

### CR-01: A schedule with both `times` and `until` is remade without `until` and sends past its end

**Files modified:** `src/schedules.mjs`, `test/schedules.test.mjs`, `implementation-notes.md`
**Commit:** 961f9e6
**Applied fix:** The review's "pass both flags" would be refused by the board, so the remake passes one stop: `--until` when the last of the remaining runs (`newNext + (remaining - 1) * every`) would fall after `until`, else `--times`. Unit tests cover both orders, the tie, and the review's 12:30 case. No e2e assertion is possible, because the board cannot produce a record with both. Status: fixed, requires human verification (logic).

### CR-02: A channel schedule in a nested channel is canceled, then dropped with only a log line

**Files modified:** `src/schedules.mjs`, `test/schedules.test.mjs`, `implementation-notes.md`
**Commit:** fdabe2b
**Applied fix:** `CHANNEL_RE` is the board's own rule. A channel schedule with an unusable name is checked in `cancelPhase()` before any download or cancel, reported (new `channel` reason in `lostLine()` and `asksWhy()`), and left pending. Tests: `www/production` is remade; four bad names are never canceled.

### CR-03: A cancel by anyone is taken as the relay's own, so an owner-canceled schedule can be remade

**Files modified:** `src/schedules.mjs`, `test/schedules.test.mjs`, `test/phase1-coexist.test.mjs`, `test/e2e-restart.test.mjs`, `implementation-notes.md`
**Commit:** 6683bb9
**Applied fix:** The cancel runs with `--json`. The create follows only when the answer says `canceled` or the record's `canceled.by.profile` is the relay. Any other canceled record (live, replayed, or seen again in the create phase) ends the plan as `owner-canceled` with a log line and nothing posted. Both fake boards now return the real answer and record `canceled.by`; the e2e test asserts the real board names the relay. Status: fixed, requires human verification (logic).

### WR-01: Plans that end after the cancel are only logged, and the schedule disappears

**Files modified:** `src/schedules.mjs`, `src/vb.mjs`, `test/schedules.test.mjs`, `test/e2e-restart.test.mjs`, `implementation-notes.md`
**Commit:** d992ea3
**Applied fix:** `unconfigured`, `channel` and `failed` endings go through the report (new lines in `lostLine()` and `asksWhy()`), as `ended` and `attachment` already did. Counters are separate (`createTries`, `reportTries`). Deviation from the review's fix: a deleted thread's read fails with `message_not_found`, so counting only successful reads would never find a deleted thread. `readThread()` now returns `gone: true` for that answer; other failed reads are retried without limit and are never counted as gone. An e2e test pins `gone` against the real board.

### WR-02: Remade attachments are renamed, and two files can collide

**Files modified:** `src/schedules.mjs`, `test/schedules.test.mjs`, `implementation-notes.md`
**Commit:** 85df3e4
**Applied fix:** Each download goes in its own numbered folder and keeps its basename.

### WR-03: Downloaded attachment copies are left in the temp folder on several paths

**Files modified:** `src/schedules.mjs`, `test/schedules.test.mjs`, `implementation-notes.md`
**Commit:** b8fa9a6
**Applied fix:** `advance()` drops a plan's files whenever it reaches `done`; the first check of a process removes `br-sched-*` folders over a day old. Tests cover three endings and the sweep.

### WR-04: The remake checks the profile name only, not the principal that made the schedule

**Files modified:** `src/schedules.mjs`, `test/schedules.test.mjs`, `docs/reference.md`, `implementation-notes.md`
**Commit:** bc49750
**Applied fix:** `probe()` keeps the relay's `principal` from `whoami`. A record whose `by.principal` differs is reported as `principal` and not remade. **Finding:** the measured fields carry little on a local board: all profiles share one principal, and no stored `can` is shown, so the check never fires on `vb serve`. When either side shows no principal, there is nothing to compare and the remake goes ahead as before. The check protects boards where profiles come from different principals.

### WR-05: The asks-channel report reaches the fallback as a "ping was not delivered" message

**Files modified:** `src/relay.mjs`, `src/schedules.mjs`, `test/schedules.test.mjs`, `implementation-notes.md`
**Commit:** 56d96db
**Applied fix:** New `Relay.tellFallbackNotice()` sends `asksNotice()` (the relay could not remake schedule X after a board restart, why, and "tell the owner it is gone") to a claude-session or command fallback whose wake is enabled, through `serial()`. A `Read:` line appears only for a thread id. It calls the adapters directly like `tellFallback()` does (not `attempt()`, which builds a ping from items). Schedule text is never quoted.

### IN-01: An explicit `"timeZone": null` is refused, though null is the default

**Files modified:** `src/config.mjs`, `test/reminder.test.mjs`, `test/check-reminder.test.mjs`, `docs/reference.md`, `implementation-notes.md`
**Commits:** a09ca9d, 86a2172 (docs)
**Applied fix:** `null` loads and means the machine's zone.

### IN-03: The reminder's close command names only the first card

**Files modified:** `src/ping.mjs`, `test/reminder.test.mjs`, `implementation-notes.md`
**Commit:** 93df515
**Applied fix:** One card keeps its concrete commands; several cards get one `<card>` template with "do this for each card".

### IN-05: `onSent()` reads the schedule id only from `message.schedule`

**Files modified:** `src/schedules.mjs`, `test/schedules.test.mjs`, `implementation-notes.md`
**Commit:** 458de43
**Applied fix:** `(msg.schedule ?? ev.payload?.schedule)?.id`, as `routeSchedule()` reads it.

## Addition outside the review

### Guard the profile name in the `unconfigured` line

**Files modified:** `src/schedules.mjs`, `test/schedules.test.mjs`
**Commit:** a5033d6
**Applied fix:** Requested by the coordinator after the commit security hook: the `unconfigured` thread line from WR-01 now puts the profile in backticks only when `validProfile()` accepts it, and otherwise says "its profile". A test uses a name with a backtick and a newline.

## Skipped Issues

Not in the requested scope, skipped on the coordinator's instruction:

- **IN-02** (reminder can start a headless run for an agent not marked `tool`): an open question for the owner.
- **IN-04** (over 1000 answered, open cards stop the reminder): left as is.
- **IN-06** (twin search compares unfiltered labels): left as is; the board refuses control characters in labels at creation, so it cannot occur on 0.56.1.

---

_Fixed: 2026-12-02_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
