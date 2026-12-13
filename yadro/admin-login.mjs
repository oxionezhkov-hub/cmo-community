const CHALLENGE_TTL = 5 * 60;
const SESSION_TTL = 8 * 60 * 60;
const CHALLENGE_COOKIE = '__Host-cmo-admin-browser';
const SESSION_COOKIE = '__Host-cmo-admin-session';
const CHALLENGE = /^[A-Za-z0-9_-]{32}$/;
const PROOF = /^[A-Za-z0-9_-]{43}$/;
const OWNER = /^[1-9]\d{0,15}$/;
const TOKEN = new TextEncoder();
const BOT_START = 'https://t.me/cmo_razbory_bot?start=adminlogin_';
const REQUEST_HEADER = 'X-CMO-Admin';

const now = () => Math.floor(Date.now()/1000);
const dbOf = env => env.YADRO_REVIEW_DB;
const ownerOf = env => String(env.ADMIN_ID || '').trim();
const random = size => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(size)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
async function hash(value) {
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',TOKEN.encode(value)));
  return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function verification(id) {
  const digits=(await hash('cmo-admin-code:'+id)).slice(0,8).toUpperCase();
  return digits.slice(0,4)+' '+digits.slice(4);
}
function cookie(name,value,maxAge) {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}
function cookieValue(request,name) {
  const tokens=(request.headers.get('Cookie')||'').split(';').map(part=>part.trim()).filter(part=>part.startsWith(name+'='));
  return tokens.length===1 ? tokens[0].slice(name.length+1) : '';
}
function browserBinding(request) {
  const [id,proof,...rest]=cookieValue(request,CHALLENGE_COOKIE).split('.');
  return !rest.length&&CHALLENGE.test(id||'')&&PROOF.test(proof||'')?{id,proof}:null;
}
function respond(body,status=200,cookies=[]) {
  const headers=new Headers({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
  for(const item of cookies)headers.append('Set-Cookie',item);
  return Response.json(body,{status,headers});
}
export function browserAdminWriteAllowed(request) {
  return request.headers.get('Origin')===new URL(request.url).origin && request.headers.get(REQUEST_HEADER)==='1';
}
export async function browserAdminAuthenticated(request,env) {
  const db=dbOf(env),owner=ownerOf(env);
  const session=cookieValue(request,SESSION_COOKIE);
  if(!db||!OWNER.test(owner)||!PROOF.test(session))return false;
  const row=await db.prepare('SELECT id FROM crm_admin_login WHERE session_hash=? AND session_expires_at>? AND owner_id=?').bind(await hash(session),now(),owner).first();
  return Boolean(row);
}
async function challengeInfo(id,expiresAt) {
  return {status:'pending',url:BOT_START+id,code:await verification(id),expiresAt};
}
async function currentChallenge(request,env) {
  const bound=browserBinding(request);
  if(!bound)return {status:'idle'};
  const row=await dbOf(env).prepare('SELECT expires_at,decision,session_hash FROM crm_admin_login WHERE id=? AND browser_hash=? AND owner_id=?').bind(bound.id,await hash(bound.proof),ownerOf(env)).first();
  if(!row||row.expires_at<=now()||row.session_hash)return {status:'expired'};
  if(row.decision===-1)return {status:'denied'};
  return challengeInfo(bound.id,row.expires_at);
}
async function start(request,env) {
  const db=dbOf(env),owner=ownerOf(env),time=now();
  const id=random(24),proof=random(32),expiresAt=time+CHALLENGE_TTL;
  const bound=browserBinding(request);
  const statements=[db.prepare('DELETE FROM crm_admin_login WHERE COALESCE(session_expires_at,expires_at)<=?').bind(time)];
  if(bound) statements.push(db.prepare('DELETE FROM crm_admin_login WHERE id=? AND browser_hash=? AND session_hash IS NULL').bind(bound.id,await hash(bound.proof)));
  statements.push(db.prepare('INSERT INTO crm_admin_login (id,browser_hash,owner_id,expires_at) VALUES (?,?,?,?)').bind(id,await hash(proof),owner,expiresAt));
  await db.batch(statements);
  return respond(await challengeInfo(id,expiresAt),201,[cookie(CHALLENGE_COOKIE,id+'.'+proof,CHALLENGE_TTL)]);
}
async function poll(request,env) {
  const bound=browserBinding(request);
  if(!bound)return respond({status:'expired'});
  const time=now(),session=random(32);
  // Issuing the session and consuming the challenge are one conditional write.
  const row=await dbOf(env).prepare('UPDATE crm_admin_login SET session_hash=?,session_expires_at=? WHERE id=? AND browser_hash=? AND owner_id=? AND expires_at>? AND decision=1 AND session_hash IS NULL RETURNING id').bind(await hash(session),time+SESSION_TTL,bound.id,await hash(bound.proof),ownerOf(env),time).first();
  if(!row)return respond(await currentChallenge(request,env));
  return respond({status:'authenticated'},200,[cookie(SESSION_COOKIE,session,SESSION_TTL),cookie(CHALLENGE_COOKIE,'',0)]);
}
async function logout(request,env) {
  const session=cookieValue(request,SESSION_COOKIE),bound=browserBinding(request),db=dbOf(env);
  const statements=[];
  if(PROOF.test(session))statements.push(db.prepare('DELETE FROM crm_admin_login WHERE session_hash=? AND owner_id=?').bind(await hash(session),ownerOf(env)));
  if(bound)statements.push(db.prepare('DELETE FROM crm_admin_login WHERE id=? AND browser_hash=? AND session_hash IS NULL').bind(bound.id,await hash(bound.proof)));
  if(statements.length)await db.batch(statements);
  return respond({status:'idle'},200,[cookie(SESSION_COOKIE,'',0),cookie(CHALLENGE_COOKIE,'',0)]);
}
export async function browserAdminAuthRoute(request,env,route) {
  if(!['status','start','poll','logout'].includes(route))return respond({error:'Не найдено.'},404);
  if(request.method!==(route==='status'?'GET':'POST'))return respond({error:'Метод не поддерживается.'},405);
  if(route!=='status'&&!browserAdminWriteAllowed(request))return respond({error:'Запрос из другого источника отклонён.'},403);
  if(!dbOf(env)||!OWNER.test(ownerOf(env))||!env.BOT_TOKEN)return respond({error:'Вход временно недоступен.'},503);
  if(route==='logout')return logout(request,env);
  if(await browserAdminAuthenticated(request,env))return respond({status:'authenticated'});
  if(route==='status')return respond(await currentChallenge(request,env));
  if(route==='start')return start(request,env);
  return poll(request,env);
}
async function telegram(env,method,args) {
  const res=await fetch('https://api.telegram.org/bot'+env.BOT_TOKEN+'/'+method,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(7000),redirect:'manual'
  });
  if(!res.ok)throw new Error('Telegram admin login delivery failed.');
  const data=await res.json();
  if(!data.ok)throw new Error('Telegram admin login delivery failed.');
}

// Call only after the Worker has verified Telegram's webhook secret.
export async function browserAdminUpdate(update,env) {
  const callback=update?.callback_query;
  const command=/^\/start(?:@[A-Za-z0-9_]+)?\s+adminlogin_([A-Za-z0-9_-]{32})$/.exec(update?.message?.text||'');
  const choice=/^adminlogin_(yes|no)_([A-Za-z0-9_-]{32})$/.exec(callback?.data||'');
  if(!command&&!choice)return false;
  const input=choice?callback:update.message;
  const chat=choice?callback.message?.chat:input.chat;
  const owner=ownerOf(env),db=dbOf(env);
  if(!db||!env.BOT_TOKEN||!OWNER.test(owner)||String(input.from?.id)!==owner||chat?.type!=='private'||String(chat.id)!==owner)return true;
  const id=choice?choice[2]:command[1],time=now();
  if(!choice) {
    const pending=await db.prepare('SELECT id FROM crm_admin_login WHERE id=? AND owner_id=? AND expires_at>? AND decision=0 AND session_hash IS NULL').bind(id,owner,time).first();
    if(!pending){await telegram(env,'sendMessage',{chat_id:chat.id,text:'Этот запрос уже закрыт или истёк. Создай новый запрос в браузере.'});return true;}
    const code=await verification(id);
    await telegram(env,'sendMessage',{chat_id:chat.id,text:'Вход в админку CMO. Код проверки: '+code+'\n\nПодтверди, если ты сам открыл админку и видишь этот код в своём браузере.',reply_markup:{inline_keyboard:[[{text:'Подтвердить вход',callback_data:'adminlogin_yes_'+id},{text:'Отклонить',callback_data:'adminlogin_no_'+id}]]}});
    return true;
  }
  const approve=choice[1]==='yes';
  const processed=await db.prepare('UPDATE crm_admin_login SET decision=? WHERE id=? AND owner_id=? AND expires_at>? AND decision=0 AND session_hash IS NULL RETURNING id').bind(approve?1:-1,id,owner,time).first();
  const text=processed ? (approve?'Вход подтверждён. Вернись в браузер.':'Вход отклонён.') : 'Этот запрос уже закрыт или истёк.';
  await telegram(env,'answerCallbackQuery',{callback_query_id:callback.id,text});
  if(processed&&callback.message?.message_id){
    await telegram(env,'editMessageText',{chat_id:chat.id,message_id:callback.message.message_id,text}).catch(()=>{});
  }
  return true;
}
