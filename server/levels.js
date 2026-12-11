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
    warn: s.warn || 95,
    alarm: s.alarm || 100,
  };
}
