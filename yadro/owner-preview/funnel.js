import {progress} from '../form-followups.mjs';
import { init, googleCalendarURL } from '../flow.js';

const fields=['project','issue','help'];
const q={
  project:'Расскажи о своём проекте. Чем ты занимаешься и за что отвечаешь?',
  issue:'Какую рабочую задачу хочешь решить сейчас?',
  help:'Какая помощь тебе нужна? Например, совет практика, разбор проекта или знакомство с коллегой.',
};
const label={project:'Проект',issue:'Текущая задача',help:'Какая помощь нужна'};
const time=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit',hour12:false});
export const escape=s=>String(s??'').replace(/[<>&"]/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c]));
const button=(label,action)=>({label,action});
const urlButton=(label,url)=>({label,url});
const cabinet=button('Личный кабинет','cabinet');
const find=(events,id)=>events.find(e=>e.id===id);
export const dateText=e=>e&&Number.isFinite(Date.parse(e.date))?time.format(new Date(e.date))+' МСК':'Время уточняется';
const card=(title,text,buttons=[],extra={})=>({title,text,buttons,...extra});
const eventPicture=e=>e?.image||'/official-media/workshop.webp';
export const starts=(events,after=Date.now())=>events.filter(e=>Date.parse(e.date)>after).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
const validURL=url=>{try {const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}};
const link=(text,url)=>validURL(url)?'<a href="'+escape(url)+'">'+escape(text)+'</a>':'';
const fieldsMissing=f=>fields.filter(k=>!String(f.profile[k]||'').trim());
const profiles=()=>({project:'',issue:'',help:''});
export function newFlow(){return {...init(),profile:profiles(),bookingTypes:{},registeredAt:{}}}
export function normalizeFlow(raw){return {...newFlow(),...raw,profile:{...profiles(),...raw?.profile},bookings:{...raw?.bookings},bookingTypes:{...raw?.bookingTypes},registeredAt:{...raw?.registeredAt}};}
export function reserve(f,event){
  if(!event){f.step='calendar';return;}
  if(!f.member && f.guestUsed){f.step='restricted';return;}
  const existing=Object.keys(f.bookings).find(id=>['registered','waitlist'].includes(f.bookings[id])&&f.bookingTypes[id]!=='member'&&id!==event.id);
  if(!f.member && existing){f.step='existing';return;}
  if(f.bookings[event.id]==='registered'){f.step='confirmed';return;}
  f.bookings[event.id]=event.waitlist?'waitlist':'registered';
  f.bookingTypes[event.id]=f.member?'member':'guest';
  f.registeredAt[event.id]=new Date().toISOString();
  f.step=event.waitlist?'waitlist':'confirmed';
}
export function discardRestart(f){
  if(f.previousProfile){
    f.profile=f.previousProfile;
    delete f.previousProfile;
  }
}
export function beginForm(f,event){
  discardRestart(f);
  if(!event){f.step='calendar';return;}
  if(!f.member&&f.guestUsed){f.step='restricted';return;}
  const other=Object.keys(f.bookings).some(id=>['registered','waitlist'].includes(f.bookings[id])&&f.bookingTypes[id]!=='member'&&id!==event.id);
  if(other&&!f.member){f.step='existing';return;}
  if(['registered','waitlist'].includes(f.bookings[event.id])){f.step=f.bookings[event.id]==='registered'?'confirmed':'waitlist';return;}
  if(f.member){reserve(f,event);return;}
  const missing=fieldsMissing(f);f.step=missing[0]||'profile_review';
  f.questionCount=missing.length;
  f.introPending=!!missing.length;
}
export function openEvent(f,id,events,announcement=false){
  discardRestart(f);
  const event=find(events,id);if(!event){f.step='calendar';return;}
  f.eventId=id;f.introPending=false;f.editing=false;
  f.step=announcement?'announce':'event';
}
export function advance(f,phase,eventId,events){
  if(phase==='weekly'){f.step='calendar';return true;}
  if(!find(events,eventId))return false;
  const status=f.bookings[eventId];
  if(phase==='admit'&&status==='waitlist'&&(f.member||!f.guestUsed)){
    f.bookings[eventId]='registered';f.eventId=eventId;f.step='confirmed';return true;
  }
  if(phase==='after' && ['registered','attended'].includes(status)){
    f.eventId=eventId;f.step='after';return true;
  }
  if(status!=='registered')return false;
  if(phase==='morning'||phase==='five'){f.eventId=eventId;f.step=phase;return true;}
  if(phase==='attended'||phase==='missed'){
    f.eventId=eventId;f.bookings[eventId]=phase;
    if(phase==='attended' && (f.bookingTypes[eventId]==='guest'||(!f.bookingTypes[eventId]&&!f.member)))f.guestUsed=true;
    f.step=phase==='attended'?'after':'missed';return true;
  }
  return false;
}
export function change(f,action,value,events){
  let [kind,...rest]=String(action||'').split(':');const v=value??rest.join(':');
  const ev=find(events,f.eventId);
  f.introPending=false;
  if(['open','select'].includes(kind)){openEvent(f,String(v||f.eventId),events);return;}
  if(kind==='announce'){openEvent(f,String(v||f.eventId),events,true);return;}
  if(kind==='guest'){beginForm(f,ev);return;}
  if(kind==='restart_form' && (fields.includes(f.step)||f.step==='profile_review')){
    f.previousProfile ??= f.profile;
    f.profile=profiles();
    f.questionCount=fields.length;
    f.step=fields[0];
    f.introPending=true;
    return;
  }
  if(kind==='cancel_form'){discardRestart(f);f.editing=false;f.step=f.member?'event':'gate';return;}
  if(['cancel','reschedule'].includes(kind)){
    const id=String(v||f.eventId);
    if(['registered','waitlist'].includes(f.bookings[id]))f.bookings[id]='cancelled';
    f.eventId=id;f.step='cancelled';return;
  }
  if(kind==='text'){
    const answer=String(v||'').trim().slice(0,1200);if(!answer)return;
    if(fields.includes(f.step)){f.profile[f.step]=answer;if(f.editing){f.editing=false;f.step='profile';return;}
      const remaining=fieldsMissing(f);if(remaining.length)f.step=remaining[0];else {reserve(f,ev);if(['confirmed','waitlist'].includes(f.step))delete f.previousProfile;}return;}
    if(f.step==='profile_review'){
      if(!/^(да|всё верно|все верно|без изменений|актуально)[.!]?$/iu.test(answer))f.profile.issue=answer;
      reserve(f,ev);
    }
    return;
  }
  if(kind==='confirm_profile'&&f.step==='profile_review'){reserve(f,ev);return;}
  if(kind==='edit'&&fields.includes(v)){f.editing=true;f.step=v;return;}
  if(kind==='existing'){const id=Object.keys(f.bookings).find(k=>['registered','waitlist'].includes(f.bookings[k])&&f.bookingTypes[k]!=='member');if(id){f.eventId=id;f.step=f.bookings[id]==='waitlist'?'waitlist':'confirmed';}return;}
  if(kind==='offer'||kind==='checkout'){f.step=f.member?'member':'checkout';return;}
  if(kind==='about'||kind==='join'||kind==='question'){f.step='about';return;}
  if(kind==='profile'||kind==='edit_profile'||kind==='update_profile'){f.step='profile';return;}
  if(kind==='calendar'||kind==='menu'){f.step='calendar';return;}
  if(kind==='decline'){f.step='skipped';return;}
  if(kind==='advance')advance(f,v,f.eventId,events);
}
export function screens(f,events,links,apple){
  const e=find(events,f.eventId),name=escape(e?.title||'Встреча Ядра');
  const speaker=e?.bio||e?.speaker||'';
  const date=dateText(e);
  const community='В CMO Ядре предприниматели и руководители маркетинга внедряют автоматизацию и ИИ в бизнес, чтобы растить прибыль и маржу. На воркшопах разбираем проекты, а между встречами обсуждаем внедрение в закрытом чате.';
  const coreImage=links.image||'/official-media/support.webp';
  const contact=links.contact?[urlButton('Задать вопрос',links.contact)]:[];
  const more=starts(events,Math.max(Date.now(),Date.parse(e?.date)||0)).filter(x=>x.id!==f.eventId).slice(0,3);
  const schedule=more.length?more.map(item=>'<b>'+escape(item.title)+'</b>\n'+(item.speaker?'Встречу проведёт '+escape(item.speaker)+'\n':'')+dateText(item)).join('\n\n'):'Следующие даты появятся в афише.';
  const calLinks = e ? [link('Zoom',e.zoom),link('Google Календарь',googleCalendarURL(e)),link('Apple Календарь',apple)].filter(Boolean).join(' · ') : '';
  if(fields.includes(f.step)){
    const missing=fieldsMissing(f);
    const total=Math.max(missing.length,f.questionCount || 0);
    const number=total>1 ? ' ('+(total-missing.length+1)+' из '+total+')' : '';
    const current=card(label[f.step]+number,progress(3-missing.length,3)+'\n\n'+q[f.step],[button('Начать заново','restart_form'),button('Отменить регистрацию','cancel_form')],{input:true});
    if(!f.introPending) return [current];
    const saved=fields.filter(k=>!missing.includes(k));
    const greeting=f.member?'Ты в CMO Ядре. ':'';
    if(!saved.length) return [card('',greeting+'Чтобы записаться на встречу, ответь на три вопроса.'),current];
    const summary=saved.map(k=>'✓ <b>'+label[k]+'</b> — '+escape(f.profile[k])).join('\n');
    const left=missing.length===1?'Остался один вопрос.':'Осталось два вопроса.';
    return [card('',greeting+'В твоей анкете уже заполнено '+saved.length+' из 3 полей.\n\n'+summary+'\n\n'+left),current];
  }
  switch(f.step){
    case 'pick_fresh':{const choices=starts(events);return [card('Новый гость',choices.length?'Выбери предстоящую встречу, на которую хочет записаться гость.':'В афише пока нет предстоящих встреч.',choices.map(item=>button(dateText(item)+' · '+item.title,'open:'+item.id)))];}
    case 'event':case 'announce':{
      const body=[escape(e?.description||''),escape(speaker),date,'Сможешь прийти на мероприятие?'].filter(Boolean).join('\n\n');
      return [card(e?.title||'Встреча Ядра',body,f.step==='announce'?[button('Да, записаться','check'),button('Нет, пропущу','decline')]:[button('Да, смогу','check')],{image:eventPicture(e)})];
    }
    case 'gate':return [card('Не вижу тебя в комьюнити CMO Ядро','Встреча проходит для участников CMO Ядра.\n\n'+community+'\n\nМогу пригласить тебя гостем на ближайшее мероприятие. Попробуешь формат и потом решишь, вступать ли в Ядро.\n\nСогласен?',[button('Прийти на встречу гостем','guest'),button('Сразу вступить в CMO Ядро','join')],{image:coreImage})];
    case 'restricted':return [card('Ты уже был гостем Ядра','Следующие встречи доступны участникам закрытого комьюнити. Хочешь присоединиться?',[button('Вступить в CMO Ядро','join'),...contact,cabinet],{image:coreImage})];
    case 'profile_review':return [card('Твоя анкета уже есть',fields.map(k=>'<b>'+label[k]+':</b> '+escape(f.profile[k])).join('\n')+'\n\nТвой запрос ещё актуален? Если изменился, напиши, с какой задачей придёшь.',[button('Всё верно','confirm_profile'),button('Начать заново','restart_form'),button('Отменить регистрацию','cancel_form')],{input:true})];
    case 'profile':return [card('Твоя анкета',fields.map(k=>'<b>'+label[k]+':</b> '+escape(f.profile[k]||'Пока не заполнено')).join('\n'),fields.map(k=>button('Изменить: '+label[k],'edit:'+k)))];
    case 'confirmed':return [card(e?.title||'Встреча Ядра',(f.bookingTypes[f.eventId]==='member'?'Твоя запись подтверждена. Ждём тебя на встрече.':'Твоя запись подтверждена. Ждём тебя гостем на встрече.')+'\n\n'+date+'\n'+calLinks,[cabinet,button('Не смогу прийти','cancel:'+f.eventId)],{image:eventPicture(e)})];
    case 'morning':return [card('❗Не забудь, что сегодня ты записан на встречу',name+'\n\n'+escape(e?.description||'')+'\n\n'+date+'\n'+calLinks+'\n\nЕсли планы изменились, можно отменить запись на встречу.',[cabinet,button('Не смогу прийти','cancel:'+f.eventId)],{image:eventPicture(e)})];
    case 'five':return [card('🔴 Начинаем встречу. Подключайся!',name+'\n'+(validURL(e?.zoom)?escape(e.zoom):'Ссылка для подключения появится здесь.'),[])];
    case 'after':return [card('Спасибо, что пришёл на встречу!','Делимся календарём ближайших встреч. Если хочешь записаться, выбери встречу ниже.\n\n'+schedule+'\n\nЧто делаем дальше?',[button('Записаться на другую встречу','calendar'),button('Подробнее о CMO Ядре','about'),button('Вступить в закрытое комьюнити','join'),cabinet])];
    case 'about':return [card('CMO Ядро',community+'\n\nУчастникам доступны встречи клуба, архив воркшопов и общение с коллегами.',[urlButton('Подробнее о CMO Ядре','https://cmo.pro/community'),button('Перейти к оплате','offer'),...contact,cabinet],{image:coreImage,videoNote:links.video||''})];
    case 'checkout':return [card('Вступить в CMO Ядро','Сейчас участие стоит <b>5 000 ₽ в месяц</b>. В следующем месяце цена вырастет до 25 000 ₽ в месяц. После подтверждения оплаты тебе откроются встречи, база знаний и чат.',[urlButton('Оплатить участие',links.payment),...contact],{image:coreImage})];
    case 'existing':return [card('У тебя уже есть запись','Бесплатно можно посетить одну встречу. Если планы изменились, сначала отмени текущую запись.',[button('Моя запись','existing'),cabinet])];
    case 'waitlist':return [card('Ты в листе ожидания',name+'\n'+date+'\n\nКак только место освободится, я пришлю подтверждение.',[cabinet,button('Не смогу прийти','cancel:'+f.eventId)])];
    case 'cancelled':return [card('Запись отменена','Напоминания об этой встрече отключены. Выбери другую встречу в афише.',[button('Выбрать встречу','calendar'),cabinet])];
    case 'missed':return [card('Если не получилось прийти','Можешь выбрать другую дату. Бесплатное посещение сохранилось.',[button('Выбрать встречу','calendar'),cabinet])];
    case 'skipped':return [card('Договорились','На эту встречу тебя не записываю.',[cabinet])];
    case 'member':return [card('Ты в Ядре','Тебе доступны встречи клуба и база знаний.',[button('Выбрать встречу','calendar'),cabinet])];
    default:{const upcoming=starts(events);return [card('Ближайшие встречи',upcoming.length?'Выбери встречу.':'Новые даты появятся в афише.',[...upcoming.slice(0,16).map(item=>button(dateText(item)+' · '+item.title,'open:'+item.id)),cabinet])];}
  }
}
