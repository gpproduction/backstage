import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'store-test-'));
const store = await import('../server/store.js');

test('Front of House: the Now card is turned on once for a saved tool list', () => {
  const m = store.migrate({ settings: { sound: { tools: ['level', 'order'] } } });
  assert.deepEqual(m.settings.sound.tools, ['now', 'level', 'order']);
  assert.equal(m.settings.sound.nowCardAdded, true);
});

test('Front of House: unticking the Now card later sticks', () => {
  const m = store.migrate({ settings: { sound: { tools: ['level', 'order'], nowCardAdded: true } } });
  assert.deepEqual(m.settings.sound.tools, ['level', 'order']);
});

test('Front of House: a new install shows the Now card', () => {
  const m = store.migrate({});
  assert.ok(m.settings.sound.tools.includes('now'));
});
