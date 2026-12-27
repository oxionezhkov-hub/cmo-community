import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {ownerUpdate, publicDeliver} from './owner-preview/test.js';
import {telegramParts} from './owner-preview/transport.js';

function setup(t) {
  const local=new DatabaseSync(':memory:');
  for(const name of ['0001_owner_preview','0002_crm','0005_public_registration','0006_public_reminders','0008_event_form_import','0009_channel','0011_form_followups'])
    local.exec(readFileSync(new URL('./migrations/'+name+'.sql',import.meta.url),'utf8'));
  const all=[],kv=new Map();let seq=40;
  const db={prepare(sql){
    const query=local.prepare(sql);
    const bind=(...args)=>({
      first:async()=>query.get(...args)||null,
      all:async()=>({results:query.all(...args)}),
      run:()=>({meta:query.run(...args)}),
    });
    return {...bind(),bind};
  },batch:async(list)=>{
    local.exec('BEGIN');try{const result=list.map(q=>q.run());local.exec('COMMIT');return result;}catch(e){local.exec('ROLLBACK');throw e;}
  }};
  const env={BOT_TOKEN:'dummy',ADMIN_ID:'100',YADRO_REVIEW_DB:db,
    KV:{get:async k=>kv.get(k)||null},YADRO_REVIEW_AI:{run:async()=>({text:'Распознанный проект'})}};
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(String(url).includes('/file/bot'))return new Response(new Uint8Array([1,2]));
    const method=String(url).split('/').pop();
    const data=options.body instanceof FormData?Object.fromEntries(options.body):JSON.parse(options.body);
    if(typeof data.reply_markup==='string')data.reply_markup=JSON.parse(data.reply_markup);
    const id=data.message_id||++seq;
    all.push({method,...data,message_id:id});
    return Response.json({ok:true,result:method==='getFile'?{file_path:'voice/mock.ogg'}:{message_id:id}});
  });
  const put=(id,offset,patch={})=>local.prepare('INSERT OR REPLACE INTO crm_events VALUES(?,?)').run(id,JSON.stringify({
    id,date:new Date(Date.now()+offset*86400000).toISOString(),title:'Встреча '+id+' &<',speaker:'Спикер',description:'Практика',zoom:'https://zoom.us/test',...patch
  }));
  put('assistant-dec20',7);put('next',9,{zoom:'https://zoom.us/j/987654321'});put('third',12);put('fourth',30);put('past',-4);put('draft',5,{draft:true});
  const booking=(id,eid)=>local.prepare('SELECT * FROM yadro_public_bookings WHERE user_id=? AND event_id=?').get(String(id),eid);
  const state=id=>JSON.parse(local.prepare('SELECT body FROM yadro_public_state WHERE user_id=?').get(String(id)).body);
  const last=id=>all.filter(x=>['sendMessage','sendPhoto','editMessageText','sendDocument'].includes(x.method)&&String(x.chat_id)===String(id)).at(-1);
  const markup=(id,label)=>last(id).reply_markup?.inline_keyboard.flat().find(b=>b.text===label);
  const message=(id,text,extra={})=>({update_id:++seq,message:{message_id:seq,chat:{id,type:'private'},from:{id,first_name:'Иван'},text,...extra}});
  const send=(id,text,extra)=>ownerUpdate(message(id,text,extra),env);
  const callback=(id,data,messageId=last(id)?.message_id)=>({update_id:++seq,callback_query:{id:String(seq),from:{id},data,message:{chat:{id,type:'private'},message_id:messageId}}});
  const click=(id,label,identity)=>{const b=markup(id,label);assert.ok(b?.callback_data,label);const update=callback(id,b.callback_data);Object.assign(update.callback_query.from,identity);return ownerUpdate(update,env);};
  return {local,all,env,kv,put,booking,state,last,markup,message,send,callback,click};
}
test('both public links share one registration; catalog edits its original message and preserves the snapshot',async t=>{
  const x=setup(t),id=101,id2=102;
  await x.send(id,'/start yadro_events');
  const initial=x.last(id);
  assert.match(initial.text,/assistant-dec20/);assert.doesNotMatch(initial.text,/fourth|draft|past/);
  assert.equal(x.markup(id,'Личный кабинет').web_app.url,'https://cmo-razbory.oxion-ezhkov.workers.dev/app');
  x.put('new-first',1);
  await x.click(id,'Хочу записаться');
  const chosen=x.last(id);assert.equal(chosen.method,'editMessageText');assert.equal(chosen.message_id,initial.message_id);
  assert.match(chosen.text,/На какую встречу хочешь записаться/);assert.doesNotMatch(chosen.text,/new-first/);
  await x.click(id,chosen.reply_markup.inline_keyboard[0][0].text);
  const direct='/start yadro_event_assistant-dec20';
  await x.send(id2,direct);
  assert.equal(x.last(id).caption,x.last(id2).caption);
  assert.match(x.last(id).caption,/Встреча assistant-dec20 &amp;&lt;/);
  await x.click(id,'Да, смогу');await x.click(id,'Прийти на встречу гостем');
  assert.match(x.last(id).text,/Проект \(1 из 3\)/);
  assert.equal(await x.send(id2,'Чужой ответ'),false);
  assert.equal(await x.send(id,'/start mod_seo'),false);assert.equal(await x.send(id,'Ответ в другой сценарий'),false);
  assert.equal(x.state(id).flow.profile.project,'');
  await x.send(id,direct);await x.click(id,'Да, смогу');await x.click(id,'Прийти на встречу гостем');
  await x.send(id,undefined,{voice:{file_id:'voice',duration:2,file_size:1000}});
  await x.send(id,'Задача');const lastInput=x.message(id,'Помощь');await ownerUpdate(lastInput,x.env);
  assert.equal(queued(x,id),undefined);
  const confirmation=x.last(id);
  assert.match(confirmation.caption,/Твоя запись подтверждена/);
  assert.match(confirmation.caption,/Google Календарь/);assert.match(confirmation.caption,/Apple Календарь/);
  assert.match(confirmation.caption,/Ссылка на Zoom появится/);assert.doesNotMatch(confirmation.caption,/zoom\.us\/test/);
  assert.equal(x.state(id).flow.profile.project,'Распознанный проект');
  const b=x.booking(id,'assistant-dec20');assert.equal(b.kind,'guest');assert.equal(b.status,'registered');
  assert.equal(x.booking(id2,'assistant-dec20'),undefined);
  await ownerUpdate(lastInput,x.env);assert.equal(x.last(id),confirmation);
  assert.equal(await publicDeliver(x.env,'five','assistant-dec20',id,b.registered_at),true);
  assert.doesNotMatch(x.last(id).text,/zoom\.us\/test|Подключайся/);
  const cancel=confirmation.reply_markup.inline_keyboard[1][0].callback_data;
  await ownerUpdate(x.callback(id2,cancel),x.env);assert.equal(x.booking(id,'assistant-dec20').status,'registered');
  await ownerUpdate(x.callback(id,cancel),x.env);assert.equal(x.booking(id,'assistant-dec20').status,'cancelled');
  assert.equal(await publicDeliver(x.env,'morning','assistant-dec20',id,b.registered_at),false);
  await x.send(id,direct);await x.click(id,'Да, смогу');await x.click(id,'Прийти на встречу гостем');
  await x.click(id,'Всё верно');const renewed=x.booking(id,'assistant-dec20');assert.notEqual(renewed.registered_at,b.registered_at);
  await ownerUpdate(x.callback(id,cancel),x.env);assert.equal(x.booking(id,'assistant-dec20').status,'registered');
  x.put('assistant-dec20',-1);
  const correctCancel=x.last(id).reply_markup.inline_keyboard[1][0].callback_data;
  await ownerUpdate(x.callback(id,correctCancel),x.env);assert.equal(x.booking(id,'assistant-dec20').status,'registered');
  assert.match(x.last(id).text,/Встреча уже началась/);
  assert.equal(await publicDeliver(x.env,'after','assistant-dec20',id,renewed.registered_at),false);
  assert.equal(x.booking(id,'assistant-dec20').status,'registered');
});
test('confirmed guest attendance restricts future registration; active residents book, checkout notifies owner on issuance',async t=>{
  const x=setup(t),id=110,direct='/start yadro_event_next';
  await x.send(id,direct);
  x.local.prepare("INSERT INTO yadro_public_bookings VALUES(?,?,'attended','guest',?)").run(String(id),'past',new Date(Date.now()-10*86400000).toISOString());
  await x.click(id,'Да, смогу');assert.match(x.last(id).caption,/Ты уже был гостем/);
  await x.click(id,'Вступить в CMO Ядро');assert.equal(x.last(100),undefined);
  await x.click(id,'Перейти к оплате');assert.match(x.last(id).caption,/5 000/);assert.match(x.last(100).text,/Telegram ID 110/);
  x.kv.set('user:'+id,{approved:true,email:'user@cmo.pro'});
  await x.send(id,direct);await x.click(id,'Да, смогу');
  assert.equal(x.state(id).flow.step,'confirmed');
  assert.equal(x.booking(id,'next').kind,'member');
  assert.match(x.last(id).caption,/zoom\.us\/j\/987654321/);
  await x.send(id,'/start yadro_event_third');await x.click(id,'Да, смогу');
  assert.equal(x.booking(id,'third').status,'registered');
  assert.equal(await x.send(id,'/start yadro_test'),false);
  await x.send(id,'/start yadro_event_draft');assert.match(x.last(id).text,/Запись на эту встречу закрыта/);
  assert.equal(x.local.prepare('SELECT COUNT(*) AS n FROM owner_state').get().n,0);
});
test('long Telegram paragraphs retain HTML escaping, formatting and valid UTF-16 boundaries',()=>{
  const text='Ядро &amp;&lt; 🎙'.repeat(450);
  const chunks=telegramParts('<b>'+text+'</b>');
  assert.ok(chunks.length>1);
  assert.equal(chunks.map(x=>x.slice(3,-4)).join(''),text);
  assert.ok(chunks.every(x=>x.startsWith('<b>')&&x.endsWith('</b>')));
});
test('free event reuses imported answers for the matching Telegram user and keeps newer replies',async t=>{
  const x=setup(t),id=555,identity={username:'Example_User',first_name:'Пётр',last_name:'Иванов'};
  x.local.prepare('INSERT INTO event_form_import VALUES(?,?,?,NULL)').run('example_user','Иванов Петр',JSON.stringify({project:'Проект из формы',issue:'Старая задача',help:'Цель из формы'}));
  x.local.prepare('INSERT INTO crm_people(id,answers) VALUES(?,?)').run(String(id),JSON.stringify({issue:'Новая задача'}));
  for (const [user,person] of [[556,{...identity,first_name:'Юрий'}],[id,identity],[557,identity]]) {
    await x.send(user,'/start yadro_event_assistant-dec20');
    await x.click(user,'Да, смогу',person);await x.click(user,'Прийти на встречу гостем',person);
    if(user!==id){assert.equal(x.state(user).flow.profile.project,'');continue;}
    assert.equal(x.state(user).flow.step,'profile_review');
    assert.deepEqual(x.state(user).flow.profile,{project:'Проект из формы',issue:'Новая задача',help:'Цель из формы'});
  }
});
test('partial guest profiles explain saved fields and count only unanswered questions',async t=>{
  const x=setup(t);
  for(const id of [601,602]){
    const answers=id===601?{project:'A & B',help:'Совет'}:{issue:'Продажи'};
    x.local.prepare('INSERT INTO crm_people(id,stage,core_joined,answers) VALUES(?,1,0,?)').run(String(id),JSON.stringify(answers));
    await x.send(id,'/start yadro_event_next');
    await x.click(id,'Да, смогу');
    await x.click(id,'Прийти на встречу гостем');
    const intro=x.all.filter(m=>m.method==='sendMessage').at(-2).text;
    assert.doesNotMatch(intro,/Ты в CMO Ядре/);
    if(id===601){
      assert.match(intro,/2 из 3 полей.*A &amp; B.*Совет.*один вопрос/s);
      assert.match(x.last(id).text,/Текущая задача/);
      assert.doesNotMatch(x.last(id).text,/из 3/);
    }else{
      assert.match(intro,/Продажи.*два вопроса/s);
      assert.match(x.last(id).text,/Проект \(1 из 2\)/);
      await x.send(id,'Проект');
      assert.match(x.last(id).text,/Какая помощь нужна \(2 из 2\)/);
    }
  }
});
test('guest can restart, cancel and replace all saved answers; members skip profile review',async t=>{
  const x=setup(t),id=777,answers={project:'Старый проект',issue:'Старая задача',help:'Совет'};
  x.local.prepare('INSERT INTO crm_people(id,answers) VALUES(?,?)').run(String(id),JSON.stringify(answers));
  await x.send(id,'/start yadro_event_next');
  await x.click(id,'Да, смогу');
  await x.click(id,'Прийти на встречу гостем');
  await x.click(id,'Начать заново');
  await x.send(id,'Черновик');
  assert.match(x.last(id).text,/2 из 3/);
  await x.click(id,'Отменить регистрацию');
  await x.click(id,'Прийти на встречу гостем');
  assert.deepEqual(x.state(id).flow.profile,answers);
  await x.click(id,'Начать заново');
  await x.send(id,'Другое');
  await x.click(id,'Начать заново');
  assert.match(x.last(id).text,/1 из 3/);
  for(const answer of ['Новый проект','Новая задача','Разбор'])await x.send(id,answer);
  assert.deepEqual(x.state(id).flow.profile,{project:'Новый проект',issue:'Новая задача',help:'Разбор'});
  assert.equal(x.booking(id,'next').kind,'guest');
  x.local.prepare('UPDATE crm_people SET stage=6,core_joined=1 WHERE id=?').run(String(id));
  await x.send(id,'/start yadro_event_third');
  await x.click(id,'Да, смогу');
  assert.equal(x.booking(id,'third').kind,'member');
  assert.match(x.last(id).caption,/Твоя запись подтверждена/);
});

import {followups,clubQuestion,formAction,daytime,clubCount,reminderText} from './form-followups.mjs';
const queued=(x,id)=>x.local.prepare('SELECT * FROM form_followups WHERE user_id=?').get(String(id));
test('event nudge resumes at the missing field, does not duplicate and stops on cancellation',async t=>{
 const x=setup(t),id=556;
 await x.send(id,'/start yadro_event_next');
 await x.click(id,'Да, смогу');await x.click(id,'Прийти на встречу гостем');
 await x.send(id,'Мой проект');
 const row=queued(x,id);
 assert.equal(row.done,1);assert.equal(row.total,3);
 const before=x.all.length;
 await followups(x.env,{},row.due-1);
 assert.equal(x.all.length,before);
 await Promise.all([followups(x.env,{},row.due),followups(x.env,{},row.due)]);
 assert.equal(x.all.length,before+1);
 assert.match(x.last(id).text,/33%.*\nПройдено 1 из 3/);
 assert.match(x.last(id).text,/&amp;&lt;/);
 await x.click(id,'Продолжить анкету');
 assert.match(x.last(id).text,/Текущая задача/);
 assert.equal(x.state(id).flow.profile.project,'Мой проект');
 await x.click(id,'Отменить регистрацию');
 assert.equal(queued(x,id),undefined);
});
test('club reminders count automatic and saved answers, resume correctly and never send a third',async t=>{
 const x=setup(t),id=555,questions=[{auto:'username',key:'user'},{key:'a'},{key:'b'},{key:'c'}],clubs={sales:{title:'Sales Club',questions}};
 const from={id,username:'name'};
 const state={club:'sales',prefilled:true,answers:{a:'ok',c:'ok'},step:2,followToken:'abc'};
 x.kv.set('mod:state:'+id,state);
 assert.equal(clubCount(state,questions,from),3);
 await clubQuestion(x.env,id,state,questions,from,Date.parse('2026-12-21T17:00:00Z'));
 const row=queued(x,id);
 assert.equal(row.due,Date.parse('2026-12-22T06:00:00Z'));
 await followups(x.env,clubs,row.due);
 assert.match(x.last(id).text,/75%/);assert.match(x.last(id).text,/Остался один вопрос/);
 const b=x.markup(id,'Продолжить анкету');
 let resumed;
 await formAction(x.callback(id,b.callback_data),x.env,clubs,(_env,user,s)=>{resumed=[user,s.step]});
 assert.deepEqual(resumed,[id,2]);
 await followups(x.env,clubs,row.last_due);
 await followups(x.env,clubs,row.last_due+60000);
 assert.equal(x.all.filter(m=>m.method==='sendMessage').length,2);
});
test('no stale followups for completed clubs or unpublished events',async t=>{
 const x=setup(t),id=554,questions=[{key:'a'}];
 const state={club:'sales',answers:{},step:0,followToken:'abc'};
 x.kv.set('mod:state:'+id,state);x.kv.set('mod:ok:sales:'+id,true);
 await clubQuestion(x.env,id,state,questions,{id});
 await followups(x.env,{sales:{questions}},queued(x,id).due);
 assert.equal(queued(x,id),undefined);assert.equal(x.all.length,0);
 await x.send(id,'/start yadro_event_next');await x.click(id,'Да, смогу');await x.click(id,'Прийти на встречу гостем');
 const n=x.all.length;x.put('next',1,{published:false});
 await followups(x.env,{},queued(x,id).due);
 assert.equal(x.all.length,n);assert.equal(queued(x,id),undefined);
 assert.equal(daytime(Date.parse('2026-12-21T02:00Z')),Date.parse('2026-12-21T06:00Z'));
 assert.match(reminderText({done:3,total:3,kind:'event'},'Эфир'),/Осталось подтвердить/);
});
test('event opener receives a single invitation, check resumes at gate and guest starts form',async t=>{
 const x=setup(t),id=901;
 await x.send(id,'/start yadro_event_next');
 const row=queued(x,id),before=x.all.length;
 assert.equal(row.kind,'invite');
 await followups(x.env,{},row.due-1);
 assert.equal(x.all.length,before);
 await Promise.all([followups(x.env,{},row.due),followups(x.env,{},row.due)]);
 assert.equal(x.all.length,before+1);
 assert.doesNotMatch(x.last(id).text,/zoom|https|NaN/i);
 assert.match(x.last(id).text,/🗓.*МСК/);
 await x.click(id,'Да, смогу');
 assert.equal(x.state(id).flow.step,'gate');
 const n=x.all.length;
 await followups(x.env,{},queued(x,id).last_due);
 assert.equal(x.all.length,n);
 await x.click(id,'Прийти на встречу гостем');
 assert.equal(queued(x,id).kind,'event');
 assert.equal(queued(x,id).sent,0);
});
test('unanswered gate leads directly to questions without granting a booking',async t=>{
 const x=setup(t),id=902;
 await x.send(id,'/start yadro_event_next');
 await x.click(id,'Да, смогу');
 await followups(x.env,{},queued(x,id).due);
 assert.match(x.last(id).text,/Продолжим регистрацию/);
 await x.click(id,'Прийти на встречу гостем');
 assert.equal(x.state(id).flow.step,'project');
 assert.equal(x.booking(id,'next'),undefined);
 await x.click(id,'Отменить регистрацию');
 assert.equal(queued(x,id),undefined);
});
test('early reminders skip an existing booking, cancelled event and expired start',async t=>{
 const x=setup(t);
 for(const id of [903,904,905]){
  x.put('next',9);
  await x.send(id,'/start yadro_event_next');
  const row=queued(x,id),before=x.all.length;
  if(id===903)x.local.prepare("INSERT INTO yadro_public_bookings VALUES(?,'next','registered','member',?)").run(String(id),new Date().toISOString());
  if(id===904)x.put('next',9,{cancelled:true});
  if(id===905)x.put('next',-1);
  await followups(x.env,{},row.due);
  assert.equal(x.all.length,before);assert.equal(queued(x,id),undefined);
 }
});

test('recording checks membership again without needing a booking',async t=>{
  const x=setup(t),id=134;
  x.put('past',-1,{recordingUrl:'https://cmo.pro/yadro/meetings/private-replay',recordingSummary:'Один\n\nДва\n\nТри',image:'https://cmo.pro/poster.jpg'});
  assert.ok(await publicDeliver(x.env,'recording','past',id));
  assert.match(x.last(id).caption,/Хотите получить запись/);
  await x.click(id,'Получить запись');
  assert.match(x.last(id).caption,/доступна участникам/);
  await x.click(id,'Перейти к оплате');
  assert.match(x.last(id).caption,/5 000/);
  assert.match(x.last(100).text,/Telegram ID 134/);
  assert.doesNotMatch(JSON.stringify(x.last(id)),/private-replay/);
  x.kv.set('user:'+id,{approved:true});
  await ownerUpdate(x.callback(id,'yp:recording:past'),x.env);
  assert.match(x.last(id).text,/private-replay/);
  x.kv.set('user:'+id,{approved:true,stoppedAt:'today'});
  await ownerUpdate(x.callback(id,'yp:recording:past'),x.env);
  assert.match(x.last(id).caption,/доступна участникам/);
});

test('fixed reminders continue the current step and never reveal Zoom before booking',async t=>{
 const x=setup(t),id=914;
 await x.send(id,'/start yadro_event_next');
 const date=JSON.parse(x.local.prepare("SELECT payload FROM crm_events WHERE id='next'").get().payload).date;
 const remind=phase=>publicDeliver(x.env,phase,'next',id,date);
 assert.ok(await remind('inviteMorning'));
 assert.doesNotMatch(x.last(id).text,/zoom/i);
 await x.click(id,'Да, смогу');
 await x.click(id,'Прийти на встречу гостем');
 await x.send(id,'Проект');
 assert.ok(await remind('invite30'));
 await x.click(id,'Продолжить анкету');
 assert.equal(x.state(id).flow.step,'issue');
 assert.equal(x.state(id).flow.profile.project,'Проект');
 await x.click(id,'Отменить регистрацию');
 await x.click(id,'Сразу вступить в CMO Ядро');
 assert.ok(await remind('invite30'));
 assert.match(x.last(id).reply_markup.inline_keyboard[0][0].url,/start=yadro_event_next$/);
});
