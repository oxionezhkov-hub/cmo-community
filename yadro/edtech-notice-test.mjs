// Only the bot owner can rehearse, using their own identity in the EdTech group.
export async function ownerNoticeTest(update,env,ctx,api) {
  const button=update.callback_query;
  const msg=button?.message || update.message;
  const user=button?.from || msg?.from;
  if (!env.ADMIN_ID || String(user?.id)!==String(env.ADMIN_ID) || msg?.sender_chat) return false;
  const marker='edtech:owner-notice:'+user.id;
  const ttl={expirationTtl:1800};
  const form=marker+':form';
  const text=(msg?.text||'').trim();
  if (!button && String(msg?.chat?.id)==='-1003803744801' && text.toLowerCase()==='тест анкеты') {
    const deleted=await api.tg(env,'deleteMessage',{chat_id:msg.chat.id,message_id:msg.message_id});
    if (!deleted.ok) {
      await api.sendHtml(env,user.id,'Тест: Telegram не дал удалить тестовое сообщение в EdTech.');
      return true;
    }
    await env.KV.put(marker,'ready',ttl);
    await env.KV.delete(form);
    const shown=await api.sendEphemeral(env,msg.chat.id,user.id,
      'Сообщение не отправлено: чтобы писать в <b>@CMO EdTech</b>, сначала заполни короткую анкету 👇','edtech',msg.message_thread_id);
    if (!shown) await api.groupNotice(env,msg.chat.id,user,'edtech',ctx,msg.message_thread_id);
    return true;
  }
  if (msg?.chat?.type!=='private' || String(msg.chat.id)!==String(user.id)) return false;
  if (button && button.data!=='owner_notice_skip') return false;
  const phase=await env.KV.get(marker);
  if (!phase) return false;
  const open=!button && /^\/start(?:@\w+)?\s+mod_edtech$/.test(text);
  if (!button && text.startsWith('/') && !open) {
    await env.KV.delete(marker);
    await env.KV.delete(form);
    return false;
  }
  if (!open && phase!=='form') return false;
  const questions=api.questions;
  const state=open ? {step:0} : await env.KV.get(form,'json');
  if (!state) return false;
  if (button) await api.tg(env,'answerCallbackQuery',{callback_query_id:button.id});
  if (!open) {
    const q=questions[state.step];
    if (button && (q.required || button.message.message_id!==state.messageId)) return true;
    if (!button && (!text || (q.required && text.length<2))) {
      await api.sendHtml(env,user.id,'Ответь, пожалуйста, текстом и чуть подробнее.');
      return true;
    }
    state.step++;
  }
  while (questions[state.step]?.auto==='username' && user.username) state.step++;
  if (state.step===questions.length) {
    await env.KV.delete(marker);
    await env.KV.delete(form);
    await api.sendHtml(env,user.id,'Тест завершён ✅ Твоя настоящая анкета сохранена.');
  } else {
    const q=questions[state.step];
    const sent=await api.sendHtml(env,user.id,q.text,q.required?undefined:{inline_keyboard:[[{text:'Пропустить',callback_data:'owner_notice_skip'}]]});
    state.messageId=sent.result?.message_id;
    await env.KV.put(form,JSON.stringify(state),ttl);
    await env.KV.put(marker,'form',ttl);
  }
  return true;
}
