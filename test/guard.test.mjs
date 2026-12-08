import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { normalize } from '../src/config.mjs';
import {
  BOOL_FLAGS, KNOWN, REFUSED, SHORT_BOOL_FLAGS, SHORT_VALUE_FLAGS, VALUE_FLAGS,
  card, decide, does, expandBy, handoffCheck, isDecisionCard, ownSession, parse, pinnedProfile,
  planWithSession, prepare, replaceFileWithStdin, withSession,
} from '../src/guard.mjs';

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const cfg = normalize({
  owner: 'Ada',
  ownerNames: ['ada-l'],
  agents: {
    lead: { wake: { type: 'claude-session', name: 'Lead' } },
    scribe: { wake: { type: 'command', argv: ['true'] } },
    codex: { tool: true, wake: { type: 'resume', argv: ['codex', 'exec', 'resume', '{session}', '-'], sessionEnv: 'CODEX_THREAD_ID', sessionPattern: UUID, cwd: '/tmp' } },
  },
  pin: [{ process: '/CloudBot\\.app/', profile: 'cloudbot' }],
}, '/tmp');

const refused = (argv, env = {}, opts) => decide(argv, env, cfg, opts);

test('no profile is refused; whoami and help need none', () => {
  assert.match(refused(['post', 'lanes', 'hi']), /No profile/);
  assert.equal(refused(['whoami']), null);
  assert.equal(refused(['--help']), null);
  assert.equal(refused([]), null);
  assert.equal(refused(['post', 'lanes', 'hi'], { BOARD_PROFILE: 'scribe' }), null);
});

test('flags that point at another board are refused, even with =', () => {
  for (const f of ['--url', '--scope', '--team', '--name', '--ensure'])
    assert.match(refused(['--as', 'scribe', 'read', 'lanes', f, 'x']), new RegExp(`${f} points at a board`));
  assert.match(refused(['--as', 'scribe', 'read', 'lanes', '--url=http://x']), /--url points/);
});

test('the person\'s names, the relay\'s profile and bad names are refused', () => {
  for (const p of ['ada', 'Ada', 'ada-l', 'me', 'human', 'owner']) assert.match(refused(['--as', p, 'post', 'lanes', 'x']), /names the person/);
  assert.match(refused(['--as', 'relay', 'post', 'lanes', 'x']), /relay's own profile/);
  assert.match(refused(['--as', '9lives', 'post', 'lanes', 'x']), /not a valid profile/);
  assert.match(refused(['--as=', 'post', 'lanes', 'x']), /No profile/);
});

test('commands that change the board or settings are refused', () => {
  for (const c of ['serve', 'hooks', 'grants', 'sync', 'conformance', 'inspect', 'list', 'ls'])
    assert.match(refused(['--as', 'scribe', c]), /is not for agents/);
  assert.match(refused(['--as', 'scribe', '--limit', '10', 'serve']), /`serve` is not for agents/);
  assert.match(refused(['--as', 'scribe', '--', 'serve']), /`serve` is not for agents/);
  assert.match(refused(['--as', 'scribe', '--port', '4101', 'serve']), /not a flag agent-board allows/);
  assert.match(refused(['--as', 'scribe', '--dir', 'read', 'serve']), /not a flag agent-board allows/);
});

test('free text into the asks channel is refused; a real decision card is not', () => {
  const valid = card(base).text;
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', 'should I?']), /decision card/);
  assert.match(refused(['--as', 'scribe', 'tasks', 'create', 'decisions', 'should I?']), /decision card/);
  assert.match(refused(['--as', 'scribe', 'schedule', 'decisions', 'later?', '--in', '1h']), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', 'q?\n```json#decision@1\n{}\n```']), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', 'see json#decision@1']), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', 'should I?', '--idempotency-key', 'json#decision@1']), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', 'should I?', '--idempotency-key', valid]), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', 'should I?', '--label', 'note=json#decision@1']), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', '-']), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', '--file', 'card.txt']), /decision card/);
  assert.match(refused(['--as', 'scribe', '--', 'post', 'decisions', 'should I?']), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', `\`\`\`text\n${valid}\n\`\`\``]), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', valid.split('\n').map((l) => `> ${l}`).join('\n')]), /decision card/);
  assert.equal(isDecisionCard(valid), true);
  assert.equal(isDecisionCard(card({ ...base, answerWith: 'A / B', evidence: 'https://example.com' }).text), true);
  assert.equal(isDecisionCard('q?\n```json#decision@1\n{"recommend":"Yes","if_yes":"Go","if_no":"No","blocking":"none","risk":"bad"}\n```'), false);
  assert.equal(isDecisionCard('q?\n```json#decision@1\n{"recommend":"Yes","if_yes":"Go","if_no":"No","blocking":"none","risk":"none","extra":1}\n```'), false);
  assert.equal(isDecisionCard('q?\n```json#decision@1\n{"recommend":"Yes","if_yes":"Go","if_no":"No","blocking":"none","risk":"none"}'), false);
  assert.equal(refused(['--as', 'scribe', 'post', 'decisions', valid]), null);
  const json = valid.slice(valid.indexOf('```json'));
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', `Some note first.\n\n${valid}`]), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', `${valid}\n\nSome note after.`]), /decision card/);
  assert.match(refused(['--as', 'scribe', 'post', 'decisions', `${valid}\n\n${json}`]), /decision card/);
  assert.equal(isDecisionCard(`${valid}\n\n${json}`), false);
  assert.equal(isDecisionCard(card({ ...base, ask: '``` is how a code fence starts, right?' }).text), true);
  assert.equal(refused(['--as', 'scribe', 'tasks', 'create', 'decisions', valid]), null);
  assert.equal(refused(['--as', 'scribe', 'schedule', 'decisions', valid, '--in', '1h']), null);
  assert.equal(refused(['--as', 'scribe', 'post', 'decisions', '--', valid]), null);
  assert.equal(refused(['--as', 'scribe', 'post', 'lanes', 'decisions']), null);
  assert.equal(refused(['--as', 'scribe', 'read', 'decisions']), null);
});

test('a pinned process tree may write only as its pinned profile', () => {
  const chain = [['10', '/usr/bin/node'], ['9', '/Applications/CloudBot.app/Contents/MacOS/helper']];
  assert.equal(pinnedProfile(chain, cfg), 'cloudbot');
  assert.equal(pinnedProfile([['10', '/bin/zsh']], cfg), null);
  assert.match(refused(['--as', 'lead', 'post', 'lanes', 'x'], {}, { pinned: 'cloudbot' }), /may only write as `cloudbot`/);
  assert.equal(refused(['--as', 'cloudbot', 'post', 'lanes', 'x'], {}, { pinned: 'cloudbot' }), null);
});

test('handoff tasks must name an agent the relay knows', () => {
  const check = (argv, plan) => handoffCheck(parse(argv).argv, 'tasks', cfg, plan ? () => plan : null);
  assert.match(check(['--as', 'lead', 'tasks', 'create', 'handoffs', 'do it']), /names the agent it is for/);
  assert.match(check(['--as', 'lead', 'tasks', 'create', 'handoffs', 'do it', '--for', 'nobody']), /`nobody` is not an agent/);
  assert.equal(check(['--as', 'lead', 'tasks', 'create', 'handoffs', 'do it', '--for', 'scribe']), null);
  assert.equal(check(['--as', 'lead', 'tasks', 'create', 'handoffs', 'do it', '--for=Scribe']), null);
  assert.equal(check(['--as', 'lead', 'tasks', 'create', 'lanes', 'my own todo']), null);
  assert.match(check(['--as', 'lead', 'tasks', 'assign', '12', 'ghost']), /`ghost` is not an agent/);
  assert.match(check(['--as', 'lead', 'tasks', 'create', 'handoffs', '--file', 'p.json'], [{ text: 'a' }]), /names no agent/);
  assert.equal(check(['--as', 'lead', 'tasks', 'create', 'handoffs', '--file', 'p.json'], [{ text: 'a', for: 'scribe' }]), null);
  // decide() can't read the plan file, so it leaves the plan to the caller instead of refusing it
  assert.equal(refused(['--as', 'lead', 'tasks', 'create', 'handoffs', '--file', 'p.json']), null);
  for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.match(check(['--as', 'lead', 'tasks', 'create', 'handoffs', 'do it', '--for', name]), /is not an agent/, `handoff --for ${name}`);
    assert.match(check(['--as', 'lead', 'tasks', 'assign', '12', name]), /is not an agent/, `handoff assign ${name}`);
    assert.match(check(['--as', 'lead', 'tasks', 'create', 'handoffs', '--file', 'p.json'], [{ text: 'a', for: name }]), /is not an agent/, `handoff plan ${name}`);
    assert.equal(refused(['--as', 'scribe', name]), null, `decide does not treat ${name} as a refused command`);
    assert.equal(ownSession(name, cfg, {}), null, `ownSession ${name}`);
  }
});

test('a caller can\'t set the session label; the tool\'s own is added from its environment', () => {
  const sid = '0199a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b';
  assert.match(refused(['--as', 'codex', 'label', '12', 'session=abc']), /set by agent-board itself/);
  assert.match(refused(['--as', 'codex', 'label', '12', '--unset', 'session']), /set by agent-board itself/);
  assert.match(refused(['--as', 'codex', 'label', '12', '--unset=Session']), /set by agent-board itself/);
  assert.equal(refused(['--as', 'codex', 'label', '12', '--unset', 'topic']), null);
  assert.deepEqual(withSession(['reply', '12', 'hi', '--label', 'session=evil', '--label=session=evil2'], null), ['reply', '12', 'hi']);
  assert.deepEqual(withSession(['reply', '12', 'hi'], sid), ['reply', '12', 'hi', '--label', `session=${sid}`]);
  assert.equal(ownSession('codex', cfg, { CODEX_THREAD_ID: sid }), sid);
  assert.equal(ownSession('codex', cfg, { CODEX_THREAD_ID: '--help' }), null);
  assert.equal(ownSession('scribe', cfg, { CODEX_THREAD_ID: sid }), null);
});

test('--by takes a bare agent name', () => {
  assert.deepEqual(expandBy(['schedules', '--by', 'lead'], 'schedules', 'ada'), ['schedules', '--by', 'ada/lead']);
  assert.deepEqual(expandBy(['schedules', '--by=lead'], 'schedules', 'ada'), ['schedules', '--by=ada/lead']);
  assert.deepEqual(expandBy(['read', 'lanes', '--by', 'me'], 'read', 'ada'), ['read', 'lanes', '--by', 'me']);
});

const base = { ask: 'Ship the docs?', recommend: 'Yes, they are reviewed', ifYes: 'I publish them', ifNo: 'They stay a draft', blocking: 'nothing', risk: 'public' };

test('a card: one question, fields in a decision@1 block, labels for the list', () => {
  const { text, labels } = card(base);
  assert.match(text, /^Ship the docs\?\n\n```json#decision@1\n/);
  assert.deepEqual(labels, { kind: 'decision', blocking: 'no', risk: 'public' });
  assert.equal(card({ ...base, blocking: 'the release' }).labels.blocking, 'yes');
  assert.throws(() => card({ ...base, ask: 'Ship the docs' }), /ending in "\?"/);
  assert.throws(() => card({ ...base, risk: 'maybe' }), /--risk is one of/);
  assert.throws(() => card({ ...base, recommend: 'x' }), /--recommend needs 2 to 300/);
});

test('a card may not slip a delete or a spend into its yes', () => {
  assert.throws(() => card({ ...base, risk: 'none', ifYes: 'I publish, then delete the old archive' }), /deletes or overwrites/);
  assert.throws(() => card({ ...base, risk: 'none', ifYes: 'I buy the domain' }), /spends money/);
  assert.equal(card({ ...base, risk: 'public', also: ['irreversible'], ifYes: 'I publish, then delete the old archive' }).labels.also, 'irreversible');
  assert.ok(card({ ...base, ask: 'Delete the old archive?', risk: 'none', ifYes: 'I delete it' }));
  assert.throws(() => card({ ...base, risk: 'none', also: ['money'] }), /--also needs a --risk/);
});

test('does: what a yes sets in motion, read from the yes line', () => {
  assert.deepEqual(does('I merge it to main and deploy.'), ['merges', 'deploys']);
  assert.deepEqual(does('Merge, then push the tag.'), ['merges']);
  assert.deepEqual(does('I won\'t merge until you look.'), []);
  assert.deepEqual(does('I do not push anything.'), []);
});

test('vb gets --url and --as before a `--`, so positional text after `--` can\'t swallow them', async () => {
  const { vbArgv } = await import('../src/vb.mjs');
  const a = vbArgv(['post', 'lanes', '--', '- item'], 'http://127.0.0.1:4100/api/board', 'scribe');
  assert.deepEqual(a.slice(1), ['post', 'lanes', '--url', 'http://127.0.0.1:4100/api/board', '--as', 'scribe', '--', '- item']);
  assert.deepEqual(vbArgv(['read', '5'], 'u', 'p').slice(1), ['read', '5', '--url', 'u', '--as', 'p']);
});

test('the messenger prompt fences the text with a per-call tag the text can\'t contain', async () => {
  const { messengerPrompt } = await import('../src/wake/claude-session.mjs');
  const p1 = messengerPrompt('uds:/x.sock', 'hello');
  const p2 = messengerPrompt('uds:/x.sock', 'hello');
  assert.notEqual(p1, p2);
  assert.throws(() => messengerPrompt('uds:/x.sock', 'abc TAG abc', 'TAG'), /contains the marker/);
});

test('a flag\'s value is never taken for the command', () => {
  assert.match(refused(['--idempotency-key', 'whoami', 'post', 'general', 'x']), /No profile/);
  assert.match(refused(['-h', 'post', 'lanes', 'x']), /No profile/);
  assert.match(refused(['--label', 'whoami', 'post', 'lanes', 'x']), /No profile/);
  assert.match(refused(['--limit', 'whoami', 'post', 'lanes', 'x']), /No profile/);
  assert.match(refused(['--some-new-flag', 'whoami', 'post', 'lanes', 'x']), /not a flag agent-board allows/);
  assert.match(refused(['whoami', 'post', 'lanes', 'x']), /No profile/);
  assert.equal(refused(['help', 'post']), null);
  assert.equal(refused(['post', '--help']), null);
  assert.equal(refused(['ask', '--help']), null);
  assert.equal(refused(['help']), null);
  assert.equal(refused(['-h']), null);
  assert.equal(refused(['-v']), null);
  assert.match(refused(['post', 'lanes', 'x', '--help']), /No profile/);
});

test('tasks run is refused while every other tasks subcommand keeps working', () => {
  for (const argv of [
    ['--as', 'scribe', 'tasks', 'run', '12', '--', 'echo', 'hi'],
    ['--as', 'scribe', 'tasks', 'run', '--ready', 'lanes', '--', 'echo', 'hi'],
    ['--as', 'scribe', 'tasks', '--ready', 'run', 'lanes', '--', 'echo', 'hi'],
    ['--as', 'scribe', 'tasks', '--', 'run', '12', '--', 'echo', 'hi'],
    ['--as', 'scribe', '--', 'tasks', 'run', '12', '--', 'echo', 'hi'],
    ['--as', 'scribe', 'tasks', 'run'],
  ]) {
    assert.match(refused(argv), /`tasks run` is not for agents/, argv.join(' '));
  }
  assert.match(refused(['--as', 'scribe', 'tasks', 'run', '12', '--result', 'ok', '--', 'echo', 'hi']), /not a flag agent-board allows/);
  for (const argv of [
    ['--as', 'scribe', 'tasks'],
    ['--as', 'scribe', 'tasks', 'handoffs', '--state', 'ready', '--limit', '10'],
    ['--as', 'scribe', 'tasks', 'create', 'lanes', 'do it', '--claim', '--lease', '15m', '--needs', '10'],
    ['--as', 'scribe', 'tasks', 'create', 'handoffs', 'do it', '--for', 'scribe'],
    ['--as', 'scribe', 'tasks', 'claim', '12'],
    ['--as', 'scribe', 'tasks', 'claim', '--ready', 'handoffs', '--wait', '5m', '--lease', '15m'],
    ['--as', 'scribe', 'tasks', 'renew', '12', '--lease', '15m'],
    ['--as', 'scribe', 'tasks', 'release', '12'],
    ['--as', 'scribe', 'tasks', 'complete', '12', 'done'],
    ['--as', 'scribe', 'tasks', 'fail', '12', 'blocked on db'],
    ['--as', 'scribe', 'tasks', 'block', '12', 'need ok', '--kind', 'awaiting_approval'],
    ['--as', 'scribe', 'tasks', 'unblock', '12'],
    ['--as', 'scribe', 'tasks', 'reopen', '12'],
    ['--as', 'scribe', 'tasks', 'assign', '12', 'scribe'],
    ['--as', 'scribe', 'tasks', 'assign', '12', '--pool'],
    ['--as', 'scribe', 'tasks', 'needs', '12', '10', '11'],
    ['--as', 'scribe', 'tasks', 'needs', '12', '--none'],
    ['--as', 'scribe', 'tasks', 'cancel', '12', 'superseded'],
  ]) {
    assert.equal(refused(argv), null, argv.join(' '));
  }
});

test('flag parsing matches vb: only allowed flags pass, short flags and --mentions parse like vb', () => {
  for (const argv of [
    ['--as', 'scribe', '--dir', 'read', 'serve'],
    ['--as', 'scribe', '--user', 'read', 'grants', 'create'],
    ['--as', 'scribe', '--app', 'read', 'grants', 'create'],
    ['--as', 'scribe', '--allow-host', 'read', 'serve'],
    ['--as', 'scribe', '--agent', 'read', 'hook'],
    ['--as', 'scribe', '--result', 'read', 'tasks'],
    ['--as', 'scribe', '--sync', 'slack:#dev', 'post', 'lanes', 'hi'],
    ['--as', 'scribe', '-p', 'read', 'grants'],
    ['--as', 'scribe', '-e', 'read', 'grants'],
    ['--as', 'scribe', '-ap', 'read', 'grants'],
  ]) {
    assert.match(refused(argv), /not a flag agent-board allows/, argv.join(' '));
  }
  assert.match(refused(['--as', 'scribe', '-n', 'read', 'serve']), /`serve` is not for agents/);
  assert.match(refused(['--as', 'scribe', '-an', 'read', 'serve']), /`serve` is not for agents/);
  assert.match(refused(['--as', 'scribe', '--mentions', 'serve']), /`serve` is not for agents/);
  assert.match(refused(['--as', 'scribe', '--claim', 'read', 'grants']), /`--claim` is only allowed after `tasks`/);
  assert.match(refused(['--as', 'scribe', '--claim', 'tasks', 'create', 'lanes', 'hi']), /`--claim` is only allowed after `tasks`/);
  assert.match(refused(['--as', 'scribe', 'post', 'lanes', 'hi', '--claim']), /`--claim` is only allowed after `tasks`/);
  assert.match(refused(['--as', 'scribe', 'tasks', 'create', 'lanes', 'hi', '--claim=1']), /does not take a value/);
  assert.match(refused(['--as', 'scribe', 'read', 'lanes', '--json=1']), /does not take a value/);
  assert.match(refused(['--as', 'scribe', 'read', 'lanes', '--limit']), /needs a value/);
  assert.match(refused(['--as', 'scribe', 'read', 'lanes', '--limit', '--', 'serve']), /needs a value/);
  assert.match(refused(['--as', 'scribe', 'read', 'lanes', '-n']), /needs a value/);

  for (const argv of [
    ['--as', 'scribe', 'post', 'lanes', 'hi', '--label=kind=note', '--no-sync'],
    ['--as', 'scribe', 'post', 'lanes', '--file', '-'],
    ['--as', 'scribe', 'post', 'lanes', '-'],
    ['--as', 'scribe', 'post', 'lanes', '--', '- starts with dash'],
    ['--as', 'scribe', 'reply', '12', 'ok', '--after=11', '--idempotency-key=k1'],
    ['--as', 'scribe', 'read', 'lanes', '-n', '5', '--mentions'],
    ['--as', 'scribe', 'read', 'lanes', '-n5', '--mentions', '@ada', '--text=-dash'],
    ['--as', 'scribe', 'read', 'lanes', '--mentions=me', '--by=lead'],
    ['--as', 'scribe', 'tail', 'lanes', '-an', '5'],
    ['--as', 'scribe', 'tail', 'lanes', '-an5'],
    ['--as', 'scribe', 'wait', 'lanes', '--mentions', '--timeout=10m'],
    ['--as', 'scribe', 'schedule', 'lanes', 'hi', '--every=1h', '-u', '2026-12-31T00:00:00Z'],
    ['--as', 'scribe', 'schedules', '-a', '--by=lead'],
    ['--as', 'scribe', 'label', '12', 'state=fixed', '--unset=wip'],
    ['--as', 'scribe', 'download', '-Yt2mR8vQ1x0pLk3sF7dA9'],
    ['--as', 'scribe', 'session'],
    ['--as', 'scribe', 'ask', 'Ship it?', '--recommend=Yes', '--yes', 'I ship', '--no', 'Wait', '--blocking', 'nothing', '--risk=none', '--dry-run'],
  ]) {
    assert.equal(refused(argv), null, argv.join(' '));
  }
});

test('repeated --as and --as differing from BOARD_PROFILE are refused', () => {
  for (const argv of [
    ['--as', 'scribe', '--as', 'lead', 'post', 'lanes', 'hi'],
    ['--as', 'scribe', '--as', 'scribe', 'post', 'lanes', 'hi'],
    ['--as', 'scribe', '--as=lead', 'post', 'lanes', 'hi'],
    ['--as=scribe', '--as', 'lead', 'post', 'lanes', 'hi'],
    ['--as=scribe', '--as=lead', 'post', 'lanes', 'hi'],
    ['--as', 'scribe', 'post', 'lanes', 'hi', '--as', 'lead'],
    ['--as', 'scribe', '--as', 'lead', 'whoami'],
  ]) {
    assert.match(refused(argv), /passed more than once/, argv.join(' '));
  }
  assert.match(refused(['--as', 'lead', 'post', 'lanes', 'hi'], { BOARD_PROFILE: 'scribe' }), /does not match BOARD_PROFILE/);
  assert.match(refused(['--as=lead', 'post', 'lanes', 'hi'], { BOARD_PROFILE: 'scribe' }), /does not match BOARD_PROFILE/);
  assert.match(refused(['--as=', 'post', 'lanes', 'hi'], { BOARD_PROFILE: 'scribe' }), /does not match BOARD_PROFILE/);
  assert.match(refused(['--as', 'lead', 'whoami'], { BOARD_PROFILE: 'scribe' }), /does not match BOARD_PROFILE/);
  assert.match(refused(['--as']), /needs a profile name/);
  assert.match(refused(['--as', '--help', 'post', 'lanes', 'hi']), /needs a profile name/);

  assert.equal(refused(['--as', 'scribe', 'post', 'lanes', 'hi']), null);
  assert.equal(refused(['--as=scribe', 'post', 'lanes', 'hi']), null);
  assert.equal(refused(['post', 'lanes', 'hi'], { BOARD_PROFILE: 'scribe' }), null);
  assert.equal(refused(['--as', 'scribe', 'post', 'lanes', 'hi'], { BOARD_PROFILE: 'scribe' }), null);
  assert.equal(refused(['--as=Scribe', 'post', 'lanes', 'hi'], { BOARD_PROFILE: 'scribe' }), null);
  assert.equal(refused(['whoami'], { BOARD_PROFILE: 'scribe' }), null);
  assert.equal(refused(['--help'], { BOARD_PROFILE: 'scribe' }), null);
  assert.equal(refused(['--as', 'scribe', 'post', 'lanes', '--', '--as', 'lead']), null);
});

test('caller-given session= labels are refused on every command and in tasks create plans', async () => {
  for (const argv of [
    ['--as', 'codex', 'label', '12', 'session=abc'],
    ['--as', 'codex', 'label', '12', '--', 'session=abc'],
    ['--as', 'codex', '--', 'label', '12', 'session=abc'],
    ['--as', 'codex', 'post', 'lanes', 'hi', '--label', 'session=abc'],
    ['--as', 'codex', 'post', 'lanes', 'hi', '--label=session=abc'],
    ['--as', 'codex', 'reply', '12', 'hi', '--label', 'session=abc'],
    ['--as', 'codex', 'reply', '12', 'hi', '--label=session=abc'],
    ['--as', 'codex', 'schedule', 'lanes', 'hi', '--in', '1h', '--label', 'session=abc'],
    ['--as', 'codex', 'schedule', 'lanes', 'hi', '--in', '1h', '--label=session=abc'],
    ['--as', 'codex', 'tasks', 'create', 'lanes', 'hi', '--label', 'session=abc'],
    ['--as', 'codex', 'tasks', 'create', 'lanes', 'hi', '--label=session=abc'],
    ['--as', 'codex', 'read', 'lanes', '--label', 'session=abc'],
  ]) {
    assert.match(refused(argv), /set by agent-board itself/, argv.join(' '));
  }
  assert.equal(refused(['--as', 'codex', 'post', 'lanes', 'session=abc']), null);
  assert.equal(refused(['--as', 'codex', 'post', 'lanes', 'hi', '--label', 'kind=note']), null);
  assert.equal(refused(['--as', 'codex', 'schedule', 'lanes', 'hi', '--in', '1h', '--label', 'kind=note']), null);

  assert.match(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file', '-']), /stdin/);
  assert.match(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file=-']), /stdin/);
  for (const argv of [
    ['--as', 'codex', 'tasks', 'create', 'lanes', '--file', 'a.json', '--file', 'b.json'],
    ['--as', 'codex', 'tasks', 'create', 'lanes', '--file=a.json', '--file', 'b.json'],
    ['--as', 'codex', 'tasks', 'create', 'handoffs', '--file', 'a.json', '--file=b.json'],
  ]) {
    let called = false;
    assert.match(refused(argv, {}, { readPlan: () => { called = true; return []; } }), /passed more than once/, argv.join(' '));
    assert.equal(called, false, 'two --file flags are refused before reading');
    assert.match(refused(argv), /passed more than once/, `no readPlan: ${argv.join(' ')}`);
  }

  for (const labels of [
    { session: 'abc' },
    { SESSION: 'abc' },
    { Session: 'abc' },
    { kind: 'note', session: 'abc' },
  ]) {
    assert.match(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file', 'p.json'], {},
      { readPlan: () => [{ text: 'a', labels }] }), /set by agent-board itself/, JSON.stringify(labels));
  }
  assert.match(refused(['--as', 'codex', 'tasks', 'create', 'handoffs', '--file=p.json'], {},
    { readPlan: () => [{ text: 'a', for: 'scribe', labels: { SESSION: 'abc' } }] }), /set by agent-board itself/);

  for (const badLabels of [
    null,
    [],
    ['kind=note'],
    ['session=abc'],
    'session=abc',
    'kind=note',
    42,
    true,
    { kind: 42 },
    { kind: null },
    { kind: ['note'] },
    JSON.parse('{"__proto__":"x"}'),
    JSON.parse('{"__proto__":{"session":"x"}}'),
  ]) {
    assert.match(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file', 'p.json'], {},
      { readPlan: () => [{ text: 'a', labels: badLabels }] }), /invalid labels/, JSON.stringify(badLabels));
  }

  assert.match(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file', 'p.json'], {},
    { readPlan: () => { throw new Error('ENOENT'); } }), /can't be read as JSON/);
  assert.match(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file', 'p.json'], {},
    { readPlan: () => ({ text: 'not an array' }) }), /must be a JSON array/);
  assert.match(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file', 'p.json'], {},
    { readPlan: () => [null] }), /must be a JSON object/);
  assert.equal(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file', 'p.json'], {},
    { readPlan: () => [{ text: 'a' }] }), null);
  assert.equal(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file', 'p.json'], {},
    { readPlan: () => [{ text: 'a', labels: {} }] }), null);
  assert.equal(refused(['--as', 'codex', 'tasks', 'create', 'lanes', '--file', 'p.json'], {},
    { readPlan: () => [{ text: 'a', labels: { kind: 'note' } }] }), null);
  assert.equal(refused(['--as', 'codex', 'tasks', 'create', 'handoffs', '--file', 'p.json'], {},
    { readPlan: () => [{ text: 'a', for: 'scribe', labels: { kind: 'note' } }] }), null);

  // prepare() reads a plan once, hands vb the checked JSON via `--file -` on stdin even if the file changes afterwards,
  // and puts a resume tool's session label into each task's `labels` instead of adding `--label`.
  const sid = '0199a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b';
  let reads = 0;
  let diskPlan = [
    { text: 'first', for: 'scribe' },
    { text: 'second', for: 'lead', labels: { kind: 'note' } },
  ];
  const readOnce = () => {
    reads += 1;
    const snap = structuredClone(diskPlan);
    diskPlan = [{ text: 'changed', for: 'nobody', labels: { session: 'other' } }];
    return snap;
  };
  const prepTool = prepare(
    ['--as', 'codex', 'tasks', 'create', 'handoffs', '--file', 'plan.json'],
    { CODEX_THREAD_ID: sid },
    cfg,
    { readPlan: readOnce, session: (p) => ownSession(p, cfg, { CODEX_THREAD_ID: sid }) },
  );
  assert.equal(prepTool.error, null);
  assert.equal(reads, 1, 'plan file is read once');
  assert.deepEqual(prepTool.args, ['tasks', 'create', 'handoffs', '--file', '-']);
  assert.ok(!prepTool.args.includes('--label'), 'no --label flag with --file');
  assert.deepEqual(JSON.parse(prepTool.input), [
    { text: 'first', for: 'scribe', labels: { session: sid } },
    { text: 'second', for: 'lead', labels: { kind: 'note', session: sid } },
  ]);

  // `--file=plan.json` also becomes `--file -`, and a non-resume agent gets the checked JSON without added labels.
  const prepPlain = prepare(
    ['--as', 'scribe', 'tasks', 'create', 'handoffs', '--file=plan.json'],
    {},
    cfg,
    { readPlan: () => [{ text: 'plain', for: 'lead' }], session: (p) => ownSession(p, cfg, {}) },
  );
  assert.equal(prepPlain.error, null);
  assert.deepEqual(prepPlain.args, ['tasks', 'create', 'handoffs', '--file', '-']);
  assert.deepEqual(JSON.parse(prepPlain.input), [{ text: 'plain', for: 'lead' }]);

  // Without `--file`, `tasks create` keeps adding `--label session=<sid>` and leaves stdin untouched.
  const prepSingle = prepare(
    ['--as', 'codex', 'tasks', 'create', 'handoffs', 'one task', '--for', 'scribe'],
    { CODEX_THREAD_ID: sid },
    cfg,
    { readPlan: () => { throw new Error('should not read'); }, session: (p) => ownSession(p, cfg, { CODEX_THREAD_ID: sid }) },
  );
  assert.equal(prepSingle.error, null);
  assert.equal(prepSingle.input, null);
  assert.deepEqual(prepSingle.args, ['tasks', 'create', 'handoffs', 'one task', '--for', 'scribe', '--label', `session=${sid}`]);

  assert.deepEqual(replaceFileWithStdin(['tasks', 'create', 'lanes', '--file', 'p.json', '--', '--file', 'keep']),
    ['tasks', 'create', 'lanes', '--file', '-', '--', '--file', 'keep']);
  assert.deepEqual(planWithSession([{ text: 'a' }, { text: 'b', labels: { kind: 'note' } }], sid),
    [{ text: 'a', labels: { session: sid } }, { text: 'b', labels: { kind: 'note', session: sid } }]);

  // Verify the CLI itself reads and checks a real plan file on disk and pipes it to vb on stdin without `--label`.
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-plan-'));
  try {
    const cfgFile = path.join(dir, 'board-relay.json');
    const badPlan = path.join(dir, 'bad.json');
    const badShapePlan = path.join(dir, 'bad-shape.json');
    const brokenPlan = path.join(dir, 'broken.json');
    const stdinCheckPlan = path.join(dir, 'stdin-check.json');
    const bomPlan = path.join(dir, 'bom-check.json');
    const bomBadPlan = path.join(dir, 'bom-bad.json');
    fs.writeFileSync(cfgFile, JSON.stringify({
      agents: {
        scribe: { wake: { type: 'command', argv: ['true'] } },
        codex: { tool: true, wake: { type: 'resume', argv: ['codex', 'exec', 'resume', '{session}', '-'], sessionEnv: 'CODEX_THREAD_ID', sessionPattern: UUID, cwd: dir } },
      },
    }));
    fs.writeFileSync(badPlan, JSON.stringify([{ text: 'hi', labels: { session: 'chosen' } }]));
    fs.writeFileSync(badShapePlan, JSON.stringify([{ text: 'hi', labels: ['session=chosen'] }]));
    fs.writeFileSync(brokenPlan, '{not json');
    // Unknown task key causes real vb to stop in checkPlan(plan, "stdin") before any network call, proving vb read stdin
    // and did not fail on `--label` with `--file`.
    fs.writeFileSync(stdinCheckPlan, JSON.stringify([{ text: 'hi', badkey: 1 }]));
    fs.writeFileSync(bomPlan, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify([{ text: 'hi', badkey: 1 }]), 'utf8')]));
    fs.writeFileSync(bomBadPlan, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify([{ text: 'hi', labels: { session: 'chosen' } }]), 'utf8')]));
    const bin = fileURLToPath(new URL('../bin/agent-board.mjs', import.meta.url));
    const cleanEnv = { ...process.env, BOARD_PROFILE: '' };
    const run = (extra, env = cleanEnv, as = 'scribe') => spawnSync(process.execPath, [bin, '--config', cfgFile, '--as', as, ...extra], { encoding: 'utf8', env });
    const r1 = run(['tasks', 'create', 'lanes', '--file', badPlan]);
    assert.equal(r1.status, 2);
    assert.match(r1.stderr, /set by agent-board itself/);
    const rShape = run(['tasks', 'create', 'lanes', '--file', badShapePlan]);
    assert.equal(rShape.status, 2);
    assert.match(rShape.stderr, /invalid labels/);
    const rTwo = run(['tasks', 'create', 'lanes', '--file', badPlan, '--file', brokenPlan]);
    assert.equal(rTwo.status, 2);
    assert.match(rTwo.stderr, /passed more than once/);
    const rStdin = run(['tasks', 'create', 'lanes', '--file', '-']);
    assert.equal(rStdin.status, 2);
    assert.match(rStdin.stderr, /stdin/);
    const r2 = run(['tasks', 'create', 'lanes', '--file', brokenPlan]);
    assert.equal(r2.status, 2);
    assert.match(r2.stderr, /can't be read as JSON/);
    const r3 = run(['tasks', 'create', 'lanes', '--file', path.join(dir, 'missing.json')]);
    assert.equal(r3.status, 2);
    assert.match(r3.stderr, /can't be read as JSON/);
    const r4 = run(['tasks', 'create', 'lanes', '--file', stdinCheckPlan], { ...cleanEnv, CODEX_THREAD_ID: sid }, 'codex');
    assert.notEqual(r4.status, 0);
    assert.doesNotMatch(r4.stderr + r4.stdout, /--label is one task's/);
    assert.match(r4.stderr + r4.stdout, /Unknown key "badkey" on task 1 of stdin/);
    const rBom = run(['tasks', 'create', 'lanes', '--file', bomPlan], { ...cleanEnv, CODEX_THREAD_ID: sid }, 'codex');
    assert.notEqual(rBom.status, 0);
    assert.doesNotMatch(rBom.stderr + rBom.stdout, /can't be read as JSON/);
    assert.match(rBom.stderr + rBom.stdout, /Unknown key "badkey" on task 1 of stdin/);
    const rBomBad = run(['tasks', 'create', 'lanes', '--file', bomBadPlan]);
    assert.equal(rBomBad.status, 2);
    assert.match(rBomBad.stderr, /set by agent-board itself/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installed @vercel/board options are all either matched by the guard or refused', async () => {
  const { options, commands } = await import('@vercel/board/cli/commands');
  assert.ok(options && typeof options === 'object' && Object.keys(options).length > 0);
  const overrides = new Map();
  const tasksCmd = commands.find((c) => c.name === 'tasks');
  for (const cmd of commands) {
    assert.ok(KNOWN.has(cmd.name), `vb command ${cmd.name} missing from KNOWN`);
    for (const alias of cmd.aliases ?? []) assert.ok(KNOWN.has(alias), `vb alias ${alias} missing from KNOWN`);
    for (const sub of [cmd, ...(cmd.subcommands ?? [])]) {
      for (const opt of sub.options ?? []) {
        if (opt.type !== options[opt.name]?.type) {
          overrides.set(opt.name, [...(overrides.get(opt.name) ?? []), { cmd: cmd.name, type: opt.type }]);
        }
      }
    }
  }
  for (const [name, spec] of Object.entries(options)) {
    const long = `--${name}`;
    if (name === 'as' || name === 'mentions') continue;
    if (VALUE_FLAGS.has(long)) {
      assert.equal(spec.type, 'string', `${long} is in VALUE_FLAGS so vb must define it as string`);
      if (spec.short) assert.ok(SHORT_VALUE_FLAGS.has(spec.short), `-${spec.short} (${long}) must be in SHORT_VALUE_FLAGS`);
    } else if (BOOL_FLAGS.has(long)) {
      assert.equal(spec.type, 'boolean', `${long} is in BOOL_FLAGS so vb must define it as boolean`);
      if (spec.short) assert.ok(SHORT_BOOL_FLAGS.has(spec.short), `-${spec.short} (${long}) must be in SHORT_BOOL_FLAGS`);
    } else {
      assert.notEqual(refused(['--as', 'scribe', long, 'read', 'serve']), null, `${long} must be refused`);
      if (spec.short) {
        assert.notEqual(refused(['--as', 'scribe', `-${spec.short}`, 'read', 'serve']), null, `-${spec.short} (${long}) must be refused`);
      }
      if (overrides.has(name)) assert.equal(name, 'claim', `unexpected option type override in vb: ${name}`);
    }
  }
  assert.deepEqual([...overrides.keys()], ['claim'], 'vb changed an option type on some command; review the allowlist');
  assert.deepEqual((tasksCmd.subcommands ?? []).map((c) => c.name).sort(),
    ['assign', 'block', 'cancel', 'claim', 'complete', 'create', 'fail', 'needs', 'release', 'renew', 'reopen', 'run', 'unblock'], 'vb tasks has new or changed subcommands');
  // Every option on allowed vb commands (except --sync, --claim, --mentions and global ELSEWHERE/--as) is accounted for.
  const excludedOnAllowed = new Set(['url', 'scope', 'name', 'ensure', 'team', 'as', 'mentions', 'claim', 'sync']);
  for (const cmd of commands) {
    if (Object.hasOwn(REFUSED, cmd.name)) continue;
    for (const sub of [cmd, ...(cmd.subcommands ?? [])]) {
      if (cmd.name === 'tasks' && sub.name === 'run') continue;
      for (const opt of sub.options ?? []) {
        if (excludedOnAllowed.has(opt.name)) continue;
        const long = `--${opt.name}`;
        assert.ok(VALUE_FLAGS.has(long) || BOOL_FLAGS.has(long), `option ${long} on allowed command ${cmd.name} is not in guard allowlist`);
      }
    }
  }
  for (const long of VALUE_FLAGS) assert.equal(options[long.slice(2)]?.type, 'string', `${long} must be a string option in vb`);
  for (const long of BOOL_FLAGS) assert.equal(options[long.slice(2)]?.type, 'boolean', `${long} must be a boolean option in vb`);
  for (const s of SHORT_VALUE_FLAGS) assert.equal(Object.values(options).find((o) => o.short === s)?.type, 'string', `-${s} must be a string short flag in vb`);
  for (const s of SHORT_BOOL_FLAGS) assert.equal(Object.values(options).find((o) => o.short === s)?.type, 'boolean', `-${s} must be a boolean short flag in vb`);
});

test('another --config can\'t drop a pin: the default configs\' pins still apply', async () => {
  const { allPins } = await import('../src/config.mjs');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-pins-'));
  try {
    fs.writeFileSync(path.join(dir, 'board-relay.json'), '{}');
    const pinned = { pins: [{ process: /CloudBot\.app/, profile: 'cloudbot' }] };
    const load = (p) => (p === path.join(dir, 'board-relay.json') ? pinned : { pins: [] });
    const other = { pins: [] }; // the config the caller chose, with no pin
    const pins = allPins(other, path.join(dir, 'elsewhere.json'), { cwd: dir, load });
    assert.equal(pinnedProfile([['9', '/Applications/CloudBot.app/x']], { pins }), 'cloudbot');
    // a default config that fails to load adds nothing and doesn't throw
    assert.deepEqual(allPins(other, path.join(dir, 'x.json'), { cwd: dir, load: () => { throw new Error('bad'); } }), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const CHAT = '/\\.cursor/chats/[0-9a-f]{32}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/store\\.db$';
const openCfg = (extra = {}) => normalize({ agents: { cursor: { tool: true, wake: { type: 'resume',
  argv: ['cursor-agent', '-p', '--resume', '{session}', '{prompt}'], sessionOpenFile: CHAT, sessionPattern: UUID, cwd: '/tmp', ...extra } } } }, '/tmp');

test('sessionOpenFile: the id comes from the one session file the process tree holds open', () => {
  const c = openCfg();
  const sid = '0199a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b';
  const other = '0199a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5c';
  const chat = (id) => `/h/.cursor/chats/${'4'.repeat(32)}/${id}/store.db`;
  const chain = [['30', 'node'], ['20', 'zsh'], ['10', 'cursor-agent']];
  const files = (open) => (pid) => (pid === '10' ? open : ['/dev/null']);
  assert.equal(ownSession('cursor', c, {}, { chain, files: files([chat(sid), chat(sid) + '-wal'.replace('-wal', '')]) }), sid);
  assert.equal(ownSession('cursor', c, {}, { chain, files: files([chat(sid), chat(other)]) }), null, 'two chats open: no label');
  assert.equal(ownSession('cursor', c, {}, { chain, files: files(['/x/store.db']) }), null);
  assert.equal(ownSession('cursor', c, {}, { chain, files: () => { throw new Error('lsof gone'); } }), null);
  assert.equal(ownSession('cursor', c, {}), null, 'no lookup given: no label');
});

test('sessionOpenFile is checked when the config loads', () => {
  assert.throws(() => openCfg({ sessionEnv: 'X' }), /sessionEnv or sessionOpenFile, not both/);
  assert.throws(() => openCfg({ sessionOpenFile: '/chats/[0-9a-f]+/store\\.db$' }), /exactly one capture group/);
  assert.throws(() => openCfg({ sessionOpenFile: '/(a)/(b)$' }), /exactly one capture group/);
  assert.throws(() => openCfg({ sessionOpenFile: '/(unclosed$' }), /not a valid pattern/);
  assert.throws(() => openCfg({ passEnv: 'OPENAI_API_KEY' }), /passEnv must be a list/);
});

test('agent-board finds the session from a file a real parent process holds open', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  if (spawnSync('lsof', ['-v']).error) return; // no lsof on this machine
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-open-'));
  try {
    const sid = '0199a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b';
    const chatDir = path.join(dir, '.cursor', 'chats', '4'.repeat(32), sid);
    fs.mkdirSync(chatDir, { recursive: true });
    fs.writeFileSync(path.join(chatDir, 'store.db'), '');
    fs.writeFileSync(path.join(dir, 'board-relay.json'), JSON.stringify({ agents: { cursor: { tool: true, wake: { type: 'resume',
      argv: ['cursor-agent', '-p', '--resume', '{session}', '{prompt}'], sessionOpenFile: CHAT, sessionPattern: UUID, cwd: dir } } } }));
    const bin = fileURLToPath(new URL('../bin/agent-board.mjs', import.meta.url));
    // the parent holds the chat's store.db open, as cursor-agent does during a turn, and runs agent-board under it
    const parent = `const fs=require('fs');const fd=fs.openSync(${JSON.stringify(path.join(chatDir, 'store.db'))},'r');`
      + `const r=require('child_process').spawnSync(process.execPath,[${JSON.stringify(bin)},'--as','cursor','session'],{encoding:'utf8'});`
      + `process.stdout.write(r.stdout+r.stderr);fs.closeSync(fd);`;
    const cleanEnv = { ...process.env, BOARD_PROFILE: '' };
    const r = spawnSync(process.execPath, ['-e', parent], { cwd: dir, encoding: 'utf8', env: cleanEnv, timeout: 30000 });
    assert.match(r.stdout, new RegExp(`session=${sid}`));
    const none = spawnSync(process.execPath, [bin, '--as', 'cursor', 'session'], { cwd: dir, encoding: 'utf8', env: cleanEnv, timeout: 30000 });
    assert.match(none.stdout, /no session label/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
