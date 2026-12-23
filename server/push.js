// Phone notifications (Web Push), for the phone app added to the Home Screen.
//
// iPhone (iOS 16.4 or later) shows these for a Home Screen web app opened over https, such as the
// NAS's Tailscale address. Backstage sends each one to the phone's push service (Apple's, for an
// iPhone), signed with a key pair of its own that it makes once and keeps in the data folder. The
// phone doesn't need to reach Backstage to get them, only to open the app.
//
// What sends one: a chat message to the phone's station or to everyone (not one the phone sent),
// and a Production Monitor alert. Each phone chooses which in its Settings.
import webpush from 'web-push';
import * as store from './store.js';

// Who Backstage is, for the push services (required by the standard; never shown on the phone).
const SUBJECT = 'https://growpoint.church';
const MAX_SUBS = 20;
const KINDS = ['chat', 'monitor'];

/** Backstage's own key pair, made the first time it's needed. */
function vapid() {
  let k = store.get().push?.vapid;
  if (!k?.publicKey || !k?.privateKey) {
    k = webpush.generateVAPIDKeys();
    store.update((db) => { db.push ??= {}; db.push.vapid = k; }, { topic: 'push' });
  }
  return k;
}

export const publicKey = () => vapid().publicKey;

const subs = () => (Array.isArray(store.get().push?.subs) ? store.get().push.subs : []);
const cleanPrefs = (p = {}) => Object.fromEntries(KINDS.map((k) => [k, p?.[k] !== false]));

/** Whether a subscription from the browser looks right. */
function validSub(s) {
  try {
    const u = new URL(s?.endpoint);
    return u.protocol === 'https:' && s.endpoint.length <= 1000
      && typeof s.keys?.p256dh === 'string' && s.keys.p256dh.length <= 200
      && typeof s.keys?.auth === 'string' && s.keys.auth.length <= 100;
  } catch { return false; }
}

/** Add or update a phone. Returns { prefs } or { error }. */
export function subscribe(sub, prefs, now = Date.now()) {
  if (!validSub(sub)) return { error: 'That phone didn’t give a usable notification address. Turn notifications off and on again.' };
  const entry = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, prefs: cleanPrefs(prefs), at: now };
  store.update((db) => {
    db.push ??= {};
    const list = (Array.isArray(db.push.subs) ? db.push.subs : []).filter((x) => x.endpoint !== sub.endpoint);
    list.push(entry);
    db.push.subs = list.slice(-MAX_SUBS); // the oldest drop off past 20 phones
  }, { topic: 'push' });
  return { prefs: entry.prefs };
}

export function unsubscribe(endpoint) {
  store.update((db) => {
    if (Array.isArray(db.push?.subs)) db.push.subs = db.push.subs.filter((x) => x.endpoint !== endpoint);
  }, { topic: 'push' });
}

/** This phone's choices, or null if it isn't signed up. */
export function prefsFor(endpoint) {
  return subs().find((x) => x.endpoint === endpoint)?.prefs || null;
}

/** Send to every phone that wants this kind (or to one endpoint). Never throws. */
export async function notify(kind, { title, body, tag, url = '/phone/' }, { only } = {}) {
  const k = vapid();
  const targets = subs().filter((s) => (only ? s.endpoint === only : s.prefs?.[kind] !== false));
  const payload = JSON.stringify({ title: String(title).slice(0, 120), body: String(body || '').slice(0, 300), tag, url });
  const gone = [];
  await Promise.all(targets.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, {
        TTL: kind === 'chat' ? 3600 : 1800, // not worth showing hours later
        urgency: 'high',
        vapidDetails: { subject: SUBJECT, publicKey: k.publicKey, privateKey: k.privateKey },
        timeout: 8000,
      });
    } catch (err) {
      if (err?.statusCode === 404 || err?.statusCode === 410) gone.push(s.endpoint); // phone turned them off
      else console.warn('[push] send failed:', err?.statusCode || '', err?.body || err?.message || err);
    }
  }));
  if (gone.length) store.update((db) => { db.push.subs = db.push.subs.filter((x) => !gone.includes(x.endpoint)); }, { topic: 'push' });
  return { sent: targets.length - gone.length, total: targets.length };
}

/** A new chat message: tell phones, unless the phone's own station sent it. */
export function onChat(message) {
  const station = String(store.get().settings.phone?.station || 'Director');
  if (!message || message.from === station) return;
  if (message.to !== 'all' && message.to !== station) return;
  notify('chat', {
    title: message.to === 'all' ? `${message.from} to everyone` : `${message.from} to you`,
    body: message.text,
    tag: `chat-${message.id}`,
    url: '/phone/?tab=chat',
  });
}

/** A Production Monitor alert. */
export function onAlert(a) {
  if (!a || a.source !== 'monitor') return;
  notify('monitor', { title: a.title, body: a.message, tag: `mon-${a.device || a.kind || a.id}`, url: '/phone/?tab=monitor' });
}
