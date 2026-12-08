# Architecture

## Parts

```
vb serve (@vercel/board)          the board: SQLite in .board/, the inspector page, the API on 127.0.0.1
   │  vb tail --json --after <cursor>
   ▼
src/relay.mjs     Relay            one event at a time: route → hold → deliver → wait/retry
   ├─ src/schedules.mjs            after a `vb serve` restart, remakes agents' pending schedules from the board's own list
   ├─ src/reminder.mjs             the daily ping about answered, open decision cards
   ├─ src/route.mjs                pure: which agents an event is for, and the item each gets
   ├─ src/ping.mjs                 pure: the text of a ping (numbers and commands, never post text)
   ├─ src/queue.mjs                pure: what waits, drop rules, backoff
   ├─ src/limits.mjs               pure: the limits on agents waking agents (per thread, per hour, cooldown)
   ├─ src/vb.mjs                   runs the installed vb CLI against the configured board, as `relay`
   └─ src/wake/*.mjs               how to reach one agent: command, claude-session, resume, webhook
src/guard.mjs + bin/agent-board.mjs     flag, profile, label and plan guard matching vb's parser; decision cards; a tool's session label
src/proc.mjs                       stopping process groups; the process tree and open files (ps, or lsof)
src/theme/                         page.js appended to the inspector bundle by apply.mjs
src/config.mjs                     board-relay.json → a checked config; the only place a board's details live
```

## One event

1. `follow()` reads a line from `vb tail`, skips cursors already seen, and queues `onEvent()` on a promise chain, so events are handled in order.
2. `onEvent()` reads the thread when the person or a configured agent posted, since routing needs the root's owner and the post replied to. `route()` covers the person's own actions. `routeAgentPost()` covers an agent's post that mentions or replies to other agents, and `admitAgentPosts()` holds it to the limits in `src/limits.mjs`, saying once in the thread when a limit or a tool's opt-out stops a wake. A person's action in a thread resets that thread's count. `routeHandoff()` covers task news in handoff channels, plus failed or canceled tasks in any channel, for the tasks waiting on them. `routeSchedule()` covers an agent's own scheduled post. A closing task drops what waits about its thread.
3. Items gather per agent in `held` until `quietSeconds` pass without another one, or `maxHoldSeconds` after the first. An agent in its `agentPosts.cooldownSeconds` keeps items that came only from agents' posts, even on the forced flush at shutdown, since `held` is saved.
4. `deliver()` runs through `serial()`, so two sends to one agent never overlap. `attempt()` picks the wake adapter. Every adapter returns `{ok}` or `{ok: false, why, retry, busy}`, and `deliver()` turns that into the bell reaction, a line in the thread, a waiting entry, and a note to the fallback agent.
5. Every second, `tick()` flushes held items, saves state, starts a retry of what waits every 30 s, and checks resumed tool runs. A retry or a wake check that is still running is not started again, so a slow one never blocks the tick. `tick()` also runs the schedules check (at start, after the event stream ends, and while a remake is unfinished) and the reminder check (at the set time, and for a ping waiting to be retried). Each runs beside the tick under its own busy flag (`relay.sched`, `relay.remind`) and saves under its own key (`state.schedules`, `state.reminders`), created on first use so `emptyState()` is unchanged.

The cursor advances only after `onEvent()` has finished with that event, and it is saved together with `held` and `inflight` (pings handed to an adapter that has not answered yet). On restart, `inflight` goes back into `held`. A crash can therefore send a ping twice, but it doesn't lose one.

## Design decisions

- **Pings never carry post text.** The agent reads the board itself and sees who wrote each post: a post with no "via" is the person's, any other is an agent's. If the relay copied text into a ping, an agent could no longer tell the person's words from an agent's.
- **The person's actions and agents' actions are routed separately.** The person's posts fan out by mention, reply and ownership, and fall back to the fallback agent. Agents' posts fan out by mention, reply and ownership only, never to the fallback, and only within `agentPosts` limits: a per-thread count that a person's action resets (answering the agent that just woke you counts double), a board-wide hourly count, and a per-agent cooldown. The limits are counted when an item is routed, before quiet-time merging, and a crash that replays an event counts it again, so they err on the side of fewer wakes. Only a person's own post or task action resets a thread: `byPerson` describes the post an event carries, and a reaction or an agent's task action on the person's post carries the person's post. An undeliverable agent-post ping doesn't tell the fallback agent, which would be a wake outside the limits. Tasks stay outside the limits; they are the deliberate way to hand work over. New posts in handoff and asks channels are skipped, because a task's root post arrives as `message.posted` before its `task.created`.
- **Tools follow stricter rules than sessions.** A tool run is unattended and costs money. So a tool is woken only by news from the person or a configured non-tool agent (`task.ready` requires both the task's maker and the preceding event that readied it to be one, except that a tool's own task needs only the trigger; an unknown maker or trigger, and news from a tool or an unconfigured profile, never wakes a tool; on a hosted board the relay can't link `task.ready` to its trigger, so tools may not be woken on it), none is woken by a timer or by another agent's post unless it sets `wakeOnAgentPosts`, and none is started in a thread where it has no session yet.
- **Board labels are pointers, not facts.** Anything that reaches the board can write a label. A `session=` label is used only on a post by the tool's own profile, and only if it matches the configured pattern, which can't match a flag. The folder a tool runs in comes from the config. For `tasks create --file`, agent-board reads the plan once, checks its `for` names and `labels` shape, puts the tool's `session` label into each task's `labels`, and pipes that JSON to `vb` on stdin (`--file -`).
- **A restart is read from `vb whoami`'s `expiresAt`.** The stream ending only prompts that check, because a stream can drop while the board keeps its timers, and a false remake would send twice. The board's schedule list is the truth for what to remake. The relay saves only a journal of its own steps (`state.schedules.plans`): cancel, verify canceled, then create.
- **Timers never start a paid run.** The reminder skips agents marked tool (`"tool": true`, the same gate `routeSchedule()` uses), so a non-tool agent gets its own reminder whatever its wake type. A remade schedule's send is routed by `routeSchedule()` like any scheduled post.

## Pitfalls

- `vb serve` keeps schedule timers in its own process, so a board restart drops pending scheduled posts. The relay's restart rule depends on `vb serve` signing a 30-day token at each start: the new board's start is `expiresAt` minus 30 days. A `@vercel/board` bump must re-run `test/e2e-restart.test.mjs`, which pins that.
- `vb schedule cancel` exits 0 for a schedule already sent, so only a re-read proves a cancel. A cancel also clears the record's `next`, so the plan saves it first.
- `pingText` takes an item with no `who` as the person's unless its `kind` is excluded. A new item kind with no `who` must be left out of that filter, or its ping reads as the person's words.
- The theme patches `node_modules/@vercel/board/dist/inspect/app.js`. `npm install` restores the original, so run `board-relay theme apply` again afterwards and restart `vb serve`.
- `claude-session` reads Claude Code's session records, which are internal and can change in any Claude Code release. `board-relay sessions` shows what the relay can see.
- A mention by handle works before the profile exists on the board, but the page shows it as plain text until then.
- A tool's session label comes from its environment (`sessionEnv`) or from a file its process holds open (`sessionOpenFile`). The second walks agent-board's parent processes, asking `ps` and then `lsof` at each step (Devin's sandbox refuses `ps`), both by absolute path. The walk records whether it reached pid 1; with pins configured, a call that matches no pin is refused when it didn't, since the unread part could hold a pinned program.
- `vb` finds a local board's token under `~/.config/board/local/`. A tool started with another `HOME` or `XDG_CONFIG_HOME` can't post.
- Names from the board (`by.profile`, @mentions, `from=`, `--for`, thread ids) are looked up only in null-prototype maps (`Object.create(null)`) or with `Object.hasOwn`: names like `constructor` and `toString` pass `PROFILE_RE`, so a plain-object lookup resolves inherited `Object.prototype` properties as truthy values and breaks `??=` holding in `held`. `scripts/check-own-keys.mjs` checks `src/` and `bin/` for this in `npm test`.
