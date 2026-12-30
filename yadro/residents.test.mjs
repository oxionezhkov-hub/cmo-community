import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {residentTick,residentUpdate,residentData,candidate,decide} from './residents.mjs';
function setup(t){
 const sql=new DatabaseSync(':memory:');
 for(const migration of ['0002_crm','0013_residents'])sql.exec(readFileSync(new URL('./migrations/'+migration+'.sql',import.meta.url),'utf8'));
 t.after(()=>sql.close());
 const db={prepare(query){
  const stmt=sql.prepare(query);
  function bind(...args){return {first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:stmt.run(...args)})};}
  return {...bind(),bind};
 },batch:async stmts=>Promise.all(stmts.map(s=>s.run()))};
 const sent=[];
 t.mock.method(globalThis,'fetch',async(url,params)=>{sent.push(JSON.parse(params.body));return Response.json({ok:true,result:true});});
 const env={YADRO_REVIEW_DB:db,ADMIN_ID:'100',BOT_TOKEN:'stub',KV:{get:async()=>null}};
 const row=()=>sql.prepare('select * from resident_drafts').get();
 const act=(line,origin='cmo',id=100)=>{
  const chat={type:'private',id},from={id};
  return residentUpdate(line.startsWith('!')?{callback_query:{data:'res:'+line.slice(1)+':'+row().rev,id:'1',from,message:{chat}}}:
   {message:{chat,from,text:line,reply_to_message:{from:{is_bot:true},text:sent.at(-1)?.text}}},env,[],origin);
 };
 return {sql,env,row,act,sent};
}
test('preview is owner-only and approvals cannot grant access',async t=>{
 const {env,act,sent,row}=setup(t);
 assert.equal(await act('/start residents_test','cmo',101),false);
 assert.equal(await act('/start residents'),false);
 assert.equal(await residentUpdate({chat_join_request:{chat:{id:-1}}},env),false);
 await residentTick({scheduledTime:Date.now()},env);
 assert.equal(sent.length,0);
 for(const line of ['/start residents_test','!new','!continue','Анна','Проект','Запрос','!submit'])assert.equal(await act(line),true);
 assert.equal(row().step,'review');
 const input={id:'test:100',action:'approve',rev:row().rev};
 assert.equal(await decide(env,input),true);
 assert.equal(await decide(env,input),false);
 assert.equal((await residentData(env)).people.length,0);
 assert.equal(row().step,'approved');
 assert.ok(sent.every(m=>!m.chat_id||String(m.chat_id)==='100'));
 for(const line of ['!menu','!partial','!continue'])await act(line);
 assert.equal(row().step,'request');
 await act('!cancel');assert.equal(row(),undefined);
});
test('both entrances reuse a single review, concurrent approval runs once',async t=>{
 const {env,act,sql,row}=setup(t);
 sql.exec(`INSERT INTO crm_people(id,stage,answers) VALUES('100',6,'{"club":{"name":"Анна","background":"Проект","pain":"Запрос"}}')`);
 let calls=0;
 env.RESIDENT_MODE='live';env.RESIDENT_ENGINE={resolve:async(id,p,a,origin)=>{calls++;assert.equal(origin,'ega');return {ok:true,card:5};}};
 await act('/start reg','ega');await act('!continue','ega');
 assert.equal(row().step,'preview');
 await act('/start residents');assert.equal(row().origin,'ega');
 await act('!submit','ega');
 const input={action:'approve',id:'100',rev:row().rev};
 assert.deepEqual((await Promise.all([decide(env,input),decide(env,input)])).sort(),[false,true]);
 assert.equal(calls,1);assert.equal(sql.prepare('select stage from crm_people').get().stage,6);
 assert.equal((await residentData(env)).people.length,1);
});
test('matches exclude hidden and historical pairs, schedule claimed once',async t=>{
 const {env}=setup(t);
 const people=[{id:'1'},{id:'2'},{id:'3',hidden:1}],pairs=[{a:'2',b:'1',at:'2026'}];
 assert.deepEqual(candidate(people,pairs),[]);
 let count=0;
 env.RESIDENT_MODE='live';env.RESIDENT_ENGINE={match:async()=>{count++;return ['2','1'];}};
 for(let i=0;i<2;i++)await residentTick({scheduledTime:Date.parse('2026-12-29T09:00:00Z')},env);
 assert.equal(count,1);assert.equal((await residentData(env)).pairs.length,1);
});
test('live resident form accepts plain text and yields to other conversations',async t=>{
 const {env,act,row,sent}=setup(t);
 env.RESIDENT_MODE='live';env.RESIDENT_ENGINE={};
 const say=(text,reply)=>residentUpdate({message:{chat:{type:'private',id:100},from:{id:100},text,
  ...(reply?{reply_to_message:{from:{is_bot:true},text:reply}}:{})}},env);
 assert.equal(await say('Вопрос'),false);
 await act('/start residents');await act('!continue');
 const first=sent.at(-1).text;
 assert.doesNotMatch(first,/«Ответить»/);
 assert.equal(await say('Мария Петрова'),true);
 assert.equal(row().step,'about');
 assert.equal(await say('Дубль',first),true);
 assert.equal(await say('Вопрос','Другая тема'),false);
 assert.equal(row().step,'about');
 assert.equal(await say('/start events'),false);
 assert.equal(await say('Другой ответ'),false);
 await act('/start residents');await act('!continue');
 assert.equal(row().step,'about');
 assert.equal(await say('Делаю сервис'),true);
 assert.equal(await say('Ищу клиентов'),true);
 assert.equal(row().step,'preview');
 assert.equal(JSON.parse(row().profile).name,'Мария Петрова');
 assert.equal(await say('Вопрос'),false);
});
