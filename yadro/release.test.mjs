import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {attachHooks,multipart,prepare,versionModules} from './release.mjs';

const driver=[
  'await env.KV.put(stateKey(userId), JSON.stringify(state), { expirationTtl: 7 * 24 * 3600 });',
  'await finishAnketa(env, userId, state, from);',
  '${num} из ${shown.length}</b>',
  'const crmPath=new URL(request.url).pathname;',
  'adminPage(request,env,adminHtml)','ownerPage(request,env,ownerScreen)','if(verified){try{await crmInbound(env,update);','if (verified && await ownerUpdate(update,env))',
  'ctx.waitUntil(runOwnerReminders(event,env,ownerDeliver));',
  'crmAdminCommand(env,update,WORKER_URL)',
  'answerCallbackQuery({ callback_query_id: cq.id, url: startLink(clubKey) });',
  ...Array(3).fill('const message = `Анкета\n<a href="${startLink(clubKey)}">Заполнить анкету</a>`;'),
  'const markup = { inline_keyboard: [[{ text: "Заполнить анкету", url: startLink(clubKey) }]] };'
].join('\n');
function fixture(){
  return new Map([['worker.js',Buffer.from(driver)],['ai-sprint-integration.js',Buffer.from('AiSprintState crmFetch')],['owner-screen.html',Buffer.from('<p>existing screen</p><script>const pictures={"support.webp":"OLD"}</script>')],['unrelated.mjs',Buffer.from('export const sentinel=42;')]]);
}
test('checks verified login hook ordering, idempotency, and production integrations',()=>{
  const deployed=fixture();attachHooks(deployed);const patched=deployed.get('worker.js').toString();
  assert.ok(patched.indexOf('if(verified&&await browserAdminUpdate')<patched.indexOf('await crmInbound'));
  assert.ok(patched.indexOf('await channelUpdate(update,env)')>patched.indexOf('await crmInbound(env,update)'));
  assert.ok(patched.indexOf('await channelUpdate(update,env)')<patched.indexOf('await edtechEvent(update,env'));
  assert.ok(patched.indexOf('await formAction(')>patched.indexOf('await channelUpdate('));
  assert.ok(patched.includes('formProgress(clubCount(state,qs,from),qs.length)'));
  assert.equal(patched.split('${startLink(clubKey)}`').length - 1, 3);
  assert.ok(!patched.includes('Заполнить анкету'));
  attachHooks(deployed);assert.equal(deployed.get('worker.js').toString(),patched);
  deployed.delete('ai-sprint-integration.js');assert.throws(()=>attachHooks(deployed),/missing/i);
  const old=fixture();old.set('worker.js',Buffer.from('export default {}'));assert.throws(()=>attachHooks(old),/integration point/);
});
test('assembles owned modules and preserves unrelated multipart bytes',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'yadro-release-test-'));try{
    const form=new FormData();for(const [name,body] of fixture())form.append(name,new Blob([body]),name);
    const raw=Buffer.from(await new Response(form).arrayBuffer());
    const snapshot=join(folder,'baseline.multipart'),out=join(folder,'bundle');
    await writeFile(snapshot,raw);await prepare(snapshot,out);
    assert.deepEqual(await readFile(join(out,'unrelated.mjs')),fixture().get('unrelated.mjs'));
    const cover=JSON.parse(await readFile(new URL('./owner-preview/pictures.json',import.meta.url),'utf8'))['support.webp'];
    assert.ok((await readFile(join(out,'owner-screen.html'),'utf8'))===
      '<p>existing screen</p><script>const pictures={"support.webp":"'+cover+'"}</script>');
    const admin=await readFile(join(out,'admin-v2.html'),'utf8'),owner=await readFile(join(out,'yadro-owner.mjs'),'utf8');
    assert.match(admin,/const crmCovers=/);assert.match(admin,/BroadcastChannel/);
    assert.match(owner,/from "\.\/crm-history\.mjs"/);assert.match(owner,/crmFetch\(e,/);
    assert.match(owner,/ownerDeliver/);assert.match(owner,/ownerUpdate/);
    const worker=await readFile(join(out,'worker.js'),'utf8');
    assert.match(worker,/ctx\.waitUntil\(runPublicReminders\(event,env,publicDeliver\)\)/);
    assert.match(owner,/publicDeliver/);
    await Promise.all(['public-reminders.mjs','public-events.mjs'].map(file=>readFile(join(out,file))));
    const bad=new FormData();bad.append('../bad.js','x');await assert.rejects(multipart(Buffer.from(await new Response(bad).arrayBuffer())),/Unsupported/);
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('uses the pinned active version and rejects another version or missing file contents',()=>{
  const deployed={id:'active',main_module:'worker.js',modules:[{name:'worker.js',content_base64:Buffer.from('active source').toString('base64')}]};
  assert.equal(versionModules(deployed,'active').get('worker.js').toString(),'active source');
  assert.throws(()=>versionModules({...deployed,id:'new-preview'},'active'),/requested active version/);
  assert.throws(()=>versionModules({...deployed,modules:[{name:'worker.js'}]},'active'),/Missing/);
});
