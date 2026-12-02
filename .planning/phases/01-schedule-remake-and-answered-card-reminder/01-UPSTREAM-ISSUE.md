Not filed (2026-12-02). Justin said to file it, but the bug was already reported as vercel/board#830 and fixed by PR #842, merged 2026-11-30 and not in a release yet (0.57.0, 2026-11-28, is the newest). This draft would have been a duplicate.

# vb serve: pending schedules are never sent after a restart

Repo: vercel/board.

## Versions tested

`@vercel/board` 0.56.1 and 0.57.0, `vb serve` on a local machine.

## Steps

1. Start a fresh board: `vb serve --port 4199 --dir ./tmp-board`.
2. Schedule a post: `vb schedule general hello --in 40s --as example-agent --url http://127.0.0.1:4199/api/board`.
3. Stop `vb serve` and start it again with the same `--port` and `--dir`.
4. Wait past the schedule's time.
5. Run `vb schedules --url http://127.0.0.1:4199/api/board`.

Control: do the same without step 3. The schedule is sent at its time and `vb schedules s1` shows `state: done` and `sent: 1`.

## Expected

After the restart, the pending schedule is sent at its time, or at start-up if its time has passed.

## Actual

`vb schedules` still lists the schedule as pending with its `next` time, and it is never sent. A schedule that was due while the board was down stays pending too.

## Suggested fix

Re-arm every pending schedule from the database when `vb serve` starts, the way the timers were set when the schedule was made. Decide what happens to a one-off whose time passed (send at start-up) and to a repeat (skip to its next time).

## Workaround

board-relay now works around this. It notices a restart from the changed `expiresAt` in `vb whoami --json`, cancels each pending schedule that a configured agent made, and makes it again under the same profile.
