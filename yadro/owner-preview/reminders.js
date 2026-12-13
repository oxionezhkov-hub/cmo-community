const PREVIEW_ID = 'review-v1';
const MINUTE = 60_000;
const MOSCOW_OFFSET = 3 * 60 * MINUTE;
const DELIVERY_WINDOW = 10 * MINUTE;

export function ownerReminderTimes(date) {
  const start = Date.parse(date);
  if (!Number.isFinite(start)) return [];
  const local = new Date(start + MOSCOW_OFFSET);
  const morning = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 9) - MOSCOW_OFFSET;
  const five = start - 5 * MINUTE;
  const after = start + 90 * MINUTE;
  return [
    ...(morning < five ? [{ phase: 'morning', due: morning, expires: Math.min(five, morning + DELIVERY_WINDOW) }] : []),
    { phase: 'five', due: five, expires: start },
    { phase: 'after', due: after, expires: after + DELIVERY_WINDOW },
  ];
}

const SELECT_EVENTS = 'SELECT id, payload FROM crm_events';
const SELECT_STATE = 'SELECT body FROM owner_state WHERE id=?';
const CLAIM = `INSERT OR IGNORE INTO owner_reminders(owner_id, run_id, event_id, phase, due_at, status)
SELECT ?, ?, ?, ?, ?, 'claimed'
WHERE EXISTS (
  SELECT 1 FROM owner_state
  WHERE id=? AND json_extract(body, '$.run')=? AND json_extract(body, '$.scheduledReminders')=1
    AND json_extract(body, ?)='registered'
)
AND EXISTS (
  SELECT 1 FROM crm_events WHERE id=? AND json_extract(payload, '$.date')=?
)`;
const FINISH = 'UPDATE owner_reminders SET status=? WHERE owner_id=? AND run_id=? AND event_id=? AND phase=?';

function parse(value) {
  try { return JSON.parse(value); } catch { return null; }
}

/**
 * Runs against the owner preview only. The canonical booking is in owner_state
 * and is read twice by the claim/delivery edges. A claimed send is never
 * automatically replayed because Telegram does not accept idempotency keys.
 */
export async function runOwnerReminders(controller, env, deliver, now = Date.now()) {
  const ownerId = String(env.ADMIN_ID || '');
  const db = env.YADRO_REVIEW_DB;
  const result = { sent: 0, skipped: 0, failed: 0 };
  if (!/^[1-9]\d{0,15}$/.test(ownerId) || !db || typeof deliver !== 'function') return result;
  const tick = Number(controller?.scheduledTime);
  if (!Number.isFinite(tick) || !Number.isFinite(now)) return result;
  const current = parse((await db.prepare(SELECT_STATE).bind(PREVIEW_ID).first())?.body);
  if (current?.scheduledReminders !== true || typeof current.run !== 'string' || !current.run) return result;
  const dueByTick = Math.min(tick, now);
  const { results } = await db.prepare(SELECT_EVENTS).all();
  for (const { id, payload } of results) {
    if (!/^[a-zA-Z0-9_-]{1,36}$/.test(id) || current.flow?.bookings?.[id] !== 'registered') continue;
    const event = parse(payload);
    const slot = ownerReminderTimes(event?.date).find(({ due, expires }) => due <= dueByTick && now < expires);
    if (!slot) continue;
    const { phase, due } = slot;
    const claim = await db.prepare(CLAIM).bind(ownerId, current.run, id, phase, due, PREVIEW_ID, current.run,
      '$.flow.bookings."' + id + '"', id, event.date).run();
    if (claim.meta.changes !== 1) { result.skipped++; continue; }

    let status;
    try {
      status = await deliver(env, phase, id, current.run) === false ? 'skipped' : 'sent';
    } catch {
      status = 'failed';
    }
    await db.prepare(FINISH).bind(status, ownerId, current.run, id, phase).run();
    result[status]++;
  }
  return result;
}
