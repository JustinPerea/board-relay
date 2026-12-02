# Phase 1: Schedule remake and answered-card reminder - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-02
**Phase:** 1-Schedule remake and answered-card reminder
**Areas discussed:** Schedules approach, Missed post, Reminder recipient, Reminder time, The person's own schedules

Format note: the areas were asked as one round of four concrete decisions and one follow-up, not GSD's area-selection step followed by four questions per area. Before asking, the restart behavior was measured on throwaway boards (0.56.1 and 0.57.0, with a control run), so the first question could state facts rather than guess.

---

## Schedules approach

| Option | Description | Selected |
|--------|-------------|----------|
| Both | Relay remakes lost schedules now; an upstream issue is drafted and Justin decides whether to file it | ✓ |
| Relay fix only | Build the remake; don't raise it upstream | |
| Upstream only | No relay code; draft the issue and keep the Limits line | |

**User's choice:** Both (recommended)

---

## Missed post

| Option | Description | Selected |
|--------|-------------|----------|
| Send late + note | Post once when the board is back; the relay adds "sent late" in the thread | ✓ |
| Drop it + note | Cancel it; the relay says it was due while the board was down | |
| Send late if recent | Late only under N hours overdue, else drop with a note | |

**User's choice:** Send late + note (recommended). Repeating schedules skip missed runs and carry on.

---

## Reminder recipient

| Option | Description | Selected |
|--------|-------------|----------|
| The asking agent | One ping per agent naming its answered, open cards; tools never woken, their cards go to the fallback agent's list | ✓ |
| The person, in one post | One post in the asks channel listing every answered, open card | |
| Both | Agent pings plus a summary post | |

**User's choice:** The asking agent (recommended)

---

## Reminder time

| Option | Description | Selected |
|--------|-------------|----------|
| 09:00 local | Machine time zone by default; config takes another time and an IANA zone; only cards answered over an hour before count | ✓ |
| 17:00 local | End of day, same rules | |
| No default | Turning it on requires a time | |

**User's choice:** 09:00 local (recommended)

---

## The person's own schedules

| Option | Description | Selected |
|--------|-------------|----------|
| Tell me, don't remake | Remake only agents' schedules; report the person's in its thread; nothing writes as the person | ✓ |
| Remake mine too | Restore them without a profile, so the relay writes as the person | |

**User's choice:** Tell me, don't remake (recommended)

## Claude's Discretion

Config key names, ping and thread wording, restart detection (within "a false positive is worse than a miss"), whether a held reminder is replaced by the next day's, and how the two plans split state and `tick()`.

## Deferred Ideas

Filing the upstream issue (Justin's yes), moving to `@vercel/board` 0.57.0, and the CONCERNS.md items about the `vb tail` reconnect loop.
