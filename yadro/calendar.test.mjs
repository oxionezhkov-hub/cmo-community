import test from 'node:test';
import assert from 'node:assert/strict';
import {googleCalendarURL,buildICS} from './flow.js';

const event={
  id:'workshop',date:'2026-12-20T12:15:00+03:00',durationMinutes:60,
  title:'Как создать ИИ-помощника руководителя',speaker:'Илья Чумаченков',
  description:'Разберём [кейс](https://example.org/case) https://t.me/channel',
  zoom:'https://us06web.zoom.us/j/83727133278?pwd='+'a'.repeat(45)+'&key=b%2Bc'
};
test('Google and Apple use the direct meeting link and omit promotional links',()=>{
  const params=new URL(googleCalendarURL(event)).searchParams;
  assert.equal(params.get('location'),event.zoom);
  assert.equal(params.get('dates'),'20261220T091500Z/20261220T101500Z');
  assert.equal(params.get('details'),'Разберём кейс\nСпикер — Илья Чумаченков');
  const ics=buildICS(event).replace(/\r\n /g,'');
  assert.ok(ics.includes('LOCATION:'+event.zoom+'\r\n'));
  assert.ok(ics.includes('URL:'+event.zoom+'\r\n'));
  assert.doesNotMatch(ics,/afisha|example.org|t\.me\//);
});
test('Missing or invalid Zoom never injects a calendar URL',()=>{
  for(const zoom of ['', 'javascript:alert(1)', 'bad\r\nURL:https://example.org']){
    const e={...event,zoom};
    assert.equal(new URL(googleCalendarURL(e)).searchParams.get('location'),'Онлайн');
    assert.doesNotMatch(buildICS(e),/URL:|afisha/);
  }
});
