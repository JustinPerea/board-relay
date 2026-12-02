# Phase 1: Schedule remake and answered-card reminder - Context

**Gathered:** 2026-12-02
**Status:** Ready for planning

<domain>
## Phase Boundary

Two independent features from `implementation-notes.md` "What was left out":

1. **Schedules after a board restart.** The relay remakes the agents' scheduled posts that `vb serve` stopped sending when it restarted, and the person's own lost schedules are reported, not remade.
2. **Reminder to close answered cards.** Once a day, at a time the person sets, each agent that asked decision cards the person has answered and the agent hasn't closed gets one ping naming them.

Requirements: SCHED-01..05 and CARD-01..04 in `.planning/REQUIREMENTS.md`, with SCHED-04 revised by D-03 below.

</domain>

<decisions>
## Implementation Decisions

### What a restart does to schedules (measured 2026-12-02, not assumed)
- **D-01:** On `vb serve` 0.56.1 (the pinned version) and 0.57.0 (the newest), a restart keeps every pending schedule in the board's list but drops its timer. `vb schedules` still lists it (`next in 38s`, then `next due` once its time passes), and it is never sent: not at its time, not after another post, and not after a second restart. In a control run without a restart, the same schedule was sent (`state: "done"`, `sent: 1`). Repro: a throwaway board, `vb schedule general X --in 40s`, stop and start `vb serve`, wait past the time. So the fix is to re-arm what the board still lists. Nothing has to be reconstructed.

### Schedules: approach
- **D-02:** Both. The relay remakes the lost schedules now, and an upstream issue for `vercel/board` is drafted with the repro, for Justin to file or not. The draft goes in this phase folder as `01-UPSTREAM-ISSUE.md`. Filing it is Justin's call, and nothing in this phase files it. The draft must be public-safe: no local user names, paths or session ids. The repro uses a made-up profile.
- **D-03 (revises SCHED-04):** The board's own `vb schedules --json` list is the source of truth for what to remake. It carries `id`, `channel`, `re`, `text`, `labels`, `noSync`, `attachments`, `first`, `every`, `until`, `times`, `sent`, `next`, `state`, `by.profile` and `author`. The relay does not copy schedule contents into its own state when they are created. SCHED-04's "only schedules it saw created" becomes: the relay remakes only schedules the board itself lists as pending, only those made under an agent profile, and each one under that same profile. A remade schedule gives no writer more than the original did. — **Reversibility:** reversible
- **D-04:** "Remake" = cancel the old schedule and schedule it again with the same channel or thread, text, labels and repeat rule, under the profile that made it, at its next time. The new schedule has a new id, so the relay says in the thread once which schedule it remade (old id → new id). Attachments: remake only if the board allows it; otherwise report it like D-06.
- **D-05:** Only after a board restart. A `vb tail` stream that drops and reconnects to the same board process must not remake anything, because that would churn ids for no reason. How to tell a restart from a reconnect is for research and planning (CONCERNS.md: `run()` at `src/relay.mjs:447`, `follow()` at `:486-513`). Remaking a schedule that is still armed would send it twice, so a false positive is worse than a missed restart.
- **D-06:** The person's own lost schedules (no agent profile) are **not** remade. The relay posts one line in the schedule's thread (or channel), for example "your schedule s4 (Fri 09:00) was lost when the board restarted; schedule it again". Nothing writes as the person (Justin, 2026-12-02, keeping the rule in `implementation-notes.md`).

### Schedules: a post due while the board was down
- **D-07:** A one-off schedule whose time passed while the board was down is sent once, late, as soon as it is remade, and the relay adds a line in the thread: "sent late: the board was down at its time (HH:MM)". A repeating schedule carries on at its next time, and missed repeats are skipped, not caught up.
- **D-08:** Never remade twice and never sent twice, across relay restarts (a relay crash mid-remake included) and repeated board restarts. The relay records what it has remade in its state before or while acting, so a replay finds the remake already done. The exact shape is the planner's choice, and it follows the `inflight` pattern for at-least-once vs. exactly-once.

### Reminder: who and what
- **D-09:** The reminder goes to the agent that asked the card. Each such agent gets one ping per day that names its answered, still-open cards by number. It goes through the normal ping path: never quoting post text, held and retried like other pings.
- **D-10:** A tool is never woken by the reminder, since no paid run starts on a timer (`docs/reference.md`). A tool's answered, open cards are listed in the `fallback` agent's reminder instead, when there is a fallback and it is not a tool. If there is no such fallback, they are skipped.
- **D-11:** "Answered and not closed" is read from the board: open tasks in the asks channel that carry `kind=decision` and `replied=yes`. `state.repliedAt` alone is not enough, because it is lost when `state.json` is deleted and it doesn't record closing. `repliedAt` (or the reply's time on the board) is used only for the age rule in D-12. Pruning `repliedAt` for closed cards (CONCERNS.md: it grows forever today) is in scope, since this feature is its first reader.

### Reminder: when
- **D-12:** Off by default. Once turned on, the default time is 09:00 in the machine's time zone. The config takes another `HH:MM` and an optional IANA time zone (e.g. `"Europe/Berlin"`). Only cards answered more than an hour before the reminder count, so a card answered at 08:55 isn't nagged at 09:00.
- **D-13:** At most one reminder per agent per local day, across relay restarts (a state key per agent with the last day sent). If the relay wasn't running at the set time, it sends on its first tick after that time on the same day, and never for a day already past.
- **D-14:** `board-relay check` prints the setting (off, or the time and zone, with the next send time) and refuses an invalid time or an unknown time zone.

### Settled after research (Claude, 2026-12-02, within the decisions above)
- **D-15:** A repeating schedule with `--times N` is remade with `N - sent - skipped` runs left, so it ends where it would have (follows D-07: missed repeats are skipped, not shifted). `until` keeps its original end time.
- **D-16:** Only schedules whose `by.profile` names an agent in the config are remade. A lost schedule under a profile the config doesn't name is reported like the person's (D-06), because the relay acts only for configured agents (the same rule as `from=` labels in `ARCHITECTURE.md`).
- **D-17:** Attachments are remade: download them with `vb download`, then attach them to the new schedule. If that fails, the schedule is reported like D-06 rather than remade without its file.
- **D-18:** Notes for a schedule with a thread (`re` set) go in that thread. A remade channel schedule (no thread yet) is only logged, since its post will arrive as usual. A lost channel schedule that is reported (D-06, D-16) gets one relay line in that channel, because otherwise nobody learns of it. The "sent late" note (D-07) is a reply in the new post's thread once it is sent. A schedule in the asks channel (`channels.asks`) is never reported there, since that channel holds only decision cards: its report goes to the log and to the fallback agent through `tellFallback()`.
- **D-19 (restart rule, from research):** `vb whoami --json` returns `expiresAt`, the expiry of the token `vb serve` signs at each start (`setExpirationTime("30d")`, `node_modules/@vercel/board/dist/serve-*.mjs`). A changed `expiresAt` with `source: "vb serve"` is the restart signal. The first probe only records it. Only schedules with `createdAt` before the new start (`expiresAt - 30d`) are remade. An e2e test pins the 30-day constant, so a `@vercel/board` bump that changes it fails loudly.

### Claude's Discretion
- Config key names and shape (for example `reminders.answeredCards: { "enabled": true, "at": "09:00", "timeZone": "..." }`), validated in `src/config.mjs` beside `timing`.
- Ping wording for the reminder and the thread lines for D-04, D-06 and D-07, in the voice of the existing pings in `src/ping.mjs`.
- Restart detection (D-05), within its rule that a false positive is worse than a miss.
- Whether a reminder still held for an away agent is replaced by the next day's, rather than queued beside it (no pile-up).
- How each feature gets its own state key and `tick()` branch, so the two plans touch disjoint code where possible (ROADMAP parallelism note).

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project rules and current behavior
- `ARCHITECTURE.md` — parts, one event's path, design decisions (pings never carry post text; tools follow stricter rules), pitfalls (schedule timers live in `vb serve`)
- `implementation-notes.md` — "What was left out" (both features), "No test reaches a model", the review-fix history
- `docs/reference.md` — Wakes, Decision cards (`replied=yes`, closing), Configuration (`timing`, `fallback`, `channels.asks`), Limits (schedules line, profiles are names)
- `README.md` — routing table ("An agent's own scheduled post is sent"), Limits
- `.planning/REQUIREMENTS.md` — SCHED-01..05, CARD-01..04

### Codebase map
- `.planning/codebase/CONCERNS.md` — "Schedules lost when `vb serve` restarts" and "Daily reminder to close answered decision cards", with file:line for every touch point
- `.planning/codebase/ARCHITECTURE.md` — state persistence and the tick loop, where the new state and timers attach
- `.planning/codebase/TESTING.md` — test layout, fake board and adapters, injectable clock

### Upstream
- `node_modules/@vercel/board` 0.56.1 — `vb schedules --json`, `vb schedule ... --at/--every/--until/--times`, `vb schedule cancel`; schedule timers in `dist/local-*.mjs` (scheduler arm/drain)

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `relayBoard()` / `run(args, { as })` in `src/vb.mjs`: every board read and write; add `schedules` and the asks-channel task query here.
- `routeSchedule()` (`src/route.mjs:177-188`) and `holdScheduled()` (`src/queue.mjs:23`): how a sent scheduled post already pings its agent. A remade schedule's post must route the same way.
- `pingText()` / `wakePrompt()` in `src/ping.mjs`: ping wording; the scheduled-post ping already tells agents to act only on a note they remember leaving.
- `tellFallback()` (`src/relay.mjs:331-344`): how the fallback agent is told things.
- Injectable `clock` (`src/relay.mjs:37`) and the fake board and adapters in `test/relay.test.mjs`: day rollover and restart can be tested without real time.
- `test/e2e.test.mjs` starts its own `vb serve`, and can stop and restart it for a real restart-and-remake test.

### Established Patterns
- State in `<stateDir>/state.json`, shape from `emptyState()` (`src/queue.mjs:6-8`), saved by `tick()`. The cursor advances only after an event is handled, and `inflight` goes back to `held` on restart (at-least-once).
- Each delivery step has a time limit, and slow work runs beside the one-second `tick()` under a `busy.*` flag, never blocking it.
- Every behavior change ships with tests, and docs change in the same commit.

### Integration Points
- `Relay.run()` reconnect loop (`src/relay.mjs:447`) and `follow()` (`:486-513`): where a board restart becomes visible.
- `tick()` (`src/relay.mjs:460-484`): where the daily reminder check runs.
- `src/config.mjs`: the reminder setting; `board-relay check` (`bin/board-relay.mjs`) reports it.

</code_context>

<specifics>
## Specific Ideas

- The restart repro from D-01 should become the e2e test: schedule, restart the board, check that it is listed and then sent once.
- Thread lines are short and factual: which schedule, what happened, what the person or agent should do.

</specifics>

<deferred>
## Deferred Ideas

- Filing the upstream issue on `vercel/board` (SCHED-06): drafted in this phase, filed only with Justin's yes.
- Moving to `@vercel/board` 0.57.0: it doesn't fix schedules (D-01), so it isn't needed for this phase; a separate bump if wanted.
- CONCERNS.md items outside this phase (`vb tail` stderr dropped, no reconnect backoff, silently skipped bad lines): candidates for a later phase. Restart detection may touch the reconnect loop, but only as far as D-05 needs.

</deferred>

---

*Phase: 01-schedule-remake-and-answered-card-reminder*
*Context gathered: 2026-12-02*
