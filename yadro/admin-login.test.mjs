import assert from 'node:assert/strict';
import { createHmac,pbkdf2Sync,timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { adminPage } from './admin-v2.mjs';
import { browserAdminUpdate } from './admin-login.mjs';

const ORIGIN = 'https://cmo-admin.test';
const ADMIN = 123456;
const OTHER = 123457;
const CONTACT = 345678;
const BOT_TOKEN = 'telegram-fixture-token';
const MEDIA_FILE = 'fixture_file_123456';
const MEDIA_REF = 'fixture-media-ref';
const SENTINEL = 'PRIVATE_CRM_CONTACT_FIXTURE';
const PATH = '/yadro-admin';
crypto.subtle.timingSafeEqual ??= timingSafeEqual;
const password=crypto.randomUUID();
const pwdSchema=await readFile(new URL('./migrations/0012_admin_password.sql',import.meta.url),'utf8');
const schema = await readFile(new URL('./migrations/0002_crm.sql', import.meta.url), 'utf8');
const channelSchema = await readFile(new URL('./migrations/0009_channel.sql', import.meta.url), 'utf8');
const loginSchema = await readFile(new URL('./migrations/0004_admin_login.sql', import.meta.url), 'utf8');
const html = await readFile(new URL('./admin-v2.html', import.meta.url), 'utf8');

function sqliteD1() {
  const local = new DatabaseSync(':memory:');
  local.exec(schema);
  local.exec(pwdSchema);
  const salt=crypto.randomUUID();
  local.prepare('INSERT INTO crm_admin_password VALUES(1,?,?)').run(salt,pbkdf2Sync(password,salt,100000,32,'sha256').toString('hex'));
  local.exec(channelSchema);
  local.exec(loginSchema);
  return {
    local,
    prepare(sql) {
      const cursor = local.prepare(sql);
      const query = (...args) => ({
        first: async key => key ? cursor.get(...args)?.[key] ?? null : cursor.get(...args) ?? null,
        all: async () => ({ success: true, results: cursor.all(...args), meta: {} }),
        run: async () => ({ success: true, results: [], meta: cursor.run(...args) }),
        execute: () => cursor.columns().length
          ? { success: true, results: cursor.all(...args), meta: {} }
          : { success: true, results: [], meta: cursor.run(...args) },
      });
      return { ...query(), bind: query };
    },
    async batch(statements) {
      local.exec('BEGIN');
      try {
        const results = statements.map(s => s.execute());
        local.exec('COMMIT');
        return results;
      } catch (error) {
        local.exec('ROLLBACK');
        throw error;
      }
    },
    async exec(sql) {
      local.exec(sql);
      return { count: 1, duration: 0 };
    },
  };
}

function fixture() {
  const db = sqliteD1();
  db.local.prepare('INSERT INTO crm_people(id,name,avatar) VALUES(?,?,?)').run(String(CONTACT), SENTINEL, MEDIA_FILE);
  db.local.prepare('INSERT INTO crm_dialog(id,direction,ref,ts) VALUES(?,?,?,?)').run(String(CONTACT),'user',MEDIA_REF,'2026-12-13T10:00:00.000Z');
  db.local.prepare('INSERT INTO crm_user_media(id,ref,file_id,kind) VALUES(?,?,?,?)').run(String(CONTACT),MEDIA_REF,MEDIA_FILE,'document');
  const env = { ADMIN_ID: String(ADMIN), BOT_TOKEN, YADRO_REVIEW_DB: db };
  return { db, env };
}

function request(path, { method = 'GET', body, headers = {} } = {}) {
  return new Request(new URL(path, ORIGIN), {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function initData(id, age = 0) {
  const data = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000) - age), user: JSON.stringify({ id }) });
  data.sort();
  const signingKey = createHmac('sha256','WebAppData').update(BOT_TOKEN).digest();
  const lines = [...data].map(([key,value]) => key + '=' + value).join('\n');
  data.set('hash', createHmac('sha256', signingKey).update(lines).digest('hex'));
  return 'tma ' + data.toString();
}

function browser() {
  const jar = new Map();
  return {
    get: name => jar.get(name),
    header: () => [...jar].map(([name,value]) => name + '=' + value).join('; '),
    absorb(response) {
      for (const set of response.headers.getSetCookie()) {
        const pair = set.split(';')[0];
        const pivot = pair.indexOf('=');
        const name = pair.slice(0,pivot), value = pair.slice(pivot + 1);
        if (!value || /(?:^|;)\s*Max-Age=0(?:;|$)/i.test(set)) jar.delete(name);
        else jar.set(name,value);
      }
    },
  };
}

function fakeTelegram(t) {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (target, options) => {
    const url = new URL(target instanceof Request ? target.url : target);
    assert.equal(url.host, 'api.telegram.org');
    assert.equal(options.redirect, 'manual');
    const data = options?.body ? JSON.parse(options.body) : {};
    const method = url.pathname.split('/').at(-1);
    calls.push({ method, data });
    if (method === 'getFile') {
      assert.equal(data.file_id, MEDIA_FILE);
      return Response.json({ ok: true, result: { file_path: 'documents/fixture.pdf' } });
    }
    if (method === 'fixture.pdf') return new Response(new Uint8Array([37,80,68,70]), { headers: { 'Content-Length': '4' } });
    if (method === 'sendMessage' || method === 'answerCallbackQuery' || method === 'editMessageText') {
      return Response.json({ ok: true, result: { message_id: 1 } });
    }
    assert.fail('Unexpected Telegram method');
  });
  return calls;
}

const admin = (path, env, opts) => adminPage(request(path, opts), env, html);
const media = PATH+'/api/media?id='+CONTACT+'&ref='+MEDIA_REF;
const avatar = PATH+'/api/avatar?id='+CONTACT;

test('admin HTML is either a private no-store gate or an empty shell, and protected paths require a browser session and cannot be opened with Mini App credentials', async t => {
  const { env } = fixture();
  const calls = fakeTelegram(t);
  const page = await admin(PATH, env);
  assert.match(page.headers.get('Cache-Control') || '', /no-store/i);
  assert.ok(!(await page.text()).includes(SENTINEL));
  for (const path of [PATH+'/api/users',PATH+'/api/dialogs?id='+CONTACT,avatar,media,PATH+'/api/events',PATH+'/api/links']) {
    for (const auth of ['', initData(OTHER),initData(ADMIN),initData(ADMIN,7200),'tma forged']) {
      const response = await admin(path,env,{headers:{Authorization:auth}});
      assert.ok([401,403].includes(response.status), path+' allowed unauthorized request');
      assert.match(response.headers.get('Cache-Control') || '', /no-store/i);
      assert.ok(!(await response.text()).includes(SENTINEL));
    }
  }
  assert.equal(calls.length,0);
});


const SESSION_COOKIE = '__Host-cmo-admin-session';
const authPath = route => PATH+'/api/auth/'+route;
const browserRequest = (env,browser,path,options={}) => admin(path,env,{
  ...options,
  headers:{Cookie:browser.header(),Origin:ORIGIN,'X-CMO-Admin':'1',...options.headers},
});
const browserAuth = (env,browser,route,options={}) => browserRequest(env,browser,authPath(route),{
  method:route==='status'?'GET':'POST',...options,
});
test('password session survives page reload, protects API access and is revoked on logout', async t=>{
  const { db,env } = fixture();
  const calls = fakeTelegram(t);
  const tab1 = browser(), foreign = browser();
  assert.equal((await browserAuth(env,tab1,'start')).status,404);
  assert.equal((await browserAuth(env,tab1,'poll')).status,404);
  assert.equal((await browserAuth(env,tab1,'password',{body:{password},headers:{Origin:'https://foreign.test'}})).status,403);
  const login=await browserAuth(env,tab1,'password',{body:{password}});
  assert.equal(login.status,200);
  assert.match(login.headers.get('set-cookie'),/Max-Age=2592000; HttpOnly; Secure; SameSite=Strict/);
  assert.equal(calls.length,0);
  tab1.absorb(login);
  assert.equal((await browserRequest(env,foreign,PATH+'/api/users')).status,401);
  const persisted = db.local.prepare('SELECT session_hash FROM crm_admin_login').get();
  assert.match(persisted.session_hash,/^[0-9a-f]{64}$/);
  assert.notEqual(persisted.session_hash,tab1.get(SESSION_COOKIE));

  assert.equal((await (await browserAuth(env,tab1,'status')).json()).status,'authenticated');
  const users = await browserRequest(env,tab1,PATH+'/api/users');
  assert.equal(users.status,200);
  assert.match(await users.text(),new RegExp(SENTINEL));
  const reply={id:String(CONTACT),requestId:crypto.randomUUID(),text:'Привет! <тест>'};
  const postReply=body=>browserRequest(env,tab1,PATH+'/api/dialogs',{method:'POST',body});
  assert.equal((await postReply({...reply,text:' '})).status,422);
  assert.equal((await postReply({...reply,id:'99999'})).status,404);
  const sent=await postReply(reply);
  assert.equal(sent.status,200);
  const {row}=await sent.json();
  assert.equal(row.direction,'admin');
  assert.equal(row.body,reply.text);
  assert.equal((await postReply(reply)).status,200);
  assert.deepEqual(calls.filter(c=>c.method==='sendMessage'&&c.data.text===reply.text).map(c=>c.data.chat_id),[reply.id]);
  const history=await (await browserRequest(env,tab1,PATH+'/api/dialogs?id='+CONTACT)).json();
  assert.ok(history.rows.some(r=>r.seq===row.seq&&r.body===reply.text));
  const previous=await (await browserRequest(env,tab1,PATH+'/api/dialogs?id='+CONTACT+'&before='+row.seq)).json();
  assert.ok(previous.rows.every(r=>r.ts<=row.ts&&r.seq!==row.seq));

  const owned = await browserRequest(env,tab1,media);
  assert.equal(owned.status,200);
  assert.match(owned.headers.get('Content-Disposition') || '', /^attachment/i);
  assert.match(owned.headers.get('Cache-Control') || '', /private, no-store/i);
  assert.match(owned.headers.get('Content-Security-Policy') || '', /sandbox/);
  assert.deepEqual([...new Uint8Array(await owned.arrayBuffer())],[37,80,68,70]);
  assert.equal((await browserRequest(env,tab1,avatar)).status,200);

  const deniedOrigins = ['https://foreign.test','null',undefined];
  for (const Origin of deniedOrigins) {
    const headers = { Origin:Origin ?? '', 'X-CMO-Admin':'1' };
    assert.equal((await browserRequest(env,tab1,PATH+'/api/paid',{method:'POST',body:{usernames:[]},headers})).status,403);
    assert.equal((await browserAuth(env,tab1,'logout',{headers})).status,403);
  }
  assert.equal((await browserRequest(env,tab1,PATH+'/api/paid',{method:'POST',body:{usernames:[]},headers:{'X-CMO-Admin':''}})).status,403);
  const logout = await browserAuth(env,tab1,'logout');
  const stolenSession = tab1.header();
  tab1.absorb(logout);
  assert.equal((await browserRequest(env,tab1,media)).status,401);
  assert.equal((await browserRequest(env,foreign,media,{headers:{Cookie:stolenSession}})).status,401);
});

test('password attempts are limited, sessions expire, and password rotation invalidates old cookies',async()=>{
 const {db,env}=fixture(),client=browser();
 for(let n=0;n<5;n++)assert.equal((await browserAuth(env,client,'password',{body:{password:'incorrect'}})).status,401);
 assert.equal((await browserAuth(env,client,'password',{body:{password}})).status,429);
 db.local.exec('UPDATE crm_login_limits SET expires=0');
 client.absorb(await browserAuth(env,client,'password',{body:{password}}));
 assert.equal((await (await browserAuth(env,client,'status')).json()).status,'authenticated');
 db.local.exec('UPDATE crm_admin_login SET session_expires_at=0');
 assert.equal((await browserRequest(env,client,PATH+'/api/users')).status,401);
 client.absorb(await browserAuth(env,client,'password',{body:{password}}));
 db.local.exec("UPDATE crm_admin_password SET salt='changed'");
 assert.equal((await browserRequest(env,client,PATH+'/api/users')).status,401);
 assert.equal(browserAdminUpdate({message:{text:'/start adminlogin_obsolete'}}),true);
});

test('journey isolates contacts, resolves bookings and paginates actions at identical times',async()=>{
  const {db,env}=fixture(),client=browser(),path=PATH+'/api/dialogs?view=journey&id='+CONTACT;
  assert.equal((await browserRequest(env,client,path)).status,401);
  client.absorb(await browserAuth(env,client,'password',{body:{password}}));
  db.local.exec(await readFile(new URL('./migrations/0005_public_registration.sql',import.meta.url),'utf8'));
  db.local.prepare('INSERT INTO crm_events VALUES(?,?)').run('demo',JSON.stringify({title:'Разбор'}));
  db.local.prepare('INSERT INTO yadro_public_bookings VALUES(?,?,?,?,?)').run(String(CONTACT),'demo','attended','guest','2026-12-12T10:00:00Z');
  const add=db.local.prepare('INSERT INTO crm_dialog(id,direction,ref,body,ts) VALUES(?,?,?,?,?)');
  for(let i=0;i<50;i++)add.run(String(CONTACT),'system','FLOW-'+i,'Открыл '+i,'2026-12-15T00:00:00Z');
  add.run(String(CONTACT),'user','IN-1-callback','Нажатие · Да','2026-12-16T00:00:00Z');
  add.run(String(OTHER),'system','OTHER','Private','2026-12-17T00:00:00Z');
  const read=async suffix=>(await browserRequest(env,client,path+suffix)).json();
  const a=await read('');
  assert.equal(a.bookings[0].title,'Разбор');
  assert.equal(a.bookings[0].status,'attended');
  assert.equal(a.rows[0].body,'Нажатие · Да');
  assert.equal(a.rows.length,50);
  assert.equal(a.more,true);
  const b=await read('&before='+a.rows.at(-1).seq);
  assert.deepEqual(b.rows.map(x=>x.body),['Открыл 0']);
  assert.equal(b.more,false);
});

test('funnel requires login and only attributes a paid import once after link delivery',async()=>{
  const {db,env}=fixture(),client=browser(),url=PATH+'/api/funnel';
  assert.equal((await browserRequest(env,client,url)).status,401);
  client.absorb(await browserAuth(env,client,'password',{body:{password}}));
  db.local.exec(await readFile(new URL('./migrations/0005_public_registration.sql',import.meta.url),'utf8'));
  db.local.prepare("UPDATE crm_people SET username='lead_case' WHERE id=?").run(String(CONTACT));
  for(const key of ['open','interest','link']){
    db.local.prepare("INSERT INTO crm_dialog(id,direction,ref,ts) VALUES(?,'system',?,?)").run(String(CONTACT),'STEP-1:'+key+':fg','2025-01-01T10:00:00Z');
  }
  const read=async()=> (await (await browserRequest(env,client,url)).json()).paths[0].steps.map(s=>s.key);
  assert.deepEqual(await read(),['open','interest','link']);
  for(let i=0;i<2;i++)assert.equal((await browserRequest(env,client,PATH+'/api/paid',{method:'POST',body:{usernames:['lead_case']}})).status,200);
  assert.deepEqual(await read(),['open','interest','link','paid']);
  assert.equal(db.local.prepare("SELECT count(*) n FROM crm_dialog WHERE ref LIKE 'PAID-%'").get().n,1);
});
