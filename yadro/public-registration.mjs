import {eventPlan} from './form-followups.mjs';
import {readYadroLinks} from './admin-v2.mjs';
import {previousProfile} from './legacy-profile.js';
import {recordingDue,hasHistoricalVisit} from './public-events.mjs';
import {isPublicEvent, publicCatalogScreen, snapshotPublicEvents} from './public-catalog.js';
import {beginForm, discardRestart, change, escape, normalizeFlow, openEvent, screens} from './owner-preview/funnel.js';
import {calendarURL, crmStage, origin, postCard, tg, transcribe} from './owner-preview/transport.js';

const fields = ['project','issue','help'];
const inputs = [...fields,'profile_review'];
const allowed = {
  catalog:['yadro_choose'], event:['check'], gate:['guest','join'], restricted:['join'],
  project:['restart_form','cancel_form'], issue:['restart_form','cancel_form'], help:['restart_form','cancel_form'],
  profile_review:['confirm_profile','restart_form','cancel_form'], existing:['existing'], cancelled:['calendar'],
  member:['calendar'], about:['offer'], past:['calendar','about'], unavailable:['calendar'],
};
const office = origin + '/app';
const EVENT_ID = /^[a-zA-Z0-9_-]{1,36}$/;
const USER_ID = /^[1-9]\d{0,15}$/;
const stamp = date => Date.parse(date).toString(36);
const stmt = (db,sql,...params) => db.prepare(sql).bind(...params);
const ack = (env,c,text) => tg(env,'answerCallbackQuery',{callback_query_id:c.id,...(text?{text}:{})}).catch(()=>{});
const speak = (env,id,text) => tg(env,'sendMessage',{chat_id:id,text});
const stale = 'Открой последнюю карточку или снова перейди по ссылке на встречу.';

function cleanEvent(event) {
  let zoom = '';
  try {
    const url = new URL(event.zoom);
    if(url.protocol==='https:' && !url.username && !url.password &&
       !/\/(?:test|demo|example|placeholder)\/?$/i.test(url.pathname) &&
       !/(^|\.)example\.(?:com|org|net)$/i.test(url.hostname))zoom=url.href;
  } catch {}
  return {...event,zoom};
}
async function catalog(env) {
  // Avoid copying every cover (which may be an uploaded image) into Worker memory.
  const {results}=await env.YADRO_REVIEW_DB.prepare("SELECT json_remove(payload,'$.image','$.recordingUrl') AS item FROM crm_events WHERE json_valid(payload)").all();
  return results.map(r=>cleanEvent(JSON.parse(r.item))).filter(e=>isPublicEvent(e,0));
}
async function cover(env,event) {
  if(!event)return;
  const row=await stmt(env.YADRO_REVIEW_DB,"SELECT json_extract(payload,'$.image') AS image FROM crm_events WHERE id=?",event.id).first();
  event.image=row?.image||'';
}
async function state(env,id,create=false) {
  const db=env.YADRO_REVIEW_DB;
  if(create)await stmt(db,'INSERT OR IGNORE INTO yadro_public_state(user_id) VALUES(?)',id).run();
  const row=await stmt(db,'SELECT body,revision FROM yadro_public_state WHERE user_id=?',id).first();
  if(!row)return null;
  const s=JSON.parse(row.body), flow=normalizeFlow(s.flow);
  const {results}=await stmt(db,'SELECT event_id,status,kind,registered_at FROM yadro_public_bookings WHERE user_id=?',id).all();
  for(const b of results){
    flow.bookings[b.event_id]=b.status;
    flow.bookingTypes[b.event_id]=b.kind;
    flow.registeredAt[b.event_id]=b.registered_at;
  }
  flow.guestUsed=results.some(b=>b.kind==='guest'&&b.status==='attended');
  return {...s,flow,revision:row.revision};
}
const nameWords = name => String(name || '').toLowerCase().replaceAll('ё','е').match(/[\p{L}]+/gu) || [];

async function importedAnswers(db,id,from) {
  const linked=await stmt(db,'SELECT answers FROM event_form_import WHERE telegram_id=?',id).first();
  if (linked) return JSON.parse(linked.answers);
  if (!from.username) return {};
  const username=from.username.toLowerCase();
  const candidate=await stmt(db,'SELECT name FROM event_form_import WHERE username=? AND telegram_id IS NULL',username).first();
  if (!candidate) return {};
  const names=nameWords(from.first_name+' '+(from.last_name||''));
  const expected=nameWords(candidate.name);
  if (!expected.length || !expected.every(word=>names.includes(word))) return {};
  const bound=await stmt(db,'UPDATE OR IGNORE event_form_import SET telegram_id=? WHERE username=? AND telegram_id IS NULL RETURNING answers',id,username).first();
  return bound ? JSON.parse(bound.answers) : {};
}
async function coreMember(env,user,person){
  if(user){
    const stopped=await env.KV.get('users:stopped','json')||[];
    return user.approved===true && !user.stoppedAt && !stopped.some(email=>String(email).toLowerCase()===String(user.email||'').toLowerCase());
  }else return Boolean(person?.core_joined && person.stage===6);
}
async function access(env,id,f,from) {
  const [person,user,legacy]=await Promise.all([
    stmt(env.YADRO_REVIEW_DB,'SELECT stage,core_joined,answers FROM crm_people WHERE id=?',id).first(),
    env.KV.get('user:'+id,'json'), hasHistoricalVisit(env,id),
  ]);
  f.member=await coreMember(env,user,person);
  f.guestUsed ||= legacy;
  if(f.member || f.previousProfile)return;
  let saved={}; try{saved=JSON.parse(person?.answers||'{}');}catch{}
  const old=fields.some(k=>!f.profile[k]&&!saved[k])?await previousProfile(env.KV,id):{};
  const imported=fields.some(k=>!f.profile[k]&&!saved[k]&&!old[k])?await importedAnswers(env.YADRO_REVIEW_DB,id,from):{};
  for(const k of fields)if(!f.profile[k])f.profile[k]=String(saved[k]||old[k]||imported[k]||'').slice(0,1200);
}
function packed(s) {
  const {revision,flow:f,...meta}=s;
  return JSON.stringify({...meta,flow:{eventId:f.eventId,step:f.step,profile:f.profile,previousProfile:f.previousProfile,introPending:f.introPending,questionCount:f.questionCount,member:f.member}});
}
function copyBookings(f) {
  return Object.fromEntries(Object.keys(f.bookings).map(id=>[id,{status:f.bookings[id],kind:f.bookingTypes[id],at:f.registeredAt[id]}]));
}
// The compare-and-swap and the booking change share one D1 transaction. The
// per-write token prevents a losing state update from modifying the booking.
async function save(env,id,s,before) {
  const db=env.YADRO_REVIEW_DB,f=s.flow;
  const eid=Object.keys(f.bookings).find(k=>before[k]?.status!==f.bookings[k]||before[k]?.at!==f.registeredAt[k]);
  const params=[], guards=[];
  if(eid){
    if(before[eid]){
      guards.push('EXISTS(SELECT 1 FROM yadro_public_bookings WHERE user_id=? AND event_id=? AND status=? AND registered_at=?)');
      params.push(id,eid,before[eid].status,before[eid].at);
    }else{
      guards.push('NOT EXISTS(SELECT 1 FROM yadro_public_bookings WHERE user_id=? AND event_id=?)');params.push(id,eid);
    }
    if(f.bookings[eid]!=='cancelled'){
      guards.push("EXISTS(SELECT 1 FROM crm_events WHERE id=? AND julianday(json_extract(payload,'$.date'))>julianday('now') AND coalesce(json_extract(payload,'$.cancelled'),0)=0 AND coalesce(json_extract(payload,'$.published'),1)=1 AND coalesce(json_extract(payload,'$.draft'),0)=0 AND coalesce(json_extract(payload,'$.demo'),0)=0 AND coalesce(json_extract(payload,'$.test'),0)=0)");
      params.push(eid);
      if(f.bookingTypes[eid]==='guest'){
        guards.push("NOT EXISTS(SELECT 1 FROM yadro_public_bookings WHERE user_id=? AND event_id<>? AND kind='guest' AND status IN ('registered','waitlist','attended'))");
        params.push(id,eid);
      }
    }else if(before[eid]?.status==='registered'){
      guards.push("EXISTS(SELECT 1 FROM crm_events WHERE id=? AND julianday(json_extract(payload,'$.date'))>julianday('now'))");
      params.push(eid);
    }
  }
  s.tx=crypto.randomUUID();
  const q=[stmt(db,'UPDATE yadro_public_state SET body=?,revision=revision+1 WHERE user_id=? AND revision=?'+guards.map(g=>' AND '+g).join(''),packed(s),id,s.revision,...params)];
  if(eid)q.push(stmt(db,`INSERT INTO yadro_public_bookings(user_id,event_id,status,kind,registered_at)
    SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM yadro_public_state WHERE user_id=? AND json_extract(body,'$.tx')=?)
    ON CONFLICT(user_id,event_id) DO UPDATE SET status=excluded.status,kind=excluded.kind,registered_at=excluded.registered_at`,
    id,eid,f.bookings[eid],f.bookingTypes[eid],f.registeredAt[eid],id,s.tx));
  q.push(eventPlan(env,id,s));
  const result=await db.batch(q);
  if(!result[0].meta.changes)return false;
  s.revision++;return true;
}
function list(s,events) {
  s.snapshot=snapshotPublicEvents(events);s.flow.step='catalog';s.flow.eventId=null;
}
function cbFor(s,action,reminder) {
  const eid=s.flow.eventId, tag=stamp(s.flow.registeredAt[eid]);
  if(action.startsWith('cancel:'))return 'yp:b:'+eid+':'+tag+':c';
  if(reminder==='after')return 'yp:b:'+eid+':'+tag+':'+({calendar:'l',about:'a',join:'j'}[action]);
  return 'yp:'+s.revision.toString(36)+':'+action;
}
function rows(s,buttons,phase) {
  return (buttons||[]).map(b=>[b.action==='cabinet'?{text:b.label,web_app:{url:office}}:
    b.url?{text:b.label,url:b.url}:{text:b.label,callback_data:cbFor(s,b.action,phase)}]);
}
async function cards(env,s,events) {
  const f=s.flow,step=f.step,e=events.find(event=>event.id===f.eventId);
  if(step==='catalog'||step==='choosing')return [publicCatalogScreen(s.snapshot||[],office,{choose:step==='choosing'})];
  if(step==='unavailable')return [{title:'Запись на эту встречу закрыта',text:'Посмотри ближайшие встречи CMO Ядра.',buttons:[{label:'Посмотреть встречи',action:'calendar'},{label:'Личный кабинет',action:'cabinet'}]}];
  if(step==='past')return [{title:'Встреча уже началась',text:'Запись на прошедшую встречу сохраняется. Организатор отметит, кто присутствовал.',buttons:[{label:'Ближайшие встречи',action:'calendar'},{label:'О CMO Ядре',action:'about'}]}];
  const links=await readYadroLinks(env);
  if(['event','confirmed','morning'].includes(step))await cover(env,e);
  const apple=['confirmed','morning'].includes(step)?await calendarURL(env,e):'';
  const result=screens(f,events,links,apple);
  if(e&&!e.zoom){
    if(step==='confirmed'||step==='morning')result[0].text+='\n\nСсылка на Zoom появится перед встречей.';
    if(step==='five'){result[0].title='🔴 Встреча начинается';result[0].text=escape(e.title)+'\nСсылки на Zoom пока нет. Уточни её у организатора.';if(links.contact)result[0].text+=' <a href="'+escape(links.contact)+'">Написать</a>';}
  }
  if(step==='after' && f.bookings[f.eventId]!=='attended')result[0].title='Встреча завершилась';
  return result;
}
async function deliverView(env,id,s,events,editId,phase,beforeSend) {
  for(const card of await cards(env,s,events)){
    if(beforeSend && !await beforeSend())return false;
    const keyboard=rows(s,card.buttons,phase);
    if(editId)await tg(env,'editMessageText',{chat_id:id,message_id:editId,text:'<b>'+escape(card.title)+'</b>\n\n'+card.text,parse_mode:'HTML',reply_markup:{inline_keyboard:keyboard}});
    else await postCard(env,id,card,keyboard);
  }
  return true;
}
function allowedAction(s,action) {
  if(s.flow.step==='choosing')return action.startsWith('yadro_pick_')&&s.snapshot?.some(e=>'yadro_pick_'+e.id===action);
  if(action==='resume_form')return inputs.includes(s.flow.step);
  return allowed[s.flow.step]?.includes(action);
}
function verify(f,e) {
  if(!f.member && f.guestUsed){f.step='restricted';return;}
  if(['registered','waitlist'].includes(f.bookings[e.id])){f.step=f.bookings[e.id]==='registered'?'confirmed':'waitlist';return;}
  if(f.member){beginForm(f,e);return;}
  f.step='gate';
}
function noteStage(env,id,stage,update,title,answers) {
  return crmStage(env,id,stage,'PUBLIC-'+stage+'-'+update,title,answers);
}
async function dispatchTransition(env,id,s,events) {
  const d=s.delivery;
  if(d.event)await noteStage(env,id,3,d.update+':'+s.flow.eventId,'Открыл встречу · '+d.event);
  if(d.answers)await noteStage(env,id,2,d.update,'Заполнил анкету на встречу',s.flow.profile);
  if(d.booking)await noteStage(env,id,4,d.update,'Запись на встречу подтверждена · '+d.booking);
  if(d.interest)await noteStage(env,id,5,d.update,'Запросил условия CMO Ядра');
  await deliverView(env,id,s,events,d.edit);
  if(d.signal && s.flow.eventId){
    const labels={cancel_form:'Отменил заполнение анкеты',yes:'Подтверждена готовность прийти',guest:'Выбран гостевой доступ',link:'Отправлена ссылка на оплату',interest:'Открыты условия Ядра',form:'Анкета для встречи готова'};
    try{
      await stmt(env.YADRO_REVIEW_DB,"INSERT OR IGNORE INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,'system',?,?,?)",
      id,'STEP-'+d.update+':'+d.signal+':'+s.flow.eventId,labels[d.signal],d.signal==='link'?new Date().toISOString():d.started).run();
    }catch{console.error('Meeting analytics unavailable');}
  }
  if(d.payment && env.ADMIN_ID)await speak(env,env.ADMIN_ID,'Отправлена ссылка на вступление в CMO Ядро: '+d.payment+' (Telegram ID '+id+').');
  await stmt(env.YADRO_REVIEW_DB,"UPDATE yadro_public_state SET body=json_remove(body,'$.delivery') WHERE user_id=? AND revision=?",id,s.revision).run();
}
// A duplicate webhook may arrive while the first one is still sending. A
// bounded lease permits recovery after Worker termination; Telegram itself
// does not offer a send idempotency key following a network timeout.
async function deliverTransition(env,id,s,events) {
  const db=env.YADRO_REVIEW_DB,now=Date.now();
  const claim=await stmt(db,`UPDATE yadro_public_state SET body=json_set(body,'$.delivery.claimed',?)
    WHERE user_id=? AND revision=? AND json_extract(body,'$.delivery.update')=?
    AND coalesce(json_extract(body,'$.delivery.claimed'),0)<?`,now,id,s.revision,s.delivery.update,now-90000).run();
  if(!claim.meta.changes)return;
  try{await dispatchTransition(env,id,s,events);}catch(err){
    await stmt(db,"UPDATE yadro_public_state SET body=json_remove(body,'$.delivery.claimed') WHERE user_id=? AND revision=? AND json_extract(body,'$.delivery.claimed')=?",id,s.revision,now).run();
    throw err;
  }
}
export async function publicUpdate(u,env) {
  const m=u.message,c=u.callback_query,from=m?.from||c?.from,chat=m?.chat||c?.message?.chat;
  const id=String(from?.id||'');
  if(!USER_ID.test(id)||chat?.type!=='private'||String(chat.id)!==id||from.is_bot||!env.YADRO_REVIEW_DB)return false;
  const recording=/^yp:(recording|recordpay):([a-zA-Z0-9_-]{1,36})$/.exec(c?.data||'');
  if(recording){
    await ack(env,c);
    await recordingClick(env,id,from,recording[2],recording[1]==='recordpay',u.update_id);
    return true;
  }
  const text=m?.text?.trim()||'';
  const entry=/^\/start(?:@cmo_razbory_bot)?\s+yadro_(events|event_([a-zA-Z0-9_-]{1,36}))$/i.exec(text);
  if(!entry && (text.startsWith('/') || (c&&!c.data?.startsWith('yp:')))){
    // Leave all other bot scenarios and their text-input handlers in control.
    await stmt(env.YADRO_REVIEW_DB,`UPDATE yadro_public_state SET body=json_set(json_remove(body,'$.delivery'),'$.active',json('false')),revision=revision+1
      WHERE user_id=? AND json_extract(body,'$.active')=1`,id).run();
    return false;
  }
  if(!entry&&!c&&!text&&!m?.voice)return false;
  const s=await state(env,id,!!entry);
  if(!s){if(c){await ack(env,c,stale);return true;}return false;}
  const update=String(u.update_id);
  if(s.seen?.includes(update)){
    if(c)await ack(env,c);
    if(s.delivery?.update===update)await deliverTransition(env,id,s,await catalog(env));
    return true;
  }
  let action,value,edit,scoped;
  if(c){
    const wire=String(c.data).split(':');
    if(wire[1]==='b' && wire.length===5 && EVENT_ID.test(wire[2])){
      const [, ,eventId,token,command]=wire;
      const status=s.flow.bookings[eventId],supported=command==='c'?['registered','waitlist']:['registered','attended'];
      if(stamp(s.flow.registeredAt[eventId])===token && supported.includes(status)){
        scoped=eventId;action=({c:'cancel',l:'calendar',a:'about',j:'join'})[command];
      }
    }else if(s.active && wire[1]===s.revision.toString(36)){
      const selected=wire.slice(2).join(':');
      if(allowedAction(s,selected))action=selected;
    }
    await ack(env,c,action?null:stale);if(!action)return true;
  }else if(!entry){
    if(!s.active||!inputs.includes(s.flow.step))return false;
    action='text';value=text;
    if(m.voice){
      try{value=await transcribe(env,m.voice);}catch{await speak(env,id,'Не удалось распознать голосовое. Напиши текстом или запиши ещё раз.');return true;}
    }
  }
  const events=await catalog(env),f=s.flow,before=copyBookings(f);
  const d={update,started:new Date().toISOString()};s.delivery=d;s.active=true;
  const target=entry?.[2]||((action||'').startsWith('yadro_pick_')?action.slice(11):null);
  if(entry||target){
    discardRestart(f);
    if(!target)list(s,events);
    else if(!events.some(e=>e.id===target&&isPublicEvent(e))){f.eventId=null;f.step='unavailable';}
    else{openEvent(f,target,events);d.event=events.find(e=>e.id===target).title;}
  }else if(action==='yadro_choose'){
    f.step='choosing';d.edit=c.message.message_id;
  }else if(action==='calendar')list(s,events);
  else{
    if(scoped)f.eventId=scoped;
    const event=events.find(e=>e.id===f.eventId);
    if(action==='cancel'){
      if(!event||(!isPublicEvent(event)&&f.bookings[scoped]==='registered'))f.step='past';
      else change(f,action,scoped,events);
    }else if(['check','guest','text','confirm_profile','restart_form','resume_form'].includes(action)){
      if(!isPublicEvent(event))f.step='unavailable';
      else{
        let transient;
        try{
          if(action==='check')transient=await speak(env,id,'Проверяю, есть ли у тебя доступ к встречам…');
          await Promise.all([access(env,id,f,from),transient?new Promise(r=>setTimeout(r,1050)):null]);
        }finally{if(transient?.message_id)await tg(env,'deleteMessage',{chat_id:id,message_id:transient.message_id}).catch(()=>{});}
        if(action==='check'||f.member)verify(f,event);
        else if(!f.member&&f.guestUsed)f.step='restricted';
        else change(f,action,value,events);
        if(!f.member&&['text','confirm_profile'].includes(action)&&['confirmed','waitlist'].includes(f.step))d.answers=true;
        if(f.step==='confirmed'&&before[event.id]?.status!=='registered')d.booking=event.title;
      }
    }else{
      if(['join','about','offer'].includes(action))await access(env,id,f,from);
      change(f,action,value,events);
      if(action==='join'||action==='offer')d.interest=true;
      if(f.step==='checkout')d.payment=[from.first_name,from.last_name,from.username&&'@'+from.username].filter(Boolean).join(' ')||id;
      if(action==='existing'&&!isPublicEvent(events.find(e=>e.id===f.eventId)))f.step='past';
    }
  }
  if(f.step!=='unavailable'){
    if(action==='cancel_form')d.signal='cancel_form';
    if(action==='check')d.signal='yes';
    if(action==='guest')d.signal='guest';
    if(d.answers)d.signal='form';
    if(d.interest)d.signal=d.payment?'link':'interest';
  }
  if(d.event||d.signal==='yes')d.inviteStart=events.find(e=>e.id===f.eventId)?.date;
  s.seen=[...(s.seen||[]).slice(-23),update];
  if(!await save(env,id,s,before)){
    await speak(env,id,'Данные записи изменились. Открой актуальную афишу: /start yadro_events');return true;
  }
  await deliverTransition(env,id,s,events);return true;
}
export async function publicDeliver(env,phase,eventId,userId,registeredAt) {
  const id=String(userId);
  if(!USER_ID.test(id)||!EVENT_ID.test(eventId))return false;
  if(phase==='inviteMorning'||phase==='invite30'){
    const row=await stmt(env.YADRO_REVIEW_DB,`SELECT json_remove(payload,'$.image','$.zoom','$.recordingUrl') item
      FROM crm_events WHERE id=? AND NOT EXISTS(SELECT 1 FROM yadro_public_bookings WHERE user_id=? AND event_id=?)
      AND NOT EXISTS(SELECT 1 FROM channel_membership WHERE user_id=? AND subscribed=0)`,eventId,id,eventId,id).first();
    const e=row&&JSON.parse(row.item);
    if(!isPublicEvent(e)||e.date!==registeredAt)return false;
    const s=await state(env,id);
    const step=s?.active&&s.flow.eventId===eventId?s.flow.step:null;
    const resume=inputs.includes(step);
    const action=resume?'resume_form':step==='gate'?'guest':step==='event'?'check':null;
    const button=action?{text:resume?'Продолжить анкету':action==='guest'?'Прийти гостем':'Да, смогу',callback_data:cbFor(s,action)}:
      {text:'Продолжить регистрацию',url:'https://t.me/cmo_razbory_bot?start=yadro_event_'+eventId};
    const time=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'}).format(new Date(e.date));
    const title=phase==='inviteMorning'?'🗓 Сегодня в '+time+' МСК':'🔴 Скоро начинаем · '+time+' МСК';
    const prompt=resume?'Осталось закончить анкету, чтобы получить ссылку на встречу.':'Твоя запись пока не подтверждена. Сможешь прийти?';
    if(!isPublicEvent(e))return false;
    await postCard(env,id,{title,text:'<b>'+escape(e.title)+'</b>\n\n'+prompt},[[button]]);
    return true;
  }
  if(phase==='recording'){
    const e=await recordingEvent(env,eventId);
    if(!e)return false;
    await postCard(env,id,{title:'Хотите получить запись?',text:escape(e.recordingSummary),image:e.image},
      [[{text:'Получить запись',callback_data:'yp:recording:'+eventId}]]);
    return true;
  }
  if(!['morning','five'].includes(phase))return false;
  const events=await catalog(env);
  if(!events.some(e=>e.id===eventId))return false;
  const s=await state(env,id);
  const eligible=status=>status==='registered'||(phase==='after'&&status==='attended');
  if(!s||!eligible(s.flow.bookings[eventId])||s.flow.registeredAt[eventId]!==registeredAt)return false;
  s.flow.eventId=eventId;s.flow.step=phase;
  return deliverView(env,id,s,events,null,phase,async()=>{
    const row=await stmt(env.YADRO_REVIEW_DB,`SELECT b.status,b.registered_at,json_remove(e.payload,'$.image') AS item
      FROM yadro_public_bookings b JOIN crm_events e ON e.id=b.event_id WHERE b.user_id=? AND b.event_id=?`,id,eventId).first();
    if(!row||!eligible(row.status)||row.registered_at!==registeredAt)return false;
    const event=JSON.parse(row.item);
    return isPublicEvent(event,0) && events.find(e=>e.id===eventId).date===event.date;
  });
}

async function recordingEvent(env,eventId){
  const row=await stmt(env.YADRO_REVIEW_DB,'SELECT payload FROM crm_events WHERE id=?',eventId).first();
  const e=row&&JSON.parse(row.payload);
  return isPublicEvent(e,0)&&e.id===eventId&&recordingDue(e)<=Date.now()?e:null;
}

// Recording buttons outlive the current registration. Never replace a live form.
async function recordingClick(env,id,from,eventId,pay,update){
  const e=await recordingEvent(env,eventId);
  if(!e)return speak(env,id,'Сейчас запись недоступна. Попробуй позже.');
  const person=await stmt(env.YADRO_REVIEW_DB,'SELECT stage,core_joined FROM crm_people WHERE id=?',id).first();
  if(await coreMember(env,await env.KV.get('user:'+id,'json'),person)){
    return postCard(env,id,{title:e.title,text:'<a href="'+escape(e.recordingUrl)+'">Смотреть запись</a>'},[]);
  }
  const flow={...normalizeFlow(),eventId,step:pay?'checkout':'about'};
  const [card]=screens(flow,[e],await readYadroLinks(env),'');
  if(!pay)card.text='Запись «'+escape(e.title)+'» доступна участникам CMO Ядра.\n\n'+card.text;
  const keyboard=rows({flow,revision:0},card.buttons);
  for(const [button] of keyboard)if(button.callback_data)button.callback_data='yp:recordpay:'+eventId;
  await postCard(env,id,card,keyboard);
  await noteStage(env,id,5,update+':'+eventId,pay?'Открыл оплату Ядра':'Открыл условия доступа к записи');
  if(pay){
    const name=[from.first_name,from.last_name,from.username&&'@'+from.username].filter(Boolean).join(' ')||id;
    if(env.ADMIN_ID)await speak(env,env.ADMIN_ID,'Отправлена ссылка на вступление в CMO Ядро: '+name+' (Telegram ID '+id+').');
    await stmt(env.YADRO_REVIEW_DB,"INSERT OR IGNORE INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,'system',?,?,?)",
      id,'STEP-'+update+':link:'+eventId,'Отправлена ссылка на оплату',new Date().toISOString()).run();
  }
}
