---
last_mapped_commit: e747496bf4358bad26a46e76de16c840f14a2365
last_mapped_at: 2026-12-02
---
# Technology Stack

**Analysis Date:** 2026-12-02

## Languages

**Primary:**
- JavaScript (ES modules, `.mjs`) - all of `src/`, `bin/`, `test/`, `scripts/scan.mjs`, `examples/scribe.mjs`. `package.json` sets `"type": "module"`. No TypeScript, no build step.

**Secondary:**
- Browser JavaScript - `src/theme/page.js`, appended to the `vb serve` inspector bundle by `src/theme/apply.mjs`.
- JSON / JSON Schema - `board-relay.example.json`, `schemas/decision.schema.json` (decision card schema registered by `board-relay setup`).
- Markdown - docs (`README.md`, `ARCHITECTURE.md`, `docs/reference.md`, `docs/recipes.md`, `AGENTS.md`, `implementation-notes.md`).

## Runtime

**Environment:**
- Node.js `>=22.20` (`engines` in `package.json`). `@vercel/board` itself needs `>=22.18`; `vb serve` stalls on 22.18 and 22.19, so the floor is 22.20 (`test/node-floor.test.mjs` guards it).
- Uses only Node built-ins: `node:fs`, `node:child_process`, `node:path`, `node:os`, `node:url`, `node:module`, `node:util`, `node:crypto`.
- System tools shelled out to by absolute path: `ps`, `lsof` (`src/proc.mjs`).

**Package Manager:**
- npm (lockfileVersion 3)
- Lockfile: present (`package-lock.json`)

## Frameworks

**Core:**
- No application framework. Plain Node process: a `Relay` class (`src/relay.mjs`) plus pure modules (`src/route.mjs`, `src/ping.mjs`, `src/queue.mjs`, `src/limits.mjs`) and wake adapters (`src/wake/command.mjs`, `claude-session.mjs`, `resume.mjs`, `webhook.mjs`).
- `@vercel/board` 0.56.1 (pinned exactly) - provides the `vb` / `board` CLI and `vb serve` (SQLite store in `.board/`, inspector page, HTTP API on 127.0.0.1). Its CLI script is located with `require.resolve('@vercel/board')` and run as `node <dist/cli.mjs>` (`src/vb.mjs`).

**Testing:**
- Node built-in test runner: `node --test --test-timeout=120000 test/*.test.mjs` (`npm test`). No third-party test libraries.

**Build/Dev:**
- None. Binaries run directly: `bin/board-relay.mjs`, `bin/agent-board.mjs`.
- GitHub Actions `.github/workflows/test.yml`.

## Key Dependencies

**Critical:**
- `@vercel/board` 0.56.1 - the only runtime dependency. Its own deps: `@vercel/oidc`, `jose`, `zod`; optional peers (`chat`, `@chat-adapter/*`, `@vercel/connect`) are not used here.

**Infrastructure:**
- `zod` forced to 4.6.7 via `overrides` in `package.json`.
- The theme patches `node_modules/@vercel/board/dist/inspect/app.js` (keeps `app.js.orig`); `npm install` reverts it.

## Configuration

**Environment:**
- `board-relay.json` (local, untracked, gitignored). Lookup order: `--config`, `BOARD_RELAY_CONFIG`, `./board-relay.json`, `~/.config/board-relay/board-relay.json`. Template: `board-relay.example.json`. Loaded and checked by `src/config.mjs`. Reread on change, no restart needed.
- Env vars the relay sets for woken programs: `BOARD_URL`, `BOARD_RELAY_CONFIG`, `BOARD_RELAY_AGENT`, `BOARD_RELAY_THREADS`, `BOARD_RELAY_POSTS`, `BOARD_RELAY_REASON`. `BOARD_PROFILE` selects an agent-board profile. `CLAUDE_CONFIG_DIR` locates Claude Code sessions. Woken tools get a small allowlisted env plus `passEnv` names.
- `src/vb.mjs` drops `BOARD_URL`, `BOARD_NAME`, `BOARD_TOKEN`, `BOARD_PROFILE`, `BOARD_AVATAR` and all `VERCEL_*` from the environment it gives `vb`.
- State in `.board-relay/` (cursor, held, inflight, wake logs in `.board-relay/wakes/`, lock); board data in `.board/`. Both gitignored.

**Build:**
- None. `package.json` `files` lists what is published: `bin`, `src`, `schemas`, `examples`, `board-relay.example.json`, README, `docs/reference.md`, `docs/recipes.md`, LICENSE.

## Platform Requirements

**Development:**
- Node >=22.20, git, `npm install`. macOS or Linux (`ps`/`lsof`; launchd and systemd examples in `docs/reference.md`).
- CI matrix: ubuntu-latest and macos-latest, Node 22.20.0 and latest 22, `npm ci` then `npm test` (steps time-limited to 5 and 10 minutes, actions pinned by SHA, `contents: read`). The e2e test (`test/e2e.test.mjs`) starts its own throwaway `vb serve` on a free port.

**Production:**
- A local long-running process next to `vb serve` on the same machine (`board-relay run`, one instance via a lock in the state folder). Optionally under launchd or systemd. License MIT. No hosted deployment.

---

*Stack analysis: 2026-12-02*
