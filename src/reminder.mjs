// The daily reminder to close decision cards the person has answered. Once a day, at the time in
// reminders.answeredCards, each agent that asked such a card gets one ping naming it by number. What is answered and
// still open is read from the board: open tasks in the asks channel labeled kind=decision and replied=yes.
//
// A reminder goes through the relay's serial() and attempt() only. A failed one posts nothing in the card's thread.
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

/** Whether the reminder may ping this agent. */
function eligible(cfg, agent) {
  const entry = cfg.agents[agent];
  return Boolean(entry && !entry.tool && entry.wake?.enabled && ['claude-session', 'command'].includes(entry.wake.type));
}

/** Map(agent -> [{card, asker}]), cards in ascending order: who is reminded about which answered cards. Pure. */
export function recipients(tasks, cfg, now, repliedAt = {}) {
  const out = new Map();
  const seen = new Set();
  for (const t of tasks) {
    const message = t.message ?? {};
    const card = String(message.id);
    if (!ID_RE.test(card) || seen.has(card)) continue;
    seen.add(card);
    // the from= label is board text anyone can write: it counts only when it names a configured agent
    const asker = ownerOf(message);
    if (!Object.hasOwn(cfg.agents, asker) || !eligible(cfg, asker)) continue;
    const answered = repliedAt[card] ?? Date.parse(t.last?.createdAt);
    if (Number.isFinite(answered) && !(answered < now - HOUR)) continue;
    if (!out.has(asker)) out.set(asker, []);
    out.get(asker).push({ card, asker });
  }
  for (const list of out.values()) list.sort((a, b) => Number(a.card) - Number(b.card));
  return out;
}

// ---------------------------------------------------------------- the daily check

const itemsOf = (cards) => cards.map(({ card, asker }) => ({ kind: 'reminder', thread: card, post: null, what: 'answered, not closed', asker }));

async function send(relay, agent, cards) {
  const r = await relay.serial(agent, () => relay.attempt(agent, itemsOf(cards)));
  const list = cards.map((c) => c.card).join(',');
  relay.note(r?.ok ? `reminded agent=${agent} cards=${list}` : `reminder not delivered agent=${agent}: ${r?.why ?? 'the wake did not finish'}`);
}

async function check(relay, day) {
  const found = await answeredCards(relay.board.run, relay.cfg.asks);
  if (!found.ok) {
    // nothing saved, so the same day is tried again; said once per outage
    if (!relay.remind.listFailing) relay.note('reminder: could not list answered cards; trying again');
    relay.remind.listFailing = true;
    return;
  }
  if (relay.remind.listFailing) relay.note('reminder: answered cards listed again');
  relay.remind.listFailing = false;
  const state = relay.state.reminders;
  state.day = day;
  relay.save();
  const to = recipients(found.tasks, relay.cfg, relay.clock(), relay.state.repliedAt);
  await Promise.all([...to].map(([agent, cards]) => {
    state.sent[agent] = day;
    relay.save(); // before the send: at most one reminder a day, whatever happens to this process
    return send(relay, agent, cards);
  }));
}

/** Called once a second by the relay. Returns the check under way when it starts one, which the relay ignores. */
export function tick(relay) {
  const set = relay.cfg.reminders?.answeredCards;
  if (!relay.board.run || !set?.enabled) return undefined;
  const r = (relay.remind ??= { busy: false, lastRetry: 0, lastList: 0, listFailing: false });
  const state = (relay.state.reminders ??= { day: null, sent: {}, waiting: {} });
  if (r.busy) return undefined;
  const day = dueDay(relay.clock(), zoneOf(relay.cfg), minutesOf(set.at), state.day);
  if (day === null || relay.clock() - r.lastList < LIST_EVERY) return undefined;
  r.lastList = relay.clock();
  r.busy = true;
  r.running = check(relay, day)
    .catch((error) => relay.note(`reminder check failed: ${error?.stack ?? error}`))
    .finally(() => { r.busy = false; relay.save(); });
  return r.running;
}
