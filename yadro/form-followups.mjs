import {crmFetch as sendLogged} from './crm-history.mjs';

const hour=3600000;
const query=(env,sql,...params)=>env.YADRO_REVIEW_DB.prepare(sql).bind(...params);
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const fields=['project','issue','help'];
const prefix='form_resume:';
export function daytime(ms){
 const local=new Date(ms+3*hour),h=local.getUTCHours();
 if(h>=9&&h<21)return ms;
 return Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate()+Number(h>=21),6);
}
export function progress(done,total){
 const n=Math.max(0,Math.min(10,Math.floor(10*done/total)));
 return '🟧'.repeat(n)+'⬜'.repeat(10-n)+'  '+Math.round(done*100/total)+'%';
}
export function clubCount(state,questions,from){
 const known=(q,i)=>i<state.step||q.auto==='username'&&from?.username||
  state.prefilled&&state.answers[q.key]!=null&&(state.answers[q.key]||!q.required);
 return questions.filter(known).length;
}
function plan(env,id,kind,target,token,done,total,now,due=daytime(now+2*hour)){
 const guard=kind!=='club'?" WHERE EXISTS(SELECT 1 FROM yadro_public_state WHERE user_id=? AND json_extract(body,'$.tx')=?)":" WHERE 1";
 return query(env,`INSERT INTO form_followups(user_id,kind,target,token,done,total,due,last_due,sent)
 SELECT ?,?,?,?,?,?,?,?,0${guard} ON CONFLICT(user_id) DO UPDATE SET
 kind=excluded.kind,target=excluded.target,token=excluded.token,done=excluded.done,total=excluded.total,
 due=CASE WHEN kind=excluded.kind AND target=excluded.target AND sent>0 THEN excluded.last_due ELSE excluded.due END,last_due=excluded.last_due,
 sent=CASE WHEN kind=excluded.kind AND target=excluded.target THEN sent ELSE 0 END`,
 String(id),kind,target,token,done,total,due,daytime(now+24*hour),...(kind!=='club'?[String(id),token]:[]));
}
export async function clubQuestion(env,id,state,questions,from,now=Date.now()){
 const done=clubCount(state,questions,from);
 await plan(env,id,'club',state.club,state.followToken,done,questions.length,now).run();
}
export function stop(env,id,kind){
 return query(env,'DELETE FROM form_followups WHERE user_id=?'+(kind?' AND kind=?':''),String(id),...(kind?[kind]:[]));
}
export function eventPlan(env,id,s,now=Date.now()){
 const f=s.flow,d=s.delivery;
 // Only a fresh opening or a positive RSVP starts this timer. Cancelling a form
 // also returns to the gate, but must never schedule a new invitation.
 if(s.active&&((f.step==='event'&&d?.event)||(f.step==='gate'&&d?.signal==='yes'))){
  const start=Date.parse(d.inviteStart);
  const due=daytime(Math.min(now+2*hour,Math.max(now+hour/4,start-hour/2)));
  if(due<start)return plan(env,id,'invite',f.eventId,s.tx,0,0,now,due);
 }
 if(!s.active||f.member||![...fields,'profile_review'].includes(f.step))return query(env,"DELETE FROM form_followups WHERE user_id=? AND kind IN ('event','invite') AND EXISTS(SELECT 1 FROM yadro_public_state WHERE user_id=? AND json_extract(body,'$.tx')=?)",String(id),String(id),s.tx);
 const done=fields.filter(k=>String(f.profile[k]||'').trim()).length;
 return plan(env,id,'event',f.eventId,s.tx,done,3,now);
}
export function reminderText(row,title){
 const {done,total,kind}=row,remaining=total-done;
 const intro=kind==='club'?'Чтобы писать в чате «'+escape(title)+'», заполни анкету.':'Твоя запись на встречу «'+escape(title)+'» ещё не подтверждена.';
 const left=remaining===0?'Все ответы уже есть. Осталось подтвердить анкету.':
  remaining===1?'Остался один вопрос.':done?'Ответы сохранены. Продолжи с того места, где остановился.':'Начни с первого вопроса.';
 const head=row.sent?'Закончим анкету?':done?'Продолжим с того же места?':'Заполним анкету?';
 return '<b>'+head+'</b>\n\n'+intro+'\n\n'+progress(done,total)+'\nПройдено '+done+' из '+total+'\n\n'+left;
}
async function api(env,method,args){
 const r=await sendLogged(env,'https://api.telegram.org/bot'+env.BOT_TOKEN+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args),redirect:'manual',signal:AbortSignal.timeout(6000)});
 if(!r.ok||!(await r.json()).ok)throw Error('Telegram request failed');
}
async function clubState(env,row,clubs){
 const state=await env.KV.get('mod:state:'+row.user_id,'json');
 if(!state||state.club!==row.target||state.followToken!==row.token||!clubs[state.club]?.questions[state.step])return;
 if(await env.KV.get('mod:ok:'+row.target+':'+row.user_id))return;
 return state;
}
export async function formAction(update,env,clubs,ask){
 const c=update.callback_query,m=update.message;
 if(m?.chat?.type==='private'&&/^\/start(?:@\w+)?(?:\s|$)/i.test(m.text||'')){
  await stop(env,m.from.id).run();
 }
 if(!c?.data?.startsWith(prefix)||c.message?.chat?.type!=='private'||c.from.id!==c.message.chat.id)return false;
 const row=await query(env,"SELECT * FROM form_followups WHERE user_id=? AND kind='club' AND token=?",String(c.from.id),c.data.slice(prefix.length)).first();
 const state=row&&await clubState(env,row,clubs);
 await api(env,'answerCallbackQuery',{callback_query_id:c.id,...(!state?{text:'Эта анкета уже закрыта или вопрос изменился.'}:{})}).catch(()=>{});
 if(state)await ask(env,c.from.id,state,c.from);
 return true;
}
async function resolve(env,row,clubs,now){
 if(row.kind==='club'){
  if(!await clubState(env,row,clubs))return;
  return {title:clubs[row.target].title,callback_data:prefix+row.token};
 }
 const early=row.kind==='invite';
 const event=await query(env,`SELECT s.revision,json_extract(s.body,'$.flow.step') step,json_extract(e.payload,'$.title') title,
 json_extract(e.payload,'$.date') start FROM yadro_public_state s JOIN crm_events e ON e.id=?
 WHERE s.user_id=? AND json_extract(s.body,'$.tx')=? AND json_extract(s.body,'$.active')=1
 AND json_extract(s.body,'$.flow.eventId')=e.id
 AND json_extract(s.body,'$.flow.step') IN ${early?"('event','gate')":"('project','issue','help','profile_review')"}
 ${early?"AND NOT EXISTS(SELECT 1 FROM yadro_public_bookings WHERE user_id=s.user_id AND event_id=e.id)":""}
 AND coalesce(json_extract(e.payload,'$.published'),1)=1
 AND coalesce(json_extract(e.payload,'$.cancelled'),0)=0 AND coalesce(json_extract(e.payload,'$.draft'),0)=0
 AND coalesce(json_extract(e.payload,'$.demo'),0)=0 AND coalesce(json_extract(e.payload,'$.test'),0)=0
 AND NOT EXISTS(SELECT 1 FROM yadro_public_bookings WHERE user_id=s.user_id AND status IN ('registered','waitlist','attended') AND kind='guest')`,row.target,row.user_id,row.token).first();
 if(!(Date.parse(event?.start)>now))return;
 // Fixed invitations take precedence over a simultaneous inactivity reminder.
 const start=Date.parse(event.start),final=start-hour/2;
 const morning=Math.floor((start+3*hour)/(24*hour))*24*hour+6*hour;
 const slot=now>=final-hour/4?final:morning<final&&Math.abs(now-morning)<hour/4?morning:null;
 if(slot!==null && await query(env,`SELECT 1 FROM crm_dialog WHERE id=? AND direction='system'
   AND ref GLOB 'PUBLIC-3-*:'||? AND ts<=? LIMIT 1`,row.user_id,row.target,new Date(slot).toISOString()).first())return;
 if(early){
  const gate=event.step==='gate';
  const date=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'}).format(new Date(event.start));
  const body=gate?'Ты можешь прийти гостем. Осталось заполнить или подтвердить анкету.':'Твоя запись пока не подтверждена.';
  return {text:'<b>'+escape(event.title)+'</b>\n\n🗓 '+date+' МСК\n\n'+body+'\n\n<b>'+(gate?'Продолжим регистрацию?':'Сможешь прийти?')+'</b>',
   button:gate?'Прийти на встречу гостем':'Да, смогу',callback_data:'yp:'+event.revision.toString(36)+(gate?':guest':':check')};
 }
 return {title:event.title,callback_data:'yp:'+event.revision.toString(36)+':resume_form'};
}
export async function followups(env,clubs,now=Date.now()){
 if(daytime(now)!==now)return;
 const {results}=await query(env,`SELECT f.*,p.blocked,m.subscribed FROM form_followups f
 LEFT JOIN crm_people p ON p.id=f.user_id LEFT JOIN channel_membership m ON m.user_id=f.user_id
 WHERE f.due<=? AND (f.sent<2 OR f.last_due<?) ORDER BY f.due LIMIT 10`,now,now-7*24*hour).all();
 for(const row of results){
  try{
   const remove=()=>query(env,'DELETE FROM form_followups WHERE user_id=? AND token=? AND sent=?',row.user_id,row.token,row.sent).run();
   if(row.blocked||row.subscribed===0||row.sent>=2||now>row.last_due+2*hour){await remove();continue}
   const target=await resolve(env,row,clubs,now);
   if(!target){await remove();continue}
   const last=row.kind==='invite'||row.sent===1||now>=row.last_due;
   const claimed=await query(env,`UPDATE form_followups SET sent=?,due=last_due WHERE user_id=? AND token=? AND sent=? AND due=?`,
    last?2:1,row.user_id,row.token,row.sent,row.due).run();
   if(!claimed.meta.changes)continue;
   await api(env,'sendMessage',{chat_id:row.user_id,parse_mode:'HTML',text:target.text||reminderText(row,target.title),
    reply_markup:{inline_keyboard:[[{text:target.button||(row.done===row.total?'Проверить ответы':'Продолжить анкету'),callback_data:target.callback_data}]]}});
  }catch{console.error('Form reminder unavailable')}
 }
}
