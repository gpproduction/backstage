// Shared level maths for the SPL sources (Open Sound Meter, Room Analyzer), and the
// choice of which source feeds the Level meter on Front of House.

/** Energy-average (Leq) of SPL samples [{ t, spl }] over the last `seconds`. */
export function leq(list, seconds, now = Date.now()) {
  const from = now - seconds * 1000;
  const vals = list.filter((s) => s.t >= from && s.spl != null).map((s) => s.spl);
  if (!vals.length) return null;
  const mean = vals.reduce((a, v) => a + 10 ** (v / 10), 0) / vals.length;
  return 10 * Math.log10(mean);
}

/** Highest SPL sample over the last `seconds`. */
export function maxOver(list, seconds, now = Date.now()) {
  const from = now - seconds * 1000;
  let m = null;
  for (const s of list) if (s.t >= from && s.spl != null && (m == null || s.spl > m)) m = s.spl;
  return m;
}

/** Keep samples no older than `keepMs` (mutates and returns the list). */
export function trimSamples(list, keepMs, now = Date.now()) {
  while (list.length && list[0].t < now - keepMs) list.shift();
  return list;
}

/** The Leq windows the Level section can show, in minutes (like Open Sound Meter's LAeq tiles). */
export const LEQ_WINDOWS = [5, 10, 15, 30];
/** How long to keep the once-a-second samples: the longest window, plus a little. */
export const keepMs = (leqMinutes) => Math.max(30, Number(leqMinutes) || 15) * 60_000 + 5000;

/** { 5: Leq, 10: Leq, 15: Leq, 30: Leq } over the last N minutes. */
export function leqWindows(list, now = Date.now()) {
  return Object.fromEntries(LEQ_WINDOWS.map((m) => [m, leq(list, m * 60, now)]));
}

/** The highest value since the last reset (used for Max and for Peak). */
/**
 * The readings the Level section on Front of House can show, in their default order, and whether
 * each shows by default (Admin → Settings → Front of House → Level readings).
 */
export const LEVEL_READINGS = [
  ['leq', true], ['leq1', true], ['max1', true], ['maxAS', true], ['peak', true],
  ['leq5', false], ['leq10', false], ['leq15', false], ['leq30', false],
];
/** Any saved list → every reading exactly once: saved ones in their order, new ones after with their default. */
export function levelReadings(saved) {
  const known = new Map(LEVEL_READINGS);
  const out = [];
  for (const r of Array.isArray(saved) ? saved : []) {
    if (r && known.has(r.key) && !out.some((o) => o.key === r.key)) out.push({ key: r.key, show: r.show !== false });
  }
  for (const [key, show] of LEVEL_READINGS) if (!out.some((o) => o.key === key)) out.push({ key, show });
  return out;
}

export class PeakHold {
  constructor(now = Date.now()) { this.reset(now); }
  add(db, now = Date.now()) {
    if (db == null || !Number.isFinite(db)) return;
    if (this.db == null || db > this.db) { this.db = db; this.at = now; }
  }
  reset(now = Date.now()) { this.db = null; this.at = null; this.since = now; }
  get() { return { db: this.db, at: this.at, since: this.since }; }
}

export const LEVEL_SOURCES = ['osm', 'analyzer'];

/**
 * The Level meter's data, from whichever source is chosen in settings
 * (settings.levelSource: 'osm' | 'analyzer'). Same shape either way, plus `kind`.
 */
export function pickLevel(levelSource, osmState, analyzerState) {
  const kind = levelSource === 'analyzer' ? 'analyzer' : 'osm';
  const s = (kind === 'analyzer' ? analyzerState : osmState) || {};
  return {
    kind,
    label: kind === 'analyzer' ? 'Room Analyzer' : 'Open Sound Meter',
    enabled: Boolean(s.enabled),
    connected: Boolean(s.connected),
    error: s.error || null,
    source: s.source || null,
    host: s.host || null,
    curve: s.curve || 'A',
    time: s.time || 'Slow',
    spl: s.spl ?? null,
    fast: s.fast ?? null,
    leq: s.leq ?? null,
    leq1: s.leq1 ?? null,
    max1: s.max1 ?? null,
    leqMinutes: s.leqMinutes || 15,
    leqs: s.leqs || null,
    // Open Sound Meter does its own calibration; the Room Analyzer says whether it's calibrated.
    calibrated: kind === 'analyzer' ? s.calibrated ?? null : true,
    peakDbfs: kind === 'analyzer' ? s.peakDbfs ?? null : null,
    max: s.max || null, // the loudest reading (curve and time above) since Reset
    maxAS: s.maxAS || null, // the loudest A-weighted Slow reading since Reset, whatever the meter is set to
    peak: s.peak || null, // the waveform's true peak since Reset (Room Analyzer only)
    peakCurve: s.peakCurve || null,
    warn: s.warn || 95,
    alarm: s.alarm || 100,
  };
}
