// The test setup that keeps every test away from real models (test/setup/no-live-models.mjs) is in force here
// and in the processes the tests start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import https from 'node:https';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sendMessage } from '../src/wake/claude-session.mjs';

test('fetch to a model host throws before any request is made', async () => {
  await assert.rejects(fetch('https://api.anthropic.com/v1/messages', { method: 'POST' }), { code: 'MODEL_CALL_BLOCKED' });
  await assert.rejects(fetch(new URL('https://api.openai.com/v1/responses')), { code: 'MODEL_CALL_BLOCKED' });
  await assert.rejects(fetch(new Request('https://generativelanguage.googleapis.com/v1/models')), { code: 'MODEL_CALL_BLOCKED' });
  assert.throws(() => https.request('https://api.x.ai/v1/chat'), { code: 'MODEL_CALL_BLOCKED' });
  assert.throws(() => https.request({ hostname: 'cloud.cursor.sh', path: '/' }), { code: 'MODEL_CALL_BLOCKED' });
});

test('starting an agent CLI from node throws, by name or by path', () => {
  for (const bin of ['claude', 'codex', 'cursor-agent', 'devin', 'hermes', '/opt/x/bin/claude', 'claude-jp']) {
    assert.throws(() => spawn(bin, ['-p', 'hi']), { code: 'MODEL_CALL_BLOCKED' }, bin);
    assert.throws(() => spawnSync(bin, ['-p', 'hi']), { code: 'MODEL_CALL_BLOCKED' }, bin);
  }
});

test('the claude -p messenger fails without starting claude', async () => {
  const r = await sendMessage('uds:/nowhere.sock', 'PING', { timeoutMs: 5000 });
  assert.equal(r.ok, false);
  assert.match(r.detail, /blocked in tests/);
});

test('a shell script gets a stub for each agent CLI on PATH', () => {
  const r = spawnSync('/bin/sh', ['-c', 'claude -p hi; echo "rc=$?"'], { encoding: 'utf8' });
  assert.match(r.stdout, /rc=97/);
  assert.match(r.stderr, /blocked in tests: claude/);
});

test('the claude-session wake sees an empty sessions folder, not this machine\'s', () => {
  assert.ok(process.env.CLAUDE_CONFIG_DIR);
  assert.deepEqual(readdirSync(join(process.env.CLAUDE_CONFIG_DIR, 'sessions')), []);
});

test('a node process started by a test is blocked too', () => {
  const code = "fetch('https://api.anthropic.com/v1/messages').then(() => console.log('reached'), (e) => console.log(e.code))";
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'MODEL_CALL_BLOCKED');
});

test('local servers and other hosts are not blocked', async () => {
  const { blockedHost, blockedCommand } = await import('./setup/no-live-models.mjs');
  for (const h of ['127.0.0.1', 'localhost', 'example.com', 'notanthropic.com']) assert.equal(blockedHost(h), false, h);
  for (const c of ['node', '/usr/bin/git', 'vb', 'claudette']) assert.equal(blockedCommand(c), false, c);
});

test('npm test loads the setup before every test file', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts.test, /^node --import \.\/test\/setup\/no-live-models\.mjs --test /);
  assert.equal(process.env.BOARD_RELAY_TEST_MODEL_BLOCK !== undefined, true);
});
