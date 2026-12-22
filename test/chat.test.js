import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backstage-chat-'));
process.env.DATA_DIR = dir;
const store = await import('../server/store.js');
const chat = await import('../server/chat.js');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const reset = () => store.update((db) => { db.chat = []; db.chatClearedAt = 0; db.settings.chat = { enabled: true, key: 'k-123', stations: ['FOH', 'Cameras', 'ProPresenter'] }; });

test('sends a message with where the service is, and screens see it newest first', () => {
  reset();
  const t = Date.now();
  const a = chat.send({ from: 'FOH', text: 'Pastor is going long' }, { planId: 'P', planTimeId: 'T9', item: 'Sermon' }, t);
  const b = chat.send({ from: 'Cameras', to: 'FOH', text: 'Standby', cue: true }, {}, t + 1000);
  assert.equal(a.message.to, 'all');
  assert.equal(a.message.item, 'Sermon');
  assert.equal(b.message.cue, true);
  const s = chat.getState(t + 2000);
  assert.deepEqual(s.messages.map((m) => m.text), ['Standby', 'Pastor is going long']);
  assert.deepEqual(s.stations, ['FOH', 'Cameras', 'ProPresenter', 'Director']); // the phone app's station is always one
  assert.equal(JSON.stringify(s).includes('k-123'), false); // the key never goes to screens
  assert.deepEqual(chat.forPlan('P').map((m) => m.text), ['Pastor is going long']);
});

test('refuses unknown stations, sending to yourself, empty or overlong text, and when turned off', () => {
  reset();
  assert.equal(chat.send({ from: 'Nobody', text: 'hi' }).status, 400);
  assert.equal(chat.send({ from: 'FOH', to: 'Lobby', text: 'hi' }).status, 400);
  assert.equal(chat.send({ from: 'FOH', to: 'FOH', text: 'hi' }).status, 400);
  assert.equal(chat.send({ from: 'FOH', text: '   ' }).status, 400);
  assert.equal(chat.send({ from: 'FOH', text: 'x'.repeat(500) }).message.text.length, chat.MAX_TEXT);
  assert.equal(chat.send({ from: 'FOH', text: 'line\nbreak\u0007' }).message.text, 'line break');
  store.update((db) => { db.settings.chat.enabled = false; });
  assert.equal(chat.send({ from: 'FOH', text: 'hi' }).status, 403);
});

test('"Got it" records each station once, never the sender', () => {
  reset();
  const { message } = chat.send({ from: 'FOH', text: 'Ready?' });
  chat.ack(message.id, 'Cameras', 5);
  chat.ack(message.id, 'Cameras', 9);
  chat.ack(message.id, 'FOH', 9);
  assert.deepEqual(chat.forPlan(null)[0].acks, { Cameras: 5 });
  assert.equal(chat.ack('nope', 'Cameras').status, 404);
});

test('screens show the last 12 hours, and Clear empties them while History keeps the messages', () => {
  reset();
  const t = Date.now();
  chat.send({ from: 'FOH', text: 'old' }, { planId: 'P' }, t - 13 * 3600_000);
  chat.send({ from: 'FOH', text: 'new' }, { planId: 'P' }, t - 1000);
  assert.deepEqual(chat.getState(t).messages.map((m) => m.text), ['new']);
  chat.clearScreens(t);
  assert.equal(chat.getState(t + 1).messages.length, 0);
  assert.equal(chat.forPlan('P').length, 2);
});

test('the chat key is checked exactly', () => {
  reset();
  assert.equal(chat.checkKey('k-123'), true);
  assert.equal(chat.checkKey('k-12'), false);
  assert.equal(chat.checkKey(undefined), false);
  store.update((db) => { db.settings.chat.key = ''; });
  assert.equal(chat.checkKey(''), false);
});

test('@station at the start says who a message is for', () => {
  reset();
  store.update((db) => { db.settings.chat.stations = ['FOH', 'Cameras', 'Stage', 'Stage Left']; });
  const p = (t) => chat.parseMention(t, ['FOH', 'Cameras', 'Stage', 'Stage Left']);
  assert.deepEqual(p('@FOH drums up?'), { to: 'FOH', text: 'drums up?' });
  assert.deepEqual(p('@foh: drums up?'), { to: 'FOH', text: 'drums up?' });
  assert.deepEqual(p('@Stage Left mic 4'), { to: 'Stage Left', text: 'mic 4' });
  assert.deepEqual(p('@Stage mic 4'), { to: 'Stage', text: 'mic 4' });
  assert.deepEqual(p('@everyone wrap it up'), { to: 'all', text: 'wrap it up' });
  assert.deepEqual(p('@FOHx hi'), { to: null, text: '@FOHx hi' });
  assert.deepEqual(p('no mention @FOH'), { to: null, text: 'no mention @FOH' });

  const a = chat.send({ from: 'Cameras', text: '@FOH can we get the drum mic up?' });
  assert.equal(a.message.to, 'FOH');
  assert.equal(a.message.text, 'can we get the drum mic up?');
  assert.equal(chat.send({ from: 'Cameras', text: '@all ready' }).message.to, 'all');
  assert.equal(chat.send({ from: 'Cameras', text: 'plain' }).message.to, 'all');
  // An explicit "to" wins; a mention of a station that doesn't exist is refused with the choices.
  assert.equal(chat.send({ from: 'Cameras', to: 'Stage', text: '@FOH hi' }).message.text, '@FOH hi');
  const bad = chat.send({ from: 'Cameras', text: '@Lobby hi' });
  assert.equal(bad.status, 400);
  assert.match(bad.error, /Lobby.*@everyone, @FOH, @Stage, @Stage Left/);
  assert.equal(chat.send({ from: 'Cameras', text: '@Cameras hi' }).status, 400); // not to yourself
  assert.equal(chat.send({ from: 'Cameras', text: '@FOH' }).status, 400); // nothing to say
  assert.equal('cues' in chat.getState(), false);
});

test('the phone app sends as its own station, which anyone can @', () => {
  reset();
  const t = Date.now();
  const a = chat.send({ from: 'Cameras', text: '@director cam 3 battery low' }, {}, t);
  assert.equal(a.message.to, 'Director');
  assert.equal(chat.send({ from: 'Director', text: 'thanks' }, {}, t + 1).message.from, 'Director');
  // Renamed: the new name replaces Director; a name already in the list isn't added twice.
  store.update((db) => { db.settings.phone = { station: 'Producer' }; });
  assert.deepEqual(chat.stations(), ['FOH', 'Cameras', 'ProPresenter', 'Producer']);
  store.update((db) => { db.settings.phone = { station: 'foh' }; });
  assert.deepEqual(chat.stations(), ['FOH', 'Cameras', 'ProPresenter']);
  store.update((db) => { db.settings.phone = { station: '' }; });
  assert.deepEqual(chat.stations(), ['FOH', 'Cameras', 'ProPresenter']);
  store.update((db) => { db.settings.phone = { station: 'Director' }; });
});
