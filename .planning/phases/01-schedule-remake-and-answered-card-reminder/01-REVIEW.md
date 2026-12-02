---
phase: 01-schedule-remake-and-answered-card-reminder
reviewed: 2026-12-02T22:06:58Z
depth: standard
files_reviewed: 12
files_reviewed_list:
  - bin/board-relay.mjs
  - src/config.mjs
  - src/ping.mjs
  - src/relay.mjs
  - src/reminder.mjs
  - src/schedules.mjs
  - test/check-reminder.test.mjs
  - test/e2e-reminder.test.mjs
  - test/e2e-restart.test.mjs
  - test/phase1-coexist.test.mjs
  - test/reminder.test.mjs
  - test/schedules.test.mjs
findings:
  critical: 3
  warning: 5
  info: 6
  total: 14
  necessity: 0
status: issues_found
---

# Phase 1: Code Review Report

**Reviewed:** 2026-12-02T22:06:58Z
**Depth:** standard
**Files Reviewed:** 12
**Status:** issues_found

## Summary

This review covers the changes since `75158cf`: the schedule remake (`src/schedules.mjs`), the answered-card reminder (`src/reminder.mjs`), their hooks in `src/relay.mjs`, the config and `check` additions, the reminder ping text, and the six new test files. Each claim about `@vercel/board` 0.56.1 was checked against `node_modules/@vercel/board/dist`. CR-01 and CR-02 were reproduced with `node`. `npm test` passes (241 tests). The diff contains no home paths, user names or session ids.

These parts were checked and hold: the restart signal (`vb whoami` asks the server for `expiresAt`; see `case "whoami"` in `main-*.mjs`), the order of journaling before acting, the re-read after a cancel, the reminder's tool gate, and its day key. The defects sit in the remake's edge cases:
- A repeating schedule with both `--times` and `--until` is remade without its `until` and keeps sending past its end. This breaks the 01-01 must_have "`--until` is kept".
- A channel schedule in a nested channel (`www/production`) is canceled, then dropped with only a log line.
- The relay treats any cancel as its own, so it can remake a schedule its owner canceled.

Two candidate findings were tested and dropped. An attachment id that starts with `-` reaches `vb download` as an id, not a flag (tested against a dead port; the error is the same as for a normal id). Control characters in labels can't reach a schedule, since `ScheduleBody` validates with `NewLabels`, so the label mismatch is Info (IN-06).

The fake board in `test/schedules.test.mjs` hides two real behaviors. Its cancel writes no `canceled.by` record, and it refuses any `--at` at or before now, while the real board accepts up to 60 s in the past. No test sets both `times` and `until`.

## Critical Issues

### CR-01: A schedule with both `times` and `until` is remade without `until` and sends past its end

**File:** `src/schedules.mjs:73`
**Issue:** `stop` passes `--times` when `rec.times != null` and leaves `--until` out. The board stores both and stops at whichever comes first: `case "schedule"` in `main-*.mjs` passes `until`/`for` and `times` together, and `nextSend()` in `local-*.mjs` checks both. Reproduced: `remakeTiming({next:'2026-12-02T09:30:00Z', every:3600000, times:10, sent:2, until:'2026-12-02T12:30:00Z'}, 10:00Z)` returns `--every 3600s --at 2026-12-02T10:30:00.000Z --times 7`. The remade schedule sends hourly until 16:30, which is four sends past the 12:30 stop. `--for` also stores an `until`, so `--for 3h --times 10` takes the same path. The original would not have made those sends. The `until` check at line 72 tests only `newNext`, not the remaining run count. The 01-01 plan's must_haves say "`--until` is kept".
**Fix:**
```js
const stop = [
  ...(rec.times != null ? ['--times', String(remaining)] : []),
  ...(rec.until != null ? ['--until', rec.until] : []),
];
```
Add a unit test with both set.

### CR-02: A channel schedule in a nested channel is canceled, then dropped with only a log line

**File:** `src/schedules.mjs:28`, `:339-342`, `:437`
**Issue:** `CHANNEL_RE` (`/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/`) refuses `/`, but board channels are paths: `ChannelPath` in `schemas-*.mjs` is `^seg(?:/seg)*$`, for example `www/production`. Reproduced: `CHANNEL_RE.test('www/production')` returns `false`. `cancelPhase()` does not check the channel, so it cancels an agent's channel schedule (no `re`) in a nested channel and verifies the cancel. `createPhase()` then refuses the channel at line 339 and finishes the plan as `unusable`. The schedule has left the board's pending list, and the only trace is a log line: no thread line, no channel line, no note to the fallback. A lost schedule of the person's or of an unknown profile in such a channel gets no D-06/D-18 report either; line 437 logs "not reported".
**Fix:** Use the board's own rule, and check it before any write:
```js
const SEG = '[a-z0-9][a-z0-9_-]*';
const CHANNEL_RE = new RegExp(`^${SEG}(?:/${SEG})*$`);
```
Move the `old.re == null && !CHANNEL_RE.test(...)` check into `cancelPhase()` ahead of the cancel (or into `reconcile()`), so the relay reports an unusable schedule and leaves it uncanceled.

### CR-03: A cancel by anyone is taken as the relay's own, so an owner-canceled schedule can be remade

**File:** `src/schedules.mjs:259-288`, `:319-338`
**Issue:** `cancelPhase()` reads the record at line 259, then reads the thread (`:265-275`), downloads the attachments (`:276`, up to 50 MB), saves `plan.next` from that earlier read (`:283`) and runs `schedule cancel` (`:284`). If the agent or the person cancels the schedule anywhere in that span, the relay's cancel changes nothing, the re-read at `:285` finds `canceled`, and the relay creates a new copy of a schedule its owner meant to stop. No crash is needed. A crash or a failed re-read widens the window: on the next pass, line 263 treats any `canceled` record as the relay's own and moves to `create`. The 01-01 prohibition "MUST NOT send a schedule twice" assumes the relay made the cancel. When the owner cancels before `plan.next` is saved, `rec.next` is `null`, `remakeTiming()` returns `{none: 'ended'}`, and the relay posts "its remaining sends fell while the board was down", which is wrong. No test covers this: the fake board's cancel at `test/schedules.test.mjs:57-61` records no `canceled.by`.
**Fix:** On the live path, run the cancel with `--json` and go to `create` only when it prints `outcome: "canceled"` (`main-*.mjs` prints `canceled` or `unchanged`). On replay, check who canceled: the board records `canceled.by` (`foldSchedules` in `local-*.mjs`), shown through `authorView` as `{actor, principal, profile}`:
```js
const byRelay = (rec) => rec.canceled?.by?.profile === relay.cfg.relay;
if (rec.state === 'canceled' && !byRelay(rec)) { finish(relay, plan, 'canceled-by-owner'); return true; }
```
Apply the same check at line 263 and in `createPhase()` before the create. Add tests where `canceled.by.profile` is the agent's.

## Warnings

### WR-01: Plans that end after the cancel are only logged, and the schedule disappears

**File:** `src/schedules.mjs:326-329`, `:339-342`, `:353-358`, `:366-373`, `:267-272`
**Issue:** Each of these runs after the original was canceled and ends with only `relay.note()`, so nobody in the thread is told, unlike the D-06/D-18 reports:
- `unconfigured`: the agent was removed from the config between the cancel and the create.
- `unusable`: see CR-02.
- `failed`: 5 refused creates, about 15 s at `RETRY_MS`.

An `attachment` report reached from `createPhase()` (line 353, after a relay restart dropped the process-local files) also comes after the cancel. The 01-01 must_have says a schedule whose download fails "is not canceled". `plan.tries` is one counter shared by the thread-read retries in `cancelPhase()` (it gives up at 3), the create retries (5) and `reportStep()` (3). A plan that spent 2 tries on thread reads gets 3 create tries, and a report reached after failed creates can give up on its first failure. Three failed thread reads in a row (9 s while the board flaps after a restart) mark the thread `gone` for good (line 267).
**Fix:** Send these endings through `reportStep()` with a matching `why`, and add a `lostLine` case for each, so the thread or channel gets a line. Keep one counter per phase (`plan.cancelTries`, `plan.createTries`, `plan.reportTries`). Count only a successful read that lacks the root as "gone", not a failed `readThread`.

### WR-02: Remade attachments are renamed, and two files can collide

**File:** `src/schedules.mjs:302-303`
**Issue:** `vb schedule --attach` names an upload by the path's basename (`attachments()` in `main-*.mjs`: `name: basename(path)`). The path is `${i}-${safe}` with only a leading `0-` stripped, so every attachment after the first is posted as `1-name`, `2-name`, and so on. Spaces and non-ASCII characters in a name become `_`. Names can also collide: a first file named `1-a.txt` (`0-1-a.txt`, stripped to `1-a.txt`) and a second named `a.txt` (`1-a.txt`) map to the same path, so the second download overwrites the first and one file is attached twice. D-04 requires the remake to be the same schedule.
**Fix:** Give each file its own subfolder and keep its basename, `path.join(dir, String(i), safe)` (after `mkdirSync`), so the attached name stays the same and paths can't collide.

### WR-03: Downloaded attachment copies are left in the temp folder on several paths

**File:** `src/schedules.mjs:322`, `:327-328`, `:340-341`
**Issue:** `cancelPhase()` can fill `attachmentsOf()`'s cache. When `createPhase()` then finishes as `missing`, `unconfigured` or `unusable`, it does not call `dropFiles()`. The copies (up to 50 MB of someone's files) stay in `os.tmpdir()/br-sched-*` and are never removed, because `sched(relay).files` lives only in the process. A relay crash after a download leaves them the same way. Threat T-01-06 in `01-01-PLAN.md` says the folder is "removed in finally".
**Fix:** Call `dropFiles(relay, id)` inside `finish()`, or in `advance()` whenever a plan reaches `done`. At startup, remove stale `br-sched-*` folders.

### WR-04: The remake checks the profile name only, not the principal that made the schedule

**File:** `src/schedules.mjs:196-201`, `:325-326`, `:364`
**Issue:** D-03 says "a remade schedule gives no writer more than the original did". Each schedule record carries the creator's principal (`by.principal`), and the board keeps the creator's `x-board-can` access with it (the `CAN_MAX` comment in `schemas-*.mjs`; `as: { principal: storedPrincipal(...) }` in `local-*.mjs`). The relay compares neither. It remakes any schedule whose `by.profile` names a configured agent, using its own token with `--as profile`. A schedule made under that profile name by a different or narrowed principal is remade with the relay's access and becomes the local agent's scheduled post, which `routeSchedule()` then pings that agent about.
**Fix:** Remake only when `rec.by.principal` equals the relay's own principal; `vb whoami --json` returns `principal`, so read it once. Report the rest as `unknown` (D-16).

### WR-05: The asks-channel report reaches the fallback as a "ping was not delivered" message

**File:** `src/schedules.mjs:429-431`; `src/relay.mjs:336-339`
**Issue:** `tell()` reuses `tellFallback()`. The item it passes has `who: 'relay'` and `kind: 'schedule'`, so `whose` becomes "There is task news for", and the fallback reads "There is task news for \`<owner>\` on the board and the ping was not delivered: schedule s4 … was lost …". For the person's own schedule, the person's name appears in backticks as if it were an agent's. No ping failed. For a channel schedule, `threads` is `[cfg.asks]`, which prints `Threads: #decisions` and `Read: … read decisions`, treating the channel as a thread. The fallback agent is told something that did not happen.
**Fix:** Give `tellFallback()` a notice mode (or write a small sibling) that sends the `asksWhy()` text unchanged, with a `Read:` line only when there is a thread id.

## Info

### IN-01: An explicit `"timeZone": null` is refused, though null is the default

**File:** `src/config.mjs:190`
**Issue:** `REMINDERS.answeredCards.timeZone` defaults to `null` (the machine's zone), but `canonicalZone(null)` returns null and the loop fails with "must be a time zone name". A config that copies the defaults' shape won't load. The docs say to leave the key out.
**Fix:** `if (k === 'timeZone' && v !== null && !canonicalZone(v)) fail(...)`, and store `v === null ? null : canonicalZone(v)`.

### IN-02: The reminder can start a headless run for an agent not marked `tool`

**File:** `src/reminder.mjs:74-77`
**Issue:** `eligible()` checks only `entry.tool`, the same gate as `routeSchedule()`, but the config accepts a `resume` or `webhook` wake without `"tool": true`. For such an agent the reminder resumes a session or calls a webhook on a timer. When the resumed turn doesn't reply, `checkWakes()` posts "I resumed … and it ended without replying here" in the card's thread (`src/wake/resume.mjs:154`), which conflicts with the 01-02 prohibition "no failure notice is posted into a card's thread". This needs a config the recipes don't produce, so it is Info.
**Fix:** Refuse `resume` and `webhook` wakes without `tool: true` in `src/config.mjs`, or exclude those wake types in `eligible()`.

### IN-03: The reminder's close command names only the first card

**File:** `src/ping.mjs:111-113`
**Issue:** The ping lists every card but gives `tasks claim`/`complete` and `ask --replace` for `cards[0]` only. An agent can read that as only the first card needing to be closed.
**Fix:** Write the commands with `<card>` as a placeholder, or give one line per card.

### IN-04: Over 1000 answered, open cards stop the reminder

**File:** `src/reminder.mjs:58-70`
**Issue:** `answeredCards()` reads at most 20 pages of 50 tasks, then returns `{ok: false}`. The check logs "could not list" and tries again every minute, sending nothing and pruning nothing.
**Fix:** Pass `--limit 200` and raise the page cap, or let a capped listing drive the sends while skipping the prune.

### IN-05: `onSent()` reads the schedule id only from `message.schedule`

**File:** `src/schedules.mjs:136`
**Issue:** `routeSchedule()` (`src/route.mjs:180`) also accepts `event.payload.schedule`; `onSent()` does not. If an event carries the id only there, the "sent late" line is never posted and the plan waits out `LATE_KEEP_MS`. The e2e test passes on 0.56.1, so this is a mismatch between the two readers, not a failure seen today.
**Fix:** `const sid = (msg.schedule ?? ev.payload?.schedule)?.id;`

### IN-06: The twin search compares unfiltered labels with the filtered labels the create sends

**File:** `src/schedules.mjs:347-350`, `:359-361`
**Issue:** The create drops labels whose key fails `LABEL_KEY_RE` or whose value holds `\r`/`\n`, but `twin` compares against the original, unfiltered `old.labels`. If a label were dropped, a crash between the create and saving `plan.newId` would find no twin on replay and create a second copy. On 0.56.1 this can't happen, because `ScheduleBody` (`errors-*.mjs`) validates labels with `NewLabels`, which refuses control characters at creation. The filter and the comparison should still agree.
**Fix:** Build the filtered label map once and use it for both the create and the twin comparison. Filter with the board's rule (`/\p{Cc}/u`), or report a schedule whose labels can't be copied instead of remaking it.

---

_Reviewed: 2026-12-02T22:06:58Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
