import {crmSent} from './crm-history.mjs';
const handle='@cmocommunity';
const invite='https://t.me/+vXTm4p9C6zVhOTRi';
const configKey='channel:verified:vXTm4p9C6zVhOTRi';
const idPattern=/^-100\d{6,14}$/;
async function telegram(env,method,payload){
 const response=await fetch('https://api.telegram.org/bot'+env.BOT_TOKEN+'/'+method,{
  method:'POST',body:JSON.stringify(payload),headers:{'Content-Type':'application/json'},
  redirect:'manual',signal:AbortSignal.timeout(5000)
 });
 const result=await response.json();
 if(!response.ok||!result.ok)throw Object.assign(Error('Channel API unavailable'),{code:result.error_code||response.status,retry:result.parameters?.retry_after});
 return result.result;
}
export function subscribed(member){
 if(['member','creator','administrator'].includes(member?.status))return 1;
 if(['left','kicked'].includes(member?.status))return 0;
 if(member?.status==='restricted'&&typeof member.is_member==='boolean')return Number(member.is_member);
 return null;
}
async function verifyChannel(env,candidate){
 const chat=await telegram(env,'getChat',{chat_id:candidate});
 if(candidate===handle&&'@'+String(chat.username).toLowerCase()!==handle)return;
 if(chat.type!=='channel'||!idPattern.test(String(chat.id)))return;
 const self=await telegram(env,'getChatMember',{chat_id:chat.id,user_id:Number(env.BOT_TOKEN.split(':')[0])});
 if(!['administrator','creator'].includes(self.status))return;
 const data={id:String(chat.id),checked:Date.now()};
 await env.KV.put(configKey,JSON.stringify(data));
 return data;
}
async function record(db,channel,user,status,date){
 await db.prepare(`INSERT INTO channel_membership(user_id,subscribed,checked_at,chat_id) VALUES(?,?,?,?)
 ON CONFLICT(user_id) DO UPDATE SET subscribed=excluded.subscribed,checked_at=excluded.checked_at,chat_id=excluded.chat_id
 WHERE excluded.checked_at>=channel_membership.checked_at`).bind(String(user),status,date,channel).run();
}
async function check(env,channel,user){
 const date=new Date().toISOString();
 let status=null;
 try{status=subscribed(await telegram(env,'getChatMember',{chat_id:channel,user_id:Number(user)}))}catch{}
 await record(env.YADRO_REVIEW_DB,channel,user,status,date);
 return status;
}
async function saveSubscriber(db,channel,user,date){
 // Telegram IDs are stable. Names and handles can change or be reused.
 await db.prepare(`INSERT INTO crm_people(id,name,username)
 SELECT user_id,?,? FROM channel_membership WHERE user_id=? AND chat_id=? AND subscribed=1 AND checked_at=?
 ON CONFLICT(id) DO UPDATE SET name=COALESCE(NULLIF(excluded.name,''),name),username=excluded.username
 WHERE crm_people.last_active<=?`).bind([user.first_name,user.last_name].filter(Boolean).join(' '),user.username||'',String(user.id),channel,date,date).run();
}
export async function channelSync(env){
 const db=env.YADRO_REVIEW_DB;
 await db.prepare('DELETE FROM channel_pending WHERE expires<=?').bind(Date.now()).run();
 let config=await env.KV.get(configKey,'json');
 if(!config||Date.now()-config.checked>3600000)config=await verifyChannel(env,config?.id||handle);
 if(!config||Number(await env.KV.get('channel:pause'))>Date.now())return;
 const stats=await env.KV.get('channel:stats','json');
 if(stats?.id!==config.id||Date.now()-stats.at>=300000){
  const total=await telegram(env,'getChatMemberCount',{chat_id:config.id}).catch(()=>null);
  if(Number.isSafeInteger(total)&&total>=0)await env.KV.put('channel:stats',JSON.stringify({id:config.id,total,at:Date.now()}),{expirationTtl:3600});
 }
 const {results}=await db.prepare(`SELECT p.id FROM crm_people p LEFT JOIN channel_membership m ON p.id=m.user_id AND m.chat_id=?
 WHERE m.user_id IS NULL OR (m.subscribed IS NULL AND m.checked_at<?) OR m.checked_at<?
 ORDER BY m.checked_at ASC,p.last_active DESC LIMIT 30`).bind(config.id,new Date(Date.now()-3600000).toISOString(),new Date(Date.now()-86400000).toISOString()).all();
 for(const {id} of results){
  const date=new Date().toISOString();
  let member;
  try{member=await telegram(env,'getChatMember',{chat_id:config.id,user_id:Number(id)})}
  catch(error){
   if(error.code===429){
    await env.KV.put('channel:pause',String(Date.now()+1000*(Number(error.retry)||60)));
    break;
   }
   // A single unknown user must not halt the scan. Stop on provider outages.
   if(error.code!==400)break;
  }
  const status=subscribed(member);
  await record(db,config.id,id,status,date);
  if(status===1&&String(member.user?.id)===id&&!member.user.is_bot)await saveSubscriber(db,config.id,member.user,date);
 }
}
const prefix='sub:check:';
const ack=(env,c,text)=>telegram(env,'answerCallbackQuery',{callback_query_id:c.id,text}).catch(()=>{});
async function prompt(env,id,token,status){
 const payload={chat_id:id,parse_mode:'HTML',text:status===0?
  '<b>Подпишись на канал CMO Community</b>\n\nТам публикуем анонсы встреч и разборы. После подписки нажми «Проверить подписку» — продолжим с того же места.':
  'Не удалось проверить подписку. Попробуй ещё раз через минуту — твой шаг сохранён.',
  reply_markup:{inline_keyboard:[[{text:'Подписаться на канал',url:invite}],[{text:'Проверить подписку',callback_data:prefix+token}]]}};
 const result=await telegram(env,'sendMessage',payload);
 await crmSent(env,'sendMessage',payload,{ok:true,result}).catch(()=>{});
}
export async function channelUpdate(update,env){
 const member=update.chat_member||update.my_chat_member;
 const message=update.message,cb=update.callback_query;
 const chat=message?.chat||cb?.message?.chat;
 const from=message?.from||cb?.from;
 const priv=chat?.type==='private'&&from?.id&&from.id===chat.id&&!from.is_bot;
 if(!priv&&member?.chat?.type!=='channel')return false;
 const db=env.YADRO_REVIEW_DB;
 let config=await env.KV.get(configKey,'json');
 if(!priv){
  if(!config||String(member.chat.id)!==config.id)return false;
  if(update.my_chat_member&&!['creator','administrator'].includes(member.new_chat_member.status)){
   await env.KV.delete(configKey);return false;
  }
  if(update.chat_member&&!member.new_chat_member.user.is_bot){
   const {user}=member.new_chat_member,status=subscribed(member.new_chat_member),date=new Date(member.date*1000).toISOString();
   await record(db,config.id,user.id,status,date);
   if(status===1)await saveSubscriber(db,config.id,user,date);
  }
  return false;
 }
 // Payment receipts are service updates and must always reach their handler.
 if(message?.successful_payment||message?.refunded_payment)return false;
 const id=String(from.id),retry=cb?.data?.startsWith(prefix);
 if(!config)config=await verifyChannel(env,handle).catch(()=>null);
 const status=config?await check(env,config.id,id):null;
 if(retry){
  if(status!==1){
   await ack(env,cb,status===0?'Пока не вижу подписку. Подпишись и нажми ещё раз.':'Telegram не ответил. Попробуй ещё раз через минуту.');
   return true;
  }
  const row=await db.prepare('DELETE FROM channel_pending WHERE user_id=? AND token=? AND expires>? RETURNING payload')
   .bind(id,cb.data.slice(prefix.length),Date.now()).first();
  if(!row){await ack(env,cb,'Эта кнопка устарела. Открой последнюю карточку или снова нажми /start.');return true}
  const saved=JSON.parse(row.payload);
  if(saved.message){
   await ack(env,cb,'Подписка подтверждена!');
   delete update.callback_query;
   update.message={...saved.message,from,chat};
  }else{
   update.callback_query={...cb,data:saved.data,message:{chat,message_id:saved.message_id}};
  }
  await telegram(env,'deleteMessage',{chat_id:id,message_id:cb.message.message_id}).catch(()=>{});
  return false;
 }
 if(status===1){
  await db.prepare('DELETE FROM channel_pending WHERE user_id=?').bind(id).run();
  return false;
 }
 if(cb)await ack(env,cb);
 const token=crypto.randomUUID();
 // Never store the bot's message or the full chat history. Only resume the latest action.
 const pending=message?{message}:{data:cb.data,message_id:cb.message.message_id};
 await db.prepare('INSERT OR REPLACE INTO channel_pending(user_id,token,payload,expires) VALUES(?,?,?,?)')
  .bind(id,token,JSON.stringify(pending),Date.now()+86400000).run();
 await prompt(env,id,token,status);
 return true;
}
