// Schedules after a board restart, against a fake board that keeps its own schedule table: no processes, no network.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Relay } from '../src/relay.mjs';
import { normalize } from '../src/config.mjs';
import * as schedules from '../src/schedules.mjs';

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
    threads: {}, // root id -> channel
    failCreate: 0, goneThreads: new Set(),
  };
  b.restart = () => { b.expiresAt = new Date(t.now + 30 * DAY).toISOString().replace(/\.\d+Z$/, 'Z'); };
  b.add = (rec) => {
    b.seq += 1;
    const r = { id: `s${b.seq}`, channel: 'general', re: null, text: 'x', labels: {}, noSync: false, attachments: [],
      first: null, every: null, until: null, times: null, sent: 0, next: new Date(t.now + DAY).toISOString(), state: 'pending',
      by: { profile: 'scribe' }, createdAt: new Date(t.now).toISOString(), ...rec };
    b.table.push(r);
    return r;
  };
  const flag = (args, name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const flags = (args, name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
  const ok = (o) => ({ code: 0, stdout: JSON.stringify(o), stderr: '' });
  b.run = async (args, opts = {}) => {
    b.runs.push({ args, opts });
    const [a0, a1] = args;
    if (a0 === 'whoami') return b.whoamiFail ? { code: 1, stdout: '', stderr: 'down' } : ok({ source: b.source, expiresAt: b.expiresAt });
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
      if (r && r.state === 'pending') { r.state = 'canceled'; r.next = null; } // the real board clears next
      return { code: 0, stdout: '', stderr: '' };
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
        by: { profile: opts.as ?? null }, attachments: flags(args, '--attach').map((p, i) => ({ id: `n${i}`, name: path.basename(p) })),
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
async function drive(s, times = 1) {
  for (let i = 0; i < times; i++) {
    s.t.now += 10_000;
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
