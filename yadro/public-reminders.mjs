import {recordingDue} from './public-events.mjs';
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
  let remaining = REMINDERS_PER_TICK, recordings = 10, invites = 40;
  for (const { id, payload } of events) {
    if (!EVENT.test(id)) continue;
    const date = eventDate(payload);
    const slot = ownerReminderTimes(date).find(({ due, expires }) => due <= Math.min(tick, now) && now < expires);
    if(date && invites) invites-=await inviteOpeners(db,env,deliver,id,date,tick,now,invites,counters);
    if (date && recordings) {
      const ready=recordingDue(JSON.parse(payload));
      if(ready<=Math.min(now,tick) && now<ready+86400000)
        recordings-=await sendRecordings(db,env,deliver,id,ready,recordings,counters);
    }
    if (!slot || slot.phase==="after") continue;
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

// A receipt belongs to a person and meeting, even without a booking.
// Keep legacy agenda receipts intact and never reuse a registration timestamp.
const RECORDING = 'recording-v1';
async function sendRecordings(db,env,deliver,id,due,limit,counters) {
  const {results}=await db.prepare(`
    WITH audience AS (
      SELECT user_id FROM yadro_public_bookings WHERE event_id=? AND status IN ('registered','attended','missed','waitlist')
      UNION
      SELECT id FROM crm_dialog WHERE direction='system' AND ts<=? AND
        (body=? OR (substr(ref,1,9)='PUBLIC-3-' AND substr(ref,instr(ref,':')+1)=?))
    )
    SELECT a.user_id FROM audience a LEFT JOIN crm_people p ON p.id=a.user_id
    WHERE coalesce(p.blocked,0)=0
      AND NOT EXISTS (SELECT 1 FROM yadro_public_bookings b WHERE b.user_id=a.user_id AND b.event_id=? AND b.status='cancelled')
      AND NOT EXISTS (SELECT 1 FROM yadro_public_reminders r WHERE r.user_id=a.user_id AND r.event_id=? AND r.registered_at=? AND r.phase='after')
    ORDER BY a.user_id LIMIT ?`).bind(id,new Date(due).toISOString(),'Запустил · Регистрация на встречу Ядра · '+id,id,id,id,RECORDING,limit).all();
  for(const {user_id:user} of results){
    const claim=await db.prepare(`INSERT OR IGNORE INTO yadro_public_reminders
      (user_id,event_id,registered_at,phase,due_at,status) VALUES(?,?,?,'after',?,'claimed')`)
      .bind(user,id,RECORDING,due).run();
    if(claim.meta.changes!==1)continue;
    let status;
    try{
      status=USER.test(user) && await deliver(env,'recording',id,user,RECORDING) ? 'sent':'skipped';
    }catch{status='failed';}
    await db.prepare(FINISH).bind(status,user,id,RECORDING,'after').run();
    counters[status]++;
  }
  return results.length;
}

// An invitation belongs to the event, independent of the current form or checkout.
// Prefix the receipt so a later booking still gets its own Zoom reminders.
async function inviteOpeners(db,env,deliver,id,date,tick,now,limit,counters){
  const start=Date.parse(date), final=start-30*60000;
  const morning=ownerReminderTimes(date).find(slot=>slot.phase==='morning');
  const late=final<=Math.min(tick,now)&&now<start;
  if(!late&&!(morning&&morning.due<final&&morning.due<=Math.min(tick,now)&&now<Math.min(final,morning.expires)))return 0;
  const due=late?final:morning.due, phase=late?'five':'morning';
  const receipt='invite:'+due;
  const {results}=await db.prepare(`
    WITH opened AS (
      SELECT id user_id,max(seq) last_open FROM crm_dialog
      WHERE direction='system' AND ref GLOB 'PUBLIC-3-*:'||? AND ts<=? GROUP BY id
    )
    SELECT o.user_id FROM opened o LEFT JOIN crm_people p ON p.id=o.user_id
    WHERE coalesce(p.blocked,0)=0
      AND NOT EXISTS(SELECT 1 FROM yadro_public_bookings WHERE user_id=o.user_id AND event_id=?)
      AND NOT EXISTS(SELECT 1 FROM crm_dialog WHERE id=o.user_id AND direction='system'
        AND ref GLOB 'STEP-*:cancel_form:'||? AND seq>o.last_open)
      AND NOT EXISTS(SELECT 1 FROM yadro_public_reminders WHERE user_id=o.user_id AND event_id=? AND registered_at=? AND phase=?)
    ORDER BY o.user_id LIMIT ?`).bind(id,new Date(due).toISOString(),id,id,id,receipt,phase,limit).all();
  for(const {user_id:user} of results){
    const claim=await db.prepare(`INSERT OR IGNORE INTO yadro_public_reminders
      (user_id,event_id,registered_at,phase,due_at,status)
      SELECT ?,?,?,?,?,'claimed' WHERE NOT EXISTS(
        SELECT 1 FROM yadro_public_bookings WHERE user_id=? AND event_id=?)`)
      .bind(user,id,receipt,phase,due,user,id).run();
    if(!claim.meta.changes)continue;
    let status;
    try{
      status=USER.test(user)&&await deliver(env,late?'invite30':'inviteMorning',id,user,date)?'sent':'skipped';
    }catch{status='failed';}
    await db.prepare(FINISH).bind(status,user,id,receipt,phase).run();
    counters[status]++;
  }
  return results.length;
}
