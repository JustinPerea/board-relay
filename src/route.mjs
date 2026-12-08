// Who to wake for one board event. Everything here is pure: events and threads in, (agent, item) pairs out.
// test/route.test.mjs runs these rules against made-up events.
import { isPerson, profileOf, PROFILE_RE } from './config.mjs';

const MENTION_ID = /@\[local:user:[^\]\s+]+\+([A-Za-z][A-Za-z0-9-]*)\]/g;
const MENTION_HANDLE = /(?<![\w/])@(?:[a-z0-9._-]+\/)?([A-Za-z][A-Za-z0-9-]*)/g;

export const CLOSING = ['task.completed', 'task.failed', 'task.canceled'];
const TASK_WORDS = Object.assign(Object.create(null), {
  'task.unblocked': 'unblocked', 'task.completed': 'completed', 'task.canceled': 'canceled',
  'task.failed': 'marked failed', 'task.reopened': 'reopened', 'task.assigned': 'reassigned',
});

/** Agents named in a text, in order: the board's stored form and a typed @handle. */
export function mentions(text, agents) {
  const found = [];
  for (const rx of [MENTION_ID, MENTION_HANDLE]) {
    for (const m of String(text ?? '').matchAll(rx)) {
      const name = m[1].toLowerCase();
      if (Object.hasOwn(agents, name) && !found.includes(name)) found.push(name);
    }
  }
  return found;
}

const profile = (by) => String(by?.profile ?? '').toLowerCase();

// Ids from the board go into pings and into vb's argv, so only plain numbers are routed.
export const ID_RE = /^\d{1,15}$/;
const SCHEDULE_RE = /^[A-Za-z0-9_-]{1,40}$/;
const ACTOR_ID_RE = /^[^\s:]+:\S+$/;
// Actor prefixes vb 0.56.1 uses for non-person principals that carry no `+profile` and equal `task.owner`
// when they make a task: `board:` (the board's own client, watchers, middleware, sync and schedules —
// including `board:client:<profile>`, which uses `:` rather than `+`), `vercel:project:` (deployments),
// and `github:repo:` / `oidc:` (workflows). None of these represents the person.
const NON_PERSON_ACTOR_RE = /^(?:board:|vercel:project:|github:repo:|oidc:)/;

/** The agent that owns a thread: its root's `from=` label, else the root's author. */
export function ownerOf(root) {
  return String(root?.labels?.from ?? root?.by?.profile ?? '').toLowerCase();
}

/**
 * The person's own doing: [targets, item], or [null, null] when the event is not theirs.
 *
 * 1. the author of the post they replied to, when that author is an agent, and every agent they @mention;
 * 2. otherwise the agent that owns the thread;
 * 3. otherwise the fallback agent, when the config names one.
 *
 * thread: {message id: message} for the event's thread, root included.
 */
export function route(event, thread, cfg) {
  const kind = event?.type ?? '';
  const msg = event?.message ?? {};
  const payload = event?.payload ?? {};
  const rootId = String(msg.re ?? msg.id ?? '');
  const root = Object.hasOwn(thread, rootId) ? thread[rootId] : (msg.re ? {} : msg);
  // The from= label is board text anyone can write: it names an owner only when it names a configured agent.
  const maybeOwner = ownerOf(root);
  const owner = Object.hasOwn(cfg.agents, maybeOwner) ? maybeOwner : '';
  if (!ID_RE.test(rootId)) return [null, null];

  if (kind === 'message.posted' || kind === 'message.edited') {
    if (!ID_RE.test(String(msg.id))) return [null, null];
    if (!isPerson(msg.by) || msg.deleted) return [null, null];
    const targets = [];
    const replyId = String(msg.replyTo ?? '');
    const replied = Object.hasOwn(thread, replyId) ? thread[replyId] : null;
    // a reply to a post by a profile that is not an agent (the relay's own lines, say) goes on to the owner
    if (replied && Object.hasOwn(cfg.agents, profile(replied.by))) targets.push(profile(replied.by));
    for (const name of mentions(msg.text, cfg.agents)) if (!targets.includes(name)) targets.push(name);
    if (!targets.length && msg.re && owner && owner !== cfg.relay) targets.push(owner);
    if (!targets.length && cfg.fallback) targets.push(cfg.fallback);
    if (!targets.length) return [null, null];
    const what = kind === 'message.edited' ? 'edited post' : msg.re ? 'reply' : 'new post';
    return [targets, { thread: rootId, post: String(msg.id), what, byPerson: true }];
  }

  if (Object.hasOwn(TASK_WORDS, kind)) {
    if (!isPerson(payload.by)) return [null, null];
    const target = owner && owner !== cfg.relay ? owner : cfg.fallback;
    if (!target) return [null, null];
    return [[target], { thread: rootId, post: null, what: `task ${TASK_WORDS[kind]}`, event: kind, byPerson: true }];
  }
  return [null, null];
}

function actorSource(by, cfg) {
  if (!by || typeof by !== 'object') return { who: null, byPerson: false };
  if (isPerson(by)) {
    const actor = String(by.actor || by.principal || '');
    if (NON_PERSON_ACTOR_RE.test(actor) || (by.principal && NON_PERSON_ACTOR_RE.test(String(by.principal))))
      return { who: null, byPerson: false };
    return { who: cfg.owner, byPerson: true };
  }
  return { who: profileOf(by), byPerson: false };
}

// Who made the task a `task.ready` is about: its own `by`, a string actor id. A missing or non-string `by` is an
// unknown maker, never the thread's author (a thread that was adopted by a task is not its maker's).
function taskReadySource(task, cfg) {
  const by = task?.by;
  if (typeof by !== 'string' || by === '') return { who: null, byPerson: false };
  if (by.includes('+')) return { who: profileOf(by), byPerson: false };
  if (ACTOR_ID_RE.test(by) && !NON_PERSON_ACTOR_RE.test(by) && typeof task.owner === 'string' && by === task.owner)
    return { who: cfg.owner, byPerson: true };
  return { who: null, byPerson: false };
}

/**
 * [(agent, item)] for a task event that agents or the board caused in a handoff channel, plus, in any channel
 * and whoever caused it, a failed or canceled task told to the agents whose tasks still wait on it.
 *
 * dependents: [[task id, its agent]] for tasks waiting on this one; the caller looks them up. Nobody is told
 * about their own action. readyTrigger: `payload.by` of the preceding task event that emitted `task.ready`,
 * or null when unknown.
 */
export function routeHandoff(event, dependents, cfg, readyTrigger = null) {
  const kind = event?.type ?? '';
  const msg = event?.message ?? {};
  const payload = event?.payload ?? {};
  const gone = kind === 'task.failed' || kind === 'task.canceled';
  const person = isPerson(payload.by);
  const handoff = cfg.handoffs.includes(msg.channel) && !person;
  if (!kind.startsWith('task.') || !(handoff || gone)) return [];
  const task = msg.task ?? {};
  const tid = String(payload.id ?? msg.id ?? '');
  if (!ID_RE.test(tid)) return [];
  const actor = person ? cfg.owner : profileOf(payload.by); // null when the board did it (task.ready)
  const named = actor ?? 'someone';
  const maker = profileOf(task.by) ?? (PROFILE_RE.test(profile(msg.by)) ? profile(msg.by) : null);
  const readySource = kind === 'task.ready' ? taskReadySource(task, cfg) : null;
  const triggerSource = kind === 'task.ready' ? actorSource(readyTrigger, cfg) : null;
  const itemWho = readySource ? readySource.who : actor;
  const itemByPerson = readySource ? readySource.byPerson : person;
  const agent = profileOf(task.for) ?? maker;
  const needs = 'needs' in payload ? payload.needs : task.needs;
  const out = [];

  const tell = (target, number, what) => {
    if (!target || target === actor || out.some(([t, i]) => t === target && i.thread === number)) return;
    const item = { thread: number, post: null, what, kind: 'handoff', who: itemWho, byPerson: itemByPerson };
    if (triggerSource) item.trigger = triggerSource;
    // a tool's own task: its maker is the tool it is for, so only the trigger decides whether it is woken
    if (readySource && target === readySource.who && isTool(target, cfg)) item.own = true;
    if (number === tid && CLOSING.includes(kind)) item.closes = true; // its news is this closing: kept although closed
    out.push([target, item]);
  };

  if (gone) {
    const word = kind === 'task.failed' ? 'gave up on (failed)' : 'canceled';
    if (handoff) {
      tell(maker, tid, `\`${named}\` ${word} the task you made; the reason is in the thread`);
      tell(agent, tid, `\`${named}\` ${word} this task of yours; the reason is in the thread`);
    }
    for (const [dep, depAgent] of (dependents ?? []).filter(([d]) => ID_RE.test(String(d))))
      tell(depAgent, String(dep), `waits on #${tid}, which \`${named}\` ${word}: it will not become ready on its own. `
        + `Read #${tid}, then change what it needs (\`tasks needs\`) or cancel it`);
  } else if (kind === 'task.created') {
    const waits = (needs ?? []).filter((n) => ID_RE.test(String(n))).map((n) => `#${n}`).join(', ');
    tell(profileOf(payload.for) ?? agent, tid, `new task for you from \`${named}\``
      + (waits ? `; it waits on ${waits}, and you are pinged when it is ready` : '; ready now'));
  } else if (kind === 'task.assigned') {
    tell(profileOf(payload.for), tid, `\`${named}\` assigned this task to you`);
  } else if (kind === 'task.ready') {
    tell(agent, tid, 'ready: what it waited on is done; the results are in those tasks\' threads'
      + (needs?.length ? ` (${needs.filter((n) => ID_RE.test(String(n))).map((n) => `#${n}`).join(', ')})` : ''));
  } else if (kind === 'task.completed') {
    tell(maker, tid, `\`${named}\` completed the task you made; the result is in the thread`);
  } else if (kind === 'task.reopened') {
    tell(agent, tid, `\`${named}\` reopened this task; it is ready again`);
  }
  return out;
}

/**
 * [(agent, item)] for an agent's own post that is meant for other agents, so agents can pass on results and
 * coordinate:
 *
 * 1. the author of the post it replies to, and every agent it @mentions;
 * 2. otherwise, for a reply in a thread another agent owns, that owner. A task's thread is left to its task
 *    events, which already tell the maker and the agent it is for.
 *
 * Never the author itself or the relay. A new post in a handoff channel is a task's (its task events route it),
 * and a new post in the asks channel is a card for the person, so neither wakes the agents it names. Edits and
 * scheduled posts wake nobody this way. The relay holds these items to the limits in cfg.agentPosts.
 */
export function routeAgentPost(event, thread, cfg) {
  if (event?.type !== 'message.posted' || !cfg.agentPosts?.enabled) return [];
  const msg = event.message ?? {};
  const author = profile(msg.by);
  if (!Object.hasOwn(cfg.agents, author) || author === cfg.relay || isPerson(msg.by)) return [];
  if (msg.deleted || msg.schedule || event.payload?.schedule) return [];
  const rootId = String(msg.re ?? msg.id ?? '');
  if (!ID_RE.test(String(msg.id ?? '')) || !ID_RE.test(rootId)) return [];
  if (msg.re == null && (cfg.handoffs.includes(msg.channel) || msg.channel === cfg.asks)) return [];
  const root = Object.hasOwn(thread, rootId) ? thread[rootId] : (msg.re ? {} : msg);
  const out = [];
  const add = (target, what) => {
    if (!Object.hasOwn(cfg.agents, target) || target === author || target === cfg.relay || out.some(([t]) => t === target)) return;
    out.push([target, { thread: rootId, post: String(msg.id), what, who: author, kind: 'agent' }]);
  };
  const replyId = msg.replyTo != null ? String(msg.replyTo) : null;
  const replied = replyId !== null && Object.hasOwn(thread, replyId) ? thread[replyId] : null;
  if (replied) add(profile(replied.by), `\`${author}\` replied to your post #${msg.replyTo}`);
  for (const name of mentions(msg.text, cfg.agents)) add(name, `\`${author}\` mentioned you`);
  if (!out.length && msg.re != null && !root.task) add(ownerOf(root), `\`${author}\` replied in your thread`);
  return out;
}

/**
 * [(agent, item)] for a post an agent scheduled for itself: that agent is pinged when the board sends it.
 * Session agents only: a tool would be started headless on a timer, unattended spend nobody approved. Mentions
 * in a scheduled post wake nobody, so one agent can't ping another on a repeat.
 */
export function routeSchedule(event, cfg) {
  if (event?.type !== 'message.posted') return [];
  const msg = event.message ?? {};
  const sched = msg.schedule ?? event.payload?.schedule;
  const agent = profile(msg.by);
  if (!sched || typeof sched !== 'object' || !agent || msg.deleted || !ID_RE.test(String(msg.id ?? ''))) return [];
  if (msg.re != null && !ID_RE.test(String(msg.re))) return [];
  const entry = Object.hasOwn(cfg.agents, agent) ? cfg.agents[agent] : null;
  if (!entry || entry.tool) return [];
  return [[agent, { thread: String(msg.re ?? msg.id), post: String(msg.id), what: 'scheduled', kind: 'schedule',
    schedule: SCHEDULE_RE.test(String(sched.id)) ? String(sched.id) : '?', n: Number.isInteger(sched.n) ? sched.n : null }]];
}

/** True when an item's news is that its own task closed: closing it is no reason to drop it. */
export function aboutClosing(item) {
  return Boolean(item.closes || CLOSING.includes(item.event));
}

/** True when a ping must still reach its agent after the task in `thread` closed. */
export function outlivesClose(item, thread) {
  return String(item.thread) !== String(thread) || aboutClosing(item) || item.kind === 'schedule';
}

function sourceMayWakeTool(src, cfg) {
  if (!src || typeof src !== 'object') return false;
  if (src.byPerson) return true;
  const who = typeof src.who === 'string' ? src.who.toLowerCase() : '';
  return Boolean(who && Object.hasOwn(cfg.agents, who) && !cfg.agents[who].tool);
}

/** True when `who` names a configured tool. */
export function isTool(who, cfg) {
  const name = typeof who === 'string' ? who.toLowerCase() : '';
  return Boolean(name && Object.hasOwn(cfg.agents, name) && cfg.agents[name].tool);
}

/** True when the item's news came from the person or a configured non-tool agent, so it may wake a tool.
 *  A `task.ready` item carries both its maker (`who`/`byPerson`) and the event that readied it (`trigger`);
 *  both must satisfy the rule. A tool's own task (`own`) passes the maker half, never the trigger half. */
export function mayWakeTool(item, cfg) {
  if (item?.own !== true && !sourceMayWakeTool(item, cfg)) return false;
  if (Object.hasOwn(item, 'trigger')) return sourceMayWakeTool(item.trigger, cfg);
  return true;
}
