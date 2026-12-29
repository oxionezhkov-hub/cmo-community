import {RpcTarget} from 'cloudflare:workers';

// The private service gets a scoped capability, never the CMO bot token.
const allowed=new Set(['getMe','getWebhookInfo','getChatMember','sendMessage','approveChatJoinRequest','declineChatJoinRequest','restrictChatMember','deleteMessage']);
class Telegram extends RpcTarget {
 #token;
 constructor(token){super();this.#token=token;}
 async call(method,body){
  if(!allowed.has(method))throw Error('Unsupported resident operation');
  const r=await fetch('https://api.telegram.org/bot'+this.#token+'/'+method,{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(9000)
  });
  const result=await r.json();
  if(!result.ok)throw Error('Telegram '+method+' '+result.error_code);
  if(method==='getWebhookInfo')return {ok:true,result:{url:!!result.result.url,allowed_updates:result.result.allowed_updates}};
  return result;
 }
}
export function connect(env){
 const engine=env.RESIDENT_SERVICE;
 if(!engine)return env;
 const proxy=()=>new Telegram(env.BOT_TOKEN);
 return {...env,RESIDENT_MODE:'live',RESIDENT_ENGINE:{
  activate:()=>engine.activate(proxy()),moderator:id=>engine.moderator(id),
  invite:()=>engine.invite(),group:u=>engine.group(proxy(),u),
  match:()=>engine.match(proxy()),remove:(id,card)=>engine.remove(proxy(),id,card),
  resolve:(id,p,action,origin)=>engine.resolve(proxy(),id,p,action,origin)
 }};
}
