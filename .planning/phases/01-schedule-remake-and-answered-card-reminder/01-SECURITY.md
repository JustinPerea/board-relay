---
phase: "1"
slug: "schedule-remake-and-answered-card-reminder"
status: verified
# threats_open = count of OPEN threats at or above workflow.security_block_on severity (the blocking gate)
threats_open: 0
asvs_level: 1
created: "2026-12-02"
---

# Phase 1 — Security

> Per-phase security contract: threat register, accepted risks, and audit trail.

---

## Trust Boundaries

| Boundary | Description | Data Crossing |
|----------|-------------|---------------|
| board listing → relay | `vb schedules --json` and the asks-channel task listing are board text any local writer can set | schedule ids, channels, thread ids, labels, `by.profile`, `by.principal`, attachment names; untrusted |
| relay → board writes under a profile | the relay cancels and creates schedules with `--as PROFILE`; profiles are names, not identities | schedule text (stdin only), labels, attachments; the original writer's content |
| relay state file → relay actions | `state.schedules.plans` and `state.reminders` are replayed after a crash or restart | plan phases, day keys; local, trusted |
| attachment download → local disk | names and sizes come from the board | file bytes into a private temp folder; untrusted |
| relay → agents (pings) | a reminder or remake note can wake an agent; a tool wake would start a paid run | card numbers and fixed phrases, never post text |
| config file → relay | `reminders.answeredCards` values from the person's file | time, time zone; trusted but validated |
| repo → public | the repo is public | docs and tests; must carry no personal details |

---

## Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation | Status |
|-----------|----------|-------------|----------|-------------|------------|--------|
| T-01-01 | Elevation of privilege | `src/schedules.mjs` create path | high | mitigate | Remake only for a profile that passes `PROFILE_RE`, is a configured agent, and whose `by.principal` equals the relay's `whoami` principal (a missing principal is reported, not remade); create with exactly that profile; re-checked at create (`schedules.mjs:46`, `246-255`, `423`, `449-450`) | closed |
| T-01-02 | Tampering | argv built from listing fields | medium | mitigate | `SID_RE`, `ID_RE`, the board's own `CHANNEL_RE`, `LABEL_KEY_RE` and no newline in label values, `ATT_RE`; text only on stdin through `--file -` (`schedules.mjs:27-29`, `164-168`, `239-240`, `383`, `446-452`) | closed |
| T-01-03 | Repudiation / duplicate action | crash replay of plans | high | mitigate | plan phase saved before the cancel; the cancel counts only on `--json` outcome `canceled`, or on replay when `canceled.by.profile` is the relay; a done original is never re-created; `--all` twin search before the create (`schedules.mjs:363-372`, `419-440`); e2e restart test | closed |
| T-01-04 | Spoofing | restart detection | medium | mitigate | only `source: vb serve` with a changed `expiresAt`; first probe records only; bounds check on the derived start (`schedules.mjs:214-230`); `test/e2e-restart.test.mjs` pins the 30-day constant | closed |
| T-01-05 | Information disclosure | thread lines, notes, pings | medium | mitigate | lines carry ids, times and profile names only; schedule text is used only as the create's stdin; the token file is never read (`schedules.mjs:105-125`, `171`, `465-466`); tests assert the text is absent | closed |
| T-01-06 | Denial of service / tampering | attachment download | medium | mitigate | `ATT_RE`, 50 MB total cap, sanitized basename in a private `mkdtemp` folder, one subfolder per file; removed when a plan ends or a download fails, plus a once-per-process sweep of `br-sched-` folders over a day old (`schedules.mjs:182-201`, `383-393`) | closed |
| T-01-07 | Elevation of privilege / cost | `src/reminder.mjs` recipients | high | mitigate | `eligible()` refuses any `"tool": true` agent, the same gate as `routeSchedule()`; a tool's cards go only to a fallback that passes the same rule; re-checked at send time (`reminder.mjs:75-77`, `95-98`, `118`); coexist test asserts no tool call | closed |
| T-01-08 | Spoofing | asker from `from=` label | medium | mitigate | the asker counts only when it is a configured agent (`reminder.mjs:92`; `ownerOf` accepts only `PROFILE_RE` names) | closed |
| T-01-09 | Information disclosure | reminder ping text | medium | mitigate | items carry card numbers, the asker and a fixed phrase only; card text is never read (`reminder.mjs:112`); test asserts its absence | closed |
| T-01-10 | Denial of service (ping flood) | daily send, retry | medium | mitigate | day key saved before delivery; one waiting entry per agent, replaced daily; past-day entries dropped; retries spaced by `timing.retrySeconds` (`reminder.mjs:132`, `158-173`, `203`) | closed |
| T-01-11 | Tampering | config values | low | mitigate | unknown keys refused, `at` regex, `canonicalZone` check (`config.mjs:177-192`); `board-relay check` exits 2; `test/check-reminder.test.mjs` | closed |
| T-01-12 | Tampering | listing ids into argv | low | mitigate | a card id must pass `ID_RE` before it reaches `reads()` or env (`reminder.mjs:88`) | closed |
| T-01-13 | Tampering | shared `state.json` | medium | mitigate | lazy `state.schedules` and `state.reminders` keys (`schedules.mjs:41`, `reminder.mjs:193`); `test/phase1-coexist.test.mjs` saves and reloads both with the original keys | closed |
| T-01-14 | Information disclosure | docs and tests in a public repo | medium | mitigate | `git diff 956ac84..HEAD` holds no home paths, session ids, user names, emails or host names | closed |
| T-01-15 | Elevation of privilege (cost) | combined tick | low | mitigate | `test/phase1-coexist.test.mjs` runs both hooks in one tick with a tool agent configured; no reminder or remake reaches a tool wake | closed |
| T-01-SC | Tampering | npm installs | low | accept | the phase installs no package; `package.json` and `package-lock.json` are unchanged since 956ac84 | closed |

*Status: open · closed · open — below high threshold (non-blocking)*
*Severity: critical > high > medium > low — only open threats at or above workflow.security_block_on count toward threats_open*
*Disposition: mitigate (implementation required) · accept (documented risk) · transfer (third-party)*

---

## Accepted Risks Log

| Risk ID | Threat Ref | Rationale | Accepted By | Date |
|---------|------------|-----------|-------------|------|
| AR-01-01 | T-01-SC | No dependency was added or changed in this phase, so there is no new supply-chain surface. The plans recorded this acceptance; the audit confirmed the lockfile is unchanged. | Phase plans (01-01, 01-02, 01-03), confirmed by gsd-security-auditor | 2026-12-02 |

*Accepted risks do not resurface in future audit runs.*

---

## Security Audit Trail

| Audit Date | Threats Total | Closed | Open | Run By |
|------------|---------------|--------|------|--------|
| 2026-12-02 | 16 | 16 | 0 | gsd-security-auditor (Sonnet, medium); orchestrator grep for user names, emails and host names in the phase diff |

Notes from the audit, none blocking at ASVS level 1:
- T-01-05, T-01-09 and T-01-13 rest on the passing suite (267/267) for their "absent from every write" and state-survival assertions.
- The register was written at plan time and checked against the code as it stands after the code-review fixes (CR-02, CR-03, WR-02 to WR-05) and the UAT change to `src/wake/resume.mjs`.

---

## Sign-Off

- [x] All threats have a disposition (mitigate / accept / transfer)
- [x] Accepted risks documented in Accepted Risks Log
- [x] `threats_open: 0` confirmed
- [x] `status: verified` set in frontmatter

**Approval:** verified 2026-12-02
