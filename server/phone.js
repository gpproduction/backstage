// The phone app (/phone): which cards the Now tab shows, in what order (Admin → Settings → Phone app).

/** Every card the Now tab can show, in the default order, and whether it shows by default. */
export const PHONE_CARDS = [
  { id: 'problems', show: true },
  { id: 'current', show: true },
  { id: 'next', show: true },
  { id: 'level', show: true },
  { id: 'sofar', show: true },
  { id: 'stream', show: true },
  { id: 'recording', show: true },
  { id: 'order', show: false },
  { id: 'times', show: true },
];

/**
 * A saved card list made safe: known ids only, each once, in the saved order, with any card that
 * isn't in the saved list added at the end with its default. Nothing saved gives the defaults.
 */
export function phoneCards(saved) {
  const known = new Map(PHONE_CARDS.map((c) => [c.id, c]));
  const out = [];
  for (const c of Array.isArray(saved) ? saved : []) {
    const id = String(c?.id ?? '');
    if (!known.has(id) || out.some((o) => o.id === id)) continue;
    out.push({ id, show: c.show !== false });
  }
  for (const c of PHONE_CARDS) if (!out.some((o) => o.id === c.id)) out.push({ ...c });
  return out;
}

/** What the phone page needs from the settings. */
export function phoneSettings(saved = {}) {
  return {
    station: String(saved.station ?? 'Director').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 24),
    cards: phoneCards(saved.cards),
    monitorAll: saved.monitorAll !== false,
  };
}
