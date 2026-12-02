---
phase: 01
review: 01-REVIEW.md
titles: json
findings:
  - id: CR-01
    severity: critical
    disposition: open
    title: "A schedule with both `times` and `until` is remade without `until` and sends past its end"
  - id: CR-02
    severity: critical
    disposition: open
    title: "A channel schedule in a nested channel is canceled, then dropped with only a log line"
  - id: CR-03
    severity: critical
    disposition: open
    title: "A cancel by anyone is taken as the relay's own, so an owner-canceled schedule can be remade"
  - id: WR-01
    severity: warning
    disposition: open
    title: "Plans that end after the cancel are only logged, and the schedule disappears"
  - id: WR-02
    severity: warning
    disposition: open
    title: "Remade attachments are renamed, and two files can collide"
  - id: WR-03
    severity: warning
    disposition: open
    title: "Downloaded attachment copies are left in the temp folder on several paths"
  - id: WR-04
    severity: warning
    disposition: open
    title: "The remake checks the profile name only, not the principal that made the schedule"
  - id: WR-05
    severity: warning
    disposition: open
    title: "The asks-channel report reaches the fallback as a \"ping was not delivered\" message"
  - id: IN-01
    severity: info
    disposition: open
    title: "An explicit `\"timeZone\": null` is refused, though null is the default"
  - id: IN-02
    severity: info
    disposition: open
    title: "The reminder can start a headless run for an agent not marked `tool`"
  - id: IN-03
    severity: info
    disposition: fixed
    title: "The reminder's close command names only the first card"
  - id: IN-04
    severity: info
    disposition: open
    title: "Over 1000 answered, open cards stop the reminder"
  - id: IN-05
    severity: info
    disposition: open
    title: "`onSent()` reads the schedule id only from `message.schedule`"
  - id: IN-06
    severity: info
    disposition: open
    title: "The twin search compares unfiltered labels with the filtered labels the create sends"
open: 13
total: 14
recorded: 2026-12-02T22:23:01.563Z
---

# Phase 01: Code Review Disposition

| Finding | Severity | Disposition | Source |
|---------|----------|-------------|--------|
| CR-01 | critical | open | - |
| CR-02 | critical | open | - |
| CR-03 | critical | open | - |
| WR-01 | warning | open | - |
| WR-02 | warning | open | - |
| WR-03 | warning | open | - |
| WR-04 | warning | open | - |
| WR-05 | warning | open | - |
| IN-01 | info | open | - |
| IN-02 | info | open | - |
| IN-03 | info | fixed | 01-REVIEW-FIX.md |
| IN-04 | info | open | - |
| IN-05 | info | open | - |
| IN-06 | info | open | - |

Dispositions: `open` (recorded, not yet triaged), `fixed`, `skipped`, `deferred`.
Set `deferred` by hand and put the reason in the Source cell; both are preserved. A `|` in the reason is kept as prose and escaped on the next run.
Re-running the gate keeps every row it can. A row the current review no longer reports is kept and its Source cell flagged, so a finding does not leave this record silently. ONE exception: when a finding id is REUSED by a different finding, the earlier decision cannot keep a row — the id is taken — and it is dropped. A RECORDED decision (anything but `open`) is named on the console when that happens; a row still at `open` is replaced silently, because `open` records no decision to lose.
