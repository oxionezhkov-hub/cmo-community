import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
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
const schema = await readFile(new URL('./migrations/0002_crm.sql', import.meta.url), 'utf8');
const channelSchema = await readFile(new URL('./migrations/0009_channel.sql', import.meta.url), 'utf8');
const loginSchema = await readFile(new URL('./migrations/0004_admin_login.sql', import.meta.url), 'utf8');
const html = await readFile(new URL('./admin-v2.html', import.meta.url), 'utf8');

function sqliteD1() {
  const local = new DatabaseSync(':memory:');
  local.exec(schema);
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

const CHALLENGE_COOKIE = '__Host-cmo-admin-browser';
const SESSION_COOKIE = '__Host-cmo-admin-session';
const authPath = route => PATH+'/api/auth/'+route;
const browserRequest = (env,browser,path,options={}) => admin(path,env,{
  ...options,
  headers:{Cookie:browser.header(),Origin:ORIGIN,'X-CMO-Admin':'1',...options.headers},
});
const browserAuth = (env,browser,route,options={}) => browserRequest(env,browser,authPath(route),{
  method:route==='status'?'GET':'POST',...options,
});
const startUpdate = (id,who=ADMIN,chat={type:'private',id:who}) => ({message:{from:{id:who},chat,text:'/start adminlogin_'+id}});
const replyUpdate = (id,choice='yes',who=ADMIN,chat={type:'private',id:who}) =>
  ({callback_query:{id:'fixture-callback',data:'adminlogin_'+choice+'_'+id,from:{id:who},message:{chat,message_id:1}}});
async function startBrowser(env,agent) {
  const response = await browserAuth(env,agent,'start');
  assert.equal(response.status,201);
  const challenge = await response.json();
  assert.match(challenge.code,/^[A-F0-9]{4} [A-F0-9]{4}$/);
  assert.match(challenge.url,/^https:\/\/t\.me\/cmo_razbory_bot\?start=adminlogin_[A-Za-z0-9_-]{32}$/);
  const cookie = response.headers.getSetCookie().find(s => s.startsWith(CHALLENGE_COOKIE+'='));
  assert.match(cookie,/Max-Age=300/);
  assert.match(cookie,/HttpOnly; Secure; SameSite=Strict/);
  agent.absorb(response);
  return {...challenge,id:challenge.url.match(/adminlogin_(.{32})$/)[1]};
}

test('two tabs consume one challenge, while another browser cannot use an approved link', async t => {
  const { db,env } = fixture();
  const calls = fakeTelegram(t);
  const tab1 = browser(), foreign = browser();
  const active = await startBrowser(env,tab1);
  const foreignRequest = await startBrowser(env,foreign);
  assert.notEqual(foreignRequest.id,active.id);
  const status = await browserAuth(env,tab1,'status');
  assert.equal((await status.json()).code,active.code);
  await browserAdminUpdate(startUpdate(active.id,OTHER),env);
  await browserAdminUpdate(replyUpdate(active.id,'yes',OTHER),env);
  await browserAdminUpdate(replyUpdate(active.id,'yes',ADMIN,{type:'supergroup',id:ADMIN}),env);
  assert.equal(calls.length,0);
  assert.equal((await (await browserAuth(env,tab1,'poll')).json()).status,'pending');

  assert.equal(await browserAdminUpdate(startUpdate(active.id),env),true);
  assert.match(calls[0].data.text,new RegExp(active.code));
  assert.equal(calls[0].data.chat_id,ADMIN);
  assert.equal(await browserAdminUpdate(replyUpdate(active.id),env),true);

  const unrelatedCookie = foreign.get(CHALLENGE_COOKIE);
  const forgedProof = await browserAuth(env,foreign,'poll',{
    headers:{Cookie:CHALLENGE_COOKIE+'='+active.id+'.'+unrelatedCookie.split('.')[1]},
  });
  assert.equal((await forgedProof.json()).status,'expired');
  assert.equal(forgedProof.headers.getSetCookie().length,0);
  assert.equal((await (await browserAuth(env,foreign,'poll')).json()).status,'pending');
  assert.equal((await browserRequest(env,foreign,media)).status,401);

  // Two tabs share this cookie jar. Parallel requests take the same snapshot
  // before either response updates the browser cookie state.
  const [first,second] = await Promise.all([browserAuth(env,tab1,'poll'),browserAuth(env,tab1,'poll')]);
  const answers = await Promise.all([first.json(),second.json()]);
  assert.deepEqual(answers.map(x=>x.status).sort(),['authenticated','expired']);
  const initialProof = tab1.header();
  for (const response of [first,second]) tab1.absorb(response);
  const sessionHeader = (first.headers.getSetCookie().concat(second.headers.getSetCookie())).find(x=>x.startsWith(SESSION_COOKIE+'='));
  assert.match(sessionHeader,/Max-Age=28800; HttpOnly; Secure; SameSite=Strict/);
  const replay = await browserAuth(env,foreign,'poll',{headers:{Cookie:initialProof}});
  assert.equal((await replay.json()).status,'expired');
  assert.equal(replay.headers.getSetCookie().length,0);
  const persisted = db.local.prepare('SELECT browser_hash,session_hash FROM crm_admin_login WHERE id=?').get(active.id);
  assert.match(persisted.browser_hash,/^[0-9a-f]{64}$/);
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

test('rejects expired, denied and replaced challenges, and revokes an expired session', async t => {
  const { db, env } = fixture();
  const calls = fakeTelegram(t);
  const client = browser();
  const expired = await startBrowser(env,client);
  db.local.prepare('UPDATE crm_admin_login SET expires_at=? WHERE id=?').run(Math.floor(Date.now()/1000)-1,expired.id);
  await browserAdminUpdate(replyUpdate(expired.id),env);
  assert.match(calls.at(-1).data.text,/истёк/);
  assert.equal((await (await browserAuth(env,client,'poll')).json()).status,'expired');

  const denied = await startBrowser(env,client);
  await browserAdminUpdate(replyUpdate(denied.id,'no'),env);
  await browserAdminUpdate(replyUpdate(denied.id,'yes'),env);
  assert.equal((await (await browserAuth(env,client,'poll')).json()).status,'denied');

  const old = await startBrowser(env,client);
  const current = await startBrowser(env,client);
  await browserAdminUpdate(replyUpdate(old.id),env);
  assert.equal(db.local.prepare('SELECT count(*) n FROM crm_admin_login WHERE id=?').get(old.id).n,0);
  assert.equal((await (await browserAuth(env,client,'poll')).json()).status,'pending');
  await browserAdminUpdate(replyUpdate(current.id),env);
  const approved = await browserAuth(env,client,'poll');
  client.absorb(approved);

  db.local.prepare('UPDATE crm_admin_login SET session_expires_at=? WHERE id=?').run(Math.floor(Date.now()/1000)-1,current.id);
  assert.equal((await (await browserAuth(env,client,'status')).json()).status,'idle');
  assert.equal((await browserRequest(env,client,PATH+'/api/users')).status,401);
});
