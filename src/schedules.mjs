// Scheduled posts after a board restart.
//
// `vb serve` keeps schedule timers in its own process, so a restart leaves pending schedules listed and never sent.
// The relay notices a restart (a changed `expiresAt` from `vb whoami --json`), reads the board's pending list, and
// makes each lost schedule that a configured agent created again, under that same profile. The person's schedules
// and those under a profile the config does not name are reported, never made again: a profile is a name, not an
// identity, so a remake must give no writer more than the original did. The relay drives this module through hooks
// (tick, streamEnded, onSent); its process-local state is `relay.sched`, its saved state is `relay.state.schedules`.
//
// Every step is journaled before it acts (state.schedules.plans), the cancel is verified by a re-read before any
// create, and a create is preceded by a search for a replacement that already exists, so a crash at any point
// ends with one pending or sent copy. Nothing here puts a schedule's text into an argument, a note or a thread line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROFILE_RE } from './config.mjs';
import { ID_RE } from './route.mjs';
import { when } from './ping.mjs';

/** The token lifetime `vb serve` signs at start: `expiresAt` minus this is when the board process started. */
export const INSTANCE_LIFETIME_MS = 30 * 86400e3;
const SAFETY_MS = 5000;
const RETRY_MS = 3000;
const ATTACH_MAX = 50 * 1024 * 1024;
const KEEP_MS = 24 * 3600e3;
const LATE_KEEP_MS = 7 * 86400e3;
const SID_RE = /^s\d{1,15}$/;
// the board's own rule for a channel path (`ChannelPath` in its schemas): lowercase segments joined by `/`
const CHANNEL_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\/?$/;
const LABEL_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const TMP_PREFIX = 'br-sched-';
const ATT_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const instanceStart = (expiresAt) => {
  const t = Date.parse(expiresAt);
  return Number.isFinite(t) ? t - INSTANCE_LIFETIME_MS : null;
};

const state = (relay) => (relay.state.schedules ??= { instance: null, plans: Object.create(null) });
const sched = (relay) => (relay.sched ??= { busy: false, flag: true });
const num = (id) => Number(String(id).slice(1));
const json = (r) => { try { return r.code === 0 ? JSON.parse(r.stdout) : null; } catch { return null; } };
const p2 = (n) => String(n).padStart(2, '0');
const hhmm = (ms) => { const d = new Date(ms); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
const whenOf = (ms) => (Number.isFinite(ms) ? when(new Date(ms)) : 'time unknown');
const validProfile = (p) => typeof p === 'string' && PROFILE_RE.test(p);
const posted = (r) => !r || typeof r.code !== 'number' || r.code === 0;

// ------------------------------------------------------------ pure parts

/**
 * How to make a lost schedule again at `now` (ms). `rec.next` is the time it was due. Returns
 * {args, newNext, skipped, late, remaining}, or {none: 'ended'} when nothing is left to send.
 */
export function remakeTiming(rec, now) {
  const due = Date.parse(rec.next);
  if (!Number.isFinite(due)) return { none: 'ended' };
  if (rec.every == null) {
    const soon = due - now <= SAFETY_MS;
    const secs = Math.max(2, Math.ceil((due - now) / 1000));
    return { args: soon ? ['--in', `${secs}s`] : ['--at', new Date(due).toISOString()],
      newNext: soon ? now + secs * 1000 : due, skipped: 0, late: due <= now, remaining: null };
  }
  const every = Number(rec.every);
  if (!(every > 0)) return { none: 'ended' };
  // an occurrence within SAFETY_MS of now is as good as missed: a create for it could be refused as in the past
  const skipped = due - now > SAFETY_MS ? 0 : Math.floor((now + SAFETY_MS - due) / every) + 1;
  const newNext = due + skipped * every;
  let remaining = null;
  if (rec.times != null) {
    remaining = Number(rec.times) - Number(rec.sent ?? 0) - skipped;
    if (remaining <= 0) return { none: 'ended' };
  }
  if (rec.until != null && newNext > Date.parse(rec.until)) return { none: 'ended' };
  // The board takes ONE stop at create ("pick one stop: until, for, or times"), and a record it made holds only
  // one (`--for` is stored as `until`). A record holding both would still end at whichever comes first, so the
  // one stop passed is the earlier end: `until` when the last of the remaining runs would fall after it.
  const lastRun = remaining == null ? null : newNext + (remaining - 1) * every;
  const stop = rec.times != null
    ? (rec.until != null && lastRun > Date.parse(rec.until) ? ['--until', rec.until] : ['--times', String(remaining)])
    : rec.until != null ? ['--until', rec.until] : [];
  return { args: ['--every', `${Math.max(1, Math.round(every / 1000))}s`, '--at', new Date(newNext).toISOString(), ...stop],
    newNext, skipped, late: false, remaining };
}

/** The relay's line for a schedule it did not make again. Never holds the schedule's text. */
export function lostLine(rec, why, whenText) {
  const id = rec.id;
  const profile = rec.by?.profile;
  switch (why) {
    case 'person':
      return `Relay: your schedule ${id} (${whenText}) was lost when the board restarted; schedule it again.`;
    case 'unknown':
      return validProfile(profile)
        ? `Relay: schedule ${id} by \`${profile}\` (${whenText}) was lost when the board restarted and was not made again: \`${profile}\` is not an agent in the relay's config.`
        : `Relay: schedule ${id} (${whenText}) was lost when the board restarted and was not made again: its profile is not an agent in the relay's config.`;
    case 'attachment':
      return `Relay: schedule ${id} (${whenText}) was lost when the board restarted and could not be made again with its attachment; schedule it again.`;
    case 'unconfigured':
      return validProfile(profile)
        ? `Relay: schedule ${id} (${whenText}) was lost when the board restarted and the relay canceled it to make it again, but \`${profile}\` is no longer an agent in the relay's config, so it was not made again; schedule it again.`
        : `Relay: schedule ${id} (${whenText}) was lost when the board restarted and the relay canceled it to make it again, but its profile is no longer an agent in the relay's config, so it was not made again; schedule it again.`;
    case 'failed':
      return `Relay: schedule ${id} (${whenText}) was lost when the board restarted and the relay canceled it to make it again, but the board refused the new one; schedule it again.`;
    case 'principal':
      return `Relay: schedule ${id} (${whenText}) was lost when the board restarted and was not made again: it was made by a different principal than the relay's, and a remake under the relay's access could give a writer more than the original had; schedule it again.`;
    case 'channel':
      return `Relay: schedule ${id} (${whenText}) was lost when the board restarted and was not made again: its channel name is not one the relay can use; schedule it again.`;
    default:
      return `Relay: schedule ${id} was lost when the board restarted, and its remaining sends fell while the board was down, so it was not made again.`;
  }
}

/** The facts for the fallback agent, who is the reader when the schedule lives in the asks channel: third
 *  person, with no instruction to schedule anything. Ends without a period. */
export function asksWhy(rec, why, whenText, cfg) {
  const profile = rec.by?.profile;
  const whom = why === 'person' ? cfg.owner : validProfile(profile) ? `\`${profile}\`` : 'an unnamed profile';
  const reasons = Object.assign(Object.create(null), {
    person: `it is ${cfg.owner}'s own schedule`,
    unknown: validProfile(profile) ? `\`${profile}\` is not an agent in the relay's config` : 'its profile is not an agent in the relay\'s config',
    attachment: 'its attachment could not be downloaded again',
    channel: 'its channel name is not one the relay can use',
    principal: 'it was made by a different principal than the relay\'s, and a remake would give it the relay\'s access',
    unconfigured: validProfile(profile) ? `\`${profile}\` is no longer an agent in the relay's config` : 'its profile is no longer an agent in the relay\'s config',
    failed: 'the board refused the new schedule',
    ended: 'its remaining sends fell while the board was down',
  });
  const reason = Object.hasOwn(reasons, why) ? reasons[why] : '';
  return `schedule ${rec.id} (${whenText}) by ${whom} in \`${cfg.asks}\` after the board restarted (${reason}); `
    + `the relay posts nothing in \`${cfg.asks}\`, which holds only decision cards`;
}

/** The whole notice for the fallback agent: what happened and what to do about it, with no schedule text. */
export function asksNotice(rec, why, whenText, cfg) {
  return `The relay could not remake ${asksWhy(rec, why, whenText, cfg)}. Tell ${cfg.owner} that it is gone, so it can be scheduled again if it is still wanted.`;
}

// ------------------------------------------------------------ hooks

/** The relay's event stream ended: the board may have restarted, so probe it again. */
export function streamEnded(relay) {
  sched(relay).flag = true;
}

/** Called once a second. Cheap and synchronous: the work runs as a promise, one at a time. */
export function tick(relay) {
  if (typeof relay.board?.run !== 'function') return;
  const s = sched(relay);
  if (s.busy) return;
  if (s.retryAt && relay.clock() < s.retryAt) return;
  if (!s.flag && !Object.values(state(relay).plans).some((p) => p.phase !== 'done')) return;
  s.busy = true;
  work(relay).catch((error) => relay.note(`schedule check failed: ${error?.stack ?? error}`))
    .finally(() => { s.busy = false; relay.save(); });
}

/** A remade schedule was sent late: say so once in its thread. Never rejects: onEvent() holds the event's pings
 *  only after this call. */
export async function onSent(relay, ev) {
  try {
    if (ev?.type !== 'message.posted') return;
    const msg = ev.message ?? {};
    const sid = (msg.schedule ?? ev.payload?.schedule)?.id; // the two places routeSchedule() reads
    if (!SID_RE.test(String(sid))) return;
    const plan = Object.values(state(relay).plans).find((p) => p.newId === sid && p.lateOf && !p.lateNoted);
    if (!plan) return;
    const thread = msg.re ?? msg.id;
    if (!ID_RE.test(String(msg.id ?? '')) || !ID_RE.test(String(thread))) return;
    plan.lateNoted = true;
    relay.save();
    if (msg.channel === relay.cfg.asks || !msg.channel) relay.note(`schedule ${sid} sent late: the board was down at its time (${plan.lateOf})`);
    else await relay.board.reply(thread, `Relay: sent late: the board was down at its time (${plan.lateOf}).`);
  } catch (error) {
    relay.note(`schedule note failed: ${error?.message ?? error}`);
  }
}

// ------------------------------------------------------------ the work

/** Once per process: remove download folders an earlier run left behind (a crash after a download). Only folders
 *  older than a day, so a relay running beside this one keeps its own. */
function sweepStale(relay) {
  const s = sched(relay);
  if (s.swept) return;
  s.swept = true;
  const mine = new Set(Object.values(s.files ?? {}).map((f) => f.dir));
  try {
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (!name.startsWith(TMP_PREFIX)) continue;
      const dir = path.join(os.tmpdir(), name);
      if (mine.has(dir)) continue;
      if (Date.now() - fs.statSync(dir).mtimeMs > KEEP_MS) fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    relay.note(`schedule download folders not swept: ${error?.message ?? error}`);
  }
}

async function work(relay) {
  const s = sched(relay);
  sweepStale(relay);
  let stuck = false;
  if (s.flag) stuck = !(await probe(relay));
  if (!stuck) stuck = !(await advance(relay));
  s.retryAt = stuck ? relay.clock() + RETRY_MS : 0;
}

/** True when the probe is settled; false when it must be tried again. */
async function probe(relay) {
  const s = sched(relay);
  const st = state(relay);
  const who = json(await relay.board.run(['whoami', '--json']));
  if (!who || typeof who !== 'object') return false;
  if (who.source !== 'vb serve' || instanceStart(who.expiresAt) === null) {
    s.flag = false;
    if (!s.warned) { s.warned = true; relay.note('schedules: not a vb serve board; schedules are not remade'); }
    return true;
  }
  s.principal = typeof who.principal === 'string' && who.principal ? who.principal : null; // for the remake's access check
  if (st.instance === null) { st.instance = who.expiresAt; s.flag = false; relay.save(); return true; }
  if (st.instance === who.expiresAt) { s.flag = false; return true; }
  return reconcile(relay, who.expiresAt);
}

async function reconcile(relay, expiresAt) {
  const s = sched(relay);
  const st = state(relay);
  const startedAt = instanceStart(expiresAt);
  const now = relay.clock();
  if (startedAt > now + 60000 || startedAt < now - 31 * 86400e3) {
    relay.note('schedules: board start time looks wrong; not remaking');
    st.instance = expiresAt; s.flag = false; relay.save();
    return true;
  }
  const listed = json(await relay.board.run(['schedules', '--json']));
  if (!listed || !Array.isArray(listed.schedules)) return false;
  const pendingIds = new Set(listed.schedules.map((r) => r?.id));
  const lost = listed.schedules
    .filter((r) => r && r.state === 'pending' && Date.parse(r.createdAt) < startedAt && SID_RE.test(String(r.id))
      && (r.re == null || ID_RE.test(String(r.re))))
    .sort((a, b) => num(a.id) - num(b.id));
  for (const rec of lost) {
    if (Object.hasOwn(st.plans, rec.id)) continue; // reported once, ever; a plan still under way keeps its place
    const profile = rec.by?.profile;
    const person = profile == null || profile === '';
    const agent = validProfile(profile) && Object.hasOwn(relay.cfg.agents, profile.toLowerCase());
    // A remade schedule is the relay's own write, under the relay's access. The record keeps its maker's principal
    // (`by.principal`; the board does not show a stored `can`), so only a schedule whose principal is the relay's own
    // is remade. When either side shows no principal there is nothing to prove that, so it is reported (fail closed).
    const foreign = typeof rec.by?.principal !== 'string' || !rec.by.principal || s.principal === null
      || rec.by.principal !== s.principal;
    st.plans[rec.id] = person ? { kind: 'report', why: 'person', phase: 'report', at: now, instance: expiresAt }
      : !agent ? { kind: 'report', why: 'unknown', phase: 'report', at: now, instance: expiresAt }
        : foreign ? { kind: 'report', why: 'principal', phase: 'report', at: now, instance: expiresAt }
        : { kind: 'remake', phase: 'cancel', at: now, instance: expiresAt };
  }
  // a plan for a schedule the board still holds is kept so it is not found again; once the board drops it, so do we
  for (const [id, plan] of Object.entries(st.plans)) if (plan.keep && plan.phase === 'done' && !pendingIds.has(id)) delete st.plans[id];
  // journal before act: the plans are saved before the first board write
  st.instance = expiresAt; s.flag = false; relay.save();
  return true;
}

/** Walk the unfinished plans in id order. True when none is waiting for another try. */
async function advance(relay) {
  const st = state(relay);
  let settled = true;
  for (const [id, plan] of Object.entries(st.plans).sort(([a], [b]) => num(a) - num(b))) {
    if (plan.phase === 'done') continue;
    try {
      if (!(await step(relay, id, plan))) settled = false;
    } catch (error) {
      relay.note(`schedule ${id} failed: ${error?.message ?? error}`);
      settled = false;
    }
    if (plan.phase === 'done') dropFiles(relay, id); // whichever way it ended, the downloaded copies go
    relay.save();
  }
  prune(relay);
  return settled;
}

function prune(relay) {
  const st = state(relay);
  const now = relay.clock();
  for (const [id, plan] of Object.entries(st.plans)) {
    if (plan.phase !== 'done' || plan.keep) continue;
    const age = now - (plan.doneAt ?? now);
    const waitingLate = plan.lateOf && !plan.lateNoted && age < LATE_KEEP_MS;
    if (age > KEEP_MS && !waitingLate) delete st.plans[id];
  }
}

/** Whether the board records the relay itself as the one that canceled this schedule (`canceled.by`). */
const byRelay = (relay, rec) => String(rec?.canceled?.by?.profile ?? '').toLowerCase() === relay.cfg.relay;

/** The schedule was canceled by its owner (or the board), not by the relay: that is the owner's decision, so
 *  nothing is made again and nothing is said. */
function ownerCanceled(relay, id, plan) {
  relay.note(`schedule ${id} not remade: it was canceled by someone other than the relay`);
  dropFiles(relay, id);
  finish(relay, plan, 'owner-canceled');
  return true;
}

const finish = (relay, plan, outcome) => { plan.phase = 'done'; plan.outcome = outcome; plan.doneAt = relay.clock(); };

/** One schedule's record, whatever its state: the record, null when the board has none, undefined when unreadable. */
const readOne = async (relay, id) => {
  const d = json(await relay.board.run(['schedules', id, '--json']));
  return d && Array.isArray(d.schedules) ? (d.schedules[0] ?? null) : undefined;
};

async function step(relay, id, plan) {
  if (plan.kind === 'report') return reportStep(relay, id, plan);
  if (plan.phase === 'cancel') {
    const r = await cancelPhase(relay, id, plan);
    if (r !== 'next') return r;
  }
  if (plan.phase === 'create') return createPhase(relay, id, plan);
  return true;
}

async function cancelPhase(relay, id, plan) {
  const rec = await readOne(relay, id);
  if (rec === undefined) return false;
  if (rec === null) { finish(relay, plan, 'missing'); return true; }
  if (rec.state === 'done') { finish(relay, plan, 'fired'); return true; }
  if (rec.state === 'canceled') {
    if (!byRelay(relay, rec)) return ownerCanceled(relay, id, plan);
    plan.phase = 'create'; relay.save(); return 'next';
  }
  // pending: what must hold before the board is touched. A schedule the relay could not make again is never canceled.
  if (rec.re == null && !CHANNEL_RE.test(String(rec.channel))) {
    plan.kind = 'report'; plan.why = 'channel'; plan.phase = 'report';
    relay.save();
    return reportStep(relay, id, plan);
  }
  if (rec.re != null) {
    // Gone means the board said so: a read that succeeded without the root, or answered message_not_found. A read
    // that failed for any other reason (the board is flapping after its restart) is tried again, never counted.
    const t = await relay.board.readThread(rec.re);
    if (t.gone || (t.ok && !(t.messages && Object.hasOwn(t.messages, String(rec.re))))) {
      relay.note(`schedule ${id} not remade: its thread #${rec.re} is gone`);
      plan.keep = true;
      finish(relay, plan, 'gone');
      return true;
    }
    if (!t.ok) {
      // retried every RETRY_MS until the board answers; say so once, so a read that never succeeds is not silent
      if (!plan.readFailed) { plan.readFailed = true; relay.note(`schedule ${id}: could not read its thread #${rec.re} yet; trying again`); relay.save(); }
      return false;
    }
  }
  const files = await attachmentsOf(relay, rec);
  if (files === false) { // could not be fetched again: the schedule is left alone and reported
    plan.kind = 'report'; plan.why = 'attachment'; plan.phase = 'report';
    relay.save();
    return reportStep(relay, id, plan);
  }
  // The board clears `next` when it cancels, so the time is kept in the plan, saved before the cancel.
  if (plan.next === undefined) { plan.next = rec.next; relay.save(); }
  // Go on to the create only when the cancel was the relay's own: its answer says `canceled` (not `unchanged`),
  // or the board's record names the relay as the canceler. Anyone else's cancel is the owner's decision.
  const answer = json(await relay.board.run(['schedule', 'cancel', id, '--json']));
  const after = await readOne(relay, id);
  if (after?.state === 'canceled') {
    if (answer?.outcome !== 'canceled' && !byRelay(relay, after)) return ownerCanceled(relay, id, plan);
    plan.phase = 'create'; relay.save(); return 'next';
  }
  if (after?.state === 'done') { dropFiles(relay, id); finish(relay, plan, 'fired'); return true; }
  return false;
}

/** The attachments downloaded into a private folder: {dir, paths}, null when there are none, false when one fails. */
async function attachmentsOf(relay, rec) {
  const held = (sched(relay).files ??= Object.create(null));
  if (Object.hasOwn(held, rec.id)) return held[rec.id];
  const atts = Array.isArray(rec.attachments) ? rec.attachments : [];
  if (!atts.length) return null;
  const total = atts.reduce((a, x) => a + (Number(x?.size) || 0), 0);
  if (total > ATTACH_MAX || atts.some((x) => !ATT_RE.test(String(x?.id)))) return false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
  const paths = [];
  for (const [i, a] of atts.entries()) {
    const safe = path.basename(String(a.name ?? '')).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+$/, '') || `file-${i + 1}`;
    // one folder per file: `vb schedule --attach` names an upload by its basename, so the name stays as it was
    // and two files can't share a path
    fs.mkdirSync(path.join(dir, String(i)));
    const file = path.join(dir, String(i), safe);
    const r = await relay.board.run(['download', a.id, file]);
    if (r.code !== 0) { fs.rmSync(dir, { recursive: true, force: true }); return false; }
    paths.push(file);
  }
  const entry = { dir, paths };
  held[rec.id] = entry;
  return entry;
}

function dropFiles(relay, id) {
  const held = sched(relay).files;
  if (!held || !Object.hasOwn(held, id)) return;
  fs.rmSync(held[id].dir, { recursive: true, force: true });
  delete held[id];
}

/** The plan ends after the original was canceled, so the schedule is gone: say so as the other lost ones are told. */
function endsReported(relay, id, plan, why) {
  dropFiles(relay, id);
  plan.kind = 'report'; plan.why = why; plan.phase = 'report';
  relay.save();
  return reportStep(relay, id, plan);
}

async function createPhase(relay, id, plan) {
  const old = await readOne(relay, id);
  if (old === undefined) return false;
  if (old === null) { finish(relay, plan, 'missing'); return true; }
  if (old.state === 'done') { dropFiles(relay, id); finish(relay, plan, 'fired'); return true; }
  if (old.state === 'pending') { plan.phase = 'cancel'; return false; } // not canceled: never create yet
  if (!byRelay(relay, old)) return ownerCanceled(relay, id, plan);
  const profile = old.by?.profile;
  if (!validProfile(profile) || !Object.hasOwn(relay.cfg.agents, profile.toLowerCase())) {
    relay.note(`schedule ${id} not remade: its profile is no longer an agent in the config`);
    return endsReported(relay, id, plan, 'unconfigured');
  }
  const rec = { ...old, next: plan.next ?? old.next };
  const timing = remakeTiming(rec, relay.clock());
  if (timing.none) return endsReported(relay, id, plan, 'ended');
  if (old.re == null && !CHANNEL_RE.test(String(old.channel))) {
    relay.note(`schedule ${id} not remade: its channel name is not usable`);
    return endsReported(relay, id, plan, 'channel');
  }
  const rows = json(await relay.board.run(['schedules', ...(old.re != null ? [String(old.re)] : ['--channel', old.channel]), '--all', '--json']));
  if (!rows || !Array.isArray(rows.schedules)) return false;
  const used = new Set(Object.values(state(relay).plans).map((p) => p.newId).filter(Boolean));
  const same = (a, b) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());
  const twin = rows.schedules.find((r) => r && r.id !== id && SID_RE.test(String(r.id)) && !used.has(r.id)
    && Date.parse(r.createdAt) >= plan.at && r.by?.profile === old.by.profile && r.channel === old.channel
    && (r.re ?? null) === (old.re ?? null) && r.text === old.text && same(r.labels, old.labels));
  let newId = twin?.id;
  if (!newId) {
    const files = await attachmentsOf(relay, old);
    if (files === false) return endsReported(relay, id, plan, 'attachment');
    const labels = Object.entries(old.labels ?? {})
      .filter(([k, v]) => LABEL_KEY_RE.test(k) && !/[\r\n]/.test(String(v)))
      .flatMap(([k, v]) => ['--label', `${k}=${v}`]);
    const args = ['schedule', old.re != null ? String(old.re) : old.channel, '--file', '-', ...timing.args, ...labels,
      ...(old.noSync ? ['--no-sync'] : []), ...(files?.paths ?? []).flatMap((f) => ['--attach', f]), '--json'];
    const made = json(await relay.board.run(args, { as: old.by.profile, input: old.text }));
    newId = made?.schedule?.id;
    if (!SID_RE.test(String(newId))) {
      plan.createTries = (plan.createTries ?? 0) + 1;
      if (plan.createTries < 5) return false;
      relay.note(`schedule ${id} not remade: the board refused ${plan.createTries} times`);
      return endsReported(relay, id, plan, 'failed');
    }
  }
  dropFiles(relay, id);
  plan.newId = newId;
  if (timing.late) { plan.lateOf = hhmm(Date.parse(rec.next)); plan.lateNoted = false; }
  finish(relay, plan, 'remade');
  relay.save();
  relay.note(`remade schedule ${id} as ${newId} agent=${profile}`);
  if (old.re != null && !isAsks(relay, await channelOf(relay, old))) {
    await relay.board.reply(old.re, `Relay: the board restarted, so schedule ${id} was made again as ${newId} for ${whenOf(timing.newNext)}, under \`${profile}\`.`
      + (timing.skipped ? ` ${timing.skipped} missed sends were skipped.` : ''));
  }
  return true;
}

// ------------------------------------------------------------ telling people

/** The channel a schedule's post lands in: its thread root's channel when it has a thread, else its own. */
async function channelOf(relay, rec) {
  if (rec.re != null) {
    const t = await relay.board.readThread(rec.re);
    const root = String(rec.re);
    return (t.messages && Object.hasOwn(t.messages, root) ? t.messages[root]?.channel : null) || rec.channel || null;
  }
  return rec.channel || null;
}

// No channel name means the safe side: post nothing.
const isAsks = (relay, channel) => !channel || channel === relay.cfg.asks;

/** Post the relay's line for a schedule it did not make again, once. */
async function reportStep(relay, id, plan) {
  const rec = await readOne(relay, id);
  if (rec === undefined) return false;
  if (rec === null) { finish(relay, plan, 'missing'); return true; }
  const whenText = whenOf(Date.parse(rec.next ?? plan.next));
  if (!(await tell(relay, rec, plan.why, whenText))) {
    plan.reportTries = (plan.reportTries ?? 0) + 1;
    if (plan.reportTries < 3) return false;
    relay.note(`schedule ${id} could not be reported; giving up`);
  }
  plan.keep = rec.state === 'pending';
  finish(relay, plan, 'reported');
  return true;
}

async function tell(relay, rec, why, whenText) {
  const cfg = relay.cfg;
  const channel = await channelOf(relay, rec);
  if (isAsks(relay, channel)) {
    const fb = cfg.fallback;
    const wake = fb && Object.hasOwn(cfg.agents, fb) ? cfg.agents[fb].wake : null;
    const can = wake?.enabled && ['claude-session', 'command'].includes(wake.type);
    if (!can) {
      relay.note(`schedule ${rec.id} not reported in the asks channel; no fallback that can be told`);
      return true;
    }
    relay.tellFallbackNotice(fb, asksNotice(rec, why, whenText, cfg), rec.re != null ? String(rec.re) : null);
    relay.note(`schedule ${rec.id} not reported in the asks channel; told ${fb}`);
    return true;
  }
  const line = lostLine(rec, why, whenText);
  if (rec.re != null) return posted(await relay.board.reply(rec.re, line));
  if (!CHANNEL_RE.test(channel)) { relay.note(`schedule ${rec.id} not reported: its channel name is not usable`); return true; }
  return posted(await relay.board.run(['post', channel, '--file', '-'], { input: line }));
}
