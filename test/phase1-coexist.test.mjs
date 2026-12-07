// The schedule remake and the answered-card reminder on one Relay: one tick() drives both, and both keep their
// state in one state.json. A fake board and fake adapters on an injected clock: no processes, no network.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Relay } from '../src/relay.mjs';
import { normalize } from '../src/config.mjs';

const dirs = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'br-both-'));
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

// ---------------------------------------------------------------- fakes

const DAY = 86400e3;
const HOUR = 3600e3;
const MINUTE = 60e3;
// Berlin is UTC+1 in December, so 09:00 there is 08:00Z.
const NINE = Date.parse('2026-12-03T08:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
/** What `vb whoami` reports for a board that started at `start`. */
const expiryOf = (start) => iso(start + 30 * DAY);

/** An open, answered decision card as `vb tasks --json` lists it. */
function card(id, asker) {
  return {
    message: { id: String(id), channel: 'decisions', text: 'Ship it?', re: null,
      labels: { kind: 'decision', from: asker, replied: 'yes' }, by: { profile: asker }, createdAt: iso(NINE - 3 * HOUR) },
    replies: 1,
    last: { id: String(Number(id) + 100), createdAt: iso(NINE - 2 * HOUR) },
  };
}

/** A board that restarted a minute ago, holding one pending one-off by `lead` and the answered cards. */
function fakeBoard() {
  const b = {
    runs: [], replies: [], expiresAt: expiryOf(NINE - MINUTE), tasks: [card(5, 'lead'), card(7, 'hook')],
    table: [{ id: 's1', channel: 'general', re: null, text: 'check the build', labels: {}, noSync: false, attachments: [],
      first: iso(NINE + HOUR), every: null, until: null, times: null, sent: 0, next: iso(NINE + HOUR), state: 'pending',
      by: { profile: 'lead', principal: 'local:user:me' }, createdAt: iso(NINE - 2 * HOUR) }],
  };
  const ok = (o) => ({ code: 0, stdout: JSON.stringify(o), stderr: '' });
  const flag = (args, name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  // a free function: the reminder calls run() without the board
  b.run = async (args, opts = {}) => {
    b.runs.push({ args, opts });
    const [a0, a1] = args;
    if (a0 === 'whoami') return ok({ source: 'vb serve', expiresAt: b.expiresAt, principal: 'local:user:me' });
    if (a0 === 'tasks') return ok({ tasks: flag(args, '--after') ? [] : b.tasks, cursor: b.tasks.at(-1).message.id });
    if (a0 === 'schedules') {
      if (/^s\d+$/.test(a1)) return ok({ schedules: b.table.filter((r) => r.id === a1) });
      const channel = flag(args, '--channel');
      return ok({ schedules: b.table.filter((r) => (args.includes('--all') || r.state === 'pending')
        && (!channel || r.channel === channel)) });
    }
    if (a0 === 'schedule' && a1 === 'cancel') {
      const r = b.table.find((x) => x.id === args[2]);
      const changed = r?.state === 'pending';
      if (changed) { r.state = 'canceled'; r.next = null; r.canceled = { by: { profile: opts.as ?? 'relay' }, reason: 'canceled' }; } // the real board clears next
      return r ? ok({ schedule: r, outcome: changed ? 'canceled' : 'unchanged' }) : { code: 1, stdout: '', stderr: 'not found' };
    }
    if (a0 === 'schedule') {
      const next = flag(args, '--at');
      const rec = { id: `s${b.table.length + 1}`, channel: a1, re: null, text: opts.input, labels: {}, noSync: false,
        attachments: [], first: next, every: null, until: null, times: null, sent: 0, next, state: 'pending',
        by: { profile: opts.as ?? null, principal: 'local:user:me' }, createdAt: iso(NINE) };
      b.table.push(rec);
      return ok({ schedule: rec, outcome: 'scheduled' });
    }
    return { code: 1, stdout: '', stderr: `unexpected: ${args.join(' ')}` };
  };
  b.readThread = async () => ({ messages: {}, ok: true });
  b.reply = async (thread, text) => { b.replies.push({ thread: String(thread), text }); };
  b.waitingOn = async () => [];
  b.react = async () => {};
  b.label = async () => {};
  return b;
}

const config = (dir) => normalize({
  owner: 'Ada', stateDir: 'state', fallback: 'lead',
  agents: {
    lead: { wake: { type: 'claude-session', name: 'Lead' } },
    hook: { tool: true, wake: { type: 'webhook', url: 'https://example.com/h' } },
  },
  reminders: { answeredCards: { enabled: true, at: '09:00', timeZone: 'Europe/Berlin' } },
}, dir);

/** A Relay over `dir` with spy adapters: `claude` reaches lead, `toolCalls` collects anything that would run a tool. */
function relayOver(dir, board, t) {
  const claudeCalls = [];
  const toolCalls = [];
  const notes = [];
  const spy = async (agent) => { toolCalls.push(agent); return { ok: true }; };
  const relay = new Relay(config(dir), {
    board, clock: () => t.now, note: (m) => notes.push(m),
    adapters: {
      claude: { deliver: async (agent, text) => { claudeCalls.push({ agent, text }); return { ok: true }; }, reachable: () => true },
      command: { deliver: spy },
      webhook: { deliver: spy },
      resume: { recordedSession: async () => ({ sid: 'abc' }), startWake: spy, checkWakes: async () => false },
    },
  });
  return { relay, claudeCalls, toolCalls, notes };
}

/** One of the relay's own ticks, then wait for what the two features started beside it. */
async function tickAndSettle(relay) {
  relay.tick();
  const deadline = Date.now() + 5000;
  while (relay.sched?.busy || relay.remind?.busy) {
    assert.ok(Date.now() < deadline, 'a schedules check or reminder check did not finish');
    await new Promise((r) => setTimeout(r, 1));
  }
}

const creates = (board) => board.runs.filter((r) => r.args[0] === 'schedule' && r.args[1] !== 'cancel');
const cancels = (board) => board.runs.filter((r) => r.args[0] === 'schedule' && r.args[1] === 'cancel');
const saved = (relay) => JSON.parse(fs.readFileSync(relay.statePath, 'utf8'));

/** A relay that last saw the board before its restart, ticked once at 09:00 Berlin. */
async function bothDue() {
  const dir = tmp();
  const board = fakeBoard();
  const t = { now: NINE };
  const first = relayOver(dir, board, t);
  first.relay.state.cursor = '41';
  first.relay.state.repliedAt = { 5: NINE - 2 * HOUR };
  first.relay.state.schedules = { instance: expiryOf(NINE - 2 * DAY), plans: {} };
  await tickAndSettle(first.relay);
  return { dir, board, t, ...first };
}

// ---------------------------------------------------------------- tests

test('a restart and a due reminder in the same tick both act once', async () => {
  const s = await bothDue();

  assert.equal(creates(s.board).length, 1);
  assert.equal(creates(s.board)[0].opts.as, 'lead');
  assert.deepEqual(cancels(s.board).map((r) => r.args[2]), ['s1']);

  assert.equal(s.claudeCalls.length, 1);
  assert.equal(s.claudeCalls[0].agent, 'lead');
  assert.match(s.claudeCalls[0].text, /^ {2}card #5$/m);
  // the tool's card is listed for the fallback; the tool itself is not run by either feature
  assert.match(s.claudeCalls[0].text, /^ {2}card #7 \(asked by `hook`\)$/m);
  assert.deepEqual(s.toolCalls, []);

  const state = saved(s.relay);
  assert.equal(state.schedules.instance, s.board.expiresAt);
  assert.equal(state.reminders.day, '2026-12-03');
  assert.equal(state.cursor, '41');
  assert.deepEqual(state.held, {});
  assert.deepEqual(state.pending, []);
  assert.deepEqual(state.repliedAt, { 5: NINE - 2 * HOUR });
  assert.deepEqual(s.notes.filter((n) => n.includes('failed')), []);
});

test('a relay restart over the same state does neither again', async () => {
  const s = await bothDue();
  const before = saved(s.relay);
  const runsBefore = s.board.runs.length;

  s.t.now += 5 * MINUTE;
  const again = relayOver(s.dir, s.board, s.t);
  again.relay.load();
  for (const key of ['cursor', 'held', 'pending', 'repliedAt', 'schedules', 'reminders'])
    assert.deepEqual(JSON.parse(JSON.stringify(again.relay.state[key])), before[key], `state.${key} after a reload`);
  await tickAndSettle(again.relay);

  assert.ok(s.board.runs.slice(runsBefore).some((r) => r.args[0] === 'whoami'), 'the restart probe ran');
  assert.equal(creates(s.board).length, 1);
  assert.equal(cancels(s.board).length, 1);
  assert.deepEqual(again.claudeCalls, []);
  assert.deepEqual(again.toolCalls, []);
  assert.equal(saved(again.relay).schedules.instance, s.board.expiresAt);
  assert.equal(saved(again.relay).reminders.day, '2026-12-03');
  assert.deepEqual(again.notes.filter((n) => n.includes('failed')), []);
});

test('the two hooks sit in tick() in separate places', () => {
  const source = fs.readFileSync(new URL('../src/relay.mjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('\n  tick(reload) {'), source.indexOf('\n  follow('));
  for (const hook of ['schedules.tick(this)', 'reminder.tick(this)']) {
    assert.equal(source.split(hook).length - 1, 1, `${hook} appears once in src/relay.mjs`);
    assert.ok(body.includes(hook), `${hook} is inside tick()`);
  }
  assert.ok(body.indexOf('schedules.tick(this)') > body.indexOf('this.save();'), 'after the first save');
  const wakeCheck = body.indexOf('this.checkWakes()');
  assert.ok(wakeCheck > 0 && body.indexOf('reminder.tick(this)') > wakeCheck, 'after the wake check');
});
