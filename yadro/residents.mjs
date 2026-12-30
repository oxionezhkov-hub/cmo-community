// The private EGA service owns group operations. Preview has no service binding.
const db=e=>e.YADRO_REVIEW_DB;
const q=(e,sql,...args)=>db(e).prepare(sql).bind(...args);
const fields=['name','about','request'];
const questions=['Как тебя зовут? Напиши имя и фамилию.','Чем занимаешься? Расскажи о проекте и своей роли.','Какую задачу хочешь решить и чем можешь помочь другим резидентам?'];
const text=x=>String(x||'').trim();
const uid=/^[1-9]\d{0,15}$/;
export const live=e=>!!e.RESIDENT_SERVICE||(e.RESIDENT_MODE==='live'&&!!e.RESIDENT_ENGINE);
export async function connectResident(e){
 return e.RESIDENT_SERVICE?(await import('./resident-service.mjs')).connect(e):e;
}
const revision=()=>crypto.randomUUID().slice(0,12);
const log=(e,id,action,origin)=>q(e,'INSERT INTO resident_log(id,action,at,origin) VALUES(?,?,?,?)',id,action,Date.now(),origin).run();
const draft=(e,id)=>q(e,'SELECT * FROM resident_drafts WHERE id=?',id).first();
const profile=(e,id)=>q(e,'SELECT * FROM resident_profiles WHERE id=?',id).first();
const show=p=>[p.name,p.about,p.request,p.username?'@'+p.username:''].filter(Boolean).join('\n\n');
const demo=id=>id.startsWith('test:');
const button=(text,action,rev)=>[{text,callback_data:'res:'+action+':'+rev}];
async function tg(e,method,data){
 const r=await fetch('https://api.telegram.org/bot'+e.BOT_TOKEN+'/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
 const j=await r.json();if(!j.ok)throw Error('Resident Telegram '+method+' '+j.error_code);
 return j.result;
}
const send=(e,id,text,rows=[])=>tg(e,'sendMessage',{chat_id:id,text,link_preview_options:{is_disabled:true},...(rows.length?{reply_markup:{inline_keyboard:rows}}:{})});
export async function savedAnswers(e,id,clubs){
 const person=await q(e,'SELECT answers FROM crm_people WHERE id=?',id).first();
 const answers=JSON.parse(person?.answers||'{}')||{};
 const p={name:text(answers.name),about:text(answers.background||answers.project),request:text(answers.pain||answers.issue||answers.help)};
 for(const record of Object.values(answers)){
  if(!record||typeof record!=='object')continue;
  p.name||=text(record.name);p.about||=text(record.background||record.project);
  p.request||=text(record.pain||record.issue||record.help);
 }
 for(const club of clubs){
  const item=await e.KV.get('mod:anketa:'+club+':'+id,'json');
  if(!item?.answers)continue;
  p.name||=text(item.answers.name);p.about||=text(item.answers.background);p.request||=text(item.answers.pain);
  if(fields.every(k=>p[k]))break;
 }
 for(const key of fields)if(p[key]?.length>(key==='name'?100:1200))p[key]='';
 return p;
}
async function render(e,id,row){
 const p=JSON.parse(row.profile),test=demo(row.id);
 const prefix=test?'🧪 Тест · Бизнес-резиденты\n\n':'';
 const btn=(name,a)=>button(name,a,row.rev);
 const say=(t,rows)=>send(e,id,prefix+t,rows);
 const idx=fields.indexOf(row.step);
 if(idx>=0)return say('Бизнес-резиденты · Вопрос '+(idx+1)+' из 3\n\n'+questions[idx]+(test?'\n\nОтветь на это сообщение через «Ответить».':''),[btn('Отменить','cancel')]);
 if(row.step==='preview')return say('Твоя визитка\n\n'+show(p)+'\n\nОтправить на проверку? После одобрения опубликуем визитку и контакт в группе.',[btn('Согласен, отправить','submit'),btn('Заполнить заново','edit'),btn('Отменить','cancel')]);
 if(row.step==='review')return say(test?'Анкета в тестовой очереди. Выбери решение администратора.':'Анкета на проверке. Сообщу о решении здесь.',test?[btn('Одобрить','approve'),btn('Отклонить','reject')]:[]);
 if(row.step==='approved')return say('Доступ одобрен ✅\n\n'+show(p)+(test?'\n\nЭто предпросмотр. В группе ничего не опубликовано.':''),test?[btn('Другой сценарий','menu')]:[]);
 if(row.step==='rejected')return say('Анкета отклонена. Можешь заполнить её заново.',[btn('Заполнить заново','edit')]);
 if(row.step==='menu')return say('Какой путь проверим?',[btn('Новый участник','new'),btn('Есть анкета CMO','reuse'),btn('Анкета заполнена частично','partial'),btn('Уже одобрен','existing'),btn('Выйти из теста','cancel')]);
 if(row.step==='consent')return say('Чтобы писать в группе, заполни визитку. Её увидят администраторы и после одобрения участники группы.'+(fields.some(k=>p[k])?'\n\nНашёл сохранённые ответы. Проверь их перед отправкой.':''),[btn('Продолжить','continue'),btn('Отменить','cancel')]);
 return say('Заявка обрабатывается.');
}
async function updateDraft(e,id,origin,step,p,old){
 const rev=revision(),args=[step,JSON.stringify(p),rev,Date.now()];
 const r=old?await q(e,'UPDATE resident_drafts SET step=?,profile=?,rev=?,updated=?,reminded=0 WHERE id=? AND rev=?',...args,id,old.rev).run():
 await q(e,'INSERT OR IGNORE INTO resident_drafts(step,profile,rev,updated,id,origin) VALUES(?,?,?,?,?,?)',...args,id,origin).run();
 if(!r.meta.changes)return null;
 await log(e,id,step,origin);
 return {id,origin,step,profile:args[1],rev};
}
export async function residentUpdate(u,e,clubs=[],origin='cmo'){
 const m=u.message,c=u.callback_query,from=m?.from||c?.from,chat=m?.chat||c?.message?.chat;
 const raw=String(from?.id||''),line=text(m?.text);
 const group=u.chat_join_request?.chat||u.chat_member?.chat||chat;
 if(live(e)&&origin==='cmo'&&!c&&['group','supergroup'].includes(group?.type)){
  return (await connectResident(e)).RESIDENT_ENGINE.group(u);
 }
 if(!uid.test(raw)||chat?.type!=='private'||String(chat.id)!==raw||from.is_bot)return false;
 const test=origin==='cmo'&&raw===String(e.ADMIN_ID)&&!live(e);
 if(!test&&!live(e))return false;
 const start=test?/^\/start(?:@\w+)? residents_test$|^\/residents_test$/.test(line):
  origin==='ega'?/^\/start(?:@\w+)?(?: |$)/.test(line):/^\/start(?:@\w+)? residents$/.test(line);
 const id=test?'test:'+raw:raw;
 // A plain private message belongs to the active resident form until a flow switch.
 if(!test&&origin==='cmo'&&!start&&(line.startsWith('/')||c&&!c.data?.startsWith('res:')&&!c.data?.startsWith('sub:check:'))){
  const active=await draft(e,id);
  if(active?.origin===origin&&fields.includes(active.step))
   await updateDraft(e,id,origin,'consent',JSON.parse(active.profile),active);
 }
 if(e.RESIDENT_SERVICE&&(start||c?.data?.startsWith('res:')||c?.data?.startsWith('resmod:')||line==='/residents_reviews'))
  e=await connectResident(e);
 if(test&&!start&&!c&&!m?.reply_to_message?.text?.startsWith('🧪 Тест · Бизнес-резиденты'))return false;
 if(live(e)&&origin==='cmo'&&(line==='/residents_reviews'||c?.data?.startsWith('resmod:'))){
  if(raw!==String(e.ADMIN_ID)&&!await e.RESIDENT_ENGINE.moderator(raw))return true;
  if(c){
   const [,action,id,rev]=c.data.split(':');
   await tg(e,'answerCallbackQuery',{callback_query_id:c.id}).catch(()=>{});
   const ok=await decide(e,{id,action,rev});
   await send(e,raw,ok?'Решение сохранено.':'Проверь статус заявки в очереди.');
  }else{
   const {results}=await db(e).prepare("SELECT * FROM resident_drafts WHERE step='review' AND id NOT LIKE 'test:%' ORDER BY updated LIMIT 5").all();
   if(!results.length)await send(e,raw,'Нет заявок на проверку.');
   for(const r of results)await send(e,raw,'Бизнес-резиденты · '+r.origin+' · '+r.id+'\n\n'+show(JSON.parse(r.profile)),
    [[{text:'Одобрить',callback_data:'resmod:approve:'+r.id+':'+r.rev},{text:'Отклонить',callback_data:'resmod:reject:'+r.id+':'+r.rev}]]);
  }
  return true;
 }
 if(c&&!c.data?.startsWith('res:'))return false;
 if(!start&&!c&&(!line||line.startsWith('/')||test&&!m.reply_to_message?.from?.is_bot))return false;
 if(!start&&!c&&origin==='cmo'&&m.reply_to_message&&(!m.reply_to_message?.from?.is_bot||!m.reply_to_message.text?.includes('Бизнес-резиденты · Вопрос ')))return false;
 const old=await draft(e,id);
 if(!start&&!c&&(!old||old.origin!==origin||!fields.includes(old.step)))return false;
 if(!start&&!c&&origin==='cmo'&&m.reply_to_message&&!m.reply_to_message.text.includes('Вопрос '+(fields.indexOf(old.step)+1)+' из 3')){await render(e,raw,old);return true;}
 const [,a,rev]=String(c?.data||'').split(':');
 if(c){
  const stale=!old||old.rev!==rev||old.origin!==origin;
  await tg(e,'answerCallbackQuery',{callback_query_id:c.id,...(stale?{text:'Открой последнюю анкету.'}:{})}).catch(()=>{});
  if(stale)return true;
 }
 if(!test){
  if(!start&&!c&&e.RESIDENT_SERVICE)e=await connectResident(e);
  const approved=await profile(e,id);
  if(approved){const invite=e.RESIDENT_INVITE||await e.RESIDENT_ENGINE.invite?.();await send(e,raw,'Твоя анкета уже одобрена ✅ Повторно заполнять её не нужно.',invite?[[{text:'Войти в группу',url:invite}]]:[]);return true;}
  if(old&&old.origin!==origin){await send(e,raw,'Анкета уже открыта. Продолжи в @'+(old.origin==='ega'?'ega_business_bot':'cmo_razbory_bot'));return true;}
 }
 let p=JSON.parse(old?.profile||'{}'),step=old?.step;
 if(start){
  if(!test&&old){await render(e,raw,old);return true;}
  step=test?'menu':'consent';p=test?{}:{...await savedAnswers(e,id,clubs),username:from.username||''};
 }else if(a==='cancel'&&!['review','processing'].includes(step)){
  await q(e,'DELETE FROM resident_drafts WHERE id=? AND rev=?',id,rev).run();
  await send(e,raw,test?'Тест завершён.':'Заполнение отменено.');return true;
 }else if(test&&a==='menu'){step='menu';p={};}
 else if(test&&step==='menu'&&['new','reuse','partial','existing'].includes(a)){
  p={name:'Анна Смирнова',about:'Развиваю B2B-сервис для отделов продаж.',request:'Ищу партнёров для пилота. Могу помочь с аналитикой продаж.'};
  if(a==='new')p={};if(a==='partial')delete p.request;
  step=a==='existing'?'approved':'consent';
 }else if(a==='continue'&&step==='consent')step=fields.find(k=>!p[k])||'preview';
 else if(a==='edit'&&['preview','rejected'].includes(step)){p={username:from.username||''};step='name';}
 else if(a==='submit'&&step==='preview')step='review';
 else if(test&&step==='review'&&['approve','reject'].includes(a))step=a==='approve'?'approved':'rejected';
 else if(!c&&fields.includes(step)){
  if(line.length<2||line.length>(step==='name'?100:1200)){await send(e,raw,'Проверь длину ответа и попробуй ещё раз.');return true;}
  p[step]=line;step=fields.find(k=>!p[k])||'preview';
 }else return true;
 const row=await updateDraft(e,id,origin,step,p,old);
 if(row){
  await render(e,raw,row);
  if(!test&&step==='review'&&e.ADMIN_ID)await send(origin==='ega'?{BOT_TOKEN:e.CMO_BOT_TOKEN}:e,e.ADMIN_ID,'Новая анкета резидента · /residents_reviews').catch(()=>{});
 }
 return true;
}

export async function residentList(db){
 const {results}=await db.prepare("SELECT id,profile,joined,hidden,source FROM resident_profiles ORDER BY joined DESC").all();
 return results.map(r=>({...r,profile:JSON.parse(r.profile)}));
}
export async function residentData(e){
 const [people,pairs,queue,archive,history]=await Promise.all([
  residentList(db(e)),db(e).prepare('SELECT * FROM resident_pairs ORDER BY at DESC').all(),
  db(e).prepare("SELECT * FROM resident_drafts WHERE step IN ('review','processing','error') ORDER BY updated").all(),
  db(e).prepare('SELECT count(*) n FROM resident_archive').first(),
  db(e).prepare("SELECT id,action,at,origin FROM resident_log WHERE id NOT LIKE 'test:%' ORDER BY seq DESC").all()
 ]);
 return {live:live(e),people,pairs:pairs.results,queue:queue.results.map(x=>({...x,profile:JSON.parse(x.profile)})),archive:archive.n,history:history.results};
}
export function candidate(people,pairs){
 const last=new Map(),used=new Set();
 for(const {a,b,at} of pairs){
  used.add([a,b].sort().join(':'));
  for(const id of [a,b])if(!last.has(id)||last.get(id)<at)last.set(id,at);
 }
 const list=people.filter(p=>!p.hidden).sort((a,b)=>(last.get(a.id)||'').localeCompare(last.get(b.id)||''));
 for(const a of list)for(const b of list)if(a.id!==b.id&&!used.has([a.id,b.id].sort().join(':')))return [a,b];
 return [];
}
export async function decide(e,{id,rev,action}){
 if(!['approve','reject'].includes(action)||!/^([1-9]\d{0,15}|test:[1-9]\d{0,15})$/.test(id))return false;
 if(demo(id)?live(e)||id!=='test:'+e.ADMIN_ID:!live(e))return false;
 const old=await draft(e,id);
 if(!old||old.step!=='review'||old.rev!==rev)return false;
 const next=action==='approve'?'approved':'rejected',p=JSON.parse(old.profile);
 if(demo(id)){
  const row=await updateDraft(e,id,'cmo',next,p,old);
  if(!row)return false;
  await render(e,id.slice(5),row);return true;
 }
 const locked=await updateDraft(e,id,old.origin,'processing',p,old);
 if(!locked)return false;
 try{
  const result=await e.RESIDENT_ENGINE.resolve(id,p,action,old.origin);
  if(!result.ok||(action==='approve'&&!result.card))throw Error('Resident decision failed');
  if(action==='approve'){
   const now=new Date().toISOString();
   await db(e).batch([
    q(e,'INSERT OR IGNORE INTO resident_profiles(id,profile,joined,card,source) VALUES(?,?,?,?,?)',id,old.profile,now,String(result.card),old.origin),
    q(e,`INSERT INTO crm_people(id,name,username,form_done,stage,last_active) VALUES(?,?,?,1,2,?)
      ON CONFLICT(id) DO UPDATE SET form_done=1,stage=MAX(2,stage)`,id,p.name,p.username||'',now),
    q(e,"INSERT OR IGNORE INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,'system',?,'Одобрен в Бизнес-резиденты',?)",id,'RES-'+rev,now)
   ]);
  }
  await updateDraft(e,id,old.origin,next,p,locked);
  return true;
 }catch{
  await updateDraft(e,id,old.origin,'error',p,locked);
  return false;
 }
}
export async function residentTick(event,e){
 if(!live(e))return;
 e=await connectResident(e);
 const now=event.scheduledTime;
 if(e.RESIDENT_ENGINE.activate){
  const route=await db(e).prepare("SELECT status FROM resident_jobs WHERE key='routing'").first();
  if(!route||route.status==='fallback'&&new Date(now).getUTCMinutes()%5===0){
   try{await e.RESIDENT_ENGINE.activate();}
   catch(err){
    await q(e,"INSERT OR REPLACE INTO resident_jobs(key,status,detail) VALUES('activation','failed',?)",String(err.message).replace(/bot\d+:[\w-]+/g,'[hidden]').slice(0,160)).run();
    if(!route)return;
   }
  }
 }
 const day=new Date(now).toISOString();
 if(day.slice(11,16)==='09:00'){
  const claim=await q(e,"INSERT OR IGNORE INTO resident_jobs(key,status) VALUES(?,'running')",'pair:'+day.slice(0,10)).run();
  if(claim.meta.changes){
   const pair=await e.RESIDENT_ENGINE.match();
   if(pair)await q(e,'INSERT OR IGNORE INTO resident_pairs(a,b,at) VALUES(?,?,?)',...pair.map(String).sort(),day).run();
   await q(e,"UPDATE resident_jobs SET status=? WHERE key=?",pair?'sent':'skipped','pair:'+day.slice(0,10)).run();
  }
 }
 if(day.slice(11,16)<'06:00'||day.slice(11,16)>='18:00')return;
 const {results}=await q(e,`SELECT * FROM resident_drafts WHERE id NOT LIKE 'test:%' AND step IN ('name','about','request','preview')
  AND reminded<2 AND updated+CASE reminded WHEN 0 THEN 7200000 ELSE 86400000 END<=? ORDER BY updated LIMIT 15`,now).all();
 for(const row of results){
  const claim=await q(e,'UPDATE resident_drafts SET reminded=reminded+1 WHERE id=? AND rev=? AND reminded=?',row.id,row.rev,row.reminded).run();
  if(!claim.meta.changes)continue;
  const n=fields.filter(k=>JSON.parse(row.profile)[k]).length;
  const body='Визитка для Бизнес-резидентов · '+n+' из 3\n\n'+'🟠'.repeat(n)+'⚪'.repeat(3-n)+'\n\n'+(n===3?'Осталось подтвердить ответы.':'Продолжим заполнение?');
  try{
   if(row.origin==='ega')await e.RESIDENT_ENGINE.remind(row.id,body);
   else await send(e,row.id,body,[[{text:'Продолжить',url:'https://t.me/cmo_razbory_bot?start=residents'}]]);
  }catch{await log(e,row.id,'delivery_failed',row.origin);}
 }
}
