// agent-board's rules. Plain `vb` has two defaults that are wrong for agents on a shared local board:
//
//   1. With no URL it talks to the hosted board of whatever Vercel team the folder is linked to.
//   2. With no profile it writes as the person. An agent that forgets `--as` leaves a post that reads as theirs.
//
// So agent-board always points at the configured board, refuses any flag that would point elsewhere, and refuses
// to run without an agent profile. It is a guard rail for well-meaning agents, not a security boundary: anything
// that can run `vb` or reach the port directly can skip it.
//
// Everything in this file is pure; bin/agent-board.mjs does the I/O.
import { PROFILE_RE } from './config.mjs';

export const SCHEMA = 'decision@1';
export const RISKS = ['none', 'money', 'public', 'irreversible', 'security'];
const NOT_BLOCKING = new Set(['nothing', 'none', 'no', 'nothing is blocked', 'nothing blocked']);

// Flags that pick a board other than the configured one.
export const ELSEWHERE = ['--url', '--scope', '--team', '--name', '--ensure'];
// Commands an agent has no reason to run on a shared board.
export const REFUSED = {
  serve: 'The board is already running; starting or restarting it is for the person who runs it.',
  hooks: 'It edits agent settings files. Settings changes are for the person who runs the board.',
  hook: 'It is the turn-end hook an older board installed.',
  grants: 'Grants decide who may do what on the board. Changing them is for the person who runs it.',
  sync: 'A local board has no sync to Slack, GitHub or Linear.',
  sources: 'A local board has no sync to Slack, GitHub or Linear.',
  inbox: 'A local board has no sync to Slack, GitHub or Linear.',
  inspect: 'It opens a browser. The page is already served by vb serve.',
  conformance: 'It writes test traffic into the board.',
  list: 'It lists a Vercel team\'s hosted boards.',
  ls: 'It lists a Vercel team\'s hosted boards.',
};
// Every command vb 0.56.1 has (including aliases), plus agent-board's ask and session.
export const KNOWN = new Set(['whoami', 'grants', 'channels', 'schemas', 'actors', 'read', 'post', 'reply', 'schedule',
  'schedules', 'edit', 'delete', 'rm', 'del', 'react', 'label', 'typing', 'sync', 'inbox', 'sources', 'download',
  'conformance', 'tasks', 'hooks', 'hook', 'tail', 'wait', 'help', 'serve', 'inspect', 'list', 'ls', 'ask', 'session']);
const NO_PROFILE_NEEDED = new Set(['help', '--help', '-h', '--version', '-v', 'whoami']);

// Explicit list of flags agent-board passes on to vb (from @vercel/board 0.56.1's option table).
// Any flag not listed here (and not --as, --mentions, --claim after tasks, or ask's own flags after ask) is refused.
export const VALUE_FLAGS = new Set([
  '--after', '--at', '--attach', '--avatar', '--before', '--by', '--channel', '--data', '--description',
  '--every', '--file', '--for', '--from', '--idempotency-key', '--if', '--if-revision', '--if-unset',
  '--in', '--kind', '--label', '--last', '--lease', '--limit', '--needs', '--re', '--schema', '--source',
  '--state', '--text', '--timeout', '--times', '--unset', '--until', '--wait',
]);
export const BOOL_FLAGS = new Set([
  '--all', '--help', '--json', '--no-sync', '--none', '--pool', '--private', '--ready', '--remove', '--version',
]);
export const SHORT_VALUE_FLAGS = new Set(['n', 'u']);
export const SHORT_BOOL_FLAGS = new Set(['a', 'h', 'v']);

// agent-board's own `ask` subcommand flags (parsed by bin/agent-board.mjs, never passed to vb).
const ASK_VALUE_FLAGS = new Set([
  '--recommend', '--yes', '--no', '--blocking', '--risk', '--also', '--answer-with', '--evidence', '--attach', '--replace',
]);
const ASK_BOOL_FLAGS = new Set(['--dry-run', '--help']);
const ASK_SHORT_BOOL = new Set(['h']);
const EMPTY_SET = new Set();
const ATTACHMENT_FLAG_ID = /^-[A-Za-z0-9_-]{21}$/;
const mentionValue = (word) => word !== undefined && !word.startsWith('-') && (word === 'me' || word.includes('@'));
const isAmbiguousValue = (v) => v === undefined || (v.length > 1 && v.startsWith('-'));

export function refuse(msg, fix) {
  return `agent-board: refused. ${msg}\n  ${fix}`;
}

/** Parse argv the way vb 0.56.1 does: strip `--as`, classify flags before `--`, and collect all positionals
 *  (including tokens after `--`, which vb parses as positional arguments). */
export function parse(argv, env = {}) {
  const envProfile = env.BOARD_PROFILE || null;
  const asValues = [];
  let asMissing = false;
  let elsewhere = null;
  let badFlag = null;
  const flags = [];
  const pos = [];
  const rest = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      rest.push(...argv.slice(i));
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith('-') || a === '-') {
      pos.push(a);
      rest.push(a);
      continue;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const flag = eq === -1 ? a : a.slice(0, eq);
      const inline = eq === -1 ? null : a.slice(eq + 1);
      if (flag === '--as') {
        if (inline !== null) asValues.push(inline);
        else if (isAmbiguousValue(argv[i + 1])) asMissing = true;
        else asValues.push(argv[++i]);
        continue;
      }
      if (ELSEWHERE.includes(flag)) {
        elsewhere ??= flag;
        rest.push(a);
        continue;
      }
      const inAsk = pos[0] === 'ask';
      if (flag === '--mentions' && !inAsk) {
        if (inline !== null) {
          flags.push({ name: '--mentions', value: inline });
          rest.push(a);
        } else if (mentionValue(argv[i + 1])) {
          const val = argv[++i];
          flags.push({ name: '--mentions', value: val });
          rest.push(a, val);
        } else {
          flags.push({ name: '--mentions', value: 'me' });
          rest.push(a);
        }
        continue;
      }
      if (flag === '--claim' && !inAsk) {
        if (pos[0] !== 'tasks') badFlag ??= { flag, reason: 'claim_only_tasks' };
        else if (inline !== null) badFlag ??= { flag, reason: 'no_value' };
        else flags.push({ name: '--claim', value: true });
        rest.push(a);
        continue;
      }
      const valFlags = inAsk ? ASK_VALUE_FLAGS : VALUE_FLAGS;
      const boolFlags = inAsk ? ASK_BOOL_FLAGS : BOOL_FLAGS;
      if (valFlags.has(flag)) {
        if (inline !== null) {
          flags.push({ name: flag, value: inline });
          rest.push(a);
        } else if (isAmbiguousValue(argv[i + 1])) {
          badFlag ??= { flag, reason: 'missing_value' };
          rest.push(a);
        } else {
          const val = argv[++i];
          flags.push({ name: flag, value: val });
          rest.push(a, val);
        }
        continue;
      }
      if (boolFlags.has(flag)) {
        if (inline !== null) badFlag ??= { flag, reason: 'no_value' };
        else flags.push({ name: flag, value: true });
        rest.push(a);
        continue;
      }
      badFlag ??= { flag, reason: 'unknown' };
      rest.push(a);
      continue;
    }
    if (pos.length === 1 && pos[0] === 'download' && ATTACHMENT_FLAG_ID.test(a)) {
      pos.push(a);
      rest.push(a);
      continue;
    }
    const inAsk = pos[0] === 'ask';
    const boolShorts = inAsk ? ASK_SHORT_BOOL : SHORT_BOOL_FLAGS;
    const valShorts = inAsk ? EMPTY_SET : SHORT_VALUE_FLAGS;
    const letters = a.slice(1);
    let tookNext = false;
    for (let j = 0; j < letters.length; j++) {
      const ch = letters[j];
      if (boolShorts.has(ch)) {
        flags.push({ name: `-${ch}`, value: true });
        continue;
      }
      if (valShorts.has(ch)) {
        if (j + 1 < letters.length) {
          flags.push({ name: `-${ch}`, value: letters.slice(j + 1) });
          break;
        }
        if (isAmbiguousValue(argv[i + 1])) {
          badFlag ??= { flag: `-${ch}`, reason: 'missing_value' };
          break;
        }
        const val = argv[++i];
        flags.push({ name: `-${ch}`, value: val });
        rest.push(a, val);
        tookNext = true;
        break;
      }
      badFlag ??= { flag: `-${ch}`, reason: 'unknown' };
      break;
    }
    if (!tookNext) rest.push(a);
  }

  const profile = asValues.length ? asValues.at(-1) : envProfile;
  const first = pos[0] ?? null;
  const command = first;
  return { argv: rest, profile, command, first, pos, flags, asValues, asMissing, envProfile, elsewhere, badFlag };
}

const HELP_FLAGS = new Set(['--help', '-h']);

function noProfileNeeded(args) {
  if (args.length === 0) return true;
  if (args.length === 1) return NO_PROFILE_NEEDED.has(args[0]);
  if (args.length !== 2) return false;
  const [a, b] = args;
  return (a === 'help' && KNOWN.has(b)) || (KNOWN.has(a) && HELP_FLAGS.has(b));
}

const CARD_KEYS = new Set(['recommend', 'if_yes', 'if_no', 'blocking', 'risk', 'answer_with', 'evidence']);

// The exact shape card() produces: one question line, a blank line, one json#decision@1 block, nothing else.
const CARD_SHAPE = new RegExp(`^[^\\n]{4,200}\\?\\n\\n\`\`\`json#${SCHEMA}\\n([\\s\\S]*?)\\n\`\`\`$`);

/** Whether `text` is exactly what card() produces: a question line, then one json#decision@1 block with the fields
 *  card() builds, and nothing after it. */
export function isDecisionCard(text) {
  if (typeof text !== 'string') return false;
  const m = CARD_SHAPE.exec(text.trim());
  if (!m) return false;
  let data;
  try { data = JSON.parse(m[1]); } catch { return false; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (!Object.keys(data).every((k) => CARD_KEYS.has(k))) return false;
  const str = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.length <= max;
  if (!str(data.recommend, 2, 300) || !str(data.if_yes, 2, 300) || !str(data.if_no, 2, 300) || !str(data.blocking, 2, 200)) return false;
  if (!RISKS.includes(data.risk)) return false;
  if ('answer_with' in data && !str(data.answer_with, 0, 120)) return false;
  if ('evidence' in data && !str(data.evidence, 0, 400)) return false;
  return true;
}

/** Error text, or null when the call may go ahead. */
export function decide(argv, env, cfg, { pinned = null, readPlan = null } = {}) {
  const { argv: args, profile, command, pos, flags, asValues, asMissing, envProfile, elsewhere, badFlag } = parse(argv, env);
  if (elsewhere)
    return refuse(`${elsewhere} points at a board other than the configured one.`, `Drop ${elsewhere}: agent-board always uses ${cfg.board}.`);
  if (asMissing)
    return refuse('`--as` needs a profile name.', 'Pass `--as <your-agent-name>`.');
  if (asValues.length > 1)
    return refuse('`--as` was passed more than once.', 'Pass `--as <agent>` once.');
  if (asValues.length === 1 && envProfile && asValues[0].toLowerCase() !== envProfile.toLowerCase())
    return refuse(`\`--as ${asValues[0]}\` does not match BOARD_PROFILE (\`${envProfile}\`).`, 'Use one profile: drop `--as` or match BOARD_PROFILE.');
  if (badFlag) {
    if (badFlag.reason === 'missing_value')
      return refuse(`\`${badFlag.flag}\` needs a value.`, `Pass a value after ${badFlag.flag} (or use ${badFlag.flag}=... for a value starting with "-").`);
    if (badFlag.reason === 'no_value')
      return refuse(`\`${badFlag.flag}\` does not take a value.`, `Drop the \`=...\` from ${badFlag.flag}.`);
    if (badFlag.reason === 'claim_only_tasks')
      return refuse('`--claim` is only allowed after `tasks`.', 'Put `--claim` after `tasks create`.');
    return refuse(`\`${badFlag.flag}\` is not a flag agent-board allows.`, 'See `agent-board --help` or `agent-board <command> --help` for the flags a command takes.');
  }
  if (command && Object.hasOwn(REFUSED, command))
    return refuse(`\`${command}\` is not for agents. ${REFUSED[command]}`, 'If it is needed, the person who runs the board runs it.');
  if (command === 'tasks' && pos[1] === 'run')
    return refuse('`tasks run` is not for agents. Agents run commands with their own tools.', 'If it is needed, the person who runs the board runs `vb tasks run` themselves.');
  const hasFile = flags.some((f) => f.name === '--file');
  const asksWrite = ((command === 'post' || command === 'schedule') && pos[1] === cfg.asks)
    || (command === 'tasks' && pos[1] === 'create' && pos[2] === cfg.asks);
  const asksText = command === 'tasks' ? pos[3] : pos[2];
  if (asksWrite && (hasFile || !isDecisionCard(asksText)))
    return refuse(`A question for ${cfg.owner} in ${cfg.asks} is a decision card, not free text.`,
      'Use `agent-board --as <you> ask "The question?" --recommend ... --yes ... --no ... --blocking ... --risk ...` (see `agent-board ask --help`).');
  // Only these exact shapes run without a profile: help, version or whoami on their own, `help <command>`, and
  // `<command> --help`.
  if (noProfileNeeded(args)) return null;
  if (!profile) return refuse(`No profile, so this would be recorded as ${cfg.owner}'s own word.`, 'Name yourself: add `--as <your-agent-name>` or set BOARD_PROFILE.');
  if (!PROFILE_RE.test(profile)) return refuse(`\`${profile}\` is not a valid profile name.`, 'Use a letter first, then up to 31 letters, numbers or hyphens.');
  const p = profile.toLowerCase();
  if (cfg.people.has(p)) return refuse(`\`${profile}\` names the person, not an agent.`, 'Use your own agent name.');
  if (p === cfg.relay) return refuse(`\`${profile}\` is the relay's own profile.`, 'Use your own agent name.');
  if (pinned && pinned !== p) return refuse(`This process runs under a tool that may only write as \`${pinned}\`.`, `Use \`--as ${pinned}\`.`);
  if ((command === 'label' && pos.slice(1).some((a) => /^session=/i.test(a)))
    || (command === 'label' && flags.some((f) => f.name === '--unset' && String(f.value).toLowerCase() === 'session'))
    || flags.some((f) => f.name === '--label' && /^session=/i.test(f.value)))
    return refuse('The session label is set by agent-board itself, from the running tool.', 'Leave it out.');
  return handoffCheck(args, command, cfg, readPlan);
}

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function checkPlanLabels(labels, index) {
  if (labels === undefined) return null;
  if (!isPlainObject(labels))
    return refuse(`Task ${index + 1} in the plan has invalid labels: labels must be a JSON object of string values.`, 'Fix the file and run it again.');
  for (const [k, v] of Object.entries(labels)) {
    if (k.toLowerCase() === 'session')
      return refuse(`Task ${index + 1} in the plan sets the session label, which is set by agent-board itself, from the running tool.`, 'Leave the `session` label out of the plan.');
    if (k === '__proto__' || typeof v !== 'string')
      return refuse(`Task ${index + 1} in the plan has invalid labels: labels must be a JSON object of string values.`, 'Fix the file and run it again.');
  }
  return null;
}

/** A task in a handoff channel names the agent it is for, and that agent is one the relay knows: the board itself
 *  takes any name after --for, and the task then waits for nobody. A plan file passed with --file is also checked
 *  for caller-given session labels. */
export function handoffCheck(args, command, cfg, readPlan = null) {
  if (command !== 'tasks') return null;
  const { pos, flags } = parse(args);
  const sub = pos[1];
  if (sub !== 'create' && sub !== 'assign') return null;
  const named = flags.filter((f) => f.name === '--for').map((f) => f.value);
  const planFiles = sub === 'create' ? flags.filter((f) => f.name === '--file').map((f) => f.value) : [];
  const inHandoffs = sub === 'create' && cfg.handoffs.includes(pos[2]);
  if (sub === 'assign' && pos[3]) named.push(pos[3]);
  const list = Object.keys(cfg.agents).sort().join(', ');
  if (planFiles.length > 1)
    return refuse('`--file` was passed more than once.', 'Pass `--file <path>` once.');
  if (planFiles.length === 1) {
    const plan = planFiles[0];
    if (plan === '-')
      return refuse('A plan read from stdin can\'t have its labels or agent names checked.', 'Write the plan to a file and pass `--file <path>`.');
    if (!readPlan) return null; // checked again by the caller, which can read the file
    let entries;
    try { entries = readPlan(plan); } catch (error) { return refuse(`The plan file ${plan} can't be read as JSON (${error.message}).`, 'Fix the file and run it again.'); }
    if (!Array.isArray(entries)) return refuse(`The plan file ${plan} must be a JSON array of tasks.`, 'Fix the file and run it again.');
    for (const [k, entry] of entries.entries()) {
      if (!isPlainObject(entry))
        return refuse(`Task ${k + 1} in the plan must be a JSON object.`, 'Fix the file and run it again.');
      const labelErr = checkPlanLabels(entry.labels, k);
      if (labelErr) return labelErr;
      if (entry.for) named.push(String(entry.for));
      else if (inHandoffs) return refuse(`Task ${k + 1} in the plan names no agent, so nobody would be woken for it.`, `Give each task a "for": one of ${list}.`);
    }
  } else if (inHandoffs && !named.length) {
    return refuse('A handoff task names the agent it is for, so the relay can wake that agent.', `Add \`--for <agent>\`: one of ${list}.`);
  }
  for (const who of named)
    if (!Object.hasOwn(cfg.agents, who.toLowerCase())) return refuse(`\`${who}\` is not an agent the relay knows, so the task would wait for nobody.`, `Use one of: ${list}, or add it to the relay's config.`);
  return null;
}

/** `schedules --by <agent>` lists nothing: the board wants the full handle, `<user>/<agent>`. */
export function expandBy(argv, command, user) {
  if (command !== 'schedules' && command !== 'read' && command !== 'tail' && command !== 'wait') return argv;
  const fix = (v) => (v.includes('/') || v.includes(':') || v === 'me' ? v : `${user}/${v}`);
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out.push(...argv.slice(i)); break; }
    if (a === '--by' && i + 1 < argv.length) { out.push(a, fix(argv[++i])); continue; }
    out.push(a.startsWith('--by=') ? `--by=${fix(a.slice(5))}` : a);
  }
  return out;
}

/** The writes that carry a session label, so the relay can resume the tool that wrote them. */
export function sessionWrite(argv, command) {
  if (command === 'post' || command === 'reply') return true;
  const { pos } = parse(argv);
  return command === 'tasks' && pos[1] === 'create';
}

/** argv with any caller-given session label removed and the tool's own added (when it has one). */
export function withSession(argv, sid) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out.push(...argv.slice(i)); break; }
    if (a === '--label' && /^session=/i.test(argv[i + 1] ?? '')) { i++; continue; }
    if (/^--label=session=/i.test(a)) continue;
    out.push(a);
  }
  if (!sid) return out;
  const dash = out.indexOf('--');
  const add = ['--label', `session=${sid}`];
  return dash === -1 ? [...out, ...add] : [...out.slice(0, dash), ...add, ...out.slice(dash)];
}

/** Replace `--file <path>` / `--file=<path>` before `--` with `--file -`, so vb reads the checked plan from stdin. */
export function replaceFileWithStdin(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out.push(...argv.slice(i)); break; }
    if (a === '--file' && i + 1 < argv.length) { out.push('--file', '-'); i++; continue; }
    if (a.startsWith('--file=')) { out.push('--file', '-'); continue; }
    out.push(a);
  }
  return out;
}

/** Copy of a checked plan array with `session: sid` added to each task's `labels` when `sid` is set. */
export function planWithSession(entries, sid) {
  return entries.map((entry) => {
    const pairs = [];
    if (isPlainObject(entry.labels)) {
      for (const [k, v] of Object.entries(entry.labels)) {
        if (k.toLowerCase() !== 'session' && k !== '__proto__') pairs.push([k, v]);
      }
    }
    if (sid) pairs.push(['session', sid]);
    return pairs.length || entry.labels !== undefined
      ? { ...entry, labels: Object.fromEntries(pairs) }
      : { ...entry };
  });
}

/** Check a call and build the exact arguments and optional stdin for `vb`. Reads any `tasks create --file` plan once
 *  and hands vb the checked JSON via `--file -` on stdin, with any tool session label placed in each task's `labels`. */
export function prepare(argv, env, cfg, { pinned = null, readPlan = null, user = null, session = null } = {}) {
  let checkedPlan = null;
  const capturePlan = readPlan ? (p) => (checkedPlan = readPlan(p)) : null;
  const err = decide(argv, env, cfg, { pinned, readPlan: capturePlan });
  if (err) return { error: err };
  let { argv: args, profile, command } = parse(argv, env);
  profile = profile?.toLowerCase() ?? null;
  if (command === 'session' || command === 'ask') return { error: null, args, profile, command, input: null };
  if (user) args = expandBy(args, command, user);
  const sid = profile && sessionWrite(args, command)
    ? (typeof session === 'function' ? session(profile) : session)
    : null;
  if (checkedPlan !== null) {
    return {
      error: null,
      args: replaceFileWithStdin(args),
      profile,
      command,
      input: JSON.stringify(planWithSession(checkedPlan, sid)),
    };
  }
  if (profile && sessionWrite(args, command)) args = withSession(args, sid);
  return { error: null, args, profile, command, input: null };
}

/** The tool's own session id for a profile with a resume wake, read from its environment; null when there is none
 *  or it has the wrong shape. */
export function ownSession(profile, cfg, env, { chain = [], files = () => [] } = {}) {
  try {
    const wake = Object.hasOwn(cfg.agents, profile) ? cfg.agents[profile].wake : null;
    if (!wake || wake.type !== 'resume') return null;
    let sid = null;
    if (wake.sessionEnv) sid = Object.hasOwn(env, wake.sessionEnv) ? env[wake.sessionEnv] : null;
    else if (wake.sessionOpenFile) {
      // A tool that keeps no id in its shell's environment (Cursor, Devin) holds a file named after the session
      // open while a turn runs. Exactly one distinct id among the files this process tree holds counts.
      const found = new Set();
      for (const [pid] of chain) for (const f of files(pid)) {
        const m = wake.sessionOpenFile.exec(f);
        if (m?.[1]) found.add(m[1]);
      }
      if (found.size === 1) [sid] = found;
    }
    return typeof sid === 'string' && wake.sessionPattern.test(sid) ? sid : null;
  } catch {
    return null; // a failed lookup leaves the post without a label; it never stops the post
  }
}

/** The one profile this process tree may use, or null. chain: [[pid, command path]] from this process up. */
export function pinnedProfile(chain, cfg) {
  for (const { process: re, profile } of cfg.pins) if (chain.some(([, comm]) => re.test(comm))) return profile;
  return null;
}

// ---------------------------------------------------------------- decision cards

// A yes approves the whole "If yes" line. Deleting and spending are easy to add to that line in passing ("... then
// delete the old archive") and hard to take back, so the line may hold one only when the card shows it: in the
// question, as --risk, or as --also.
const SECOND = {
  irreversible: ['deletes or overwrites something', /\b(delet\w*|eras\w*|wip(?:e|es|ed|ing)|purg\w*|overwrit\w*|force[- ]push\w*|destroy\w*)/i],
  money: ['spends money', /(\$\s?\d[\d,.]*|\b(?:pay|pays|paid|paying|buy|buys|buying|purchas\w*|spend\w*)\b)/i],
};
// What the "If yes" line says the agent will do to shared code or a live system. A marker for the list, not a check.
const DOES = [['merges', 'merge'], ['pushes', 'push'], ['deploys', '(?:re)?deploy']];
const NOT_DOING = /\b(?:no|not|never|without|before|until|unless|separately|won't|don't|can't|cannot)(?![\w'])(?:\W+\w+){0,4}\W*$/i;

export function does(ifYes) {
  const found = [];
  for (const [word, verb] of DOES) {
    for (const sentence of String(ifYes ?? '').split(/(?<=[.;!?])\s+/)) {
      const m = new RegExp(`(?:\\bI\\b(.*?)|^\\W*())\\b(?:${verb})\\b`, 'i').exec(sentence);
      if (m && !NOT_DOING.test(m[1] ?? '')) { found.push(word); break; }
    }
  }
  return found;
}

/** {text, labels} for a decision card; throws Error saying what to fix. */
export function card({ ask, recommend, ifYes, ifNo, blocking, risk, answerWith, evidence, also = [] }) {
  ask = String(ask ?? '').trim();
  if (!/^[^\n]{4,200}\?$/.test(ask)) throw new Error('the question is one line, at most 200 characters, ending in "?"');
  const data = { recommend, if_yes: ifYes, if_no: ifNo, blocking, risk };
  const limits = { recommend: 300, if_yes: 300, if_no: 300, blocking: 200 };
  const flag = { if_yes: 'yes', if_no: 'no' };
  for (const [key, limit] of Object.entries(limits)) {
    const v = String(data[key] ?? '').split(/\s+/).filter(Boolean).join(' ');
    if (v.length < 2 || v.length > limit) throw new Error(`--${flag[key] ?? key} needs 2 to ${limit} characters (it has ${v.length}). Put the detail behind --evidence.`);
    data[key] = v;
  }
  if (!RISKS.includes(risk)) throw new Error(`--risk is one of: ${RISKS.join(', ')} (the most serious one that applies)`);
  const extra = RISKS.filter((r) => also.includes(r));
  if (extra.length !== new Set(also).size || extra.includes('none') || extra.includes(risk))
    throw new Error(`--also names a further risk: one of ${RISKS.slice(1).filter((r) => r !== risk).join(', ')}, not the same as --risk`);
  if (extra.length && risk === 'none') throw new Error('--also needs a --risk other than none: put the most serious one in --risk');
  for (const [kind, [what, pattern]] of Object.entries(SECOND)) {
    const found = pattern.exec(data.if_yes);
    if (found && kind !== risk && !extra.includes(kind) && !pattern.test(ask))
      throw new Error(`the "If yes" line also ${what} ("${found[0]}"), and neither the question nor --risk shows it. A yes approves the `
        + `whole line. Take it out and ask it as its own card, or add --also ${kind} so the card shows it.`);
  }
  if (answerWith) data.answer_with = String(answerWith).split(/\s+/).join(' ').slice(0, 120);
  if (evidence) data.evidence = String(evidence).split(/\s+/).join(' ').slice(0, 400);
  const text = `${ask}\n\n\`\`\`json#${SCHEMA}\n${JSON.stringify(data, null, 2)}\n\`\`\``;
  const labels = { kind: 'decision', blocking: NOT_BLOCKING.has(data.blocking.toLowerCase().replace(/\.$/, '')) ? 'no' : 'yes', risk };
  if (extra.length) labels.also = extra.join('-');
  const d = does(data.if_yes);
  if (d.length) labels.does = d.join('-');
  return { text, labels };
}
