import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The store reads DATA_DIR when it loads, so point it at a scratch folder first.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backstage-levels-'));
process.env.DATA_DIR = dir;
const store = await import('../server/store.js');
const levels = await import('../server/servicelevels.js');
const { historyDetail, historyCsv } = await import('../server/history.js');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const start = Date.parse('2026-11-29T14:00:00Z');
const plan = {
  plan: { id: 'P', dates: 'November 29, 2026', serviceTypeName: 'Sunday Morning', sortDate: '2026-11-29T14:00:00Z',
    times: [{ id: 'T9', type: 'service', startsAt: '2026-11-29T14:00:00Z', endsAt: '2026-11-29T15:30:00Z' }] },
  items: [
    { id: 'hw', title: 'Worship', type: 'header', position: 'during', sequence: 0 },
    { id: 's1', title: 'Song A', type: 'song', length: 300, position: 'during', sequence: 1 },
    { id: 's2', title: 'Song B', type: 'song', length: 300, position: 'during', sequence: 2 },
    { id: 'hm', title: 'Message', type: 'header', position: 'during', sequence: 3 },
    { id: 'm', title: 'Sermon', type: 'item', length: 1800, position: 'during', sequence: 4 },
    { id: 'he', title: 'Empty heading', type: 'header', position: 'during', sequence: 5 },
  ],
};

test('per-item tallies follow the live item, and sections combine their items by energy', () => {
  store.update((db) => { db.lastPlan = plan; db.liveCurrent = null; });
  const meter = { connected: true, spl: 0, warn: 92, alarm: 96, curve: 'A', label: 'Open Sound Meter' };
  const run = (itemId, spl, secs, t0) => {
    store.get().liveCurrent = itemId ? { planId: 'P', planTimeId: 'T9', itemId, startedAt: t0 } : null;
    meter.spl = spl;
    for (let i = 0; i < secs; i++) levels.sample(() => meter, t0 + i * 1000);
    return t0 + secs * 1000;
  };
  let t = start;
  t = run(null, 70, 30, t); // service time, nothing live in ProPresenter: whole service only
  t = run('s1', 90, 120, t);
  t = run('s2', 100, 120, t);
  t = run('m', 75, 300, t);
  levels.flush(t);

  const rec = store.get().live.P.T9;
  assert.equal(rec.sound.seconds, 570);
  assert.deepEqual(Object.keys(rec.soundItems).sort(), ['m', 's1', 's2']);
  assert.equal(rec.soundItems.s1.seconds, 120);

  const d = historyDetail(store.get(), 'P', 'America/New_York');
  const by = Object.fromEntries(d.items.map((i) => [i.id, i]));
  assert.equal(by.s1.sound.T9.leq, 90);
  assert.equal(by.s2.sound.T9.leq, 100);
  assert.equal(by.m.sound.T9.leq, 75);
  // Worship = equal time at 90 and 100 dB: the energy average is 97.4, not 95.
  assert.equal(by.hw.section.sound.T9.leq, 97.4);
  assert.equal(by.hw.section.sound.T9.peak, 100);
  assert.equal(by.hw.section.sound.T9.seconds, 240);
  assert.equal(by.hm.section.sound.T9.leq, 75);
  assert.equal(by.he.section.items, 0);
  assert.equal(by.he.section.sound.T9, null);

  const csv = historyCsv(store.get(), 'America/New_York').split('\r\n');
  assert.ok(csv.some((r) => r.includes('SECTION: Worship') && r.endsWith(',97.4,100')));
  assert.ok(csv.some((r) => r.includes(',Song B,') && r.endsWith(',100,100')));
});

test('an item live for under 10 seconds gets no average', () => {
  assert.equal(levels.itemSoundSummary({ seconds: 9, energy: 9e9, peak: 90 }), null);
  assert.equal(levels.itemSoundSummary({ seconds: 10, energy: 10e9, peak: 90 }).leq, 90);
  assert.equal(levels.sumTallies([null, { seconds: 0, energy: 0, peak: null }]), null);
});
