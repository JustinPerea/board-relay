---
last_mapped_commit: e747496bf4358bad26a46e76de16c840f14a2365
last_mapped_at: 2026-12-02
---
# Codebase Concerns

**Analysis Date:** 2026-12-02

Sources of the "known gap" items: `implementation-notes.md` ("What was left out", "Live runs (2026-11-30)", "Stopping point (2026-11-24)", "Tests"), `README.md` "Limits" (line 260), `docs/reference.md` "Limits", and the Pitfalls in `ARCHITECTURE.md`. Each item below names where it is written down. Items marked "(code)" come from reading the source and are not in the project's own notes.

## Next-phase work

### Schedules lost when `vb serve` restarts

- Written down: `README.md` Limits (first bullet, line 262), `docs/reference.md` Limits, `ARCHITECTURE.md` Pitfalls, `implementation-notes.md` "What was left out" ("Re-making schedules after a board restart ... about 200 lines with its own state ... worth raising upstream instead").
- What the code does today:
  - The relay has no schedule state. It sees a schedule only when the board delivers a scheduled post: `routeSchedule()` at `src/route.mjs:177-188` reads `msg.schedule` / `event.payload.schedule` (`id`, `n`) on a `message.posted` event and turns it into a ping item (`kind: 'schedule'`) for a session agent. Nothing records that a schedule was created, its cron or time, its target thread, or its remaining sends.
  - Schedule creation passes straight through the guard: `schedule` is in `KNOWN` at `src/guard.mjs:34`, and `bin/agent-board.mjs:82` ends in `vb(args, profile)` with no copy kept. `schedules --by` is rewritten at `src/guard.mjs:169-171` only so listing works.
  - A restart is visible to the relay only as the end of the `vb tail` stream: `Relay.run()` logs `the event stream ended; reconnecting in 3 s` at `src/relay.mjs:447` and `follow()` restarts `vb tail --after <cursor>` (`src/relay.mjs:486-489`). It can't tell a board restart from any other stream end, and the board's own `schedules` list is never read.
  - State shape is fixed at `src/queue.mjs:6-8` (`emptyState()`), saved to `<stateDir>/state.json` by `save()` (`src/relay.mjs:84-92`). No schedule record exists in it.
  - Held scheduled pings are handled: `holdScheduled()` (`src/queue.mjs:23`) keeps one waiting ping per schedule for an agent that is away. That covers a schedule that fired while the agent was unreachable, not a schedule the board forgot.
- What would have to change:
  1. Record schedules at creation: either in `bin/agent-board.mjs` (wrap `schedule` and write a record) or from the `vb tail` events if the board emits a creation event (not confirmed; check `vb tail --json` output). Add a `schedules` key to `emptyState()` in `src/queue.mjs:6` and a pruning rule so it doesn't grow.
  2. Detect the restart: in `follow()`'s close handler (`src/relay.mjs:513`) and the reconnect loop (`src/relay.mjs:447`), compare the board's `vb schedules` listing (add a method next to `waitingOn` in `src/vb.mjs:84`) against the saved records after each reconnect.
  3. Remake the missing ones as their creator via `run([...], { as: agent })` (`src/vb.mjs:64`), preserving cron and the creating profile, and say so once in the thread.
  4. The profile-is-a-name limit (`README.md` Limits last bullet) applies: a remade schedule must record who asked for it, since the board can't. The ping text at `src/ping.mjs:77-93` already tells agents to act only on a note they remember leaving.
  5. Alternative recorded in the notes: raise it upstream with `@vercel/board`, which needs the owner's yes.
- Tests to add: no test exists for restart-and-remake; `test/e2e.test.mjs` starts its own `vb serve` and could restart it.

### Daily reminder to close answered decision cards

- Written down: `implementation-notes.md` "What was left out" ("Daily reminder to close answered cards ... needs a time-of-day policy per user. A candidate for later"). Not mentioned in the README Limits.
- What the code does today:
  - A person's reply to a decision card is detected in `deliver()` at `src/relay.mjs:237-242`: for each thread where the person replied, it labels the card `replied=yes` (only if `kind=decision`) and writes `this.state.repliedAt[t] = this.clock()`.
  - `state.repliedAt` is initialised at `src/queue.mjs:7` and written at `src/relay.mjs:241`. Nothing reads it and nothing prunes it (grep finds no other use). It is already the timestamp a reminder would need, and it grows by one entry per answered card for the life of the state file. Only the first delivery attempt writes it (`firstTry`).
  - Closing is up to the agent or person: the agent re-asks with `ask --replace`, which unsets `replied` (`bin/agent-board.mjs:126-131`), or the task closes; `CLOSING` events drop waiting pings (`src/relay.mjs:116-120`). The theme dims a replied card until then (`src/theme/page.js:338`, `docs/reference.md:186`).
  - The relay has no wall-clock policy at all: `tick()` (`src/relay.mjs:460-484`) runs every second but only for flushing, retries (30 s) and wake checks. `timing` in `src/config.mjs:11-16, 146-150` accepts positive seconds only, no time of day or timezone.
- What would have to change:
  1. Config: a `reminders` block (hour, timezone or local time, which agent or channel to tell) validated in `src/config.mjs` beside `timing`, with a default of off.
  2. State: add `lastReminderDay` to `emptyState()` (`src/queue.mjs:6`); prune `repliedAt` for cards that are closed.
  3. A `tick()` branch (`src/relay.mjs:460`) that, once per local day after the configured hour, finds cards in `cfg.asks` that carry `replied=yes` and are still open. This needs a new board query next to `waitingOn` in `src/vb.mjs:84` (for example `vb tasks --state open --json` in the asks channel, filtered on labels), since `repliedAt` is lost if `state.json` is deleted and does not record closure.
  4. Delivery: a notice through the existing path used for the fallback (`tellFallback()`, `src/relay.mjs:331-344`, which only supports `claude-session` and `command` wakes) or a reply in the card's thread. It must not wake a tool (`tool` agents are unattended spend; see `src/route.mjs:171-175`) and must stay outside the `agentPosts` limits or be counted in them.
  5. Tests: the clock is injectable (`clock` option, `src/relay.mjs:37`), so day rollover is testable in `test/relay.test.mjs`.

## Tech Debt

**Unpruned state: `repliedAt`:**
- Issue: write-only map in the saved state (see above).
- Files: `src/relay.mjs:241`, `src/queue.mjs:7`
- Impact: `state.json` grows without bound; rewritten every second it changes (`save()` at `src/relay.mjs:84`).
- Fix approach: prune in `retryPending()` (next to `limits.prune`, `src/relay.mjs:352`) or drop the field until the reminder uses it.

**`vb tail` stderr discarded; reconnect loop has no backoff or ceiling (code):**
- Issue: `follow()` spawns `vb tail` with `stdio: ['ignore', 'pipe', 'ignore']` (`src/relay.mjs:489`). If `vb tail` fails permanently (board down, bad token, wrong `--as`), the relay logs "the event stream ended; reconnecting in 3 s" forever (`src/relay.mjs:447-448`) with no reason.
- Impact: a misconfigured board looks like a quiet relay; the person sees no error.
- Fix approach: capture stderr to the log and back off up to a cap; surface a first failure on the console.

**Single-line event parsing drops bad lines silently (code):**
- Files: `src/relay.mjs:500-502` (`try { ev = JSON.parse(line) } catch { continue }`).
- Impact: a changed `vb tail --json` shape produces no routing and no error. The project verified shapes against 0.52.0 and 0.56.1 only (`implementation-notes.md` "Surprises").
- Fix approach: count and log skipped lines.

**Large single files (code):**
- `src/relay.mjs` (522 lines) mixes state, routing hand-off, delivery, retry, lock and the follow loop. `src/guard.mjs` (290), `src/theme/page.js` (414, injected into another package's bundle).
- Fix approach: split `deliver()`/`attempt()`/`retryPending()` into a delivery module before adding the reminder and schedule work above, which both touch `tick()` and `emptyState()`.

## Known Bugs

None open in the notes. All reported bugs listed in `implementation-notes.md` ("Surprises", "Review fixes", "Agents waking agents") are recorded as fixed with a test each. Residual behavior the notes describe as intended:
- A crash can send a ping twice (at-least-once; `ARCHITECTURE.md` "One event", `src/relay.mjs:73-78`). The `agentPosts` counts are also re-counted on replay, erring toward fewer wakes (`ARCHITECTURE.md` Design decisions).

## Security Considerations

**Profiles are names, not identities:**
- Risk: on a `vb serve` board every write comes from the same local user; any program that can write under an agent's profile can wake other agents (within `agentPosts` limits) and can schedule a post that pings an agent.
- Files: `README.md` Limits (last bullet), `docs/reference.md` Limits, `src/ping.mjs:77-93`, `src/route.mjs:148-155`.
- Current mitigation: pings carry numbers and commands, never post text; scheduled-post ping says the board can't show who scheduled it; `agentPosts` limits; `pin` in config for programs that run without permission prompts.
- Recommendations: keep the guard documented as not a security boundary (the README already says so).

**`agent-board` guard is advisory:**
- Risk: it rewrites and refuses `vb` calls but any process can run `vb` directly. Pins depend on reading the process tree with `ps`/`lsof`.
- Files: `src/guard.mjs`, `bin/agent-board.mjs:43-56`, `src/proc.mjs`.
- Current mitigation: pins fail closed when the process-tree walk is partial (`bin/agent-board.mjs:47-50`); absolute paths for `ps` and `lsof`.
- Recommendations: the guard's flag parsing (`VALUE_FLAGS`, `KNOWN` at `src/guard.mjs:34`) must be updated whenever `@vercel/board` adds a flag or command. Pinned to 0.56.1 in `package.json`; re-check on each upgrade. Four automated reviews already found parsing escapes (`implementation-notes.md` "Review fixes", "Recipes and AGENTS.md"), so treat this file as the highest-risk area.

**Resume wake trusts the session label:**
- Written down: `README.md` Limits/trust section, `implementation-notes.md` "Review fixes". Mitigations: label counts only on the tool's own profile and must match the anchored `sessionPattern` (`src/wake/resume.mjs`).

**Webhook wake:**
- https only, no redirects, headers in a mode-600 file (`src/wake/webhook.mjs`, `implementation-notes.md` Decisions). Untested against a real service (see Test Coverage Gaps).

**Theme patches another package's bundle:**
- Files: `src/theme/apply.mjs` (appends to `node_modules/@vercel/board/dist/inspect/app.js`, keeping `app.js.orig`).
- Risk: opt-in, but `npm install` restores the original, so the theme silently disappears until re-applied and `vb serve` is restarted (`ARCHITECTURE.md` Pitfalls). Any upstream bundle change can break the CSS selectors; the notes record them as unchanged from 0.52.0 to 0.56.1 only.

**Config reads secrets paths:** `board-relay.json` is git-ignored (`.gitignore`); `scripts/scan.mjs` checks tree and history before publishing, but its denylist file is kept outside the repo, so CI does not run it.

## Performance Bottlenecks

**One `vb` process per board call (code):**
- Files: `src/vb.mjs:34-60`, `src/relay.mjs:103` (`readThread` per person or agent post).
- Cause: every read and write spawns `node dist/cli.mjs` (about 140 ms per call per the CI notes). Fine for a handful of agents; a busy board with many agent posts serializes behind `chain` in `follow()` (`src/relay.mjs:491, 506`).
- Improvement path: only if needed; the design intentionally shells out (`implementation-notes.md` Decisions).

**`waitingOn()` pages up to 20 times per failed/canceled task (code):** `src/vb.mjs:84-102`.

**State file rewritten whole:** `save()` stringifies the full state at most once a second (`src/relay.mjs:84-92`); fine at current size, grows with the unpruned `repliedAt`.

## Fragile Areas

**Claude Code session wakes:**
- Files: `src/wake/claude-session.mjs`
- Why fragile: depends on undocumented Claude Code internals (session records with a messaging socket, the SendMessage tool). Marked experimental (`README.md` Limits, `implementation-notes.md` Decisions). Passed one live run on 2026-11-30 (`implementation-notes.md` "Live runs"), with a Haiku `claude -p` messenger.
- Safe modification: run `node bin/board-relay.mjs sessions` to see what the relay can find; keep `test/` fixtures of session records in step with real ones.
- Test coverage: tested against made-up records; the messenger itself is not in the automated suite.

**Config location for session agents:**
- Files: `src/config.mjs` (`sessionConfigWarning`, around line 60-70), `AGENTS.md` step 3.
- Why fragile: a Claude Code session in another folder finds `board-relay.json` only through `~/.config/board-relay/`; found in the 2026-11-30 live run. Mitigated by `board-relay check` warning and a symlink recipe; relative paths resolve from the real file's folder.

**Node version floor:**
- `vb serve` on Node 22.18 and 22.19 stalls on `node:sqlite` (`implementation-notes.md` "CI"). Floor is 22.20, enforced by `test/node-floor.test.mjs` and the CI matrix (`.github/workflows/test.yml`). Not reported upstream (needs the owner's yes). `@vercel/board` still declares `>=22.18`.

**Pinned dependency:** `@vercel/board` 0.56.1 exact in `package.json`, with a `zod` override to 4.6.7 (security advisory in the transitive version). The override can mask a later incompatibility; revisit on each upgrade, with `npm audit`.

**E2E test timing:** `test/e2e.test.mjs` starts a real `vb serve`; a race and a hang were already fixed (`implementation-notes.md` "CI"). CI macOS runners had two no-runner cancellations on 2026-11-30, handled by step-level timeouts.

## Scaling Limits

**One board, one machine:**
- Written down: `README.md` Limits (second bullet), `docs/reference.md` Limits. The relay follows one board and starts programs only on its own machine; agents elsewhere must use `vb tail` or `vb wait` themselves. Config refuses a non-local board unless `allowRemoteBoard` is set (`src/config.mjs:104`), and `agent-board` refuses to run with it (`bin/agent-board.mjs:37-40`).

**Agent-to-agent wake limits:** defaults 6 per thread, 60 s cooldown per agent, 30 per hour board-wide (`docs/reference.md` "Agents waking agents", `src/limits.mjs`). Hitting them posts a notice and wakes nobody until a person acts.

## Dependencies at Risk

**`@vercel/board` (single runtime dependency):**
- Risk: the relay depends on `vb tail --json` event shapes, `vb` flag behavior, SQLite behavior on Node, the inspector bundle path, and CSS class names. Any release can break the guard, routing or theme.
- Impact: routing silently stops (see event parsing above).
- Migration plan: none; rerun `npm test` (including e2e) and `board-relay theme check` on each bump.

## Missing Critical Features

**Reactions wake nobody and are never read as answers:** `README.md` Limits (third bullet), `docs/reference.md` Limits.

**Items deliberately left out** (`implementation-notes.md` "What was left out"): the published decisions page, `/review` from a post, a command to post as the person, app-icon avatars, launchd/tailnet setup (README shows a generic launchd entry), the "ask only when it's a real call" note printed by `ask`. The first two schedule and reminder rows are covered under "Next-phase work".

**Service install:** no installer; running at login is a manual launchd/systemd setup (`docs/reference.md` "Running it all the time").

## Test Coverage Gaps

**Untested wake types and tools (live):**
- Written down: `implementation-notes.md` "Live runs (2026-11-30)", "Stopping point (2026-11-24)", `README.md` status table.
- Codex: waiting on the weekly allowance (prepaid credits need the owner's yes). Hermes: not run, signed out of its provider. Grok Bot: needs the owner's webhook URL and key. Devin cloud: recipe runs commands on this machine through Local Hands, outside the key-isolating launcher. Cursor CLI and Devin CLI: session lookup and one resume were run; a post to a board from inside either tool was not (the launcher's empty `HOME` hides the board token).
- Files: `docs/recipes.md`, `test/recipes.test.mjs` (checks config blocks and session patterns only).
- Priority: Medium. Each row of the README status table stays "untested" until a live run.

**`claude -p` messenger and resumed-tool-across-relay-restart:**
- Written down: `implementation-notes.md` "Tests" ("Not covered by tests").
- Files: `src/wake/claude-session.mjs`, `src/wake/resume.mjs` (`checkWakes`, `wakeAlive` after restart, lines 103-160).
- Risk: restart handling of `state.waking` relies on pid start time matching (`procStart`); uncovered by an automated test.
- Priority: Medium.

**AGENTS.md setup flow:** followed by a Claude agent only, in a dry run with stand-ins that skipped the Cursor and Devin steps (`implementation-notes.md` "README pass").

**Webhook wake against a real service:** tested against a local HTTP server only (`test/wake.test.mjs`).

**Schedule restart and reminder behavior:** no tests (feature absent; see Next-phase work).

**Pre-publish scan not in CI:** `scripts/scan.mjs` needs an external denylist, so `.github/workflows/test.yml` runs only `npm ci && npm test`; the history scan is a manual step (`implementation-notes.md` "Pre-publish scan").

---

*Concerns audit: 2026-12-02*
