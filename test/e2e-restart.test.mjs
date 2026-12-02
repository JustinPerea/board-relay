// End to end: a real `vb serve` that is stopped and started again with the relay running in this process.
// Nothing here touches a board you already run.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { Relay } from '../src/relay.mjs';
import { runVb, vbScript } from '../src/vb.mjs';
import { INSTANCE_LIFETIME_MS } from '../src/schedules.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'board-relay-restart-'));
let serve;
let port;
let url;
let relay;
let running;
let readyAt = 0;
const ac = new AbortController();

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port: p } = s.address();
    s.close(() => resolve(p));
  });
});

const person = (args, input) => runVb(args, { url, input });
const scribe = (args, input) => runVb(args, { url, as: 'scribe', input });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const relayLog = () => { try { return readFileSync(join(dir, 'state', 'relay.log'), 'utf8').split('\n').slice(-25).join('\n'); } catch { return '(none)'; } };

async function until(what, fn, ms = 40000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}. Relay log:\n${relayLog()}\nstate: ${JSON.stringify(relay?.state?.schedules)}\nsched: ${JSON.stringify(relay?.sched)}`);
    await sleep(500);
  }
}

async function startServe() {
  serve = spawn(process.execPath, [vbScript(), 'serve', '--port', String(port), '--dir', join(dir, 'board'), '--no-open'],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const me = serve;
  serve.stdout.on('data', (d) => { out += d; });
  serve.stderr.on('data', (d) => { out += d; });
  try {
    await until('vb serve', () => {
      if (me.exitCode !== null) throw new Error(`vb serve exited (${me.exitCode})`);
      return out.includes('serving a local board');
    }, 20000);
  } catch (error) {
    throw new Error(`${error.message}. Its output:\n${out}`);
  }
  readyAt = Date.now();
}

async function stopServe() {
  if (!serve || serve.exitCode !== null || serve.signalCode !== null) return;
  const closed = new Promise((r) => serve.once('close', r));
  serve.kill('SIGINT');
  await Promise.race([closed, sleep(5000)]);
  if (serve.exitCode === null && serve.signalCode === null) serve.kill('SIGKILL');
}

const whoami = async () => JSON.parse((await runVb(['whoami', '--json'], { url, as: 'relay' })).stdout);
const schedulesOf = async (...extra) => JSON.parse((await person(['schedules', '--all', '--json', ...extra])).stdout).schedules;

before(async () => {
  port = await freePort();
  url = `http://127.0.0.1:${port}/api/board`;
  await startServe();
  writeFileSync(join(dir, 'lead-inbox.sh'), `#!/bin/sh\ncat >> "${join(dir, 'lead-inbox.txt')}"\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'board-relay.json'), JSON.stringify({
    board: url, owner: 'Ada', fallback: 'lead', stateDir: join(dir, 'state'),
    agentCommand: `node ${join(root, 'bin/agent-board.mjs')}`,
    timing: { quietSeconds: 1, maxHoldSeconds: 3 },
    agents: {
      scribe: { wake: { type: 'command', argv: [process.execPath, join(root, 'examples/scribe.mjs')] } },
      lead: { wake: { type: 'command', argv: [join(dir, 'lead-inbox.sh')] } },
    },
  }));
  const file = join(dir, 'board-relay.json');
  const setup = spawnSync(process.execPath, [join(root, 'bin/board-relay.mjs'), 'setup', '--config', file],
    { encoding: 'utf8', timeout: 60000 });
  assert.equal(setup.status, 0, `board-relay setup: ${setup.stdout}${setup.stderr}`);
  relay = new Relay(loadConfig(file), { configFile: file });
  running = relay.run({ signal: ac.signal });
  // Without this wait a restart before the first probe reads as the first look, and nothing is remade.
  await until('the relay to record the board', () => relay.state.schedules?.instance, 20000);
});

after(async () => {
  ac.abort();
  await running?.catch(() => {});
  await stopServe();
  rmSync(dir, { recursive: true, force: true });
});

test('a not-yet-due agent schedule survives a real board restart, under its own profile', async () => {
  const made = await scribe(['schedule', 'general', '--file', '-', '--in', '1h', '--json'], 'tracer-not-due');
  assert.equal(made.code, 0, made.stderr);
  const old = JSON.parse(made.stdout).schedule;
  const before = (await whoami()).expiresAt;
  await until('the relay to have this board as its baseline', () => relay.state.schedules?.instance === before);
  // The new board's start is known only to the second (expiresAt), and a schedule made in the same second as the
  // restart is treated as made after it, so it is not remade (the safe direction). Keep the restart a second clear.
  await sleep(1100);

  await stopServe();
  await startServe();

  const now = await until('the schedule to be made again', async () => {
    const all = await schedulesOf();
    const o = all.find((r) => r.id === old.id);
    const fresh = all.find((r) => r.state === 'pending' && r.by?.profile === 'scribe' && r.id !== old.id && r.text === 'tracer-not-due');
    return o?.state === 'canceled' && fresh;
  });
  assert.equal(now.next, old.next);
  // the board names the relay as the canceler, which is how a replay tells its own cancel from the owner's
  const canceled = (await schedulesOf()).find((r) => r.id === old.id);
  assert.equal(canceled.canceled?.by?.profile, 'relay');
  const after = (await whoami()).expiresAt;
  assert.notEqual(after, before);
  // the 30-day lifetime constant: expiresAt is the start of this vb serve plus exactly that, to the second
  const drift = Math.abs(Date.parse(after) - INSTANCE_LIFETIME_MS - readyAt);
  assert.ok(drift < 10000, `expiresAt minus the lifetime is ${drift} ms from the ready line`);
});

test('readThread says gone only when the board answers that the message does not exist', async () => {
  const missing = await relay.board.readThread('99999');
  assert.equal(missing.ok, false);
  assert.equal(missing.gone, true);
  const root = JSON.parse((await person(['post', 'general', '--file', '-', '--json'], 'a root for readThread')).stdout).message.id;
  const found = await relay.board.readThread(root);
  assert.equal(found.ok, true);
  assert.equal(found.gone, undefined);
  assert.ok(found.messages[String(root)]);
});

/** Every message object in a `vb read --json` document. */
const messagesIn = (doc) => {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') {
      if ('id' in o && 'by' in o && 'text' in o) out.push(o);
      Object.values(o).forEach(walk);
    }
  };
  walk(doc);
  return out;
};
const readJson = async (target) => messagesIn(JSON.parse((await person(['read', String(target), '--json'])).stdout));

test('a late one-off is sent once with its thread line, the person\'s schedule is reported once, and a second restart remakes once', async () => {
  const root = await scribe(['post', 'general', 'a thread for a late schedule']);
  assert.equal(root.code, 0, root.stderr);
  const rootId = root.stdout.trim().split(/\s+/)[0];
  const lateMade = await scribe(['schedule', rootId, '--file', '-', '--in', '3s', '--json'], 'late-one');
  assert.equal(lateMade.code, 0, lateMade.stderr);
  const mine = await person(['schedule', 'general', '--file', '-', '--in', '1h', '--json'], 'mine');
  assert.equal(mine.code, 0, mine.stderr);
  const mineId = JSON.parse(mine.stdout).schedule.id;

  await stopServe();
  await sleep(4500); // the 3 s schedule falls due while the board is down
  await startServe();

  await until('the late schedule to be sent with its line', async () => {
    const m = await readJson(rootId);
    return m.filter((x) => x.text === 'late-one').length === 1
      && m.filter((x) => x.by?.profile === 'relay' && /sent late: the board was down at its time \(\d\d:\d\d\)/.test(x.text)).length === 1;
  });
  const about = (m) => m.filter((x) => x.by?.profile === 'relay' && new RegExp(`your schedule ${mineId} .* was lost when the board restarted; schedule it again`).test(x.text));
  await until('the person\'s schedule to be reported', async () => about(await readJson('general')).length === 1);
  const mineNow = (await schedulesOf()).find((r) => r.id === mineId);
  assert.equal(mineNow.state, 'pending', 'the person\'s schedule is not canceled');
  assert.equal((await schedulesOf()).filter((r) => r.text === 'mine').length, 1, 'and not made again');

  // a second restart: the agent's not-yet-due schedule is made again once more, the person's is not reported twice
  await stopServe();
  await startServe();
  await until('the tracer schedule to be made again once more', async () => {
    const all = (await schedulesOf()).filter((r) => r.text === 'tracer-not-due');
    return all.filter((r) => r.state === 'pending').length === 1 && all.filter((r) => r.state === 'canceled').length === 3;
  });
  await sleep(1000);
  assert.equal(about(await readJson('general')).length, 1, 'reported once, not again');
  assert.equal((await readJson(rootId)).filter((x) => x.text === 'late-one').length, 1, 'the late schedule was sent once');
});
