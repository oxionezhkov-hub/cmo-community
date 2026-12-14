import {crmFetch} from './crm-history.mjs';
import cover from './edtech-analytics.jpg';

const entry = 'gc_edtech_402';
const post = 'https://t.me/c/3803744801/286/402';
const chat = '-1003803744801';
const title = 'Чёрная дыра в аналитике. Куда исчезают деньги онлайн-школы';
const caption = '<b>🕳 ' + title + '</b>\n\n15 декабря · 11:00 МСК\nЕгор Иванов и Виктория Омельченко\n\nЧтобы прийти на эфир, заполни короткую анкету EdTech Club. После неё пришлю ссылку на пост с эфиром.';
const key = id => 'edtech:402:form:' + id;
async function telegram(env, method, data) {
  const multipart = data instanceof FormData;
  const response = await crmFetch(env, 'https://api.telegram.org/bot' + env.BOT_TOKEN + '/' + method, {
    method:'POST', headers:multipart ? {} : {'content-type':'application/json'},
    body:multipart ? data : JSON.stringify(data)
  });
  const result = await response.json();
  if (!result.ok) throw Error('EdTech: ' + method + ' failed (' + result.error_code + ')');
  return result.result;
}
async function sendCover(env, id, known) {
  const form = new FormData();
  form.set('chat_id', String(id));
  form.set('parse_mode','HTML');
  form.set('caption', known ? '<b>🕳 ' + title + '</b>\n\n15 декабря · 11:00 МСК\nТвоя анкета EdTech Club уже заполнена.' : caption);
  form.set('photo', new Blob([cover], {type:'image/jpeg'}), 'edtech.jpg');
  await telegram(env,'sendPhoto',form);
}
async function sendPost(env,id) {
  const buttons = [[{text:'Открыть пост с эфиром',url:post}]];
  // A private post only opens for members. Offer the same invitation to everyone.
  let invite = await env.KV.get('edtech:402:invite');
  if (!invite) {
    const details = await telegram(env,'getChat',{chat_id:chat}).catch(()=>null);
    invite = details?.invite_link;
    if (!invite) {
      const link = await telegram(env,'createChatInviteLink',{chat_id:chat,name:'Эфир EdTech · GetCourse',creates_join_request:true}).catch(()=>null);
      invite = link?.invite_link;
    }
    if (invite) await env.KV.put('edtech:402:invite',invite,{expirationTtl:86400});
  }
  if (invite) buttons.push([{text:'Вступить в EdTech Club',url:invite}]);
  await telegram(env,'sendMessage',{chat_id:id,text:'Анкета готова ✅\n\nВот пост с эфиром «'+title+'».' +
    (invite ? ' Если ты ещё не в EdTech Club, сначала вступи в чат, затем открой пост.' : ''),reply_markup:{inline_keyboard:buttons}});
}
export async function edtechEvent(update,env,questions,save) {
  const cq=update.callback_query, msg=cq?.message || update.message, from=cq?.from || msg?.from;
  if (msg?.chat?.type!=='private' || !from || String(msg.chat.id)!==String(from.id)) return false;
  const id=from.id, text=(msg.text || '').trim(), test=String(id)===String(env.ADMIN_ID);
  const start=!cq && /^\/start(?:@\w+)?(?:\s+(\S+))?$/.exec(text);
  if (start && start[1]===entry) {
    const known=!test && !!await env.KV.get('mod:anketa:edtech:'+id);
    await sendCover(env,id,known);
    if (known) { await sendPost(env,id); await env.KV.delete(key(id)); return true; }
  } else if (cq && !cq.data?.startsWith('gc402_skip_')) return false;
  const current=await env.KV.get(key(id),'json');
  if (start && start[1]!==entry) {
    if (current) await env.KV.delete(key(id));
    return false;
  }
  if (!start && !current) {
    if (cq) await telegram(env,'answerCallbackQuery',{callback_query_id:cq.id,text:'Эта анкета уже закрыта.'});
    return !!cq;
  }
  if (!cq && !start && text.startsWith('/')) return false;
  const state=(start && test ? null : current) || {step:0,answers:{}};
  if (!start) {
    if (update.update_id != null && state.lastUpdate === update.update_id) return true;
    const q=questions[state.step];
    if (cq) {
      await telegram(env,'answerCallbackQuery',{callback_query_id:cq.id});
      if (q.required || cq.data!=='gc402_skip_'+state.step) return true;
    } else if (!text || (q.required && text.length<2)) {
      await telegram(env,'sendMessage',{chat_id:id,text:'Ответь, пожалуйста, текстом'+(q.required?' и чуть подробнее.':'.')});
      return true;
    }
    state.answers[q.key]=cq || text==='-' ? '' : text.slice(0,1500);
    state.step++;
    state.lastUpdate=update.update_id;
  }
  while (questions[state.step]?.auto==='username' && from.username) {
    state.answers[questions[state.step].key]='@'+from.username;
    state.step++;
  }
  if (state.step===questions.length) {
    if (!test && !await env.KV.get('mod:anketa:edtech:'+id)) await save(env,'edtech',id,from,state.answers);
    await sendPost(env,id);
    await env.KV.delete(key(id));
  } else {
    await env.KV.put(key(id),JSON.stringify(state),{expirationTtl:7*86400});
    const q=questions[state.step];
    await telegram(env,'sendMessage',{chat_id:id,text:q.text,...(q.required?{}:{reply_markup:{inline_keyboard:[[{text:'Пропустить',callback_data:'gc402_skip_'+state.step}]]}})});
  }
  return true;
}
