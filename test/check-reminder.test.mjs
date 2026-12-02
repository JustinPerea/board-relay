// What `board-relay check` says about the daily reminder, and the settings it refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parts } from '../src/reminder.mjs';

/** Run `check` on a config with these reminder settings. `saved` is the relay's saved reminder state. */
function check(answeredCards, { saved } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'br-check-rem-'));
  try {
    const file = join(dir, 'board-relay.json');
    writeFileSync(file, JSON.stringify({ agents: {}, stateDir: 'state', ...(answeredCards ? { reminders: { answeredCards } } : {}) }));
    if (saved) {
      mkdirSync(join(dir, 'state'));
      writeFileSync(join(dir, 'state', 'state.json'), JSON.stringify({ reminders: saved }));
    }
    return spawnSync(process.execPath, [resolve('bin/board-relay.mjs'), '--config', file, 'check'], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const berlin = { enabled: true, at: '09:00', timeZone: 'Europe/Berlin' };
// today's reminder already went out, so the next one is at the set time whatever the hour is now
const sentToday = () => ({ saved: { day: parts(Date.now(), 'Europe/Berlin').day, sent: {}, waiting: {} } });

test('check says the reminder is off when nothing sets it', () => {
  const r = check(null);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^reminder off$/m);
});

test('check says the time, the zone and the next send', () => {
  const r = check(berlin, sentToday());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^reminder 09:00 Europe\/Berlin, next \d{4}-\d\d-\d\d 09:00$/m);
});

test('check accepts a timeZone of null', () => {
  const r = check({ ...berlin, timeZone: null }, sentToday());
  assert.equal(r.status, 0, r.stderr);
});

test('check writes the zone by its own name', () => {
  const r = check({ ...berlin, timeZone: 'europe/berlin' }, sentToday());
  assert.match(r.stdout, /^reminder 09:00 Europe\/Berlin, next /m);
});

for (const [name, setting, message] of [
  ['a time that is not HH:MM', { ...berlin, at: '9:00' }, /reminders\.answeredCards\.at must be a time of day as HH:MM/],
  ['an unknown time zone', { ...berlin, timeZone: 'Mars/Base' }, /reminders\.answeredCards\.timeZone must be a time zone name/],
  ['an unknown key', { ...berlin, time: '10:00' }, /reminders\.answeredCards\.time is not a setting/],
  ['enabled that is not true or false', { ...berlin, enabled: 'yes' }, /reminders\.answeredCards\.enabled must be true or false/],
]) {
  test(`check refuses ${name}`, () => {
    const r = check(setting);
    assert.equal(r.status, 2);
    assert.match(r.stderr, message);
  });
}
