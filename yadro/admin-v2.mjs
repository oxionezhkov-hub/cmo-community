import {connectResident,residentData,decide,live,residentList,candidate} from './residents.mjs';
import {validRecording, meetingPaths, listUserEvents, listPublicRegistrants, setPublicAttendance} from './public-events.mjs';
import { browserAdminAuthenticated, browserAdminAuthRoute, browserAdminWriteAllowed } from './admin-login.mjs';

// Server-only adapter for the CRM tab. The public HTML shell contains no account data.
const API = '/yadro-admin/api/';
const USER_ID = /^[1-9]\d{0,15}$/;
const EVENT_ID = /^[a-zA-Z0-9_-]{1,36}$/;
const TELEGRAM_FILE = /^[\w-]{12,512}$/;
const MAX_IMAGE = 600 * 1024;
const EVENT_BODY = 900 * 1024;
const DIALOG_PAGE = 60;
const LINKS_KEY = 'yadro:links';
const DEFAULT_PAYMENT = 'https://edsofa.ai/sb/htG';
const DEFAULT_CONTACT = 'https://t.me/oleg_ezhkov';
const encoder = new TextEncoder();
const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};
class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new Problem(status, message); };
const json = (data, status = 200) => Response.json(data, {status,headers:privateHeaders});

async function bodyJSON(request, limit) {
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) fail(415,'Нужен JSON.');
  if (Number(request.headers.get('Content-Length')) > limit) fail(413,'Файл или запрос слишком большой.');
  if (!request.body) fail(400,'Пустой запрос.');
  const reader = request.body.getReader(), chunks=[];
  let size=0;
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    size+=value.length;
    if (size>limit) {await reader.cancel(); fail(413,'Файл или запрос слишком большой.');}
    chunks.push(value);
  }
  const combined=new Uint8Array(size);
  let offset=0;
  for(const chunk of chunks){combined.set(chunk,offset);offset+=chunk.length;}
  let body;
  try { body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(combined)); } catch { fail(400,'Некорректный JSON.'); }
  if (!body||typeof body!=='object'||Array.isArray(body)) fail(400,'Нужен объект.');
  return body;
}

function cleanString(value,limit,field) {
  if (typeof value !== 'string' || value.length>limit) fail(422,'Проверь поле «'+field+'».');
  return value.trim();
}
function https(value) {
  try {const x=new URL(value);return x.protocol==='https:' && !x.username && !x.password;}catch{return false;}
}
function validLink(value) {
  return typeof value==='string' && value.length<=2048 && /^https:\/\/[^\s]+$/i.test(value) && https(value);
}
export async function readYadroLinks(env) {
  const saved=await env.KV?.get(LINKS_KEY,'json');
  const configuredContact=String(env.YADRO_CONTACT_URL||'').trim();
  const contact=validLink(configuredContact)?configuredContact:DEFAULT_CONTACT;
  return {
    payment:validLink(saved?.payment)?saved.payment:DEFAULT_PAYMENT,
    contact:saved?.contact===''||validLink(saved?.contact)?saved.contact:contact,
    image:validLink(saved?.image)?saved.image:'',
    video:typeof saved?.video==='string'&&TELEGRAM_FILE.test(saved.video)?saved.video:'',
  };
}
async function linksAPI(request,env) {
  if(!['GET','PUT'].includes(request.method))fail(405,'Метод не поддерживается.');
  if(!env.KV)fail(503,'Хранилище ссылок недоступно.');
  if(request.method==='GET')return json({links:await readYadroLinks(env)});
  const raw=await bodyJSON(request,16*1024);
  const links={
    payment:cleanString(raw.payment,2048,'Ссылка на оплату'),
    contact:cleanString(raw.contact??'',2048,'Контакт'),
    image:cleanString(raw.image??'',2048,'Изображение Ядра'),
    video:cleanString(raw.video??'',512,'Видеокружок'),
  };
  if(!validLink(links.payment))fail(422,'Укажи HTTPS-ссылку на оплату.');
  if(links.contact&&!validLink(links.contact))fail(422,'Укажи HTTPS-ссылку для контакта.');
  if(links.image&&!validLink(links.image))fail(422,'Укажи HTTPS-ссылку на изображение Ядра.');
  if(links.video&&!TELEGRAM_FILE.test(links.video))fail(422,'Укажи Telegram file_id видеокружка.');
  await env.KV.put(LINKS_KEY,JSON.stringify(links));
  return json({links});
}
function picture(value) {
  if(!value) return '';
  if(typeof value!=='string') fail(422,'Некорректное изображение.');
  if(value.startsWith('data:')) {
    if(value.length>Math.ceil(MAX_IMAGE/3)*4+64) fail(413,'Изображение должно быть меньше 600 КБ.');
    const m=/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if(!m || m[2].length%4!==0) fail(422,'Поддерживаются JPEG, PNG и WebP.');
    let bin;
    try{bin=atob(m[2]);}catch{fail(422,'Не удалось прочитать изображение.');}
    if(bin.length>MAX_IMAGE) fail(413,'Изображение должно быть меньше 600 КБ.');
    const valid=m[1]==='jpeg'?bin.startsWith('\xff\xd8\xff'):m[1]==='png'?bin.startsWith('\x89PNG\r\n\x1a\n'):bin.startsWith('RIFF')&&bin.slice(8,12)==='WEBP';
    if(!valid) fail(422,'Формат файла не совпадает с изображением.');
    return value;
  }
  if(value.length<=2048 && (https(value)||/^\/(?:official-media|images|studio-media)\/[a-z\d_.-]+$/i.test(value))) return value;
  fail(422,'Укажи HTTPS-ссылку на изображение или загрузи файл.');
}
function cleanEvent(raw) {
  if(!raw||typeof raw!=='object'||!EVENT_ID.test(raw.id||'')) fail(422,'Некорректный идентификатор встречи.');
  const event={...raw};
  event.title=cleanString(event.title,250,'Название');
  if(!event.title) fail(422,'Нужно название встречи.');
  const date=new Date(event.date);
  if(typeof event.date!=='string'||!Number.isFinite(date.getTime())) fail(422,'Нужна дата встречи с часовым поясом.');
  event.date=date.toISOString();
  for(const [field,limit] of Object.entries({speaker:250,bio:3000,description:6000})) event[field]=cleanString(event[field]??'',limit,field);
  event.zoom=cleanString(event.zoom??'',2048,'Zoom');
  if(event.zoom && !https(event.zoom)) fail(422,'Ссылка на встречу должна начинаться с https://.');
  event.image=picture(event.image);
  if(event.recordingUrl || event.recordingSummary){
    if(!validRecording(event)||!event.image)fail(422,'Для рассылки нужны обложка, ссылка https://cmo.pro/yadro/meetings/… и три абзаца без ссылок до 850 символов.');
  }
  if(event.durationMinutes!=null){
    const duration=Number(event.durationMinutes);
    if(!Number.isInteger(duration)||duration<1||duration>1440) fail(422,'Проверь длительность встречи.');
    event.durationMinutes=duration;
  }
  if(event.waitlist!=null && typeof event.waitlist!=='boolean') fail(422,'Некорректный признак листа ожидания.');
  // Retain approved existing fields when editing a meeting, including bot copy overrides.
  if(encoder.encode(JSON.stringify(event)).length>EVENT_BODY) fail(413,'Карточка встречи слишком большая.');
  return event;
}
function personID(value) {
  const id=String(value??'');
  if(!USER_ID.test(id)) fail(400,'Нужен идентификатор пользователя Telegram.');
  return id;
}
function publicPerson(row) {
  let answers={};
  try {answers=JSON.parse(row.answers||'{}');}catch{}
  return {...row,answers,avatar:API+'avatar?id='+encodeURIComponent(row.id)};
}
const columns='id,name,username,bio,answers,stage,blocked,last_active,group_seen,form_done,event_interest,event_confirmed,core_interest,core_joined';
async function eventsAPI(request, db) {
  if(request.method==='GET'){
    const {results}=await db.prepare("SELECT payload FROM crm_events ORDER BY json_extract(payload,'$.date'),id").all();
    return json({events:results.map(r=>JSON.parse(r.payload))});
  }
  if(request.method!=='PUT')fail(405,'Метод не поддерживается.');
  const body=await bodyJSON(request,EVENT_BODY);const event=cleanEvent(body.event||body);
  delete event.recordingReadyAt;
  if(validRecording(event)){
    const old=await db.prepare("SELECT json_extract(payload,'$.recordingReadyAt') ready FROM crm_events WHERE id=?").bind(event.id).first();
    event.recordingReadyAt=old?.ready||Date.now();
  }
  await db.prepare('INSERT INTO crm_events(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').bind(event.id,JSON.stringify(event)).run();
  return json({event});
}
async function registrationsAPI(request,env,url) {
  const event=url.searchParams.get('event');
  if(!EVENT_ID.test(event||''))fail(400,'Некорректная встреча.');
  if(request.method==='GET'){
    const people=await listPublicRegistrants(env,event);
    return json({people});
  }
  if(request.method!=='POST')fail(405,'Метод не поддерживается.');
  const body=await bodyJSON(request,2048);
  if(!['attended','missed'].includes(body.status))fail(422,'Выбери отметку посещения.');
  const result=await setPublicAttendance(env,personID(body.id),event,body.status);
  if(!result.ok)fail(409,'Отметку не удалось изменить. Обнови список и проверь время встречи.');
  return json({status:result.status});
}
async function usersAPI(request,db,env){
  if(request.method==='GET'){
    const {results}=await db.prepare('SELECT '+columns+", (SELECT MAX(ts) FROM crm_dialog WHERE id=crm_people.id AND direction IN ('bot','admin','user')) AS dialog_at, (SELECT subscribed FROM channel_membership WHERE user_id=crm_people.id) AS subscribed, (SELECT checked_at FROM channel_membership WHERE user_id=crm_people.id) AS checked_at FROM crm_people ORDER BY last_active DESC,id").all();
    const stats=await env.KV?.get('channel:stats','json').catch(()=>null);
    const users=results.map(publicPerson);
    if(await db.prepare("SELECT 1 FROM sqlite_master WHERE name='resident_profiles'").first()){
      const index=new Map(users.map(u=>[u.id,u]));
      for(const row of await residentList(db)){
        const p=row.profile;
        let user=index.get(row.id);
        if(!user){
          user={id:row.id,name:p.name,username:p.username||'',bio:'',stage:2,form_done:1,blocked:null,answers:{},last_active:row.joined,residentOnly:true};
          users.push(user);
        }
        user.resident=row;
      }
    }
    return json({users,channelTotal:stats?.total??null});
  }
  if(request.method!=='POST')fail(405,'Метод не поддерживается.');
  const body=await bodyJSON(request,2048), id=personID(body.id);
  if(!Number.isInteger(body.stage)||body.stage<0||body.stage>6)fail(422,'Этап должен быть от 0 до 6.');
  const flags=['','group_seen','form_done','event_interest','event_confirmed','core_interest','core_joined'];
  const flag=flags[body.stage];
  const change=flag?', '+flag+'=1':'';
  const ref='stage:'+crypto.randomUUID();
  const [,updated]=await db.batch([
    db.prepare("INSERT INTO crm_dialog(id,direction,ref,body,ts) SELECT id,'system',?,'Ручная смена этапа: ' || stage || ' → ' || ?,? FROM crm_people WHERE id=? AND stage<>?").bind(ref,body.stage,new Date().toISOString(),id,body.stage),
    db.prepare('UPDATE crm_people SET stage=?'+change+' WHERE id=? RETURNING '+columns).bind(body.stage,id)
  ]);
  const row=updated.results[0];
  if(!row)fail(404,'Пользователь не найден.');
  return json({user:publicPerson(row)});
}
async function paidAPI(request,db) {
  if(request.method!=='POST')fail(405,'Метод не поддерживается.');
  const body=await bodyJSON(request,100*1024);
  if(!Array.isArray(body.usernames)||body.usernames.length>2000)fail(422,'Передай до 2000 Telegram-ников.');
  const clean=new Set(), invalid=new Set();
  for(const value of body.usernames){
    const name=typeof value==='string'?value.trim().replace(/^@/,'').toLowerCase():'';
    if(/^[a-z][a-z0-9_]{0,31}$/.test(name))clean.add(name);else invalid.add(typeof value==='string'?value.slice(0,80):'');
  }
  const result={matched:[],already:[],ambiguous:[],missing:[],invalid:[...invalid]};
  if(!clean.size)return json(result);
  const names=JSON.stringify([...clean]);
  const cte="WITH wanted AS (SELECT value AS handle FROM json_each(?)), matches AS (SELECT w.handle, count(p.id) AS hits, min(p.id) AS pid, max(p.stage) AS stage, max(p.core_joined) AS joined FROM wanted w LEFT JOIN crm_people p ON lower(ltrim(p.username,'@'))=w.handle GROUP BY w.handle) ";
  const [snapshot]=await db.batch([
    db.prepare(cte+'SELECT handle,hits,stage,joined FROM matches').bind(names),
    db.prepare(cte+"INSERT INTO crm_dialog(id,direction,ref,body,ts) SELECT pid,'system',?,'Оплата подтверждена при импорте',? FROM matches WHERE hits=1 AND (stage<>6 OR joined<>1)").bind(names,'PAID-'+crypto.randomUUID(),new Date().toISOString()),
    db.prepare(cte+'UPDATE crm_people SET stage=6,core_joined=1 WHERE id IN (SELECT pid FROM matches WHERE hits=1 AND (stage<>6 OR joined<>1))').bind(names)
  ]);
  for(const row of snapshot.results){
    const group=row.hits===0?'missing':row.hits>1?'ambiguous':row.stage===6&&row.joined===1?'already':'matched';
    result[group].push(row.handle);
  }
  return json(result);
}
async function sendReply(request,env) {
  const db=env.YADRO_REVIEW_DB;
  const body=await bodyJSON(request,32*1024);
  const id=personID(body.id);
  const text=typeof body.text==='string'?body.text.trim():'';
  if(!text || text.length>4096)fail(422,'Введи сообщение до 4096 символов.');
  if(!/^[a-f0-9-]{36}$/.test(body.requestId))fail(400,'Отсутствует номер отправки.');
  const person=await db.prepare('SELECT blocked FROM crm_people WHERE id=?').bind(id).first();
  if(!person)fail(404,'Пользователь не найден.');
  if(person.blocked)fail(403,'Пользователь заблокировал бота.');
  const ref='ADMIN-'+body.requestId;
  const read=()=>db.prepare('SELECT seq,id,direction,ref,body,ts FROM crm_dialog WHERE id=? AND direction=? AND ref=?').bind(id,'admin',ref).first();
  // Reserve before calling Telegram. A lost HTTP response must not trigger a second send.
  const claim=await db.prepare("INSERT OR IGNORE INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,'admin',?,?,?)")
    .bind(id,ref,'',new Date().toISOString()).run();
  if(!claim.meta.changes){
    const row=await read();
    if(row?.body===text)return json({row});
    fail(409,'Проверь историю диалога перед повторной отправкой.');
  }
  try {
    await telegram(env,'sendMessage',{chat_id:id,text});
  } catch(error) {
    if(error instanceof Problem && error.status<500){
      await db.prepare("DELETE FROM crm_dialog WHERE id=? AND direction='admin' AND ref=?").bind(id,ref).run();
      if(error.status===403)await db.prepare('UPDATE crm_people SET blocked=1 WHERE id=?').bind(id).run();
      throw error;
    }
    fail(502,'Нет подтверждения Telegram. Проверь диалог перед повторной отправкой.');
  }
  await db.prepare("UPDATE crm_dialog SET body=?,ts=? WHERE id=? AND direction='admin' AND ref=?")
    .bind(text,new Date().toISOString(),id,ref).run();
  return json({row:await read()});
}
async function dialogsAPI(request,db,url) {
  if(request.method!=='GET')fail(405,'Метод не поддерживается.');
  const id=personID(url.searchParams.get('id'));
  const cursor=url.searchParams.get('before');
  if(cursor!==null&&(!/^[1-9]\d{0,15}$/.test(cursor)||!Number.isSafeInteger(Number(cursor))))fail(400,'Некорректный курсор.');
  if(url.searchParams.get('view')==='journey'){
    const before=cursor?' AND (ts,seq)<(SELECT ts,seq FROM crm_dialog WHERE id=? AND seq=?)':'';
    const params=cursor?[id,id,Number(cursor)]:[id];
    const {results}=await db.prepare(`SELECT seq,ref,body,ts,direction FROM crm_dialog
      WHERE id=? AND (direction IN ('system','bot') OR (direction='user' AND ref LIKE '%-callback'))
      ${before} ORDER BY ts DESC,seq DESC LIMIT 51`).bind(...params).all();
    const response={rows:results.slice(0,50),more:results.length>50};
    if(!cursor){
      response.paths=await meetingPaths(db,id);
      response.milestones=(await db.prepare(`SELECT ts,body FROM crm_dialog WHERE id=? AND direction='system'
        AND (body LIKE 'Запустил · Анкета клуба · %' OR body LIKE 'Заполнил анкету · %'
          OR body LIKE 'Начал регистрацию · %' OR ref LIKE 'BOT-%' OR ref LIKE 'PAID-%' OR ref LIKE 'stage:%')
        ORDER BY ts,seq`).bind(id).all()).results;
      response.bookings=await listUserEvents(db,id);
      response.first=(await db.prepare("SELECT MIN(ts) ts FROM crm_dialog WHERE id=? AND direction='user'").bind(id).first())?.ts;
    }
    return json(response);
  }
  const sql='SELECT d.seq,d.id,d.direction,d.ref,d.body,d.ts,m.kind FROM crm_dialog d LEFT JOIN crm_user_media m ON d.direction=\'user\' AND m.id=d.id AND m.ref=d.ref WHERE d.id=?'+(cursor?' AND (d.ts,d.seq)<(SELECT ts,seq FROM crm_dialog WHERE id=? AND seq=?)':'')+' ORDER BY d.ts DESC,d.seq DESC LIMIT ?';
  const params=cursor?[id,id,Number(cursor),DIALOG_PAGE+1]:[id,DIALOG_PAGE+1];
  const {results}=await db.prepare(sql).bind(...params).all();
  return json({rows:results.slice(0,DIALOG_PAGE).reverse(),more:results.length>DIALOG_PAGE});
}
async function telegram(env,method,args) {
  const response=await fetch('https://api.telegram.org/bot'+env.BOT_TOKEN+'/'+method,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args),redirect:'manual',signal:AbortSignal.timeout(10000)
  });
  if(response.status>=300 && response.status<400)fail(502,'Telegram временно недоступен.');
  const result=await response.json();
  if(!response.ok||!result.ok) {
    if(method==='sendMessage'){
      if(result.error_code===403 && /blocked by the user/i.test(result.description||''))fail(403,'Пользователь заблокировал бота.');
      if(result.error_code===429)fail(429,'Telegram ограничил отправку. Попробуй позже.');
      if([400,403,404].includes(result.error_code))fail(422,'Telegram не принял сообщение. Проверь, запускал ли пользователь бота.');
    }
    if([400,403,404].includes(Number(result.error_code)))fail(404,'Файл недоступен.');
    if(Number(result.error_code)===429)fail(429,'Попробуй открыть файл позже.');
    fail(502,'Telegram временно недоступен.');
  }
  return result.result;
}
async function telegramFile(env,fileID) {
  if(typeof fileID!=='string'||!TELEGRAM_FILE.test(fileID))fail(404,'Файл недоступен.');
  const metadata=await telegram(env,'getFile',{file_id:fileID});
  const path=metadata.file_path;
  if(typeof path!=='string'||!path||path.startsWith('/')||path.split('/').some(part=>!part||part==='.'||part==='..'))fail(404,'Файл недоступен.');
  const target='https://api.telegram.org/file/bot'+env.BOT_TOKEN+'/'+path.split('/').map(encodeURIComponent).join('/');
  const response=await fetch(target,{redirect:'manual',signal:AbortSignal.timeout(25000)});
  if(!response.ok||!response.body)fail(response.status===404?404:502,'Не удалось получить файл Telegram.');
  return {response,path};
}
async function avatarAPI(request,db,env,url) {
  if(request.method!=='GET')fail(405,'Метод не поддерживается.');
  const id=personID(url.searchParams.get('id'));
  const person=await db.prepare('SELECT avatar FROM crm_people WHERE id=?').bind(id).first();
  if(!person)fail(404,'Пользователь не найден.');
  const source=person.avatar||'';
  const cacheKey='crm-v2:avatar:'+id+':'+(TELEGRAM_FILE.test(source)?source:'profile');
  let cached;
  if(env.KV)try{cached=await env.KV.getWithMetadata(cacheKey,'arrayBuffer');}catch{}
  const headers={...privateHeaders,'Content-Type':'image/jpeg','Content-Disposition':'inline'};
  if(cached?.metadata?.absent)fail(404,'Нет доступного фото.');
  if(cached?.value)return new Response(cached.value,{headers});
  let file=TELEGRAM_FILE.test(source)?source:'';
  if(!file){
    const photos=await telegram(env,'getUserProfilePhotos',{user_id:Number(id),limit:1});
    const sizes=Array.isArray(photos?.photos?.[0])?photos.photos[0]:[];
    const preview=sizes.find(p=>p.width>=120&&p.width<=400)||sizes[0];
    file=preview?.file_id;
    if(!file){
      if(env.KV)try{await env.KV.put(cacheKey,'-',{expirationTtl:1200,metadata:{absent:true}});}catch{}
      fail(404,'Нет доступного фото.');
    }
  }
  const {response}=await telegramFile(env,file);
  // Telegram's photo_sizes are JPEG thumbnails. Cache only bounded previews.
  const length=Number(response.headers.get('Content-Length'));
  if(env.KV&&length>0&&length<=512*1024){
    const bytes=await response.arrayBuffer();
    if(bytes.byteLength<=512*1024)try{await env.KV.put(cacheKey,bytes,{expirationTtl:21600});}catch{}
    return new Response(bytes,{headers});
  }
  return new Response(response.body,{headers});
}
async function mediaAPI(request,db,env,url) {
  if(request.method!=='GET')fail(405,'Метод не поддерживается.');
  const id=personID(url.searchParams.get('id')),ref=url.searchParams.get('ref');
  if(!ref||ref.length>256)fail(400,'Нужен идентификатор сообщения.');
  const row=await db.prepare("SELECT m.file_id,m.kind FROM crm_user_media m JOIN crm_dialog d ON d.id=m.id AND d.ref=m.ref AND d.direction='user' WHERE m.id=? AND m.ref=?").bind(id,ref).first();
  if(!row)fail(404,'Вложение не найдено.');
  const {response,path}=await telegramFile(env,row.file_id);
  const ext=path.match(/\.([a-z0-9]{1,6})$/i)?.[1]?.toLowerCase()||'bin';
  const mime={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',ogg:'audio/ogg',oga:'audio/ogg',opus:'audio/ogg',mp3:'audio/mpeg',m4a:'audio/mp4',mp4:'video/mp4',webm:'video/webm',pdf:'application/pdf'};
  const basename=/^[a-z_]{1,24}$/.test(row.kind)?row.kind:'attachment';
  const headers={...privateHeaders,'Content-Type':mime[ext]||'application/octet-stream','Content-Disposition':'attachment; filename="'+basename+'.'+ext+'"','Content-Security-Policy':"sandbox; default-src 'none'"};
  const length=response.headers.get('Content-Length');
  if(length&&/^\d+$/.test(length))headers['Content-Length']=length;
  return new Response(response.body,{headers});
}
export async function adminPage(request,env,html) {
  const url=new URL(request.url);
  try{
    if(url.pathname==='/yadro-admin'||url.pathname==='/yadro-admin/'){
      if(!['GET','HEAD'].includes(request.method))fail(405,'Метод не поддерживается.');
      return new Response(request.method==='HEAD'?null:html,{headers:{...privateHeaders,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"frame-ancestors 'none'",'X-Frame-Options':'DENY'}});
    }
    if(!url.pathname.startsWith(API))fail(404,'Не найдено.');
    if(url.pathname.startsWith(API+'auth/'))return await browserAdminAuthRoute(request,env,url.pathname.slice((API+'auth/').length));
    if(!await browserAdminAuthenticated(request,env))fail(401,'Войди в админку.');
    if(!['GET','HEAD'].includes(request.method)&&!browserAdminWriteAllowed(request))fail(403,'Запрос из другого источника отклонён.');
    if(url.pathname===API+'links')return await linksAPI(request,env);
    const db=env.YADRO_REVIEW_DB;
    if(!db)fail(503,'Хранилище CRM недоступно.');
    switch(url.pathname.slice(API.length)){
      case 'residents':{
        env=await connectResident(env);
        if(request.method==='GET'){
          const data=await residentData(env);
          return json({...data,suggestion:candidate(data.people,data.pairs)});
        }
        if(request.method!=='POST')fail(405,'Метод не поддерживается.');
        const input=await bodyJSON(request,1024);
        if(input.action==='hide'&&live(env)&&USER_ID.test(input.id)){
          const row=await db.prepare('SELECT card FROM resident_profiles WHERE id=? AND hidden=0').bind(input.id).first();
          if(!row?.card||!await env.RESIDENT_ENGINE.remove(input.id,row.card))fail(409,'Не удалось удалить визитку.');
          await db.prepare('UPDATE resident_profiles SET hidden=1 WHERE id=?').bind(input.id).run();
          return json({ok:true});
        }
        if(!await decide(env,input))fail(409,'Заявка изменилась или действие недоступно. Обнови список.');
        return json({ok:true});
      }
      case 'registrations':return await registrationsAPI(request,env,url);
      case 'events':return await eventsAPI(request,db);
      case 'funnel':{
        if(request.method!=='GET')fail(405,'Метод не поддерживается.');
        return json({paths:await meetingPaths(db)});
      }
      case 'users':return await usersAPI(request,db,env);
      case 'paid':return await paidAPI(request,db);
      case 'dialogs':return request.method==='POST'?await sendReply(request,env):await dialogsAPI(request,db,url);
      case 'avatar':return await avatarAPI(request,db,env,url);
      case 'media':return await mediaAPI(request,db,env,url);
      default:fail(404,'Не найдено.');
    }
  }catch(error){
    return error instanceof Problem?json({error:error.message},error.status):json({error:'Не удалось выполнить запрос. Попробуй ещё раз.'},500);
  }
}
