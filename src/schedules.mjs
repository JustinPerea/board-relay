// Scheduled posts after a board restart.
//
// `vb serve` keeps schedule timers in its own process, so a restart leaves pending schedules listed and never sent.
// The relay notices a restart (a changed `expiresAt` from `vb whoami --json`), reads the board's pending list, and
// makes each lost schedule that a configured agent created again, under that same profile. The relay drives this
// module through hooks (tick, streamEnded, onSent); its process-local state is `relay.sched`, its saved state is
// `relay.state.schedules`. Nothing here ever puts a schedule's text into an argument, a note or a thread line.
import { PROFILE_RE } from './config.mjs';
import { ID_RE } from './route.mjs';
import { when } from './ping.mjs';

/** The token lifetime `vb serve` signs at start: `expiresAt` minus this is when the board process started. */
export const INSTANCE_LIFETIME_MS = 30 * 86400e3;
const SAFETY_MS = 5000;
const RETRY_MS = 3000;
const SID_RE = /^s\d{1,15}$/;
const CHANNEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export const instanceStart = (expiresAt) => {
  const t = Date.parse(expiresAt);
  return Number.isFinite(t) ? t - INSTANCE_LIFETIME_MS : null;
};

const state = (relay) => (relay.state.schedules ??= { instance: null, plans: {} });
const sched = (relay) => (relay.sched ??= { busy: false, flag: true });
const num = (id) => Number(String(id).slice(1));
const json = (r) => { try { return r.code === 0 ? JSON.parse(r.stdout) : null; } catch { return null; } };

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

async function work(relay) {
  const s = sched(relay);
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
  const lost = listed.schedules
    .filter((r) => r && r.state === 'pending' && Date.parse(r.createdAt) < startedAt && SID_RE.test(String(r.id))
      && (r.re == null || ID_RE.test(String(r.re))))
    .sort((a, b) => num(a.id) - num(b.id));
  for (const rec of lost) {
    if (st.plans[rec.id]) continue;
    const profile = rec.by?.profile;
    const ours = typeof profile === 'string' && PROFILE_RE.test(profile) && relay.cfg.agents[profile.toLowerCase()] && rec.every == null;
    st.plans[rec.id] = { kind: ours ? 'remake' : 'report', phase: ours ? 'cancel' : 'done', at: now, instance: expiresAt };
    if (!ours) relay.note(`schedule ${rec.id} not remade`);
  }
  // journal before act: the plans are saved before the first board write
  st.instance = expiresAt; s.flag = false; relay.save();
  return true;
}

/** Walk the unfinished plans in id order. True when none is waiting for another try. */
async function advance(relay) {
  const st = state(relay);
  let settled = true;
  for (const id of Object.keys(st.plans).sort((a, b) => num(a) - num(b))) {
    const plan = st.plans[id];
    if (plan.phase === 'done') continue;
    try {
      if (!(await step(relay, id, plan))) settled = false;
    } catch (error) {
      relay.note(`schedule ${id} failed: ${error?.message ?? error}`);
      settled = false;
    }
    relay.save();
  }
  return settled;
}

const readOne = async (relay, id) => {
  const d = json(await relay.board.run(['schedules', id, '--json']));
  return d && Array.isArray(d.schedules) ? (d.schedules[0] ?? null) : undefined;
};

async function step(relay, id, plan) {
  if (plan.phase === 'cancel') {
    // The board clears `next` when it cancels, so the time is kept in the plan, saved before the cancel.
    const before = await readOne(relay, id);
    if (!before) return false;
    if (before.state === 'pending' && plan.next === undefined) { plan.next = before.next; relay.save(); }
    await relay.board.run(['schedule', 'cancel', id]);
    const rec = await readOne(relay, id);
    if (rec?.state === 'canceled') { plan.phase = 'create'; relay.save(); }
    else if (rec?.state === 'done') { plan.phase = 'done'; plan.outcome = 'fired'; plan.doneAt = relay.clock(); return true; }
    else return false;
  }
  if (plan.phase === 'create') return create(relay, id, plan);
  return true;
}

async function create(relay, id, plan) {
  const old = await readOne(relay, id);
  if (!old) return false;
  const now = relay.clock();
  const due = Date.parse(plan.next);
  const profile = old.by?.profile;
  if (!(due - now > SAFETY_MS)) { plan.phase = 'done'; plan.outcome = 'later'; plan.doneAt = now; return true; }
  const args = ['schedule', old.re ?? old.channel, '--file', '-', '--at', new Date(due).toISOString(),
    ...Object.entries(old.labels ?? {}).flatMap(([k, v]) => ['--label', `${k}=${v}`]),
    ...(old.noSync ? ['--no-sync'] : []), '--json'];
  const made = json(await relay.board.run(args, { as: profile, input: old.text }));
  const newId = made?.schedule?.id;
  if (!SID_RE.test(String(newId))) return false;
  plan.newId = newId; plan.phase = 'done'; plan.outcome = 'remade'; plan.doneAt = now;
  relay.note(`remade schedule ${id} as ${newId} agent=${profile}`);
  if (old.re != null) await relay.board.reply(old.re, `Relay: the board restarted, so schedule ${id} was made again as ${newId} for ${when(new Date(due))}, under \`${profile}\`.`);
  return true;
}
