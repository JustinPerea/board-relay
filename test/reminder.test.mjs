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
  // relay.tick() also runs the schedules check (its whoami probe), so count only the reminder's own calls.
  assert.equal(s.board.calls.filter((c) => c[0] === 'tasks').length, 0);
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
  assert.deepEqual(s.board.calls.find((c) => c[0] === 'tasks'), ['tasks', 'decisions', '--label', 'kind=decision', '--label', 'replied=yes', '--json']);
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

test('with several cards the close command is a template, not the first card', () => {
  const { cfg } = setup();
  const items = ['9', '12', '15'].map((thread) => ({ kind: 'reminder', thread, post: null, what: 'answered, not closed', asker: 'lead' }));
  const text = pingText('lead', items, 'now', cfg);
  assert.match(text, /^ {2}card #9$/m);
  assert.match(text, /^ {2}card #15$/m);
  assert.match(text, /for each card, with its number in place of <card>:\n {2}agent-board --as lead tasks claim <card> && agent-board --as lead tasks complete <card> "<result>"\nTo ask again instead, use ask --replace <card>\.$/);
  assert.doesNotMatch(text, /tasks claim 9|replace 9/);
  const one = pingText('lead', items.slice(0, 1), 'now', cfg);
  assert.match(one, /tasks claim 9 && agent-board --as lead tasks complete 9 "<result>"\nTo ask again instead, use ask --replace 9\.$/);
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

// ---------------------------------------------------------------- tools and the fallback

const withTools = () => ({
  ...agents(),
  hook: { tool: true, wake: { type: 'webhook', url: 'https://example.com/h' } },
  codex: { tool: true, wake: { type: 'resume', argv: ['x', '{session}'], sessionEnv: 'X', sessionPattern: '^[a-z]+$', cwd: '.' } },
  runner: { tool: true, wake: { type: 'command', argv: ['node', 'x.mjs'] } },
});
const toolCards = () => [card(7, 'hook'), card(8, 'codex'), card(9, 'runner')];

test('a tool\'s answered card goes into the fallback\'s reminder, and the tool is not woken', async () => {
  const s = setup({ agents: withTools(), fallback: 'lead' });
  s.board.tasks = [card(5, 'lead'), ...toolCards()];
  await tick(s);
  assert.equal(s.claude.calls.length, 1);
  assert.equal(s.claude.calls[0].agent, 'lead');
  const text = s.claude.calls[0].rest[0];
  assert.match(text, /^ {2}card #5$/m);
  assert.match(text, /^ {2}card #7 \(asked by `hook`\)$/m);
  assert.match(text, /^ {2}card #8 \(asked by `codex`\)$/m);
  assert.match(text, /^ {2}card #9 \(asked by `runner`\)$/m);
  assert.deepEqual([s.webhook.calls.length, s.resume.calls.length, s.command.calls.length], [0, 0, 0]);
});

test('with no fallback a tool\'s cards are skipped and noted', async () => {
  const s = setup({ agents: withTools() });
  s.board.tasks = toolCards();
  await tick(s);
  assert.deepEqual([s.claude.calls.length, s.webhook.calls.length, s.resume.calls.length, s.command.calls.length], [0, 0, 0, 0]);
  for (const a of ['hook', 'codex', 'runner'])
    assert.ok(s.notes.includes(`reminder skipped agent=${a}: tools are not woken on a timer`), s.notes.join('\n'));
  assert.equal(s.relay.state.reminders.day, '2026-12-03');
});

test('an agent that is not a tool is reminded through a resume or webhook wake', async () => {
  const s = setup({ agents: {
    res: { wake: { type: 'resume', argv: ['x', '{session}'], sessionEnv: 'X', sessionPattern: '^[a-z]+$', cwd: '.' } },
    web: { wake: { type: 'webhook', url: 'https://example.com/h' } },
  } });
  s.board.tasks = [card(5, 'res'), card(6, 'web')];
  await tick(s);
  assert.deepEqual(s.resume.calls.map((c) => c.agent), ['res']);
  assert.deepEqual(s.webhook.calls.map((c) => c.agent), ['web']);
});

test('an agent with no wake, or a turned-off wake, is skipped with a note and not passed to the fallback', async () => {
  const s = setup({ fallback: 'lead', agents: {
    ...agents(),
    quiet: {},
    off: { wake: { type: 'command', argv: ['node', 'x.mjs'], enabled: false } },
  } });
  s.board.tasks = [card(5, 'quiet'), card(6, 'off')];
  await tick(s);
  assert.deepEqual([s.claude.calls.length, s.command.calls.length], [0, 0]);
  for (const a of ['quiet', 'off']) assert.ok(s.notes.includes(`reminder skipped agent=${a}: its wake is off`), s.notes.join('\n'));
});

test('a card whose from= names no configured agent reminds nobody', async () => {
  const s = setup({ fallback: 'lead' });
  s.board.tasks = [card(5, 'lead', { from: 'ghost' }), card(6, 'lead', { from: 'constructor' })];
  await tick(s);
  assert.equal(s.claude.calls.length, 0);
});

// ---------------------------------------------------------------- age, order, nothing to do

test('only a card answered more than an hour before the check counts, and a newer one waits for the next day', async () => {
  const s = setup();
  s.board.tasks = [
    card(5, 'lead', { answeredAt: NINE - 61 * MINUTE }),
    card(6, 'lead', { answeredAt: NINE - 60 * MINUTE }),
    card(7, 'lead', { answeredAt: NINE - 10 * MINUTE }),
  ];
  await tick(s);
  assert.match(s.claude.calls[0].rest[0], /card #5/);
  assert.doesNotMatch(s.claude.calls[0].rest[0], /card #[67]/);
  s.t.now += 2 * HOUR;
  await tick(s);
  assert.equal(s.claude.calls.length, 1);
});

test('the time the relay saw the reply decides a card\'s age over the board\'s last reply', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead', { answeredAt: NINE - 5 * MINUTE })];
  s.relay.state.repliedAt['5'] = NINE - 2 * HOUR; // the agent replied after the person did
  await tick(s);
  assert.equal(s.claude.calls.length, 1);
});

test('cards are listed in ascending numeric order, across pages of the listing', async () => {
  const s = setup();
  s.board.pageSize = 1;
  s.board.tasks = [card(12, 'lead'), card(3, 'lead'), card(40, 'lead')];
  await tick(s);
  assert.deepEqual(s.claude.calls[0].rest[0].match(/^ {2}card #\d+/gm), ['  card #3', '  card #12', '  card #40']);
});

test('no answered open cards: no ping, and the day is done', async () => {
  const s = setup();
  await tick(s);
  s.t.now += 5 * MINUTE;
  s.board.tasks = [card(5, 'lead')];
  await tick(s);
  assert.equal(s.claude.calls.length, 0);
  assert.equal(s.board.calls.length, 1);
  assert.equal(s.relay.state.reminders.day, '2026-12-03');
});

// ---------------------------------------------------------------- once a day

/** A second relay over the same state folder, as after a restart. */
function restart(s, now) {
  const next = setup({ dir: s.dir, now });
  next.board.tasks = s.board.tasks;
  next.relay.load();
  return next;
}

test('a relay restart sends nothing more the same day, and one the next day', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  await tick(s);
  const same = restart(s, NINE + HOUR);
  await tick(same);
  assert.equal(same.claude.calls.length, 0);
  same.t.now = NINE + 24 * HOUR;
  await tick(same);
  assert.equal(same.claude.calls.length, 1);
});

test('the day is saved before the reminder is delivered', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  let saved;
  s.claude.deliver = async () => { saved = JSON.parse(fs.readFileSync(s.relay.statePath, 'utf8')).reminders; return { ok: true }; };
  await tick(s);
  assert.equal(saved.day, '2026-12-03');
  assert.equal(saved.sent.lead, '2026-12-03');
});

test('a relay that was down at the time sends later that day, and never for a day already past', async () => {
  const s = setup({ now: NINE + 5 * HOUR });
  s.board.tasks = [card(5, 'lead')];
  await tick(s);
  assert.equal(s.claude.calls.length, 1);
  const later = restart(s, NINE + 48 * HOUR - HOUR); // two days on, 08:00: the day in between is gone
  await tick(later);
  assert.equal(later.claude.calls.length, 0);
  later.t.now += HOUR;
  await tick(later);
  assert.equal(later.claude.calls.length, 1);
});

for (const [name, from, to, sentAt] of [
  ['skipped', '2026-03-28T23:00:00Z', '2026-03-29T04:00:00Z', '2026-03-29T01:00:00.000Z'],
  ['repeated', '2026-10-24T22:00:00Z', '2026-10-25T04:00:00Z', '2026-10-25T00:30:00.000Z'],
]) {
  test(`daylight saving: a ${name} 02:30 in Berlin sends exactly once`, async () => {
    const s = setup({ now: at(from), reminders: { answeredCards: { enabled: true, at: '02:30', timeZone: 'Europe/Berlin' } } });
    s.board.tasks = [card(5, 'lead', { answeredAt: at(from) - 2 * HOUR })];
    const sends = [];
    for (; s.t.now <= at(to); s.t.now += MINUTE) {
      await tick(s);
      if (s.claude.calls.length > sends.length) sends.push(new Date(s.t.now).toISOString());
    }
    assert.deepEqual(sends, [sentAt]);
  });
}

// ---------------------------------------------------------------- a reminder that does not go out

const awayClaude = (s) => { s.claude.result = { ok: false, why: '`lead` has no live session right now' }; };
const waiting = (s) => ({ ...s.relay.state.reminders.waiting });

test('a reminder that could not be delivered waits and is retried every retrySeconds', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  awayClaude(s);
  await tick(s);
  assert.deepEqual(waiting(s), { lead: { day: '2026-12-03', cards: [{ card: '5', asker: 'lead' }] } });
  s.t.now += 119_000; // retrySeconds is 120
  await tick(s);
  assert.equal(s.claude.calls.length, 1);
  s.t.now += 1000;
  await tick(s);
  assert.equal(s.claude.calls.length, 2);
  assert.ok(waiting(s).lead);
  s.claude.result = { ok: true };
  s.t.now += 120_000;
  await tick(s);
  assert.equal(s.claude.calls.length, 3);
  assert.deepEqual(waiting(s), {});
  assert.deepEqual(s.board.replies, []); // nothing is said in the card's thread
});

test('a waiting reminder is replaced by the next day\'s, never sent beside it', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  awayClaude(s);
  await tick(s);
  s.board.tasks.push(card(6, 'lead'));
  s.claude.result = { ok: true };
  s.t.now = NINE + 24 * HOUR;
  await tick(s);
  s.t.now += 121_000;
  await tick(s);
  assert.equal(s.claude.calls.length, 2);
  assert.match(s.claude.calls[1].rest[0], /card #5\n {2}card #6/);
  assert.deepEqual(waiting(s), {});
});

test('a waiting reminder whose day is past is dropped without being sent', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  awayClaude(s);
  await tick(s);
  s.claude.result = { ok: true };
  s.t.now = NINE + 23 * HOUR; // 08:00 the next day: nothing is due yet
  await tick(s);
  assert.equal(s.claude.calls.length, 1);
  assert.deepEqual(waiting(s), {});
  assert.ok(s.notes.includes('reminder dropped agent=lead: it was for 2026-12-03'), s.notes.join('\n'));
});

test('a waiting reminder leaves out cards closed since, and is dropped when none are left', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead'), card(6, 'lead')];
  awayClaude(s);
  await tick(s);
  s.board.tasks = [card(6, 'lead')];
  s.t.now += 120_000;
  await tick(s);
  assert.doesNotMatch(s.claude.calls[1].rest[0], /card #5/);
  s.board.tasks = [];
  s.t.now += 120_000;
  await tick(s);
  assert.equal(s.claude.calls.length, 2);
  assert.deepEqual(waiting(s), {});
});

test('a waiting reminder never wakes an agent that has since been marked a tool', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'scribe')];
  s.command.result = { ok: false, why: 'exit 1' };
  await tick(s);
  s.relay.cfg.agents.scribe.tool = true;
  s.t.now += 120_000;
  await tick(s);
  assert.equal(s.command.calls.length, 1);
  assert.deepEqual(waiting(s), {});
});

test('a failure that will not change by waiting is not kept', async () => {
  const s = setup({ agents: { web: { wake: { type: 'webhook', url: 'https://example.com/h' } } } });
  s.board.tasks = [card(5, 'web')];
  s.webhook.result = { ok: false, why: 'refused' };
  await tick(s);
  assert.deepEqual(waiting(s), {});
  assert.ok(s.notes.includes('reminder not delivered agent=web: refused'));
});

test('a delivery that throws waits like any other that did not go out', async () => {
  const s = setup();
  s.board.tasks = [card(5, 'lead')];
  s.claude.deliver = async () => { throw new Error('boom'); };
  await tick(s);
  assert.ok(waiting(s).lead);
});

// ---------------------------------------------------------------- pruning

test('a complete listing prunes repliedAt to the answered open cards; a failed or truncated one prunes nothing', async () => {
  const kept = { 5: NINE - 2 * HOUR, 6: NINE - 10 * MINUTE, 99: NINE - 9 * HOUR };
  const tasks = [card(5, 'lead'), card(6, 'lead', { answeredAt: NINE - 10 * MINUTE })];

  const failed = setup();
  failed.relay.state.repliedAt = { ...kept };
  failed.board.fail = true;
  await tick(failed);
  assert.deepEqual(failed.relay.state.repliedAt, kept);

  const cut = setup();
  cut.relay.state.repliedAt = { ...kept };
  cut.board.pageSize = 1;
  cut.board.tasks = Array.from({ length: 25 }, (_, i) => card(100 + i, 'lead')); // more than the 20 pages read
  await tick(cut);
  assert.deepEqual(cut.relay.state.repliedAt, kept);
  assert.equal(cut.relay.state.reminders.day, null);
  assert.equal(cut.claude.calls.length, 0);

  const ok = setup();
  ok.relay.state.repliedAt = { ...kept };
  ok.board.tasks = tasks;
  await tick(ok);
  assert.deepEqual(ok.relay.state.repliedAt, { 5: kept[5], 6: kept[6] });
});

test('an explicit timeZone of null loads and means the machine\'s zone', () => {
  const s = setup({ reminders: { answeredCards: { enabled: true, at: '09:00', timeZone: null } } });
  assert.deepEqual(s.cfg.reminders.answeredCards, { enabled: true, at: '09:00', timeZone: null });
});
