// Schedules after a board restart, against a fake board that keeps its own schedule table: no processes, no network.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Relay } from '../src/relay.mjs';
import { normalize } from '../src/config.mjs';
import * as schedules from '../src/schedules.mjs';
import { when } from '../src/ping.mjs';
import { messageNotFound } from '../src/vb.mjs';

const dirs = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'br-'));
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const T0 = 1_700_000_000_000;
const DAY = 86400e3;
const SECRET = 'the-secret-text-of-a-schedule';

/** A board that answers the vb commands the schedules module uses, from an in-memory table. */
function fakeBoard(t) {
  const b = {
    table: [], seq: 0, posts: [], replies: [], runs: [], downloads: [], whoamiFail: false, failDownload: false,
    source: 'vb serve', expiresAt: new Date(T0 + 30 * DAY).toISOString().replace(/\.\d+Z$/, 'Z'),
    threads: {}, principal: 'local:user:me', // root id -> channel
    failCreate: 0, goneThreads: new Set(),
  };
  b.restart = () => { b.expiresAt = new Date(t.now + 30 * DAY).toISOString().replace(/\.\d+Z$/, 'Z'); };
  b.add = (rec) => {
    b.seq += 1;
    const r = { id: `s${b.seq}`, channel: 'general', re: null, text: 'x', labels: {}, noSync: false, attachments: [],
      first: null, every: null, until: null, times: null, sent: 0, next: new Date(t.now + DAY).toISOString(), state: 'pending',
      createdAt: new Date(t.now).toISOString(), ...rec, by: { principal: b.principal, ...(rec.by ?? { profile: 'scribe' }) } };
    b.table.push(r);
    return r;
  };
  const flag = (args, name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const flags = (args, name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
  const ok = (o) => ({ code: 0, stdout: JSON.stringify(o), stderr: '' });
  b.run = async (args, opts = {}) => {
    b.runs.push({ args, opts });
    const [a0, a1] = args;
    if (a0 === 'whoami') return b.whoamiFail ? { code: 1, stdout: '', stderr: 'down' } : ok({ source: b.source, expiresAt: b.expiresAt, principal: b.principal });
    if (a0 === 'schedules') {
      const pos = args.slice(1).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--channel');
      let rows = args.includes('--all') ? b.table : b.table.filter((r) => r.state === 'pending');
      if (pos[0] && /^s\d+$/.test(pos[0])) rows = b.table.filter((r) => r.id === pos[0]);
      else if (pos[0]) rows = rows.filter((r) => String(r.re) === pos[0]);
      const ch = flag(args, '--channel');
      if (ch) rows = rows.filter((r) => r.channel === ch);
      return ok({ schedules: rows });
    }
    if (a0 === 'schedule' && a1 === 'cancel') {
      const r = b.table.find((x) => x.id === args[2]);
      if (b.onCancel) b.onCancel(r); // someone else gets in first
      const changed = Boolean(r && r.state === 'pending');
      if (changed) { r.state = 'canceled'; r.next = null; r.canceled = { by: { profile: opts.as ?? 'relay' }, reason: 'canceled' }; } // the real board clears next
      return r ? ok({ schedule: r, outcome: changed ? 'canceled' : 'unchanged' }) : { code: 1, stdout: '', stderr: 'not found' };
    }
    if (a0 === 'schedule') {
      if (b.failCreate > 0) { b.failCreate -= 1; return { code: 1, stdout: '', stderr: 'nope' }; }
      const target = a1;
      const at = flag(args, '--at');
      const inn = flag(args, '--in');
      const next = at ?? new Date(t.now + Number.parseInt(inn, 10) * 1000).toISOString();
      if (Date.parse(next) <= t.now) return { code: 2, stdout: '', stderr: 'in the past' };
      const isRe = /^\d+$/.test(target);
      const every = flag(args, '--every');
      const rec = b.add({
        channel: isRe ? (b.threads[target] ?? 'general') : target, re: isRe ? target : null, text: opts.input,
        labels: Object.fromEntries(flags(args, '--label').map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)])),
        noSync: args.includes('--no-sync'), next, first: next, every: every ? Number.parseInt(every, 10) * 1000 : null,
        times: flag(args, '--times') ? Number(flag(args, '--times')) : null, until: flag(args, '--until') ?? null,
        by: { principal: b.principal, profile: opts.as ?? null }, attachments: flags(args, '--attach').map((p, i) => ({ id: `n${i}`, name: path.basename(p) })),
      });
      return ok({ schedule: rec, outcome: 'scheduled' });
    }
    if (a0 === 'download') {
      if (b.failDownload) return { code: 1, stdout: '', stderr: 'nope' };
      fs.writeFileSync(args[2], 'bytes');
      b.downloads.push(args.slice(1));
      return { code: 0, stdout: '', stderr: '' };
    }
    if (a0 === 'post') { b.posts.push({ channel: args[1], text: opts.input }); return { code: 0, stdout: '1', stderr: '' }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  b.readThread = async (id) => {
    const root = String(id);
    if (b.goneThreads.has(root)) return { messages: {}, ok: true };
    const ch = b.threads[root] ?? 'general';
    return { messages: { [root]: { id: root, channel: ch, by: { profile: 'scribe' }, re: null } }, ok: true };
  };
  b.reply = async (thread, text) => { b.replies.push({ thread: String(thread), text }); };
  b.waitingOn = async () => [];
  b.react = async () => {};
  b.label = async () => {};
  return b;
}

function setup(raw = {}) {
  const dir = tmp();
  const cfg = normalize({
    owner: 'Ada', stateDir: 'state', agents: {
      lead: { wake: { type: 'claude-session', name: 'Lead' } },
      scribe: { wake: { type: 'command', argv: ['node', 'x.mjs'] } },
      MixedCase: { wake: { type: 'command', argv: ['node', 'x.mjs'] } },
    }, ...raw,
  }, dir);
  const t = { now: T0 };
  const board = fakeBoard(t);
  const notes = [];
  const fb = { calls: [] };
  fb.deliver = async (agent, text) => { fb.calls.push({ agent, text }); return { ok: true }; };
  fb.reachable = () => true;
  const relay = new Relay(cfg, { board, clock: () => t.now, note: (m) => notes.push(m), adapters: { claude: fb, command: { deliver: async (agent, text) => { fb.calls.push({ agent, text }); return { ok: true }; } } } });
  return { dir, cfg, board, t, relay, notes, fb };
}

/** One tick of the schedules hook, awaited. The clock moves on first so a retry gap has passed. */
async function drive(s, times = 1, step = 10_000) {
  for (let i = 0; i < times; i++) {
    s.t.now += step;
    schedules.tick(s.relay);
    while (s.relay.sched?.busy) await new Promise((r) => setTimeout(r, 1));
  }
}

/** The relay has seen the board once, then the board restarts. */
async function restarted(s) {
  await drive(s); // the first probe records the instance
  s.board.restart();
  s.relay.sched.flag = true; // what streamEnded() does when the stream drops
}

const pending = (s) => s.board.table.filter((r) => r.state === 'pending');

test('first probe records the instance and remakes nothing', async () => {
  const s = setup();
  s.board.add({});
  await drive(s, 2);
  assert.equal(s.relay.state.schedules.instance, s.board.expiresAt);
  assert.deepEqual(s.board.runs.filter((r) => r.args[0] === 'schedule'), []);
  assert.equal(pending(s).length, 1);
});

test('same expiresAt after a stream end remakes nothing', async () => {
  const s = setup();
  s.board.add({});
  await drive(s);
  schedules.streamEnded(s.relay);
  await drive(s);
  assert.deepEqual(s.board.runs.filter((r) => r.args[0] === 'schedule'), []);
  assert.equal(s.relay.sched.flag, false);
});

test('a changed expiresAt remakes a not-yet-due agent one-off with the same next, thread and profile', async () => {
  const s = setup();
  s.board.threads['7'] = 'general';
  const old = s.board.add({ re: '7', labels: { k: 'v' }, next: new Date(T0 + DAY).toISOString() });
  const nextBefore = old.next;
  await restarted(s);
  s.t.now += 1000;
  await drive(s, 2);
  assert.equal(s.board.table.find((r) => r.id === old.id).state, 'canceled');
  const now = pending(s);
  assert.equal(now.length, 1);
  assert.equal(now[0].next, nextBefore);
  assert.equal(now[0].re, '7');
  assert.equal(now[0].by.profile, 'scribe');
  assert.deepEqual(now[0].labels, { k: 'v' });
  assert.equal(now[0].text, old.text);
  assert.ok(s.board.replies.some((r) => r.thread === '7' && r.text.includes(`schedule ${old.id} was made again as ${now[0].id}`)));
});

test('createdAt equal to the new start is not remade', async () => {
  const s = setup();
  await drive(s);
  s.t.now += 5000;
  s.board.restart();
  s.board.add({ createdAt: new Date(schedules.instanceStart(s.board.expiresAt)).toISOString() });
  s.relay.sched.flag = true;
  await drive(s, 2);
  assert.equal(pending(s).length, 1);
  assert.equal(s.board.table[0].state, 'pending');
  assert.deepEqual(s.board.runs.filter((r) => r.args[0] === 'schedule'), []);
});

test('the create runs as the original profile with its case kept', async () => {
  const s = setup();
  s.board.add({ by: { profile: 'MixedCase' } });
  await restarted(s);
  s.t.now += 1000;
  await drive(s, 2);
  const create = s.board.runs.find((r) => r.args[0] === 'schedule' && r.args[1] !== 'cancel');
  assert.equal(create.opts.as, 'MixedCase');
  assert.equal(pending(s)[0].by.profile, 'MixedCase');
});

test('text goes by stdin and never into argv or notes', async () => {
  const s = setup();
  s.board.threads['7'] = 'general';
  s.board.add({ re: '7', text: SECRET });
  await restarted(s);
  s.t.now += 1000;
  await drive(s, 2);
  const create = s.board.runs.find((r) => r.args[0] === 'schedule' && r.args[1] !== 'cancel');
  assert.equal(create.opts.input, SECRET);
  assert.ok(!JSON.stringify(s.board.runs.map((r) => r.args)).includes(SECRET));
  assert.ok(!s.notes.join('\n').includes(SECRET));
  assert.ok(!JSON.stringify(s.board.replies).includes(SECRET));
});

test('a failed whoami keeps the flag and retries on the next tick', async () => {
  const s = setup();
  s.board.whoamiFail = true;
  await drive(s);
  assert.equal(s.relay.sched.flag, true);
  assert.equal(s.relay.state.schedules.instance, null);
  s.board.whoamiFail = false;
  await drive(s);
  assert.equal(s.relay.sched.flag, false);
  assert.equal(s.relay.state.schedules.instance, s.board.expiresAt);
});

test('a Relay whose board has no run is untouched by the hooks', async () => {
  const s = setup();
  const { run, ...bare } = s.board; // eslint-disable-line no-unused-vars
  s.relay.board = bare;
  schedules.tick(s.relay);
  schedules.streamEnded(s.relay);
  assert.equal(s.relay.state.schedules, undefined);
  s.relay.tick();
});

// ---------------------------------------------------------------- expansion

const HOUR = 3600e3;
const iso = (ms) => new Date(ms).toISOString();
const creates = (s) => s.board.runs.filter((r) => r.args[0] === 'schedule' && r.args[1] !== 'cancel');
const cancels = (s) => s.board.runs.filter((r) => r.args[0] === 'schedule' && r.args[1] === 'cancel');
const lateEv = (id, re = '7', channel = 'general') => ({ cursor: '99', type: 'message.posted',
  message: { id: '50', re, channel, text: 'x', labels: {}, deleted: false, by: { profile: 'scribe' }, schedule: { id, n: 1 } }, payload: {} });
const noSecret = (s) => {
  const all = JSON.stringify([s.board.runs.map((r) => r.args), s.board.replies, s.board.posts.map((p) => p.text), s.notes, s.fb.calls]);
  assert.ok(!all.includes(SECRET), 'the schedule text appears in a write, note or ping');
};

test('a one-off already due is remade with --in 2s and the sent-late line goes out once', async () => {
  const s = setup();
  const old = s.board.add({ re: '7', text: SECRET, next: iso(T0 - 60_000) });
  await restarted(s);
  await drive(s, 2);
  const [c] = creates(s);
  assert.deepEqual(c.args.slice(c.args.indexOf('--in'), c.args.indexOf('--in') + 2), ['--in', '2s']);
  assert.ok(!c.args.includes('--at'));
  const fresh = pending(s)[0];
  const plan = s.relay.state.schedules.plans[old.id];
  assert.match(plan.lateOf, /^\d\d:\d\d$/);
  await schedules.onSent(s.relay, lateEv(fresh.id));
  await schedules.onSent(s.relay, lateEv(fresh.id));
  const late = s.board.replies.filter((r) => r.text.includes('sent late'));
  assert.equal(late.length, 1);
  assert.equal(late[0].thread, '7');
  assert.equal(late[0].text, `Relay: sent late: the board was down at its time (${plan.lateOf}).`);
  noSecret(s);
});

test('a one-off 1 to 5000 ms ahead is remade with --in N s and gets no late line', async () => {
  const s = setup();
  await drive(s);
  s.board.add({ re: '7', createdAt: iso(T0), next: iso(s.t.now + 10_000 + 3500) });
  s.board.restart();
  s.relay.sched.flag = true;
  s.t.now += 10_000;
  await drive(s, 1, 0);
  const [c] = creates(s);
  assert.deepEqual(c.args.slice(c.args.indexOf('--in'), c.args.indexOf('--in') + 2), ['--in', '4s']);
  const plan = Object.values(s.relay.state.schedules.plans)[0];
  assert.equal(plan.lateOf, undefined);
  await schedules.onSent(s.relay, lateEv(pending(s)[0].id));
  assert.equal(s.board.replies.filter((r) => r.text.includes('sent late')).length, 0);
});

test('remakeTiming for one-offs and repeats', () => {
  const now = T0;
  const one = (ms) => schedules.remakeTiming({ next: iso(now + ms), every: null }, now);
  assert.deepEqual(one(-1).args, ['--in', '2s']);
  assert.equal(one(-1).late, true);
  assert.equal(one(0).late, true);
  assert.equal(one(1500).late, false);
  assert.deepEqual(one(1500).args, ['--in', '2s']);
  assert.deepEqual(one(3001).args, ['--in', '4s']);
  assert.deepEqual(one(5000).args, ['--in', '5s']);
  assert.deepEqual(one(5001).args, ['--at', iso(now + 5001)]);
  const rep = (over) => schedules.remakeTiming({ every: HOUR, times: 10, sent: 2, until: null, next: iso(now - 2.5 * HOUR), ...over }, now);
  const r = rep({});
  assert.equal(r.skipped, 3);
  assert.equal(r.newNext, now - 2.5 * HOUR + 3 * HOUR);
  assert.equal(r.remaining, 5);
  assert.deepEqual(r.args, ['--every', '3600s', '--at', iso(r.newNext), '--times', '5']);
  assert.equal(rep({ next: iso(now + HOUR) }).skipped, 0);
  assert.deepEqual(rep({ times: null, until: iso(now + 9 * HOUR) }).args.slice(-2), ['--until', iso(now + 9 * HOUR)]);
  assert.deepEqual(rep({ times: 4, sent: 1 }), { none: 'ended' });
  assert.deepEqual(rep({ times: null, until: iso(now) }), { none: 'ended' });
  assert.equal(rep({ next: iso(now + 5000) }).skipped, 1);
});

test('remakeTiming with both times and until passes one stop, the one that ends the schedule first', () => {
  const now = T0;
  const base = { every: HOUR, times: 10, sent: 2, next: iso(now - 0.5 * HOUR) }; // 1 skipped, 7 left, next at now + 0.5 h
  const stops = (r) => r.args.filter((a) => a === '--times' || a === '--until' || a === '--for');
  // the 7 runs would end at now + 6.5 h; until comes first
  const early = schedules.remakeTiming({ ...base, until: iso(now + 2.5 * HOUR) }, now);
  assert.deepEqual(stops(early), ['--until']);
  assert.equal(early.args.at(-1), iso(now + 2.5 * HOUR));
  // until is after the last run: the count ends it
  const late = schedules.remakeTiming({ ...base, until: iso(now + 20 * HOUR) }, now);
  assert.deepEqual(stops(late), ['--times']);
  assert.equal(late.args.at(-1), '7');
  // until exactly at the last run: the count (the same instant) is kept
  assert.deepEqual(stops(schedules.remakeTiming({ ...base, until: iso(now + 6.5 * HOUR) }, now)), ['--times']);
  // the 01-01 case from the review: 2 of 10 sent, until 12:30
  const r = schedules.remakeTiming({ next: '2026-12-02T09:30:00Z', every: HOUR, times: 10, sent: 2, until: '2026-12-02T12:30:00Z' }, Date.parse('2026-12-02T10:00:00Z'));
  assert.deepEqual(r.args, ['--every', '3600s', '--at', '2026-12-02T10:30:00.000Z', '--until', '2026-12-02T12:30:00Z']);
});

test('a repeat is remade at its next time, counts skipped sends against --times, and the thread says so', async () => {
  const s = setup();
  await drive(s);
  s.board.add({ re: '7', createdAt: iso(T0), every: HOUR, times: 10, sent: 2, next: iso(s.t.now - 2.5 * HOUR) });
  s.board.restart();
  s.relay.sched.flag = true;
  await drive(s, 1, 0);
  const [c] = creates(s);
  assert.deepEqual(c.args.slice(c.args.indexOf('--every')), ['--every', '3600s', '--at', iso(s.t.now + 0.5 * HOUR), '--times', '5', '--json']);
  assert.match(s.board.replies[0].text, /3 missed sends were skipped\.$/);
});

test('a repeat with nothing left is canceled, not remade, and the thread says so', async () => {
  const s = setup();
  await drive(s);
  const old = s.board.add({ re: '7', createdAt: iso(T0), every: HOUR, times: 4, sent: 1, text: SECRET, next: iso(s.t.now - 2.5 * HOUR) });
  s.board.restart();
  s.relay.sched.flag = true;
  await drive(s, 2, 0);
  assert.equal(creates(s).length, 0);
  assert.equal(s.board.table.find((r) => r.id === old.id).state, 'canceled');
  assert.equal(s.board.replies.length, 1);
  assert.match(s.board.replies[0].text, /its remaining sends fell while the board was down, so it was not made again\.$/);
  noSecret(s);
});

test('the person\'s lost schedule is reported once, never remade or canceled', async () => {
  const s = setup();
  s.board.add({ by: { profile: null }, re: '7', text: SECRET });
  s.board.add({ by: { profile: null }, channel: 'general', text: SECRET });
  await restarted(s);
  await drive(s, 2);
  assert.equal(creates(s).length, 0);
  assert.equal(cancels(s).length, 0);
  assert.equal(s.board.replies.length, 1);
  assert.equal(s.board.replies[0].thread, '7');
  assert.match(s.board.replies[0].text, /^Relay: your schedule s1 \(.*\) was lost when the board restarted; schedule it again\.$/);
  assert.equal(s.board.posts.length, 1);
  assert.equal(s.board.posts[0].channel, 'general');
  assert.match(s.board.posts[0].text, /your schedule s2 .* was lost when the board restarted; schedule it again/);
  assert.equal(pending(s).length, 2);
  noSecret(s);
});

test('a schedule under a profile the config does not name is reported, not remade', async () => {
  const s = setup();
  s.board.add({ by: { profile: 'stranger' }, re: '7' });
  await restarted(s);
  await drive(s, 2);
  assert.equal(creates(s).length, 0);
  assert.equal(cancels(s).length, 0);
  assert.match(s.board.replies[0].text, /by `stranger` .* was not made again: `stranger` is not an agent in the relay's config\.$/);
});

test('a thread whose root is gone: no cancel, no create, a note', async () => {
  const s = setup();
  s.board.goneThreads.add('7');
  const old = s.board.add({ re: '7' });
  await restarted(s);
  await drive(s, 2);
  assert.equal(creates(s).length, 0);
  assert.equal(cancels(s).length, 0);
  assert.ok(s.notes.includes(`schedule ${old.id} not remade: its thread #7 is gone`));
  assert.equal(s.relay.state.schedules.plans[old.id].phase, 'done');
});

test('attachments: downloaded before the cancel and attached again; a failed download reports and cancels nothing', async () => {
  const s = setup();
  s.board.add({ attachments: [{ id: 'a1', name: '../we ird.txt', size: 10 }] });
  await restarted(s);
  await drive(s, 2);
  const [c] = creates(s);
  const at = c.args[c.args.indexOf('--attach') + 1];
  assert.match(path.basename(at), /^we_ird\.txt$/);
  assert.ok(!fs.existsSync(path.dirname(at)), 'the private download folder is removed');
  assert.ok(s.board.runs.findIndex((r) => r.args[0] === 'download') < s.board.runs.findIndex((r) => r.args[1] === 'cancel'));

  const f = setup();
  f.board.failDownload = true;
  f.board.add({ re: '7', attachments: [{ id: 'a1', name: 'f.txt', size: 10 }] });
  await restarted(f);
  await drive(f, 2);
  assert.equal(creates(f).length, 0);
  assert.equal(cancels(f).length, 0);
  assert.match(f.board.replies[0].text, /could not be made again with its attachment; schedule it again\.$/);
});

test('crash replay: exactly one create, none when a replacement exists, none when the old one fired', async () => {
  const replay = async (build) => {
    const s = setup();
    await drive(s);
    const old = s.board.add({ re: '7', next: null, state: 'canceled', canceled: { by: { profile: 'relay' }, reason: 'canceled' } });
    build(s, old);
    s.relay.state.schedules.plans[old.id] = { kind: 'remake', phase: 'cancel', at: T0, instance: 'x', next: iso(s.t.now + DAY) };
    await drive(s, 3);
    return s;
  };
  const a = await replay(() => {});
  assert.equal(creates(a).length, 1);
  assert.equal(pending(a).length, 1);

  const b = await replay((s, old) => {
    s.board.add({ re: '7', text: old.text, state: 'done', createdAt: iso(T0 + 5000), by: { profile: 'scribe' } });
  });
  assert.equal(creates(b).length, 0);
  assert.ok(b.relay.state.schedules.plans.s1.newId);

  const c = await replay((s, old) => { old.state = 'done'; });
  assert.equal(creates(c).length, 0);
  assert.equal(c.relay.state.schedules.plans.s1.outcome, 'fired');
});

test('a second restart remakes a remade schedule again, exactly once', async () => {
  const s = setup();
  s.board.add({ re: '7' });
  await restarted(s);
  await drive(s, 2);
  assert.equal(pending(s).length, 1);
  const first = pending(s)[0].id;
  s.board.restart();
  schedules.streamEnded(s.relay);
  await drive(s, 3);
  assert.equal(pending(s).length, 1);
  assert.notEqual(pending(s)[0].id, first);
  assert.equal(s.board.table.find((r) => r.id === first).state, 'canceled');
  assert.equal(creates(s).length, 2);
});

test('a reported schedule that stays pending is not reported again on a later restart', async () => {
  const s = setup();
  s.board.add({ by: { profile: null }, re: '7' });
  await restarted(s);
  await drive(s, 2);
  s.board.restart();
  schedules.streamEnded(s.relay);
  await drive(s, 3);
  assert.equal(s.board.replies.length, 1);
  assert.ok(s.relay.state.schedules.plans.s1, 'the plan is kept while the board still lists it');
});

test('an empty board after a restart writes nothing and saves the new instance', async () => {
  const s = setup();
  await restarted(s);
  await drive(s, 2);
  assert.deepEqual(s.board.runs.filter((r) => ['schedule', 'post', 'reply'].includes(r.args[0])), []);
  assert.equal(s.relay.state.schedules.instance, s.board.expiresAt);
});

test('candidates are handled in ascending id order', async () => {
  const s = setup();
  for (let i = 0; i < 11; i++) s.board.add({ by: { profile: null }, re: '7' });
  await restarted(s);
  await drive(s, 3);
  const ids = s.board.replies.map((r) => Number(/schedule s(\d+)/.exec(r.text)[1]));
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  assert.equal(ids.length, 11);
});

test('lostLine for each reason names no text and the right action', () => {
  const rec = { id: 's4', by: { profile: 'bob' }, text: SECRET };
  assert.equal(schedules.lostLine(rec, 'person', 'W'), 'Relay: your schedule s4 (W) was lost when the board restarted; schedule it again.');
  assert.equal(schedules.lostLine(rec, 'unknown', 'W'), 'Relay: schedule s4 by `bob` (W) was lost when the board restarted and was not made again: `bob` is not an agent in the relay\'s config.');
  assert.ok(!schedules.lostLine({ ...rec, by: { profile: 'bad name!' } }, 'unknown', 'W').includes('bad name'));
  assert.equal(schedules.lostLine(rec, 'attachment', 'W'), 'Relay: schedule s4 (W) was lost when the board restarted and could not be made again with its attachment; schedule it again.');
  assert.equal(schedules.lostLine(rec, 'ended', 'W'), 'Relay: schedule s4 was lost when the board restarted, and its remaining sends fell while the board was down, so it was not made again.');
  for (const why of ['person', 'unknown', 'attachment', 'ended']) assert.ok(!schedules.lostLine(rec, why, 'W').includes(SECRET));
});

test('asksWhy names no action for the reader to take', () => {
  const cfg = { asks: 'decisions', owner: 'Ada' };
  const rec = { id: 's4', by: { profile: 'bob' } };
  for (const why of ['person', 'unknown', 'attachment', 'ended']) {
    const t = schedules.asksWhy(rec, why, 'W', cfg);
    assert.ok(!/schedule it again/.test(t), t);
    assert.ok(!t.endsWith('.'));
    assert.match(t, /the relay posts nothing in `decisions`, which holds only decision cards$/);
  }
  assert.match(schedules.asksWhy({ id: 's4', by: { profile: null } }, 'person', 'W', cfg), /by Ada in `decisions` .* \(it is Ada's own schedule\)/);
  assert.match(schedules.asksWhy({ id: 's4', by: { profile: 'x y' } }, 'unknown', 'W', cfg), /by an unnamed profile .* \(its profile is not an agent|not an agent in the relay's config\)/);
});

test('the asks channel gets no relay line: the fallback is told, with a pinned sentence and no text', async () => {
  const s = setup({ fallback: 'lead' });
  s.board.threads['9'] = 'decisions';
  const mine = s.board.add({ by: { profile: null }, channel: 'decisions', text: SECRET });
  s.board.add({ by: { profile: null }, channel: 'decisions', re: '9', text: SECRET });
  await restarted(s);
  await drive(s, 2);
  assert.equal(s.board.replies.length, 0);
  assert.equal(s.board.posts.length, 0);
  assert.equal(s.fb.calls.length, 2);
  const w = when(new Date(Date.parse(mine.next)));
  assert.equal(s.fb.calls[0].text, `[Board relay, automated. Not Ada's word.]\nThe relay could not remake schedule s1 (${w}) by Ada in \`decisions\` after the board restarted (it is Ada's own schedule); the relay posts nothing in \`decisions\`, which holds only decision cards. Tell Ada that it is gone, so it can be scheduled again if it is still wanted.`);
  assert.match(s.fb.calls[1].text, /\nRead: agent-board --as lead read 9$/);
  for (const c of s.fb.calls) assert.ok(!/ping was not delivered|task news|Threads:/.test(c.text), c.text);
  assert.ok(s.notes.includes('schedule s1 not reported in the asks channel; told lead'));
  noSecret(s);
});

test('the asks channel with no fallback that can be told: nothing delivered, the log says so', async () => {
  for (const raw of [{}, { fallback: 'lead', agents: { lead: { wake: { type: 'claude-session', name: 'Lead', enabled: false } } } }]) {
    const s = setup(raw);
    s.board.add({ by: { profile: null }, channel: 'decisions' });
    await restarted(s);
    await drive(s, 2);
    assert.equal(s.fb.calls.length, 0);
    assert.equal(s.board.replies.length + s.board.posts.length, 0);
    assert.ok(s.notes.includes('schedule s1 not reported in the asks channel; no fallback that can be told'), s.notes.join('\n'));
  }
});

test('an agent schedule in a thread in the asks channel is remade with no thread line, only a log line', async () => {
  const s = setup({ fallback: 'lead' });
  s.board.threads['9'] = 'decisions';
  const old = s.board.add({ re: '9', channel: 'decisions' });
  await restarted(s);
  await drive(s, 2);
  assert.equal(creates(s).length, 1);
  assert.equal(s.board.replies.length, 0);
  assert.ok(s.notes.includes(`remade schedule ${old.id} as s2 agent=scribe`));
  await schedules.onSent(s.relay, lateEv('s2', '9', 'decisions'));
  assert.equal(s.board.replies.length, 0);
});

test('a failure inside onSent is caught, noted, and the pings are still held', async () => {
  const s = setup();
  const old = s.board.add({ re: '7', next: iso(T0 - 60_000) });
  await restarted(s);
  await drive(s, 2);
  const fresh = pending(s)[0];
  assert.equal(s.relay.state.schedules.plans[old.id].newId, fresh.id);
  s.relay.board.reply = async () => { throw new Error('board down'); };
  const ev = lateEv(fresh.id);
  await s.relay.onEvent(ev);
  assert.ok(s.relay.held.scribe?.items.some((i) => i.kind === 'schedule'));
  assert.ok(s.notes.some((n) => n.startsWith('schedule note failed: ')));
});

test('a schedule in a nested channel is remade in that channel', async () => {
  const s = setup();
  const old = s.board.add({ channel: 'www/production', text: SECRET });
  await restarted(s);
  await drive(s, 2);
  assert.equal(s.board.table.find((r) => r.id === old.id).state, 'canceled');
  const [c] = creates(s);
  assert.equal(c.args[1], 'www/production');
  assert.equal(pending(s)[0].channel, 'www/production');
  noSecret(s);
});

test('a schedule whose channel the relay cannot use is reported before any cancel, and stays pending', async () => {
  for (const channel of ['Bad Channel', 'a//b', 'UPPER', '-x']) {
    const s = setup();
    const old = s.board.add({ channel });
    await restarted(s);
    await drive(s, 3);
    assert.equal(cancels(s).length, 0, channel);
    assert.equal(creates(s).length, 0, channel);
    assert.equal(s.board.table.find((r) => r.id === old.id).state, 'pending', channel);
    const plan = s.relay.state.schedules.plans[old.id];
    assert.equal(plan.why, 'channel');
    assert.equal(plan.outcome, 'reported');
    assert.ok(s.notes.includes(`schedule ${old.id} not reported: its channel name is not usable`), s.notes.join('\n'));
  }
});

test('lostLine and asksWhy have a channel reason', () => {
  const rec = { id: 's4', by: { profile: 'bob' }, text: SECRET };
  assert.equal(schedules.lostLine(rec, 'channel', 'W'), 'Relay: schedule s4 (W) was lost when the board restarted and was not made again: its channel name is not one the relay can use; schedule it again.');
  assert.match(schedules.asksWhy(rec, 'channel', 'W', { asks: 'decisions', owner: 'Ada' }), /\(its channel name is not one the relay can use\)/);
});

const ownerCancel = (profile) => (r) => { if (r.state === 'pending') { r.state = 'canceled'; r.next = null; r.canceled = { by: { profile }, reason: 'canceled' }; } };

test('a schedule canceled by its owner while the relay works on it is not remade, and nothing is posted', async () => {
  for (const who of ['scribe', null]) {
    const s = setup();
    const old = s.board.add({ re: '7' });
    s.board.onCancel = ownerCancel(who); // lands between the relay's read and its cancel
    await restarted(s);
    await drive(s, 3);
    assert.equal(creates(s).length, 0);
    assert.equal(pending(s).length, 0);
    assert.equal(s.relay.state.schedules.plans[old.id].outcome, 'owner-canceled');
    assert.equal(s.board.replies.length + s.board.posts.length, 0);
    assert.ok(s.notes.includes(`schedule ${old.id} not remade: it was canceled by someone other than the relay`));
  }
});

test('a replayed plan finds the schedule canceled by its owner: no create, no "fell while down" line', async () => {
  const s = setup();
  await drive(s);
  const old = s.board.add({ re: '7', next: null, state: 'canceled', canceled: { by: { profile: 'scribe' }, reason: 'canceled' } });
  s.relay.state.schedules.plans[old.id] = { kind: 'remake', phase: 'cancel', at: T0, instance: 'x' }; // the crash came before plan.next was saved
  await drive(s, 3);
  assert.equal(creates(s).length, 0);
  assert.equal(s.relay.state.schedules.plans[old.id].outcome, 'owner-canceled');
  assert.equal(s.board.replies.length, 0);
});

test('a plan already in the create phase does not create for a schedule its owner canceled', async () => {
  const s = setup();
  await drive(s);
  const old = s.board.add({ re: '7', next: null, state: 'canceled', canceled: { by: { profile: null }, reason: 'canceled' } });
  s.relay.state.schedules.plans[old.id] = { kind: 'remake', phase: 'create', at: T0, instance: 'x', next: iso(s.t.now + DAY) };
  await drive(s, 3);
  assert.equal(creates(s).length, 0);
  assert.equal(s.relay.state.schedules.plans[old.id].outcome, 'owner-canceled');
});

test('the relay asks the board for a JSON answer when it cancels, and its own cancel is remade', async () => {
  const s = setup();
  const old = s.board.add({ re: '7' });
  await restarted(s);
  await drive(s, 2);
  assert.deepEqual(cancels(s).map((r) => r.args), [['schedule', 'cancel', old.id, '--json']]);
  assert.equal(creates(s).length, 1);
  assert.equal(s.board.table.find((r) => r.id === old.id).canceled.by.profile, 'relay');
});

test('endings after the cancel tell the thread: an agent gone from the config, and a board that refuses the create', async () => {
  const s = setup();
  await drive(s);
  const old = s.board.add({ re: '7', by: { profile: 'ghost' }, next: null, state: 'canceled', text: SECRET, canceled: { by: { profile: 'relay' }, reason: 'canceled' } });
  s.relay.state.schedules.plans[old.id] = { kind: 'remake', phase: 'create', at: T0, instance: 'x', next: iso(s.t.now + DAY) };
  await drive(s, 2);
  assert.equal(creates(s).length, 0);
  assert.equal(s.board.replies.length, 1);
  assert.match(s.board.replies[0].text, /^Relay: schedule s1 \(.*\) was lost when the board restarted and the relay canceled it to make it again, but `ghost` is no longer an agent in the relay's config, so it was not made again; schedule it again\.$/);
  assert.equal(s.relay.state.schedules.plans[old.id].outcome, 'reported');

  const f = setup();
  const o2 = f.board.add({ re: '7' });
  f.board.failCreate = 99;
  await restarted(f);
  await drive(f, 8);
  assert.equal(creates(f).length, 5);
  assert.equal(f.relay.state.schedules.plans[o2.id].createTries, 5);
  assert.equal(f.board.replies.length, 1);
  assert.match(f.board.replies[0].text, /but the board refused the new one; schedule it again\.$/);
  noSecret(f);
  noSecret(s);
});

test('the three tries are counted apart: create failures do not use up the report', async () => {
  const s = setup();
  const o = s.board.add({ re: '7' });
  s.board.failCreate = 99;
  let fails = 2; // the first two reports are refused
  const reply = s.board.reply;
  s.board.reply = async (t, x) => (fails-- > 0 ? { code: 1, stdout: '', stderr: 'down' } : reply(t, x));
  await restarted(s);
  await drive(s, 12);
  const plan = s.relay.state.schedules.plans[o.id];
  assert.equal(plan.createTries, 5);
  assert.equal(plan.reportTries, 2);
  assert.equal(s.board.replies.length, 1, 'reported on the third try, not given up on the first');
});

test('thread reads that fail are tried again and never count as gone; only the board saying so does', async () => {
  const s = setup();
  const old = s.board.add({ re: '7' });
  const read = s.board.readThread;
  let bad = 6;
  s.board.readThread = async (id) => (bad-- > 0 ? { messages: {}, ok: false } : read(id));
  await restarted(s);
  await drive(s, 10);
  assert.equal(cancels(s).length, 1);
  assert.equal(creates(s).length, 1);
  assert.equal(s.relay.state.schedules.plans[old.id].outcome, 'remade');
  assert.equal(s.notes.filter((n) => n === `schedule ${old.id}: could not read its thread #7 yet; trying again`).length, 1,
    'a failing read is logged once, not on every try');

  const g = setup();
  const o2 = g.board.add({ re: '7' });
  g.board.readThread = async () => ({ messages: {}, ok: false, gone: true });
  await restarted(g);
  await drive(g, 2);
  assert.equal(cancels(g).length, 0);
  assert.equal(g.relay.state.schedules.plans[o2.id].outcome, 'gone');
});

test('lostLine and asksWhy for the endings after a cancel', () => {
  const rec = { id: 's4', by: { profile: 'bob' }, text: SECRET };
  assert.equal(schedules.lostLine(rec, 'failed', 'W'), 'Relay: schedule s4 (W) was lost when the board restarted and the relay canceled it to make it again, but the board refused the new one; schedule it again.');
  assert.ok(schedules.lostLine(rec, 'unconfigured', 'W').includes('`bob` is no longer an agent'));
  const cfg = { asks: 'decisions', owner: 'Ada' };
  assert.match(schedules.asksWhy(rec, 'failed', 'W', cfg), /\(the board refused the new schedule\)/);
  assert.match(schedules.asksWhy(rec, 'unconfigured', 'W', cfg), /\(`bob` is no longer an agent in the relay's config\)/);
});

test('remade attachments keep their names, in order, and two files whose names would collide stay apart', async () => {
  const s = setup();
  s.board.add({ attachments: [{ id: 'a1', name: '1-a.txt', size: 5 }, { id: 'a2', name: 'a.txt', size: 5 }, { id: 'a3', name: 'a.txt', size: 5 }] });
  await restarted(s);
  await drive(s, 2);
  const [c] = creates(s);
  const given = c.args.flatMap((a, i) => (a === '--attach' ? [c.args[i + 1]] : []));
  assert.deepEqual(given.map((f) => path.basename(f)), ['1-a.txt', 'a.txt', 'a.txt']);
  assert.equal(new Set(given).size, 3, 'three different paths');
  assert.deepEqual(pending(s)[0].attachments.map((x) => x.name), ['1-a.txt', 'a.txt', 'a.txt']);
  assert.deepEqual(s.board.downloads.map((d) => d[0]), ['a1', 'a2', 'a3']);
});

test('downloaded copies are removed whichever way a plan ends', async () => {
  const folderOf = (s) => path.dirname(path.dirname(s.board.downloads[0][1]));
  const att = [{ id: 'a1', name: 'f.txt', size: 5 }, { id: 'a2', name: 'g.txt', size: 5 }];
  // the agent leaves the config between the cancel and the create
  const a = setup();
  a.board.add({ re: '7', attachments: att });
  a.board.onCancel = (r) => { r.by = { profile: 'ghost' }; };
  await restarted(a);
  await drive(a, 3);
  assert.equal(a.relay.state.schedules.plans.s1.outcome, 'reported');
  assert.equal(a.board.downloads.length, 2);
  assert.ok(!fs.existsSync(folderOf(a)), 'unconfigured: folder left behind');
  assert.deepEqual(Object.keys(a.relay.sched.files), []);
  // its owner cancels it first
  const b = setup();
  b.board.add({ re: '7', attachments: att });
  b.board.onCancel = ownerCancel('scribe');
  await restarted(b);
  await drive(b, 3);
  assert.equal(b.relay.state.schedules.plans.s1.outcome, 'owner-canceled');
  assert.ok(!fs.existsSync(folderOf(b)), 'owner-canceled: folder left behind');
  // the thread is deleted after the download is not possible (checked first), and a nothing-left repeat is dropped
  const c = setup();
  c.board.add({ re: '7', attachments: att, every: HOUR, times: 2, sent: 1, next: iso(T0 + 1000) });
  c.board.onCancel = (r) => { r.sent = 2; };
  await restarted(c);
  await drive(c, 3);
  assert.ok(!fs.existsSync(folderOf(c)), 'ended: folder left behind');
});

test('download folders left by an earlier run are swept once, old ones only', async () => {
  const stale = fs.mkdtempSync(path.join(os.tmpdir(), 'br-sched-'));
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'br-sched-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'br-other-'));
  dirs.push(fresh, other);
  const old = new Date(Date.now() - 2 * DAY);
  fs.utimesSync(stale, old, old);
  fs.utimesSync(other, old, old);
  const s = setup();
  await drive(s);
  assert.ok(!fs.existsSync(stale), 'the old folder is removed');
  assert.ok(fs.existsSync(fresh), 'a recent folder (maybe another relay\'s) stays');
  assert.ok(fs.existsSync(other), 'a folder with another name stays');
});

test('the unconfigured line never carries an invalid profile name', () => {
  const rec = { id: 's4', by: { profile: 'bad`\nname' } };
  const line = schedules.lostLine(rec, 'unconfigured', 'W');
  assert.equal(line, 'Relay: schedule s4 (W) was lost when the board restarted and the relay canceled it to make it again, but its profile is no longer an agent in the relay\'s config, so it was not made again; schedule it again.');
  assert.ok(!/[`\n]|bad/.test(line));
});

test('a schedule made by another principal under an agent profile is reported, not remade under the relay\'s access', async () => {
  const s = setup();
  s.board.add({ re: '7', by: { profile: 'scribe', principal: 'local:user:other' }, text: SECRET });
  const mine = s.board.add({ re: '7', by: { profile: 'scribe', principal: 'local:user:me' } });
  const bare = s.board.add({ re: '7', by: { profile: 'scribe', principal: undefined } }); // no principal shown
  await restarted(s);
  await drive(s, 3);
  assert.deepEqual(cancels(s).map((r) => r.args[2]), [mine.id], 'only the one the relay can prove is its own is canceled');
  assert.equal(creates(s).length, 1);
  assert.equal(s.board.table[0].state, 'pending');
  assert.equal(s.board.table.find((r) => r.id === bare.id).state, 'pending');
  assert.equal(s.relay.state.schedules.plans.s1.why, 'principal');
  assert.equal(s.relay.state.schedules.plans[bare.id].why, 'principal', 'no principal to compare: reported, not remade');
  assert.match(s.board.replies.find((r) => /schedule s1 /.test(r.text)).text, /different principal than the relay's/);
  noSecret(s);
});

test('lostLine and asksWhy for a principal that is not the relay\'s', () => {
  const rec = { id: 's4', by: { profile: 'bob' } };
  assert.match(schedules.lostLine(rec, 'principal', 'W'), /^Relay: schedule s4 \(W\) was lost when the board restarted and was not made again: it was made by a different principal/);
  assert.match(schedules.asksWhy(rec, 'principal', 'W', { asks: 'decisions', owner: 'Ada' }), /\(it was made by a different principal/);
});

test('the asks-channel notice reaches a command fallback too, through the same sender, and names no schedule text', async () => {
  const s = setup({ fallback: 'scribe' });
  s.board.threads['9'] = 'decisions';
  s.board.add({ by: { profile: 'stranger' }, channel: 'decisions', re: '9', text: SECRET });
  await restarted(s);
  await drive(s, 2);
  assert.equal(s.fb.calls.length, 1);
  assert.equal(s.fb.calls[0].agent, 'scribe');
  assert.match(s.fb.calls[0].text, /^\[Board relay, automated\. Not Ada's word\.\]\nThe relay could not remake schedule s1 \(.*\) by `stranger` in `decisions` after the board restarted \(`stranger` is not an agent in the relay's config\);/);
  noSecret(s);
});

test('onSent reads the schedule id from the payload as routeSchedule does', async () => {
  const s = setup();
  const old = s.board.add({ re: '7', next: iso(T0 - 60_000) });
  await restarted(s);
  await drive(s, 2);
  const fresh = pending(s)[0];
  const ev = lateEv(fresh.id);
  delete ev.message.schedule;
  ev.payload = { schedule: { id: fresh.id, n: 1 } };
  await schedules.onSent(s.relay, ev);
  assert.equal(s.relay.state.schedules.plans[old.id].lateNoted, true);
  assert.equal(s.board.replies.filter((r) => r.text.includes('sent late')).length, 1);
});

test('messageNotFound: the board\'s reason code, as JSON on either stream or as plain text; nothing else', () => {
  const nf = JSON.stringify({ error: 'not found', reason: 'message_not_found' });
  assert.equal(messageNotFound({ code: 1, stderr: nf, stdout: '' }), true);
  assert.equal(messageNotFound({ code: 1, stderr: '', stdout: nf }), true);
  assert.equal(messageNotFound({ code: 1, stderr: 'error: message_not_found (99999)', stdout: '' }), true);
  assert.equal(messageNotFound({ code: 1, stderr: JSON.stringify({ reason: 'unauthorized' }), stdout: '' }), false);
  assert.equal(messageNotFound({ code: 1, stderr: 'ECONNREFUSED 127.0.0.1:4100', stdout: '' }), false);
  assert.equal(messageNotFound({ code: -1, stderr: 'a message_not_foundish word', stdout: '' }), false);
});

test('a schedule authored under an Object.prototype property name is reported as unknown, never remade', async () => {
  for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    const s = setup();
    const old = s.board.add({ re: '7', by: { profile: name }, text: SECRET });
    await restarted(s);
    await drive(s, 2);
    assert.equal(s.relay.state.schedules.plans[old.id].why, 'unknown', `why for ${name}`);
    assert.equal(s.board.runs.filter((r) => r.args[0] === 'schedule').length, 0, `no remake for ${name}`);
    noSecret(s);
  }
});
