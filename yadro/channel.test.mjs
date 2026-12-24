import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {channelUpdate,channelSync,subscribed} from './channel.mjs';
const invite='https://t.me/+vXTm4p9C6zVhOTRi';
const chat={id:-1001122334455,type:'channel'};
const user={id:123456};
function setup(t){
 const db=new DatabaseSync(':memory:');
 for(const name of ['0002_crm','0009_channel'])db.exec(readFileSync(new URL('./migrations/'+name+'.sql',import.meta.url),'utf8'));
 db.exec("INSERT INTO crm_people(id) VALUES ('123456'),('123457')");
 const kv=new Map(),calls=[];
 const env={BOT_TOKEN:'123:test',KV:{get:async(k,type)=>type==='json'&&kv.has(k)?JSON.parse(kv.get(k)):kv.get(k),put:async(k,v)=>kv.set(k,v),delete:k=>kv.delete(k)},YADRO_REVIEW_DB:{prepare(sql){const stmt=db.prepare(sql);return {bind:(...args)=>({run:()=>stmt.run(...args),all:()=>({results:stmt.all(...args)})})}}}};
 const state={invite,status:'member',bot:'administrator'};
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  const method=url.split('/').pop(),data=JSON.parse(opts.body);calls.push(method);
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
test('channel scan uses matching invite, updates private interactions and ignores groups',async t=>{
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
test('different invites and non-admin bots cannot enable the scan',async t=>{
 const {env,rows,state}=setup(t);state.invite='https://t.me/+other';
 await channelSync(env);assert.equal(rows().length,0);
 const join={chat_member:{chat,invite_link:{invite_link:invite},date:1700000000,new_chat_member:{status:'member',user}}};
 state.bot='member';await channelUpdate(join,env);assert.equal(rows().length,0);
 state.bot='administrator';await channelUpdate(join,env);assert.equal(rows()[0].subscribed,1);
});
