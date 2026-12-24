import test from 'node:test';
import assert from 'node:assert/strict';
import {advance,beginForm,change,newFlow,openEvent,screens} from './funnel.js';

const events=['first','second'].map((id,i)=>({id,title:'Workshop '+i,date:'2027-01-0'+(i+1)+'T09:00:00Z',description:'Example',speaker:'Presenter',zoom:'https://example.com/room'}));
const links={payment:'https://example.com/checkout',contact:'https://example.com/contact'};
test('text questions, one confirmed event card, guest attendance and resident access',()=>{
  const f=newFlow();openEvent(f,'first',events);beginForm(f,events[0]);
  assert.equal(screens(f,events,links).length,2);
  for(const answer of ['Project','Issue','Help'])change(f,'text',answer,events);
  const [confirmed]=screens(f,events,links,'https://example.com/calendar.ics');
  assert.equal(f.bookings.first,'registered');assert.equal(f.guestUsed,false);
  assert.match(confirmed.text,/Google Календарь/);assert.match(confirmed.text,/Apple Календарь/);
  assert.equal(advance(f,'five','first',events),true);
  const [reminder]=screens(f,events,links);assert.equal(reminder.image,undefined);assert.deepEqual(reminder.buttons,[]);
  advance(f,'after','first',events);assert.equal(f.guestUsed,false);
  advance(f,'attended','first',events);assert.equal(f.guestUsed,true);
  openEvent(f,'second',events);beginForm(f,events[1]);assert.equal(f.step,'restricted');
  f.member=true;beginForm(f,events[1]);change(f,'confirm_profile',null,events);assert.equal(f.bookings.second,'registered');
});

test('community card links directly to the landing page before checkout',()=>{
  const [card]=screens({...newFlow(),step:'about'},events,links);
  assert.deepEqual(card.buttons[0],{label:'Подробнее о CMO Ядре',url:'https://cmo.pro/community'});
  assert.equal(card.buttons[1].action,'offer');
  assert.equal(card.buttons[2].url,links.contact);
  assert.equal(card.buttons[3].label,'Личный кабинет');
});

test('invitations keep line breaks, calendar and a separate bold question',()=>{
  const event={...events[0],description:'Первая строка\n\n• Один\n• Два',bio:'Спикер & команда'};
  for(const step of ['event','announce']){
    const [card]=screens({step,eventId:event.id},[event],links);
    assert.ok(card.text.startsWith(event.description+'\n\nСпикер &amp; команда\n\n🗓 '));
    assert.ok(card.text.endsWith('МСК\n\n<b>Сможешь прийти?</b>'));
  }
});
