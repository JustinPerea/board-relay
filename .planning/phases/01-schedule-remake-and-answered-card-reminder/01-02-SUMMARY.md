---
phase: 01-schedule-remake-and-answered-card-reminder
plan: 02
subsystem: infra
tags: [reminder, decision-cards, time-zones, intl, tick-loop, vb-tasks]

requires: []
provides:
  - "reminders.answeredCards setting (enabled, at, timeZone), off by default"
  - "src/reminder.mjs: a daily ping to the agents with answered, open decision cards"
  - "board-relay check line for the setting and the next send"
  - "pruning of state.repliedAt for closed cards"
affects: [01-03, relay-state, docs-reference]

actuals:
  tokens: 12408
  tasks: 3
  commits: 4
commits: 4
plan_head_before: 13dcce27aba7bc191b4bb84f384049b72a08454c
plan_head_after: 4a37d4e0bb83a1d95a5c86e51aa680a1e529c82c

tech-stack:
  added: []
  patterns:
    - "A timed feature lives in its own module with its own state key, hooked into Relay.tick() by one line"
    - "Wall-clock days and times through Intl.DateTimeFormat, tested with an injected clock"

key-files:
  created:
    - src/reminder.mjs
    - test/reminder.test.mjs
    - test/e2e-reminder.test.mjs
    - test/check-reminder.test.mjs
  modified:
    - src/config.mjs
    - src/ping.mjs
    - src/relay.mjs
    - bin/board-relay.mjs
    - docs/reference.md
    - board-relay.example.json

key-decisions:
  - "A delivery that fails or throws is retried that day; one that runs past the delivery time limit is not, because it may still arrive"
  - "A retry lists the answered cards again and leaves out closed ones, and checks again that the agent may be woken"
  - "repliedAt is pruned only for keys recorded before the listing, and only after a complete listing"

patterns-established:
  - "A reminder ping names cards by number, carries no post text, and says it is not the owner's word or approval"

requirements-completed: [CARD-01, CARD-02, CARD-03, CARD-04]

coverage:
  - id: D1
    description: "The reminder is off by default and takes a time and a time zone; invalid values are refused"
    requirement: "CARD-01"
    verification:
      - kind: unit
        ref: "test/reminder.test.mjs#reminder off by default makes no board call"
        status: pass
      - kind: integration
        ref: "test/check-reminder.test.mjs"
        status: pass
    human_judgment: false
  - id: D2
    description: "Once a day each asking agent gets one ping naming its answered, open cards"
    requirement: "CARD-02"
    verification:
      - kind: unit
        ref: "test/reminder.test.mjs#at 09:00 Berlin a session agent gets one ping naming its answered card"
        status: pass
      - kind: e2e
        ref: "test/e2e-reminder.test.mjs#a card labeled replied=yes is listed with its asker until its task is completed"
        status: pass
    human_judgment: false
  - id: D3
    description: "No tool is woken by the reminder, and an agent gets at most one a day across relay restarts"
    requirement: "CARD-03"
    verification:
      - kind: unit
        ref: "test/reminder.test.mjs#a tool's answered card goes into the fallback's reminder, and the tool is not woken"
        status: pass
      - kind: unit
        ref: "test/reminder.test.mjs#a relay restart sends nothing more the same day, and one the next day"
        status: pass
      - kind: unit
        ref: "test/reminder.test.mjs#a waiting reminder never wakes an agent that has since been marked a tool"
        status: pass
    human_judgment: false
  - id: D4
    description: "docs/reference.md describes the setting and board-relay check reports it"
    requirement: "CARD-04"
    verification:
      - kind: integration
        ref: "test/check-reminder.test.mjs#check says the time, the zone and the next send"
        status: pass
    human_judgment: false
  - id: D5
    description: "Wording of the reminder ping and of the reference section"
    verification: []
    human_judgment: true
    rationale: "Whether the text reads well to the person and to an agent is a judgment the tests do not make"

duration: 16min
completed: 2026-12-02
status: complete
---

# Phase 1 Plan 2: Answered-card reminder Summary

**The relay can ping each agent once a day, at a set time and zone, about the decision cards the person has answered and the agent has not closed. It is off by default and never wakes a tool.**

## Performance

- **Duration:** about 16 min
- **Started:** 2026-12-02T21:06:32Z
- **Completed:** 2026-12-02T21:22Z
- **Tasks:** 3 of 3
- **Files changed:** 10

## Accomplishments

- `src/reminder.mjs` reads answered, open cards from the board and sends one ping per agent per local day through the normal delivery path.
- A tool's cards go into the fallback agent's reminder, or are skipped with a log line.
- An undelivered reminder is retried that day and replaced by the next day's.
- A complete listing prunes `state.repliedAt`, which grew without limit before.
- `board-relay check`, `docs/reference.md` and the example config cover the setting.
- `npm test`: 208 tests, 208 pass. The baseline before this plan was 170.

## Task Commits

1. **Task 1: reminder to a session agent** - `73b774d` (feat)
2. **Task 2: recipients, retry and prune** - `f4c67d2` (test), `76e1ddb` (feat)
3. **Task 3: check line, docs, example config** - `4a37d4e` (feat)

The plan metadata commit holds this file alone.

## TDD record (Task 2)

- **RED command:** `node --import ./test/setup/no-live-models.mjs --test --test-reporter=tap test/reminder.test.mjs`
- **Result:** exit 1; 30 tests, 20 pass, 10 fail.
- **Target:** "a tool's answered card goes into the fallback's reminder, and the tool is not woken"; `gsd` evidence check returned `RED_EVIDENCE_OK` (target_test_failed). The test ran and failed on the planned assertion: the tool's cards were missing from the fallback's ping.
- **Other failures:** the no-fallback skip note, the non-tool resume and webhook case, wake off, retry, past-day drop, closed-cards drop, non-retryable failure, throw, and prune.
- **Already passing on Task 1 code, kept as pins:** the age rule, ordering, same-day restart, DST, next-day replacement and the unknown `from=` label.
- **GREEN:** `76e1ddb`. No refactor commit.

## Files Created/Modified

- `src/reminder.mjs` - time-of-day logic, the card listing, recipients, send, retry, prune
- `src/config.mjs` - `REMINDERS` defaults, `canonicalZone`, validation
- `src/ping.mjs` - the reminder's text, kept apart from the person's posts and news
- `src/relay.mjs` - two added lines: the import and `reminder.tick(this)`
- `bin/board-relay.mjs` - the `reminder` line in `check`
- `docs/reference.md` - a Configuration row and "Reminder to close answered cards"
- `board-relay.example.json` - the setting, turned off
- `test/reminder.test.mjs`, `test/e2e-reminder.test.mjs`, `test/check-reminder.test.mjs`

## Decisions Made

- A delivery that fails or throws is retried every `timing.retrySeconds` that day. A delivery that runs past the time limit is not retried, since it may still arrive (D-13).
- Reminders to different agents are sent concurrently. `recipients` takes an optional `note` callback, and `tick` returns its promise so tests can wait on it.
- The listing stops at 20 pages (1000 cards) and treats that as truncated, so nothing is pruned.
- Pruning happens only while the reminder is enabled.
- A waiting reminder costs one `vb tasks` call per `retrySeconds`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The e2e test's `ask` command lacked `--blocking`**
- **Found during:** Task 2
- **Issue:** `agent-board ask` refused the command as written in the plan.
- **Fix:** added `--blocking nothing`.
- **Files:** `test/e2e-reminder.test.mjs` - **Commit:** `76e1ddb`

**2. [Rule 2 - Missing critical] Checks on a retry**
- **Found during:** Task 2
- **Issue:** a reminder held for a retry could name a card closed since, or wake an agent that a config reload had turned into a tool. A waiting entry could also be sent twice after a crash.
- **Fix:** the retry lists again and drops closed cards, eligibility is checked at send time, and the entry is removed and saved before the send.
- **Files:** `src/reminder.mjs`, `test/reminder.test.mjs` - **Commits:** `f4c67d2`, `76e1ddb`

**3. [Rule 2 - Missing critical] Two guards on board data**
- **Found during:** Task 2
- **Issue:** a `from=` label such as `constructor` would match an inherited object key. A reply recorded while the listing ran could be pruned.
- **Fix:** `Object.hasOwn` on the asker; only keys recorded before the listing are pruned.
- **Files:** `src/reminder.mjs` - **Commit:** `76e1ddb`

**4. [Test setup] The `check` test seeds the saved reminder day**
- **Found during:** Task 3
- **Issue:** with no saved day and the clock past 09:00, the next send is the current minute, so an assertion ending in `09:00` would depend on the hour the tests run.
- **Fix:** the test writes today's Berlin date into `state.json`.
- **Files:** `test/check-reminder.test.mjs` - **Commit:** `4a37d4e`

**Total deviations:** 4 (1 blocking, 2 missing critical, 1 test setup). All stay inside the plan's files.

## Issues Encountered

- **For 01-03 or a later plan:** a non-tool agent with a `resume` wake that ends its reminder turn without replying gets the existing `checkWakes()` notice ("I resumed ... ended without replying here") in the card threads. This was not changed, since it is outside this plan. The reference section states the behavior. Whether a reminder should be exempt is a decision for the person.
- A security hook flagged that the reminder trusts the `from=` label and `replied=yes` read from the board. Left as designed: D-11 requires reading the board (`repliedAt` is lost with `state.json`), and `from=` follows the existing rule for configured agents. A forged label can only send a configured non-tool agent a ping of card numbers that says it approves nothing.
- `node_modules` was missing in the worktree; `npm ci` was run.

## Known Stubs

None.

## User Setup Required

None. The reminder stays off until `reminders.answeredCards.enabled` is set to `true` in `board-relay.json`.

## Next Phase Readiness

- `src/relay.mjs` gained two lines only, so merging with plan 01-01 should be small. `docs/reference.md` changed in Configuration and Decision cards, not in Limits.
- `STATE.md`, `ROADMAP.md` and `REQUIREMENTS.md` were not edited; the orchestrator owns them.

## Self-Check: PASSED

- The four created files exist.
- `73b774d`, `f4c67d2`, `76e1ddb` and `4a37d4e` are ancestors of the branch head.
- `npm test` passed (208 of 208) on the content of `4a37d4e`.

---
*Phase: 01-schedule-remake-and-answered-card-reminder*
*Completed: 2026-12-02*
