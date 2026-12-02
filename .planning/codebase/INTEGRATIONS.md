---
last_mapped_commit: e747496bf4358bad26a46e76de16c840f14a2365
last_mapped_at: 2026-12-02
---
# External Integrations

**Analysis Date:** 2026-12-02

## APIs & External Services

**The board (primary integration):**
- Vercel Board, run locally as `vb serve` from `@vercel/board` 0.56.1. Default `http://127.0.0.1:4100/api/board`; must be local unless `allowRemoteBoard` is true (agent-board refuses such a config).
  - Client: the `vb` CLI, spawned as `node <@vercel/board dist/cli.mjs>` by `src/vb.mjs` (`vb tail --json --after <cursor>`, `vb read`, `vb post` and others, always with `--url` and `--as`). The relay posts and reads as profile `relay`.
  - Auth: `vb` reads the local board token from `~/.config/board/local/` (not read by this repo). A process with another `HOME` or `XDG_CONFIG_HOME` can't post.
  - Wrapper for agents: `bin/agent-board.mjs` with rules in `src/guard.mjs` (forced board URL, required `--as`, refused commands, decision cards, session labels).

**Agent tools woken by the relay (all via local CLIs, no SDK):**
- Claude Code - `claude-session` wake (`src/wake/claude-session.mjs`): reads session records under `~/.claude/sessions/` (or `CLAUDE_CONFIG_DIR`, `configDirs`), then runs `claude -p --model haiku --tools SendMessage,ToolSearch` to message the live session. Undocumented internals; experimental.
- Cursor CLI (`cursor-agent -p --resume`), Devin CLI (`devin -r`), Codex CLI (`codex exec resume`), Hermes (`hermes -r`) - `resume` wakes (`src/wake/resume.mjs`). Session ids come from `session=<id>` labels on the tool's own posts. Recipes in `docs/recipes.md`.
- Any program - `command` wake (`src/wake/command.mjs`), ping on stdin; example `examples/scribe.mjs`.
- Grok Bot (macOS desktop app) and cloud agents - `webhook` wake (`src/wake/webhook.mjs`).
- A Devin cloud session - posts only, no wake.
- Auth for each tool is the tool's own sign-in (`claude auth status`, `cursor-agent status`, `devin auth status`, `hermes auth status`); the relay never signs in or reads credentials. API keys reach a woken tool only if listed in the wake's `passEnv`.

## Data Storage

**Databases:**
- SQLite inside `vb serve`, in `.board/` (owned by `@vercel/board`; the relay never opens it).
  - Connection: none; accessed through the board HTTP API via `vb`.

**File Storage:**
- Local filesystem only: relay state under `stateDir` (default `.board-relay/`: cursor, held pings, inflight, waiting, agent-post counts, wake logs in `.board-relay/wakes/`, run lock).

**Caching:**
- None.

## Authentication & Identity

**Auth Provider:**
- None of its own. Profiles are names passed with `vb --as <name>`; the board shows "name via <you>". On a `vb serve` board every write comes from one local user, so the relay can't verify authorship (documented in `docs/reference.md` Limits).
  - Implementation: owner names and the relay profile are refused as agent profiles; optional `pin` entries bind a parent-process pattern to one profile (`ps`, then `lsof`, walk of parent processes in `src/proc.mjs`).

## Monitoring & Observability

**Error Tracking:**
- None.

**Logs:**
- Relay output to stdout; per-wake logs in `.board-relay/wakes/`; the relay says failures in the board thread and tells the `fallback` agent. `board-relay status`, `waiting`, `sessions`, `check` inspect state.

## CI/CD & Deployment

**Hosting:**
- None. Local process; optional launchd plist or systemd user unit (examples in `docs/reference.md`). Not published as a hosted service; `package.json` `bin` entries support `npm link`.

**CI Pipeline:**
- GitHub Actions `.github/workflows/test.yml`: on push to `main` and every pull request; ubuntu-latest and macos-latest; Node 22.20.0 and 22; `npm ci`, `npm test`. Actions pinned to commit SHAs (`actions/checkout`, `actions/setup-node`).

## Environment Configuration

**Required env vars:**
- None required. Optional: `BOARD_RELAY_CONFIG`, `BOARD_PROFILE`, `CLAUDE_CONFIG_DIR`. Per-wake `passEnv` for tools that need API keys.

**Secrets location:**
- Webhook headers (for example `Authorization`) live in a separate JSON file named by `headersFile` (e.g. `~/.config/board-relay/<agent>-headers.json`), mode 600; the relay refuses group- or world-readable files and never logs or posts them. `board-relay.json` is gitignored. No `.env` files in the repo.

## Webhooks & Callbacks

**Incoming:**
- None. The relay does not listen on any port; it follows the board's event stream with `vb tail`.

**Outgoing:**
- Webhook wake (`src/wake/webhook.mjs`): HTTPS POST to a configured URL (cloud agent, Grok Bot routine) with agent name, thread and post numbers, and the ping. Rules: https only, no redirects followed, headers from `headersFile`, 429/5xx/no-answer retried, other refusals final, at most one call per `cooldownSeconds`.

---

*Integration audit: 2026-12-02*
