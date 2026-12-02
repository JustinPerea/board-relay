---
last_mapped_commit: e747496bf4358bad26a46e76de16c840f14a2365
last_mapped_at: 2026-12-02
---
# Codebase Structure

**Analysis Date:** 2026-12-02

## Directory Layout

```
board-relay/
├── bin/                  # CLI entry points (board-relay, agent-board)
├── src/                  # Library code, ES modules
│   ├── wake/             # One adapter per way to reach an agent
│   └── theme/            # Inspector page theme and its patcher
├── test/                 # node:test files, one per area
├── docs/                 # reference.md, recipes.md, assets (screenshots, flow diagram)
├── examples/             # scribe.mjs example agent
├── schemas/              # decision.schema.json (decision cards)
├── scripts/              # scan.mjs
├── .github/workflows/    # test.yml (CI)
├── .planning/codebase/   # GSD codebase maps
├── ARCHITECTURE.md       # Authoritative architecture for agents
├── AGENTS.md             # Setup instructions for an agent setting this up
├── README.md             # User docs
├── implementation-notes.md
├── board-relay.example.json  # Config template
├── package.json, package-lock.json
└── LICENSE
```

Untracked and git-ignored: `node_modules/`, `.board/` (board data), `.board-relay/` (relay state), `board-relay.json` (local config).

## Directory Purposes

**`bin/`:**
- `bin/board-relay.mjs`: switch over subcommands (`run`, `setup`, `check`, `status`, `waiting`, `ping`, `sessions`, `theme`, `init`).
- `bin/agent-board.mjs`: the command agents run to read/post on the board.

**`src/`:**
- `relay.mjs`: `Relay` class; event loop, hold/deliver/retry, state persistence, lock.
- `route.mjs`, `queue.mjs`, `limits.mjs`, `ping.mjs`: pure decision modules.
- `config.mjs`: config loading and normalization, `TIMING` and `AGENT_POSTS` defaults.
- `vb.mjs`: wrapper over the `vb` CLI; `relayBoard(cfg)`.
- `guard.mjs`: posting rules, decision cards, session labels.
- `proc.mjs`: process-tree helpers.

**`src/wake/`:** `command.mjs`, `claude-session.mjs`, `resume.mjs`, `webhook.mjs`.

**`src/theme/`:** `apply.mjs` (patches `node_modules/@vercel/board/dist/inspect/app.js`), `page.js` (appended to the bundle), `glyphs.mjs`.

**`test/`:** `relay`, `route`, `queue`, `agent-posts`, `wake`, `guard`, `proc`, `theme`, `check`, `recipes`, `links`, `node-floor` and `e2e` tests, all `*.test.mjs`.

## Key File Locations

**Entry Points:**
- `bin/board-relay.mjs`, `bin/agent-board.mjs` (declared in `package.json` `bin`)

**Configuration:**
- `board-relay.example.json`: template; copy to `board-relay.json`
- `src/config.mjs`: schema, defaults, validation
- `package.json`: Node `>=22.20`, one dependency `@vercel/board`

**Core Logic:**
- `src/relay.mjs`: tick loop (`tick`, line ~460), `follow`, `run`, `save`/`load` (state at `<stateDir>/state.json`)
- `src/queue.mjs`: `emptyState()` defines the persisted state shape

**Testing:**
- `test/relay.test.mjs`: `Relay` with fake board and adapters
- `test/e2e.test.mjs`: starts a throwaway `vb serve`

## Naming Conventions

**Files:**
- lowercase, single-word or kebab-case, `.mjs` for modules (`claude-session.mjs`); tests are `<area>.test.mjs`.

**Directories:**
- lowercase, short (`wake`, `theme`).

**Code:**
- ES modules with named exports; the `Relay` class is the only class besides `ConfigError`; pure helpers are exported functions.

## Where to Add New Code

**New relay state or time-driven behavior (e.g. remaking scheduled posts, daily reminder):**
- State: add a key to `emptyState()` in `src/queue.mjs`; pure helpers there or in a new `src/<name>.mjs`.
- Orchestration: a method on `Relay` in `src/relay.mjs`, started from `tick()` with its own `busy.*` flag.
- Board calls: extend `relayBoard()` in `src/vb.mjs`.
- Config knobs: `src/config.mjs` (defaults + validation), `board-relay.example.json`, `docs/reference.md`.
- Tests: `test/relay.test.mjs` (fakes) or a new `test/<area>.test.mjs`; `npm test` runs `test/*.test.mjs`.

**New routing rule:** `src/route.mjs` (pure), wired in `Relay.onEvent`; test in `test/route.test.mjs`.

**New wake type:** `src/wake/<type>.mjs`, add to `WAKE_TYPES` in `src/config.mjs`, add a case in `Relay.attempt`, document in `docs/recipes.md` (`test/recipes.test.mjs` checks recipes).

**New CLI subcommand:** a case in `bin/board-relay.mjs`.

**Docs:** user-facing in `README.md`/`docs/reference.md`; keep root `ARCHITECTURE.md` in sync with any design change.

## Special Directories

**`.board-relay/`:** relay state (`state.json`, `relay.log`, `lock`, `wakes/`); generated; not committed.
**`.board/`:** board SQLite data from `vb serve`; generated; not committed.
**`node_modules/@vercel/board`:** patched by `board-relay theme apply`; `npm install` restores it.
**`.planning/codebase/`:** these maps; committed by the orchestrator.

---

*Structure analysis: 2026-12-02*
