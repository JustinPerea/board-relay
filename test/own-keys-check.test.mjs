import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSource } from '../scripts/check-own-keys.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('check-own-keys script passes on src/ and bin/', () => {
  const r = spawnSync(process.execPath, [join(root, 'scripts/check-own-keys.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /no hits/);
});

test('checkSource flags plain initializers and unguarded lookups, and allows guarded or null-prototype ones', () => {
  for (const bad of [
    'const agents = {};',
    'return { held: {}, webhookLast: {} };',
    'const x = cfg.agents[name];',
    'if (agents[name]) return;',
    'const h = (this.held[agent] ??= { items: [] });',
    'const since = now - (state.webhookLast[agent] ?? 0);',
    'const th = (st.threads[id] ??= {});',
    'const last = st.woke[agent];',
    'if (st.plans[rec.id]) continue;',
    'const root = thread[rootId];',
  ]) {
    assert.ok(checkSource('bad.mjs', bad).length > 0, `should flag: ${bad}`);
  }

  for (const ok of [
    'const agents = Object.create(null);',
    'return { held: nullMap(), webhookLast: nullMap() };',
    'const entry = Object.hasOwn(cfg.agents, name) ? cfg.agents[name] : null;',
    'if (!Object.hasOwn(cfg.agents, name)) return;\nconst x = cfg.agents[name].tool;',
    'const h = Object.hasOwn(this.held, agent) ? this.held[agent] : (this.held[agent] = { items: [] });',
    'const agents = Object.create(null);\nconst x = agents[name];',
    'delete this.held[agent];',
    'const first = threads[0];',
    '// cfg.agents[name] in a comment',
  ]) {
    assert.deepEqual(checkSource('ok.mjs', ok), [], `should allow: ${ok}`);
  }
});
