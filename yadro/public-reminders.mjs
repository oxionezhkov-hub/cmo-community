import { ownerReminderTimes } from './owner-preview/reminders.js';

const EVENT = /^[A-Za-z0-9_-]{1,36}$/;
const USER = /^[1-9]\d{0,15}$/;
const REMINDERS_PER_TICK = 60;

// A reminder claim is tied to a single enrollment. In particular, a cancelled
// enrollment cannot block reminders after the same person rebooks the meeting.
const SELECT = `
  SELECT b.user_id,b.registered_at
  FROM yadro_public_bookings b
  WHERE b.event_id=? AND b.registered_at<=?
    AND (b.status='registered' OR (?='after' AND b.status='attended'))
    AND NOT EXISTS (
      SELECT 1 FROM yadro_public_reminders r WHERE r.user_id=b.user_id
        AND r.event_id=b.event_id AND r.registered_at=b.registered_at AND r.phase=?
    )
  ORDER BY b.registered_at,b.user_id LIMIT ?`;
const CLAIM = `
  INSERT OR IGNORE INTO yadro_public_reminders(user_id,event_id,registered_at,phase,due_at,status)
  SELECT ?,?,?,?,?,'claimed'
  WHERE EXISTS (
    SELECT 1 FROM yadro_public_bookings WHERE user_id=? AND event_id=? AND registered_at=?
      AND (status='registered' OR (?='after' AND status='attended'))
  ) AND EXISTS (
    SELECT 1 FROM crm_events WHERE id=? AND payload=?
  )`;
const FINISH = `
  UPDATE yadro_public_reminders SET status=?
  WHERE user_id=? AND event_id=? AND registered_at=? AND phase=?`;

function eventDate(payload) {
  try {
    const event = JSON.parse(payload);
    if (event.published === false || event.draft || event.test || event.demo || event.cancelled) return '';
    return event.date;
  } catch { return ''; }
}

export async function runPublicReminders(controller, env, deliver, now = Date.now()) {
  const db = env.YADRO_REVIEW_DB, tick = Number(controller?.scheduledTime);
  const counters = { sent: 0, skipped: 0, failed: 0 };
  if (!db || typeof deliver !== 'function' || !Number.isFinite(tick) || !Number.isFinite(now)) return counters;
  const { results: events } = await db.prepare('SELECT id,payload FROM crm_events').all();
  let remaining = REMINDERS_PER_TICK;
  for (const { id, payload } of events) {
    if (!EVENT.test(id)) continue;
    const date = eventDate(payload);
    const slot = ownerReminderTimes(date).find(({ due, expires }) => due <= Math.min(tick, now) && now < expires);
    if (!slot) continue;
    const { phase, due } = slot;
    const { results } = await db.prepare(SELECT).bind(id, new Date(due).toISOString(), phase, phase, remaining).all();
    for (const { user_id: user, registered_at: enrolled } of results) {
      if (!USER.test(user)) continue;
      const claim = await db.prepare(CLAIM).bind(user,id,enrolled,phase,due,user,id,enrolled,phase,id,payload).run();
      if (claim.meta.changes !== 1) { counters.skipped++; continue; }
      remaining--;
      let status;
      try {
        status = await deliver(env,phase,id,user,enrolled) === false ? 'skipped' : 'sent';
      } catch {
        // Telegram cannot provide an idempotency key. A timeout can already
        // have delivered the card, so keep the claim and let later phases run.
        status = 'failed';
      }
      await db.prepare(FINISH).bind(status,user,id,enrolled,phase).run();
      counters[status]++;
    }
    if (!remaining) break;
  }
  return counters;
}
