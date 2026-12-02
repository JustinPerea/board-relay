// Loaded before every test (`node --import` in package.json): no test may reach a real model.
//
// The tests start other processes (the relay and agent-board in e2e.test.mjs, `vb serve`, wake commands), so the
// block has to reach them too, not only this process:
// - NODE_OPTIONS carries this file to every node process started below this one;
// - PATH starts with a folder of stubs for the agent CLIs (claude, codex, cursor-agent, devin, hermes, ...), so a
//   shell script or a program started by name gets a stub that fails, whatever process starts it;
// - CLAUDE_CONFIG_DIR points at an empty folder, so the claude-session wake finds no live session on this machine.
// In each process it also makes fetch, http(s).request and child_process throw for a model host or an agent CLI.
// A wake that trims its environment (the resume wake keeps PATH, not NODE_OPTIONS) still gets the PATH stubs.
import childProcess from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BLOCKED_COMMANDS = ['claude', 'codex', 'cursor-agent', 'devin', 'hermes', 'gemini', 'agy', 'grok',
  'openai', 'llm', 'ollama', 'aider'];
export const BLOCKED_HOSTS = ['anthropic.com', 'claude.ai', 'claude.com', 'openai.com', 'chatgpt.com',
  'generativelanguage.googleapis.com', 'aiplatform.googleapis.com', 'x.ai', 'grok.com', 'cursor.sh', 'cursor.com',
  'devin.ai', 'cognition.ai', 'nousresearch.com', 'openrouter.ai', 'mistral.ai', 'groq.com', 'together.xyz',
  'cohere.ai', 'cohere.com', 'deepseek.com', 'fireworks.ai', 'perplexity.ai'];
const MARK = 'BOARD_RELAY_TEST_MODEL_BLOCK';

export class ModelCallBlocked extends Error {
  constructor(what) {
    super(`blocked in tests: ${what} could reach a model (test/setup/no-live-models.mjs)`);
    this.code = 'MODEL_CALL_BLOCKED';
  }
}

export function blockedHost(host) {
  const h = String(host ?? '').toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  return BLOCKED_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
}

export function blockedCommand(file) {
  const name = basename(String(file ?? '')).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  return BLOCKED_COMMANDS.includes(name) || /^claude-/.test(name);
}

// ---------------------------------------------------------------- environment, once per test run

if (!process.env[MARK]) {
  const dir = mkdtempSync(join(tmpdir(), 'board-relay-no-models-'));
  const bin = join(dir, 'bin');
  const claudeConfig = join(dir, 'claude-config');
  mkdirSync(bin);
  mkdirSync(join(claudeConfig, 'sessions'), { recursive: true });
  for (const name of BLOCKED_COMMANDS) {
    const f = join(bin, name);
    writeFileSync(f, `#!/bin/sh\necho "blocked in tests: ${name} could reach a model" >&2\nexit 97\n`);
    chmodSync(f, 0o755);
  }
  process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`;
  process.env.CLAUDE_CONFIG_DIR = claudeConfig;
  const self = new URL(import.meta.url).href;
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import=${self}`.trim();
  process.env[MARK] = dir;
  const owner = process.pid;
  process.on('exit', () => { if (process.pid === owner) rmSync(dir, { recursive: true, force: true }); });
}

// ---------------------------------------------------------------- this process

const realFetch = globalThis.fetch;
if (realFetch && !realFetch.blocksModels) {
  const guarded = async function fetch(input, init) {
    const url = typeof input === 'string' || input instanceof URL ? new URL(String(input)) : new URL(input.url);
    if (blockedHost(url.hostname)) throw new ModelCallBlocked(`fetch ${url.hostname}`);
    return realFetch(input, init);
  };
  guarded.blocksModels = true;
  globalThis.fetch = guarded;
}

function hostOf(args) {
  const [a, b] = args;
  if (typeof a === 'string' || a instanceof URL) return new URL(String(a)).hostname;
  const o = a ?? b ?? {};
  return o.hostname ?? o.host ?? '';
}
for (const mod of [http, https]) {
  for (const name of ['request', 'get']) {
    const real = mod[name];
    if (real.blocksModels) continue;
    const guarded = function (...args) {
      const host = hostOf(args);
      if (blockedHost(host)) throw new ModelCallBlocked(`${name} ${host}`);
      return real.apply(this, args);
    };
    guarded.blocksModels = true;
    mod[name] = guarded;
  }
}

// exec and execSync run a shell line; the PATH stubs cover those. These take the program as the first argument.
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork']) {
  const real = childProcess[name];
  if (real.blocksModels) continue;
  const guarded = function (file, ...rest) {
    if (blockedCommand(file)) throw new ModelCallBlocked(`${name} ${basename(String(file))}`);
    return real.call(this, file, ...rest);
  };
  guarded.blocksModels = true;
  childProcess[name] = guarded;
}
syncBuiltinESMExports();

export const blockFile = fileURLToPath(import.meta.url);
