// The daily reminder to close decision cards the person has answered. Once a day, at the time in
// reminders.answeredCards, each agent that asked such a card gets one ping naming it by number. What is answered and
// still open is read from the board: open tasks in the asks channel labeled kind=decision and replied=yes.
//
// A reminder goes through the relay's serial() and attempt() only. A failed one posts nothing in the card's thread.
// A tool is never woken by it, and each agent gets at most one a day: the day is saved before anything is sent.
import { canonicalZone } from './config.mjs';
import { ID_RE, ownerOf } from './route.mjs';

const HOUR = 3600000;
const LIST_EVERY = 60000; // how soon a listing that failed is tried again

// ---------------------------------------------------------------- wall-clock time

const formats = new Map();

/** The wall clock in `tz` at the instant `ms`: {day: 'YYYY-MM-DD', minutes since midnight}. */
export function parts(ms, tz) {
  let f = formats.get(tz);
  if (!f) formats.set(tz, f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

export function minutesOf(at) {
  const [h, m] = at.split(':').map(Number);
  return h * 60 + m;
}

/** The configured time zone, else the machine's (read at use time, so a change needs no restart). */
export function zoneOf(cfg) {
  return cfg.reminders.answeredCards.timeZone
    ?? canonicalZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? 'UTC';
}

/** Today's day key when the reminder is due now, else null. Comparing the wall clock and a day key gives one send
 *  on the days a time is skipped or repeated by daylight saving. */
export function dueDay(ms, tz, atMin, lastDay) {
  const p = parts(ms, tz);
  return p.minutes >= atMin && p.day !== lastDay ? p.day : null;
}

/** The next instant the reminder is due, scanning minute by minute. */
export function nextRun(ms, tz, atMin, lastDay) {
  for (let t = Math.ceil(ms / 60000) * 60000, i = 0; i < 2 * 1440 + 120; i++, t += 60000)
    if (dueDay(t, tz, atMin, lastDay)) return t;
  return null;
}

// ---------------------------------------------------------------- the cards

/** {ok: true, tasks} for every open task in `asks` labeled as an answered card, or {ok: false} when any page could
 *  not be read: a partial list would drop reminders and prune what is still open. */
export async function answeredCards(run, asks) {
  const tasks = [];
  let after = null;
  for (let i = 0; i < 20; i++) {
    const r = await run(['tasks', asks, '--label', 'kind=decision', '--label', 'replied=yes', '--json',
      ...(after === null ? [] : ['--after', after])]);
    if (r.code !== 0) return { ok: false };
    let page;
    try { page = JSON.parse(r.stdout); } catch { return { ok: false }; }
    if (!Array.isArray(page?.tasks)) return { ok: false };
    tasks.push(...page.tasks);
    const next = page.cursor ?? page.next;
    if (!page.tasks.length || next == null || String(next) === after) return { ok: true, tasks };
    after = String(next);
  }
  return { ok: false };
}

/** Whether a timer may wake this agent: not a tool (the gate routeSchedule() uses), with a wake turned on. */
function eligible(cfg, agent) {
  const entry = Object.hasOwn(cfg.agents, agent) ? cfg.agents[agent] : null;
  return Boolean(entry && !entry.tool && entry.wake?.enabled);
}

/** Map(agent -> [{card, asker}]), cards in ascending order: who is reminded about which answered cards. A tool's
 *  cards go to the fallback's reminder. Pure apart from `note`, told once per agent whose cards are skipped. */
export function recipients(tasks, cfg, now, repliedAt = Object.create(null), note = () => {}) {
  const out = new Map();
  const seen = new Set();
  const skipped = new Set();
  for (const t of tasks) {
    const message = t.message ?? {};
    const card = String(message.id);
    if (!ID_RE.test(card) || seen.has(card)) continue;
    seen.add(card);
    // the from= label is board text anyone can write: it counts only when it names a configured agent
    const asker = ownerOf(message);
    if (!Object.hasOwn(cfg.agents, asker)) continue;
    const answered = (Object.hasOwn(repliedAt, card) ? repliedAt[card] : undefined) ?? Date.parse(t.last?.createdAt);
    if (Number.isFinite(answered) && !(answered < now - HOUR)) continue;
    const { tool } = cfg.agents[asker];
    const to = tool ? cfg.fallback : asker;
    if (!to || !eligible(cfg, to)) {
      if (!skipped.has(asker)) note(`reminder skipped agent=${asker}: ${tool ? 'tools are not woken on a timer' : 'its wake is off'}`);
      skipped.add(asker);
      continue;
    }
    if (!out.has(to)) out.set(to, []);
    out.get(to).push({ card, asker });
  }
  for (const list of out.values()) list.sort((a, b) => Number(a.card) - Number(b.card));
  return out;
}

// ---------------------------------------------------------------- sending

const itemsOf = (cards) => cards.map(({ card, asker }) => ({ kind: 'reminder', thread: card, post: null, what: 'answered, not closed', asker }));
const idsOf = (tasks) => new Set(tasks.map((t) => String(t.message?.id)));

/** One try. A reminder that may still go out later is left in state.reminders.waiting, one per agent. */
async function send(relay, agent, cards, day) {
  const r = await relay.serial(agent, async () => {
    // checked at the moment of sending: a config reload may have made the agent a tool or turned its wake off
    if (!eligible(relay.cfg, agent)) return { ok: false, why: `\`${agent}\` is no longer woken on a timer`, retry: false };
    try {
      return await relay.attempt(agent, itemsOf(cards));
    } catch (error) {
      return { ok: false, why: error.message, retry: true };
    }
  });
  if (r?.ok) {
    relay.note(`reminded agent=${agent} cards=${cards.map((c) => c.card).join(',')}`);
    return;
  }
  // serial() resolves false when a wake ran past its limit. It may still arrive, so it is not sent again.
  relay.note(`reminder not delivered agent=${agent}: ${r?.why ?? 'the wake did not finish'}`);
  if (!r?.retry) return;
  relay.state.reminders.waiting[agent] = { day, cards };
  relay.remind.lastRetry = relay.clock();
  relay.save();
}

// ---------------------------------------------------------------- the daily check, and what waits

async function check(relay, day) {
  // only what was recorded before the listing is pruned: a reply that lands while it is read is kept
  const recorded = Object.keys(relay.state.repliedAt);
  const found = await answeredCards(relay.board.run, relay.cfg.asks);
  if (!found.ok) {
    // nothing saved or pruned, so the same day is tried again; said once per outage
    if (!relay.remind.listFailing) relay.note('reminder: could not list answered cards; trying again');
    relay.remind.listFailing = true;
    return;
  }
  if (relay.remind.listFailing) relay.note('reminder: answered cards listed again');
  relay.remind.listFailing = false;
  const open = idsOf(found.tasks);
  for (const id of recorded) if (!open.has(id)) delete relay.state.repliedAt[id];
  const state = relay.state.reminders;
  state.day = day;
  relay.save();
  const to = recipients(found.tasks, relay.cfg, relay.clock(), relay.state.repliedAt, (m) => relay.note(m));
  await Promise.all([...to].map(([agent, cards]) => {
    if (Object.hasOwn(state.sent, agent) && state.sent[agent] === day) return null;
    state.sent[agent] = day;
    delete state.waiting[agent]; // today's replaces an older one
    relay.save(); // before the send: at most one reminder a day, whatever happens to this process
    return send(relay, agent, cards, day);
  }));
}

/** Try today's waiting reminders again, for the cards still open; drop those of an earlier day. */
async function retry(relay) {
  const { waiting } = relay.state.reminders;
  const today = parts(relay.clock(), zoneOf(relay.cfg)).day;
  for (const [agent, w] of Object.entries(waiting)) {
    if (w.day === today) continue;
    delete waiting[agent];
    relay.note(`reminder dropped agent=${agent}: it was for ${w.day}`);
  }
  if (!Object.keys(waiting).length) return;
  const found = await answeredCards(relay.board.run, relay.cfg.asks);
  if (!found.ok) return;
  const open = idsOf(found.tasks);
  await Promise.all(Object.entries(waiting).map(([agent, w]) => {
    delete waiting[agent];
    const cards = w.cards.filter((c) => open.has(c.card));
    if (!cards.length) return null;
    relay.save(); // out of the saved state while it is sent, so a restart can't send it twice
    return send(relay, agent, cards, w.day);
  }));
}

/** Called once a second by the relay. Returns the work it starts, if any, which the relay ignores. */
export function tick(relay) {
  const set = relay.cfg.reminders?.answeredCards;
  if (!relay.board.run || !set?.enabled) return undefined;
  const r = (relay.remind ??= { busy: false, lastRetry: 0, lastList: 0, listFailing: false });
  const state = (relay.state.reminders ??= { day: null, sent: Object.create(null), waiting: Object.create(null) });
  if (r.busy) return undefined;
  const now = relay.clock();
  const day = dueDay(now, zoneOf(relay.cfg), minutesOf(set.at), state.day);
  let work;
  if (day !== null) {
    if (now - r.lastList < LIST_EVERY) return undefined;
    r.lastList = now;
    work = () => check(relay, day);
  } else {
    if (!Object.keys(state.waiting).length || now - r.lastRetry < relay.cfg.timing.retrySeconds * 1000) return undefined;
    r.lastRetry = now;
    work = () => retry(relay);
  }
  r.busy = true;
  r.running = work()
    .catch((error) => relay.note(`reminder check failed: ${error?.stack ?? error}`))
    .finally(() => { r.busy = false; relay.save(); });
  return r.running;
}
