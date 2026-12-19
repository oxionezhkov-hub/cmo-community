// Calendar helpers and initial state shared by the Telegram event flow.

const dateOf = e => {const t = e?.date ? new Date(e.date) : null;return t && Number.isFinite(t.getTime()) ? t : null;};
const getName = e => e?.title || 'Встреча Ядра';

export function init() {
  return {step:'start',profile:{project:'',issue:'',help:''},bookings:{},ratings:{},eventId:null,member:false,guestUsed:false,weeklyPlan:false,paymentLinkIssued:false,question:'',answer:'',rescheduleFrom:null};
}

const icsStamp = date => date.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
function calendarTimes(e) {
  const start=dateOf(e);if(!start)return null;
  const duration=Number(e.durationMinutes);
  const end=dateOf({date:e.end||e.endDate}) || (Number.isFinite(duration)&&duration>0?new Date(start.getTime()+duration*60000):null);
  return {start:icsStamp(start),end:end&&end>start?icsStamp(end):null};
}
function calendarFields(e) {
  let zoom='';
  try {
    const url=new URL(e.zoom);
    if(url.protocol==='https:'&&!url.username&&!url.password)zoom=url.href;
  } catch {}
  const clean=value=>String(value||'').replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi,'$1')
    .replace(/(?:https?:\/\/|www\.|\bt\.me\/)\S+/gi,'').trim();
  const speaker=clean(e.speaker);
  const details=[clean(e.description),speaker&&'Спикер — '+speaker].filter(Boolean).join('\n');
  return {zoom,details};
}
export function googleCalendarURL(e) {
  const times=calendarTimes(e);if(!times)return '';
  const {zoom,details}=calendarFields(e);
  const params=new URLSearchParams({action:'TEMPLATE',text:getName(e),dates:times.start+'/'+(times.end||times.start),details,location:zoom||'Онлайн',ctz:'Europe/Moscow'});
  return 'https://calendar.google.com/calendar/render?'+params;
}
function icsText(value) {return String(value??'').replace(/\\/g,'\\\\').replace(/\r\n|[\r\n]/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');}
function fold(line) {
  const chunks=[];let current='',bytes=0;const encoder=new TextEncoder();
  for(const char of line){const n=encoder.encode(char).length;if(bytes+n>75){chunks.push(current);current=' ';bytes=1;}current+=char;bytes+=n;}
  chunks.push(current);return chunks.join('\r\n');
}
export function buildICS(e) {
  const times=calendarTimes(e);if(!times)return '';
  const uid=encodeURIComponent(String(e.id))+'@cmo.pro';
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//CMO//Yadro//RU','CALSCALE:GREGORIAN','METHOD:PUBLISH','BEGIN:VEVENT','UID:'+uid,'DTSTAMP:'+times.start,'DTSTART:'+times.start];
  if(times.end)lines.push('DTEND:'+times.end);
  const {zoom,details}=calendarFields(e);
  lines.push('SUMMARY:'+icsText(getName(e)),'DESCRIPTION:'+icsText(details),'LOCATION:'+icsText(zoom||'Онлайн'));
  if(zoom)lines.push('URL:'+zoom);
  lines.push('END:VEVENT','END:VCALENDAR');
  return lines.map(fold).join('\r\n')+'\r\n';
}
