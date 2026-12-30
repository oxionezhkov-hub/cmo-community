import {pauseCloud} from './cloud-pause.mjs';
// The standalone CMO Worker includes production modules maintained outside this checkout.
// Assemble only from its deployed multipart artifact; never publish the historical worker.js alone.
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../',import.meta.url));
const source=join(root,'yadro');
const dir=join(root,'.wrangler','yadro-release');
const account='db4d58ea02f7b78479cf98f3a55f0dd4';
const workersAPI='https://api.cloudflare.com/client/v4/accounts/'+account+'/workers/';
const endpoint=workersAPI+'scripts/cmo-razbory';
const owned={'resident-service.mjs':'resident-service.mjs','residents.mjs':'residents.mjs','form-followups.mjs':'form-followups.mjs','channel.mjs':'channel.mjs','edtech-notice-test.mjs':'edtech-notice-test.mjs','public-events.mjs':'public-events.mjs','admin-v2.html':'admin-v2.html','admin-v2.mjs':'admin-v2.mjs','admin-login.mjs':'admin-login.mjs','crm-history.mjs':'crm-history.mjs','owner-reminders.mjs':'owner-preview/reminders.js'};
const sha=value=>createHash('sha256').update(value).digest('hex');

export async function multipart(bytes){
  const first=bytes.subarray(0,bytes.indexOf('\r\n')).toString('utf8');
  if(!/^--[a-zA-Z0-9._-]{1,128}$/.test(first))throw Error('Expected a multipart Worker export.');
  const form=await new Response(bytes,{headers:{'Content-Type':'multipart/form-data; boundary='+first.slice(2)}}).formData();
  const files=new Map();
  for(const [name,value] of form){
    if(name==='metadata')continue;
    const body=typeof value==='string'?Buffer.from(value):Buffer.from(await value.arrayBuffer());
    addModule(files,name,body);
  }
  return files;
}
function addModule(files,name,body){
  if(typeof name!=='string'||files.has(name)||!name.split('/').every(part=>/^[\w.-]+$/.test(part)&&!['.','..'].includes(part))||!/[.](js|mjs|html|txt|wasm)$/.test(name)){
    throw Error('Unsupported or duplicate Worker module name. Review the current release configuration.');
  }
  files.set(name,body);
}
export function versionModules(record,version){
  if(record?.id!==version||record.main_module!=='worker.js'||!Array.isArray(record.modules)||!record.modules.length){
    throw Error('Cloudflare did not return the modules for the requested active version.');
  }
  const files=new Map();
  for(const module of record.modules){
    if(typeof module.content_base64!=='string')throw Error('Missing versioned Worker module content.');
    addModule(files,module.name,Buffer.from(module.content_base64,'base64'));
  }
  return files;
}
function once(text,find){
  if(text.split(find).length!==2)throw Error('Missing or duplicated production integration point: '+find);
}
export function attachHooks(files){
  for(const required of ['worker.js','ai-sprint-integration.js','owner-screen.html']){
    if(!files.has(required))throw Error('Production module missing: '+required);
  }
  let main=files.get('worker.js').toString('utf8');
  const ownerTimer='ctx.waitUntil(runOwnerReminders(event,env,ownerDeliver));';
  const publicTimer='ctx.waitUntil(runPublicReminders(event,env,publicDeliver));';
  const publicImports='import {runPublicReminders} from "./public-reminders.mjs";import {publicDeliver} from "./yadro-owner.mjs";';
  once(main,ownerTimer);
  // Production moderation lives in the active bundle. Preserve its forum routing.
  const formLink = '${startLink(clubKey)}';
  const hiddenLink = /<a href="\$\{startLink\(clubKey\)\}">[^<\n]*<\/a>/g;
  const formKeyboard = /\{ inline_keyboard: \[\[\{ text: "[^"\n]+", url: startLink\(clubKey\) \}\]\] \}/g;
  main = main.replace(hiddenLink, () => formLink).replace(formKeyboard, 'undefined');
  if (main.split(formLink + '`').length !== 4 || /url: startLink\(clubKey\) \}\]\]/.test(main)) {
    throw Error('Unexpected production club questionnaire templates.');
  }
  const ownerGate='if (verified && await ownerUpdate(update,env))';
  const eventGate='if (verified && await edtechEvent(update,env,MOD_CLUBS.edtech.questions,saveAnketa)) return new Response("OK");';
  const eventImport='import {edtechEvent} from "./edtech-event.mjs";';
  once(main,ownerGate);
  if (!main.includes(eventGate)) main=eventImport+'\n'+main.replace(ownerGate,eventGate+'\n    '+ownerGate);
  once(main,eventGate);once(main,eventImport);
  const noticeImport='import {ownerNoticeTest} from "./edtech-notice-test.mjs";';
  const noticeGate='if (verified && await ownerNoticeTest(update,env,ctx,{tg,sendHtml,sendEphemeral,groupNotice,questions:MOD_CLUBS.edtech.questions})) return new Response("OK");';
  if (!main.includes(noticeGate)) main=noticeImport+'\n'+main.replace(eventGate,noticeGate+'\n    '+eventGate);
  once(main,noticeGate);once(main,noticeImport);
  const boardGate='if(crmPath==="/event-board"||crmPath.startsWith("/event-board/"))return boardPage(request,env);';
  const crmPath='const crmPath=new URL(request.url).pathname;';
  if(!main.includes(boardGate)){
    once(main,crmPath);
    main='import {boardPage} from "./event-board.mjs";\n'+main.replace(crmPath,crmPath+' '+boardGate);
  }
  once(main,boardGate);
  files.set('worker.js',Buffer.from(main));
  if(!main.includes(publicTimer)){
    if(main.includes(publicImports))throw Error('Partial public reminder integration.');
    main=publicImports+'\n'+main.replace(ownerTimer,ownerTimer+publicTimer);
    files.set('worker.js',Buffer.from(main));
  }else{once(main,publicTimer);once(main,publicImports);}
  const reminderImport='import {runEdtechReminders} from "./edtech-event.mjs";';
  const reminderTimer='ctx.waitUntil(runEdtechReminders(event,env));';
  if (!main.includes(reminderTimer)) main=reminderImport+'\n'+main.replace(publicTimer,publicTimer+reminderTimer);
  once(main,reminderImport);once(main,reminderTimer);
  files.set('worker.js',Buffer.from(main));
  for(const hook of ['adminPage(request,env,adminHtml)','ownerPage(request,env,ownerScreen)','ownerUpdate(update,env)','runOwnerReminders(event,env,ownerDeliver)','await crmInbound(env,update)','crmAdminCommand(env,update,WORKER_URL)']){
    once(main,hook);
  }
  if(!files.get('ai-sprint-integration.js').includes('AiSprintState')||!files.get('ai-sprint-integration.js').includes('crmFetch'))throw Error('AI Sprint / CRM integration missing from the deployed baseline.');
  const channelImport='import {channelUpdate,channelSync} from "./channel.mjs";';
  const watch='if(verified&&await channelUpdate(update,env))return new Response("OK");';
  const scan='ctx.waitUntil(channelSync(env).catch(()=>console.error("Channel sync unavailable")));';
  if(!main.includes(channelImport)){
    const inbound=noticeGate;
    once(main,inbound);
    main=channelImport+'\n'+main.replace(inbound,watch+'\n    '+inbound).replace(publicTimer,publicTimer+scan);
    files.set('worker.js',Buffer.from(main));
  }
  once(main,watch);once(main,scan);
  const residents='if(verified&&await residentUpdate(update,env,Object.keys(MOD_CLUBS)))return new Response("OK");';
  const timer='ctx.waitUntil(residentTick(event,env));';
  if(!main.includes(residents)){
    main='import {residentTick,residentUpdate} from "./residents.mjs";\n'+main.replace(watch,watch+'\n    '+residents).replace(publicTimer,publicTimer+timer);
  }
  once(main,residents);once(main,timer);
  files.set('worker.js',Buffer.from(main));
  const formImport='import {formAction,followups,clubQuestion,clubCount,progress as formProgress,stop as stopFollowup} from "./form-followups.mjs";';
  const formHook='if(verified&&await formAction(update,env,MOD_CLUBS,askStep))return new Response("OK");';
  const formTimer='ctx.waitUntil(followups(env,MOD_CLUBS));';
  if(!main.includes(formImport)){
    const store='await env.KV.put(stateKey(userId), JSON.stringify(state), { expirationTtl: 7 * 24 * 3600 });';
    const finish='await finishAnketa(env, userId, state, from);';
    const question='${num} \\u0438\\u0437 ${shown.length}</b>';
    const label=main.includes(question)?question:'${num} из ${shown.length}</b>';
    for(const marker of [store,finish,label])once(main,marker);
    main=formImport+'\n'+main.replace(watch,watch+'\n    '+formHook).replace(scan,scan+formTimer)
      .replace(store,'state.followToken=crypto.randomUUID(); '+store+' await clubQuestion(env,userId,state,qs,from).catch(()=>console.error("Club followup unavailable"));')
      .replace(finish,'await stopFollowup(env,userId,"club").run().catch(()=>{}); '+finish)
      .replace(label,label+'\n${formProgress(clubCount(state,qs,from),qs.length)}');
    files.set('worker.js',Buffer.from(main));
  }
  once(main,formHook);once(main,formTimer);
  const login='if(verified&&await browserAdminUpdate(update,env))return new Response("OK");';
  const imported='import {browserAdminUpdate} from "./admin-login.mjs";';
  if(main.includes(login)){
    once(main,login);once(main,imported);
    if(main.indexOf(login)>main.indexOf('await crmInbound(env,update)'))throw Error('Browser login must run before CRM journaling.');
    return;
  }
  const marker='if(verified){try{await crmInbound(env,update);';
  once(main,marker);
  if(main.includes('browserAdminUpdate'))throw Error('Unrecognized browser login integration.');
  files.set('worker.js',Buffer.from(imported+'\n'+main.replace(marker,login+'\n    '+marker)));
}
async function checkLegacyTree(){
  const baseline=JSON.parse(await readFile(join(source,'legacy-source.json'),'utf8'));
  for(const [file,expected] of Object.entries(baseline)){
    if(sha(await readFile(join(root,file)))!==expected)throw Error('Historical source changed: '+file+'. Reconcile it with the deployed Worker before releasing; an overlay would omit this edit.');
  }
}
async function cf(suffix,base=endpoint){
  if(!process.env.CLOUDFLARE_API_TOKEN)throw Error('Reading the live cmo-razbory baseline requires CLOUDFLARE_API_TOKEN.');
  const r=await fetch(base+suffix,{headers:{Authorization:'Bearer '+process.env.CLOUDFLARE_API_TOKEN}});
  if(!r.ok)throw Error('Cloudflare '+suffix+' returned '+r.status);
  return r;
}
async function currentVersion(){
  const {result}=await (await cf('/deployments')).json();
  const versions=result?.deployments?.[0]?.versions;
  if(versions?.length!==1||versions[0].percentage!==100)throw Error('A split/unknown deployment cannot be used as the release baseline.');
  const id=versions[0].version_id;
  if(!/^[a-f0-9-]{36}$/i.test(id))throw Error('Invalid production deployment version.');
  return id;
}
async function checkBindings(){
  const {result}=await (await cf('/settings')).json();
  const expected={
    KV:['kv_namespace','namespace_id','1d4173c9a3d54841a6a1b5bc4ee44729'],
    AI_SPRINT_MEDIA:['kv_namespace','namespace_id','5c2849801d4b45c2b65d7fe4a0be77c3'],
    AI_SPRINT_STATE:['durable_object_namespace','class_name','AiSprintState'],
    INBOX:['service','service','tasktracker'],
    YADRO_REVIEW_DB:['d1','id','6a616783-e937-4284-add2-2090c4e0b742'],
    YADRO_REVIEW_AI:['ai']
  };
  for(const b of result.bindings){
    if(['secret_text','plain_text'].includes(b.type))continue;
    if(b.name==='RESIDENT_SERVICE'&&b.type==='service'&&b.service==='ega-business-bot'&&b.entrypoint==='ResidentEngine')continue;
    const def=expected[b.name];
    if(!def||def[0]!==b.type||(def[1]&&b[def[1]]!==def[2]))throw Error('Binding drift: '+b.name+'. Update wrangler.toml before release.');
    delete expected[b.name];
  }
  if(Object.keys(expected).length)throw Error('A required production binding is missing.');
  if(result.compatibility_date!=='2024-01-01'||result.compatibility_flags?.some(f=>f!=='rpc'))throw Error('Compatibility settings changed; reconcile wrangler.toml.');
  const {result:schedules}=await (await cf('/schedules')).json();
  const actual=schedules.schedules.map(s=>s.cron).sort();
  if(actual.length)throw Error('Cron schedules changed; reconcile wrangler.toml.');
}
export async function prepare(snapshotFile,output){
  await checkLegacyTree();
  if(snapshotFile&&(!output||resolve(output)===dir))throw Error('Use --out with an offline test snapshot, separate from the live release directory.');
  const version=snapshotFile?null:await currentVersion();
  if(!snapshotFile)await checkBindings();
  const files=snapshotFile
    ?await multipart(await readFile(snapshotFile))
    :versionModules((await (await cf('/versions/'+version+'?include=modules',workersAPI+'workers/cmo-razbory')).json()).result,version);
  attachHooks(files);
  if(!snapshotFile||files.get('worker.js').toString().includes('async scheduled(event, env, ctx) {'))pauseCloud(files);
  for(const [name,file] of Object.entries(owned))files.set(name,await readFile(join(source,file)));
  const renderer='function image(value,fallback,type){';
  const admin=files.get('admin-v2.html').toString('utf8');
  once(admin,renderer);
  const pictures=JSON.parse(await readFile(join(source,'owner-preview','pictures.json'),'utf8'));
  // The standalone preview carries its own embedded copy from the previous release.
  const preview=files.get('owner-screen.html').toString('utf8');
  files.set('owner-screen.html',Buffer.from(preview.replaceAll(
    /"support\.webp"\s*:\s*"[A-Za-z0-9+/=]+"/g,
    ()=>'"support.webp":"'+pictures['support.webp']+'"'
  )));
  files.set('admin-v2.html',Buffer.from(admin.replace(renderer,()=> 'const crmCovers='+JSON.stringify(pictures)+';\n'+renderer+'if(value?.startsWith("/official-media/")&&crmCovers[value.split("/").pop()])value="data:image/jpeg;base64,"+crmCovers[value.split("/").pop()];')));
  const board=await build({entryPoints:[join(source,'board.mjs')],bundle:true,format:'esm',platform:'browser',write:false,loader:{'.html':'text'},external:['./admin-v2.mjs','./form-followups.mjs']});
  files.set('event-board.mjs',Buffer.from(board.outputFiles[0].contents));
  const edtech=await build({entryPoints:[join(source,'edtech-event.mjs')],bundle:true,format:'esm',platform:'browser',write:false,target:'es2020',loader:{'.jpg':'binary'},external:['./crm-history.mjs']});
  files.set('edtech-event.mjs',Buffer.from(edtech.outputFiles[0].contents));
  const reminders=await build({entryPoints:[join(source,'public-reminders.mjs')],bundle:true,format:'esm',platform:'browser',write:false});
  files.set('public-reminders.mjs',Buffer.from(reminders.outputFiles[0].contents));
  const owner=await build({absWorkingDir:join(source,'owner-preview'),entryPoints:['test.js'],external:['./resident-service.mjs'],bundle:true,format:'esm',platform:'browser',write:false,
    plugins:[{name:'shared-crm-history',setup(builder){builder.onResolve({filter:/^\.\.?\/form-followups\.mjs$/},()=>({path:'./form-followups.mjs',external:true}));builder.onResolve({filter:/^\.\.\/crm-history\.mjs$/},()=>({path:'./crm-history.mjs',external:true}));}}]});
  files.set('yadro-owner.mjs',Buffer.from(owner.outputFiles[0].contents));
  if(version&&await currentVersion()!==version)throw Error('Production changed while assembling. Repeat the build against the current version.');
  const target=resolve(output||dir);
  await mkdir(dirname(target),{recursive:true});
  const staging=await mkdtemp(join(dirname(target),'.yadro-build-'));
  try{
    for(const [name,body] of files){const dest=join(staging,name);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,body,{mode:0o600});}
    // An offline output directory must be new or an earlier build of this script.
    if(target!==dir){const existing=await readdir(target).catch(e=>{if(e.code==='ENOENT')return [];throw e;});if(existing.length)throw Error('Choose a new, empty offline output directory.');}
    await rm(target,{recursive:true,force:true});await rename(staging,target);
  }finally{await rm(staging,{recursive:true,force:true});}
  console.log('Assembled '+files.size+' modules in '+relative(root,target)+(version?' from active version '+version:' for offline verification'));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const args=process.argv.slice(2);
  if(args.length&&!(args.length===4&&args[0]==='--snapshot'&&args[2]==='--out'))throw Error('Usage: node yadro/release.mjs [--snapshot FILE --out NEW_DIR]');
  await prepare(args[1],args[3]);
}
