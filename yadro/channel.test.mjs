import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {channelUpdate,channelSync,subscribed} from './channel.mjs';
const invite='https://t.me/+vXTm4p9C6zVhOTRi';
const chat={id:-1001122334455,type:'channel',username:'cmocommunity'};
const user={id:123456};
function setup(t){
 const db=new DatabaseSync(':memory:');
 for(const name of ['0002_crm','0009_channel','0010_channel_pending'])db.exec(readFileSync(new URL('./migrations/'+name+'.sql',import.meta.url),'utf8'));
 db.exec("INSERT INTO crm_people(id) VALUES ('123456'),('123457')");
 const kv=new Map(),calls=[];
 const env={BOT_TOKEN:'123:test',KV:{get:async(k,type)=>type==='json'&&kv.has(k)?JSON.parse(kv.get(k)):kv.get(k),put:async(k,v)=>kv.set(k,v),delete:k=>kv.delete(k)},YADRO_REVIEW_DB:{prepare(sql){const stmt=db.prepare(sql);return {bind:(...args)=>({first:()=>stmt.get(...args),run:()=>stmt.run(...args),all:()=>({results:stmt.all(...args)})})}}}};
 const state={sent:[],invite,status:'member',bot:'administrator'};
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  const method=url.split('/').pop(),data=JSON.parse(opts.body);calls.push(method);
  if(method==='getChatMemberCount')return Response.json({ok:true,result:42});
  if(method==='getChatMember'&&state.fail===data.user_id)return Response.json({ok:false,error_code:state.code||400},{status:state.code||400});
  if(method==='sendMessage'){state.sent.push(data);return Response.json({ok:true,result:{message_id:77}})}
  if(['answerCallbackQuery','deleteMessage'].includes(method))return Response.json({ok:true,result:true});
  assert.ok(['getChat','getChatMember'].includes(method));
  return Response.json({ok:true,result:method==='getChat'?{...chat,invite_link:state.invite}:{status:data.user_id===123?state.bot:state.status}});
 });
 t.after(()=>db.close());
 return {env,db,calls,state,rows:()=>db.prepare('SELECT * FROM channel_membership ORDER BY user_id').all()};
}
test('distinguishes membership, departure and unknown responses',()=>{
 for(const status of ['member','administrator','creator'])assert.equal(subscribed({status}),1);
 for(const status of ['kicked','left'])assert.equal(subscribed({status}),0);
 assert.equal(subscribed({status:'restricted',is_member:true}),1);
 assert.equal(subscribed({status:'restricted',is_member:false}),0);
 assert.equal(subscribed({}),null);
});
test('channel scan uses configured handle, updates private interactions and ignores groups',async t=>{
 const {env,calls,rows,state}=setup(t);
 await channelSync(env);assert.deepEqual(rows().map(x=>x.subscribed),[1,1]);
 const before=calls.length;
 await channelUpdate({message:{chat:{type:'group',id:-10},from:user}},env);
 assert.equal(calls.length,before);
 const message={chat:{type:'private',id:user.id},from:user};
 state.status='left';await channelUpdate({message},env);assert.equal(rows()[0].subscribed,0);
 state.status='member';await channelUpdate({callback_query:{from:user,message}},env);assert.equal(rows()[0].subscribed,1);
 state.status='unknown';await channelUpdate({message},env);assert.equal(rows()[0].subscribed,null);
});
const message={chat:{type:'private',id:user.id},from:user,message_id:3,text:'/start yadro_event_assistant-dec20'};
const callback=data=>({callback_query:{id:'check',from:user,data,message:{chat:message.chat,message_id:77}}});
test('a failed admin check never marks people as unsubscribed',async t=>{
 const {env,state,rows}=setup(t);state.bot='member';
 await channelSync(env);assert.equal(rows().length,0);
 assert.equal(await channelUpdate({message},env),true);
 assert.match(state.sent[0].text,/Не удалось проверить/);
});
test('resume the exact deep link once, with a new username, only after a live membership check',async t=>{
 const {env,state}=setup(t);state.status='left';
 assert.equal(await channelUpdate({message},env),true);
 const buttons=state.sent[0].reply_markup.inline_keyboard;
 assert.equal(buttons[0][0].url,invite);
 const data=buttons[1][0].callback_data;
 assert.equal(await channelUpdate(callback(data),env),true);
 state.status='member';
 const u=callback(data);u.callback_query.from={...user,username:'current'};
 assert.equal(await channelUpdate(u,env),false);
 assert.equal(u.message.text,message.text);assert.equal(u.message.from.username,'current');
 assert.ok(!u.callback_query);
 assert.equal(await channelUpdate(callback(data),env),true);
});
test('only latest pending action resumes and preserves original button and message id',async t=>{
 const {env,state}=setup(t);state.status='left';
 await channelUpdate({message},env);
 const original=callback('yp:1:guest');original.callback_query.message.message_id=12;
 await channelUpdate(original,env);
 state.status='administrator';
 const [stale,current]=state.sent.map(msg=>callback(msg.reply_markup.inline_keyboard[1][0].callback_data));
 assert.equal(await channelUpdate(stale,env),true);
 assert.equal(await channelUpdate(current,env),false);
 assert.equal(current.callback_query.data,'yp:1:guest');assert.equal(current.callback_query.message.message_id,12);
});
test('channel joins add a unique profile without a group visit, stale joins cannot undo a departure',async t=>{
 const {env,db}=setup(t);
 await channelSync(env);
 const person={id:777777,first_name:'Иван',username:'old'};
 const change=(status,date)=>channelUpdate({chat_member:{chat,date,new_chat_member:{user:person,status}}},env);
 await change('member',100);
 const read=()=>db.prepare('SELECT username,group_seen,stage,subscribed FROM crm_people JOIN channel_membership ON user_id=id WHERE id=?').get(String(person.id));
 assert.deepEqual({...read()},{username:'old',group_seen:0,stage:0,subscribed:1});
 db.exec("UPDATE crm_people SET stage=6 WHERE id='777777'");
 person.username='new';
 await change('administrator',105);
 await change('left',110);
 person.username='obsolete';
 await change('member',103);
 assert.deepEqual({...read()},{username:'new',group_seen:0,stage:6,subscribed:0});
});
test('scan continues past invalid IDs, separates channel total',async t=>{
 const {env,state,rows}=setup(t);
 state.fail=123456;
 await channelSync(env);
 assert.deepEqual(rows().map(r=>r.subscribed),[null,1]);
 assert.equal((await env.KV.get('channel:stats','json')).total,42);
});
test('rate limit does not mark subscribers as absent or continue requests',async t=>{
 const {env,state,rows,calls}=setup(t);
 state.fail=123456;state.code=429;
 await channelSync(env);
 const n=calls.length;
 await channelSync(env);
 assert.equal(calls.length,n);assert.equal(rows().length,0);
});
