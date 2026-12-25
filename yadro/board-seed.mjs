import {reminderText} from './form-followups.mjs';
import {newFlow,screens,dateText} from './owner-preview/funnel.js';
import {publicCatalogScreen} from './public-catalog.js';
import pictures from './owner-preview/pictures.json' with {type:'json'};

const ids=['projects-dec12','edtech-analytics-dec15','traffic-kireels-dec18','assistant-dec20'];
const bot='https://t.me/cmo_razbory_bot?start=yadro_';
const photo=value=>value?.startsWith('/official-media/') && pictures[value.split('/').pop()] ?
  'data:image/jpeg;base64,'+pictures[value.split('/').pop()] : value||'';
const plain=s=>s.replace(/<\/?b>/g,'').replace(/<a [^>]+>(.*?)<\/a>/g,'$1').replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
export async function seed(db,links){
 const {results}=await db.prepare("SELECT json_remove(payload,'$.zoom','$.recordingUrl') AS data FROM crm_events WHERE id IN (?,?,?,?) ORDER BY json_extract(payload,'$.date')").bind(...ids).all();
 const events=results.map(r=>JSON.parse(r.data)).filter(e=>e.published!==false&&!e.draft&&!e.test&&!e.demo);
 if(!events.length)throw Error('Missing examples');
 const example=events.at(-1), images={}, cards=[];
 const profile={project:'B2B-сервис для отделов продаж',issue:'Мало сделок после демо',help:'Разобрать воронку с практиком'};
 const screen=(step,extra={},e=example)=>screens({...newFlow(),step,eventId:e.id,...extra},events,links).at(-1);
 const paths={check:'check',guest:'intro',join:'about',about:'about',offer:'checkout',calendar:'catalog',yadro_choose:'choose',decline:'skipped',restart_form:'intro',cancel_form:'gate',confirm_profile:'confirmed',existing:'confirmed',cabinet:'https://cmo-razbory.oxion-ezhkov.workers.dev/app'};
 function add(col,id,label,card,note='',next=[],img='core'){
  if(card.image)images[img]=photo(card.image);
  cards.push({col,id,label,title:card.title||'',text:plain(card.text),image:card.image?img:'',note,next,
   buttons:(card.buttons||[]).map(({label,action='',url})=>({label,to:url||paths[action]||(action.startsWith('cancel:')?'cancelled':action.replace('yadro_pick_',''))}))});
 }
 const msg=text=>({text});
 const snapshot=events.slice(-3);
 add(0,'catalog','Общая ссылка',publicCatalogScreen(snapshot),bot+'events\nТри ближайшие встречи. Здесь и далее показаны декабрьские примеры.');
 add(0,'choose','Выбор даты',publicCatalogScreen(snapshot,undefined,{choose:true}),'Бот меняет вопрос и кнопки в том же сообщении.');
 add(0,'empty','Нет будущих дат',publicCatalogScreen([]));
 for(const e of [...events].reverse())add(1,e.id,'Ссылка из поста',screen('event',{},e),bot+'event_'+e.id,[],e.id);
 add(2,'check','Проверка доступа',msg('Проверяю, есть ли у тебя доступ к встречам…'),'Примерно через секунду сообщение исчезает. Участник Ядра проходит без анкеты.',['gate','memberOK','restricted','existing','waitlist']);
 add(2,'gate','Первый визит',screen('gate'),'Гость может сразу перейти к покупке. При выборе гостевого визита бот проверяет сохранённые ответы.',['partial','two','profile_review']);
 add(2,'existing','Есть другая гостевая запись',screen('existing'),'Проверяется при попытке записаться гостем. Две бесплатные встречи одновременно недоступны.',['waitlist']);
 add(2,'restricted','Уже был гостем',screen('restricted'),'Учитывается подтверждённое посещение, включая прежние встречи.');
 add(3,'intro','Новая анкета',msg('Чтобы записаться на встречу, ответь на три вопроса.'),'Вопросы и ответы остаются в переписке. Можно писать или записывать голосовые.',['project']);
 const fields=['project','issue','help'];
 fields.forEach((key,i)=>add(3,key,'Ответ '+(i+1)+' из 3',screen(key,{questionCount:3,profile:Object.fromEntries(Object.entries(profile).slice(0,i))}), 'Пример ответа · '+profile[key],i===2?['confirmed','waitlist']:[fields[i+1]]));
 const partial={...profile,issue:''};
 const [summary,question]=screens({...newFlow(),step:'issue',profile:partial,questionCount:1,introPending:true},events,links);
 for(const [sent,done,to] of [[0,1,'issue'],[1,2,'help'],[0,3,'profile_review']]){
  const text=reminderText({sent,done,total:3,kind:'event'},example.title).split('\n\n');
  add(3,'follow'+done,done===3?'Ждём подтверждения':sent?'Повтор через сутки':'Пауза 2 часа',
   {title:plain(text.shift()),text:text.join('\n\n'),buttons:[{label:done===3?'Проверить ответы':'Продолжить анкету',url:to}]},
   'Пример прогресса. Не более двух напоминаний за анкету, с 09:00 до 21:00 МСК.');
 }
 add(4,'partial','Часть полей заполнена',summary,'Бот берёт известные данные из анкеты. Пример с двумя ответами.',['missing']);
 add(4,'missing','Только недостающий ответ',question,'Если пропущены два поля, бот задаст два вопроса.',['confirmed','waitlist']);
 const [two,first]=screens({...newFlow(),step:'issue',profile:{...partial,help:''},questionCount:2,introPending:true},events,links);
 add(4,'two','Одно поле заполнено',two,'Пример с сохранённым проектом.',['twoFirst']);
 add(4,'twoFirst','Уточнение 1 из 2',first,'',['twoLast']);
 add(4,'twoLast','Уточнение 2 из 2',screen('help',{profile:{...profile,help:''},questionCount:2}),'',['confirmed','waitlist']);
 add(4,'profile_review','Все ответы сохранены',screen('profile_review',{profile}),'Можно подтвердить, написать новый запрос или начать с нуля. Отмена вернёт прежние ответы.',['confirmed','waitlist']);
 add(4,'voice','Ошибка распознавания',msg('Не удалось распознать голосовое. Напиши текстом или запиши ещё раз.'),'Бот ждёт ответ на тот же вопрос.');
 const room='Zoom · Google Календарь · Apple Календарь';
 for(const [id,kind] of [['confirmed','guest'],['memberOK','member']]){
  const c=screen('confirmed',{bookingTypes:{[example.id]:kind}});
  c.text=c.text.trimEnd()+'\n'+room;
  add(5,id,kind==='guest'?'Запись гостя':'Запись участника',c,'Три ссылки в тексте. Zoom выдаётся только зарегистрированным.',['morning','five','after'],example.id);
 }
 add(5,'waitlist','Нет мест',screen('waitlist'),'До подтверждения напоминания не отправляются.');
 add(5,'cancelled','Отмена записи',screen('cancelled'),'Гостевое посещение сохраняется.');
 const morning=screen('morning');
 morning.text=morning.text.replace(/\s+Если планы/,'\n'+room+'\n\nЕсли планы');
 add(6,'morning','09:00 МСК · день встречи',morning,'Обложка та же, что в подтверждении.',['five'],example.id);
 add(6,'five','За 5 минут', {...screen('five'),text:example.title+'\n[Прямая ссылка Zoom]'},'Текст без кнопок и картинки. Если Zoom ещё нет, бот предложит уточнить ссылку у организатора.',['after','unknown']);
 add(6,'past','Отмена после старта',{title:'Встреча уже началась',text:'Запись на прошедшую встречу сохраняется. Организатор отметит, кто присутствовал.',buttons:[{label:'Ближайшие встречи',action:'calendar'},{label:'О CMO Ядре',action:'about'}]});
 add(6,'unavailable','Закрытая запись',{title:'Запись на эту встречу закрыта',text:'Посмотри ближайшие встречи CMO Ядра.',buttons:[{label:'Посмотреть встречи',action:'calendar'},{label:'Личный кабинет',action:'cabinet'}]});
 const after=screen('after');
 add(7,'after','+90 минут · был на встрече',after,'После отметки «Был» следующая гостевая запись закрыта. В сообщении до трёх будущих встреч.',['restricted']);
 add(7,'unknown','+90 минут · нет отметки',{...after,title:'Встреча завершилась'},'Уходит, если статус по-прежнему «Записан».');
 const dates=snapshot.map(e=>e.title+'\n'+(e.speaker?'Встречу проведёт '+e.speaker+'\n':'')+dateText(e)).join('\n\n');
 if(dates&&after.text.includes('Следующие даты появятся в афише.'))add(7,'withDates','Вариант с тремя датами',{...after,text:after.text.replace('Следующие даты появятся в афише.',dates)},'Пример для встречи 12 декабря, когда в афише были ещё три даты.');
 add(7,'missed','Не пришёл',screen('missed'),'Тестовый экран. В рабочей воронке отметка «Не был» сохраняет гостевое посещение, автоматической отправки этого текста нет.');
 add(8,'about','Презентация Ядра',screen('about'),'Сюда ведут оба варианта вступления. '+(links.video?'Карточку сопровождает видеокружок.':'Видеокружок не настроен.'));
 add(8,'checkout','Предложение и оплата',screen('checkout'),'При выдаче ссылки бот отдельно уведомляет Олега. Оплата проходит на внешней странице.',['notify','member']);
 add(8,'notify','Личное сообщение Олегу',msg('Отправлена ссылка на вступление в CMO Ядро: [Имя Фамилия @username] (Telegram ID [ID]).'),'Это уведомление о выдаче ссылки, не о факте оплаты.');
 add(8,'member','Доступ уже есть',screen('member'),'При повторной проверке перед оплатой. Участие подтверждается в базе Ядра.',['memberOK']);
 add(9,'announce','Тест · повторный анонс',screen('announce'),'Вариант из тестового режима. Самостоятельной массовой рассылки нет.',[],example.id);
 add(9,'skipped','Тест · отказ от анонса',screen('skipped'));
 add(9,'stale','Старая кнопка',msg('Открой последнюю карточку или снова перейди по ссылке на встречу.'),'Всплывающее уведомление Telegram.');
 add(9,'race','Запись изменилась',msg('Данные записи изменились. Открой актуальную афишу: /start yadro_events'),'При одновременных изменениях.',['catalog']);
 return {cards,images};
}
