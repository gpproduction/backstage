// Shared alert list (Production Monitor now; Room Analyzer alerts later). Screens show recent alerts
// as a banner; an optional webhook URL (Admin → Production Monitor) gets each one as JSON,
// so it can reach a phone through Slack, ntfy, Pushover, Home Assistant and so on.
import { EventEmitter } from 'node:events';
import * as store from './store.js';

export const events = new EventEmitter();
const KEEP = 50;
// How long an alert stays in the banner. A newer alert for the same device (for example "Back online")
// replaces the older one on screen; the Production Monitor page shows anything still down.
const SHOW_MS = { critical: 10 * 60_000, warn: 5 * 60_000, ok: 60_000 };
let list = []; // newest first
let seq = 0;

/** { source, level: 'critical'|'warn'|'ok', kind, title, message, device? } */
export function raise(a) {
  seq += 1;
  const alert = { id: `${Date.now()}-${seq}`, at: Date.now(), until: Date.now() + (SHOW_MS[a.level] || 60_000), ...a };
  list = [alert, ...list].slice(0, KEEP);
  events.emit('change', recent());
  events.emit('alert', alert); // phone notifications
  const url = store.get().settings.monitor?.webhookUrl;
  if (url && /^https?:\/\//.test(url)) {
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: alert.title, message: alert.message, level: alert.level, kind: alert.kind, device: alert.device || null, at: new Date(alert.at).toISOString(), source: alert.source || 'backstage', text: `${alert.title}: ${alert.message}` }),
      signal: AbortSignal.timeout(5000),
    }).catch((err) => console.warn('[alerts] webhook failed:', err.message));
  }
  return alert;
}

/** Alerts still worth showing. */
export function recent(now = Date.now()) {
  return list.filter((a) => a.until > now);
}

/**
 * What Front of House shows, from Admin → Production Monitor:
 *   'down' (default): production devices going down, and coming back
 *   'all': those plus network events (several devices dropping at once)
 *   'off': nothing
 * The Production Monitor page and the webhook always get everything.
 */
export function forFoh(all = recent(), mode = store.get().settings.monitor?.fohAlerts || 'down') {
  if (mode === 'off') return [];
  if (mode === 'all') return all;
  return all.filter((a) => a.kind === 'down' || a.kind === 'recovered');
}

export function _reset() { list = []; }
