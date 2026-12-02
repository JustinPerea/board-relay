// The daily reminder with a fake board and fake adapters, on an injected clock: no processes, no network.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Relay } from '../src/relay.mjs';
import { normalize } from '../src/config.mjs';
import { pingText } from '../src/ping.mjs';
import * as reminder from '../src/reminder.mjs';

const dirs = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'br-rem-'));
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

// ---------------------------------------------------------------- fakes

const at = (iso) => Date.parse(iso);
// Berlin is UTC+1 in December, so 09:00 there is 08:00Z.
const NINE = at('2026-12-03T08:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** An open, answered decision card as `vb tasks --json` lists it. */
function card(id, asker, { answeredAt = NINE - 5 * HOUR, text = 'Ship the zebra release?', from = asker } = {}) {
  return {
    message: { id: String(id), channel: 'decisions', text, re: null, labels: { kind: 'decision', from, replied: 'yes' },
      by: { actor: `local:user:ada+${asker}`, profile: asker }, createdAt: new Date(answeredAt - HOUR).toISOString() },
    replies: 1,
    last: { id: String(Number(id) + 100), createdAt: new Date(answeredAt).toISOString() },
  };
}

/** The relay's board handle, with only `run`: it answers `tasks`, a page at a time. */
function fakeBoard() {
  const f = { calls: [], tasks: [], pageSize: 50, fail: false, replies: [] };
  f.run = async (args) => {
    f.calls.push(args);
    assert.equal(args[0], 'tasks');
    if (f.fail) return { code: 1, stdout: '', stderr: 'no board' };
    const i = args.indexOf('--after');
    const after = i === -1 ? '0' : args[i + 1];
    const rest = f.tasks.filter((t) => Number(t.message.id) > Number(after)).sort((a, b) => a.message.id - b.message.id);
    const page = rest.slice(0, f.pageSize);
    return { code: 0, stdout: JSON.stringify({ tasks: page, cursor: page.at(-1)?.message.id ?? after }), stderr: '' };
  };
  f.readThread = async () => ({ messages: {}, ok: true });
  f.reply = async (thread, text) => { f.replies.push({ thread, text }); };
  f.react = async () => {};
  f.label = async () => {};
  return f;
}

function fakeAdapter(result = { ok: true }) {
  const f = { calls: [], result };
  f.deliver = async (agent, ...rest) => { f.calls.push({ agent, rest }); return f.result; };
  f.reachable = () => true;
  return f;
}

const agents = () => ({
  lead: { wake: { type: 'claude-session', name: 'Lead' } },
  scribe: { wake: { type: 'command', argv: ['node', 'x.mjs'] } },
});

const ON = { answeredCards: { enabled: true, at: '09:00', timeZone: 'Europe/Berlin' } };

function setup({ reminders = ON, now = NINE, dir = tmp(), ...raw } = {}) {
  const cfg = normalize({ owner: 'Ada', agents: agents(), stateDir: 'state', ...(reminders ? { reminders } : {}), ...raw }, dir);
  const board = fakeBoard();
  const t = { now };
  const claude = fakeAdapter();
  const command = fakeAdapter();
  const webhook = fakeAdapter();
  const resume = { calls: [], recordedSession: async () => ({ sid: 'abc' }), checkWakes: async () => false };
  resume.startWake = async (agent, sid) => { resume.calls.push({ agent, sid }); return { agent, sid, pid: 1, threads: [] }; };
  const notes = [];
  const relay = new Relay(cfg, { board, clock: () => t.now, note: (m) => notes.push(m), adapters: { claude, command, webhook, resume } });
  return { dir, cfg, board, t, claude, command, webhook, resume, notes, relay };
}

/** One tick of the reminder, waiting for whatever it started. */
const tick = (s) => reminder.tick(s.relay);

// ---------------------------------------------------------------- the tracer

test('reminder off by default makes no board call', async () => {
  const s = setup({ reminders: null });
  s.board.tasks = [card(5, 'lead')];
  s.relay.tick();
  await s.relay.remind?.running;
  assert.deepEqual(s.cfg.reminders.answeredCards, { enabled: false, at: '09:00', timeZone: null });
  assert.equal(s.board.calls.length, 0);
  assert.equal(s.claude.calls.length, 0);
  assert.equal(s.relay.state.reminders, undefined);
});

test('at 09:00 Berlin a session agent gets one ping naming its answered card', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  s.relay.tick(); // the relay's own tick
  await s.relay.remind.running;
  assert.equal(s.claude.calls.length, 1);
  assert.equal(s.claude.calls[0].agent, 'lead');
  const text = s.claude.calls[0].rest[0];
  assert.match(text, /Decision cards Ada has answered that are still open/);
  assert.match(text, /^ {2}card #5$/m);
  assert.match(text, /agent-board --as lead read 5/);
  assert.match(text, /tasks claim 5 && agent-board --as lead tasks complete 5/);
  assert.deepEqual(s.board.calls[0], ['tasks', 'decisions', '--label', 'kind=decision', '--label', 'replied=yes', '--json']);
  assert.ok(s.notes.includes('reminded agent=lead cards=5'), s.notes.join('\n'));
  assert.deepEqual(s.board.replies, []);
});

test('the ping names the card by number and never its text', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  await tick(s);
  assert.doesNotMatch(s.claude.calls[0].rest[0], /zebra|Ship the/);
});

test('before 09:00 nothing is sent', async () => {
  const s = setup({ now: NINE - MINUTE });
  s.board.tasks = [card(5, 'lead')];
  await tick(s);
  assert.equal(s.board.calls.length, 0);
  assert.equal(s.claude.calls.length, 0);
});

test('a second tick the same day sends nothing', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  await tick(s);
  s.t.now += 5 * MINUTE;
  await tick(s);
  assert.equal(s.claude.calls.length, 1);
});

test('pingText with no reminder item is unchanged', () => {
  const { cfg } = setup();
  const person = { thread: '5', post: '6', what: 'reply' };
  const item = { kind: 'reminder', thread: '9', post: null, what: 'answered, not closed', asker: 'lead' };
  const alone = pingText('lead', [person], 'now', cfg);
  assert.doesNotMatch(alone, /Decision cards/);
  assert.ok(pingText('lead', [person, item], 'now', cfg).startsWith(`${alone}\n\n`));
});

test('a reminder item is never rendered as the owner\'s word', () => {
  const { cfg } = setup();
  const text = pingText('lead', [{ kind: 'reminder', thread: '9', post: null, what: 'answered, not closed', asker: 'lead' }], 'now', cfg);
  assert.match(text, /^\[Board relay, automated\. Not Ada's word, and not their approval of anything\.\]/);
  assert.doesNotMatch(text, /wrote to you|Task news/);
});

test('a board outage lists at most once a minute and notes the failure once', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  s.board.fail = true;
  for (let i = 0; i < 180; i++, s.t.now += 1000) await tick(s);
  assert.ok(s.board.calls.length <= 4, `${s.board.calls.length} tasks calls`);
  assert.equal(s.notes.filter((n) => n.includes('could not list answered cards')).length, 1);
  assert.equal(s.relay.state.reminders.day, null);
  s.board.fail = false;
  for (let i = 0; i < 61; i++, s.t.now += 1000) await tick(s);
  assert.equal(s.claude.calls.length, 1);
  assert.equal(s.notes.filter((n) => n.includes('answered cards listed again')).length, 1);
});
