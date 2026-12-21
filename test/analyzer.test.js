import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Keep this test's settings out of the real data folder.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'analyzer-test-'));
const { WebSocket, WebSocketServer } = await import('ws');
const store = await import('../server/store.js');
const analyzer = await import('../server/analyzer.js');
const { leq, maxOver, pickLevel } = await import('../server/levels.js');
const osm = await import('../server/osm.js');
const { routeUpgrades } = await import('../server/wsroutes.js');
const { validateFrame, validateHello, checkKey, syntheticFrame, lowEnd, parseTargetCurve, THIRD_OCTAVE_CENTERS } = analyzer;

const good = (over = {}) => ({
  type: 'frame', v: 1, t: 1765720000123,
  spl: { A: { fast: 88.1, slow: 87.6 }, C: { fast: 94.0, slow: 93.2 }, Z: { fast: 95.3, slow: 94.8 } },
  rta: { resolution: '1/3', weighting: 'Z', centers: [25, 31.5, 40], levels: [62.1, 65.0, 70.2] },
  peakDbfs: -6.2, clip: false, ...over,
});

test('frame validation: good frames pass, bad ones are dropped with a reason', () => {
  const r = validateFrame(good());
  assert.equal(r.ok, true);
  assert.deepEqual(r.frame.rta.levels, [62.1, 65.0, 70.2]);
  assert.equal(validateFrame(good({ spl: { A: { fast: null, slow: null } } })).frame.spl.A.slow, null); // silence
  assert.equal(validateFrame(good({ v: 2 })).ok, false);
  assert.equal(validateFrame(good({ type: 'hello' })).ok, false);
  assert.equal(validateFrame(good({ spl: { A: { fast: 'loud', slow: 80 } } })).ok, false);
  assert.equal(validateFrame(good({ spl: { A: { fast: 400, slow: 80 } } })).ok, false);
  assert.equal(validateFrame(good({ rta: { centers: [25, 31.5], levels: [60, 61, 62] } })).ok, false); // lengths differ
  assert.equal(validateFrame(good({ rta: { centers: [40, 31.5, 25], levels: [1, 2, 3] } })).ok, false); // not rising
  assert.equal(validateFrame(good({ rta: { centers: [25, 31.5, 40], levels: [60, NaN, 62] } })).ok, false);
  assert.equal(validateFrame(good({ peakDbfs: 50 })).ok, false);
  assert.equal(validateFrame(null).ok, false);
  // Centres are sent once; later frames reuse them (and must match their length).
  const noCenters = good({ rta: { resolution: '1/3', weighting: 'Z', levels: [1, 2, 3] } });
  assert.equal(validateFrame(noCenters).ok, false);
  assert.equal(validateFrame(noCenters, [25, 31.5, 40]).ok, true);
  assert.equal(validateFrame(noCenters, [25, 31.5]).ok, false);
});

test('hello: device info is tidied; calibration date kept only if it is a date', () => {
  const h = validateHello({ type: 'hello', v: 1, device: 'FOH Mac', app: 'Room Analyzer 1.0', input: 'Scarlett — In 1', sampleRate: 48000, cal: { offsetDb: 127.4, at: '2026-12-14T14:02:00Z', correctionFile: 'EMM6.txt' } });
  assert.equal(h.device, 'FOH Mac');
  assert.equal(h.cal.offsetDb, 127.4);
  assert.equal(validateHello({ type: 'hello', v: 1, cal: { at: 'yesterday' } }).cal.at, null);
  assert.equal(validateHello({ type: 'frame', v: 1 }), null);
});

test('key check: exact match only, never an empty key', () => {
  assert.equal(checkKey('abc123', 'abc123'), true);
  assert.equal(checkKey('abc124', 'abc123'), false);
  assert.equal(checkKey('abc', 'abc123'), false);
  assert.equal(checkKey(undefined, 'abc123'), false);
  assert.equal(checkKey('', ''), false);
  assert.equal(checkKey('anything', ''), false);
  assert.notEqual(analyzer.newKey(), analyzer.newKey());
  assert.ok(analyzer.newKey().length >= 24);
});

test('shared Leq / max helpers (used by Open Sound Meter and the Room Analyzer)', () => {
  const now = 1_000_000;
  const s = (ago, spl) => ({ t: now - ago * 1000, spl });
  assert.equal(leq([s(1, 100), s(2, 80)], 60, now).toFixed(1), '97.0');
  assert.equal(maxOver([s(10, 95), s(5, 99), s(90, 105)], 60, now), 99);
  assert.equal(osm.leq, leq); // OSM uses the same functions
  assert.equal(osm.maxOver, maxOver);
});

test('level source switching: the Level meter follows the chosen source', () => {
  const o = { enabled: true, connected: true, source: 'Measurement 1', spl: 85, fast: 86, leq: 84, warn: 95, alarm: 100, curve: 'A', time: 'Slow' };
  const a = { enabled: true, connected: false, source: 'FOH Mac', spl: null, warn: 92, alarm: 98 };
  assert.equal(pickLevel('osm', o, a).spl, 85);
  assert.equal(pickLevel('osm', o, a).label, 'Open Sound Meter');
  const fromA = pickLevel('analyzer', o, a);
  assert.equal(fromA.kind, 'analyzer');
  assert.equal(fromA.connected, false);
  assert.equal(fromA.warn, 92);
  assert.equal(pickLevel(undefined, o, a).kind, 'osm'); // older data files: OSM
});

test('older data files get the new settings by default', () => {
  const old = { settings: { osm: { enabled: true, warn: 90 } }, devices: [] };
  const m = store.migrate(old);
  assert.equal(m.settings.levelSource, 'osm');
  assert.equal(m.settings.analyzer.enabled, false);
  assert.equal(m.settings.analyzer.lowEndWarnDb, 8);
  assert.equal(m.settings.osm.warn, 90); // existing values kept
});

test('synthetic frames are valid, low end and target curves work', () => {
  const f = syntheticFrame(12);
  assert.equal(validateFrame(f).ok, true);
  assert.equal(f.rta.levels.length, THIRD_OCTAVE_CENTERS.length);
  assert.equal(validateFrame(syntheticFrame(1, { includeCenters: false }), THIRD_OCTAVE_CENTERS).ok, true);
  assert.equal(lowEnd({ A: { slow: 88 }, C: { slow: 95.5 } }), 7.5);
  assert.equal(lowEnd({ A: { slow: null }, C: { slow: 95 } }), null);
  assert.deepEqual(parseTargetCurve('"header\n1000 0\n63, 6\nbad line\n10000 -4'), [[63, 6], [1000, 0], [10000, -4]]);
  assert.equal(parseTargetCurve(''), null);
});

// ---- WebSocket routing: one HTTP server, /ws for screens and /ws/analyzer for the app ----

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const open = (url, headers) => new Promise((resolve) => {
  const ws = new WebSocket(url, { headers });
  // Listen for the first message from the start (it can arrive in the same tick as 'open').
  const first = new Promise((r) => ws.once('message', (m) => r(String(m))));
  ws.on('open', () => resolve({ ok: true, ws, first }));
  ws.on('unexpected-response', (req, res) => resolve({ ok: false, status: res.statusCode }));
  ws.on('error', () => {});
});

test('WebSocket routing: screens and the analyzer both work; keys are checked', async () => {
  store.update((d) => { d.settings.analyzer = { ...d.settings.analyzer, enabled: true, key: 'test-key-123' }; });
  analyzer._reset();
  const screens = new WebSocketServer({ noServer: true });
  screens.on('connection', (ws) => ws.send('hi screen'));
  const aw = new WebSocketServer({ noServer: true });
  aw.on('connection', (ws, req) => analyzer.attach(ws, req));
  const srv = http.createServer((req, res) => res.end('ok'));
  routeUpgrades(srv, { '/ws': { wss: screens }, '/ws/analyzer': { wss: aw, authorize: (req) => analyzer.authorize(req) } });
  const port = await listen(srv);
  try {
    // Screens
    const s = await open(`ws://127.0.0.1:${port}/ws`);
    assert.equal(s.ok, true);
    assert.equal(await s.first, 'hi screen');
    // Analyzer with the right key: frames arrive and show up in the state
    const a = await open(`ws://127.0.0.1:${port}/ws/analyzer`, { 'x-analyzer-key': 'test-key-123' });
    assert.equal(a.ok, true);
    a.ws.send(JSON.stringify({ type: 'hello', v: 1, device: 'FOH Mac', input: 'In 1', sampleRate: 48000, cal: { offsetDb: 127, at: '2026-12-10T10:00:00Z' } }));
    a.ws.send(JSON.stringify(syntheticFrame(5)));
    a.ws.send('not json'); // dropped, no crash
    a.ws.send(JSON.stringify({ type: 'frame', v: 1, spl: { A: { fast: 'x' } } })); // dropped
    await new Promise((r) => setTimeout(r, 150));
    const st = analyzer.getState();
    assert.equal(st.connected, true);
    assert.equal(st.source, 'FOH Mac');
    assert.equal(st.rta.levels.length, THIRD_OCTAVE_CENTERS.length);
    assert.ok(st.spl > 70 && st.spl < 110);
    assert.equal(st.dropped, 2);
    // Wrong / missing key, unknown path, and analyzer turned off
    assert.equal((await open(`ws://127.0.0.1:${port}/ws/analyzer`, { 'x-analyzer-key': 'nope' })).status, 401);
    assert.equal((await open(`ws://127.0.0.1:${port}/ws/analyzer`)).status, 401);
    assert.equal((await open(`ws://127.0.0.1:${port}/elsewhere`)).status, 404);
    store.update((d) => { d.settings.analyzer.enabled = false; });
    assert.equal((await open(`ws://127.0.0.1:${port}/ws/analyzer`, { 'x-analyzer-key': 'test-key-123' })).status, 403);
    // Screens still fine after all that
    assert.equal((await open(`ws://127.0.0.1:${port}/ws`)).ok, true);
    s.ws.close(); a.ws.close();
  } finally {
    for (const c of [...screens.clients, ...aw.clients]) c.terminate();
    srv.close();
  }
});

test('offline after 3 seconds without a frame', () => {
  analyzer._reset();
  const now = Date.now();
  analyzer.ingest(syntheticFrame(1), { now });
  assert.equal(analyzer.getState(now + 2900).connected, true);
  assert.equal(analyzer.getState(now + 3100).connected, false);
  assert.equal(analyzer.getState(now + 3100).rta, null);
});

test('the download button points at the newest Room Analyzer release', () => {
  const u = new URL(analyzer.DOWNLOAD_URL);
  assert.equal(u.protocol, 'https:');
  assert.equal(u.host, 'github.com');
  assert.equal(u.pathname, '/gpproduction/room-analyzer/releases/latest/download/Room-Analyzer.zip');
});

test('level numbers: Leq over 5/10/15/30 minutes, and a peak that holds until reset', async () => {
  const { leqWindows, PeakHold, keepMs } = await import('../server/levels.js');
  const now = 10_000_000;
  // 30 minutes at 80 dB, then the last 5 minutes at 90 dB.
  const list = [];
  for (let s = 1800; s > 0; s -= 1) list.push({ t: now - s * 1000, spl: s <= 300 ? 90 : 80 });
  const w = leqWindows(list, now);
  assert.equal(Math.round(w[5] * 10) / 10, 90);
  assert.ok(w[10] > 86 && w[10] < 88); // half the energy is 90 dB → about 87.4
  assert.ok(w[30] < w[15] && w[15] < w[10]);
  assert.equal(leqWindows([], now)[30], null);
  assert.ok(keepMs(15) >= 30 * 60_000); // always keeps enough for the 30 min window
  assert.ok(keepMs(60) >= 60 * 60_000);

  const p = new PeakHold(1000);
  p.add(80, 2000); p.add(95.2, 3000); p.add(90, 4000); p.add(null, 5000); p.add(NaN, 5000);
  assert.deepEqual(p.get(), { db: 95.2, at: 3000, since: 1000 });
  p.reset(6000);
  assert.deepEqual(p.get(), { db: null, at: null, since: 6000 });
});

test('the Level meter state carries the Leq windows, max and peak from either source', () => {
  const l = pickLevel('analyzer', {}, { enabled: true, leqs: { 5: 90, 10: 89, 15: 88, 30: 87 }, max: { db: 99, at: 1, since: 0 }, peak: { db: 115, at: 1, since: 0 } });
  assert.equal(l.leqs[30], 87);
  assert.equal(l.max.db, 99);
  assert.equal(l.peak.db, 115);
  assert.equal(pickLevel('osm', { peak: null, max: { db: 90 } }, {}).peak, null);
  assert.equal(pickLevel('osm', {}, {}).leqs, null);
  assert.equal(pickLevel('analyzer', {}, { maxAS: { db: 97.5, at: 1, since: 0 } }).maxAS.db, 97.5);
  assert.equal(pickLevel('osm', {}, {}).maxAS, null);
});

test('Max A Slow follows A Slow whatever the meter shows, and Reset starts it again', async () => {
  const frame = (slowA) => good({ spl: { A: { fast: slowA + 2, slow: slowA }, C: { fast: slowA + 9, slow: slowA + 8 }, Z: { fast: slowA + 10, slow: slowA + 9 } } });
  analyzer.resetPeak(1000);
  analyzer.ingest(frame(91), { now: 2000 });
  analyzer.ingest(frame(94.5), { now: 3000 });
  analyzer.ingest(frame(90), { now: 4000 });
  const s = analyzer.getState(4000);
  assert.equal(s.maxAS.db, 94.5);
  assert.equal(s.maxAS.at, 3000);
  analyzer.resetPeak(5000);
  assert.deepEqual(analyzer.getState(5000).maxAS, { db: null, at: null, since: 5000 });
  analyzer.ingest(frame(88), { now: 6000 });
  assert.equal(analyzer.getState(6000).maxAS.db, 88);
});

test('Level readings: every reading once, saved order kept, new readings added with their default', async () => {
  const { levelReadings, LEVEL_READINGS } = await import('../server/levels.js');
  const all = levelReadings(undefined);
  assert.deepEqual(all.map((r) => r.key), LEVEL_READINGS.map(([k]) => k));
  assert.deepEqual(all.filter((r) => r.show).map((r) => r.key), ['leq', 'leq1', 'max1', 'maxAS', 'peak']);
  const saved = levelReadings([{ key: 'peak', show: false }, { key: 'leq30', show: true }, { key: 'peak', show: true }, { key: 'nope' }, null]);
  assert.deepEqual(saved.slice(0, 2), [{ key: 'peak', show: false }, { key: 'leq30', show: true }]);
  assert.equal(saved.length, LEVEL_READINGS.length);
  assert.equal(saved.find((r) => r.key === 'maxAS').show, true);
});

test('before calibration: dBFS spectra are accepted and marked, SPL stays empty, and the state says not calibrated', () => {
  const f = good({ spl: { A: { fast: null, slow: null }, C: { fast: null, slow: null }, Z: { fast: null, slow: null } },
    rta: { resolution: '1/3', weighting: 'Z', unit: 'dBFS', centers: [25, 31.5, 40], levels: [-62.1, -45, null] } });
  const r = validateFrame(f);
  assert.equal(r.ok, true);
  assert.equal(r.frame.rta.unit, 'dBFS');
  assert.deepEqual(r.frame.rta.levels, [-62.1, -45, null]);
  assert.equal(validateFrame(good()).frame.rta.unit, 'dB'); // calibrated frames as before
  // dB SPL frames still refuse dBFS-looking numbers; dBFS frames refuse above full scale.
  assert.equal(validateFrame(good({ rta: { ...good().rta, levels: [-62, -45, -70] } })).ok, false);
  assert.equal(validateFrame({ ...f, rta: { ...f.rta, levels: [20, 0, 0] } }).ok, false);

  const now = Date.now() + 10_000_000;
  analyzer.ingest({ type: 'hello', v: 1, device: 'Mac mini', app: 'Room Analyzer 1.1.0', input: 'USB Audio CODEC — In 1', sampleRate: 48000, cal: null }, { now });
  analyzer.ingest(f, { now });
  const s = analyzer.getState(now);
  assert.equal(s.calibrated, false);
  assert.equal(s.spl, null);
  assert.equal(pickLevel('analyzer', {}, s).calibrated, false);
  assert.equal(pickLevel('osm', {}, s).calibrated, true);
  analyzer.ingest({ type: 'hello', v: 1, device: 'Mac mini', cal: { offsetDb: 127.4, at: new Date(now).toISOString() } }, { now });
  assert.equal(analyzer.getState(now).calibrated, true);
});

test('Room Analyzer: chosen weighting, and LZpeak from the sample peak and calibration', async () => {
  const store = await import('../server/store.js');
  const a = await import('../server/analyzer.js');
  store.update((db) => { db.settings.analyzer = { ...(db.settings.analyzer || {}), curve: 'C', time: 'Fast' }; });
  const now = Date.now();
  a.ingest({ type: 'hello', v: 1, device: 'Mac', app: 'x', input: 'in', sampleRate: 48000, cal: { offsetDb: 120, at: new Date().toISOString(), correctionFile: null } }, { now });
  const frame = (pk) => ({ type: 'frame', v: 1, t: now, spl: { A: { fast: 90, slow: 89 }, C: { fast: 96, slow: 95 }, Z: { fast: 98, slow: 97 } },
    rta: { resolution: '1/3', weighting: 'Z', centers: [1000], levels: [80] }, peakDbfs: pk, clip: false });
  a.resetPeak(now);
  assert.ok(a.ingest(frame(-10), { now }));
  assert.ok(a.ingest(frame(-14), { now: now + 100 }));
  const s = a.getState(now + 100);
  assert.equal(s.curve, 'C');
  assert.equal(s.time, 'Fast');
  assert.equal(s.spl, 96); // C Fast
  assert.equal(s.max.db, 96);
  assert.equal(s.peak.db, 113); // −10 dBFS + 3.01 (sine peak over RMS) + 120 offset, held
  assert.equal(s.peakNow, 109);
  assert.equal(s.peakCurve, 'Z'); // an app before 1.2: only the raw peak
  a.resetPeak(now + 200);
  assert.equal(a.getState(now + 200).peak.db, null);
  // Without calibration there's no peak in dB SPL.
  a.ingest({ type: 'hello', v: 1, device: 'Mac', app: 'x', input: 'in', sampleRate: 48000, cal: null }, { now });
  assert.ok(a.ingest(frame(-10), { now: now + 300 }));
  assert.equal(a.getState(now + 300).peak.db, null);
  store.update((db) => { delete db.settings.analyzer.curve; delete db.settings.analyzer.time; });
});

test('every frame reaches the Spectrogram, even two inside one 100 ms update', async () => {
  analyzer._reset();
  const got = [];
  const on = (s) => got.push(s);
  analyzer.events.on('change', on);
  try {
    const now = Date.now();
    analyzer.ingest(syntheticFrame(1), { now });
    analyzer.ingest(syntheticFrame(1.04, { includeCenters: false }), { now: now + 40 });
    analyzer.ingest(syntheticFrame(1.08, { includeCenters: false }), { now: now + 80 });
    await new Promise((r) => setTimeout(r, 250));
    const frames = got.flatMap((s) => s.frames || []);
    assert.equal(frames.length, 3);
    assert.deepEqual(frames.map((f) => f.at), [now, now + 40, now + 80]);
    assert.equal(frames[0].levels.length, THIRD_OCTAVE_CENTERS.length);
    assert.equal(analyzer.getState().frames, undefined); // the state sent to new screens doesn't carry them
  } finally {
    analyzer.events.off('change', on);
  }
});

test('Room Analyzer 1.2: the peak follows the meter weighting, and recalibrating starts the readings again', () => {
  store.update((db) => { db.settings.analyzer = { ...(db.settings.analyzer || {}), curve: 'A', time: 'Slow' }; });
  const now = Date.now() + 60_000;
  const hello = (offsetDb) => analyzer.ingest({ type: 'hello', v: 1, device: 'Mac', app: 'x', input: 'in', sampleRate: 48000,
    cal: offsetDb == null ? null : { offsetDb, at: new Date().toISOString(), correctionFile: null } }, { now });
  const frame = { type: 'frame', v: 1, t: now, spl: { A: { fast: 80, slow: 79 }, C: { fast: 95, slow: 95 }, Z: { fast: 96, slow: 96 } },
    rta: { resolution: '1/3', weighting: 'Z', centers: [1000], levels: [80] }, peakDbfs: -7, peaks: { A: -30, C: -9, Z: -7 }, clip: false };
  const state = () => analyzer.getState(now);
  hello(120);
  assert.ok(analyzer.ingest(frame, { now }));
  assert.equal(state().peak.db, 93); // A: −30 + 3.01 + 120, not the raw thump's 116
  assert.equal(state().peakCurve, 'A');
  hello(120); hello(null); hello(120); // the same calibration again, or a moment without one: still held
  assert.equal(state().peak.db, 93);
  hello(110);
  assert.equal(state().peak.db, null);
  assert.equal(state().max.db, null);
  assert.equal(state().leq1, null);
  store.update((db) => { db.settings.analyzer.curve = 'C'; });
  assert.ok(analyzer.ingest(frame, { now }));
  assert.equal(state().peak.db, 104); // C: −9 + 3.01 + 110
  assert.equal(analyzer.validateFrame({ ...frame, peaks: { A: 'x' } }).ok, false);
  store.update((db) => { delete db.settings.analyzer.curve; delete db.settings.analyzer.time; });
});
