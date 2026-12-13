import {tg, postCard, signature, calendarURL, transcribe} from './transport.js';
import {publicUpdate} from '../public-registration.mjs';
export {publicDeliver} from '../public-registration.mjs';
import {buildICS,googleCalendarURL} from '../flow.js';
import {readYadroLinks} from '../admin-v2.mjs';
import {previousProfile} from '../legacy-profile.js';
import {escape,newFlow,normalizeFlow,openEvent,beginForm,advance,change,screens,starts} from './funnel.js';
const origin='https://cmo-razbory.oxion-ezhkov.workers.dev',root='/yadro-owner-preview',key='review-v1',baseKey='review-v1-primary',prefix='yr:';
const catalogKey=Symbol('catalog');
const example={project:'B2B-сервис',issue:'Мало сделок после демо',help:'Найти потери в воронке'};
const presets=[['fresh','Новый гость'],['profile','С готовой анкетой'],['list','Лист ожидания'],['morning','Утреннее напоминание'],['five','За пять минут'],['after','Через 90 минут'],['missed','Пропустил встречу'],['used','Уже был гостем'],['buy','Вступление и оплата'],['announce','Анонс встречи'],['member','Участник Ядра']];
const get=async(env,id=key)=>{const row=await env.YADRO_REVIEW_DB.prepare('SELECT body FROM owner_state WHERE id=?').bind(id).first();return row?JSON.parse(row.body):null;};
const put=(env,id,state)=>env.YADRO_REVIEW_DB.prepare('INSERT OR REPLACE INTO owner_state(id,body) VALUES(?,?)').bind(id,JSON.stringify(state)).run();
async function save(env,s){await put(env,key,s);if(s.scheduledReminders)await put(env,baseKey,s);}
async function loadCatalog(env){const {results}=await env.YADRO_REVIEW_DB.prepare("SELECT payload FROM crm_events ORDER BY json_extract(payload,'$.date'),id").all();return results.map(r=>JSON.parse(r.payload));}
function events(s){return s[catalogKey].map(ev=>s.list&&ev.id===s.flow.eventId?{...ev,waitlist:true}:ev);}
function newSession(catalog,flow,primary=false){return {flow:normalizeFlow(flow),cards:[],menu:false,list:false,revision:0,run:crypto.randomUUID().slice(0,8),scheduledReminders:primary,[catalogKey]:catalog};}
function attach(s,catalog){s.flow=normalizeFlow(s.flow);s[catalogKey]=catalog;return s;}
function preset(kind,catalog){
 const s=newSession(catalog,newFlow());s.fixture=kind;
 const id=(starts(catalog)[0]||catalog[0])?.id;const f=s.flow;
 if(kind==='profile')f.profile={...example};
 if(kind==='member')f.member=true;
 if(kind==='used')f.guestUsed=true;
 if(kind==='list')s.list=true;
 openEvent(f,id,catalog,kind==='announce');
 if(kind==='fresh')f.step='pick_fresh';
 if(id&&['morning','five','after','missed'].includes(kind)){f.profile={...example};f.bookings[id]='registered';f.bookingTypes[id]='guest';advance(f,kind,id,catalog);}
 if(kind==='buy'||kind==='question')f.step='about';
 if(kind==='weekly')f.step='calendar';
 if(kind==='attended'&&id){f.bookings[id]='registered';f.bookingTypes[id]='guest';advance(f,'attended',id,catalog);}
 return s;
}
const speak=(e,text)=>tg(e,'sendMessage',{chat_id:e.ADMIN_ID,text});
const cb=(s,action,label)=>({text:label,callback_data:prefix+s.run+':'+s.revision+':'+action});
const keyboard=(s,buttons)=>(buttons||[]).map(b=>[b.action==='cabinet'?{text:b.label,web_app:{url:origin+'/app'}}:b.url?{text:b.label,url:b.url}:cb(s,b.action,b.label)]);
async function sendCard(env,s,card){
 const ids=await postCard(env,env.ADMIN_ID,card,keyboard(s,card.buttons));
 if(!ids.length)return;
 s.cards.push(...ids);
 await env.YADRO_REVIEW_DB.prepare('INSERT OR REPLACE INTO owner_cards VALUES(?,?,?,?,?)').bind(ids.at(-1),s.flow.step,s.flow.eventId||'',card.title||'',card.text).run();
}
async function draw(e,s,ephemeral=false){
 if(!ephemeral){s.cards=[];s.revision++;}
 const event=events(s).find(x=>x.id===s.flow.eventId);
 const links=await readYadroLinks(e);
 let cards;
 if(s.menu){
  cards=[{title:'Проверка сценария Ядра',text:'Выбери вариант. Чтобы оставить замечание, ответь на нужное сообщение. /test_exit завершает проверку.',buttons:[...presets.map(([k,label])=>({label,action:'s/'+k})),{label:'Мои замечания',action:'notes'},{label:'Выйти из теста',action:'exit'}]}];
 }else{
  const apple=['confirmed','morning'].includes(s.flow.step)?await calendarURL(e,event):'';
  cards=screens(s.flow,events(s),links,apple);
 }
 for(const card of cards)await sendCard(e,s,card);
 s.flow.introPending=false;
 if(!ephemeral)await save(e,s);
}
async function access(env,s){
 if(!s.scheduledReminders)return;
 const uid=String(env.ADMIN_ID);const row=await env.YADRO_REVIEW_DB.prepare('SELECT stage,core_joined,answers FROM crm_people WHERE id=?').bind(uid).first();
 const user=env.KV?await env.KV.get('user:'+uid,'json'):null;
 if(user){const stopped=await env.KV.get('users:stopped','json');const excluded=Array.isArray(stopped)&&stopped.some(x=>String(x).toLowerCase()===String(user.email||'').toLowerCase());s.flow.member=user.approved===true&&!user.stoppedAt&&!excluded;}
 else s.flow.member=Boolean(row?.core_joined&&row.stage===6);
 let old={};try{old=JSON.parse(row?.answers||'{}');}catch{}
 const prior=env.KV?await previousProfile(env.KV,uid):{};
 for(const k of ['project','issue','help'])if(!s.flow.profile[k])s.flow.profile[k]=typeof old[k]==='string'?old[k]:prior[k]||'';
}
async function verifyAccess(env,s){
 const transient=await speak(env,'Проверяю, есть ли у тебя доступ к встречам…');
 try{await Promise.all([access(env,s),new Promise(resolve=>setTimeout(resolve,1100))]);}
 finally{if(transient?.message_id)await tg(env,'deleteMessage',{chat_id:env.ADMIN_ID,message_id:transient.message_id}).catch(()=>{});}
 const f=s.flow,event=events(s).find(x=>x.id===f.eventId);
 if(!event){f.step='calendar';return;}
 if(!f.member && f.guestUsed){f.step='restricted';return;}
 if(f.bookings[event.id]==='registered'){f.step='confirmed';return;}
 if(f.bookings[event.id]==='waitlist'){f.step='waitlist';return;}
 if(f.member){beginForm(f,event);return;}
 f.step='gate';
}
async function transition(env,s,action,value){
 s.menu=false;s.note=null;
 if(['check','register'].includes(action)){await verifyAccess(env,s);return;}
 if(action==='guest'&&!['gate','profile_review'].includes(s.flow.step)){await verifyAccess(env,s);return;}
 change(s.flow,action,value,events(s));
}
export async function ownerUpdate(update,e){
 if(await publicUpdate(update,e))return true;
 const m=update.message,c=update.callback_query,from=m?.from||c?.from,chat=m?.chat||c?.message?.chat;
 if(!e.ADMIN_ID||String(from?.id)!==String(e.ADMIN_ID)||chat?.type!=='private'||String(chat.id)!==String(e.ADMIN_ID))return false;
 const text=m?.text?.trim()||'';
 const entry=/^(?:\/event_test(?:@cmo_razbory_bot)?|\/start(?:@cmo_razbory_bot)?\s+yadro_test)(?:_([a-zA-Z0-9_-]{1,36}))?$/i.exec(text);
 const announcement=/^\/event_announce(?:@cmo_razbory_bot)?(?:_([\w-]{1,36}))?$/i.exec(text);
 const command=/^\/test_(exit|notes|menu|morning|five|after|attended|missed|admit|announce)(?:@cmo_razbory_bot)?$/.exec(text);
 if(c&&!c.data?.startsWith(prefix))return false;
 if(!entry&&!announcement&&!command&&!c&&text.startsWith('/'))return false;
 let s=await get(e);if(!entry&&!announcement&&!s)return false;
 const catalog=await loadCatalog(e);
 if(entry||announcement){
  const id=entry?.[1]||announcement?.[1]||(announcement?(starts(catalog)[0]||catalog[0])?.id:null);
  if(id&&!catalog.some(ev=>ev.id===id)){await speak(e,'Встреча не найдена в каталоге. Проверь ссылку в админке.');return true;}
  if(id){
   const main=s?.scheduledReminders?s:await get(e,baseKey);
   s=main?attach(main,catalog):newSession(catalog,null,true);s.scheduledReminders=true;s.menu=false;s.note=null;openEvent(s.flow,id,catalog,!!announcement);
  }else{s=newSession(catalog,null,false);s.menu=true;}
  await draw(e,s);return true;
 }
 attach(s,catalog);
 const [,run,revision,...rest]=String(c?.data||'').split(':');const a=rest.join(':');
 if(c){
  const reusable=a.startsWith('cancel:')&&['registered','waitlist'].includes(s.flow.bookings[a.slice(7)]);
  const stale=run!==s.run||(!reusable&&Number(revision)!==s.revision);
  await tg(e,'answerCallbackQuery',{callback_query_id:c.id,...(stale?{text:'Открой последнюю карточку в этом сценарии.'}:{})}).catch(()=>{});
  if(stale)return true;
 }
 const act=command?.[1]||a;
 if(act==='exit'){await e.YADRO_REVIEW_DB.prepare('DELETE FROM owner_state WHERE id=?').bind(key).run();await speak(e,'Тест завершён. Бот вернулся в обычный режим.');return true;}
 if(act==='notes'){const {results}=await e.YADRO_REVIEW_DB.prepare('SELECT title,note FROM owner_comments ORDER BY update_id DESC LIMIT 10').all();await speak(e,results.length?results.map(n=>n.title+' — '+n.note).join('\n\n').slice(0,4000):'Пока нет сохранённых замечаний.');return true;}
 if(act==='menu'){s.menu=true;}
 else if(a.startsWith('s/')){s=preset(a.slice(2),catalog);}
 else if(a==='note'){s.note=c.message.message_id;await save(e,s);await speak(e,'Напиши замечание к этой карточке.');return true;}
 else if(['morning','five','after','attended','missed','admit'].includes(command?.[1])||a.startsWith('time/')){
  const phase=command?.[1]||a.slice(5);if(!advance(s.flow,phase,s.flow.eventId,catalog)){await speak(e,'Для этого шага нужна действующая запись на встречу.');return true;}
 }
 else if(command?.[1]==='announce'){openEvent(s.flow,s.flow.eventId,catalog,true);}
 else if(c)await transition(e,s,a);
 else{
  let input=text;
  if(m.voice){try{input=await transcribe(e,m.voice);}catch{await speak(e,'Не удалось распознать голосовое. Напиши текстом или запиши ещё раз.');return true;}}
  const expecting=['project','issue','help','profile_review'].includes(s.flow.step);
  const target=s.note||(!expecting&&m.reply_to_message?.message_id);
  if(target){
   const row=await e.YADRO_REVIEW_DB.prepare('SELECT * FROM owner_cards WHERE message_id=?').bind(target).first();
   if(row&&input){await e.YADRO_REVIEW_DB.prepare('INSERT OR IGNORE INTO owner_comments(update_id,step,event,title,note) VALUES(?,?,?,?,?)').bind(update.update_id,row.step,row.event,row.title,input.slice(0,6000)).run();s.note=null;await save(e,s);await speak(e,'Сохранил замечание.');return true;}
  }
  if(!input||!expecting||s.menu){await speak(e,'Выбери кнопку на карточке. Для выбора сценария — /test_menu, для выхода — /test_exit.');return true;}
  await transition(e,s,'text',input);
 }
 await draw(e,s);return true;
}
export async function ownerDeliver(env,phase,eventId,runId){
 if(!env.ADMIN_ID||!['morning','five','after'].includes(phase))return false;
 const raw=await get(env);if(!raw?.scheduledReminders||raw.run!==runId||raw.flow?.bookings?.[eventId]!=='registered')return false;
 const catalog=await loadCatalog(env);
 const current=await get(env);if(!current?.scheduledReminders||current.run!==runId||current.flow?.bookings?.[eventId]!=='registered')return false;
 const s=attach(current,catalog);s.menu=false;s.cards=[];
 if(!advance(s.flow,phase,eventId,catalog))return false;
 await draw(env,s,true);return true;
}
async function identity(data,e){
 if(!e.ADMIN_ID||!e.BOT_TOKEN||!data||data.length>12000)return false;
 const q=new URLSearchParams(data),hash=q.get('hash');
 if(new Set(q.keys()).size!==q.size||!hash||!/^[a-f0-9]{64}$/.test(hash))return false;
 q.delete('hash');const age=Date.now()/1000-Number(q.get('auth_date'));if(!Number.isFinite(age)||age < -30||age>3600)return false;
 const enc=new TextEncoder(),key=async k=>crypto.subtle.importKey('raw',k,{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
 const secret=await crypto.subtle.sign('HMAC',await key(enc.encode('WebAppData')),enc.encode(e.BOT_TOKEN));q.sort();
 const ok=await crypto.subtle.verify('HMAC',await key(secret),Uint8Array.from(hash.match(/../g),v=>parseInt(v,16)),enc.encode([...q].map(x=>x[0]+'='+x[1]).join('\n')));
 try{return ok&&String(JSON.parse(q.get('user')).id)===String(e.ADMIN_ID);}catch{return false;}
}
const deny=()=>new Response('Доступ только администратору из тестовой переписки.',{status:403,headers:{'Cache-Control':'no-store'}});
export async function ownerPage(req,e,html){
 const u=new URL(req.url),path=u.pathname;
 if((path===root||path===root+'/screen')&&req.method==='GET')return Response.redirect(origin+'/app',302);
 const cal=path.match(/^\/yadro-owner-preview\/calendar\/([\w-]{1,36})\.ics$/);
 if(cal&&['GET','HEAD'].includes(req.method)){
  const until=u.searchParams.get('until'),sig=u.searchParams.get('sig');
  if(!e.BOT_TOKEN||!/^\d{10}$/.test(until||'')||Number(until)<Date.now()/1000||!/^[a-f0-9]{64}$/.test(sig||'')||sig!==await signature(e,cal[1]+'|'+until))return deny();
  const ev=(await loadCatalog(e)).find(x=>x.id===cal[1]);if(!ev)return new Response('Встреча не найдена',{status:404});
  return new Response(req.method==='HEAD'?null:buildICS(ev),{headers:{'Content-Type':'text/calendar;charset=utf-8','Content-Disposition':'attachment; filename="'+cal[1]+'.ics"','Cache-Control':'private, no-store'}});
 }
 const auth=req.headers.get('Authorization')?.match(/^tma (.+)$/i)?.[1];
 if(!await identity(auth,e))return deny();
 const stored=await get(e);if(!stored)return deny();
 const s=attach(stored,await loadCatalog(e));
 if(path===root+'/action'&&req.method==='POST'){
  let data;try{data=await req.json();}catch{return new Response('Некорректный запрос',{status:400});}
  const action=data?.action;
  if(typeof action!=='string'||!/^(open|about|offer|join|guest|select|start|register|check|text|reschedule|cancel|calendar|menu|profile|edit_profile|confirm_profile|update_profile|edit|existing|back)(?:$|:[\w-]{1,36}$)/.test(action))return deny();
  await transition(e,s,action,data.value);await draw(e,s);
 }else if(path!==root+'/me'||req.method!=='GET')return new Response(null,{status:404});
 const selected=events(s).find(x=>x.id===s.flow.eventId);
 const entitled=x=>s.flow.bookings[x.id]==='registered'||s.flow.bookings[x.id]==='attended';
 const links=await readYadroLinks(e);
 const visible=await Promise.all(events(s).map(async x=>{const {zoom,...pub}=x;if(!entitled(x))return pub;return {...pub,zoom,calendarLinks:{google:googleCalendarURL(x),apple:await calendarURL(e,x)}};}));
 const current=selected&&entitled(selected)?visible.find(x=>x.id===selected.id).calendarLinks:null;
 return Response.json({state:{...s.flow,calendarLinks:current},events:visible,links:{contact:links.contact}},{headers:{'Cache-Control':'private, no-store'}});
}
