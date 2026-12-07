#!/usr/bin/env node
// Check src/ (outside src/theme/) and bin/ for plain-object initializers or unguarded bracket lookups into
// cfg.agents, agents, held, or state/thread maps. Names such as constructor and toString pass PROFILE_RE, so
// lookups into plain objects resolve inherited Object.prototype properties.
//
//   node scripts/check-own-keys.mjs
//
// Exit 1 when any hit is found.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAP_NAMES = [
  'agents', 'held', 'webhookLast', 'goneSince', 'repliedAt',
  'threads', 'woke', 'plans', 'sent', 'waiting', 'before', 'gone',
  'thread', 'messages',
];
const MAP_ALT = MAP_NAMES.join('|');
const PLAIN_INIT_RE = new RegExp(`(?<![A-Za-z0-9_$.])(${MAP_ALT})\\s*(?::|=|\\?\\?=)\\s*\\{\\s*\\}`, 'g');
const LOOKUP_RE = new RegExp(`(?<![A-Za-z0-9_$.])((?:[A-Za-z0-9_$.]+\\.)?(?:${MAP_ALT}))(?:\\?\\.)?\\[([^\\]]+)\\]`, 'g');
const FUNC_BOUNDARY_RE = /^(?:\s*(?:export\s+)?(?:async\s+)?function\b|\s*(?:async\s+)?[A-Za-z_$][A-Za-z0-9_$]*\s*\([^)]*\)\s*\{)/;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replace JS comments with spaces while keeping line numbers intact. */
function stripComments(source) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') { out += next ?? ''; i += 2; continue; }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '/' && next === '/' && source[i - 1] !== ':' && source[i - 1] !== '\\') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    if (c === '\'' || c === '"') quote = c;
    out += c;
    i += 1;
  }
  return out;
}

function hasOwnGuard(lines, idx, target, key) {
  const guardRe = new RegExp(`Object\\.hasOwn\\(\\s*${escapeRe(target)}\\s*,\\s*${escapeRe(key.trim())}\\s*\\)`);
  const start = Math.max(0, idx - 5);
  for (let i = idx; i >= start; i -= 1) {
    if (guardRe.test(lines[i])) return true;
    if (i < idx && FUNC_BOUNDARY_RE.test(lines[i])) break;
  }
  return false;
}

function hasNullProtoDecl(lines, idx, target) {
  if (target.includes('.')) return false;
  const declRe = new RegExp(`\\b(?:const|let)\\s+${escapeRe(target)}\\s*=\\s*(?:Object\\.create\\(\\s*null\\s*\\)|nullMap\\()`);
  for (let i = idx - 1; i >= 0; i -= 1) {
    if (declRe.test(lines[i])) return true;
    if (FUNC_BOUNDARY_RE.test(lines[i])) break;
  }
  return false;
}

/** Return an array of hit descriptions for one source file. */
export function checkSource(label, source) {
  const lines = stripComments(source).split('\n');
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    PLAIN_INIT_RE.lastIndex = 0;
    for (const m of line.matchAll(PLAIN_INIT_RE)) {
      hits.push(`${label}:${i + 1}  plain object initializer for ${m[1]} (use Object.create(null) or nullMap())`);
    }
    LOOKUP_RE.lastIndex = 0;
    for (const m of line.matchAll(LOOKUP_RE)) {
      const target = m[1];
      const key = m[2];
      if (/^\d+$/.test(key.trim())) continue;
      const before = line.slice(0, m.index);
      if (/\bdelete\s+$/.test(before)) continue;
      const after = line.slice(m.index + m[0].length);
      if (/^\s*=(?!=)/.test(after)) continue;
      if (hasOwnGuard(lines, i, target, key) || hasNullProtoDecl(lines, i, target)) continue;
      hits.push(`${label}:${i + 1}  unguarded lookup ${m[0]} (guard with Object.hasOwn or a null-prototype map)`);
    }
  }
  return hits;
}

function listFiles(dir, skip = []) {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (skip.some((s) => full === s || full.startsWith(s + '/'))) continue;
    if (ent.isDirectory()) out.push(...listFiles(full, skip));
    else if (ent.name.endsWith('.mjs')) out.push(full);
  }
  return out.sort();
}

export function checkRepo(root) {
  const files = [
    ...listFiles(join(root, 'src'), [join(root, 'src', 'theme')]),
    ...listFiles(join(root, 'bin')),
  ];
  const hits = [];
  for (const file of files) {
    hits.push(...checkSource(relative(root, file), readFileSync(file, 'utf8')));
  }
  return { files, hits };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { files, hits } = checkRepo(root);
  console.log(`checked ${files.length} files in src/ and bin/`);
  if (hits.length) {
    console.log(`${hits.length} hit(s):`);
    for (const h of hits) console.log(`  ${h}`);
    process.exit(1);
  }
  console.log('no hits');
}
