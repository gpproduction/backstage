import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'store-test-'));
const store = await import('../server/store.js');

test('Front of House: the Now card is turned on once for a saved tool list', () => {
  const m = store.migrate({ settings: { sound: { tools: ['level', 'order'] } } });
  assert.deepEqual(m.settings.sound.tools, ['now', 'next', 'level', 'order']);
  assert.equal(m.settings.sound.nowCardAdded, true);
});

test('Front of House: unticking the Now card later sticks', () => {
  const m = store.migrate({ settings: { sound: { tools: ['level', 'order'], nowCardAdded: true, nextCardAdded: true } } });
  assert.deepEqual(m.settings.sound.tools, ['level', 'order']);
});

test('Front of House: a new install shows the Now card', () => {
  const m = store.migrate({});
  assert.ok(m.settings.sound.tools.includes('now'));
});

test('Front of House: Now and Next split into two cards, and whoever had Now keeps both', () => {
  const m = store.migrate({ settings: { sound: { tools: ['now', 'level'], nowCardAdded: true } } });
  assert.deepEqual(m.settings.sound.tools, ['now', 'next', 'level']);
  const off = store.migrate({ settings: { sound: { tools: ['level'], nowCardAdded: true } } });
  assert.deepEqual(off.settings.sound.tools, ['level']); // Now was off: Next stays off too
  const later = store.migrate({ settings: { sound: { tools: ['now', 'level'], nowCardAdded: true, nextCardAdded: true } } });
  assert.deepEqual(later.settings.sound.tools, ['now', 'level']); // unticking Next later sticks
});

test('Front of House: the sidebar has its default screens and no links', () => {
  const m = store.migrate({ settings: { sound: { tools: ['level'] } } });
  assert.deepEqual(m.settings.sound.sidebar, { screens: ['backstage', 'chat', 'monitor', 'admin'], links: [] });
  assert.equal(m.settings.sound.layout, undefined);
});
