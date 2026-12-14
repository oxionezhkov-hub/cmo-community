import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('./edtech-event.mjs',import.meta.url))],bundle:true,format:'esm',write:false,target:'es2020',loader:{'.jpg':'binary'}});
const {edtechEvent}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const fields=[{key:'name',text:'Имя?',required:true},{key:'telegram',auto:'username'},{key:'questions',text:'Вопросы?'}];
test('email registration delivers its private post only after the form and isolates the owner rehearsal',async t=>{
  const rows=new Map(),calls=[],saved=[],existing={answers:{name:'Олег'}};
  rows.set('mod:anketa:edtech:1',JSON.stringify(existing));
  const env={BOT_TOKEN:'fixture',ADMIN_ID:1,KV:{
    get:async(k,type)=>type==='json'?JSON.parse(rows.get(k)||'null'):rows.get(k),
    put:async(k,v)=>rows.set(k,v),delete:async k=>rows.delete(k)}};
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const method=url.split('/').pop(), data=options.body instanceof FormData?options.body:JSON.parse(options.body);
    calls.push({method,data});
    return Response.json({ok:true,result:method==='getChat'?{invite_link:'https://t.me/+example'}:{}});
  });
  const save=async(e,club,id,from,answers)=>{saved.push({id,answers});rows.set('mod:anketa:'+club+':'+id,JSON.stringify({answers}));};
  const run=(id,text,callback)=>{const from={id,username:'tester'},message={from,chat:{type:'private',id},text};
    return edtechEvent(callback?{callback_query:{from,message,id:'cb',data:callback}}:{message},env,fields,save);};
  for(const id of [1,2]){
    calls.length=0;
    await run(id,'/start gc_edtech_402');
    assert.equal(calls[0].method,'sendPhoto');
    assert.ok(calls[0].data.get('photo').size>100000);
    assert.equal(calls.at(-1).data.text,'Имя?');
    await run(id,'Имя');
    assert.equal(calls.at(-1).data.text,'Вопросы?');
    assert.ok(!JSON.stringify(calls).includes('/286/402'));
    await run(id,'','gc402_skip_2');
    assert.equal(calls.at(-1).data.reply_markup.inline_keyboard[0][0].url,'https://t.me/c/3803744801/286/402');
  }
  assert.deepEqual(saved,[{id:2,answers:{name:'Имя',telegram:'@tester',questions:''}}]);
  assert.deepEqual(JSON.parse(rows.get('mod:anketa:edtech:1')),existing);
  await run(1,'/start gc_edtech_402');assert.equal(calls.at(-1).data.text,'Имя?');
  await run(1,'/start mod_edtech');assert.equal(await run(1,'ответ'),false);
  await run(2,'/start gc_edtech_402');assert.ok(calls.at(-1).data.text.includes('пост'));
  assert.ok(!calls.some(c=>c.method==='getChatMember'));
});
