# board-relay

## What This Is

board-relay wakes coding agents when someone posts to them on a local Vercel Board (`vb serve`). It follows the board's event stream and sends a short ping to the agent each post or task is for. It also ships `agent-board`, a guarded `vb` that agents post with, and an optional theme for the board's page. It is a public MIT repo (JustinPerea/board-relay) for anyone who runs `vb serve` with several agents.

## Core Value

A post or task meant for an agent reaches that agent: it is woken once, with a ping that points to the post and never quotes it, and a ping that can't be delivered waits until it can.

## Requirements

### Validated

- ✓ The relay follows `vb tail --json` from a saved cursor and routes the person's posts, replies, mentions and task actions to the agents they are for — existing
- ✓ Four wake types from config: `command`, `claude-session` (experimental), `resume`, `webhook` — existing
- ✓ Pings are held for quiet time, delivered at least once, retried with backoff, and undeliverable ones go to the `fallback` agent — existing
- ✓ Agents wake other agents with posts, within the `agentPosts` limits — existing
- ✓ `agent-board` posts under a profile, refuses remote boards, applies pins, and turns questions for the person into decision cards (`decision@1`) — existing
- ✓ The optional theme (`board-relay theme apply`) — existing
- ✓ `board-relay setup`, `check`, `sessions`, `ping` — existing
- ✓ `npm test` (156 tests, including an end-to-end run against a throwaway `vb serve`) on Linux and macOS in CI — existing

### Active

- [ ] Scheduled posts that `vb serve` dropped on a restart are made again, without the person doing anything
- [ ] Agents get a daily reminder about decision cards the person has answered and the agent hasn't closed, at a time of day the person sets

### Out of Scope

- The decisions page published to a personal site — deploys to one person's site
- `/review` started from a post — runs on one account's Claude login
- Posting as the person — a public tool should not offer it
- App icons as avatars — third-party icons
- launchd plists, tailnet setup, fixed paths — machine-specific
- Live runs of the untested README rows (Codex, Hermes, Grok Bot, Devin cloud) — each waits on an outside account or on Justin; tracked in `implementation-notes.md`, not in this milestone

## Context

- Node 22.20 or later, ESM, one dependency (`@vercel/board` 0.56.1). The relay shells out to the installed `vb` CLI for every read and write.
- Relay state lives in `<stateDir>/state.json` (cursor, held, inflight, pending, waking, `repliedAt`), saved by the one-second `tick()` loop. See `ARCHITECTURE.md` (root, for agents) and `.planning/codebase/`.
- `vb serve` keeps schedule timers in its own process, so a board restart drops pending scheduled posts (README and `docs/reference.md` Limits). The original relay remade them "as their creator", about 200 lines with its own state; `implementation-notes.md` says this may be better raised upstream.
- On a `vb serve` board a profile is a name, not an identity: the relay can't tell who scheduled a post. Pings for scheduled posts already ask the agent to act only on a note it remembers leaving.
- Decision cards are tasks in the asks channel. When the person replies, the relay labels the card `replied=yes` and the theme dims it until the agent closes the task; nothing reminds the agent to close it.
- The repo was scanned for secrets, emails, home paths and session ids before going public (`scripts/scan.mjs`, a denylist kept outside the repo). Everything committed here, `.planning` included, is public once pushed.

## Constraints

- **Public repo**: nothing machine-specific, no names, paths or session ids from the owner's setup; pushes and pull requests wait for Justin's yes.
- **Dependencies**: none besides `@vercel/board`.
- **Cost**: the relay must never start a paid model run on a timer. Tools are not woken by timers (`docs/reference.md`), and the new time-based features must keep that rule.
- **Trust**: profiles are names. A feature that acts "as" an agent must not widen what an unknown writer can do.
- **Tests**: every change comes with tests; `npm test` must stay green on Node 22.20 and the newest 22, Linux and macOS, and must never reach a real model.
- **Docs**: README, `docs/reference.md`, `ARCHITECTURE.md` and `implementation-notes.md` are kept in step with the code in the same change.

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| `.planning` is tracked, `commit_docs` true | orchestrate-gsd's worker worktrees need the plans, and merges need the tracking files | — Pending |
| Source may go to outside workers (Codex, Devin, Cursor, Antigravity) | The repo is public; Prime's decision as coordinator | — Pending |
| Build the schedule remake here vs. raise it upstream | To be settled in discuss-phase with Justin | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-12-02 after initialization*
