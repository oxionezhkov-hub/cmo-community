import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('./edtech-event.mjs',import.meta.url))],bundle:true,format:'esm',write:false,target:'es2020',loader:{'.jpg':'binary'}});
const {edtechEvent,runEdtechReminders}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const fields=[{key:'name',text:'Имя?',required:true},{key:'telegram',auto:'username'},{key:'questions',text:'Вопросы?'}];
test('email registration delivers its private post only after the form and isolates the owner rehearsal',async t=>{
  const now=Date.parse('2026-12-14T08:00:00Z');
  t.mock.method(Date,'now',()=>now);
  const local=new DatabaseSync(':memory:');
  local.exec(readFileSync(new URL('./migrations/0007_edtech_first_reminder.sql',import.meta.url),'utf8'));
  const db={prepare:sql=>({bind:(...args)=>({all:()=>({results:local.prepare(sql).all(...args)}),run:()=>({meta:local.prepare(sql).run(...args)})})})};
  const rows=new Map(),calls=[],saved=[],existing={answers:{name:'Олег'}};
  rows.set('mod:anketa:edtech:1',JSON.stringify(existing));
  const env={YADRO_REVIEW_DB:db,BOT_TOKEN:'fixture',ADMIN_ID:1,KV:{
    get:async(k,type)=>type==='json'?JSON.parse(rows.get(k)||'null'):rows.get(k),
    put:async(k,v)=>rows.set(k,v),delete:async k=>rows.delete(k)}};
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const method=url.split('/').pop(), data=options.body instanceof FormData?options.body:JSON.parse(options.body);
    calls.push({method,data});
    return Response.json({ok:true,result:method==='getChat'?{invite_link:'https://t.me/+example'}:method==='sendMessage'?{message_id:calls.length}:{}});
  });
  const save=async(e,club,id,from,answers)=>{saved.push({id,answers});rows.set('mod:anketa:'+club+':'+id,JSON.stringify({answers}));};
  const run=(id,text,callback,message_id)=>{const from={id,username:'tester'},message={from,message_id,chat:{type:'private',id},text};
    return edtechEvent(callback?{callback_query:{from,message,id:'cb',data:callback}}:{message},env,fields,save);};
  for(const id of [1,2]){
    calls.length=0;
    await run(id,'/start gc_edtech_402');
    assert.equal(calls[0].method,'sendPhoto');
    assert.ok(calls[0].data.get('photo').size>100000);
    assert.equal(calls.at(-1).data.text,'Имя?');
    const due=now+7200000;
    await runEdtechReminders({scheduledTime:due-1},env);
    assert.equal(calls.at(-1).data.text,'Имя?');
    if (id===1) {
      await runEdtechReminders({scheduledTime:due},env);
      assert.equal(calls.at(-1).data.reply_markup.inline_keyboard[0][0].text,'Да, приду');
      const count=calls.length;
      await runEdtechReminders({scheduledTime:due},env);
      assert.equal(calls.length,count);
      await run(id,'','gc402_resume');
      assert.match(calls.at(-1).data.text,/Имя\?/);
    }
    await run(id,'Имя');
    await runEdtechReminders({scheduledTime:due},env);
    assert.equal(calls.at(-1).data.text,'Вопросы?');
    assert.ok(!JSON.stringify(calls).includes('/286/402'));
    const promptId=calls.length;
    if (id===1) await run(id,'','gc402_skip_2',promptId);
    else await run(id,'Мой вопрос');
    assert.deepEqual(calls.find(c=>c.method==='editMessageReplyMarkup').data,{chat_id:id,message_id:promptId,reply_markup:{inline_keyboard:[]}});
    assert.match(calls.at(-1).data.text,/^<b>Анкета готова ✅<\/b>/);
    assert.equal(calls.at(-1).data.parse_mode,'HTML');
    assert.equal(calls.at(-1).data.reply_markup.inline_keyboard[0][0].url,'https://t.me/c/3803744801/286/402');
  }
  assert.deepEqual(saved,[{id:2,answers:{name:'Имя',telegram:'@tester',questions:'Мой вопрос'}}]);
  assert.deepEqual(JSON.parse(rows.get('mod:anketa:edtech:1')),existing);
  await run(1,'/start gc_edtech_402');assert.equal(calls.at(-1).data.text,'Имя?');
  await run(1,'/start mod_edtech');assert.equal(await run(1,'ответ'),false);
  await run(2,'/start gc_edtech_402');assert.ok(calls.at(-1).data.text.includes('пост'));
  assert.ok(!calls.some(c=>c.method==='getChatMember'));
});
