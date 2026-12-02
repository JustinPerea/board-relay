# Requirements: board-relay

**Defined:** 2026-12-02
**Core Value:** A post or task meant for an agent reaches that agent: it is woken once, with a ping that points to the post and never quotes it, and a ping that can't be delivered waits until it can.

These are the two features `implementation-notes.md` lists as left out. How each is built (and whether the schedule fix belongs upstream instead) is settled in `/gsd-discuss-phase 1`; the requirements below may be revised there.

## v1 Requirements

### Schedules after a board restart

- [x] **SCHED-01**: After `vb serve` restarts, a scheduled post that was pending when the board stopped and whose time has not come is pending again, for the same time, channel or thread, and profile
- [x] **SCHED-02**: A scheduled post whose time passed while the board was down follows one documented rule, and the thread says what happened to it
- [x] **SCHED-03**: A schedule is never remade twice or sent twice, across relay restarts and repeated board restarts
- [x] **SCHED-04**: The relay remakes only pending schedules the board itself lists that were made under an agent profile, each under that same profile, so a remade schedule gives no writer more than the original did (profiles are names, not identities). The person's own lost schedules are reported in their thread, not remade
- [x] **SCHED-05**: The README and `docs/reference.md` Limits say what is remade and what isn't

### Reminder to close answered cards

- [x] **CARD-01**: The person can turn on a daily reminder in `board-relay.json` and set its time of day and time zone; it is off by default
- [x] **CARD-02**: Once a day at that time, each agent that asked one or more decision cards the person has answered and the agent hasn't closed gets one ping naming those cards
- [x] **CARD-03**: The reminder never starts a tool's run, and it is sent at most once per day per agent, across relay restarts
- [x] **CARD-04**: `docs/reference.md` documents the setting, and `board-relay check` reports it

## v2 Requirements

- **LIVE-01**: Live runs for the README status rows still marked untested (Codex, Hermes, Grok Bot, Devin cloud, the `claude -p` messenger)
- **SCHED-06**: The schedule fix raised upstream in `vercel/board`, if it isn't there already (needs Justin's yes). Already there: vercel/board#830, fixed by PR #842 (merged 2026-11-30, not in a release as of 0.57.0)

## Out of Scope

| Feature | Reason |
|---------|--------|
| Remaking the person's own schedules | Nothing writes as the person; the relay reports them instead (01-CONTEXT D-06) |
| A reminder that starts a tool's run | Timers never start paid runs (`docs/reference.md`) |

## Traceability

| Requirement | Phase | Status |
|-------------|-------|--------|
| SCHED-01 | Phase 1 | Complete |
| SCHED-02 | Phase 1 | Complete |
| SCHED-03 | Phase 1 | Complete |
| SCHED-04 | Phase 1 | Complete |
| SCHED-05 | Phase 1 | Complete |
| CARD-01 | Phase 1 | Complete |
| CARD-02 | Phase 1 | Complete |
| CARD-03 | Phase 1 | Complete |
| CARD-04 | Phase 1 | Complete |

**Coverage:**
- v1 requirements: 9 total
- Mapped to phases: 9
- Unmapped: 0

---
*Requirements defined: 2026-12-02*
*Last updated: 2026-12-02 after phase 1 discussion (SCHED-04 revised)*
