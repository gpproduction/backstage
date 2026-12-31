import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyList, historyDetail, historyTrends, historyCsv, serviceActual } from '../server/history.js';

const snap = (planId, date, sermonLen = 2100) => ({
  planId, serviceTypeName: 'Sunday Morning', seriesTitle: 'Series', dates: date, sortDate: `${date}T14:00:00Z`,
  times: [
    { id: `${planId}-reh`, type: 'rehearsal', startsAt: `${date}T12:45:00Z` },
    { id: `${planId}-9`, type: 'service', startsAt: `${date}T14:00:00Z` },
    { id: `${planId}-11`, type: 'service', startsAt: `${date}T16:00:00Z` },
  ],
  items: [
    { id: 'h', title: 'Worship', type: 'header', length: 0, position: 'during' },
    { id: 's1', title: 'Song A', type: 'song', length: 300, position: 'during' },
    { id: 'w', title: 'Welcome', type: 'item', length: 120, position: 'during' },
    { id: 'm', title: 'Message', type: 'item', length: sermonLen, position: 'during' },
    { id: 'c', title: 'Countdown', type: 'media', length: 300, position: 'pre' },
  ],
});
const db = {
  history: { A: snap('A', '2026-11-15'), B: snap('B', '2026-11-22') },
  live: {
    A: { 'A-9': { items: { s1: 310, w: 200, m: 2400 } }, test: { items: { s1: 5 } } },
    B: { 'B-9': { items: { s1: 290, w: 150, m: 2300, gone: 60 } }, 'B-11': { items: { w: 100, m: 2000 } } },
  },
};
const NY = 'America/New_York';

test('lists recorded plans newest first with per-service totals (test times excluded)', () => {
  const list = historyList(db, NY);
  assert.deepEqual(list.map((p) => p.planId), ['B', 'A']);
  assert.deepEqual(list[0].services.map((s) => s.label), ['9:00 AM', '11:00 AM']);
  const a9 = list[1].services[0];
  assert.equal(a9.planned, 300 + 120 + 2100); // "during" items only, headers excluded
  assert.equal(a9.actual, 310 + 200 + 2400);
  assert.equal(a9.delta, 2910 - 2520);
  assert.equal(list[1].services.length, 1); // "test" bucket not listed
});

test('detail shows per-item planned vs actual, including items no longer in the plan', () => {
  const d = historyDetail(db, 'B', NY);
  const m = d.items.find((i) => i.id === 'm');
  assert.deepEqual(m.actual, { 'B-9': 2300, 'B-11': 2000 });
  assert.ok(d.items.some((i) => i.title === '(item no longer in plan)' && i.actual['B-9'] === 60));
});

test('trends average recurring non-song items across weeks', () => {
  const t = historyTrends(db, NY);
  assert.equal(t.weeks, 2);
  const msg = t.items.find((i) => i.title === 'Message');
  assert.equal(msg.weeks, 2);
  assert.equal(msg.services, 3);
  assert.equal(msg.avgActual, Math.round((2400 + 2300 + 2000) / 3));
  assert.ok(!t.items.some((i) => i.title === 'Song A')); // songs excluded
  assert.equal(t.items[0].title, 'Message'); // most over first
  // Per-week grid: oldest week first, one value per week, lined up with the columns.
  assert.deepEqual(t.columns.map((c) => c.planId), historyList(db, NY).filter((p) => p.hasSnapshot).slice(0, 8).reverse().map((p) => p.planId));
  assert.deepEqual(t.columns.map((c) => c.planId), ['A', 'B']);
  assert.deepEqual(msg.byWeek, [2400 - 2100, (2300 + 2000) / 2 - 2100]); // A: one service; B: average of two
  assert.deepEqual(t.items.find((i) => i.title === 'Welcome').byWeek, [200 - 120, (150 + 100) / 2 - 120]);
  assert.deepEqual(msg.plannedByWeek, [2100, 2100]);
});

test('CSV has a header, item rows and totals; quotes commas', () => {
  const d2 = structuredClone(db);
  d2.history.A.items[2].title = 'Welcome, New Here';
  const csv = historyCsv(d2, NY, 'A');
  const lines = csv.trim().split('\r\n');
  assert.match(lines[0], /^Date,Service type/);
  assert.ok(lines.some((l) => l.includes('"Welcome, New Here"') && l.includes('3:20')));
  assert.ok(lines.some((l) => l.includes(',TOTAL,') && l.includes('48:30')));
});

test('service totals count main-service items only, not the pre-service countdown', () => {
  const withCountdown = { ...db, live: { A: { 'A-9': { items: { c: 600, s1: 310, w: 200, m: 2400, gone: 30 } } } }, history: { A: db.history.A } };
  const [plan] = historyList(withCountdown, NY);
  assert.equal(plan.services[0].actual, 310 + 200 + 2400 + 30); // countdown's 600 left out; removed item still counts
  assert.equal(plan.services[0].planned, 300 + 120 + 2100);
  const d = historyDetail(withCountdown, 'A', NY);
  assert.equal(d.items.find((i) => i.id === 'c').actual['A-9'], 600); // its own row keeps its time
});

test('serviceActual counts everything when there is no saved plan', () => {
  assert.equal(serviceActual(null, { a: 10, b: 20 }), 30);
});

test('sound levels: tallies add up to the service Leq, peak and minutes over the marks', async () => {
  const { emptyTally, addReading, mergeTally, soundSummary, counts } = await import('../server/servicelevels.js');
  const marks = { warn: 95, alarm: 100 };
  // 30 minutes at 85 dB, 10 at 96, 2 at 101, with a gap that's skipped.
  let t = emptyTally();
  for (let i = 0; i < 1800; i += 1) addReading(t, 85, marks, i);
  addReading(t, null, marks, 0);
  const first = t;
  t = emptyTally();
  for (let i = 0; i < 600; i += 1) addReading(t, 96, marks, 2000 + i);
  for (let i = 0; i < 120; i += 1) addReading(t, i === 60 ? 101.4 : 101, marks, 3000 + i);
  // Saved once a minute, then merged: same as one big tally.
  const saved = mergeTally(mergeTally(null, first, { warn: 95, alarm: 100, curve: 'A', source: 'Room Analyzer' }), t);
  const s = soundSummary(saved);
  assert.equal(s.minutes, 42);
  assert.equal(s.peak, 101.4);
  assert.equal(s.peakAt, 3060);
  assert.equal(s.overWarnMin, 12);
  assert.equal(s.overAlarmMin, 2);
  assert.ok(s.leq > 91 && s.leq < 93, `Leq ${s.leq}`); // dominated by the loud 12 minutes
  assert.equal(s.source, 'Room Analyzer');
  assert.equal(soundSummary(mergeTally(null, addReading(emptyTally(), 90, marks, 0))), null); // under a minute

  // Only the service itself counts: not walk-in, not test mode; running long counts while PP is on its item.
  const win = { id: 'T9', start: 1000, end: 2000, from: 700, to: 2900 };
  assert.equal(counts(win, null, 800), false);
  assert.equal(counts(win, null, 1500), true);
  assert.equal(counts(win, null, 2500), false);
  assert.equal(counts(win, { planTimeId: 'T9' }, 2500), true);
  assert.equal(counts({ ...win, test: true }, null, 1500), false);
  assert.equal(counts(null, null, 1500), false);
});

test('history shows each service sound level, trends average it, and the CSV has the columns', () => {
  const tally = (leq, minutes) => ({ seconds: minutes * 60, energy: minutes * 60 * 10 ** (leq / 10), peak: leq + 8, peakAt: 1, overWarn: 0, overAlarm: 0, warn: 95, alarm: 100, curve: 'A', source: 'Room Analyzer' });
  const d2 = structuredClone(db);
  d2.live.A['A-9'].sound = tally(88, 70);
  d2.live.B['B-9'].sound = tally(92, 70);
  d2.live.B['B-11'].sound = tally(90, 0.5); // too short: not shown
  const list = historyList(d2, NY);
  const b = list.find((p) => p.planId === 'B');
  assert.equal(b.services.find((s) => s.planTimeId === 'B-9').sound.leq, 92);
  assert.equal(b.services.find((s) => s.planTimeId === 'B-11').sound, null);
  const tr = historyTrends(d2, NY);
  assert.equal(tr.sound.services, 2);
  assert.ok(tr.sound.avgLeq > 90 && tr.sound.avgLeq < 92); // energy average of 88 and 92
  assert.equal(tr.sound.loudest, 92);
  const csv = historyCsv(d2, NY).split('\r\n');
  assert.match(csv[0], /Leq \(dB\),Peak \(dB\),Minutes over amber,Minutes over red$/);
  assert.ok(csv.some((r) => r.includes('TOTAL') && r.endsWith(',92,100,0,0')));
  assert.equal(historyTrends(db, NY).sound, null);
});
