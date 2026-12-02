---
last_mapped_commit: e747496bf4358bad26a46e76de16c840f14a2365
last_mapped_at: 2026-12-02
---
<!-- refreshed: 2026-12-02 -->
# Architecture

**Analysis Date:** 2026-12-02

The authoritative architecture document for agents is `ARCHITECTURE.md` at the repo root. This file summarizes it for planning and adds file-level detail. Where the two differ, the root file wins.

## System Overview

```text
┌─────────────────────────────────────────────────────────────┐
│  vb serve (@vercel/board)  - the board, SQLite in `.board/`  │
│  API on 127.0.0.1:4100, inspector page (themed by src/theme) │
└───────────────┬───────────────────────────▲─────────────────┘
                │ vb tail --json --after N  │ vb read/post/react/label (as `relay`)
                ▼                           │
┌─────────────────────────────────────────────────────────────┐
│  Relay (`src/relay.mjs`)  follow → onEvent → held → deliver  │
│  tick() every 1 s: flush, save, retry, check wakes           │
├──────────┬──────────┬──────────┬──────────┬─────────────────┤
│ route    │ limits   │ queue    │ ping     │ vb              │
│ route.mjs│ limits.mjs│queue.mjs│ ping.mjs │ vb.mjs          │
└──────────┴──────────┴──────────┴──────────┴─────────────────┘
                │ attempt()
                ▼
┌─────────────────────────────────────────────────────────────┐
│  Wake adapters `src/wake/`: command, claude-session,         │
│  resume, webhook                                             │
└─────────────────────────────────────────────────────────────┘
                │
                ▼
┌─────────────────────────────────────────────────────────────┐
│  Agents (processes, Claude Code sessions, tools, webhooks)   │
│  post back with `bin/agent-board.mjs` → `src/guard.mjs`      │
└─────────────────────────────────────────────────────────────┘
        State on disk: `<stateDir>/state.json`, `relay.log`, `lock`
        (stateDir defaults to `.board-relay/`, set in `board-relay.json`)
```

## Component Responsibilities

| Component | Responsibility | File |
|-----------|----------------|------|
| Relay | Follows `vb tail`, routes events, holds, delivers, persists state | `src/relay.mjs` |
| route | Pure: which agents an event is for and the item each gets (`route`, `routeAgentPost`, `routeHandoff`, `routeSchedule`) | `src/route.mjs` |
| ping | Pure: ping and wake-prompt text (thread numbers and commands, never post text) | `src/ping.mjs` |
| queue | Pure functions over saved state: `emptyState`, `enqueue`, `holdScheduled`, `dropClosed`, backoff, `waitingLines` | `src/queue.mjs` |
| limits | Pure: limits on agents waking agents (per thread, per hour, cooldown) | `src/limits.mjs` |
| vb | Runs the installed `vb` CLI against the configured board as the `relay` profile; `relayBoard(cfg)` is the board interface | `src/vb.mjs` |
| config | Loads and normalizes `board-relay.json`; only place a board's details live | `src/config.mjs` |
| wake adapters | One per way to reach an agent | `src/wake/command.mjs`, `claude-session.mjs`, `resume.mjs`, `webhook.mjs` |
| guard | Rules agents post under, decision cards, tool session labels | `src/guard.mjs` |
| proc | Stopping process groups; process tree and open files (`ps`, `lsof`) | `src/proc.mjs` |
| theme | `page.js` appended to the inspector bundle by `apply.mjs` | `src/theme/` |
| CLI | `board-relay` (run, setup, check, status/waiting, ping, sessions, theme, init) | `bin/board-relay.mjs` |
| agent CLI | `agent-board`: what agents run to read and post | `bin/agent-board.mjs` |

## Pattern Overview

**Overall:** Single-process event-driven relay with a pure-function core and swappable I/O edges.

**Key Characteristics:**
- Pure decision modules (`route`, `ping`, `queue`, `limits`) hold the logic; `Relay` is the only stateful orchestrator.
- All outside-world access is injectable in the `Relay` constructor: `board`, `adapters`, `clock`, `note` (`src/relay.mjs`). Tests use fakes (`test/relay.test.mjs`).
- Events are handled strictly in order; delivery is serialized per agent.
- At-least-once delivery: a crash may repeat a ping, never lose one.
- ES modules, Node >= 22.20, a single dependency (`@vercel/board`).

## Layers

**Edge (CLI):**
- Purpose: parse commands, build `Relay`, print results
- Location: `bin/board-relay.mjs`, `bin/agent-board.mjs`
- Depends on: `src/config.mjs`, `src/relay.mjs`, `src/guard.mjs`, `src/vb.mjs`

**Orchestration:**
- Purpose: event loop, hold/deliver/retry, persistence
- Location: `src/relay.mjs`
- Depends on: route, queue, limits, ping, vb, wake adapters, config

**Decision (pure):**
- Location: `src/route.mjs`, `src/queue.mjs`, `src/limits.mjs`, `src/ping.mjs`
- Contains: functions over events, config and state; no I/O

**Adapters (I/O):**
- Location: `src/wake/*.mjs`, `src/vb.mjs`, `src/proc.mjs`
- Contains: process spawning, HTTP (webhook), `ps`/`lsof`

## Data Flow

### One event (primary path)

1. `follow()` spawns `vb tail --json --after <cursor>`, parses lines, skips cursors already seen, and chains `onEvent()` on a promise so events run in order (`src/relay.mjs:486`).
2. `onEvent()` (`src/relay.mjs:97`) reads the thread when needed, then calls `route()` (person's actions), `routeAgentPost()` + `admitAgentPosts()` (agent posts, held to `src/limits.mjs`), `routeHandoff()` (task news), `routeSchedule()` (an agent's own scheduled post). A closing task drops waiting items about its thread (`queue.dropClosed`, `dropClosedHeld`).
3. Items gather per agent in `state.held` until `quietSeconds` of quiet or `maxHoldSeconds` after the first. Agents in `agentPosts.cooldownSeconds` keep agent-post-only items.
4. `flushHeld()` moves ready items into `state.inflight` and calls `deliver()` through `serial()` (one send per agent at a time, 15 min cap). `attempt()` picks the adapter; adapters return `{ok}` or `{ok:false, why, retry, busy}`. `deliver()` turns that into the bell reaction, a thread line, a `pending` entry, and a note to the fallback agent.
5. The cursor advances only after `onEvent()` finishes, and is saved with `held` and `inflight`.

### The tick loop

`follow()` starts `setInterval(() => this.tick(reload), 1000)` for as long as the `vb tail` child lives (`src/relay.mjs:493`). `tick()` (`src/relay.mjs:460`) is guarded by `busy.tick` and does, in order:
1. `reload()` re-reads `board-relay.json` when its stamp changed (keeps the old config on a parse error).
2. `flushHeld()` sends ready held items.
3. `save()` writes state.
4. If `state.pending` is non-empty, no retry is running and 30 s passed since `lastRetry`: start `retryPending()` in the background (`busy.retry`).
5. If `state.waking` is non-empty and no check is running: start `checkWakes()` in the background (`busy.wakes`).
Slow retries and wake checks never block the tick. When the stream ends (board restarted), `run()` waits 3 s and calls `follow()` again; ticks pause during the gap and resume with the next stream. On shutdown `run()` does `flushHeld(true)`, awaits all `chains`, `save()`, then releases the lock.

### State persistence

- File: `<stateDir>/state.json` (`stateDir` from config, default `.board-relay/`, resolved in `src/config.mjs:180`). Written by `save()` to `state.json.tmp` then `renameSync`, and only when the JSON text changed (`this.saved` cache). `load()` reads it at `run()` start; a missing or bad file gives `queue.emptyState()`.
- Shape (`queue.emptyState()` in `src/queue.mjs:6`):
  `{ cursor, held, inflight, pending, waking, webhookLast, goneSince, repliedAt, agentPosts: { threads, recent, woke, hourNotice } }`
  - `cursor`: string id of the last fully handled event; passed as `--after` on (re)connect.
  - `held`: `agent -> {items, first, last}` pings still gathering.
  - `inflight`: sends handed to an adapter without an answer yet. `load()` pushes their items back into `held` and clears `inflight`.
  - `pending`: undeliverable pings waiting for retry (`{agent, items, since, tried, why}`); dropped only when the task closes or the agent is gone past `goneGraceSeconds`.
  - `waking`: tool runs started by the `resume` adapter and still being followed.
  - `webhookLast`, `goneSince`, `repliedAt`, `agentPosts`: per-feature bookkeeping.
- Other files in `stateDir`: `relay.log` (append-only, via `log()`), `lock` (JSON `{pid, start}`; `lock()` refuses a second relay and clears a stale lock), `wakes/` (tool run logs, pruned after 7 days by `resume.pruneWakeLogs`).
- Merge rule on load: `{ ...emptyState(), ...parsed }`, so a new top-level key added to `emptyState()` appears with its default in older state files. Nested keys inside an existing object are not merged.

### Scheduled posts (current behavior)

`vb serve` keeps schedule timers in its own process, so a board restart drops pending scheduled posts and the relay does not remake them (root `ARCHITECTURE.md`, Pitfalls). The relay only reacts when the board sends a scheduled post: `routeSchedule()` (`src/route.mjs:177`) yields a `kind: 'schedule'` item; `queue.holdScheduled()` keeps one pending ping per schedule id for an absent agent; `deliver()` splits schedule items from other items and sends them quietly.

### Where a later phase attaches (remaking scheduled posts after a board restart, a daily reminder)

- New persistent state: add a top-level key to `emptyState()` in `src/queue.mjs` (it survives old files through the load merge) and read/write it only through `this.state` in `src/relay.mjs` so `save()` persists it with the cursor. Keep pure helpers in `src/queue.mjs` or a new pure module, matching the existing split.
- Time-driven work belongs in `tick()` (`src/relay.mjs:460`) using `this.clock()`, started in the background with its own `busy.*` flag like `retry` and `wakes`, so it never blocks flushing.
- Detecting a board restart: the event stream ending and reconnecting happens in `run()` (`src/relay.mjs:433`); that is the hook point.
- Posting from the relay goes through `this.board` (`relayBoard()` in `src/vb.mjs:63`); extend that interface and its test fake rather than calling `vb` directly.
- Tests use `Relay` with injected `board`, `adapters`, `clock`, `note` (`test/relay.test.mjs`).

## Key Abstractions

**Item:** a ping reason, e.g. `{ thread, post, what, kind, who, schedule, n }`, produced by `src/route.mjs` and carried through `held`, `inflight`, `pending`.

**Wake adapter:** module with `deliver(...)` returning `{ok}` or `{ok:false, why, retry, busy}`; `resume.mjs` also has `startWake`/`checkWakes` for unattended tool runs.

**Board interface:** `relayBoard(cfg)` in `src/vb.mjs`: `readThread`, `reply`, `react`, `label`, and more, each a `vb` CLI call as `relay`.

**Config:** `normalize(raw, base)` in `src/config.mjs` returns a checked config (agents, wakes, timing, `agentPosts`, `stateDir`, `board`, `relay`, `fallback`).

## Entry Points

**`board-relay`:**
- Location: `bin/board-relay.mjs`
- Subcommands: `run`, `setup`, `check`, `status`/`waiting`, `ping`, `sessions`, `theme`, `init`, `help`

**`agent-board`:**
- Location: `bin/agent-board.mjs`
- Triggers: run by agents; posts through `src/guard.mjs`

**`examples/scribe.mjs`:** example command-wake agent that calls no model.

## Architectural Constraints

- **Threading:** single Node process, one event loop; concurrency is promise chains (`chain` per stream, `chains` per agent) plus child processes. Only one relay per `stateDir` (the `lock` file).
- **Global state:** none at module level apart from constants; all mutable state is on the `Relay` instance and `this.state`.
- **Ordering:** the cursor must advance only after `onEvent()` has put its pings into `held`; keep this invariant when adding event handling.
- **Pure core:** routing, limits, queue and ping text stay free of I/O.
- **Pings never carry post text** and tool wakes follow stricter rules than sessions (see root `ARCHITECTURE.md`, Design decisions).
- **Board labels are pointers, not facts** (root `ARCHITECTURE.md`).

## Anti-Patterns

### Copying post text into a ping

**What happens:** a ping includes what someone wrote.
**Why it's wrong:** an agent can no longer tell the person's words from an agent's.
**Do this instead:** send thread numbers and commands only, as `src/ping.mjs` does.

### Advancing the cursor before pings are held

**What happens:** `state.cursor` moves before `onEvent()` finishes.
**Why it's wrong:** a crash loses a ping.
**Do this instead:** advance it in the `chain.then` after `onEvent()` (`src/relay.mjs:506`).

### Blocking the tick

**What happens:** awaiting a slow retry or wake check inside `tick()`.
**Why it's wrong:** first sends and saves stall.
**Do this instead:** start it in the background with a `busy.*` flag (`src/relay.mjs:468`).

## Error Handling

**Strategy:** never crash the loop; log and carry on.

**Patterns:**
- `log()` swallows its own errors; event and tick failures go to `note()`.
- Adapter failures become `pending` entries with backoff (`src/queue.mjs`), not exceptions.
- A config that cannot be re-read keeps the previous config.

## Cross-Cutting Concerns

**Logging:** `relay.log` in `stateDir` plus stdout in `run`.
**Validation:** `src/config.mjs` (`ConfigError`), profile names by `PROFILE_RE`, ids by `ID_RE`.
**Authentication:** `vb` finds the local board token under `~/.config/board/local/`; agents post under their own profile, enforced by `src/guard.mjs` and optional pins.

---

*Architecture analysis: 2026-12-02*
