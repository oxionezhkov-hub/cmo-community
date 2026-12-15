import test from 'node:test';
import assert from 'node:assert/strict';
import {ownerNoticeTest} from './edtech-notice-test.mjs';

test('owner can use the real topic notice and rehearse the form without changing their profile',async()=>{
  const keys=new Map([['mod:ok:edtech:42','1'],['mod:anketa:edtech:42','real']]);
  const env={ADMIN_ID:'42',KV:{get:(k,type)=>type==='json'?JSON.parse(keys.get(k)||'null'):keys.get(k),put:(k,v)=>keys.set(k,v),delete:k=>keys.delete(k)}};
  const calls=[];
  const api={questions:[{key:'name',text:'Как тебя зовут?',required:true}],tg:async()=>({ok:true}),
    sendEphemeral:(...args)=>{calls.push(args);return true},sendHtml:(e,id,text)=>{calls.push(text);return {ok:true,result:{message_id:7}}}};
  const group={chat:{id:-1003803744801,type:'supergroup'},from:{id:42},message_thread_id:286,message_id:1,text:'Тест анкеты'};
  const handle=m=>ownerNoticeTest({message:m},env,{},api);
  const dm=text=>handle({chat:{id:42,type:'private'},from:{id:42},text});
  assert.equal(await handle({...group,from:{id:43}}),false);
  assert.equal(await handle({...group,text:'Рабочее сообщение'}),false);
  assert.equal(await handle({...group,sender_chat:{id:42}}),false);
  assert.equal(await handle(group),true);
  assert.deepEqual(calls[0].slice(-2),['edtech',286]);
  assert.equal(await dm('/start mod_edtech'),true);
  assert.equal(calls.at(-1),'Как тебя зовут?');
  await dm('Олег');
  assert.match(calls.at(-1),/Тест завершён/);
  assert.deepEqual([...keys],[['mod:ok:edtech:42','1'],['mod:anketa:edtech:42','real']]);
  assert.equal(await dm('/start mod_edtech'),false);
});
