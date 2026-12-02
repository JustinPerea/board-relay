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

  await stopServe();
  await startServe();

  const now = await until('the schedule to be made again', async () => {
    const all = await schedulesOf();
    const o = all.find((r) => r.id === old.id);
    const fresh = all.find((r) => r.state === 'pending' && r.by?.profile === 'scribe' && r.id !== old.id && r.text === 'tracer-not-due');
    return o?.state === 'canceled' && fresh;
  });
  assert.equal(now.next, old.next);
  const after = (await whoami()).expiresAt;
  assert.notEqual(after, before);
  // the 30-day lifetime constant: expiresAt is the start of this vb serve plus exactly that, to the second
  const drift = Math.abs(Date.parse(after) - INSTANCE_LIFETIME_MS - readyAt);
  assert.ok(drift < 10000, `expiresAt minus the lifetime is ${drift} ms from the ready line`);
});
