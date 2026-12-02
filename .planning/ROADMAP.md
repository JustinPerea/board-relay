# Roadmap: board-relay

## Overview

This milestone adds the two features `implementation-notes.md` lists as left out: remaking scheduled posts that `vb serve` drops on a restart, and a daily reminder to agents about decision cards the person has answered and the agent hasn't closed. The coordinator scoped it as one phase. The two features are independent of each other.

## Phases

- [x] **Phase 1: Schedule remake and answered-card reminder** - Scheduled posts survive a board restart, and agents get a daily nudge to close answered decision cards (completed 2026-12-02)

## Phase Details

### Phase 1: Schedule remake and answered-card reminder
**Goal**: A person running the relay no longer loses scheduled posts to a board restart, and agents are reminded once a day to close decision cards the person has answered, without the relay ever starting a paid model run on a timer.
**Depends on**: Nothing (first phase)
**Requirements**: SCHED-01, SCHED-02, SCHED-03, SCHED-04, SCHED-05, CARD-01, CARD-02, CARD-03, CARD-04
**Success Criteria** (what must be TRUE):
  1. After the board is restarted, a scheduled post that was pending and not yet due is pending again for the same time, target and profile, with no action from the person, and it is never remade or sent twice across relay restarts and repeated board restarts.
  2. A scheduled post whose time passed while the board was down is handled by one documented rule, and the thread says what happened to it. The relay remakes only schedules it saw created, and a remade schedule gives no writer more than the original did.
  3. With the reminder turned on in `board-relay.json` (off by default), each agent that asked decision cards the person has answered and the agent hasn't closed gets one ping per day at the configured time and time zone, naming those cards, and no more than one per day across relay restarts.
  4. The reminder never starts a tool's run, and `board-relay check` reports the reminder setting.
  5. The README and `docs/reference.md` say what is remade after a restart and what isn't, and document the reminder setting.

**Plans**: 3/3 plans complete

Plans:
**Wave 1**
- [x] 01-01-PLAN.md — (wave 1) Schedules after a board restart: restart probe, remake under the same profile, late sends, reports, docs, draft upstream issue (SCHED-01..05)
- [x] 01-02-PLAN.md — (wave 1) Daily reminder to close answered decision cards: config, ping, check line, docs (CARD-01..04)

**Wave 2** *(blocked on Wave 1 completion)*
- [x] 01-03-PLAN.md — (wave 2) Integration: both hooks in one tick, ARCHITECTURE.md, implementation-notes.md, README reminder row, full suite

**Parallelism note for the planner**: the schedule remake (SCHED-01..05) and the reminder (CARD-01..04) are independent of each other. Put them in separate plans that touch disjoint files so they can run in parallel. Both touch shared relay state, so each plan should own its own state key and its own tick branch, and any shared edit points (`emptyState()` in `src/queue.mjs`, `tick()` in `src/relay.mjs`, `src/vb.mjs`) need a merge-safe split or a single owner. The documentation updates for each feature stay inside its own plan.

## Progress

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Schedule remake and answered-card reminder | 3/3 | Complete    | 2026-12-02 |
