const USER = /^[1-9]\d{0,15}$/;
const EVENT = /^[a-zA-Z0-9_-]{1,36}$/;
const ATTENDANCE = new Set(['attended', 'missed']);
const YADRO = new Set(['yadro', 'cmo-yadro']);

export async function hasHistoricalVisit(env, userId, now = Date.now()) {
  if (!USER.test(String(userId || '')) || !env.KV) return false;
  const records = await env.KV.get('workshopattendance:' + userId, 'json');
  return Array.isArray(records) && records.some(record =>
    /^wa_\d+_[a-z0-9]+$/i.test(record?.id || '') &&
    (YADRO.has(record.scope) || YADRO.has(record.source)) &&
    (record.kind === 'guest' || record.freeGuest === true || record.usedGuestMeeting === true) &&
    typeof record.title === 'string' && record.title.trim() &&
    typeof record.date === 'string' && Number.isFinite(Date.parse(record.date)) &&
    Date.parse(record.date) <= now
  );
}

// An open is a CRM touchpoint only. Never insert it into the booking/reminder tables.
const activitySQL=`
  WITH opens AS (
    SELECT d.id AS user_id,d.ts,d.seq,
      CASE WHEN instr(d.ref,':')>0 THEN substr(d.ref,instr(d.ref,':')+1)
        WHEN instr(f.body,'Запустил · Регистрация на встречу Ядра · ')=1
          THEN substr(f.body,length('Запустил · Регистрация на встречу Ядра · ')+1)
        ELSE (SELECT min(e.id) FROM crm_events e
          WHERE d.body='Открыл встречу · '||json_extract(e.payload,'$.title') HAVING count(*)=1)
      END AS event_id
    FROM crm_dialog d LEFT JOIN crm_dialog f
      ON f.id=d.id AND f.direction='system' AND f.ref='FLOW-'||substr(d.ref,10)
    WHERE d.direction='system' AND substr(d.ref,1,9)='PUBLIC-3-'
  ), activity AS (
    SELECT user_id,event_id,status,kind,registered_at,NULL AS opened_at FROM yadro_public_bookings
    UNION ALL
    SELECT o.user_id,o.event_id,'opened',NULL,NULL,max(o.ts)
    FROM opens o WHERE o.event_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM yadro_public_bookings b WHERE b.user_id=o.user_id AND b.event_id=o.event_id
    ) GROUP BY o.user_id,o.event_id
  )`;

export async function listUserEvents(db,id){
  const {results}=await db.prepare(activitySQL+`
    SELECT a.status,a.kind,a.registered_at,a.opened_at,coalesce(json_extract(e.payload,'$.title'),a.event_id) title
    FROM activity a LEFT JOIN crm_events e ON e.id=a.event_id
    WHERE a.user_id=? ORDER BY coalesce(a.registered_at,a.opened_at) DESC`).bind(id).all();
  return results;
}

export async function listPublicRegistrants(env, eventId) {
  if (!EVENT.test(eventId || '')) return [];
  const { results } = await env.YADRO_REVIEW_DB.prepare(activitySQL+`
    SELECT b.user_id, coalesce(p.name,'') AS name, coalesce(p.username,'') AS username,
      b.status, b.kind, b.registered_at, b.opened_at
    FROM activity b LEFT JOIN crm_people p ON p.id=b.user_id
    WHERE b.event_id=? ORDER BY b.registered_at DESC, b.opened_at DESC, b.user_id`)
    .bind(eventId).all();
  return results;
}

function endTime(event) {
  const duration = Number(event.durationMinutes ?? 90);
  return Date.parse(event.date) + (Number.isFinite(duration) && duration > 0 ? duration : 90) * 60_000;
}

// Intended for the authenticated admin route. A future booking or a waiting
// list entry cannot become proof of attendance. A paid booking uses no guest slot.
export async function setPublicAttendance(env, userId, eventId, status, now = Date.now()) {
  userId = String(userId || '');
  if (!USER.test(userId) || !EVENT.test(eventId || '') || !ATTENDANCE.has(status)) {
    return { ok: false, reason: 'invalid' };
  }
  const db = env.YADRO_REVIEW_DB;
  const catalog = await db.prepare('SELECT payload FROM crm_events WHERE id=?').bind(eventId).first();
  let end;
  try { end = endTime(JSON.parse(catalog?.payload)); } catch {}
  if (!Number.isFinite(end)) return { ok: false, reason: 'event_missing' };
  if (end > now) return { ok: false, reason: 'event_in_progress' };

  const changed = await db.prepare(`
    UPDATE yadro_public_bookings
    SET status=?
    WHERE user_id=? AND event_id=? AND status IN ('registered','attended','missed')
      AND EXISTS (SELECT 1 FROM crm_events WHERE id=? AND payload=?)
      AND (? <> 'attended' OR kind <> 'guest' OR NOT EXISTS (
        SELECT 1 FROM yadro_public_bookings other
        WHERE other.user_id=? AND other.event_id<>? AND other.kind='guest'
          AND other.status IN ('registered','waitlist','attended')
      ))
    RETURNING status`).bind(status, userId, eventId, eventId, catalog.payload, status, userId, eventId).first();
  if (changed) return { ok: true, status: changed.status };

  const current = await db.prepare('SELECT status,kind FROM yadro_public_bookings WHERE user_id=? AND event_id=?')
    .bind(userId, eventId).first();
  if (!current || !['registered', 'attended', 'missed'].includes(current.status)) return { ok: false, reason: 'no_registration' };
  const still = await db.prepare('SELECT payload FROM crm_events WHERE id=?').bind(eventId).first();
  return { ok: false, reason: still?.payload === catalog.payload ? 'guest_conflict' : 'event_changed' };
}

// Only event-specific evidence goes into the funnel. Never infer payment from a URL.
export async function meetingPaths(db,person=null){
  const filter=person?' AND d.id=?':'';
  const signals=await db.prepare(activitySQL+`
    SELECT d.id,d.ts,d.seq,d.ref,d.body,o.event_id FROM crm_dialog d
    LEFT JOIN opens o ON o.seq=d.seq
    WHERE ((d.direction='system' AND (d.ref LIKE 'PUBLIC-%' OR d.ref LIKE 'FLOW-%' OR d.ref LIKE 'STEP-%' OR d.ref LIKE 'PAID-%'))
      OR (d.direction='user' AND d.ref LIKE '%-callback' AND d.body IN ('Нажатие · Да, смогу','Нажатие · Прийти на встречу гостем'))
      OR (d.direction='bot' AND d.body='Вступить в CMO Ядро'))
    ${filter} ORDER BY d.id,d.seq`).bind(...(person?[person]:[])).all();
  const bookings=await db.prepare('SELECT user_id,event_id,registered_at,status,kind FROM yadro_public_bookings WHERE user_id IS NOT NULL'+(person?' AND user_id=?':'')).bind(...(person?[person]:[])).all();
  return buildPaths(signals.results,bookings.results);
}

export function buildPaths(signals,bookings){
  const paths=new Map(),latestLink=new Map();
  function get(id,event){
    const key=id+':'+event;
    if(!paths.has(key))paths.set(key,{id,event,steps:[]});
    return paths.get(key);
  }
  function mark(path,key,ts){
    const known=path.steps.find(s=>s.key===key);
    if(!known)path.steps.push({key,ts});
    else if(Date.parse(ts)<Date.parse(known.ts))known.ts=ts;
    if(key==='link')latestLink.set(path.id,path);
  }
  let current,previous;
  for(const s of signals){
    const {id,ts,ref,body}=s;
    if(id!==previous||ref.startsWith('FLOW-'))current=null;
    previous=id;
    if(ref.startsWith('FLOW-')){
      const prefix='Запустил · Регистрация на встречу Ядра · ';
      if(body.startsWith(prefix)&&EVENT.test(body.slice(prefix.length)))mark(get(id,body.slice(prefix.length)),'start',ts);
      continue;
    }
    if(ref.startsWith('PAID-')){
      const path=latestLink.get(id);
      if(path)mark(path,'paid',ts);
      continue;
    }
    if(ref.startsWith('STEP-')){
      const [,step,event]=ref.split(':');
      current=get(id,event);
      mark(current,step,ts);
      continue;
    }
    if(ref.startsWith('PUBLIC-3-')){
      current=s.event_id?get(id,s.event_id):null;
      if(current)mark(current,'open',ts);
      continue;
    }
    // Older callbacks have no meeting ID. Only use the active registration session.
    if(!current||Date.parse(ts)-Date.parse(current.steps.at(-1).ts)>3600000)continue;
    if(body==='Нажатие · Да, смогу')mark(current,'yes',ts);
    if(body==='Нажатие · Прийти на встречу гостем')mark(current,'guest',ts);
    if(ref.startsWith('PUBLIC-2-'))mark(current,'form',ts);
    if(ref.startsWith('PUBLIC-5-'))mark(current,'interest',ts);
    if(body==='Вступить в CMO Ядро'&&current.steps.some(x=>x.key==='interest'))mark(current,'link',ts);
  }
  for(const b of bookings){
    const path=get(b.user_id,b.event_id);
    path.status=b.status;path.kind=b.kind;
    if(b.status!=='waitlist'&&b.status!=='cancelled'){
      // In older journals the form-complete entry was logged just after the booking commit.
      const form=path.steps.find(s=>s.key==='form');
      const lag=Date.parse(form?.ts)-Date.parse(b.registered_at);
      if(lag>0&&lag<5000)form.ts=b.registered_at;
      mark(path,'booked',b.registered_at);
    }
  }
  return [...paths.values()].map(p=>({...p,steps:p.steps.sort((a,b)=>Date.parse(a.ts)-Date.parse(b.ts))}));
}

// Store the private destination separately from the public Telegram caption.
export function validRecording(e) {
  return /^https:\/\/cmo\.pro\/yadro\/meetings\/[\w-]+\/?$/.test(e.recordingUrl) &&
    typeof e.recordingSummary==='string' && e.recordingSummary.length<=850 &&
    !/(?:https?:|www\.|cmo\.pro)/i.test(e.recordingSummary) &&
    e.recordingSummary.trim().split(/\n\s*\n/).length===3;
}

export function recordingDue(e) {
  return validRecording(e) && e.image
    ? Math.max(Date.parse(e.date)+Math.max(90,Number(e.durationMinutes||60))*60000,Number(e.recordingReadyAt||0))
    : Infinity;
}
