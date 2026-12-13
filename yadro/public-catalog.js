const PUBLIC_LIMIT = 3;
const EVENT_ID = /^[A-Za-z0-9_-]{1,36}$/;
const CABINET_URL = 'https://cmo-razbory.oxion-ezhkov.workers.dev/app';
const moscow = { timeZone:'Europe/Moscow' };
const dayFormat = new Intl.DateTimeFormat('ru-RU',{ ...moscow, day:'numeric', month:'long' });
const timeFormat = new Intl.DateTimeFormat('ru-RU',{ ...moscow, hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
const yearFormat = new Intl.DateTimeFormat('en',{ ...moscow, year:'numeric' });
const escape = text => String(text).replace(/[&<>"']/g,char=>({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const line = value => typeof value==='string'?value.trim().replace(/\s+/gu,' ').slice(0,250):'';

export function isPublicEvent(event,now=Date.now()) {
  return typeof event?.id==='string' && EVENT_ID.test(event.id) && Boolean(line(event.title)) &&
    typeof event.date==='string' && Date.parse(event.date)>now &&
    event.published!==false && !event.draft && !event.test && !event.demo && !event.cancelled;
}

export function snapshotPublicEvents(events,now=Date.now()) {
  return events.filter(event=>isPublicEvent(event,now))
    .sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||a.id.localeCompare(b.id,'en'))
    .slice(0,PUBLIC_LIMIT)
    .map(event=>({ id:event.id, title:line(event.title), date:new Date(event.date).toISOString(), speaker:line(event.speaker) }));
}

function dates(snapshot) {
  const entries=snapshot.map(event=>{
    const date=new Date(event.date);
    return { day:dayFormat.format(date), year:yearFormat.format(date), time:timeFormat.format(date) };
  });
  return entries.map((entry,index)=>{
    const sameDay=entries.filter(other=>other.day===entry.day&&other.year===entry.year);
    const sameTime=sameDay.filter(other=>other.time===entry.time);
    const differentYear=entries.some(other=>other.day===entry.day&&other.year!==entry.year);
    const day=entry.day+(differentYear?' '+entry.year:'');
    const suffix=sameTime.length>1?' ('+(entries.slice(0,index+1).filter(other=>other.day===entry.day&&other.year===entry.year&&other.time===entry.time).length)+')':'';
    const detailed=day+', '+entry.time+' МСК'+suffix;
    return { label:sameDay.length>1?detailed:day, detailed };
  });
}

export function publicCatalogScreen(snapshot,cabinetUrl=CABINET_URL,{ choose=false }={}) {
  const timing=dates(snapshot);
  const list=snapshot.map((event,index)=>[
    timing[index].detailed,
    '<b>'+escape(event.title)+'</b>',
    event.speaker?'Ведёт '+escape(event.speaker):'',
  ].filter(Boolean).join('\n'));
  const buttons=choose
    ? snapshot.map((event,index)=>({ label:timing[index].label, action:'yadro_pick_'+event.id }))
    : snapshot.length?[{ label:'Хочу записаться', action:'yadro_choose' }]:[];
  if(list.length)list.push(choose?'На какую встречу хочешь записаться?':'Хочешь записаться на одну из встреч?');
  return {
    title:'Ближайшие встречи CMO Ядра',
    text:list.length?list.join('\n\n'):'Новые даты появятся в афише.',
    buttons:[...buttons,{ label:'Личный кабинет', action:'cabinet', url:cabinetUrl }],
  };
}
