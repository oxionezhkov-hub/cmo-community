// Server handover: preserve the webhook and all saved state. Existing DO alarms
// can still fire once, but must never call delivery or schedule the next alarm.
export function pauseCloud(files){
 const edit=(name,changes)=>{
  let src=files.get(name).toString();
  for(const [needle,patch] of changes){
   if(src.includes(patch))continue;
   if(src.split(needle).length!==2)throw Error('Unexpected '+name+' handler: '+needle);
   src=src.replace(needle,()=>patch);
  }
  files.set(name,Buffer.from(src));
 };
 const paused='return Response.json({error:"Рассылки на Cloudflare приостановлены."},{status:503});';
 const guard=(needle,code)=>[needle,needle+'\n    '+code];
 edit('worker.js',[
  guard('async scheduled(event, env, ctx) {','return; // cloud-handover: cron disabled'),
  guard('async fetch(request, env, ctx) {',`if (["/api/admin/notify","/api/admin/send-digest-now","/api/admin/coffee/send-now","/api/admin/coffee/resend-username","/__cmo_networking_dec02_send"].includes(new URL(request.url).pathname)) ${paused}`),
  guard('if (res0 === "broadcast" && method === "POST") {',paused),
 ]);
 edit('ai-sprint-integration.js',[
  guard('async alarm() {','return; // cloud-handover: no delayed delivery'),
  guard('async function notifySprintLaunch(env) {','return; // cloud-handover: no announcements'),
  guard('if (action === "send-club-post-preview" || action === "publish-approved-club-post") {',paused),
  guard('if (action === "launch-notice") {',paused),
  // Deliver a requested lesson as part of the incoming request, without an alarm.
  ['await this.setUser(user);\n    return user;\n  }\n  async fetch(request) {',
   'await this.setUser(user);\n    await this.runLessonDelivery(user);\n    return this.read("user");\n  }\n  async fetch(request) {'],
  ['await this.setUser({ ...user, deadlineAt, nextHour, expiredSent: false, lessonDeliveryAt: now });',
   'await this.setUser({ ...user, deadlineAt, nextHour, expiredSent: false, lessonDeliveryAt: now });\n      await this.runLessonDelivery(this.read("user"));'],
  ['current2.lessonDeliveryAt = Date.now() + error.retryAfter * 1e3;', 'delete current2.lessonDeliveryAt; // no delayed retry'],
  ['} else if (user && !user.lessonDeliveryAt) {','} else if (user) {'],
 ]);
 const name='ai-sprint-integration.js';
 const sprint=files.get(name).toString().replace(/await this\.storage\.setAlarm\([^;]+\);/g,'await this.storage.deleteAlarm();');
 files.set(name,Buffer.from(sprint));
}
