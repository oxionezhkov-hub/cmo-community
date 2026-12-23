import {seed} from './board-seed.mjs';
import html from './board.html';
import {readYadroLinks} from './admin-v2.mjs';

const headers={'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const reply=(body,status=200)=>Response.json(body,{status,headers});
const key=/^[a-zA-Z0-9_-]{1,60}$/;
const str=(v,max)=>typeof v==='string'&&v.length<=max;
function valid(id,d){
 if(!key.test(id)||!d||typeof d!=='object')return false;
 if(id.startsWith('comment-'))return key.test(d.card)&&str(d.name,60)&&str(d.text,3000)&&!!d.text.trim()&&typeof d.done==='boolean';
 return Number.isInteger(d.col)&&d.col>=0&&d.col<10&&str(d.label,100)&&str(d.title,300)&&str(d.note,3000)&&str(d.text,8000)
  &&str(d.image,300000)&&(!d.image||key.test(d.image)||/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(d.image))
  &&Array.isArray(d.buttons)&&d.buttons.length<=15&&d.buttons.every(b=>b&&str(b.label,120)&&str(b.to,1024)&&(key.test(b.to)||/^https:\/\/[^\s]+$/.test(b.to)))
  &&Array.isArray(d.next)&&d.next.length<=15&&d.next.every(x=>typeof x==='string'&&key.test(x))
  &&[d.x,d.y].every(n=>n===undefined||Number.isFinite(n)&&n>=0&&n<=25000);
}
export async function boardPage(request,env){
 const path=new URL(request.url).pathname.replace(/\/$/,'');
 const db=env.YADRO_REVIEW_DB;
 if(request.method==='GET'){
  if(path==='/event-board')return new Response(html,{headers:{...headers,'Content-Type':'text/html;charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: https:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
  if(path==='/event-board/seed')return reply(await seed(db,await readYadroLinks(env)));
  if(path==='/event-board/changes'){
    const since=Number(new URL(request.url).searchParams.get('since')||0);
    if(!Number.isSafeInteger(since)||since<0)return reply({},400);
    const {results}=await db.prepare("SELECT id,rev,data,changed FROM event_board_edits WHERE changed>? ORDER BY changed LIMIT 60").bind(since).all();
    return reply(results);
  }
 }
 if(path!=='/event-board/changes'||request.method!=='PUT')return reply({},404);
 if(request.headers.get('Origin')!==new URL(request.url).origin||request.headers.get('X-Board')!=='1')return reply({},403);
 if(Number(request.headers.get('content-length'))>360000)return reply({},413);
 const {id,rev,data}=await request.json().catch(()=>null)||{};
 if(typeof id!=='string'||!Number.isSafeInteger(rev)||rev<0||!valid(id,data))return reply({},400);
 const json=JSON.stringify(data);
 if(json.length>340000)return reply({},413);
 const tick='(SELECT coalesce(max(changed),0)+1 FROM event_board_edits)';
 const row=await (rev===0?
  db.prepare('INSERT OR IGNORE INTO event_board_edits(id,rev,data,changed) VALUES(?,1,?,'+tick+') RETURNING rev').bind(id,json):
  db.prepare('UPDATE event_board_edits SET data=?,rev=rev+1,changed='+tick+' WHERE id=? AND rev=? RETURNING rev').bind(json,id,rev)).first();
 return row?reply(row):reply({},409);
}
