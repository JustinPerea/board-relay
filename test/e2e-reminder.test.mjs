// The answered-card query against a real `vb serve` on a free port with its own data folder: the label filters, the
// asker on the card, and that a completed card drops out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { answeredCards } from '../src/reminder.mjs';
import { ownerOf } from '../src/route.mjs';
import { relayBoard, runVb, vbScript } from '../src/vb.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'board-relay-e2e-reminder-'));
const file = join(dir, 'board-relay.json');
let serve;
let url;

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

const agent = (as, args) => spawnSync(process.execPath, [join(root, 'bin/agent-board.mjs'), '--as', as, ...args],
  { encoding: 'utf8', timeout: 60000, env: { ...process.env, BOARD_RELAY_CONFIG: file, BOARD_PROFILE: '' } });

async function until(what, fn, ms = 40000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

before(async () => {
  const port = await freePort();
  url = `http://127.0.0.1:${port}/api/board`;
  serve = spawn(process.execPath, [vbScript(), 'serve', '--port', String(port), '--dir', join(dir, 'board'), '--no-open'],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  serve.stdout.on('data', (d) => { out += d; });
  serve.stderr.on('data', (d) => { out += d; });
  try {
    await until('vb serve', () => {
      if (serve.exitCode !== null) throw new Error(`vb serve exited (${serve.exitCode})`);
      return out.includes('serving a local board');
    }, 20000);
  } catch (error) {
    throw new Error(`${error.message}. Its output:\n${out}`);
  }
  writeFileSync(file, JSON.stringify({
    board: url,
    owner: 'Ada',
    stateDir: join(dir, 'state'),
    channels: { asks: 'decisions' },
    agents: { scribe: { wake: { type: 'command', argv: [process.execPath, join(root, 'examples/scribe.mjs')] } } },
  }));
  const setup = spawnSync(process.execPath, [join(root, 'bin/board-relay.mjs'), 'setup', '--config', file],
    { encoding: 'utf8', timeout: 60000 });
  assert.equal(setup.status, 0, `board-relay setup: ${setup.error ?? ''} ${setup.signal ?? ''}\n${setup.stdout}${setup.stderr}`);
});

after(async () => {
  if (serve && serve.exitCode === null && serve.signalCode === null) {
    const closed = new Promise((r) => serve.once('close', r));
    serve.kill('SIGINT');
    await Promise.race([closed, new Promise((r) => setTimeout(r, 5000))]);
    if (serve.exitCode === null && serve.signalCode === null) serve.kill('SIGKILL');
  }
  rmSync(dir, { recursive: true, force: true });
});

test('a card labeled replied=yes is listed with its asker until its task is completed', async () => {
  const cfg = loadConfig(file);
  const { run } = relayBoard(cfg);
  const asked = agent('scribe', ['ask', 'Ship it?', '--recommend', 'Yes', '--yes', 'I ship', '--no', 'I wait', '--blocking', 'nothing', '--risk', 'none']);
  assert.equal(asked.status, 0, asked.stderr);
  const id = asked.stdout.match(/^#(\d+)/)[1];

  assert.deepEqual(await answeredCards(run, 'decisions'), { ok: true, tasks: [] }, 'not answered yet');
  const labeled = await runVb(['label', id, 'replied=yes'], { url, as: 'relay' });
  assert.equal(labeled.code, 0, labeled.stderr);

  const listed = await answeredCards(run, 'decisions');
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.tasks.map((t) => String(t.message.id)), [id]);
  assert.equal(ownerOf(listed.tasks[0].message), 'scribe');

  assert.equal(agent('scribe', ['tasks', 'claim', id]).status, 0);
  const done = agent('scribe', ['tasks', 'complete', id, 'done']);
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(await answeredCards(run, 'decisions'), { ok: true, tasks: [] });
});
