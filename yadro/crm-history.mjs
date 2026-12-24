const flags=['','group_seen','form_done','event_interest','event_confirmed','core_interest','core_joined'];
const utc=seconds=>new Date(seconds?seconds*1000:Date.now()).toISOString();
const valid=id=>/^\d{1,20}$/.test(String(id));
function statement(e,sql,...params){return e.YADRO_REVIEW_DB.prepare(sql).bind(...params)}
function row(e,id,dir,ref,body,ts){return statement(e,'INSERT OR IGNORE INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,?,?,?,?)',String(id),dir,ref,body,ts)}
function mark(e,id,stage){const col=flags[stage];return statement(e,'INSERT INTO crm_people(id,stage,'+col+') VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET stage=MAX(stage,excluded.stage),'+col+'=1',String(id),stage)}
export async function crmStage(e,id,stage,ref,summary,answers){
 if(!valid(id)||!flags[stage])return;
 const rows=[mark(e,id,stage),row(e,id,'system',ref,summary,utc())];
 if(answers)rows.push(statement(e,"UPDATE crm_people SET answers=json_patch(CASE WHEN json_type(answers)='object' THEN answers ELSE '{}' END,?) WHERE id=?",JSON.stringify(answers),String(id)));
 await e.YADRO_REVIEW_DB.batch(rows);
}
function input(m){
 const attachment=m.voice||m.video_note||m.video||m.animation||m.audio||m.document||m.sticker||m.photo?.at(-1);
 const kind=['voice','video_note','video','animation','audio','document','sticker','photo'].find(k=>m[k]);
 const other=m.contact||m.location||m.venue||m.poll||m.dice||m.checklist||m.story;
 return {text:m.text??m.caption??(attachment?'['+kind+']':other?JSON.stringify(other):'[Служебное сообщение]'),file:attachment?.file_id,kind}
}
function startTitle(arg){
 if(!arg)return 'Главное меню';
 if(arg==='yadro_events')return 'Афиша встреч CMO Ядра';
 if(arg.startsWith('yadro_event_'))return 'Регистрация на встречу Ядра · '+arg.slice('yadro_event_'.length);
 if(arg.startsWith('yadro_test'))return 'Тест регистрации · '+arg;
 if(arg.startsWith('mod_'))return 'Анкета клуба · '+arg.slice(4);
 if(arg.startsWith('networking'))return 'Регистрация на нетворкинг · '+arg;
 return arg;
}
export async function crmInbound(e,u){
 const m=u.message||u.edited_message,c=u.callback_query,membership=u.my_chat_member||u.chat_member,join=u.chat_join_request;
 const chat=m?.chat||c?.message?.chat||membership?.chat||join?.chat;
 const who=m?.from||c?.from||join?.from||(u.my_chat_member?chat:u.chat_member?.new_chat_member?.user);
 if(chat?.type==='channel')return; // channelUpdate handles subscribers separately from group activity.
 if(!chat||!who||who.is_bot||!valid(who.id)||m?.sender_chat)return;
 const priv=chat.type==='private',id=String(who.id);
 if(!priv&&u.my_chat_member)return;
 if(!priv&&u.chat_member&&!['member','administrator','creator','restricted'].includes(membership.new_chat_member.status))return;
 const blocked=priv?(u.my_chat_member?(['kicked','left'].includes(membership.new_chat_member.status)?1:0):0):null;
 const ts=utc(m?.edit_date||m?.date||membership?.date||join?.date);
 const rows=[statement(e,`INSERT INTO crm_people(id,name,username,blocked,last_active) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE name END, username=excluded.username,blocked=COALESCE(excluded.blocked,blocked),last_active=MAX(last_active,excluded.last_active)`,id,[who.first_name,who.last_name].filter(Boolean).join(' '),who.username||'',blocked,ts)];
 if(!priv){rows.push(mark(e,id,1));await e.YADRO_REVIEW_DB.batch(rows);return}
 const ref='IN-'+id+'-'+(m?m.message_id+(u.edited_message?'-edit-'+u.update_id:''):u.update_id+'-callback');
 if(m){const msg=input(m);rows.push(row(e,id,'user',ref,msg.text,ts));
  if(msg.file)rows.push(statement(e,'INSERT OR IGNORE INTO crm_user_media(id,ref,file_id,kind) VALUES(?,?,?,?)',id,ref,msg.file,msg.kind));
  const match=String(m.text||'').match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/i);
  if(match){const arg=match[1]||'';rows.push(row(e,id,'system','FLOW-'+u.update_id,'Запустил · '+startTitle(arg),ts));if(/^networking/i.test(arg))rows.push(mark(e,id,3))}
 }else if(c){const label=c.message?.reply_markup?.inline_keyboard?.flat().find(b=>b.callback_data===c.data)?.text;rows.push(row(e,id,'user',ref,label?'Нажатие · '+label:'Действие · '+(c.data||'кнопка'),ts))}
 else if(u.my_chat_member)rows.push(row(e,id,'system','BOT-'+u.update_id,blocked?'Заблокировал бота':'Бот доступен',ts));
 await e.YADRO_REVIEW_DB.batch(rows);
}
function summary(payload,method){
 const source=String(payload.text||payload.caption||'').replace(/<[^>]+>/g,'').replace(/https?:\/\/\S+/g,'[ссылка]').replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi,'[email]').replace(/[*_`]/g,'').trim();
 const first=source.split(/\n/)[0].slice(0,100);
 return first||({sendPhoto:'Карточка с фото',sendDocument:'Документ',sendVideo:'Видео',sendMediaGroup:'Альбом',sendVoice:'Голосовое',sendVideoNote:'Видеосообщение'}[method])||'Сообщение бота';
}
export async function crmSent(e,method,body,result){
 if(!e?.YADRO_REVIEW_DB||!body||!/^send|^copyMessage$|^forwardMessage$|^editMessage(Text|Caption)$/.test(method))return;
 const p=body instanceof FormData?{chat_id:body.get('chat_id'),caption:body.get('caption'),text:body.get('text')}:body;
 if(!valid(p.chat_id))return;
 const id=String(p.chat_id);
 if(!result?.ok){if(result?.error_code===403&&/blocked by the user/i.test(result.description||''))await statement(e,'INSERT INTO crm_people(id,blocked) VALUES(?,1) ON CONFLICT(id) DO UPDATE SET blocked=1',id).run();return}
 const rows=[statement(e,'INSERT INTO crm_people(id,blocked) VALUES(?,0) ON CONFLICT(id) DO UPDATE SET blocked=0',id)];
 for(const m of [result.result].flat()){if(!m?.message_id)continue;const ref='OUT-'+id+'-'+m.message_id;rows.push(statement(e,"INSERT INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,'bot',?,?,?) ON CONFLICT(id,direction,ref) DO UPDATE SET body=excluded.body",id,ref,summary(p,method),utc(m.date)))}
 await e.YADRO_REVIEW_DB.batch(rows)
}
export async function crmFetch(e,url,options){
 const response=await fetch(url,options);
 const method=String(url).split('/').pop()?.split('?')[0];
 if(/^(send|editMessage(Text|Caption)|forwardMessage|copyMessage)/.test(method)&&options?.body){
  try{const p=options.body instanceof FormData?options.body:JSON.parse(options.body);await crmSent(e,method,p,await response.clone().json())}catch{console.error('CRM outbound journal write failed')}
 }
 return response;
}
export async function crmAdminCommand(e,u,base){
 const m=u.message;if(!m||m.chat.type!=='private'||String(e.ADMIN_ID)!==String(m.from?.id)||!/^\/(?:yadro_admin(?:@\w+)?|start(?:@\w+)?\s+yadro_admin)$/i.test((m.text||'').trim()))return false;
 const r=await crmFetch(e,'https://api.telegram.org/bot'+e.BOT_TOKEN+'/sendMessage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:m.chat.id,text:'Встречи, пользователи и диалоги CMO.',reply_markup:{inline_keyboard:[[{text:'Открыть сайт админки',url:base+'/yadro-admin'}]]}})});
 if(!(await r.json()).ok)throw Error('CRM admin button failed');return true;
}
export async function crmProfile(e,u){
 const m=u.message||u.callback_query?.message;
 if(m?.chat?.type!=='private'||!valid(m.chat.id))return;
 const id=String(m.chat.id),key='crm-v2:profile-sync:'+id;
 if(await e.KV.get(key))return;
 const r=await fetch('https://api.telegram.org/bot'+e.BOT_TOKEN+'/getChat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:id})});
 if(!r.ok)return;
 const info=(await r.json()).result;
 if(!info||String(info.id)!==id)return;
 await statement(e,'UPDATE crm_people SET bio=?,avatar=? WHERE id=?',info.bio||'',info.photo?.small_file_id||'',id).run();
 await e.KV.put(key,'1',{expirationTtl:86400});
}
