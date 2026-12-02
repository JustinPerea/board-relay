# Phase 1: Schedule remake and answered-card reminder - Pattern Map

**Mapped:** 2026-12-02
**Files analyzed:** 14 new or modified (Plan A: 4 code/test + docs; Plan B: 5 code/test + docs)
**Analogs found:** 14 / 14 (two are partial: the day-key/time-zone logic and the restart probe have no in-repo analog for the logic itself, only for where it attaches)

All analog paths are git-tracked (`git ls-files` checked on `src/`, `bin/`, `test/`). Line numbers are from the working tree at mapping time and differ by a few lines from the ones quoted in 01-RESEARCH.md (for example `tick()` calls `this.save()` at `src/relay.mjs:466`, not 463). Use the numbers here.

## File Classification

| New/Modified File | Plan | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|------|-----------|----------------|---------------|
| `src/schedules.mjs` (new) | A | service (timer-driven reconciler) | event-driven + batch (probe, list, cancel/create) | `src/relay.mjs` `retryPending()` + `tick()` busy branch; `src/queue.mjs` for state helpers | role-match |
| `test/schedules.test.mjs` (new) | A | test | request-response over a fake `run` | `test/relay.test.mjs` `setup()` / `fakeBoard()` | role-match |
| `test/e2e-restart.test.mjs` (new) | A | test | real `vb serve`, stop/start | `test/e2e.test.mjs` `before`/`after`/`until` | exact |
| `01-UPSTREAM-ISSUE.md` (new) | A | doc | n/a | none (prose; follow D-02 public-safe rule) | no analog |
| `src/reminder.mjs` (new) | B | service (daily timer) | batch + pub-sub ping | `src/relay.mjs` `retryPending()` + `deliver()`/`attempt()`; `src/vb.mjs` `waitingOn()` for paged query | role-match |
| `test/reminder.test.mjs` (new) | B | test | injectable clock + fake run | `test/relay.test.mjs` `setup()` with `t.now` | role-match |
| `src/config.mjs` (modify) | B | config | validation | `src/config.mjs` `timing` and `agentPosts` blocks | exact |
| `src/ping.mjs` (modify) | B | utility (pure text) | transform | `src/ping.mjs` `scheduleText()` / `handoffText()` | exact |
| `bin/board-relay.mjs` (modify, `check`) | B | CLI | request-response (prints) | `bin/board-relay.mjs` `check` case | exact |
| `src/relay.mjs` (modify, one-line hooks) | A+B | controller | event-driven | the file itself, `tick()` and `onEvent()` | exact |
| `docs/reference.md`, `README.md`, `ARCHITECTURE.md` | A/B | doc | n/a | existing sections of the same files | exact |
| `board-relay.example.json` (modify, optional) | B | config | n/a | existing `timing` / `agentPosts` examples if present | role-match |

## Pattern Assignments

### `src/relay.mjs` hooks (A and B)

**Analog:** `src/relay.mjs` itself. Where each one-line hook goes, with the code around it.

**Import block** (`src/relay.mjs:8-21`). Convention: `import * as <name> from './<name>.mjs'` for modules with several exports (`limits`, `queue`, `claude`, `command`):
```javascript
import * as limits from './limits.mjs';
import { pingText, wakePrompt, when } from './ping.mjs';
import * as queue from './queue.mjs';
import { relayBoard, vbEnv, vbScript } from './vb.mjs';
```
B adds `import * as reminder from './reminder.mjs';` right after the `./queue.mjs` line (`:15`). A adds `import * as schedules from './schedules.mjs';` last in the block (after `:21`) so the two hunks do not touch.

**Busy flags** (`src/relay.mjs:51`). The shared object holds the flags for slow work:
```javascript
this.busy = { tick: false, retry: false, wakes: false };
```
Do not edit it (a shared line). Each module keeps its own flag on lazily created state, for example `relay.sched ??= { busy: false }` and `relay.remind ??= { busy: false }`, so the constructor stays untouched.

**Slow work beside `tick()`** (`src/relay.mjs:460-484`). This is the pattern both modules copy: the check is cheap and synchronous, the slow part runs as a promise guarded by a flag, errors go to `this.note`, `save()` runs in `.finally`:
```javascript
tick(reload) {
  if (this.busy.tick) return;
  this.busy.tick = true;
  try {
    reload?.();
    this.flushHeld();
    this.save();                                   // :466  <- Plan A hook goes right after this line
    const now = this.clock();
    if (this.state.pending.length && !this.busy.retry && now - this.lastRetry >= 30000) {
      this.lastRetry = now;
      this.busy.retry = true;
      this.retryPending().catch((error) => this.note(`retry failed: ${error}`))
        .finally(() => { this.busy.retry = false; this.save(); });
    }
    if (this.state.waking.length && !this.busy.wakes) {
      this.busy.wakes = true;
      this.checkWakes().catch((error) => this.note(`wake check failed: ${error}`))
        .finally(() => { this.busy.wakes = false; this.save(); });
    }                                              // :478  <- Plan B hook goes right after this block
  } catch (error) {
    this.note(`tick failed: ${error?.stack ?? error}`);
  } finally {
    this.busy.tick = false;
  }
}
```
Module shape to copy for `schedules.tick(relay)` and `reminder.tick(relay)`:
```javascript
export function tick(relay) {
  if (!relay.board.run) return;            // existing tests build a Relay whose fake board has no `run`
  const s = (relay.sched ??= { busy: false });
  if (s.busy || !due(relay)) return;       // cheap synchronous checks only
  s.busy = true;
  work(relay).catch((error) => relay.note(`schedule check failed: ${error?.stack ?? error}`))
    .finally(() => { s.busy = false; relay.save(); });
}
```

**Stream end** (Plan A, `src/relay.mjs:446-448`): hook directly after the `note` line:
```javascript
if (signal?.aborted) break;
this.note('the event stream ended; reconnecting in 3 s');   // :447  <- schedules.streamEnded(this); after this line
await new Promise((r) => setTimeout(r, 3000));
```
Relay start has no hook in the research table. Do not add one: make the first `schedules.tick` call treat "no `state.schedules.instance` and no probe done this process" as flagged (set `relay.sched.flag = true` on first creation). That keeps A to three hooks.

**Late-send note** (Plan A, `src/relay.mjs:115`):
```javascript
pairs.push(...routeSchedule(ev, cfg));              // :115  <- await schedules.onSent(this, ev); after this line
```
`onEvent` is already `async`, and the hook only does work when `ev.message?.schedule?.id` matches a journal entry.

**State persistence rule** (`src/relay.mjs:67-92`). `load()` spreads the saved file over `emptyState()`, so a key the module creates lazily (`state.schedules`, `state.reminders`) survives a restart without editing `queue.emptyState()`:
```javascript
this.state = { ...queue.emptyState(), ...JSON.parse(readFileSync(this.statePath, 'utf8')) };
...
save() {
  const text = JSON.stringify(this.state, null, 1);
  if (text === this.saved) return;
  ... writeFileSync(tmp, text); renameSync(tmp, this.statePath); this.saved = text;
}
```
Call `relay.save()` before each externally visible step (the journal rule, D-08). It is cheap: it returns early when nothing changed.

---

### `src/schedules.mjs` (Plan A: service, event-driven + batch)

**Analog 1 (attach and guard):** `src/relay.mjs` `tick()` branch above, plus `retryPending()` at `src/relay.mjs:348-388` for "walk saved entries, act, drop finished ones, never throw to the tick".

**Analog 2 (journal, at-least-once vs exactly-once):** the `inflight` pattern. `flushHeld()` records the send before doing it (`src/relay.mjs:177-181`) and `load()` puts it back on restart (`:73-78`):
```javascript
const flight = { id: `${now}-${Math.random().toString(36).slice(2, 8)}`, agent, items: h.items };
this.state.inflight.push(flight);
sends.push(this.serial(agent, () => this.deliver(agent, h.items)).finally(() => {
  this.state.inflight = this.state.inflight.filter((f) => f.id !== flight.id);
}));
```
For schedules the journal is `state.schedules.plans[oldId] = { phase, spec, at, newId?, lateOf? }`, saved before each phase (01-RESEARCH.md "Pattern 2"). Unlike `inflight` (replay sends again), the replay must check the board first (phase `cancel` re-reads the old schedule, phase `create` looks for an existing match) because a second send is the failure to avoid.

**Analog 3 (calling the board as an agent profile):** `src/vb.mjs:62-64` and `runVb` stdin support at `:34`, `:58`:
```javascript
export function relayBoard(cfg) {
  const run = (args, opts = {}) => runVb(args, { url: cfg.board, as: opts.as ?? cfg.relay, ...opts });
```
```javascript
child.stdin.end(input ?? '');
```
Call shape for the remake (text on stdin, profile verbatim, relay cancels): `relay.board.run([...], { as: s.by.profile, input: s.text })` and `relay.board.run(['schedule', 'cancel', id])`. `run` resolves `{code, stdout, stderr}` and never rejects. Check `code` yourself.

**Analog 4 (reading JSON from `run`, tolerant parse):** `waitingOn()` at `src/vb.mjs:84-102`. Copy its `try { page = r.code === 0 ? JSON.parse(r.stdout) : {}; } catch { page = {}; }` idiom for `whoami --json` and `schedules --json`, and treat a failed probe as "keep the flag, retry next tick":
```javascript
const r = await run(['tasks', '--state', 'waiting', '--json', ...(after ? ['--after', after] : [])]);
let page = {};
try { page = r.code === 0 ? JSON.parse(r.stdout) : {}; } catch { page = {}; }
```

**Analog 5 (notes in a thread, board text never trusted):** `ID_RE` and `SCHEDULE_RE` at `src/route.mjs:29-30`, the guard at `routeSchedule` (`src/route.mjs:177-188`). Validate `s.id`, `s.re` and `s.channel` from the listing before they enter argv or a thread line:
```javascript
export const ID_RE = /^\d{1,15}$/;
const SCHEDULE_RE = /^[A-Za-z0-9_-]{1,40}$/;
...
if (msg.re != null && !ID_RE.test(String(msg.re))) return [];
const entry = cfg.agents[agent];
if (!entry || entry.tool) return [];
```
Use `relay.board.reply(thread, text)` (`src/vb.mjs:108`) for thread lines. Wording voice: `Relay: \`${agent}\` ...` as in `src/relay.mjs:149` and `:269`, short and factual.

**Profile lookup rule:** `cfg.agents` is keyed lowercase (`src/config.mjs:116`, `agents[key]`). Look up with `by.profile.toLowerCase()`, pass `by.profile` verbatim to `--as`.

**Do not copy** `routeSchedule`'s behavior into the module. A remade schedule's later send already routes through `routeSchedule()` unchanged (new schedule id, `n` restarts at 0).

---

### `test/schedules.test.mjs` (Plan A: test)

**Analog:** `test/relay.test.mjs:1-108`. Copy these pieces into the new file (research says do not grow the shared `fakeBoard()`):

Header and temp dirs (`:1-17`):
```javascript
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Relay } from '../src/relay.mjs';
import { normalize, ConfigError } from '../src/config.mjs';

const dirs = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'br-')); dirs.push(d); return d; };
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
```
Fake board, with the `run` the module needs added (`:24-41` is the base; it has no `run`):
```javascript
function fakeBoard() {
  const store = {};
  const rec = { replies: [], reacts: [], labels: [] };
  return {
    rec,
    add(msg) { store[msg.id] = msg; return msg; },
    readThread: async (id) => { ... return { messages, ok: true }; },
    waitingOn: async () => [],
    reply: async (thread, text) => { rec.replies.push({ thread: String(thread), text }); },
    react: async (post, emoji) => { rec.reacts.push([String(post), emoji]); },
    label: async (id, kv, ...extra) => { rec.labels.push([String(id), kv, ...extra]); },
  };
}
```
Add `run: async (args, opts) => ({ code: 0, stdout, stderr: '' })` that switches on `args[0]` (`whoami`, `schedules`, `schedule`, `schedule cancel`), mirroring the real quirk that `cancel` exits 0 even for an already-sent schedule.

Injectable clock and `Relay` construction (`:88-102`):
```javascript
function setup(raw = {}) {
  const dir = tmp();
  const cfg = normalize({ owner: 'Ada', agents: baseAgents(), stateDir: 'state', ...raw }, dir);
  const board = fakeBoard();
  const t = { now: 1_700_000_000_000 };
  const notes = [];
  const relay = new Relay(cfg, { board, clock: () => t.now, note: (m) => notes.push(m), adapters: { ... } });
  return { dir, cfg, board, t, relay, notes };
}
```
Test style: one `test('<behavior in a sentence>', async () => { ... })` per rule, `assert.deepEqual` on `s.board.rec`, a "relay restart" is `new Relay(cfg, ...)` over the same `stateDir` followed by `relay.load()`. Agent identity fixtures: `PERSON` and `agentBy(p)` at `:21-22`.

Pure helpers (repeat math, `times - sent - skipped`, restart rule) get plain unit tests with no `Relay`.

---

### `test/e2e-restart.test.mjs` (Plan A: test, real `vb serve`)

**Analog:** `test/e2e.test.mjs:1-102`. Copy `freePort()`, `until()`, the `before` boot and the `after` teardown; do not import from or edit the original.

Boot (`:50-65`):
```javascript
serve = spawn(process.execPath, [vbScript(), 'serve', '--port', String(port), '--dir', join(dir, 'board'), '--no-open'],
  { stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
serve.stdout.on('data', (d) => { out += d; });
serve.stderr.on('data', (d) => { out += d; });
await until('vb serve', () => {
  if (serve.exitCode !== null) throw new Error(`vb serve exited (${serve.exitCode})`);
  return out.includes('serving a local board');
}, 20000);
```
Config with a command-wake agent (`:68-80`), then `relay = new Relay(loadConfig(file), { configFile: file }); running = relay.run({ signal: ac.signal });` (`:85-86`).

Graceful stop to reuse for the restart (`:91-101`). Copy it as a local `stopServe()`, then start again with the same `--port` and `--dir` and wait for the same `serving a local board` line:
```javascript
const closed = new Promise((r) => serve.once('close', r));
serve.kill('SIGINT');
await Promise.race([closed, new Promise((r) => setTimeout(r, 5000))]);
if (serve.exitCode === null && serve.signalCode === null) serve.kill('SIGKILL');
```
Helpers: `person = (args) => runVb(args, { url })` and the `thread(id)` reader (`:30`, `:44-48`); act as the agent with `runVb([...], { url, as: 'scribe' })`. Note the suite's `--test-timeout=120000`: budget the scenario to about 40 s (01-RESEARCH.md Q6).

---

### `src/reminder.mjs` (Plan B: service, daily timer + ping)

**Analog 1 (attach and guard):** same `tick()` branch pattern as above (`src/relay.mjs:468-478`).

**Analog 2 (paged board query):** `waitingOn()` at `src/vb.mjs:84-102`. The cursor is present even on the last page, so stop on an empty `tasks` or an unchanged cursor. Reuse the loop shape with `['tasks', cfg.asks, '--label', 'kind=decision', '--label', 'replied=yes', '--json']`:
```javascript
for (let i = 0; i < 20; i++) {
  const r = await run(['tasks', '--state', 'waiting', '--json', ...(after ? ['--after', after] : [])]);
  ...
  const next = page.cursor ?? page.next;
  if (!page.tasks?.length || !next || next === after) break; // an empty page still carries a cursor
  after = next;
}
```
A failed or truncated page (code != 0, loop cap hit) means "prune nothing, change nothing, retry next tick".

**Analog 3 (who asked a card):** `ownerOf` at `src/route.mjs:32-34` (exported) and the configured-agent check at `:53`:
```javascript
export function ownerOf(root) {
  return String(root?.labels?.from ?? root?.by?.profile ?? '').toLowerCase();
}
...
const owner = cfg.agents[ownerOf(root)] ? ownerOf(root) : '';
```
Accept an owner only when `cfg.agents[owner]` exists.

**Analog 4 (delivery, serialized per agent, one attempt):** `serial()` at `src/relay.mjs:190-203` and `attempt()` at `:283-328`. The reminder calls `relay.serial(agent, () => relay.attempt(agent, items))` and does not go through `deliver()`, which would post failure notices in the card's thread (`src/relay.mjs:261-272`). `attempt()` returns `{ok}` or `{ok:false, why, retry, busy, detail}`:
```javascript
const wake = entry.wake;
if (!wake) return { ok: false, why: `\`${agent}\` has no wake set up in the relay's config`, retry: false };
if (!wake.enabled) return { ok: false, why: `...its wake is turned off)`, retry: false };
...
case 'claude-session': {
  const r = await a.claude.deliver(agent, pingText(agent, items, at, cfg), cfg);
  return r.ok ? r : { ...r, retry: true, busy: false };
}
```
Skip tools before calling (`cfg.agents[a].tool`), per D-10; the fallback gets a tool's cards only when `cfg.fallback` exists and is not a tool (config already enforces that, `src/config.mjs:128`).

**Analog 5 (hold and replace, no pile-up):** `holdScheduled()` at `src/queue.mjs:21-31` keeps one waiting entry per schedule by filtering out the old one before adding the new. Copy the idea for `state.reminders.waiting[agent]`: assignment replaces yesterday's entry, so there is nothing to filter.
```javascript
export function holdScheduled(state, agent, items, now) {
  const ids = new Set(items.map((it) => it.schedule));
  state.pending = state.pending.filter((p) => { ... });
  enqueue(state, agent, items, 'no live session when it was sent', now);
}
```

**Analog 6 (state key per agent, saved before acting):** `repliedAt` and `webhookLast` in `emptyState()` (`src/queue.mjs:6-8`) are keyed maps. Create `state.reminders ??= { day: null, sent: {}, waiting: {} }` lazily; set `sent[agent] = today` and call `relay.save()` before delivery (at-most-once per day, D-13).

**Analog 7 (pruning `repliedAt`):** the only writer is `deliver()` (`src/relay.mjs:239-242`):
```javascript
for (const t of new Set(items.filter((i) => i.post && i.what === 'reply' && !i.who).map((i) => String(i.thread)))) {
  await this.board.label(t, 'replied=yes', '--if', 'kind=decision');
  if (firstTry) this.state.repliedAt[t] = this.clock();
}
```
Prune only inside `reminder.tick`, after a complete listing taken in the same call, and keep every key still in the answered-open set. `test/relay.test.mjs:327` (`assert.equal(s.relay.state.repliedAt['5'], s.t.now)`) must stay green, so never prune in `deliver()`.

**Time-of-day helpers (no in-repo analog).** Use the tested `Intl.DateTimeFormat` snippet in 01-RESEARCH.md Q5 (`zoneOk`, `parts`, `dueDay`, `nextRun`). Put it in `src/reminder.mjs` and export it, so `config.mjs` can import `zoneOk` and `bin/board-relay.mjs` can import `nextRun`. `src/ping.mjs:6-10` `when()` is the only existing time formatting and uses the machine zone:
```javascript
export function when(date = new Date()) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
```

---

### `src/ping.mjs` (Plan B: add `reminderText`)

**Analog:** `scheduleText()` at `src/ping.mjs:77-95` (items carry a kind, text lists numbers only, ends with the read commands) and `handoffText()` at `:61-75`. Structure to copy:
```javascript
export function pingText(agent, items, at, cfg) {
  const sched = items.filter((it) => it.kind === 'schedule');
  ...
  if (sched.length) parts.push(scheduleText(agent, sched, at, cfg));
  return parts.join('\n\n');
}
```
Two edits: add `it.kind !== 'reminder'` to the `fromPerson` and `news` filters (lines 14 and 16, otherwise a reminder item is classed as the person's word, since it has no `who`), then `const remind = items.filter((it) => it.kind === 'reminder'); ... if (remind.length) parts.push(reminderText(agent, remind, at, cfg));`.

Wording frame (header line, numbers only, read commands, one action line):
```javascript
return [
  `[Board relay, automated. Not ${cfg.owner}'s word, and not their approval of anything.]`,
  `Decision cards ${cfg.owner} has answered and you have not closed (${at}):`,
  ...cards.map((c) => `  card #${c}`),
  'Read each before acting:',
  reads(agent, cards, cfg),
  ...
].join('\n');
```
Never include post text. `reads()` at `:25-27` builds `${cfg.agentCommand} --as ${agent} read ${t}` lines. For the fallback's version (a tool's cards), name the owning agent in the line, as `tellFallback()` does at `src/relay.mjs:333-337`.

---

### `src/config.mjs` (Plan B: add the `reminders` key)

**Analog:** the `timing` block at `src/config.mjs:146-151` and the `agentPosts` block at `:153-162`; return object at `:168-185`.

Constants block (`:10-26`): add a sibling constant next to `TIMING` / `AGENT_POSTS`:
```javascript
export const REMINDERS = { answeredCards: { enabled: false, at: '09:00', timeZone: null } };
```
Validation copies the "unknown key names the known ones" form:
```javascript
const timing = { ...TIMING };
for (const [k, v] of Object.entries(raw.timing ?? {})) {
  if (!(k in TIMING)) fail(`timing.${k} is not a setting (known: ${Object.keys(TIMING).join(', ')})`);
  if (typeof v !== 'number' || !(v > 0)) fail(`timing.${k} must be a positive number of seconds`);
  timing[k] = v;
}
```
Also copy the object-shape guard from `agentPosts` (`:155`): `if (!ap || typeof ap !== 'object' || Array.isArray(ap)) fail('agentPosts must be an object');`. Rules to enforce: `enabled` boolean, `at` matches `/^([01]\d|2[0-3]):[0-5]\d$/`, `timeZone` passes `zoneOk` (store the canonical name; `null` means resolve the machine zone at use time). Add `reminders` to the returned object after `agentPosts` (`:179`). `ConfigError` messages are plain sentences naming the key; `check` refuses an invalid config because `config()` in `bin/board-relay.mjs:35-43` catches `ConfigError` and exits 2.

Circular import caution: `reminder.mjs` should not import `config.mjs`. Export `zoneOk` from `reminder.mjs` and import it into `config.mjs`, or put `zoneOk` in `config.mjs` and import it into `reminder.mjs`. Either is fine; decide once in the plan.

---

### `bin/board-relay.mjs` (Plan B: `check` line)

**Analog:** the `check` case at `bin/board-relay.mjs:77-93`:
```javascript
case 'check': {
  const { cfg, file } = config();
  console.log(`config  ${file}\nboard   ${cfg.board}\nrelay   writes as ${cfg.relay}; asks channel ${cfg.asks}; handoffs ${cfg.handoffs.join(', ')}`);
  console.log(`fallback ${cfg.fallback ?? '(none: a new post that names no agent wakes nobody)'}`);
  for (const a of Object.values(cfg.agents)) { ... }
  return 0;
}
```
Add one `console.log` after the `fallback` line (`:80`), same two-space-label style:
`reminder  off` or `reminder  09:00 Europe/Berlin, next 2026-12-03 09:00`, computed with `nextRun(Date.now(), zone, atMinutes, lastDay)`. Read `lastDay` from `new Relay(cfg).load().reminders?.sent` as `status` does (`:97-98`) only if the plan wants "already sent today" reflected; otherwise pass `null`.

**Test analog:** `test/check.test.mjs:8-26` writes a config to a temp dir, runs `spawnSync(process.execPath, [resolve('bin/board-relay.mjs'), '--config', file, 'check'], { encoding: 'utf8' })`, and asserts with `assert.match(r.stdout, /.../)` and `r.status`. For the invalid time or zone case assert `r.status === 2` and the message on `r.stderr` (the `config()` helper prints `board-relay: <message>` there).

---

### `test/reminder.test.mjs` (Plan B: test)

**Analog:** `test/relay.test.mjs:1-108` (same copied fixtures as `test/schedules.test.mjs`), with these specifics:
- Drive time with `s.t.now = Date.parse('2026-12-03T08:00:00Z')`; pass `timeZone` explicitly in the config so results do not depend on the host zone.
- Fake `run` answers `tasks <asks> --label kind=decision --label replied=yes --json` with `{ tasks: [...], cursor }` using the item shape in 01-RESEARCH.md Q4.
- Fake adapters for delivery as in `setup()` (`fakeClaude()` at `:61-69`, `fakeCommand()` at `:70-74`); assert `claude.calls.length`, and `assert.doesNotMatch(text, /<card text>/)` for the no-quoting rule, the same assertion `test/relay.test.mjs:121-122` makes.
- A tool agent's webhook fake (`fakeWebhook()` at `:75-79`) must record zero calls.
- "Relay restart" = a second `Relay` over the same `stateDir` plus `load()`; assert no second send the same local day, one more the next day.

---

## Shared Patterns

### Hooks stay inert when there is nothing to do
**Source:** `src/relay.mjs:468-478` (each branch is gated by a cheap condition) and the test fixtures' board with no `run` (`test/relay.test.mjs:24-41`).
**Apply to:** both modules' `tick()`.
First line of each hook: `if (!relay.board.run) return;`. The reminder returns at once when `cfg.reminders.answeredCards.enabled` is false. Schedules do no board call until flagged.

### Board calls never throw; read `code`
**Source:** `src/vb.mjs:33-60` (`runVb` always resolves `{code, stdout, stderr}`), `src/vb.mjs:84-102`.
**Apply to:** `schedules.mjs`, `reminder.mjs`.
A failed call changes no state and is retried on a later tick. Never treat failure as "same instance" or "changed".

### Logging
**Source:** `this.note(...)` (`src/relay.mjs:44`, used throughout, for example `:118`, `:147`, `:315`). Line shape: `<verb> agent=<name> thread=<id>: <why>`.
**Apply to:** every skipped, held, remade or reported schedule and every reminder decision. In tests `note` is captured: `note: (m) => notes.push(m)` (`test/relay.test.mjs:98`).

### Never trust board text
**Source:** `src/route.mjs:27-30`, `:53`; `src/config.mjs:246-251` (`profileOf` returns a name only if it matches `PROFILE_RE`).
**Apply to:** schedule ids, thread ids, `by.profile`, `labels.from`, attachment names. Match against `ID_RE`, `SCHEDULE_RE`, `PROFILE_RE` before any value enters argv or a ping. Text goes by stdin (`input`), never argv.

### Pings carry numbers, not words
**Source:** `src/ping.mjs:1-2`, `:25-27`, `:29-42`.
**Apply to:** `reminderText`, any thread line that names a card (number only), and the fallback's reminder.

### Config validation messages
**Source:** `src/config.mjs:146-162`.
**Apply to:** the `reminders` key. `fail('<key> is not a setting (known: ...)')`, `fail('<key> must be ...')`.

### State is saved atomically and only when changed
**Source:** `src/relay.mjs:84-92`.
**Apply to:** both modules; call `relay.save()` before each step that cannot be undone (cancel, create, send) and in the `.finally` of the async branch.

### No absolute home paths in files
**Apply to:** every file written this phase, including `01-UPSTREAM-ISSUE.md`, docs and test fixtures. Use repo-relative paths and `tmpdir()` in tests. The upstream issue uses a made-up profile and no local user names, paths or session ids.

## No Analog Found

| File / piece | Role | Data Flow | Reason |
|--------------|------|-----------|--------|
| Time-zone day-key logic (`dueDay`, `nextRun`, `zoneOk`) | utility | transform | No wall-clock or `Intl` zone code exists in `src/` (`when()` only formats the machine zone). Use the tested snippet in 01-RESEARCH.md Q5. |
| Board restart probe (`vb whoami --json` `expiresAt`, 30-day constant) | utility | request-response | The relay has no probe of the board's identity today. Use 01-RESEARCH.md Q1 rule and pin the constant in `test/e2e-restart.test.mjs`. |
| Attachment download and re-attach (D-17) | utility | file-I/O | No existing code downloads or attaches files. Use `runVb` with `vb download <id> <path>` into an `fs.mkdtempSync` folder (the pattern is in the tests: `test/relay.test.mjs:12-17`), delete it in `finally`. |
| `01-UPSTREAM-ISSUE.md` | doc | n/a | Prose draft; D-02 sets its rules. |

## Planner notes (conflicts and traps found while mapping)

1. **Line drift from the research doc.** `tick()`'s `this.save()` is `src/relay.mjs:466`, and the `waking` block ends at `:478`. The stream-end `note` is `:447` and the `routeSchedule` push is `:115` (both match research).
2. **`pingText` classifies by absence of `who`.** `fromPerson` is `!it.who && it.kind !== 'schedule'` (`src/ping.mjs:14`). A reminder item without `who` would be sent as "wrote to you" text unless `it.kind !== 'reminder'` is added in both `fromPerson` and `news`. This is Plan B's only edit that can change existing ping output; add a test that a person's item still renders as before.
3. **`attempt()` filters tool items through `causedByTool`** (`src/relay.mjs:290-293`); that is harmless for reminders (no `by`), but reminders must still skip tools up front (D-10), because `attempt()` would start a paid run for an enabled tool wake.
4. **Both plans edit `docs/reference.md`** in distant sections (A: Limits; B: Configuration, Decision cards). Leave `implementation-notes.md` and `.planning` bookkeeping for the integration step, as research recommends.
5. **`test/relay.test.mjs`, `test/e2e.test.mjs`, `src/queue.mjs` `emptyState()`, and `src/vb.mjs` `relayBoard()`'s return object are not touched by either plan.**

## Metadata

**Analog search scope:** `src/`, `bin/`, `test/` (33 tracked files), plus reading the CONTEXT and RESEARCH files for the file list.
**Files read in full or in part:** `src/relay.mjs`, `src/queue.mjs`, `src/vb.mjs`, `src/ping.mjs`, `src/config.mjs`, `src/route.mjs` (two ranges), `bin/board-relay.mjs`, `test/relay.test.mjs` (two ranges), `test/e2e.test.mjs`, `test/check.test.mjs`.
**Pattern extraction date:** 2026-12-02
