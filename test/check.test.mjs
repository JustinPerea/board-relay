import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('board-relay check warns about a missing folder, program or headers file, and still lists the agent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'br-check-'));
  try {
    const file = join(dir, 'board-relay.json');
    writeFileSync(file, JSON.stringify({ agents: {
      ok: { wake: { type: 'command', argv: ['node', '-e', '0'] } },
      tool: { tool: true, wake: { type: 'resume', enabled: false, argv: ['no-such-tool-xyz', '{session}'], sessionEnv: 'X',
        sessionPattern: '^[a-z]+$', cwd: join(dir, 'missing') } },
      hook: { tool: true, wake: { type: 'webhook', enabled: false, url: 'https://example.com/h', headersFile: join(dir, 'h.json') } },
    } }));
    const r = spawnSync(process.execPath, [resolve('bin/board-relay.mjs'), '--config', file, 'check'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /tool .*resume, turned off\n.*warning: the folder .*missing does not exist\n.*warning: `no-such-tool-xyz` is not on PATH/);
    assert.match(r.stdout, /warning: the headers file .*h\.json does not exist yet/);
    assert.doesNotMatch(r.stdout.split('\n').filter((l) => l.includes(' ok ')).join('\n'), /warning/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('board-relay check warns when a Claude Code session would not find this config from its folder', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'br-check-')));
  try {
    const home = join(dir, 'home');
    const userDir = join(home, '.config', 'board-relay');
    const here = join(dir, 'relay');
    const far = join(dir, 'project');
    const own = join(dir, 'own');
    for (const d of [userDir, here, far, own]) mkdirSync(d, { recursive: true });
    symlinkSync(here, join(dir, 'via-link'));
    const file = join(here, 'board-relay.json');
    writeFileSync(file, JSON.stringify({ agents: {
      far: { wake: { type: 'claude-session', name: 'Far', cwd: far } },
      near: { wake: { type: 'claude-session', name: 'Near', cwd: here } },
      linked: { wake: { type: 'claude-session', name: 'Linked', cwd: join(dir, 'via-link') } },
      own: { wake: { type: 'claude-session', name: 'Own', cwd: own } },
      named: { wake: { type: 'claude-session', name: 'Named' } },
      off: { wake: { type: 'claude-session', name: 'Off', enabled: false } },
      cmd: { wake: { type: 'command', argv: ['node', '-e', '0'] } },
    } }));
    writeFileSync(join(own, 'board-relay.json'), '{}');
    const check = () => {
      const r = spawnSync(process.execPath, [resolve('bin/board-relay.mjs'), '--config', file, 'check'],
        { encoding: 'utf8', env: { ...process.env, HOME: home, BOARD_RELAY_CONFIG: '' } });
      assert.equal(r.status, 0, r.stderr);
      return (name) => r.stdout.split(/\n(?=  \S)/).find((b) => b.startsWith(`  ${name} `)) ?? assert.fail(`no ${name}`);
    };

    // No user config yet: sessions outside the relay's folder find nothing.
    let block = check();
    assert.match(block('far'), /warning: agent-board there finds no config.*ln -sf /);
    assert.match(block('named'), /warning: the session is found by name.*finds no config/);
    assert.match(block('own'), /warning: the session's folder has its own .*own.board-relay\.json/);
    for (const name of ['near', 'linked', 'off', 'cmd']) assert.doesNotMatch(block(name), /warning/, name);

    // A different config in ~/.config/board-relay/.
    writeFileSync(join(userDir, 'board-relay.json'), '{}');
    block = check();
    assert.match(block('far'), /warning: agent-board there reads .*a different config/);

    // The user config is a link to this one: only the folder with its own file is still wrong.
    rmSync(join(userDir, 'board-relay.json'));
    symlinkSync(file, join(userDir, 'board-relay.json'));
    block = check();
    for (const name of ['far', 'named', 'near', 'linked']) assert.doesNotMatch(block(name), /warning/, name);
    assert.match(block('own'), /warning: the session's folder has its own/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a config read through a link takes relative paths from the folder the file really is in', async () => {
  const { loadConfig } = await import('../src/config.mjs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'br-link-')));
  try {
    const real = join(dir, 'repo');
    const links = join(dir, 'links');
    for (const d of [real, links]) mkdirSync(d);
    writeFileSync(join(real, 'board-relay.json'), JSON.stringify({ agents: { s: { wake: { type: 'command', argv: ['node', 'x.mjs'] } } } }));
    symlinkSync(join(real, 'board-relay.json'), join(links, 'board-relay.json'));
    assert.equal(loadConfig(join(links, 'board-relay.json')).stateDir, join(real, '.board-relay'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the link command check prints repairs a dangling link and survives a quote in the path', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "br-it's-")));
  try {
    const home = join(dir, 'home');
    const userDir = join(home, '.config', 'board-relay');
    const here = join(dir, 'relay');
    for (const d of [userDir, here]) mkdirSync(d, { recursive: true });
    symlinkSync(join(dir, 'gone.json'), join(userDir, 'board-relay.json'));
    const file = join(here, 'board-relay.json');
    writeFileSync(file, JSON.stringify({ agents: { named: { wake: { type: 'claude-session', name: 'Named' } } } }));
    const run = () => spawnSync(process.execPath, [resolve('bin/board-relay.mjs'), '--config', file, 'check'],
      { encoding: 'utf8', env: { ...process.env, HOME: home } });
    const fix = run().stdout.match(/link it there: (.*)$/m)?.[1];
    assert.ok(fix, 'check prints a link command');
    assert.equal(spawnSync('sh', ['-c', fix], { encoding: 'utf8' }).status, 0);
    assert.equal(realpathSync(join(userDir, 'board-relay.json')), file);
    assert.doesNotMatch(run().stdout, /warning/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
