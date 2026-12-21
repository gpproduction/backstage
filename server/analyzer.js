// Room Analyzer: GrowPoint's own SPL + RTA source (a small Mac app on the FOH Mac).
//
// The analyzer connects to ws://<backstage>:8080/ws/analyzer with the header
// "x-analyzer-key: <key>" (Admin → Settings → Room Analyzer) and sends JSON text frames
// (protocol v1, see docs/ROOM-ANALYZER-PLAN.md):
//   { type: "hello", v: 1, device, app, input, sampleRate, cal: { offsetDb, at, correctionFile } }   every 5 s
//   { type: "frame", v: 1, t, spl: { A: { fast, slow }, C: {…}, Z: {…} }, rta: { resolution, weighting,
//     centers?, levels }, peakDbfs, clip }                                                            ~10 per second
// Levels are calibrated dB SPL (null = silence). Before the app is calibrated, SPL is null and the
// bands come as dBFS with rta.unit "dBFS" (Room Analyzer 1.1+). A source is offline after 3 s without a frame.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as store from './store.js';
import { leq, maxOver, trimSamples, keepMs, leqWindows, PeakHold } from './levels.js';

export const events = new EventEmitter();
/** The newest Room Analyzer for Mac, built by gpproduction/room-analyzer's Release workflow. */
export const DOWNLOAD_URL = 'https://github.com/gpproduction/room-analyzer/releases/latest/download/Room-Analyzer.zip';
export const OFFLINE_MS = 3000;
const EMIT_MS = 100; // ~10 updates/second to screens

const cfg = () => store.get().settings.analyzer || {};
/** Which reading the Level meter shows: A, C or Z weighting, Slow or Fast (Admin → Room Analyzer). */
function weighting() {
  const c = cfg();
  return { curve: ['A', 'C', 'Z'].includes(c.curve) ? c.curve : 'A', time: c.time === 'Fast' ? 'Fast' : 'Slow' };
}
/**
 * The waveform's highest point in this frame, as dB SPL, on the meter's weighting (LApeak, LCpeak or
 * LZpeak) — what Open Sound Meter's "Peak SPL A" shows. Peaks come as dBFS where ±1.0 is 0, and levels
 * as dBFS where a full-scale sine is 0; a sine's peak is 3.01 dB over its RMS, hence the addition.
 * Apps before 1.2 send only the raw peak, so then it's Z whatever the meter is on (see peakCurve).
 * Null without calibration.
 */
function framePeak(frame) {
  const off = hello?.cal?.offsetDb;
  const db = frame?.peaks ? frame.peaks[weighting().curve] : frame?.peakDbfs;
  if (db == null || !Number.isFinite(off)) return null;
  return Math.round((db + 3.01 + off) * 10) / 10;
}

// ---- pure helpers (unit-tested) --------------------------------------------------

/** 1/3-octave nominal centres, 25 Hz – 20 kHz (IEC 61260 base-10 nominal values). */
export const THIRD_OCTAVE_CENTERS = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const dbOrNull = (v, lo, hi) => (v === null ? null : isNum(v) && v >= lo && v <= hi ? v : undefined);

/** Constant-time key comparison. An empty expected key never matches. */
export function checkKey(provided, expected) {
  if (!expected || typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function newKey() {
  return crypto.randomBytes(18).toString('base64url');
}

/**
 * Check a "frame" message. Returns { ok: true, frame } with tidy values, or { ok: false, error }.
 * `knownCenters` are the band centres from an earlier frame (sent only when they change).
 */
export function validateFrame(m, knownCenters = null) {
  if (!m || typeof m !== 'object' || m.type !== 'frame') return { ok: false, error: 'not a frame' };
  if (m.v !== 1) return { ok: false, error: `unsupported protocol version ${m.v}` };
  const spl = {};
  for (const w of ['A', 'C', 'Z']) {
    const x = m.spl?.[w];
    if (x == null) { spl[w] = { fast: null, slow: null }; continue; }
    const fast = dbOrNull(x.fast ?? null, 0, 200);
    const slow = dbOrNull(x.slow ?? null, 0, 200);
    if (fast === undefined || slow === undefined) return { ok: false, error: `spl.${w} out of range` };
    spl[w] = { fast, slow };
  }
  let rta = null;
  if (m.rta != null) {
    const r = m.rta;
    if (!Array.isArray(r.levels) || !r.levels.length || r.levels.length > 200) return { ok: false, error: 'rta.levels must be a list' };
    const dbfs = r.unit === 'dBFS';
    const levels = r.levels.map((v) => (dbfs ? dbOrNull(v, -200, 10) : dbOrNull(v, -50, 200)));
    if (levels.some((v) => v === undefined)) return { ok: false, error: 'rta level out of range' };
    let centers = null;
    if (r.centers != null) {
      if (!Array.isArray(r.centers) || !r.centers.every((f) => isNum(f) && f > 0 && f <= 48000)
        || r.centers.some((f, i) => i && f <= r.centers[i - 1])) return { ok: false, error: 'rta.centers must be rising frequencies' };
      centers = r.centers;
    } else centers = knownCenters;
    if (!centers) return { ok: false, error: 'rta.centers not received yet' };
    if (centers.length !== levels.length) return { ok: false, error: 'rta.levels and rta.centers lengths differ' };
    rta = {
      resolution: ['1/3', '1/6', '1/1', '1/12', '1/24'].includes(r.resolution) ? r.resolution : '1/3',
      weighting: ['A', 'C', 'Z'].includes(r.weighting) ? r.weighting : 'Z',
      unit: dbfs ? 'dBFS' : 'dB',
      centers, levels,
    };
  }
  const peakDbfs = m.peakDbfs == null ? null : isNum(m.peakDbfs) && m.peakDbfs <= 10 && m.peakDbfs >= -200 ? m.peakDbfs : undefined;
  if (peakDbfs === undefined) return { ok: false, error: 'peakDbfs out of range' };
  let peaks = null; // weighted peaks, dBFS (app 1.2+)
  if (m.peaks != null) {
    peaks = {};
    for (const w of ['A', 'C', 'Z']) {
      const v = dbOrNull(m.peaks[w] ?? null, -200, 20);
      if (v === undefined) return { ok: false, error: `peaks.${w} out of range` };
      peaks[w] = v;
    }
  }
  return { ok: true, frame: { t: isNum(m.t) ? m.t : Date.now(), spl, rta, peakDbfs, peaks, clip: m.clip === true } };
}

/** Check a "hello" message → tidy device info, or null if it isn't one. */
export function validateHello(m) {
  if (!m || m.type !== 'hello' || m.v !== 1) return null;
  const str = (v, n = 120) => (typeof v === 'string' ? v.slice(0, n) : null);
  const at = str(m.cal?.at, 40);
  return {
    device: str(m.device) || 'Room Analyzer',
    app: str(m.app),
    input: str(m.input),
    sampleRate: isNum(m.sampleRate) ? m.sampleRate : null,
    cal: m.cal && typeof m.cal === 'object' ? {
      offsetDb: isNum(m.cal.offsetDb) ? m.cal.offsetDb : null,
      at: at && !Number.isNaN(Date.parse(at)) ? at : null,
      correctionFile: str(m.cal.correctionFile),
    } : null,
  };
}

/** Low end = C − A (Slow). A big gap means a lot of low-frequency energy. */
export function lowEnd(spl) {
  const c = spl?.C?.slow;
  const a = spl?.A?.slow;
  return c == null || a == null ? null : c - a;
}

/** Parse target-curve text ("freq dB" per line, dB relative) → [[freq, dB], …] sorted, or null. */
export function parseTargetCurve(text) {
  if (Array.isArray(text)) return text.length ? text : null;
  const pts = String(text || '').split(/\r?\n/)
    .map((l) => l.trim().split(/[\s,;]+/).map(Number))
    .filter((p) => p.length >= 2 && isNum(p[0]) && p[0] > 0 && isNum(p[1]))
    .map(([f, db]) => [f, db])
    .sort((a, b) => a[0] - b[0]);
  return pts.length >= 2 ? pts : null;
}

/**
 * A believable worship-service frame for demo mode and Tools/fake-analyzer.js:
 * pink-ish spectrum with a kick/bass bump and vocal presence, levels that wander.
 */
export function syntheticFrame(t, { clip = false, includeCenters = true } = {}) {
  const wander = 5 * Math.sin(t / 40) + 2 * Math.sin(t / 7);
  const slowA = 88 + wander;
  const levels = THIRD_OCTAVE_CENTERS.map((f, i) => {
    const pink = -3 * Math.log2(f / 1000); // flat-on-RTA pink tilt reversed: more energy low
    const bass = 7 * Math.exp(-((Math.log2(f / 70)) ** 2) / 0.6); // kick + bass guitar
    const vocal = 3 * Math.exp(-((Math.log2(f / 2500)) ** 2) / 1.2); // vocal presence
    const air = f > 10000 ? -6 * Math.log2(f / 10000) : 0; // roll-off up top
    const jitter = 1.6 * Math.sin(t * 2.3 + i * 1.7) + (Math.random() - 0.5) * 1.5;
    return Math.round((slowA - 8 + pink * 0.6 + bass + vocal + air + jitter) * 10) / 10;
  });
  const fastA = slowA + (Math.random() - 0.5) * 3;
  const r1 = (v) => Math.round(v * 10) / 10;
  return {
    type: 'frame', v: 1, t: Date.now(),
    spl: { A: { fast: r1(fastA), slow: r1(slowA) }, C: { fast: r1(fastA + 5.5), slow: r1(slowA + 5) }, Z: { fast: r1(fastA + 7), slow: r1(slowA + 6.5) } },
    rta: { resolution: '1/3', weighting: 'Z', ...(includeCenters ? { centers: THIRD_OCTAVE_CENTERS } : {}), levels },
    // Sample peak 12–16 dB over the Z level (music's crest factor), as dBFS for the demo's 127.4 dB offset.
    peakDbfs: clip ? -0.2 : r1(Math.min(-0.6, fastA + 7 - 127.4 - 3 + 12 + Math.random() * 4)),
    clip,
  };
}

// ---- live state ------------------------------------------------------------------------

let latest = null; // { frame, at }
let hello = null; // { ...validateHello, host, at }
let centers = null;
let samples = []; // [{ t, spl }] one per second, A Slow, for Leq / max
let lastSampleAt = 0;
const maxHold = new PeakHold(); // the chosen curve and time, every frame, since the last reset
const maxASHold = new PeakHold(); // A-weighted Slow, every frame, since the last reset (Max A Slow)
const peakHold = new PeakHold(); // the waveform's true peak (see framePeak) since the last reset
let peakCurve = null; // the weighting peakHold was taken with; a change starts it again
let heldOffset = null; // the calibration the readings were taken with; a change starts them all again
let samplesCurve = null; // the curve the samples were taken with; a change starts them again
let dropped = 0;
let bandFrames = []; // [{ at, levels }] received since the last update to screens
let lastError = null;
const sockets = new Set();

/** Feed one parsed message (from a socket or demo mode). Returns true if it was used. */
export function ingest(m, { host = null, now = Date.now() } = {}) {
  if (m?.type === 'hello') {
    const h = validateHello(m);
    if (!h) { dropped += 1; return false; }
    hello = { ...h, host, at: now };
    // Recalibrated: what was held under the old calibration is wrong now. (No calibration for a
    // moment, such as the interface being unplugged, doesn't count.)
    const off = h.cal?.offsetDb;
    if (Number.isFinite(off)) {
      if (heldOffset != null && off !== heldOffset) { samples = []; maxHold.reset(now); maxASHold.reset(now); peakHold.reset(now); }
      heldOffset = off;
    }
    return true;
  }
  const r = validateFrame(m, centers);
  if (!r.ok) { dropped += 1; lastError = r.error; return false; }
  if (r.frame.rta?.centers) centers = r.frame.rta.centers;
  latest = { frame: r.frame, at: now };
  // Every frame's bands go out with the next update, so the Spectrogram gets all ~10 a second
  // even when two arrive inside one 100 ms update.
  if (Array.isArray(r.frame.rta?.levels)) {
    bandFrames.push({ at: now, levels: r.frame.rta.levels });
    if (bandFrames.length > 50) bandFrames.splice(0, bandFrames.length - 50);
  }
  const { curve, time } = weighting();
  if (samplesCurve !== `${curve} ${time}`) { samplesCurve = `${curve} ${time}`; samples = []; maxHold.reset(now); }
  const reading = r.frame.spl[curve][time === 'Fast' ? 'fast' : 'slow'];
  maxHold.add(reading, now);
  maxASHold.add(r.frame.spl.A.slow, now); // the app sends A Slow in every frame, whatever the meter shows
  const pc = r.frame.peaks ? curve : 'Z';
  if (peakCurve !== pc) { peakCurve = pc; peakHold.reset(now); }
  peakHold.add(framePeak(r.frame), now);
  if (now - lastSampleAt >= 1000) {
    lastSampleAt = now;
    samples.push({ t: now, spl: reading, c: r.frame.spl.C.slow });
    trimSamples(samples, keepMs(cfg().leqMinutes), now);
  }
  scheduleEmit();
  return true;
}

export function getState(now = Date.now()) {
  const c = cfg();
  const fresh = latest && now - latest.at < OFFLINE_MS;
  const f = fresh ? latest.frame : null;
  const leqMinutes = Number(c.leqMinutes) || 15;
  const { curve, time } = weighting();
  return {
    enabled: Boolean(c.enabled) || demoTimer !== null,
    connected: Boolean(fresh),
    clients: sockets.size,
    error: c.enabled && !fresh && dropped && lastError ? `Dropping bad frames: ${lastError}` : null,
    source: hello?.device || (fresh ? 'Room Analyzer' : null),
    host: hello?.host || null,
    app: hello?.app || null,
    input: hello?.input || null,
    sampleRate: hello?.sampleRate || null,
    cal: hello?.cal || null,
    // Not calibrated: the app said so in its hello, or its spectrum is coming as dBFS.
    calibrated: fresh ? (hello ? Boolean(hello.cal) : f?.rta?.unit !== 'dBFS') : null,
    curve,
    time,
    spl: f ? f.spl[curve][time === 'Fast' ? 'fast' : 'slow'] : null,
    fast: f?.spl[curve].fast ?? null,
    peakNow: f ? framePeak(f) : null,
    peakCurve, // the weighting of `peak`: the meter's, or Z from an app older than 1.2
    splC: f?.spl.C.slow ?? null,
    lowEnd: f ? lowEnd(f.spl) : null,
    leq: leq(samples, leqMinutes * 60, now),
    leq1: leq(samples, 60, now),
    max1: maxOver(samples, 60, now),
    leqs: leqWindows(samples, now),
    max: maxHold.get(),
    maxAS: maxASHold.get(),
    peak: peakHold.get(),
    leqMinutes,
    warn: Number(c.warn) || 95,
    alarm: Number(c.alarm) || 100,
    lowEndWarnDb: Number(c.lowEndWarnDb ?? 8),
    resolution: c.resolution || '1/3',
    targetCurve: parseTargetCurve(c.targetCurve),
    rta: f?.rta || null,
    peakDbfs: f?.peakDbfs ?? null,
    clip: Boolean(f?.clip),
    dropped,
    lastFrameAt: latest?.at || null,
  };
}

// Throttle: at most one 'change' per EMIT_MS, always sending the newest state.
let emitTimer = null;
let lastEmit = 0;
function scheduleEmit() {
  if (emitTimer) return;
  const wait = Math.max(0, EMIT_MS - (Date.now() - lastEmit));
  emitTimer = setTimeout(() => {
    emitTimer = null;
    lastEmit = Date.now();
    const frames = bandFrames;
    bandFrames = [];
    events.emit('change', { ...getState(), frames });
  }, wait);
}

/** A socket that passed the key check (see server/wsroutes.js). */
export function attach(ws, req) {
  const host = (req?.socket?.remoteAddress || '').replace(/^::ffff:/, '') || null;
  sockets.add(ws);
  ws.on('message', (data, isBinary) => {
    if (isBinary) { dropped += 1; return; }
    let m;
    try { m = JSON.parse(data.toString('utf8')); } catch { dropped += 1; lastError = 'not JSON'; return; }
    ingest(m, { host });
  });
  ws.on('close', () => { sockets.delete(ws); scheduleEmit(); });
  ws.on('error', () => {});
  scheduleEmit();
}

/** Is this upgrade request allowed? → null if yes, else [status, message]. */
export function authorize(req) {
  const c = cfg();
  if (!c.enabled) return [403, 'Room Analyzer is turned off in Backstage (Admin → Settings → Room Analyzer)'];
  if (!checkKey(req.headers['x-analyzer-key'], c.key)) return [401, 'Wrong or missing analyzer key'];
  return null;
}

// Demo: the same synthetic frames the fake sender uses, fed straight in.
let demoTimer = null;
let lastKey = null;
function startDemo() {
  const t0 = Date.now();
  let n = 0;
  ingest({ type: 'hello', v: 1, device: 'FOH Mac', app: 'Room Analyzer (demo)', input: 'Focusrite Scarlett 2i2 — In 1', sampleRate: 48000,
    cal: { offsetDb: 127.4, at: new Date(Date.now() - 3 * 86400_000).toISOString(), correctionFile: 'EMM6-12345.txt' } }, { host: 'sound-desk' });
  demoTimer = setInterval(() => {
    n += 1;
    ingest(syntheticFrame((Date.now() - t0) / 1000, { includeCenters: n === 1 }));
  }, 100);
}

export function start() {
  lastKey = cfg().key || null;
  if (process.env.DEMO === '1' && !cfg().enabled) startDemo();
  // Keep screens' "offline" state honest when frames stop.
  setInterval(() => { if (cfg().enabled || demoTimer) events.emit('change', getState()); }, 2000);
}

/** Settings changed: drop connections if turned off or the key changed. */
export function restart() {
  const c = cfg();
  if (demoTimer && c.enabled) { clearInterval(demoTimer); demoTimer = null; latest = null; hello = null; samples = []; centers = null; }
  if (!c.enabled || (lastKey && c.key !== lastKey)) {
    for (const ws of sockets) ws.close(4001, c.enabled ? 'Analyzer key changed' : 'Room Analyzer turned off');
  }
  lastKey = c.key;
  scheduleEmit();
}

/** For tests: forget everything. */
export function _reset() {
  latest = null; hello = null; centers = null; samples = []; lastSampleAt = 0; dropped = 0; lastError = null; bandFrames = [];
}

/** Start the Peak reading again (Front of House → Level → Reset). */
export function resetPeak(now = Date.now()) {
  maxHold.reset(now);
  maxASHold.reset(now);
  peakHold.reset(now);
  scheduleEmit();
}
