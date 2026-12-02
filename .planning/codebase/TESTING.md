---
last_mapped_commit: e747496bf4358bad26a46e76de16c840f14a2365
last_mapped_at: 2026-12-02
---
# Testing Patterns

**Analysis Date:** 2026-12-02

## Test Framework

**Runner:**
- Node's built-in test runner (`node:test`), no version beyond Node itself (engines `>=22.20`, `package.json`).
- Config: none; flags live in the script: `"test": "node --test --test-timeout=120000 test/*.test.mjs"`.

**Assertion Library:**
- `node:assert/strict`.

**Run Commands:**
```bash
npm test                              # all of test/*.test.mjs (starts throwaway boards; do not run casually)
node --test test/wake.test.mjs        # one file
node --test --test-name-pattern="findSession" test/wake.test.mjs
```
- No watch or coverage scripts. CI (`.github/workflows/test.yml`) runs `npm ci` then `npm test` on ubuntu and macos, Node `22.20.0` and `22`, with per-step `timeout-minutes`.

## Test File Organization

**Location:** Separate `test/` directory, flat, one file per area.

**Naming:** `test/<area>.test.mjs`: `agent-posts`, `check`, `e2e`, `guard`, `links`, `node-floor`, `proc`, `queue`, `recipes`, `relay`, `route`, `theme`, `wake` (142 `test(` calls total).

**Structure:** Top-level `test('sentence describing behavior', async () => {...})`. `describe/it` appears only in `test/theme.test.mjs`. Files with sections use banner comments (`// ===== webhook`, `// ---- relay`).

## Test Structure

**Suite Organization:**
```javascript
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const dirs = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'br-')); dirs.push(d); return d; };
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

test('claude deliver retries a failed send once, then succeeds', async () => {
  const send = async (address, text) => { sent.push([address, text]); return ++n === 1 ? { ok: false, detail: 'boom' } : { ok: true }; };
  assert.deepEqual(await claude.deliver('lead', 'PING', cfg, { sessions, send }), { ok: true });
});
```

**Patterns:**
- Temp dirs via `mkdtempSync(join(tmpdir(), 'br-...'))`, registered and removed in `after()`.
- Time is injected: `clock: () => t.now` with `t.now += 7000` to advance (`test/relay.test.mjs`, `test/agent-posts.test.mjs`), `now:` option on `webhook.deliver`.
- Config is built with `normalize({ owner: 'Ada', agents: {...}, stateDir: 'state' }, dir)` rather than files on disk, except where the file path is the subject (`test/check.test.mjs`).
- Match message text with `assert.match(x, /regex/)`; assert "holds numbers, not words" with `assert.doesNotMatch`/`assert.ok(!x.includes(...))`.
- Event builders: `postEv`, `taskEv`, `agentBy`, `PERSON` in `test/relay.test.mjs`; `post`, `as`, `ev` in `test/agent-posts.test.mjs`.

## Mocking

**Framework:** None. No `mock.fn`, no `mock.module`, no sinon. All stubbing is dependency injection of hand-written fakes through function parameters or the `Relay` constructor's `adapters` option.

**Patterns:**
```javascript
// Fake adapters handed to the real Relay (test/relay.test.mjs:62-99)
function fakeClaude() {
  const f = { calls: [], up: false };
  f.deliver = async (agent, text) => { f.calls.push({ agent, text }); return f.up ? { ok: true } : { ok: false, why: '...', away: true }; };
  f.reachable = () => f.up;
  return f;
}
const relay = new Relay(cfg, { board, clock: () => t.now, note: (m) => notes.push(m),
  adapters: { claude, command, webhook, resume: { recordedSession: async () => ({ why: 'none' }), startWake: async () => { throw new Error('no'); }, checkWakes: async () => false } } });
```
- Fake board: `fakeBoard()` (`test/relay.test.mjs:27`) and the inline `board` in `setup()` (`test/agent-posts.test.mjs:181`) implement `readThread`, `waitingOn`, `reply`, `react`, `label`.
- Process table: `ps`/`lsof` are faked by passing `run` functions that return `{ stdout }` (`test/proc.test.mjs`).
- Real local fixtures instead of mocks where behavior matters: an in-process `http.createServer` as the webhook target (`hookServer()`, `test/wake.test.mjs:26`), `process.execPath -e '<script>'` as the "agent command" (`test/wake.test.mjs:176-200`), `examples/scribe.mjs` as a real command agent.

**What to Mock:**
- The board, the clock, `ps`/`lsof`, the `claude -p` messenger (`send` option), `fetch` (`fetchImpl` option, or a local http server), and whole adapters when testing `Relay`.

**What NOT to Mock:**
- Pure modules (`route`, `guard`, `limits`, `queue`, `ping`, `config.normalize`); they are called directly.

## Fixtures and Factories

**Test Data:** Inline per file: `ITEMS`, `msg(profile, labels, extra)`, `readOf(messages)`, `S(name, cwd, n)` session records, `resumeCfg`, `cmdCfg`, `hookCfg` helpers (`test/wake.test.mjs`). No fixtures directory.

**Location:** Helpers are defined at the top of each test file; not shared across files.

## Coverage

**Requirements:** None enforced; no coverage tooling.

## Test Types

**Unit Tests:** Most files: pure routing, guard rules, limits, queue, config normalization, proc walking, ping text.

**Integration Tests:** `test/wake.test.mjs` (real child processes and a local HTTP server), `test/relay.test.mjs` and `test/agent-posts.test.mjs` (real `Relay`, fake board and adapters), `test/check.test.mjs` and `test/guard.test.mjs:196-219` (spawn `bin/*.mjs` with temp `HOME`), `test/theme.test.mjs` (patches a temp copy of the vb bundle).

**E2E Tests:** `test/e2e.test.mjs`: real `vb serve` on a free port with a temp data dir, real `Relay` in-process, `board-relay setup` and `agent-board` as subprocesses, a command-wake `scribe` agent and a shell-script inbox. Cleanup in `after()` aborts the relay and SIGINTs the board.

**Repo-consistency tests:** `test/links.test.mjs` (markdown links and anchors resolve), `test/node-floor.test.mjs` (Node floor stated identically in package.json, lockfile, README, AGENTS.md, CI), `test/recipes.test.mjs` (docs recipes parse into valid config).

## Model Reachability

No test imports an Anthropic/OpenAI SDK (the only dependency is `@vercel/board`), and no test calls `fetch` against a model host. The model-capable paths are the spawns below. Today nothing blocks them at the process level; they are avoided by injection and by test data choices.

**Production sites that can start a model turn:**
- `src/wake/claude-session.mjs:86`: `spawn(wake.claude ?? 'claude', argv, ...)` inside `sendMessage` (`claude -p --model haiku ...`, line 75-77). Default `send = sendMessage` at `src/wake/claude-session.mjs:104`.
- `src/wake/resume.mjs:85`: `spawn(argv[0], ...)` in `startWake`; `argv` comes from config (`codex`, `cursor-agent`, `devin`, `hermes` in recipes).
- `src/wake/command.mjs:36`: `spawn(wake.argv[0], ...)`; config-defined command (the example is `examples/scribe.mjs`, no model).
- `src/wake/webhook.mjs:37`: `fetchImpl(url, ...)` with default `fetch`; https only, or `127.0.0.1` when `cfg.allowLocalWebhook`.
- `bin/board-relay.mjs:107-118`: `ping <agent>` runs `relay.attempt` with the real adapters (never reached from tests).

**How tests stub each today:**
- `claude -p` messenger: never invoked. `claude.deliver` tests pass a fake `send` (`test/wake.test.mjs:453-470`, `claude.deliver(..., { sessions, send })`) and an explicit `sessions` array. `sendMessage` itself has no test. `messengerPrompt` is called directly, string-only (`test/guard.test.mjs:128-132`). Relay-level tests replace the whole claude adapter with `fakeClaude()` (`test/relay.test.mjs:62-69, 99`) or an inline `claude: { deliver, reachable }` (`test/agent-posts.test.mjs:197-200`).
- Partial adapter overrides: `test/relay.test.mjs:437, 448, 470` build `new Relay(..., { adapters: { claude: s.claude } })`, so `command`, `webhook` and `resume` there are the real modules (`src/relay.mjs:42` merges `{ claude, command, resume, webhook, ...adapters }`). Those tests only have claude-session/command/webhook agents whose deliveries are not expected to fire a model.
- `resume`: relay tests stub `{ recordedSession: async () => ({ why: 'none' }), startWake: async () => { throw new Error('no'); }, checkWakes: ... }` (`test/relay.test.mjs:99`, `test/agent-posts.test.mjs:203`), so a resume wake cannot start. `test/wake.test.mjs:298-376` calls real `resume.startWake` but with `argv = [process.execPath, '-e', 'setTimeout(()=>{}, 50)', '{session}']` (the `codex` agent name is a label only; no codex binary is run). Config-only tests name `codex`, `cursor-agent`, `devin` in `argv` without spawning (`test/guard.test.mjs:13, 169`, `test/recipes.test.mjs`).
- `command`: real spawns of `process.execPath -e ...` (`test/wake.test.mjs:176-200`) and a nonexistent binary `/nonexistent/binary-xyz` (`test/wake.test.mjs:~232`).
- `webhook`: real `fetch` to an in-process `127.0.0.1` server (`hookServer()` in `test/wake.test.mjs:26`); no external host. `fetchImpl` override exists but tests use the real `fetch` against the local server.
- Env guard: `test/wake.test.mjs:200-206` asserts `ANTHROPIC_API_KEY` is stripped from a command wake's environment.

**Gaps relevant to a "model calls throw" setup:**
- `test/e2e.test.mjs:78` configures `away: { wake: { type: 'claude-session', name: 'Nobody Here', configDirs: [...no-claude] } }` and runs a real `Relay` with real adapters (`test/e2e.test.mjs:85`). `claude.deliver` still reads `defaultConfigDirs()` (`$CLAUDE_CONFIG_DIR` or `~/.claude`, `src/wake/claude-session.mjs:23, 105`), so it depends on no live session being named "Nobody Here"; only then does it return `away` without calling `sendMessage` (line 107). A matching live session would cause `spawn('claude', ...)` at line 86.
- `test/check.test.mjs` and `test/guard.test.mjs:196-219` spawn `bin/*.mjs` with real `process.execPath`; `check` only tests PATH presence of tool binaries (`no-such-tool-xyz`), it does not run them.
- To make model calls throw, the narrowest single seams are `child_process.spawn` calls whose `argv[0]` is `claude`, `codex`, `cursor-agent`, `devin`, `hermes` (sites above) and global `fetch` to non-`127.0.0.1` hosts (`src/wake/webhook.mjs:37`). Tests that spawn `process.execPath` (node) must stay allowed (e2e, wake, check, guard, theme, vb).

## Common Patterns

**Async Testing:**
```javascript
const until = async (what, fn, ms = 20000) => { /* poll fn() until truthy, else throw `timed out waiting for ${what}` */ };
const msgs = await until('scribe to reply', async () => { const m = await thread(id); return m.some((x) => x.by?.profile === 'scribe') && m; });
```
(`test/e2e.test.mjs`). Unit tests just `await` the function with injected clock.

**Error Testing:**
```javascript
assert.throws(() => openCfg({ sessionEnv: 'X' }), /sessionEnv or sessionOpenFile, not both/);
assert.match(refused(['--as', 'scribe', 'read', 'lanes', '--url=http://x']), /--url points/);
assert.equal(r.ok, false); assert.match(r.why, /could not start/);
```
- Long-running tests use `{ timeout: 30000 }` as the second argument to `test`.
- Tests that need `lsof` return early if it is missing (`test/guard.test.mjs:198`).

---

*Testing analysis: 2026-12-02*
