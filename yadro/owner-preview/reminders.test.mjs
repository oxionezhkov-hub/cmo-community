import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { ownerReminderTimes, runOwnerReminders } from './reminders.js';

const schema = await readFile(new URL('../migrations/0003_owner_reminders.sql', import.meta.url), 'utf8');
const DATE = '2026-12-19T10:17:00.000Z';
const EVENT_ID = 'mock-event';
const OWNER_ID = '12345';

function mockDb({ status = 'registered', enabled = true, run = 'mock-run', date = DATE } = {}) {
  const local = new DatabaseSync(':memory:');
  local.exec('CREATE TABLE owner_state(id TEXT PRIMARY KEY,body TEXT); CREATE TABLE crm_events(id TEXT PRIMARY KEY,payload TEXT);');
  local.exec(schema);
  const state = { run, scheduledReminders: enabled, flow: { bookings: { [EVENT_ID]: status } } };
  const save = () => local.prepare("INSERT OR REPLACE INTO owner_state VALUES('review-v1',?)").run(JSON.stringify(state));
  save();
  local.prepare('INSERT INTO crm_events VALUES(?,?)').run(EVENT_ID, JSON.stringify({ id: EVENT_ID, date }));
  const db = {
    prepare(sql) {
      const statement = local.prepare(sql);
      const query = (...args) => ({
        first: async () => statement.get(...args),
        all: async () => ({ results: statement.all(...args) }),
        run: async () => {
          if (sql.includes('INSERT OR IGNORE') && db.beforeClaim) db.beforeClaim();
          return { meta: statement.run(...args) };
        },
      });
      return { ...query(), bind: query };
    },
  };
  return { env: { ADMIN_ID: OWNER_ID, YADRO_REVIEW_DB: db }, state, save, local };
}

const launch = (env, deliver, now, tick = now) => runOwnerReminders({ scheduledTime: tick }, env, deliver, now);

test('calculates 09:00 MSK, five minutes before start, and 90 minutes from start', () => {
  const schedule = ownerReminderTimes(DATE);
  assert.deepEqual(schedule.map(x => [x.phase, new Date(x.due).toISOString()]), [
    ['morning', '2026-12-19T06:00:00.000Z'],
    ['five', '2026-12-19T10:12:00.000Z'],
    ['after', '2026-12-19T11:47:00.000Z'],
  ]);
  assert.deepEqual(ownerReminderTimes('2026-12-19T05:10:00.000Z').map(x => x.phase), ['five', 'after']);
  assert.deepEqual(ownerReminderTimes('invalid-date'), []);
});

test('sends each phase at most once to active owner test despite duplicate cron events', async () => {
  const { env } = mockDb();
  const calls = [];
  const deliver = async (target, phase, id, run) => calls.push([target.ADMIN_ID, phase, id, run]);
  for (const { due } of ownerReminderTimes(DATE)) {
    await Promise.all([launch(env, deliver, due), launch(env, deliver, due)]);
  }
  assert.deepEqual(calls, ['morning', 'five', 'after'].map(p => [OWNER_ID, p, EVENT_ID, 'mock-run']));
});

test('skips cancelled/waitlisted bookings, disabled presets, missing owner and past windows', async () => {
  const deliver = () => assert.fail('Unexpected Telegram delivery');
  const times = ownerReminderTimes(DATE);
  for (const opts of [{ status: 'cancelled' }, { status: 'waitlist' }, { enabled: false }]) {
    const { env } = mockDb(opts);
    for (const { due } of times) assert.equal((await launch(env, deliver, due)).sent, 0);
  }
  const { env } = mockDb();
  for (const { due, expires } of times) {
    await launch({ ...env, ADMIN_ID: '' }, deliver, due);
    await launch(env, deliver, due - 1);
    await launch(env, deliver, expires, due);
  }
});

test('rechecks cancellation when it occurs between initial read and atomic claim', async () => {
  const { env, state, save, local } = mockDb();
  env.YADRO_REVIEW_DB.beforeClaim = () => {
    state.flow.bookings[EVENT_ID] = 'cancelled';
    save();
  };
  await launch(env, () => assert.fail('Cancelled'), ownerReminderTimes(DATE)[0].due);
  assert.equal(local.prepare('SELECT count(*) n FROM owner_reminders').get().n, 0);
});

test('does not retry unknown Telegram delivery and permits the next phase', async () => {
  const { env, local } = mockDb();
  const [morning, five] = ownerReminderTimes(DATE);
  const first = await launch(env, () => { throw Error('Transport lost'); }, morning.due);
  assert.equal(first.failed, 1);
  await launch(env, () => assert.fail('Duplicate'), morning.due + 10);
  const next = await launch(env, async () => true, five.due);
  assert.equal(next.sent, 1);
  assert.deepEqual(local.prepare('SELECT status FROM owner_reminders ORDER BY due_at').all().map(row => row.status), ['failed', 'sent']);
});
