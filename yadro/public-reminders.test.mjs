import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { hasHistoricalVisit, listPublicRegistrants, setPublicAttendance } from './public-events.mjs';
import { runPublicReminders } from './public-reminders.mjs';

const migration = path => readFile(new URL('./migrations/' + path, import.meta.url), 'utf8');
const schemas = await Promise.all(['0002_crm.sql','0005_public_registration.sql','0006_public_reminders.sql'].map(migration));
const DATE = '2026-12-19T10:17:00.000Z';
const BEFORE = '2026-12-18T10:00:00.000Z';
const EVENT = 'public-event';
const START = Date.parse(DATE);
const MORNING = Date.parse('2026-12-19T06:00:00.000Z');
const FIVE = START - 5 * 60_000;
const AFTER = START + 90 * 60_000;

function fixture() {
  const local = new DatabaseSync(':memory:');
  for (const schema of schemas) local.exec(schema);
  const event = (id=EVENT,date=DATE,durationMinutes=60,extra={}) => local.prepare('INSERT OR REPLACE INTO crm_events VALUES(?,?)')
    .run(id,JSON.stringify({id,date,durationMinutes,...extra}));
  const register = (user,status='registered',kind='guest',eventId=EVENT,enrolled=BEFORE) => {
    local.prepare("INSERT OR IGNORE INTO yadro_public_state(user_id,body,revision) VALUES(?,'{}',0)").run(user);
    return local.prepare('INSERT INTO yadro_public_bookings(user_id,event_id,status,kind,registered_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id,event_id) DO UPDATE SET status=excluded.status,kind=excluded.kind,registered_at=excluded.registered_at')
      .run(user,eventId,status,kind,enrolled);
  };
  event();
  const db = {
    prepare(sql) {
      const cursor = local.prepare(sql);
      const query = (...args) => ({
        first: async () => cursor.get(...args) ?? null,
        all: async () => ({results:cursor.all(...args)}),
        run: async () => {
          if (sql.includes('INSERT OR IGNORE INTO yadro_public_reminders')) db.beforeClaim?.();
          return {meta:cursor.run(...args)};
        },
      });
      return {...query(),bind:query};
    },
  };
  const env = {YADRO_REVIEW_DB:db};
  return {env,register,event,local};
}
const tick = (env,deliver,now,scheduledTime=now) => runPublicReminders({scheduledTime},env,deliver,now);

test('one timed delivery per registered user and phase, including concurrent invocations', async () => {
  const {env,register} = fixture();
  register('11');
  register('12','registered','member');
  register('13','cancelled');
  register('14','waitlist');
  register('15','missed');
  register('16','attended','member');
  const sent = [];
  const deliver = async (_env,phase,id,user,time) => sent.push([phase,id,user,time]);
  for (const t of [MORNING,FIVE,AFTER]) await Promise.all([tick(env,deliver,t),tick(env,deliver,t)]);
  const actual = sent.map(row=>row[0]+':'+row[2]).sort();
  assert.deepEqual(actual,['five:11','five:12','morning:11','morning:12']);
  assert.ok(sent.every(row=>row[1]===EVENT&&row[3]===BEFORE));
});

test('rescheduling and cancellation races cannot deliver a stale booking', async () => {
  const {env,register,local} = fixture();
  register('11');
  const delivered = [];
  env.YADRO_REVIEW_DB.beforeClaim = () => {
    local.prepare("UPDATE yadro_public_bookings SET status='cancelled' WHERE user_id='11'").run();
    env.YADRO_REVIEW_DB.beforeClaim = null;
  };
  await tick(env,()=>assert.fail('cancelled booking'),MORNING);
  assert.equal(local.prepare('SELECT count(*) n FROM yadro_public_reminders').get().n,0);
  register('11','registered','guest',EVENT,'2026-12-19T09:00:00.000Z');
  await tick(env,(_env,phase,_id,_user,at)=>delivered.push([phase,at]),FIVE);
  assert.deepEqual(delivered,[['five','2026-12-19T09:00:00.000Z']]);
});

test('does not send reminders when an organizer cancels the entire event',async () => {
  const {env,register,event} = fixture();
  register('11');
  event(EVENT,DATE,60,{cancelled:true});
  for (const t of [MORNING,FIVE,AFTER]) await tick(env,()=>assert.fail('cancelled event'),t);
});

test('ignores future and expired reminder slots and keeps uncertain delivery claimed',async () => {
  const {env,register,local} = fixture();
  register('11');
  await tick(env,()=>assert.fail('early'),FIVE-1);
  await tick(env,()=>assert.fail('late'),START,FIVE);
  await tick(env,()=>{throw Error('Network failed after send');},FIVE);
  await tick(env,()=>assert.fail('duplicate'),FIVE+1);
  assert.equal(local.prepare("SELECT status FROM yadro_public_reminders WHERE user_id='11'").get().status,'failed');
});

test('staff attendance waits until the meeting ends and guest corrections respect existing slots',async () => {
  const {env,register,event,local} = fixture();
  register('11');
  register('12','waitlist');
  register('13','cancelled');
  register('14','registered','member');
  local.prepare("INSERT INTO crm_people(id,name,username) VALUES('11','Тест','fixture')").run();
  assert.equal((await listPublicRegistrants(env,EVENT)).find(p=>p.user_id==='11').name,'Тест');
  assert.equal((await setPublicAttendance(env,'11',EVENT,'attended',START)).reason,'event_in_progress');
  assert.equal((await setPublicAttendance(env,'12',EVENT,'attended',AFTER)).reason,'no_registration');
  assert.equal((await setPublicAttendance(env,'13',EVENT,'attended',AFTER)).reason,'no_registration');
  assert.equal((await setPublicAttendance(env,'14',EVENT,'attended',AFTER)).status,'attended');
  assert.equal((await setPublicAttendance(env,'11',EVENT,'attended',AFTER)).status,'attended');
  event('next');
  assert.throws(()=>register('11','registered','guest','next'),/UNIQUE constraint/);
  assert.equal((await setPublicAttendance(env,'11',EVENT,'missed',AFTER)).status,'missed');
  register('11','registered','guest','next');
  assert.equal((await setPublicAttendance(env,'11',EVENT,'attended',AFTER)).reason,'guest_conflict');
  assert.equal((await setPublicAttendance(env,'11','next','missed',AFTER)).status,'missed');
  assert.equal((await setPublicAttendance(env,'11',EVENT,'attended',AFTER)).status,'attended');
});

test('historical attendance requires a past explicitly free guest visit of Ядро', async () => {
  const record={id:'wa_100_abcde',title:'Встреча сообщества',date:'2026-12-01'};
  const env = value => ({KV:{get:async key=>{assert.equal(key,'workshopattendance:11');return value;}}});
  assert.equal(await hasHistoricalVisit(env([record]),'11',AFTER),false);
  assert.equal(await hasHistoricalVisit(env([{...record,kind:'guest'}]),'11',AFTER),false);
  assert.equal(await hasHistoricalVisit(env([{...record,scope:'cmo-yadro',kind:'member'}]),'11',AFTER),false);
  assert.equal(await hasHistoricalVisit(env([{...record,scope:'cmo-yadro',freeGuest:true,date:'2027-01-01'}]),'11',AFTER),false);
  assert.equal(await hasHistoricalVisit(env([{...record,scope:'cmo-yadro',kind:'guest'}]),'11',AFTER),true);
});

test('admin event lists include unique opens, preserve booking state and never enroll visitors',async()=>{
  const {env,local,register,event}=fixture();
  event(EVENT,DATE,60,{title:'Встреча'});
  event('other',DATE,60,{title:'Встреча'});
  const add=local.prepare('INSERT INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,?,?,?,?)');
  add.run('11','system','FLOW-123','Запустил · Регистрация на встречу Ядра · '+EVENT,BEFORE);
  add.run('11','system','PUBLIC-3-123','Открыл встречу · Старое название',BEFORE);
  add.run('22','system','PUBLIC-3-124:'+EVENT,'Открыл встречу · Встреча',BEFORE);
  add.run('22','system','PUBLIC-3-125:'+EVENT,'Открыл встречу · Встреча',DATE);
  add.run('33','system','PUBLIC-3-126','Открыл встречу · Встреча',DATE);
  const rows=await listPublicRegistrants(env,EVENT);
  assert.deepEqual(rows.map(r=>[r.user_id,r.status,r.opened_at]),[['22','opened',DATE],['11','opened',BEFORE]]);
  assert.deepEqual(await listPublicRegistrants(env,'other'),[]);
  assert.equal(local.prepare('SELECT count(*) n FROM yadro_public_bookings').get().n,0);
  register('22','cancelled');
  register('11');
  assert.deepEqual((await listPublicRegistrants(env,EVENT)).map(r=>r.status),['registered','cancelled']);
});

test('meeting funnel keeps event boundaries, repeated steps, visits and paid import distinct',async()=>{
  const {meetingPaths}=await import('./public-events.mjs');
  const {env,register,local}=fixture();
  const add=local.prepare('INSERT INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,?,?,?,?)');
  const system=(ref,text='')=>add.run('11','system',ref,text,BEFORE);
  system('FLOW-1','Запустил · Регистрация на встречу Ядра · '+EVENT);
  system('PUBLIC-3-1:'+EVENT);
  add.run('11','user','IN-11-2-callback','Нажатие · Да, смогу',BEFORE);
  system('STEP-2:yes:'+EVENT);
  system('PUBLIC-5-3');
  system('PUBLIC-5-4');
  add.run('11','bot','OUT-11-5','Вступить в CMO Ядро',BEFORE);
  system('PUBLIC-3-6:second');
  system('PAID-7');
  register('11','attended','guest','second');
  register('22','waitlist');
  const paths=await meetingPaths(env.YADRO_REVIEW_DB,'11');
  assert.equal(paths.length,2);
  assert.deepEqual(paths[0].steps.map(s=>s.key),['start','open','yes','interest','link','paid']);
  assert.deepEqual(paths[1].steps.map(s=>s.key),['open','booked']);
  assert.equal(paths[1].status,'attended');
  assert.equal((await meetingPaths(env.YADRO_REVIEW_DB)).find(p=>p.id==='22').steps.length,0);
});

test('late recording includes abandoned starts and opens only once, skips cancellations and blocked people',async()=>{
  const {env,register,event,local}=fixture();
  register('11');register('15','cancelled');
  const ready=AFTER+3600000;
  event(EVENT,DATE,60,{image:'cover',recordingReadyAt:ready,recordingUrl:'https://cmo.pro/yadro/meetings/test',recordingSummary:'1\n\n2\n\n3'});
  for(const id of ['11','12','14','15'])local.prepare("INSERT INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,'system','FLOW-1',?,?)").run(id,'Запустил · Регистрация на встречу Ядра · '+EVENT,BEFORE);
  local.prepare("INSERT INTO crm_dialog(id,direction,ref,ts) VALUES('13','system',?,?)").run('PUBLIC-3-7:'+EVENT,BEFORE);
  local.exec("INSERT INTO crm_people(id,blocked) VALUES('14',1)");
  const sent=[],deliver=async(_,phase,eventId,id)=>sent.push(phase+id);
  await tick(env,deliver,ready-1);
  assert.equal(sent.length,0);
  await Promise.all([tick(env,deliver,ready),tick(env,deliver,ready)]);
  await tick(env,deliver,ready+1);
  assert.deepEqual(sent.sort(),['recording11','recording12','recording13']);
});

test('unbooked opens including checkout get morning and final reminders once per meeting',async()=>{
 const {env,register,local}=fixture();
 for(const user of ['11','12','13','14','15']){
  local.prepare("INSERT INTO crm_dialog(id,direction,ref,ts) VALUES(?,'system',?,?)").run(user,'PUBLIC-3-7:'+EVENT,user==='15'?new Date(MORNING+60000).toISOString():BEFORE);
 }
 local.prepare("INSERT INTO crm_dialog(id,direction,ref,ts) VALUES('11','system',?,?)").run('STEP-8:link:'+EVENT,BEFORE);
 local.prepare("INSERT INTO crm_dialog(id,direction,ref,ts) VALUES('14','system',?,?)").run('STEP-8:cancel_form:'+EVENT,BEFORE);
 register('13','cancelled');
 const sent=[],deliver=async(_,phase,eventId,id)=>sent.push(phase+id);
 await Promise.all([tick(env,deliver,MORNING),tick(env,deliver,MORNING)]);
 register('12');
 await tick(env,deliver,START-1800001);
 await tick(env,deliver,START-1800000);
 await tick(env,deliver,START-60000);
 await tick(env,deliver,START);
 assert.deepEqual(sent.sort(),['five12','invite3011','invite3015','inviteMorning11','inviteMorning12']);
});
