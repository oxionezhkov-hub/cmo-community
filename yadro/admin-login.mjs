const SESSION_TTL = 30 * 24 * 60 * 60;
const SESSION_COOKIE = '__Host-cmo-admin-session';
const PROOF = /^[A-Za-z0-9_-]{43}$/;
const OWNER = /^[1-9]\d{0,15}$/;
const TOKEN = new TextEncoder();
const REQUEST_HEADER = 'X-CMO-Admin';

const now = () => Math.floor(Date.now()/1000);
const dbOf = env => env.YADRO_REVIEW_DB;
const ownerOf = env => String(env.ADMIN_ID || '').trim();
const random = size => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(size)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
async function hash(value) {
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',TOKEN.encode(value)));
  return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
}
function cookie(name,value,maxAge) {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}
function cookieValue(request,name) {
  const tokens=(request.headers.get('Cookie')||'').split(';').map(part=>part.trim()).filter(part=>part.startsWith(name+'='));
  return tokens.length===1 ? tokens[0].slice(name.length+1) : '';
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
  const row=await db.prepare('SELECT id FROM crm_admin_login WHERE session_hash=? AND session_expires_at>? AND owner_id=? AND browser_hash=(SELECT salt FROM crm_admin_password WHERE id=1)').bind(await hash(session),now(),owner).first();
  return Boolean(row);
}
async function allowed(db,bucket,limit){
  const time=now();
  const row=await db.prepare(`INSERT INTO crm_login_limits VALUES(?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET
      attempts=CASE WHEN expires<=? THEN 1 ELSE attempts+1 END,
      expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END
    WHERE expires<=? OR attempts<? RETURNING attempts`)
    .bind(bucket,time+900,time,time,time,limit).first();
  return Boolean(row);
}
async function passwordLogin(request,env){
  const db=dbOf(env);
  if(Number(request.headers.get('Content-Length'))>2048)return respond({error:'Слишком длинный запрос.'},413);
  const input=await request.json().catch(()=>null);
  if(typeof input?.password!=='string'||!input.password.length||input.password.length>256)
    return respond({error:'Введи пароль.'},400);
  const bucket=await hash(request.headers.get('CF-Connecting-IP')||'unknown');
  if(!await allowed(db,bucket,5)||!await allowed(db,'global',50))
    return respond({error:'Слишком много попыток. Попробуй через 15 минут.'},429);
  const record=await db.prepare('SELECT salt,verifier FROM crm_admin_password WHERE id=1').first();
  if(!record?.salt||!/^[a-f0-9]{64}$/.test(record.verifier))
    return respond({error:'Вход временно недоступен.'},503);
  const key=await crypto.subtle.importKey('raw',TOKEN.encode(input.password),'PBKDF2',false,['deriveBits']);
  const actual=await crypto.subtle.deriveBits({name:'PBKDF2',salt:TOKEN.encode(record.salt),iterations:100000,hash:'SHA-256'},key,256);
  const expected=Uint8Array.from(record.verifier.match(/../g),v=>parseInt(v,16));
  if(!crypto.subtle.timingSafeEqual(actual,expected))return respond({error:'Неверный пароль.'},401);
  const session=random(32),expiry=now()+SESSION_TTL;
  await db.batch([
    db.prepare('DELETE FROM crm_login_limits WHERE expires<=? OR bucket=?').bind(now(),bucket),
    db.prepare('DELETE FROM crm_admin_login WHERE COALESCE(session_expires_at,expires_at)<=?').bind(now()),
    db.prepare('INSERT INTO crm_admin_login(id,browser_hash,owner_id,expires_at,decision,session_hash,session_expires_at) VALUES(?,?,?,?,1,?,?)')
      .bind(random(24),record.salt,ownerOf(env),expiry,await hash(session),expiry),
  ]);
  return respond({status:'authenticated'},200,[cookie(SESSION_COOKIE,session,SESSION_TTL)]);
}
export async function browserAdminAuthRoute(request,env,route){
  if(!['status','password','logout'].includes(route))return respond({error:'Не найдено.'},404);
  if(request.method!==(route==='status'?'GET':'POST'))return respond({error:'Метод не поддерживается.'},405);
  if(route!=='status'&&!browserAdminWriteAllowed(request))return respond({error:'Запрос из другого источника отклонён.'},403);
  const db=dbOf(env);
  if(!db||!OWNER.test(ownerOf(env)))return respond({error:'Вход временно недоступен.'},503);
  if(route==='logout'){
    const session=cookieValue(request,SESSION_COOKIE);
    if(PROOF.test(session))await db.prepare('DELETE FROM crm_admin_login WHERE session_hash=? AND owner_id=?').bind(await hash(session),ownerOf(env)).run();
    return respond({status:'idle'},200,[cookie(SESSION_COOKIE,'',0)]);
  }
  if(route==='status')return respond({status:await browserAdminAuthenticated(request,env)?'authenticated':'idle'});
  return passwordLogin(request,env);
}
// Ignore retired Telegram approvals, including buttons in old chats.
export function browserAdminUpdate(update){
  return /^\/start(?:@\w+)?\s+adminlogin_/.test(update?.message?.text||'')||/^adminlogin_/.test(update?.callback_query?.data||'');
}
