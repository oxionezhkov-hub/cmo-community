import {escape} from './funnel.js';
import {crmFetch} from '../crm-history.mjs';
export {crmStage} from '../crm-history.mjs';
import images from './pictures.json' with {type:'json'};
export const origin='https://cmo-razbory.oxion-ezhkov.workers.dev';
const root='/yadro-owner-preview';
export async function tg(e,method,data){
 const res=await crmFetch(e,'https://api.telegram.org/bot'+e.BOT_TOKEN+'/'+method,{method:'POST',headers:data instanceof FormData?{}:{'content-type':'application/json'},body:data instanceof FormData?data:JSON.stringify(data),signal:AbortSignal.timeout(20000)});
 const out=await res.json();if(!out.ok)throw Error(method+' failed '+out.error_code);return out.result;
}
function form(args,key,blob,name){const f=new FormData();for(const [a,b] of Object.entries(args))f.set(a,typeof b==='string'?b:JSON.stringify(b));f.set(key,blob,name);return f;}
function media(src){
 const local=typeof src==='string'&&/^\/official-media\/[\w.-]+$/.test(src)?images[src.split('/').pop()]:null;
 const data=typeof src==='string'?/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(src):null;
 if(local||data){const type=data?.[1]||'jpeg';return {blob:new Blob([Uint8Array.from(atob(local||data[2]),ch=>ch.charCodeAt(0))],{type:'image/'+type}),name:'cmo.'+(type==='jpeg'?'jpg':type)};}
 if(typeof src==='string'&&(/^https:\/\//.test(src)||/^\/(?:images|official-media|studio-media)\/[\w.-]+$/.test(src)))return {url:new URL(src,origin).href};
 return null;
}
export async function photo(e,source,args){const m=media(source);if(!m)return null;try{return await tg(e,'sendPhoto',m.blob?form(args,'photo',m.blob,m.name):{...args,photo:m.url});}catch{if(!m.blob)return null;try{return await tg(e,'sendDocument',form(args,'document',m.blob,m.name));}catch{return null;}}}
export async function signature(env,data){
 const enc=new TextEncoder();const k=await crypto.subtle.importKey('raw',enc.encode(env.BOT_TOKEN),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const bytes=await crypto.subtle.sign('HMAC',k,enc.encode('owner-calendar-v1|'+data));return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export async function calendarURL(env,ev){
 if(!ev)return '';
 const until=Math.floor(Math.max(Date.now()+86400000,(Date.parse(ev.date)||Date.now())+86400000)/1000);
 return origin+root+'/calendar/'+encodeURIComponent(ev.id)+'.ics?until='+until+'&sig='+await signature(env,ev.id+'|'+until);
}
export async function transcribe(env,voice){
 if(!voice||voice.duration>180||voice.file_size>6000000)throw Error('voice-size');
 const f=await tg(env,'getFile',{file_id:voice.file_id});
 const r=await fetch('https://api.telegram.org/file/bot'+env.BOT_TOKEN+'/'+f.file_path,{signal:AbortSignal.timeout(10000)});
 if(!r.ok||Number(r.headers.get('content-length'))>6000000)throw Error('voice-size');
 const bytes=new Uint8Array(await r.arrayBuffer());if(bytes.length>6000000)throw Error('voice-size');
 const result=await env.YADRO_REVIEW_AI.run('@cf/openai/whisper',{audio:Array.from(bytes)});if(!result.text)throw Error('voice-empty');
 return result.text;
}

// Keep Telegram's HTML valid even when a long admin-entered paragraph spans
// messages. Only the small HTML vocabulary emitted by the card renderer occurs.
export function telegramParts(html,limit=3900){
 const chunks=[],tags=[];
 let current='',length=0;
 for(const token of html.matchAll(/<[^>]+>|&(?:amp|lt|gt|quot|#39);|[\s\S]/gu)){
  const value=token[0];
  if(value.startsWith('<')){
   if(value.startsWith('</'))tags.pop();
   else tags.push({open:value,close:'</'+value.slice(1).match(/^\w+/)[0]+'>'});
   current+=value;continue;
  }
  const size=value.startsWith('&')&&value.length>1?1:value.length;
  if(length+size>limit){
   chunks.push(current+[...tags].reverse().map(t=>t.close).join(''));
   current=tags.map(t=>t.open).join('');length=0;
  }
  current+=value;length+=size;
 }
 if(length)chunks.push(current);
 return chunks;
}
export async function postCard(env,chatId,card,rows){
 const ids=[];
 const html=[card.title&&'<b>'+escape(card.title)+'</b>',card.text].filter(Boolean).join('\n\n');
 const markup=rows.length?{reply_markup:{inline_keyboard:rows}}:{};
 let result;
 if(card.image){
  const visibleLength=html.replace(/<[^>]+>/g,'').replace(/&(amp|quot|gt|lt);/g,'x').length;
  const one=visibleLength<=1024;
  result=await photo(env,card.image,{chat_id:chatId,caption:one?html:'',parse_mode:'HTML',...(one?markup:{})});
  if(result&&!one){ids.push(result.message_id);result=null;}
 }
 if(!result){
  const chunks=telegramParts(html);
  for(const [i,t] of chunks.entries()){result=await tg(env,'sendMessage',{chat_id:chatId,text:t,parse_mode:'HTML',link_preview_options:{is_disabled:true},...(i===chunks.length-1?markup:{})});if(i<chunks.length-1)ids.push(result.message_id);}
 }
 if(result)ids.push(result.message_id);
 if(result && card.videoNote)await tg(env,'sendVideoNote',{chat_id:chatId,video_note:card.videoNote}).catch(()=>{});
 return ids;
}
