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

const reset = () => store.update((db) => { db.chat = []; db.chatClearedAt = 0; db.settings.chat = { enabled: true, key: 'k-123', stations: ['FOH', 'Cameras', 'ProPresenter'], cues: ['Standby'] }; });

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
  assert.deepEqual(s.stations, ['FOH', 'Cameras', 'ProPresenter']);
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
