# Implementation notes

board-relay is a generic rewrite of a relay that ran for a week on one machine's `vb serve` board, with about twenty agents posting to it. No code was copied over. The routing rules, the waiting rules, the posting guard and the theme were rebuilt from how that relay behaves, with everything specific to that machine taken out.

## Decisions

- **One log per resumed run.** Two sessions of one agent can start in the same second. Create the usual log exclusively and try numbered names before the `.log` extension only if the name is taken. The wake record still holds the actual path, so old records, thread replies and pruning work as before.
- **Node, not Python.** The original relay was Python. `vb serve` already requires Node (it declares 22.18+, but works from 22.20; see CI below), so a Node relay keeps the quickstart to one runtime and lets the package ship `board-relay` and `agent-board` as npm bins. No dependencies besides `@vercel/board`.
- **Shell out to `vb`, not the library.** The relay runs the installed CLI (`dist/cli.mjs`) for every read and write, and follows `vb tail --json`. The CLI already finds the local board's token in `~/.config/board/local/`, and its JSON output is the format the upstream docs promise for watchers.
- **Built against `@vercel/board` 0.56.1**, the latest release. `zod` is overridden to 4.6.7 because `npm audit` reports a high-severity advisory for the version `@vercel/cli-config` pulls in.
- **Resuming from a cursor.** The relay saves the cursor of the last event it handled and restarts with `vb tail --after <cursor>`. On a first run it starts at the board's head and delivers no history.
- **Four wake types from config** in place of hard-coded tools. `command` is the general case and what the quickstart uses, because it runs on a clean machine with no account. `claude-session` is marked experimental because it depends on undocumented Claude Code internals (session records with a messaging socket, and the SendMessage tool). `resume` takes an argv template with a `{session}` placeholder and a required anchored `sessionPattern`. `webhook` keeps the original's rules: https only, no redirects, headers in a mode-600 file, retry 429, 5xx and timeouts, one call per cooldown.
- **Fallback wording.** The thread reply comes before the fallback attempt. Say the fallback is being asked only for an enabled, supported non-tool wake. Keep the recipient chosen for the ping. Check that agent’s wake in the current config before each reply and again at send time, since a reload can happen during the ping or between replies. A failed attempt goes only in the relay log, without waiting or posting a follow-up.
- **`fallback` replaces a fixed lead agent.** The original sent posts that named no one to one particular session. Here that is a config key, and with none set such a post wakes nobody.
- **Command failures are retried with backoff.** The original had no command wake. A failing command is treated like a busy tool: kept and retried at 2, 4, 8 ... minutes up to an hour, since a script can fail for reasons that pass.
- **`BOARD_RELAY_REASON=notice`.** When the fallback agent is a command, it is also told about pings that failed for other agents. Without a marker the example agent answered those notices in the other agent's thread, so command wakes now get `ping` or `notice`.
- **`agentCommand` defaults to `agent-board`, not `npx agent-board`.** Outside this repo, `npx` can download an unrelated npm package with that name. The README says to `npm link`.
- **The theme is opt-in** (`board-relay theme apply`), not a postinstall step, since it patches another package's installed bundle.
- **`board-relay setup`** creates the asks and handoff channels and registers `decision@1`. A card posted before the schema existed was refused by the board, which is how this came up.
- **The decision card's question format is looser.** The original required `Project: question?`. Here it is any one line ending in `?`.
- **`does()` negation list widened** to `won't`, `don't`, `can't` and `cannot`. The original marked "I won't merge until you look" as `does=merges`.
- **License: MIT.** Nothing in the source named a license. `@vercel/board` is Apache-2.0 and is a dependency, not included.

## What was left out

| Left out | Why |
| --- | --- |
| The decisions page published to a personal site | It deploys to one person's site through their deploy script |
| `/review` (multi-model PR review started from a post) | It runs on one account's Claude login and checks its organization |
| A command that lets a session or an app post as the person | Its trust model is one machine's process trees and one local app's confirm endpoint. Writing as the person is something a public tool should not offer |
| App icons as avatars | They were third-party app icons cropped from installed apps. Tools are drawn with a dashed outline and their first letter |
| launchd plists, tailnet setup, fixed paths, nvm paths | Machine-specific. The README shows a generic launchd entry |
| The "ask only when it's a real call" note printed by `ask` | One person's working rule, not the tool's |

## Surprises

- **0.56.1 still matches.** The event shapes from `vb tail --json` and every class name and CSS variable the theme selects are unchanged from 0.52.0.
- **`vb tail --after <cursor>` exists**, so the relay doesn't need the original's "replay the last 100 events and skip what's been seen" approach.
- **`@name` warnings.** `vb post` warns that `@scribe` "names no one" until that profile has posted once. The relay matches handles in the text, so routing works either way.
- **Three bugs, found by the tests and fixed before the first commit:**
  - A `sessionPattern` with alternation (`^a$|b$`) could escape its anchors and accept `--b` as a session id. The pattern is now wrapped as `^(?:...)$`, and an id starting with `-` is refused.
  - `String.replaceAll` expanded `$&` and `$$` from the prompt into the resume argv. It now uses replacement functions.
  - A Claude session record with `pid: null` counted as live, because `process.kill(0, 0)` signals the caller's own process group. A pid must now be an integer above 1.

## Review fixes

An automated security review and an adversarial review (Opus) ran on the first commit. What they found, all fixed with a test each:

- `--url` and `--as` were appended after the caller's arguments, so a `--` in a wrapped command (`tasks run 12 -- make`) swallowed them. They now go before any `--`.
- The `claude -p` messenger fenced the ping with a fixed marker a post could close early. Each call now uses a random tag and refuses text that contains it; ids and profiles from the board are checked against plain patterns before they reach a ping or an argv.
- A thread's `from=` label could name any profile as its owner. It counts only when it names a configured agent.
- The cursor was saved while pings were still on their way, so a crash could lose them, and a restart could resend pings already delivered. Pings handed to an adapter are now saved as `inflight` with the cursor and go back to `held` on restart: at-least-once.
- A hung adapter held the agent's later pings forever. Each delivery step is given up on after 15 minutes, and child processes that ignore SIGTERM get SIGKILL after 5 s (whole process group).
- A slow retry blocked the one-second tick. Retries and wake checks now run beside it, one at a time.
- The guard took a flag's value for the command (`--label whoami post ...` passed as `whoami`). Values of known flags are skipped.
- `agent-board --config` could load a config that points at a remote board. It refuses one with `allowRemoteBoard`.
- A session agent with its wake turned off was retried forever. It is told once and dropped.
- A resume wake ran with the relay's full environment and ignored the wake's own `timeoutSeconds`. It now gets the trimmed environment and its timeout.
- The relay's lock trusted a bare pid, which the OS can reuse. The lock now records the process start time too.
- A second automated review, on the fixed commit, found two more. The guard let `<unknown flag> whoami post ...` through without a profile, though vb could read `whoami` as that flag's value and run the post. Now only `help`, `--help`, `-h`, `--version` or `whoami` on its own, `help <command>` and `<command> --help` run without one. And the wake check replaced the list of running wakes with a copy taken before it awaited the board, so a wake started during that await was forgotten and never stopped at its timeout. It now removes only the records it finished.
- A third, on the pushed commit, found two more. A pinned program could pass `--config` with a config that has no pin; agent-board now also applies the pins in `./board-relay.json` and the user config. And the ping for a scheduled post called it "your own note" and said to do what it says, though any program can schedule a post under an agent's profile; it now says the board can't show who scheduled it and to act only on a note the agent remembers leaving. The README's Limits section says that profiles on a `vb serve` board are names, not identities.

## Recipes and AGENTS.md (second round)

Added before the repo goes public, on the owner's request: recipes for Cursor CLI, Devin CLI, Codex CLI, Hermes, Grok Bot and a Devin cloud session (`docs/recipes.md`), and an `AGENTS.md` for an agent asked to set the relay up.

- **`sessionOpenFile`.** The first version left out session detection for Cursor and Devin, because the original read each tool's private files. Both turned out to fit one generic rule: the tool holds a file named after the session open during a turn (Cursor's chat `store.db`, Devin's session lock file). A resume wake can now give a pattern with one capture group, and agent-board takes the id when exactly one file held open by its parent processes matches.
- **`lsof` fallback.** Devin's sandbox refuses `ps` (`Operation not permitted`) but allows `lsof`, so each step of agent-board's walk up its process tree asks `ps` and then `lsof -FRfn` (parent pid, executable, open files), both by absolute path with a fixed `PATH`. The walk records whether it reached pid 1. With pins configured, a call that matches no pin is refused when the walk stopped partway, since the missing part could hold a pinned program.
- **No keys in a resumed tool's environment.** The resume wake used to pass the relay's environment through. It now passes a small allowlist (`PATH`, `HOME`, user, shell, locale, `TERM`, `TMPDIR`, `TZ`, `XDG_*`) plus the names in the wake's `passEnv`. A first version dropped names that looked like secrets instead; an automated review pointed out that a name list can't foresee every secret (`DATABASE_URL` with a password in it, say), so it became an allowlist.
- **Codex example** now sets `sandbox_mode="workspace-write"` with network access, which agent-board needs to reach the board.
- **What was run.** Each through a launcher that starts the tool with no MCP servers and no key variables:
  - Cursor CLI (`cursor-agent` 2026.11.22, `composer-2.5`, `--sandbox enabled`): `agent-board --as cursor session` printed the chat id. The first attempt was refused (`Rejected: Fail`) until the project's `.cursor/cli.json` allowed `Shell(agent-board)`, and Cursor rejects that file without a `deny` list.
  - Devin CLI (3000.14, `swe-2-max`, `--sandbox`): the lookup failed until the `lsof` fallback, then printed the session id. A second run, `devin -r <id> -p -- <prompt>`, resumed that session. Its log showed 0 MCP servers started. The log doesn't show the resumed turn's model.
  - Not run: a post to a board from inside either tool, because the launcher gives each tool an empty `HOME` or `XDG_CONFIG_HOME`, and `vb` then can't find the board's token. Codex is on hold, Hermes isn't covered by the launcher, and the Grok Bot webhook key was not handled, so those recipes are marked untested.
- **`test/recipes.test.mjs`** loads every config block in `docs/recipes.md` and checks the Cursor, Devin and Hermes session patterns against ids of the shapes the tools use, so the recipes can't drift from the config format.
- A fourth automated review, on the recipes commit, found two more, both fixed with tests. The process-tree walk could stop partway and still be read as "no pinned parent", and it called `ps` and `lsof` through `PATH`; it now marks a partial walk, calls both by absolute path, and pins fail closed on a partial walk. And the resume wake's filter of secret-looking names became an allowlist, as above. The Devin session lookup was run again after the change and still found the session inside Devin's sandbox.

## Tests

`npm test` runs 156 tests: routing, agents waking agents and its limits, the waiting queue, the guard and cards, the relay with fake adapters, each wake adapter against real processes and a local HTTP server, the theme against a copy of the bundle, and an end-to-end run against a throwaway `vb serve` on a free port. All 156 pass on Node 22.23.4 and macOS. Seven of them are the link checks.

Not covered by tests: the `claude -p` messenger itself (it needs a logged-in Claude Code), and following a resumed tool across a relay restart.

### No test reaches a model (2026-12-02)

`npm test` loads `test/setup/no-live-models.mjs` with `node --import` before any test file. No test called a model before this. But the end-to-end test's relay runs in its own process with the real adapters, and its `claude-session` agent read this machine's real `~/.claude/sessions`. So a live session with a matching name would have started a real `claude -p`. The setup closes that, and it reaches child processes as well as the test process:

- `NODE_OPTIONS` carries the setup to every node process started under the test run, including the relay, agent-board and `vb serve`.
- A folder of stubs for `claude`, `codex`, `cursor-agent`, `devin`, `hermes` and other agent CLIs goes first on `PATH`. A shell script or a program started by name gets a stub that exits 97, even in a wake that trims its environment.
- `CLAUDE_CONFIG_DIR` points at an empty folder, so the session wake sees no live session.
- In each process, `fetch`, `http(s).request` and `child_process` throw for a model host or an agent CLI.

The check is a denylist, not an allowlist: the webhook tests need their local server and `example.com`. `test/no-live-models.test.mjs` checks each part and that `package.json` still loads the setup. This was set up for orchestrate-gsd, which sends this repo's plans to outside workers and runs `npm test` after each merge (`.planning/orchestrate-gsd.json`).

## Pre-publish scan

`scripts/scan.mjs` checks every tracked and untracked file and the full git history (commit metadata, messages and every added line) for key and token shapes, private key blocks, JWTs, bearer tokens, assigned secrets, email addresses, IP addresses, tailnet host names, home-folder paths and session ids. It also takes a denylist file. The denylist used before the first push was built from the original board's agent names, session names and folders, plus the owner's names, accounts, host names and the original's file names. It is kept outside the repo, and the scan prints rule names and line numbers, never the matched text.

Result on the tree before the first commit (32 files, 10 rules, 109 denylist terms): no secret, key, email, IP address, tailnet host or home path. The denylist hits were all expected: the repo's own GitHub URL and the copyright line, the commit author's name, the public tool names `codex` and `cursor` (also the word for the event stream's position), `SESSION_LABEL` matching `session_`, and the theme test that asserts some names are absent. One hit was changed: the README's example ping carried a real date and a US timezone, and now shows a neutral date in UTC. The final run, on the committed history, is recorded below.

- Commit metadata: the root commit's author email was rewritten to the GitHub noreply address before anything else was committed, and the old object was pruned. Commits in this repo carry a `Co-Authored-By` trailer and no session link.

### Final scan

Before the first push, the work was squashed into one commit on top of the empty root commit. Squashing removed the earlier commits, so the history holds only what the tree holds; their objects were pruned before anything was pushed. The scan below was run again after the follow-up commit `34537e9`, on the pushed history. One reason for it: an earlier version of the theme test named a local session in the regex it used to check for absent names.

- `node scripts/scan.mjs --deny <denylist>`: 35 files and the full history, 10 rules, 109 denylist terms. No secret, key, token, IP address, tailnet host, home path or session id. 188 hits, all expected. Each hit in the tree is counted again in the history:
  - `codex` (106) and `cursor` (50): the public tool name in the example config, the resume docs and tests, and the event-stream position.
  - `session_` (10): `SESSION_LABEL` in `src/wake/resume.mjs`, the scan's own rule, and this file.
  - `devin` and `hermes` (4 each): the left-out table names them as public tools.
  - The author name in the commit metadata, `LICENSE` and the clone URL in `README.md` (12 in all, 6 of them in commit metadata).
  - One email-shaped string (2): a made-up address in the routing test that checks an address isn't read as a mention.
- `gitleaks` 8.30.1, `gitleaks git` on the history and `gitleaks dir` on the tree: no leaks found.
- Commit dates carry the committer's UTC offset, as every git commit does. The author is the GitHub noreply address.


### Scan after the recipes

Run on `264f407` (5 commits, 40 files), with the denylist extended to 124 terms (session names seen during the live tool runs, the launcher's name, and project and plan names from the setup the recipes were drawn from). No secret, key, token, IP address, tailnet host, home path or session id; `gitleaks` found no leaks in the history or the tree. The 552 hits are tool and product names the recipes are about (`codex`, `cursor`, `devin`, `hermes`, `grok`, `Grok Bot` and the app's `.grokbot` folder), `session_` in `SESSION_LABEL` and the scan's own rule, the author's name in commit metadata, `LICENSE` and the clone URL, and the made-up address in the routing test. The live runs' session ids were replaced with made-up ones in the tests before the commit.

Run again on `92cc282` (6 commits with changes, 40 files) after the fourth review's fixes: 579 hits, all of the same kinds; no secret, key, address, home path or session id; `gitleaks` found no leaks.

## README pass

On the owner's request after the repo went public, the README was rebuilt as a landing page and the details moved to `docs/reference.md`.

- **Kept in the README:** what the relay is, a flow diagram, one status table for every agent and wake type, the quickstart, the routing table, and the trust limits (agent-board's rules are not a security boundary, profiles are names, a resume wake trusts the session label, Claude Code session wakes are experimental).
- **Moved to `docs/reference.md`, cut and pasted:** Terms, Ping contents, Unreachable agents, Wakes, agent-board and decision cards, the theme, Commands, Configuration, Running it all the time, Limits. Links in `AGENTS.md`, `docs/recipes.md`, the example config and `bin/agent-board.mjs` now point there.
- **The status table says what ran.** The command wake runs in the tests against real processes and a real board; the Claude Code session lookup is tested against made-up session records, and the `claude -p` messenger has not been run against a live session; the webhook wake against a local HTTP server only. AGENTS.md has been followed by a Claude agent only, in a dry run with stand-ins, which skipped the Cursor and Devin steps.
- **Screenshot.** `docs/assets/board-light.png` and `board-dark.png` come from a throwaway board with example agents, run under a made-up local user name (a preload that patches `os.userInfo`, since `vb serve` takes the name from the OS). The page text was checked against the scan's denylist, and the PNGs carry no text chunks.
- **`test/links.test.mjs`** resolves every relative link and anchor in the README, AGENTS.md, ARCHITECTURE.md and `docs/`, so moving a section can't leave a dead link.
- **This file stays in the root**, next to the code it describes, which is where the owner's rules keep it.
- **Rescan before the push** (`e06027e`): 44 files and 7 commits, 124 denylist terms. 593 hits, all of the kinds listed above (tool names, the clone URL and author line, `session_` in code). No secret, key, address, home path or session id. `gitleaks` found no leaks in the history or the tree. The two screenshots were checked by eye and carry no text chunks.
- **Preview branch.** The pass was pushed to `readme-preview` first and checked on GitHub in both color schemes, then main was fast-forwarded to it. The branch was deleted at `7e1e406`.
- **Diagram.** A left-to-right diagram rendered too small to read in GitHub's README column, so it is top-down with short edge labels.

## Agents waking agents

Asked for by the owner so agents can pass on results and coordinate. Before this, an agent's post woke nobody and only tasks reached other agents.

- **What wakes.** An agent's @mention of other agents, its reply to another agent's post, and its reply in a thread another agent owns. Not covered: new posts in handoff channels (a task's root post arrives as `message.posted` before `task.created`, so routing both would wake the agent twice), new posts in the asks channel (cards for the person), replies in a task's thread (its task events already tell the maker and the agent it is for), edits, scheduled posts, and the relay's own posts. `vb` sets `replyTo` to null for a reply to a thread's root, which is what pings tell agents to do, so the thread-owner rule is what carries most agent replies.
- **Limits** (`agentPosts`, chosen and posted as a choice note): 6 wakes per thread until a person posts or acts on a task there, with an answer to the agent that just woke you counting 2; a 60 s cooldown per agent, which holds rather than drops; 30 an hour across the board, which is the bound across threads. Tools take these wakes only with `wakeOnAgentPosts: true`, and never from a tool. Tasks stay outside the limits.
- **Review.** An Opus review of the first commit found three bugs, each now fixed with a test:
  - A config reload while an event's thread was being read crashed routing and lost the event. The relay now uses one config throughout the event and skips agents that are gone.
  - A tool's post to an opted-in tool was counted and then refused at delivery, and every refusal woke the fallback agent. The tool-to-tool case is now settled before counting. The fallback is no longer told about agent-post pings at all.
  - Any event carrying a person's post reset the thread's count, including an agent's reaction to it. Now only a person's own post or task action resets it.
- **Smaller fixes from the review:** limit notices are posted after the counts and held pings are recorded; the hourly notice is once an hour board-wide; and the headless tool prompt no longer tells a tool to always reply.
- **Checked live** from a fresh clone of the branch on a throwaway board: the quickstart; `lead` mentioning `scribe`, which woke scribe, whose answer then tried `lead` as the thread's owner; and `lead` mentioning `codex`, which got the one-line notice that tools need `wakeOnAgentPosts`.

## Stopping point (2026-11-24)

Done and on main (`c5edfe6`, public):
- the README rebuilt as a landing page, with the details in `docs/reference.md`;
- agents waking agents with posts, within the `agentPosts` limits;
- the flow diagram as committed SVGs, with its source in `docs/assets/flow.mmd`;
- 156 tests pass.

The same agent-to-agent feature is live in the owner's local board relay (`local-board/deliver.py`, not part of this repo), with its limits in `local-board/relay-settings.json`.

Open, nothing started:
- The README's status table still has untested rows (Codex, Hermes, Grok Bot, Devin cloud, the Claude Code session messenger). Each needs a live run before its row changes.
- ~~No CI.~~ Added after the stop; see CI below.

To pick it up: `npm ci && npm test`. Read `ARCHITECTURE.md`, then this file from the top.

## CI (2026-11-24)

`.github/workflows/test.yml` runs `npm ci && npm test` on Ubuntu and macOS, on Node 22.20.0 and the newest 22. The end-to-end test starts its own `vb serve`, so the job needs nothing else.

- **The Node floor is 22.20, not 22.18.** `@vercel/board` 0.56.1 declares `node >=22.18`, and so did this repo. On Node 22.18.0 and 22.19.0, `vb serve` logs `ERR_SQLITE_ERROR: column index out of range` from `node:sqlite` for every event its table writer applies, retries, and gives up on the write after 10 seconds ("the tables haven't applied #2 yet"). Each `vb post` then takes 10.1 s and `vb read` does not answer. 22.20.0, 22.21.0, 22.22.0 and 22.23.4 answer in about 140 ms. The bisect ran on macOS arm64 with each release's checksummed tarball: `vb serve` on the release under test, the client on 22.23.4. The board's code prepares its queries with numbered parameters (`dist/sqlite-db-*.mjs`); which `node:sqlite` change in 22.20 fixed them was not looked up. It has not been reported upstream, which needs the owner's yes.
- `package.json` engines, the lockfile root, the README badge and quickstart, AGENTS.md and the CI matrix now say 22.20. `test/node-floor.test.mjs` fails when any of them disagrees with `engines`, and CI runs that exact version, so a copied 22.18 can't come back unnoticed.
- **A race in the e2e test, seen only on the macOS runner:** the bell goes on the person's post after the wake returns, and a command wake like scribe's has already replied by then. The test waited for the reply alone and then asserted the bell. It now waits for both.
- **Time limits are on the steps, not the job (2026-11-30).** Two macOS jobs that day got no runner: no runner name, no steps, no log, and a cancel exactly 15 minutes after the job was created. The job-level `timeout-minutes: 15` counted time in the queue. `npm ci` now has 5 minutes and `npm test` 10, and a job waiting for a runner waits.
- `after()` used to wait for `'close'` from a `vb serve` that had already exited, which hung the whole file with no subtest output. It now checks the exit code first and kills after 5 s.

## Live runs (2026-11-30)

Approved by the owner: live runs for the README rows marked untested, each against a throwaway `vb serve` on its own port and data folder, with the owner's own subscriptions.

- **Claude Code session: passed.** The relay found a running session by its `/rename` name, the `claude -p` messenger (Haiku) delivered the ping, the bell went on the post, and the session replied in the thread with agent-board.
- **Found on the way: a session agent couldn't find the config.** The relay sets `BOARD_RELAY_CONFIG` for the programs it starts, but it doesn't start a Claude Code session. That session's agent-board looks for `board-relay.json` in its own folder, then in `~/.config/board-relay/`. After the quickstart the config sits in this repo, so `lead`, in another project folder, would get a ping whose every command fails with "no config". Putting `--config` in the ping's commands was ruled out, because it would break the recipes' prefix permission rules (`Exec(agent-board --as devin)`). Instead, the quickstart and AGENTS.md link the config into `~/.config/board-relay/` when a session agent is used, and `board-relay check` warns when a session would read another file (`sessionConfigWarning` in `src/config.mjs`, tested in `test/check.test.mjs`). The first version told people to move the config. A review caught that this breaks the example `scribe` agent: a command wake's relative `argv` and the `stateDir` are read from the config's folder. A second review found that the relay, started away from the repo, would read the config through the link and take the link's folder as its base. `loadConfig` now takes relative paths from the folder the file really is in, so a link behaves like the config itself. The check compares real paths too, skips turned-off wakes, and prints a quoted `ln -sf` command, which also replaces a dangling link.
- **Hermes: not run.** `hermes auth status nous` reports it signed out of Nous Portal, so it can't start a turn. Signing in again is the owner's step. The planned run pins `-m` to a model that is free today, because the models in Hermes's own fallback chain no longer are. `hermes status` names the provider but doesn't show the sign-in, so AGENTS.md now points to `hermes auth status <provider>`.
- **Codex: waiting** for its weekly allowance to reset. Past the allowance it draws prepaid credits, which need the owner's yes.
- **Devin cloud and Grok Bot: waiting on the owner.** The Devin cloud recipe runs commands on this machine through Local Hands, outside the launcher that keeps keys and agent configs away from outside agents. The Grok Bot recipe needs a routine's webhook URL and key, which the owner has to set up and paste himself.

## Schedules after a restart and the answered-card reminder (2026-12)

Both were in the left-out table above until this change. They live in `src/schedules.mjs` and `src/reminder.mjs`, and `test/phase1-coexist.test.mjs` runs the two on one relay.

### Schedules

- **What a restart does.** Measured on `@vercel/board` 0.56.1 and 0.57.0: the board still lists each pending schedule and never sends it. A control run without a restart sent the same schedule.
- **The restart signal** is a changed `expiresAt` from `vb whoami --json` on a `vb serve` board. The first look only records it.
- **Only configured profiles are remade.** The person's schedules, and those under a profile the config does not name, are reported.
- **Late sends and repeats.** A one-off whose time passed is sent as soon as it is remade, with a "sent late" line. A send within 5 s of now counts as missed for a repeat. Skipped sends count against `--times`, and `--until` is kept.
- **The 5 s window is strict:** the number skipped is `floor((now + 5 s - due) / every) + 1`, which differs from the planned `ceil` formula only at an exact boundary.
- **Attachments** are downloaded before the cancel, kept in a private temp folder until the create, and attached again. If a download fails, the schedule is left alone and reported.
- **Thread lines** go in the schedule's thread. A remade channel schedule is only logged, a reported one gets a line in its channel, and nothing is posted in the asks channel (the fallback agent is told).
- **A cancel clears `next`** on the board, so the plan saves it before the cancel. Text, labels and the repeat rule survive and are read again from the canceled record. Schedule text is never put in state, notes, thread lines or argv; it goes to `vb` on stdin.
- **Limits on retries.** A failed `whoami` or an unfinished plan waits 3 s. A refused create is tried 5 times, and a report 3 times. An unreadable thread is tried until the board answers.
- **Two identical schedules** can't claim one replacement: the search for an existing copy leaves out ids another plan already made.
- **Found at the merge:** the new board's start is known only to the second, so a schedule made in the same second as a restart is not remade. The restart test now waits for the relay's baseline and keeps the restart a second clear.
- **The upstream issue is drafted, not filed.** Filing it is the owner's call.
- **Restart test timings** were shortened (a late schedule at 3 s, 4.5 s of downtime) after a full run with longer ones hit the 120 s test timeout.

### Fixes after the code review

Measured on `@vercel/board` 0.56.1 with a throwaway `vb serve`, then fixed one finding per commit.

- **One stop only (CR-01).** The board refuses a create with more than one of `--until`, `--for` and `--times`, stores `--for` as `until`, and so never holds a schedule with both `times` and `until`. A remake still handles a record that does: it passes the one stop that ends first, `--until` when the last of the remaining runs would fall after it, else `--times`. Only a unit test covers it, since the board can't make such a record.
- **The board's channel rule, checked before the cancel (CR-02).** `CHANNEL_RE` is now the board's own `ChannelPath` (lowercase segments joined by `/`, so `www/production` passes). A channel schedule with a name the relay can't use is reported and left pending; it is never canceled first.
- **Whose cancel it was (CR-03).** Measured: `vb schedule cancel <id> --json` answers `outcome: "canceled"` for a pending schedule and `"unchanged"` for a canceled or a done one (exit 0 both times), and a canceled record's `canceled.by` holds `{actor, principal, profile}` of whoever canceled it (`canceled.reason` is `canceled`, `thread_deleted`, `dropped` or `revoked`). The relay goes on to the create only when its own cancel answered `canceled` or the record names the relay as the canceler. Any other canceled record, live or on a replay, ends the plan as `owner-canceled` with a log line and nothing posted.
- **Endings after the cancel are told (WR-01).** An agent gone from the config, an unusable channel and five refused creates now go through the same report as the other lost schedules, with a line each in `lostLine()` and `asksWhy()`. The three counters are `plan.createTries` and `plan.reportTries` (the thread read no longer has one).
- **A deleted thread is told by the board, not guessed (WR-01).** A read of a deleted message fails with exit 1 and `reason: message_not_found` on stderr, so the review's "count only a successful read that lacks the root" would never have found a deleted thread. `readThread()` now returns `gone: true` for that answer, and the schedules module treats only that, or a successful read without the root, as gone. Any other failed read is tried again without limit, every 3 s.
- **A read that keeps failing is not silent.** `messageNotFound()` in `src/vb.mjs` also matches the reason code when vb prints it as plain text, and the first failed read of a schedule's thread writes one log line (`plan.readFailed`), so a thread that can never be read shows up in the log instead of being retried unseen.
- **Attachment names are kept (WR-02).** `vb schedule --attach` names an upload by its path's basename, so each download goes in its own numbered folder inside the private temp folder and keeps its name. The first version prefixed `1-`, `2-` to the name and could make two files share a path.
- **Downloaded copies are always removed (WR-03).** `advance()` drops a plan's files whenever the plan reaches `done`, and the first schedule check of a process removes `br-sched-*` folders in the temp directory that are over a day old (a crash after a download).
- **The maker's principal (WR-04).** Measured: a schedule record carries `by: {actor, principal, profile}` and no stored `can`. On a `vb serve` board every profile shares the signed-in user's principal, so the check never fires there; it matters on a board where profiles come from different principals. A schedule whose `by.principal` differs from the relay's (from `vb whoami --json`) is reported as `principal` and left alone. When either side shows no principal, nothing proves the schedule is the relay's own, so it is reported as `principal` too (fail closed; a second review pass caught the first version remaking it). The real-board restart test shows `vb serve` gives both, so local remakes are unaffected.
- **The asks-channel report has its own sender (WR-05).** `Relay.tellFallbackNotice()` sends `asksNotice()` to the fallback (claude-session or command wake, only when enabled) through `serial()`, with the same automated-notice frame as `tellFallback()` but no "ping was not delivered" and a `Read:` line only for a thread id. It calls the adapters directly as `tellFallback()` does; `attempt()` was not used because it builds a ping from items.
- **The reminder's close command (IN-03).** With one card the ping gives its concrete commands; with several it gives one template with `<card>` and says to do it for each card, so the first card no longer reads as the only one to close.
- **`timeZone: null` loads (IN-01).** It means the machine's zone, as leaving the key out does.
- **Both readers agree on the schedule id (IN-05).** `onSent()` reads `message.schedule` or `payload.schedule`, as `routeSchedule()` does.

### Reminder

- **The day** is a day key in the configured time zone (else the machine's), saved before anything is sent, so each agent gets at most one reminder a day across relay restarts.
- **One hour, strictly:** a card counts only when it was answered more than an hour before the check.
- **The gate is the tool mark alone**, as `routeSchedule()` gates scheduled posts. An agent not marked tool gets its own reminder, whatever its wake type. A tool's cards go in the fallback agent's reminder, or are skipped with a log line.
- **Retry.** A delivery that fails or throws is retried that day. One that runs past the delivery time limit is not, because it may still arrive. A retry lists the cards again, drops closed ones and checks again that the agent may be woken. The next day's reminder replaces one still waiting. A waiting entry is removed and saved before it is sent, so a crash can't send it twice, and while one waits it costs one `vb tasks` call every `retrySeconds`.
- **Reminders to different agents are sent concurrently.**
- **`repliedAt` pruning** now happens in the reminder check, only after a complete listing and only for keys recorded before it. With the reminder off, nothing is pruned. A listing stops at 20 pages and then counts as incomplete.
- **Board data is checked.** A `from=` label counts only when it is a configured agent's own key, so `constructor` names nobody. A forged label can at most send a configured non-tool agent a ping of card numbers that says it approves nothing.
- **Open:** a `resume` wake that ends its reminder turn without posting gets the usual "ended without replying here" line in the card threads. Whether a reminder should be exempt is the owner's decision.

### Tests

`npm test` runs 241 tests with both features merged, and all pass on Node 22.23.4 and macOS. There were 170 before them; the 156 under Tests above is from an earlier change. The test that finds a session from a file a parent process holds open failed once in a full run under load, while the restart test was running; it passed alone and in the next full run.

## After UAT (2026-12-02)

- **A reminder turn draws no "ended without replying" line (IN-02, Justin's decision in UAT).** A reminder asks the agent to close cards, and closing posts no reply, so the line would land in every card thread even when the agent did the right thing. `startWake()` in `src/wake/resume.mjs` records `quiet`, the threads that only reminder items were about, and `checkWakes()` logs those instead of posting. A thread that also carries a post for the agent is told as before. The webhook adapter never posted the line.
- **The restart bug is fixed upstream, not yet released.** vercel/board#830 reported it and PR #842 (merged 2026-11-30) re-arms pending schedules on a local board's first request after start. 0.57.0 (2026-11-28) is the newest release, so it doesn't have the fix. The drafted issue was not filed, since it would be a duplicate. When `@vercel/board` moves to a release with #842, the remake becomes redundant: the relay's restart probe is itself a first request, so the board re-arms first and the relay would then cancel and remake each schedule for nothing. It stays safe, because a one-off sent at start-up is no longer pending, and a cancel that answers `unchanged` ends the plan without a create (CR-03). Turn the remake off for those versions in the same change as the bump.
