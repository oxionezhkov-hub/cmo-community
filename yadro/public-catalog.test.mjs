import assert from 'node:assert/strict';
import test from 'node:test';
import { isPublicEvent, publicCatalogScreen, snapshotPublicEvents } from './public-catalog.js';

const now = Date.parse('2026-12-13T10:00:00Z');
const event = (id,date,extra={}) => ({ id, date, title:'Встреча '+id, speaker:'Олег', ...extra });

test('the snapshot contains only the next three published meetings and their public fields',()=>{
  const events=[
    event('four','2026-12-25T10:00:00Z'),
    event('three','2026-12-20T10:00:00Z'),
    event('one','2026-12-14T10:00:00Z',{zoom:'private link',bio:'private bio'}),
    event('two','2026-12-16T10:00:00Z'),
    event('draft','2026-12-14T11:00:00Z',{published:false}),
    event('test','2026-12-13T11:00:00Z',{test:true}),
    event('old','2026-12-13T10:00:00Z'),
    event('unparsable','tomorrow'),
    event('invalid id','2026-12-13T11:00:00Z'),
  ];
  const result=snapshotPublicEvents(events,now);
  assert.deepEqual(result.map(event=>event.id),['one','two','three']);
  assert.deepEqual(result[0],{id:'one',title:'Встреча one',date:'2026-12-14T10:00:00.000Z',speaker:'Олег'});
  assert.equal(events[0].id,'four');
  assert.equal(isPublicEvent(events[2],now),true);
  assert.equal(isPublicEvent(events[4],now),false);
});

test('the same snapshot is rendered before and after choice, with dates as the option labels',()=>{
  const original=[event('one','2026-12-13T21:15:00Z',{title:'B2B <report>',speaker:'Олег & Илья'}),event('two','2026-12-15T11:00:00Z')];
  const snapshot=snapshotPublicEvents(original,now);
  const initial=publicCatalogScreen(snapshot);
  original[0].title='Название изменилось';
  original.unshift(event('new','2026-12-13T11:00:00Z'));
  const choose=publicCatalogScreen(JSON.parse(JSON.stringify(snapshot)),undefined,{choose:true});
  assert.equal(initial.title,choose.title);
  assert(initial.text.endsWith('\n\nХочешь записаться на одну из встреч?'));
  assert.equal(choose.text,initial.text.replace('Хочешь записаться на одну из встреч?','На какую встречу хочешь записаться?'));
  assert.match(choose.text,/14 декабря, 00:15 МСК/);
  assert.match(choose.text,/B2B &lt;report&gt;/);
  assert.match(choose.text,/Олег &amp; Илья/);
  assert.deepEqual(initial.buttons.map(button=>button.action),['yadro_choose','cabinet']);
  assert.equal(initial.buttons[0].label,'Хочу записаться');
  assert.deepEqual(choose.buttons.slice(0,-1),[
    {label:'14 декабря',action:'yadro_pick_one'},
    {label:'15 декабря',action:'yadro_pick_two'},
  ]);
  assert.equal(new URL(choose.buttons.at(-1).url).pathname,'/app');
});

test('same-day and same-minute meetings have distinct date labels in Moscow time',()=>{
  const snapshot=snapshotPublicEvents([
    event('a','2026-12-18T21:00:30Z'),
    event('b','2026-12-19T13:00:00Z'),
    event('c','2026-12-18T21:00:00Z'),
  ],now);
  const {text,buttons}=publicCatalogScreen(snapshot,undefined,{choose:true});
  assert.deepEqual(buttons.slice(0,-1),[
    {label:'19 декабря, 00:00 МСК (1)',action:'yadro_pick_c'},
    {label:'19 декабря, 00:00 МСК (2)',action:'yadro_pick_a'},
    {label:'19 декабря, 16:00 МСК',action:'yadro_pick_b'},
  ]);
  for(const button of buttons.slice(0,-1))assert(text.includes(button.label));
});

test('equal day and month in separate years also get distinct date labels',()=>{
  const snapshot=snapshotPublicEvents([
    event('one','2026-12-20T09:00:00Z'),
    event('two','2027-12-20T09:00:00Z'),
  ],now);
  const view=publicCatalogScreen(snapshot,undefined,{choose:true});
  assert.deepEqual(view.buttons.slice(0,-1).map(button=>button.label),['20 декабря 2026','20 декабря 2027']);
});

test('an empty agenda retains the cabinet and does not offer a nonexistent meeting',()=>{
  for(const choose of [false,true]){
    const view=publicCatalogScreen([],undefined,{choose});
    assert.match(view.text,/Новые даты/);
    assert.deepEqual(view.buttons.map(button=>button.action),['cabinet']);
  }
});
