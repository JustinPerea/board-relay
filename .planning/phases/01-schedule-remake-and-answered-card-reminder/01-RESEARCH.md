# Phase 1: Schedule remake and answered-card reminder - Research

**Researched:** 2026-12-02
**Domain:** relay (`src/relay.mjs` tick loop, state, `vb` CLI wrapper) against `@vercel/board` 0.56.1 (`vb serve`, `vb schedule`, `vb tasks`)
**Confidence:** HIGH for the board's behavior (every item below was run against a throwaway `vb serve` 0.56.1 on a free port, then stopped and deleted); MEDIUM for the restart-detection rule (it rests on one derived fact, the 30-day token lifetime, which an e2e test must pin)

Provenance tags: `[RAN]` = I ran the command against `vb serve` 0.56.1 this session and quote the output. `[READ file:line]` = I opened the file this session. `[ASSUMED]` = not verified.

<user_constraints>
## User Constraints (from CONTEXT.md)

Decisions D-01 to D-14 are locked in `01-CONTEXT.md` (read it; not repeated here). Summary the planner must honor:
- D-01 restart keeps pending schedules listed but drops their timers (measured). D-02 relay remake plus a drafted upstream issue `01-UPSTREAM-ISSUE.md` (public-safe, nothing files it). D-03 board list is the source of truth; no copy of schedule contents in relay state. D-04 remake = cancel + re-schedule, same channel/thread/text/labels/repeat rule, same profile, at its next time; thread line old id -> new id; attachments only if the board allows. D-05 only after a board restart, a false positive is worse than a miss. D-06 the person's own lost schedules are reported, never remade. D-07 one-off past due: sent once, late, with a thread line; repeats carry on at the next time, missed repeats skipped. D-08 never remade or sent twice (crash mid-remake included), record before acting.
- D-09..D-14 reminder: goes to the asking agent through the normal ping path, never quotes post text; tools never woken (their cards go to a non-tool `fallback`, else skipped); open `kind=decision` + `replied=yes` tasks in the asks channel read from the board; off by default, default 09:00 machine zone, config `HH:MM` plus optional IANA zone, cards answered less than 1 h before the reminder do not count; at most one reminder per agent per local day across restarts; first tick after the set time the same day, never for a past day; `board-relay check` prints it and refuses invalid values; prune `repliedAt`.
### Claude's Discretion
Config key names/shape, ping and thread-line wording, restart detection within the false-positive rule, replace-not-pile-up for held reminders, state keys and tick branches that keep the two plans disjoint.
### Deferred Ideas (OUT OF SCOPE)
Filing the upstream issue (SCHED-06), bumping to 0.57.0, other CONCERNS.md items (tail stderr dropped, no reconnect backoff, silently skipped bad lines).
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| SCHED-01 | Not-yet-due schedules pending again, same time/channel/thread/profile | Q1 detection rule; Q2 re-create recipe (`--at <same next>`, `--as <by.profile>`) |
| SCHED-02 | Past-due rule documented, thread says what happened | Q2 (past `--at` is refused, so use `--in 2s`); late-send line via the tail event (Q2/Q3) |
| SCHED-03 | Never remade or sent twice | Q1 `createdAt < instance start` filter, Q2 cancel-verify-create order, crash journal (Architecture Pattern 2) |
| SCHED-04 | Only board-listed, agent-profile, same profile | `by.profile` verbatim in listing; `--as` accepts any name [RAN] |
| SCHED-05 | README and `docs/reference.md` Limits | Docs list in Q7 |
| CARD-01 | Config on/off, time, zone | Q5 snippet, config shape in Q4/Q5 |
| CARD-02 | One ping per agent naming cards | Q4 query and item shape |
| CARD-03 | Never starts a tool, once per day per agent across restarts | Q4 (tool rule), Q5 day-key |
| CARD-04 | reference.md documents, `check` reports | `bin/board-relay.mjs:77-96` `check` prints per-agent lines; `config()` already throws `ConfigError` on invalid config [READ] |
</phase_requirements>

## Summary

The restart is observable, reliably and without reading anything secret: `vb whoami --json` returns `expiresAt`, which on a local board is the expiry of the token `vb serve` minted at startup. That token is created with `setIssuedAt().setExpirationTime("30d")` [READ node_modules/@vercel/board/dist/serve-CI3kvpx_.mjs:147], using an ES256 key generated per run [READ serve-CI3kvpx_.mjs: `generateKeyPair("ES256")` in `serveLocal`]. So `expiresAt` equals start time plus 30 days, to the second, and changes on every `vb serve` start and never otherwise. [RAN] before restart `2027-01-01T20:06:18.000Z`, after `2027-01-01T20:08:05.000Z` (same value with and without `--as relay`; a second restart gave `20:15:34`). It is a stable instance id, and `expiresAt - 30 d` is the instance's start, which lets the relay tell a schedule the old process held (`createdAt` before that) from one the new process already armed. No other signal exists: `/api/board` root returns only `{"version","url","audience","team_id","project_id","sync"}`, response headers carry nothing, the data folder holds only `local.db`, `-shm`, `-wal` (no pid or lock file) [RAN].

A restart also kills the relay's own `vb tail`, and promptly: the old tail process holds the old token, the new board answers `401 invalid token: signature verification failed`, and `vb tail` exits 1 (stderr JSON `login_required`). [RAN] with a 2 s outage the tail exited 4 s after the kill; with a longer outage tail retries silently (alive after 100 s) and exits when the board is back. The relay's reconnect loop (`src/relay.mjs:434-449`) therefore already sees a restart as a stream end, and the fresh `vb` it spawns reads the new token file. A stream end alone is not proof of a restart, so the rule is: stream end (or relay start) triggers a probe, and only a changed instance id triggers a remake.

Cancel then re-create is safe if the order and the checks are right: `vb schedule cancel` exits 0 even when the schedule is already sent ("s6 is already done", rc 0) [RAN], so the relay must re-read the schedule and see `state: "canceled"` before it creates the replacement. A schedule in the past cannot be created (`error: ... at is in the past`, rc 2) [RAN], so a late one-off is re-created with `--in 2s`. Creating or canceling a schedule emits no `vb tail` event [RAN], so the remake writes wake nobody; only the eventual send does, through the unchanged `routeSchedule()` path.

**Primary recommendation:** Plan A (schedules) is a new `src/schedules.mjs` driven by two one-line hooks in `relay.mjs`; Plan B (reminder) is a new `src/reminder.mjs` plus the config key, a `reminderText` branch in `ping.mjs` and the `check` line. Keep `queue.emptyState()`, `vb.mjs`, `test/relay.test.mjs` and `test/e2e.test.mjs` untouched by both.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Detect board restart | Relay process (new module) | `vb` CLI (`whoami`) | The board exposes only the token expiry; the relay compares it with its saved copy |
| What to remake | Board (`vb schedules --json`) | Relay state (journal only) | D-03: board list is the truth; relay saves only what it did |
| Re-arm schedule | `vb schedule` / `cancel` as the agent profile | Relay (orchestration, crash journal) | Profiles are names; the relay writes as them like agent-board does |
| Thread/late-send notes | Relay (`board.reply`) | Tail event for the late send | The sent post's id is known only when the tail event arrives |
| Answered-card query | Board (`vb tasks <asks> --label ...`) | Relay (age rule, grouping) | `replied=yes` label is on the board; `repliedAt` only for age |
| Daily time check | Relay `tick()` + `Intl` | Config | Wall-clock compare in the configured zone; no timers |
| Reminder delivery | Existing `attempt()` / adapters | Held/enqueued retry | Same ping path; tools excluded |
| Docs, `check` output | Repo docs, `bin/board-relay.mjs` | `config.mjs` | CARD-04, SCHED-05 |

## Standard Stack

No new packages. Node >= 22.20 built-ins only (`Intl.DateTimeFormat`, `node:child_process` via existing `runVb`). Package Legitimacy Audit: not applicable, nothing installed. [VERIFIED: package.json dependencies is `@vercel/board` 0.56.1 only; `Intl` is a platform API]

Test stack is unchanged: `node:test` run by `npm test` with `--import ./test/setup/no-live-models.mjs` (do not undo it) [READ package.json scripts].

## Architecture Patterns

### Q1. Restart detection (answer)

Facts [RAN unless noted]:
- Nothing in `GET /api/board` (`{"version":"0.56.1","url":...,"audience":...,"team_id":null,"project_id":null,"sync":[]}`), response headers, the data folder, or `vb tail --json`'s lines (first line is the next real event; there is no hello or heartbeat line in stdout) identifies the process. There is no `vb status` (`error: Unknown command status`).
- `vb whoami --json` has `"source":"vb serve"` and `"expiresAt"`. Both are readable without opening the token file.
- The token file (`<config dir>/local/<sha256(url)[0..32]>.json`) is rewritten on each start [READ server-55vryxAl.mjs:70-73, serve-CI3kvpx_.mjs:148-154] but holds a credential: do not read it. `expiresAt` is the safe equivalent.
- `createdAt` of a schedule survives a restart [RAN: s2 `2026-12-02T20:07:30.590Z` before and after].

**Rule (recommended, prescriptive):**
1. State key `schedules.instance = { expiresAt }` (a string).
2. Probe = `board.run(['whoami','--json'])`. Trust it only when `source === 'vb serve'` and `expiresAt` parses; otherwise do nothing (remote or unknown boards: no remake, one log note). A failed probe (board down) changes nothing and is retried on the next tick.
3. Probe when: the relay starts, and after every stream end (`follow()` resolved). Compare with the saved value. First ever probe: save it, remake nothing (a miss, by D-05's rule).
4. Changed value = a restart happened (also covers a restart while the relay was down). Reconcile once for that new value, then save it. A tail reconnect to the same process gives the same `expiresAt`, so it can never remake anything.
5. Start of the new instance `startedAt = Date.parse(expiresAt) - 30*86400e3`. Remake only schedules with `Date.parse(createdAt) < startedAt` (the old process held them). A schedule created after the new start is armed and is left alone. Why exact: old-process schedules were created before the old process died, which precedes the new start; new-process schedules are created after the token was signed, and the expiry is truncated to the second, so `createdAt >= startedAt` for them.
6. The 30-day constant is the one derived assumption. Put it in one named constant, pin it with the e2e test (assert `expiresAt - createdAt-of-a-schedule-made-right-after-start` is about 30 d), and fail safe: if `startedAt` is in the future or more than 31 d old, skip reconcile and log.

Why not the alternatives: reconnect-count or "tail ended" alone cannot separate a blip from a restart; the token file mtime needs a path the relay would re-derive from upstream internals and a credential file; "overdue pending schedule" is only a symptom for schedules already due, and misses the not-due ones SCHED-01 requires. An overdue sweep (pending with `next` more than about 90 s in the past and `createdAt` older than the relay's last confirmed instance) is a possible backstop for a relay with lost state, but it is optional and not recommended for v1 (see Open Questions).

Also [RAN]: a running `vb tail` after restart exits 1 with `{"status":"error","reason":"login_required",...,"message":"invalid token: signature verification failed","status":401}` on stderr. The relay discards stderr (`src/relay.mjs:489` `stdio: ['ignore','pipe','ignore']`), which is fine; do not parse it.

### Q2. Schedule contract and re-creation recipe

`vb schedules --json` -> `{"schedules":[...]}` (pending only; `--all` adds done and canceled; no cursor, no limit flag) [RAN]. One record, verbatim from a live board:
`{"id":"s2","channel":"general","re":null,"text":"every","labels":{},"noSync":false,"attachments":[],"first":"2026-12-02T21:07:30.590Z","every":3600000,"until":null,"times":3,"sent":0,"next":"2026-12-02T21:07:30.590Z","last":null,"state":"pending","canceled":null,"by":{"actor":"local:user:<u>+tester","principal":"local:user:<u>","profile":"tester"},"author":{...},"createdAt":"2026-12-02T20:07:30.590Z"}`
- `every` is milliseconds (3600000), `times` is the total count and `sent` the count so far (remaining = `times - sent`), `until` an ISO string, `re` a message id string or null, `last` the id of the last sent post. `by.profile` is null for the person [RAN: person's `whoami` shows `"profile":null`; person schedules list the same way, shape per `isPerson()` `src/config.mjs`]. Profile names keep their case (`--as Tester-X` stored `Tester-X`) [RAN]: use `by.profile` verbatim for `--as`, lowercase only to look up `cfg.agents`.
- Pending but lost = `state:"pending"` with `next` in the past: the human list prints `next due` and it is never sent [RAN: s1 stayed `next due` through a 40 s wait; consistent with D-01].
- A done one-off: `state:"done"`, `sent:1`, `next:null`, `last:"3"`. Canceled: `state:"canceled"`, `canceled:{by,reason}`, `next:null`.

**Create** (use `--json`: `{"schedule":{"id":"s25",...},"outcome":"scheduled"}`; the human line starts `s25  ...`) [RAN]:
`vb schedule <channel | re-id> --file - [timing] [--label k=v]... [--no-sync] --as <by.profile> --json`, text on stdin (`runVb({input})` already supports stdin). stdin is mandatory in practice: a text such as `--weird -x text` posts verbatim via stdin and would be parsed as flags via argv [RAN]. A schema block needs no `--schema`: the listing's `text` already holds the fenced block (` ```json#git-commit@1 ... ``` `) and re-posting that text verbatim reproduced it exactly [RAN: `same text: True`].

| Kind | Timing flags for the remake |
|------|----------------------------|
| once, `next` in the future | `--at <next ISO>` (millisecond ISO accepted: `2026-12-02T23:30:00.123Z`) |
| once, `next` in the past (D-07) | `--in 2s` (`--in 1s` worked; `--in 90` without unit and `ms` units are refused: only `s m h d`) |
| repeating | `--every <every/1000>s` plus `--at <first future occurrence>`; `every` is always a whole number of seconds when it came from this CLI, so `5400s` round-trips to `5400000` [RAN] |
| `until` | add `--until <ISO>`; if `until` is not after the new first time, there is nothing to remake |
| `times` | add `--times <remaining>`; only ONE stop is allowed: `pick one stop: until, for, or times` [RAN] (the original already had only one) |
| in a thread | first argument is the `re` id instead of the channel; a missing or deleted root gives `Couldn't find message #9999`, rc 1 [RAN]: report it, do not retry |
| labels | one `--label k=v` per entry of `labels` (the listing holds only the user's labels) |
| `noSync` | `--no-sync` when true |
| attachments | listing gives `{id,name,type,size}`; `vb download <id> <path>` works for a pending schedule's file and still after it was canceled [RAN]. Feasible: download to a private `mkdtemp` folder using a sanitized basename (before canceling), pass `--attach <path>`, delete the folder. If any step fails, report like D-06 and do not cancel |

Repeating math (D-07, pure function, unit-testable): `k = ceil((now + 2s - next) / every)` when `next <= now + 2s`, `newNext = next + k*every`; `skipped = k`. Recommended: skipped repeats count as used, so `times' = times - sent - skipped` (the series ends when it would have), `until` unchanged. If `times' <= 0` or `newNext > until`, post only the thread line, remake nothing. State the rule in the docs. [ASSUMED: the board counts `sent` only for actual sends, which the data suggests; skipped-as-used is a policy choice for the user to confirm, see Assumptions Log A2]

Requirements of `--as`: nothing. `--as tester` worked on a board where `tester` never existed, and the principal stays the owner (`by.principal` is the same local user; `via` shows it) [RAN]. So `runVb(args, { as: by.profile })` (`src/vb.mjs:35`, and `relayBoard().run(args, {as})` at `:64`) writes the remake under the same profile. Cancel works as the relay itself (`--as relay` canceled the `tester` schedule; the board shows `canceled.by` = relay; the relay has `manage`) [RAN], so cancel as the relay and create as the agent.

Tail events: creating and canceling a schedule emit NO event; the send emits one `message.posted` with `message.schedule = {"id":"s6","n":0}` and `by` = the profile [RAN]. Nothing is noisy for routing.

### Q3. Interaction with the relay's routing and guard

- `routeSchedule()` (`src/route.mjs:177-188`) pings only on `message.posted` with a `schedule` object by a configured non-tool profile; mentions in it wake nobody. A remade schedule's send has the same shape (`schedule.id` is the new id, `n` restarts at 0), so it routes and holds (`holdScheduled`, `src/queue.mjs:23`, keyed by schedule id) exactly like the original. [READ src/route.mjs:177-188, src/queue.mjs:23-32]
- `routeAgentPost` returns `[]` for any message with `schedule` (`src/route.mjs:~157`: `if (msg.deleted || msg.schedule || event.payload?.schedule) return []`) [READ], and `route()` needs `isPerson(msg.by)`. The relay's own replies are by `relay`, not a person and not a configured agent, so a thread line wakes nobody (the relay already posts such notices today).
- Late one-off: its send is a normal scheduled post, so the agent is pinged once by the existing scheduled-ping path. Intended.
- `relayBoard().run` allows `--as <any>` (`src/vb.mjs:64`: `as: opts.as ?? cfg.relay`) [READ]. The guard (`src/guard.mjs`) is only in `agent-board`; the relay's `vb` calls bypass it. One carry-over: the guard refuses a `schedule`/`post` into the asks channel without a decision card (`src/guard.mjs:100-101`), and the remake re-posts the original text verbatim, so a card schedule stays valid.
- The thread line for a not-yet-sent channel schedule has no thread (`re:null` and not yet posted). For `re !== null` reply in that thread. For `re === null` post one `relay` line per channel per restart listing the remakes (or log only: planner's call, recommended: one line per channel, since D-06 explicitly allows "thread or channel"). Never post into the asks channel for schedules (use the log).
- "sent late" line: after a late remake, save `{newId, lateOf: <original next HH:MM>}` in the journal. When the tail delivers a `message.posted` whose `message.schedule.id === newId`, reply once in `msg.re ?? msg.id` and clear the entry. This is the only mid-`onEvent` hook (one line in `relay.mjs:115`'s neighborhood).

### Q4. Decision cards: query and closing

Command (as the relay) [RAN]:
`vb tasks <cfg.asks> --label kind=decision --label replied=yes --json --as relay` (both `--label` filters apply; default `--state open`; `--after <cursor>`, `-n/--limit` default 50). Response `{"tasks":[{"message":{"id":"7","channel":"decisions","text":"...","re":null,"labels":{"kind":"decision","from":"lead","board.task":"ready","replied":"yes"},"by":{"actor":"local:user:<u>+lead","principal":"...","profile":"lead"},"task":{"state":"ready","owner":...,"by":"local:user:<u>+lead","for":null,...},"createdAt":"..."},"replies":1,"last":{"id":"15","text":"yes","by":{...,"profile":null},"createdAt":"2026-12-02T20:08:24.965Z"}}],"cursor":19}`. `cursor` is present even on the last page, so stop on an empty `tasks` or an unchanged cursor, as `waitingOn` does (`src/vb.mjs:84-100` [READ]).
- Asking agent = `ownerOf(message)` = `labels.from` else `by.profile` (`src/route.mjs:32-34`, exported), accepted only when `cfg.agents[owner]` exists (the same rule `route()` applies at `:52`: `from=` is board text anyone can write).
- Open vs closed: the default state filter leaves a card out once its task is `completed` or `canceled` [RAN: completing #12 and canceling #7 each removed them from the listing; `--state all` shows `completed` with the same labels]. `ask --replace` unsets `replied` (`bin/agent-board.mjs`, `'--unset', 'replied'`) [READ], so a re-asked card drops out until answered again.
- Answered-at for the 1 h rule: `state.repliedAt[id]` when present, else `Date.parse(last.createdAt)` (the last reply; an agent reply after the person's only delays the reminder, never advances it). Eligible when `answeredAt <= now - 3600e3` evaluated at the first due tick of the day.
- Prune (D-11): after a successful, complete listing, delete every `repliedAt` key not in the answered-open set. This also clears the non-card thread ids `deliver()` writes (`src/relay.mjs:241` writes it for every thread the person replied in) [READ]. A failed or truncated listing prunes nothing.
- Ping shape: per agent, `{kind:'reminder', thread: <first card id>, post: null, what:'reminder', cards:[ids]}`. Name cards by number only (`reads()` commands, like `src/ping.mjs`); never `text`. The wording goes in a `reminderText()` branch of `pingText()` (`src/ping.mjs:17-27`).
- Tools (D-10): skip an agent when `cfg.agents[a].tool`; add its cards to `cfg.fallback`'s reminder when `fallback` exists and is not a tool (config already forbids a tool fallback, `src/config.mjs`: "fallback must be a session agent"). Also skip agents with no enabled wake.
- Delivery: do NOT route reminders through the generic `held` -> `flushHeld` -> `deliver()` path: `deliver()` posts failure notices into every item's `thread` (`src/relay.mjs:261-272`), would treat the card's thread as the place to say "was not pinged" and tell the fallback. Instead `reminder.mjs` calls `relay.serial(agent, () => relay.attempt(agent, items))` (both exist: `src/relay.mjs:~190` `serial`, `:~277` `attempt`), and on a retryable failure keeps `state.reminders.waiting[agent] = {day, cards}` and retries on its own tick branch; the next day's reminder overwrites it (no pile-up, discretion item). `attempt()` builds the text with `pingText()` so only the new branch in `ping.mjs` is needed.

### Q5. Time of day (Node 22.23, no dependencies)

Tested code (ran on Node v22.23.4; machine zone here is not UTC, which is why the machine-default path was exercised):

```js
export const zoneOk = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
export const machineZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const fmts = new Map();
export function parts(ms, tz) {            // wall clock in tz at instant ms
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  const o = Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { day: `${o.year}-${o.month}-${o.day}`, minutes: Number(o.hour) * 60 + Number(o.minute) };
}
export const dueDay = (ms, tz, atMin, lastDay) => {      // today's date key when the reminder is due now
  const p = parts(ms, tz); return p.minutes >= atMin && p.day !== lastDay ? p.day : null; };
export function nextRun(ms, tz, atMin, lastDay) {         // for `check`: scan forward by the minute
  for (let t = Math.ceil(ms / 60000) * 60000, i = 0; i < 2 * 1440 + 120; i++, t += 60000) if (dueDay(t, tz, atMin, lastDay)) return t;
  return null; }
```

Results [RAN]: `zoneOk` is true for `Europe/Berlin`, `europe/berlin` (case-insensitive: canonicalize with `new Intl.DateTimeFormat('en-US',{timeZone}).resolvedOptions().timeZone` before saving), `UTC`, `EST`; false for `Mars/Base` and `''`. Use `hourCycle: 'h23'` (`hour12:false` can print `24` at midnight on some engines). Berlin 2026-03-29 (spring forward, `at` 02:30 does not exist): exactly one send, at 03:00 local. Berlin 2026-10-25 (fall back, 02:30 occurs twice): exactly one send, at the first 02:30. `nextRun` for 09:00 Berlin after 2026-12-02 20:00Z returned `2026-12-03T08:00:00Z`.

Why wall-clock compare: no instant conversion, no DST arithmetic. "Due" = the zone's minutes-of-day `>= at` and its date `!== lastDay`; it sends on the first tick after the time on the same day (D-13) and cannot fire for a past day. The machine zone is resolved at use time (`machineZone()`), so a `TZ` change applies without a restart.

Day key and exactly-once: `state.reminders = { day: 'YYYY-MM-DD' | null, sent: { agent: 'YYYY-MM-DD' }, waiting: {} }`, created lazily in `reminder.mjs` (`state.reminders ??= ...`) so `queue.emptyState()` stays untouched. At the first due tick of a day: run the board query; on failure change nothing and retry next tick; on success set `reminders.day = today` for the whole check, then per agent with eligible cards set `sent[agent] = today` BEFORE delivery (at-most-once per day even if the relay crashes mid-send; a lost send is acceptable, a duplicate is the rule being protected). Evaluate eligibility only at that first due tick: a card answered at 08:55 is not nagged at 09:00 and also not at 09:55 (wait for tomorrow), which is the predictable reading of D-12.

Config (discretion, recommended): `reminders: { answeredCards: { enabled: false, at: '09:00', timeZone: <machine> } }`, validated beside `timing` in `normalize()` (`src/config.mjs:~144-160` region, add one field to the returned object near `timing`/`agentPosts` at `:178-179`); unknown keys fail like `timing.*` does; `at` must match `/^([01]\d|2[0-3]):[0-5]\d$/`; `timeZone` must pass `zoneOk`. `board-relay check` (`bin/board-relay.mjs:77-96`) prints `reminder  off` or `reminder  09:00 Europe/Berlin, next 2026-12-03 09:00` using `nextRun`. `check` already refuses an invalid config because `config()` throws on `ConfigError`.

Testability: pass `relay.clock()` (`src/relay.mjs:37` constructor option `clock`) into `dueDay`. Tests set `t.now` to specific instants and assert: not due before `at`, one send at `at`, none on the second tick, none the same day after a "relay restart" (new `Relay` over the same state file), one more the next local day, DST days as above. Pass the zone explicitly in tests so results do not depend on the host zone.

### Q6. Tests

- `npm test` = `node --import ./test/setup/no-live-models.mjs --test --test-timeout=120000 test/*.test.mjs` [READ package.json]. New test files in `test/` are picked up by the glob; the preload (PATH stubs, `NODE_OPTIONS`, blocked hosts) reaches every child process, including `vb serve`. Do not touch it. New files must not spawn `claude`, `codex`, etc.
- Unit level (no board): both modules take `board.run` (the `relayBoard()` handle exposes `run`, `src/vb.mjs:64-67,104-111`) so each new test file builds a small fake `run(args, opts)` in-file: `whoami --json` -> `{source:'vb serve', expiresAt}`; `schedules --json` -> `{schedules:[...]}`; `schedule cancel <id>` -> mutate state, exit 0 even when already done (mirror the real quirk so the verify step is exercised); `schedule ... --file -` -> read `opts.input`, assign `s<N>`, return `{schedule:{...},outcome:'scheduled'}`; `tasks <asks> ...` -> task list. Drive the clock from a `t.now` like `test/relay.test.mjs:setup()`. The current `fakeBoard()` (`test/relay.test.mjs:21-35`) has no `run`; do not grow it in the shared file, copy the 15 lines needed into each new test file (see Q7).
- e2e restart (new file `test/e2e-restart.test.mjs`, do not edit `test/e2e.test.mjs`): copy its `freePort()`, `until()`, `before` boot and `after` teardown (`test/e2e.test.mjs:17-60`, `:99-110` [READ]). To restart: stop `serve` with `SIGINT` (graceful: removes the token file) and wait for `close`, start it again with the same `--port` and `--dir`, wait for `serving a local board`. The in-process `Relay` keeps running; its `vb tail` exits within seconds (401), `run()` waits 3 s (`src/relay.mjs:447-448`) and reconnects. Scenario: as `scribe` (command wake in the existing e2e config) `schedule general X --in 25s` and `--in 6s`, restart, then `until` (a) the not-due one is canceled and a new pending one exists with the same `next`, (b) the overdue one is replaced by a send within seconds with a thread line "sent late", (c) after waiting past both times, exactly one `message.posted` per text (count via `vb read general --json`), (d) a second restart remakes again once and still one send each. Budget about 40 s; the suite timeout is 120 s. Also assert `whoami.expiresAt` differs across the restart and that `expiresAt - 30 d` is within a few seconds of the new start (pins the constant). The config's `agents` must include `scribe`; use a profile not in `agents` for the "reported, not remade" case (a plain `vb schedule` as the person for D-06).
- A real second e2e is not needed for the reminder; unit tests with the fake `run` plus one real `vb tasks ... --label` shape assertion against a live board can live in `test/e2e-reminder.test.mjs` if the planner wants one (it needs its own `vb serve`; the label filter and `replied` label behavior above were verified by hand).

### Q7. Splitting into two parallel plans (disjoint files)

**Plan A, schedules** owns: `src/schedules.mjs` (new: probe, reconcile, journal, math, thread lines), `test/schedules.test.mjs`, `test/e2e-restart.test.mjs`, `.planning/.../01-UPSTREAM-ISSUE.md`, the README routing/Limits lines (README "An agent's own scheduled post is sent" and the Limits schedules line) and the `docs/reference.md` Limits "schedules" bullet (SCHED-05), the "schedule timers live in `vb serve`" pitfall in root `ARCHITECTURE.md`.
**Plan B, reminder** owns: `src/reminder.mjs` (new: query, age rule, grouping, day key, prune, retry), `test/reminder.test.mjs`, optional `test/e2e-reminder.test.mjs`, `src/config.mjs` (the `reminders` key), `src/ping.mjs` (`reminderText` branch), `bin/board-relay.mjs` (`check` line), `docs/reference.md` Configuration and Decision cards sections, `board-relay.example.json` (only if the planner adds the key).

Unavoidable shared file: `src/relay.mjs`. Keep each plan to a few lines in different places:

| Hook | Plan | Place | Lines |
|------|------|-------|-------|
| import | A and B | import block `src/relay.mjs:8-21` | A adds `import * as schedules from './schedules.mjs';` after the `./route.mjs` import; B adds `import * as reminder from './reminder.mjs';` after the `./queue.mjs` import. Different lines, but adjacent hunks can still conflict: put A's import last in the block and B's right after `./queue.mjs` (`:16`) |
| stream end | A | `run()` loop, right after `this.note('the event stream ended...')` (`:447`) | `schedules.streamEnded(this);` (sets a flag on `this.sched`, created lazily) |
| late-send note | A | `onEvent()` next to `pairs.push(...routeSchedule(ev, cfg));` (`:115`) | `await schedules.onSent(this, ev);` |
| tick branch | A | `tick()` immediately after `this.save();` (`:463`) | `schedules.tick(this);` (module guards with its own `busy` flag, never blocks the tick) |
| tick branch | B | `tick()` at the end of the `try`, after the `waking` block (`:474-479`) | `reminder.tick(this);` |

A and B never both edit `tick()` at the same spot: A right after `save()`, B after the `waking` block, separated by the 10-line retry block, so their 3-line merge contexts do not overlap. Each module keeps its own state under its own top-level key created lazily (`state.schedules`, `state.reminders`); do NOT edit `queue.emptyState()` (`src/queue.mjs:6-8`, a two-line literal both would edit) and do NOT add methods to `relayBoard()`'s return object (`src/vb.mjs:104-111`): call `board.run`. Neither touches `queue.mjs` or `vb.mjs`. `ping.mjs`, `config.mjs`, `bin/board-relay.mjs` are B only; A needs none. `docs/reference.md` is edited by both in distant sections (A: Limits; B: Configuration, Decision cards). Leave `implementation-notes.md` ("What was left out" has the two items on adjacent rows, `:30-31`) and the `.planning` bookkeeping to the integration step after both merge, so the two plans do not conflict there.

Existing-test coupling to check in both: `test/relay.test.mjs:327` asserts `state.repliedAt['5']` after a reply; B's pruning must run only inside `reminder.tick`, never in `deliver()`, so that test stays green. The `tick()` branches must be inert when their feature has nothing to do (schedules: no probe until flagged; reminder: `enabled:false` by default returns immediately), so every existing test, which builds a `Relay` with a fake board lacking `run`, still passes (guard `board.run` presence: `if (!relay.board.run) return;` in each hook).

### System Architecture Diagram

```
vb serve restart ──kills──> `vb tail` (401, exit 1) ──> Relay.run loop notes "stream ended", waits 3 s, respawns tail
                                    │ (hook: schedules.streamEnded)            (also: relay start sets the flag)
                                    ▼
         tick() ─► schedules.tick: flag? ─► `vb whoami --json` ── board down? keep flag, retry next tick
                                    │ ok, source=='vb serve'
                                    ▼
            expiresAt == saved? ── yes ──> clear flag (it was a reconnect), nothing else
                                    │ no (first ever: save only)
                                    ▼
      startedAt = expiresAt − 30 d ; `vb schedules --json` (pending)
      for each: by.profile ∈ cfg.agents ∧ createdAt < startedAt   ──> remake plan
                by.profile null / unknown / attachment failure    ──> thread or channel line "lost, schedule it again"
      remake: journal(plan) → [download attachments] → cancel as relay → re-read: state==canceled?
              → create as by.profile (`--file -`, `--at`/`--in 2s`, `--every`, labels) → journal(newId) → note old→new
      one-off overdue: journal lateOf; tail event message.schedule.id==newId → reply "sent late (HH:MM)" once

tick() ─► reminder.tick: enabled? ─ no ─> return
          zone wall clock ≥ at ∧ day ≠ state.reminders.day ?
          ─► `vb tasks <asks> --label kind=decision --label replied=yes --json` (paged)
          ─► group by ownerOf (configured agents only); tools' cards → non-tool fallback; age ≥ 1 h; prune repliedAt
          ─► per agent: sent[agent]=today (save) → serial(attempt(agent,[reminder item])) → on retryable failure keep in reminders.waiting (replaced tomorrow)
```

### Recommended structure
```
src/schedules.mjs    # Plan A: probe, reconcile, journal, repeat math, thread lines (pure helpers exported for tests)
src/reminder.mjs     # Plan B: tz helpers, query + eligibility, tick, retry, prune
test/schedules.test.mjs  test/e2e-restart.test.mjs   # A
test/reminder.test.mjs   test/e2e-reminder.test.mjs? # B
```

### Pattern 2: crash-safe remake journal (D-08)
State `state.schedules = { instance: {expiresAt}, plans: { <oldId>: { phase: 'cancel'|'create'|'done', spec, at, newId?, lateOf? } } }`. Save before each phase (`this.save()` writes atomically, `src/relay.mjs:70-78`). `spec` is the exact create arguments (text, channel/re, timing flags, labels, profile), so a replay needs nothing from the board. Replay rules at startup/next reconcile: phase `cancel` -> re-read the old schedule: still pending -> cancel again; `done`/sent -> drop the plan (it fired, never create a second); `canceled` -> go to `create`. Phase `create` -> list pending, look for a schedule with the same `by.profile`, `channel`, `re`, `text`, `labels` and `createdAt >= plan.at`; found -> record it as `newId`; not found -> create. Idempotence across relay restarts and board restarts is otherwise free: after a remake the old one is canceled (not pending) and the new one has `createdAt >= startedAt` (not remade again for the same instance), and a later board restart legitimately remakes it again. The journal is a record of the relay's own actions, not a copy of schedule contents kept for later (D-03); prune plans in `done` after a day.

### Anti-Patterns to Avoid
- **Creating before canceling.** If the old schedule was in fact armed (a missed false positive), both fire. Cancel first, verify, then create.
- **Trusting `schedule cancel`'s exit code.** It is 0 for an already-sent schedule ("s6 is already done") [RAN]; only `state:"canceled"` on a re-read proves the cancel.
- **Passing text in argv.** Use `--file -` with `input`.
- **Posting reminder failure notices through `deliver()`.** See Q4.
- **Reading the token file or parsing `vb tail` stderr** for restart detection.
- **Editing `emptyState()`, `relayBoard()`'s return object, `test/relay.test.mjs`, `test/e2e.test.mjs`** from either plan.

## Don't Hand-Roll

| Problem | Don't build | Use instead | Why |
|---------|-------------|-------------|-----|
| Time zones | offset tables, DST math | `Intl.DateTimeFormat` with `timeZone` (snippet above) | DST gap/overlap handled by comparing wall clock and a day key |
| Restart id | scraping the token file or pid | `vb whoami --json` `expiresAt` | No secrets, no private paths |
| Paging tasks | custom cursor logic | copy `waitingOn`'s loop (`src/vb.mjs:84-100`) | cursor present on the last page |
| Retrying a missed reminder | a new timer system | own `waiting[agent]` entry retried from `tick()` | same pattern as `retryPending`, no timers that start paid runs |
| Process spawn | new spawn code | `relayBoard().run` / `runVb({input})` | already has timeouts, process-group stop, env scrubbing |

## Common Pitfalls

1. **Remaking a schedule the new process already armed.** Cause: a schedule created between the restart and the probe. Avoid with `createdAt < startedAt`. Warning sign: a remake whose old schedule's `createdAt` is after the new instance start (must never happen; assert in tests).
2. **A restart while the relay is down.** Missed by tail-based detection; covered because the saved `expiresAt` is compared at relay start.
3. **Board down at probe time.** `whoami` fails; keep the flag, retry each tick. Do not treat failure as "same instance" or "changed".
4. **Quick restarts and the relay's own 3 s reconnect delay** (`src/relay.mjs:447-448`): the probe runs after the stream ended, not on a timer from the restart, so speed does not matter. A schedule due in the gap is overdue at reconcile and takes the D-07 path.
5. **`times` bookkeeping.** `times - sent` is the remaining count only if no repeats were skipped; apply the skipped-as-used rule and refuse a remake with `times' <= 0`.
6. **Profile case and unknown profiles.** `--as` takes `by.profile` verbatim; a profile not in `cfg.agents` is reported, not remade (a remake must not give any writer more than the original had, and the relay only vouches for configured agents).
7. **`re` roots that no longer exist** (`Couldn't find message #N`, rc 1): report, do not retry forever; mark the plan done.
8. **Reminder for an agent whose session is away.** `attempt()` returns `{ok:false, retry:true}`; keep one waiting entry per agent per day; do not post in card threads.
9. **`repliedAt` pruning racing a label write.** `deliver()` labels first and writes `repliedAt` after (`src/relay.mjs:240-241`); prune only cards that are absent from a complete listing taken in the same tick.
10. **e2e boards leave a token file if killed hard.** `vb serve` removes it on graceful close only (`close()` in `serveLocal` removes the file); stop with `SIGINT`, as `test/e2e.test.mjs`'s `after` does.

## Code Examples

Create call (all verified shapes), in `schedules.mjs` terms:
```js
// text on stdin, profile verbatim, json out; board.run = relayBoard(cfg).run
const args = ['schedule', s.re ?? s.channel, '--file', '-', ...timing, ...labels.flatMap(([k, v]) => ['--label', `${k}=${v}`]),
  ...(s.noSync ? ['--no-sync'] : []), '--json'];
const r = await board.run(args, { as: s.by.profile, input: s.text });
const id = JSON.parse(r.stdout).schedule.id;          // {"schedule":{"id":"s25",...},"outcome":"scheduled"}
// timing: once future ['--at', next] ; once past ['--in','2s'] ; repeating ['--every', `${every/1000}s`, '--at', newNext, ...stop]
```
Cancel and verify:
```js
await board.run(['schedule', 'cancel', old.id]);                       // as relay; rc 0 even if already sent
const now = JSON.parse((await board.run(['schedules', old.id, '--json'])).stdout).schedules[0];
if (now.state !== 'canceled') return now.state === 'pending' ? retryLater() : alreadySent();  // never create in those cases
```

## State of the Art

| Old | Current | Impact |
|-----|---------|--------|
| The original relay remade schedules from its own copy, as the creator | Remake from the board's `vb schedules --json` (D-03) | No relay-side copy; but a journal for crash safety |
| `vb serve` keeps timers across restart (assumed) | Drops them in 0.56.1 and 0.57.0 (D-01, measured) | Remake needed; draft the upstream issue |

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `expiresAt` = start + 30 d holds for the pinned 0.56.1 only; a later `@vercel/board` could change the lifetime or drop `expiresAt` | Q1 | Remake would use a wrong `startedAt`; mitigated by the fail-safe bounds check and the e2e pin. Bumping the dependency must re-run `test/e2e-restart.test.mjs` |
| A2 | Skipped repeats count as used for `times` (`times - sent - skipped`) | Q2 | A series sends a few more or fewer posts than the user expects after a long outage; policy choice to confirm with Justin |
| A3 | Hosted boards (`allowRemoteBoard`) do not report `source:"vb serve"`; the relay then skips remake | Q1 | If wrong, a hosted board would be probed against a refreshed token and could look "restarted" each time; the `source` gate prevents it only if the source differs [ASSUMED: not tested, hosted board not available] |
| A4 | `vb schedule` / `cancel` / `whoami` text and JSON shapes do not change within 0.56.1 | all | Pinned version; tests assert them |
| A5 | Non-configured profiles' lost schedules are reported, not remade | Q2 | A user may expect them remade; D-03 says agent profile, interpreted as configured agents |
| A6 | Attachment remake via `vb download` + `--attach` is worth including (feasible) rather than reporting | Q2 | Extra temp-file code; fallback is the D-06 report. Planner's call |

## Open Questions (RESOLVED)

1. **Overdue-sweep backstop.** Should the relay also remake pending schedules overdue by more than about 90 s when it has no saved instance (state file lost)? It would cover a deleted `state.json`, but needs another false-positive argument (a heavily loaded board). Recommendation: not in v1; the first probe saves the instance and remakes nothing. **RESOLVED:** left out; CONTEXT D-19 ("the first probe only records it").
2. **Where the channel-schedule note goes** (one `relay` post per channel per restart vs log only). Recommendation: one line per channel, never in the asks channel. **RESOLVED:** CONTEXT D-18; a schedule in the asks channel is never reported there (D-18's last sentence).
3. **Skipped repeats and `times`** (A2): confirm with Justin before documenting. **RESOLVED:** CONTEXT D-15 (`N - sent - skipped` runs left), settled within D-07, which Justin chose.
4. **0.57.0:** the e2e restart test should be run once against 0.57.0 before any bump; out of scope here. **RESOLVED:** deferred (CONTEXT Deferred Ideas).

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node | everything | yes | v22.23.4 (>=22.20 required) | none needed |
| `@vercel/board` / `vb serve` | e2e | yes | 0.56.1 in `node_modules` | none needed |
| Free port | e2e | yes (`test/e2e.test.mjs` picks one) | | |
| Model CLIs | never | blocked in tests by `test/setup/no-live-models.mjs` | | |

## Validation Architecture

Nyquist validation is off for this project; the test map is in Q6 and Q7. Quick commands: `node --import ./test/setup/no-live-models.mjs --test test/schedules.test.mjs`, `... test/reminder.test.mjs`; full: `npm test`. Wave 0 gaps: the four new test files only; no framework work.

## Security Domain

| ASVS | Applies | Control |
|------|---------|---------|
| V5 input validation | yes | Board text is never trusted: schedule ids and message ids are matched against `ID_RE`/`SCHEDULE_RE` before they enter argv (`src/route.mjs:27-29`); text goes by stdin; `from=` accepted only for configured agents; attachment names sanitized to a basename; profile used in `--as` must match `PROFILE_RE` (`src/config.mjs`) |
| V4 access control | yes | A remake writes only as the profile that wrote the original, only for configured agents (SCHED-04); the person's schedules are never recreated (D-06); reminders never start a tool (D-10) |
| V6 cryptography / V2 / V3 | no | The relay never reads the token file or the token |

Threat patterns: a forged `by.profile` or `from=` label (profiles are names, `docs/reference.md` Limits) is bounded by the configured-agents check; a pending schedule crafted to be remade (profile = a configured agent) gives that name nothing it did not already have (any process can write as it). A very large attachment or odd filename: cap size and sanitize before download.

## Sources

Primary (HIGH): commands run against `vb serve` 0.56.1 on a throwaway port (whoami, schedule, schedules, schedule cancel, tasks, tail, download, stop/restart; stopped by PID, folders deleted); `node_modules/@vercel/board/dist/serve-CI3kvpx_.mjs` (token minted at start, key per run, token file written and removed), `server-55vryxAl.mjs:70-80` (`localTokenFile`, `localToken`); repo files `src/relay.mjs`, `src/vb.mjs`, `src/queue.mjs`, `src/route.mjs`, `src/ping.mjs`, `src/config.mjs`, `src/guard.mjs`, `src/limits.mjs`, `bin/board-relay.mjs`, `bin/agent-board.mjs`, `test/e2e.test.mjs`, `test/relay.test.mjs`, `test/setup/no-live-models.mjs`, `package.json`, `docs/reference.md`.
Secondary/Tertiary: none used.

## Metadata

**Confidence breakdown:** board behavior HIGH (run); restart rule MEDIUM-HIGH (one derived constant, pinned by test); architecture split HIGH (file-level reading); time-of-day HIGH (run on Node 22.23.4).
**Research date:** 2026-12-02. **Valid until:** the next `@vercel/board` bump (re-run the e2e restart test).
