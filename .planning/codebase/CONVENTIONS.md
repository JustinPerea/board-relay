---
last_mapped_commit: e747496bf4358bad26a46e76de16c840f14a2365
last_mapped_at: 2026-12-02
---
# Coding Conventions

**Analysis Date:** 2026-12-02

## Naming Patterns

**Files:**
- Lowercase, single word or kebab-case, `.mjs` extension for all source: `src/relay.mjs`, `src/wake/claude-session.mjs`, `bin/agent-board.mjs`.
- Tests live in `test/` and are named `<area>.test.mjs`: `test/wake.test.mjs`, `test/agent-posts.test.mjs`.
- Docs are UPPERCASE or lowercase `.md`; `docs/reference.md`, `docs/recipes.md`.

**Functions:**
- camelCase, verb-first: `liveSessions`, `findSession`, `messengerPrompt`, `startWake`, `wakeAlive`, `pingText`.
- Predicates read as questions or states: `alive`, `reachable`, `isPerson`.
- Factory/state helpers: `emptyLimits`, `threadOf`.

**Variables:**
- camelCase locals; short names for tight scopes (`s`, `r`, `m`, `th`, `st`, `cfg`, `wake`).
- Module constants UPPER_SNAKE: `GRACE_MS`, `WAKE_KEEP`, `WAKE_TYPES`, `PROFILE_RE`, `TIMING`, `AGENT_POSTS`, `SCHEMA`, `RISKS`, `KNOWN`.
- Config keys are camelCase JSON (`quietSeconds`, `stateDir`, `agentCommand`, `wakeOnAgentPosts`); durations in config carry their unit in the key (`...Seconds`), internal timers carry `Ms`.

**Types:**
- No TypeScript, no JSDoc type annotations beyond `/** ... */` prose comments. Errors are classes extending `Error` with no body: `export class ConfigError extends Error {}` (`src/config.mjs:28`).

## Code Style

**Formatting:**
- No formatter config (no Prettier, Biome or EditorConfig in the repo). Follow the existing look: ES modules, 2-space indent, single quotes, semicolons, trailing commas in multi-line literals, `const` by default.
- Lines run long (up to about 150 chars); multi-line ternaries and `&&` chains break with the operator at line start (`src/wake/claude-session.mjs:72`).
- Single-statement `if` bodies are often on one line: `if (!bin) return '';`. Multi-line single statements under `for`/`if` are left unbraced (`src/wake/resume.mjs`'s `wakeEnv`).

**Linting:**
- None configured. Correctness is enforced by `node --test` plus doc-consistency tests (`test/links.test.mjs`, `test/node-floor.test.mjs`, `test/recipes.test.mjs`).
- Secret/personal-detail scan: `scripts/scan.mjs` (run before pushing; exits 1 on a hit and never prints matched text).

## Import Organization

**Order:**
1. Node built-ins with the `node:` prefix (`node:child_process`, `node:fs`, `node:path`).
2. Relative project modules (`./config.mjs`, `../proc.mjs`), always with the `.mjs` extension.
3. Wake adapters imported as namespaces: `import * as claude from './wake/claude-session.mjs';` (`src/relay.mjs:17-21`).

**Path Aliases:**
- None. Relative paths only. Only runtime dependency is `@vercel/board` (`package.json`); `vb` is run by spawning `process.execPath` on its script (`src/vb.mjs`).

## Error Handling

**Patterns:**
- Adapters and relay steps return result objects instead of throwing: `{ ok: true }` or `{ ok: false, why, detail?, retry?, busy?, transient?, away? }`. `why` is a human sentence that is later posted to the board or logged, written with backticked agent names: `` `${agent}` has no live session right now ``. See `src/wake/command.mjs`, `src/wake/webhook.mjs`, `src/wake/claude-session.mjs`.
- Pure helpers that can't proceed return `{ why }` or `{ address }`/`{ sid }` (`findSession`, `recordedSession`, `webhookHeaders`).
- Config validation throws `ConfigError` with a message naming the agent: `fail(\`agent ${name}: ...\`)` (`src/config.mjs`). CLIs catch it and print `agent-board: <message>` and exit 2 (`bin/agent-board.mjs:34`); other errors print raw.
- Best-effort I/O swallows failure with an empty-ish catch and falls back: `try { ... } catch { continue; }`, `catch { return ''; }` (31 `catch {` sites in `src/`). A comment says why when it is not obvious (`/* gone */`).
- Child processes: `spawn` is wrapped in try/catch plus an `'error'` listener; a `finish()` closure guards a single resolve; a timer calls `stopGroup(child)` (SIGTERM then SIGKILL) and a hard timer resolves anyway (`src/wake/command.mjs:36-65`, `src/wake/claude-session.mjs:75-100`).
- CLI exit codes: 0 ok, 1 attempted-but-failed, 2 refused or bad input.

## Logging

**Framework:** `console` in `bin/`; the `Relay` takes an injectable `note(line)` callback (`src/relay.mjs:37`) and writes lines like `not woken agent=${agent} thread=${t}: reason` (key=value pairs then a colon and a reason).

**Patterns:**
- Library code never calls `console`; it calls `this.note(...)`. Tests pass `note: () => {}` or collect into an array.
- Never log post text, headers or keys; pings carry thread and post numbers only (`src/ping.mjs`).

## Comments

**When to Comment:**
- Every file opens with a `//` header block stating what it does, the security stance and the limits (`src/guard.mjs:1-12`, `src/wake/webhook.mjs:1-7`, `src/limits.mjs:1-11`). "Pure." is noted when a module or function has no I/O.
- Inline comments explain why (measured behavior, incident, tool quirk), e.g. `lsof answers inside some sandboxes that refuse ps (Devin's, measured with devin 3000.14)` (`src/proc.mjs:29`).
- Config defaults carry trailing comments with units and meaning (`src/config.mjs:11-26`).

**JSDoc/TSDoc:**
- Used as one-line `/** ... */` prose summaries above exported functions, stating the return shape: `/** {ok} or {ok: false, why, busy, transient}. */`. No `@param` tags.

## Function Design

**Size:** Pure decision logic is split from I/O (`src/route.mjs`, `src/guard.mjs`, `src/limits.mjs`, `src/queue.mjs`, `src/ping.mjs` are pure; `bin/*.mjs` and `src/wake/*.mjs` do I/O). `src/relay.mjs` (522 lines) is the one large class.

**Parameters:** Trailing options object with defaults, and injectable seams for I/O so tests need no mocking library: `deliver(agent, text, cfg, { sessions, send = sendMessage } = {})`, `deliver(..., { now = Date.now(), fetchImpl = fetch } = {})`, `lsofInfo(pid, run = spawnSync, bin = LSOF)`, `ancestors(limit, start, run, bins)`, `startWake(..., { read, configFile, env, running })`. Add new I/O the same way: default to the real thing, accept an override.

**Return Values:** Result objects (see Error Handling); arrays of plain records; `null` for "nothing" in pure decision functions (`decide(...)` returns `null` when allowed, a string when refused).

## Module Design

**Exports:** Named exports only, no default exports. Constants and helpers exported alongside functions so tests can assert on them.

**Barrel Files:** None.

---

*Convention analysis: 2026-12-02*
