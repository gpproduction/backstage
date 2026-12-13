// Sound levels for each service, kept with its recorded times in service history.
//
// Once a second, during a Planning Center service time (from its start to its end, and on
// past the end while ProPresenter is still on one of its items), the Level meter's reading
// (Open Sound Meter or the Room Analyzer, whichever feeds it) is added up here. Every minute,
// and when the service ends, the totals are saved to db.live[planId][planTimeId].sound:
//   { seconds, energy, peak, peakAt, overWarn, overAlarm, warn, alarm, source }
// so a restart mid-service only loses the last minute. Production tests are never recorded.
// While ProPresenter is on one of the service's items, the same reading is also added to that
// item's own tally in db.live[planId][planTimeId].soundItems[itemId], so History can show an
// average per item and per section (the items under each heading).
import * as store from './store.js';
import * as sync from './sync.js';
import { currentWindow, planSnapshot } from './live.js';

const FLUSH_MS = 60_000;
const MIN_SECONDS = 60; // less than a minute of levels isn't worth showing
export const MIN_ITEM_SECONDS = 10; // an item or section needs this much to get an average

/** A fresh tally. */
export const emptyTally = () => ({ seconds: 0, energy: 0, peak: null, peakAt: null, overWarn: 0, overAlarm: 0 });

/** Add one once-a-second reading (dB) to a tally. Readings that are missing are skipped. */
export function addReading(t, spl, { warn, alarm }, now) {
  if (spl == null || !Number.isFinite(spl)) return t;
  t.seconds += 1;
  t.energy += 10 ** (spl / 10);
  if (t.peak == null || spl > t.peak) { t.peak = spl; t.peakAt = now; }
  if (spl >= warn) t.overWarn += 1;
  if (spl >= alarm) t.overAlarm += 1;
  return t;
}

/** Add a tally into what's already saved for a service (or start it). */
export function mergeTally(saved, t, extra = {}) {
  const s = saved || emptyTally();
  const out = {
    ...s, ...extra,
    seconds: s.seconds + t.seconds,
    energy: s.energy + t.energy,
    overWarn: s.overWarn + t.overWarn,
    overAlarm: s.overAlarm + t.overAlarm,
  };
  if (t.peak != null && (s.peak == null || t.peak > s.peak)) { out.peak = t.peak; out.peakAt = t.peakAt; }
  return out;
}

const r1 = (v) => Math.round(v * 10) / 10;

/** What History shows: LAeq over the service, its peak, and minutes over amber / red. */
export function soundSummary(sound) {
  if (!sound || sound.seconds < MIN_SECONDS) return null;
  return {
    leq: r1(10 * Math.log10(sound.energy / sound.seconds)),
    peak: sound.peak == null ? null : r1(sound.peak),
    peakAt: sound.peakAt || null,
    minutes: Math.round(sound.seconds / 60),
    overWarnMin: Math.round(sound.overWarn / 60),
    overAlarmMin: Math.round(sound.overAlarm / 60),
    warn: sound.warn ?? null,
    alarm: sound.alarm ?? null,
    curve: sound.curve || 'A',
    source: sound.source || null,
  };
}

/** The average for one item or section: { leq, peak, seconds }, or null if too short. */
export function itemSoundSummary(t) {
  if (!t || !t.seconds || t.seconds < MIN_ITEM_SECONDS) return null;
  return { leq: r1(10 * Math.log10(t.energy / t.seconds)), peak: t.peak == null ? null : r1(t.peak), seconds: t.seconds };
}

/** Add several tallies together (a section is the sum of its items, energy and all). */
export function sumTallies(list) {
  let out = null;
  for (const t of list) if (t && t.seconds) out = mergeTally(out, t);
  return out;
}

/** Is this second part of the service (not the walk-in or walk-out)? */
export function counts(win, liveCurrent, now) {
  if (!win || win.test) return false;
  if (now >= win.start && now <= win.end) return true;
  // Running long: keep counting while ProPresenter is still on one of this service's items.
  return now > win.end && liveCurrent?.planTimeId === win.id;
}

// ---- runtime -------------------------------------------------------------------------

let pending = null; // { planId, planTimeId, tally, items: {itemId: tally}, extra }
let lastFlush = 0;

/** Save what's been added up so far (also called on shutdown). */
export function flush(now = Date.now()) {
  lastFlush = now;
  const p = pending;
  pending = null;
  if (!p || !p.tally.seconds) return;
  const detail = sync.getActive();
  store.update((d) => {
    const rec = (((d.live ??= {})[p.planId] ??= {})[p.planTimeId] ??= { items: {}, segments: [] });
    rec.sound = mergeTally(rec.sound, p.tally, p.extra);
    const items = (rec.soundItems ??= {});
    for (const [id, t] of Object.entries(p.items || {})) if (t.seconds) items[id] = mergeTally(items[id], t);
    // Keep a copy of the plan for History, as item timing does.
    if (detail?.plan.id === p.planId) (d.history ??= {})[p.planId] = planSnapshot(detail);
  }, { topic: 'live' });
}

/** One second: read the Level meter and add it to this service's tally. */
export function sample(getLevel, now = Date.now()) {
  const db = store.get();
  const detail = sync.getActive();
  const win = currentWindow(db, detail, now);
  const on = counts(win, db.liveCurrent, now);
  const key = on ? `${detail.plan.id}/${win.id}` : null;
  if (pending && (!on || `${pending.planId}/${pending.planTimeId}` !== key)) flush(now); // service ended or changed
  if (on) {
    const l = getLevel();
    if (l?.connected && l.spl != null) {
      pending ??= { planId: detail.plan.id, planTimeId: win.id, tally: emptyTally(), items: {}, extra: {} };
      const lim = { warn: l.warn, alarm: l.alarm };
      addReading(pending.tally, l.spl, lim, now);
      const cur = db.liveCurrent;
      if (cur?.itemId && cur.planId === pending.planId && cur.planTimeId === pending.planTimeId) {
        addReading((pending.items[cur.itemId] ??= emptyTally()), l.spl, lim, now);
      }
      pending.extra = { warn: l.warn, alarm: l.alarm, curve: l.curve, source: l.label };
    }
  }
  if (pending && now - lastFlush >= FLUSH_MS) flush(now);
}

export function start(getLevel) {
  lastFlush = Date.now();
  setInterval(() => { try { sample(getLevel); } catch (err) { console.warn('[servicelevels]', err.message); } }, 1000);
}
