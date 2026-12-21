// Production chat: short messages and one-tap cues between Front of House, Camera Control,
// the ProPresenter operator and anyone else with a station (Admin → Settings → Production chat).
//
// Reading is open on the screens' WebSocket like everything else Backstage shows. Sending needs
// either an Admin sign-in (Front of House and the /chat page) or the chat key in an
// "x-chat-key" header (Camera Control). Messages are kept with the service they happened in,
// so History can show them afterwards; screens show the last few hours.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as store from './store.js';

export const events = new EventEmitter();
export const MAX_TEXT = 280;
const KEEP = 2000; // messages kept in all (oldest dropped first)
const SHOW_MS = 12 * 3600_000; // screens show messages from the last 12 hours
const SHOW_MAX = 60; // and at most this many
export const DEFAULT_STATIONS = ['FOH', 'Cameras', 'ProPresenter', 'Stage'];
export const DEFAULT_CUES = ['Standby', 'Ready', 'Copy', 'Stretch', 'Wrap it up', 'Need help'];

const cfg = () => store.get().settings.chat || {};
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

/** Stations people can send as or to, from Admin settings. */
export function stations() {
  const list = Array.isArray(cfg().stations) ? cfg().stations.map((s) => clean(s, 24)).filter(Boolean) : [];
  return list.length ? [...new Set(list)] : DEFAULT_STATIONS;
}
export function cues() {
  const list = Array.isArray(cfg().cues) ? cfg().cues.map((s) => clean(s, 40)).filter(Boolean) : [];
  return list.length ? [...new Set(list)].slice(0, 12) : DEFAULT_CUES;
}
export const enabled = () => cfg().enabled !== false;

/** What screens get: settings they need plus the recent messages, newest first. */
export function getState(now = Date.now()) {
  const db = store.get();
  const log = db.chat || [];
  const since = Math.max(now - SHOW_MS, db.chatClearedAt || 0);
  const messages = [];
  for (let i = log.length - 1; i >= 0 && messages.length < SHOW_MAX; i -= 1) {
    if (log[i].at <= since) break;
    messages.push(log[i]);
  }
  return { enabled: enabled(), stations: stations(), cues: cues(), messages };
}

/** Messages saved with one service, oldest first (for History). */
export function forPlan(planId) {
  return (store.get().chat || []).filter((m) => m.planId === planId);
}

function emit() { events.emit('change', getState()); }

/**
 * Add a message. `context` is where the service is: { planId, planTimeId, item } (any may be null).
 * Returns { message } or { error, status }.
 */
export function send({ from, to = 'all', text, cue = false } = {}, context = {}, now = Date.now()) {
  if (!enabled()) return { status: 403, error: 'Production chat is turned off (Admin → Settings → Production chat).' };
  const st = stations();
  const sender = clean(from, 24);
  if (!st.includes(sender)) return { status: 400, error: `Choose which station you are (${st.join(', ')}).` };
  const target = to === 'all' || to == null ? 'all' : clean(to, 24);
  if (target !== 'all' && !st.includes(target)) return { status: 400, error: `There's no station called “${target}”.` };
  if (target === sender) return { status: 400, error: 'Send it to everyone or to another station.' };
  const body = clean(text, MAX_TEXT);
  if (!body) return { status: 400, error: 'Type a message first.' };
  const message = {
    id: `${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    at: now, from: sender, to: target, text: body, cue: Boolean(cue),
    planId: context.planId || null, planTimeId: context.planTimeId || null, item: context.item ? clean(context.item, 120) : null,
    acks: {},
  };
  store.update((db) => {
    db.chat ??= [];
    db.chat.push(message);
    if (db.chat.length > KEEP) db.chat.splice(0, db.chat.length - KEEP);
  }, { topic: 'chat' });
  emit();
  return { message };
}

/** A station says it has seen a message ("Got it"). */
export function ack(id, from, now = Date.now()) {
  const who = clean(from, 24);
  if (!stations().includes(who)) return { status: 400, error: 'Choose which station you are first.' };
  let found = null;
  store.update((db) => {
    found = (db.chat || []).find((m) => m.id === id) || null;
    if (found && found.from !== who && !found.acks[who]) found.acks[who] = now;
  }, { topic: 'chat' });
  if (!found) return { status: 404, error: 'That message is gone.' };
  emit();
  return { message: found };
}

/** Empty the screens (Admin). Messages stay in History. */
export function clearScreens(now = Date.now()) {
  store.update((db) => { db.chatClearedAt = now; }, { topic: 'chat' });
  emit();
}

export function checkKey(provided) {
  const expected = cfg().key;
  if (!expected || typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export const newKey = () => crypto.randomBytes(18).toString('base64url');
