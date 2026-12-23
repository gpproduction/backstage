import './env.js'; // must be first: loads .env before other modules read process.env
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';

import * as store from './store.js';
import * as auth from './auth.js';
import * as pco from './pco.js';
import * as sync from './sync.js';
import * as pp from './propresenter.js';
import * as demo from './demo.js';
import * as live from './live.js';
import * as media from './media.js';
import * as unifi from './unifi.js';
import * as osm from './osm.js';
import * as spotify from './spotify.js';
import * as studiolive from './studiolive.js';
import * as autoupdate from './autoupdate.js';
import * as analyzer from './analyzer.js';
import * as monitor from './monitor.js';
import * as alerts from './alerts.js';
import * as chat from './chat.js';
import { phoneSettings } from './phone.js';
import * as serviceLevels from './servicelevels.js';
import { pickLevel, levelReadings } from './levels.js';
import { routeUpgrades } from './wsroutes.js';
import { historyList, historyDetail, historyTrends, historyCsv } from './history.js';
import { buildAnnouncements, isAnnouncementItem } from './announcements.js';
import { buildRoster, assignmentChanges, FIELDS, visibilityKey } from './roster.js';
import * as push from './push.js';
import * as discovery from './discovery.js';
const SCOPES = ['worship', 'pastor'];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
// Changes every server start; dashboards reload themselves when they see a new one
// so updates to the app reach the TVs without anyone touching them.
const BOOT_ID = crypto.randomBytes(6).toString('hex');

// --- first-run seeding for demo mode -----------------------------------------
if (pco.isDemo() && !store.get().devices.length) {
  store.update((db) => {
    db.devices = demo.seedDevices();
    db.defaults = Object.fromEntries(Object.entries(demo.seedAssignments()).map(([k, v]) => [`p:${k}`, v]));
    db.settings.pco.serviceTypeIds = ['st1'];
    db.settings.pco.teamIds = ['t1', 't2'];
    const past = demo.seedHistory();
    Object.assign(db.live, past.live);
    db.history = { ...(db.history || {}), ...past.history };
    db.chat = demo.seedChat(past.history);
  });
}
auth.bootstrapPassword();
// Production chat: make Camera Control's key the first time.
if (!store.get().settings.chat?.key) store.update((db) => { db.settings.chat.key = chat.newKey(); });

// --- dashboard payload ---------------------------------------------------------
// Mark people who have badged in through UniFi Access today.
function withArrivals(teams) {
  return teams.map((t) => ({
    ...t,
    members: t.members.map((m) => ({ ...m, arrivedAt: unifi.arrivalFor(m.name)?.ts || null })),
  }));
}

function dashboardState() {
  const db = store.get();
  const detail = sync.getActive();
  const roster = buildRoster(detail, db);
  const { display } = db.settings;
  const leaderCats = String(db.settings.pco.leaderNoteCategories || '').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
  const useNative = db.settings.pco.useNativeLeaders !== false;
  const ann = db.settings.display.announcements || {};
  // With the Announcements box on, announcement details move out of the order of service.
  // (Only when the box takes them from the items; with "plan notes only" they stay in the order.)
  const moveAnnouncements = ann.enabled && ann.hideInOrder !== false && (ann.source || 'both') !== 'notes';
  const songCfg = display.songNotes || {};
  const songCats = String(songCfg.noteCategories || '').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
  const items = (detail?.items || []).map(({ notes, leaders, ...item }) => ({
    ...item,
    description: moveAnnouncements && isAnnouncementItem(item) ? null : item.description,
    // Song notes ("Tag the bridge 2x"): the song's description plus any chosen item-note columns.
    songNote: songCfg.enabled !== false && item.type === 'song'
      ? [item.description, ...(notes || []).filter((n) => songCats.includes(String(n.category).toLowerCase())).map((n) => n.content)]
        .map((t) => String(t || '').trim()).filter(Boolean).join('\n') || null
      : null,
    // Planning Center's own Leader column (people/positions), when it has someone…
    leaders: useNative && leaders?.length ? leaders : [],
    // …otherwise the chosen item-note column as text (e.g. a custom "Lead" column).
    leader: (useNative && leaders?.length) ? null
      : (notes || []).filter((n) => leaderCats.includes(String(n.category).toLowerCase())).map((n) => n.content.trim()).filter(Boolean).join(', ') || null,
  }));
  return {
    bootId: BOOT_ID,
    generatedAt: new Date().toISOString(),
    display,
    showTimers: display.showTimers && (db.settings.propresenter.enabled || pco.isDemo()),
    // Status dot: ProPresenter is in use (timers, live item, live timing) even when its timers aren't shown.
    propresenterEnabled: Boolean(db.settings.propresenter.enabled || pco.isDemo()),
    plan: detail ? { ...detail.plan, items } : null,
    serverTime: Date.now(), // lets dashboards correct for clock drift on the live timer
    sound: { ...db.settings.sound, levelReadings: levelReadings(db.settings.sound?.levelReadings) }, // which tools the sound desk page shows, and the Level readings
    phone: phoneSettings(db.settings.phone), // the phone app: chat station, Now cards
    announcements: { enabled: Boolean(ann.enabled), groups: ann.enabled ? buildAnnouncements(detail, ann) : [] },
    live: live.summary(detail, db),
    teams: withArrivals(roster.teams),
    unifi: unifi.getState(),
    conflicts: roster.conflicts,
    pco: sync.getStatus(),
  };
}

// --- HTTP ----------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
// If a reverse proxy on this machine is ever put in front (it sets X-Forwarded-*),
// trusting loopback lets req.ip / req.secure reflect the real visitor. Harmless otherwise.
app.set('trust proxy', 'loopback');
// --- logo (custom upload in DATA_DIR, else the bundled GrowPoint logo) ----------------
const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
const DEFAULT_LOGO = path.join(__dirname, '..', 'public', 'img', 'growpoint-logo.png');
function customLogoPath() {
  for (const ext of Object.values(LOGO_TYPES)) {
    const p = path.join(store.DATA_DIR, `logo.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
app.get('/branding/logo', (req, res) => {
  // Locked-down CSP so an uploaded SVG can never run script if opened directly.
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(customLogoPath() || DEFAULT_LOGO);
});
app.post('/api/admin/logo', auth.requireAdmin, express.json({ limit: '4mb' }), (req, res) => {
  const m = /^data:([\w/+.-]+);base64,(.+)$/.exec(req.body?.dataUrl || '');
  const ext = m && LOGO_TYPES[m[1]];
  if (!ext) return res.status(400).json({ error: 'Upload a PNG, JPG, WebP or SVG image' });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3 * 1024 * 1024) return res.status(400).json({ error: 'Logo must be under 3 MB' });
  const old = customLogoPath();
  if (old) fs.unlinkSync(old);
  fs.mkdirSync(store.DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(store.DATA_DIR, `logo.${ext}`), buf);
  store.update((db) => { db.settings.display.logoVersion = Date.now(); }, { topic: 'settings' });
  res.json({ ok: true });
});
app.delete('/api/admin/logo', auth.requireAdmin, (req, res) => {
  const old = customLogoPath();
  if (old) fs.unlinkSync(old);
  store.update((db) => { db.settings.display.logoVersion = Date.now(); }, { topic: 'settings' });
  res.json({ ok: true });
});

app.use(express.json({ limit: '1mb' }));

app.get('/', (req, res) => res.redirect('/dashboard/'));
// Friendly names: /backstage → the green room screen, /foh → Front of House (sound desk).
// The original /dashboard/ and /sound/ links keep working.
const keepQuery = (req) => (req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '');
app.get(['/backstage', '/backstage/'], (req, res) => res.redirect(`/dashboard/${keepQuery(req)}`));
app.get(['/foh', '/foh/'], (req, res) => res.redirect(`/sound/${keepQuery(req)}`));
app.get('/phone', (req, res, next) => (req.originalUrl.split('?')[0] === '/phone' ? res.redirect(`/phone/${keepQuery(req)}`) : next()));
app.get('/monitor', (req, res, next) => (req.originalUrl.split('?')[0] === '/monitor' ? res.redirect(`/monitor/${keepQuery(req)}`) : next()));

// Production Monitor: read-only, like the other screens (the device list is edited in admin).
app.get('/api/monitor/status', (req, res) => res.set('Cache-Control', 'no-store').json({ ...monitor.getStatus(), alerts: alerts.recent(), theme: store.get().settings.monitor?.theme || 'growpoint', timezone: store.get().settings.display.timezone }));
app.get('/api/monitor/events', (req, res) => res.set('Cache-Control', 'no-store').json(monitor.getEvents(Math.min(30, Math.max(1, Number(req.query.days) || 1)), 2000)));
app.get(['/monitor/events.csv', '/api/monitor/events.csv'], (req, res) => {
  const days = req.query.days ? Math.max(1, Number(req.query.days) || 1) : null;
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="production-monitor-events.csv"');
  res.send(monitor.csv(days));
});
app.get('/api/alerts', (req, res) => res.json(alerts.recent()));

// --- production chat (server/chat.js) ------------------------------------------------
// Sending needs an Admin sign-in (Front of House, /chat) or the chat key (Camera Control).
const chatAuth = (req, res, next) => {
  if (auth.isValidSession(req) || chat.checkKey(req.headers['x-chat-key'])) return next();
  res.status(401).json({ error: req.headers['x-chat-key']
    ? "That chat key isn't right. Copy it again from Backstage, Admin → Production chat."
    : 'Sign in with the admin password to send messages.' });
};
function chatContext() {
  const db = store.get();
  const detail = sync.getActive();
  const cur = db.liveCurrent;
  const item = cur && detail?.plan.id === cur.planId ? detail.items.find((i) => i.id === cur.itemId)?.title : null;
  return { planId: cur?.planId || detail?.plan.id || null, planTimeId: cur?.planTimeId || null, item };
}
app.get('/api/chat', (req, res) => res.set('Cache-Control', 'no-store').json(chat.getState()));
app.post('/api/chat', chatAuth, (req, res) => {
  const r = chat.send(req.body || {}, chatContext());
  r.error ? res.status(r.status).json({ error: r.error }) : res.json(r.message);
});
app.post('/api/chat/:id/ack', chatAuth, (req, res) => {
  const r = chat.ack(req.params.id, req.body?.from);
  r.error ? res.status(r.status).json({ error: r.error }) : res.json(r.message);
});
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

auth.routes(app);

// App version (from package.json) so it's easy to confirm an update actually took.
const VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
const COMMIT = (process.env.APP_COMMIT || '').slice(0, 7) || null;
// The Room Analyzer Mac app: a short address to type on the FOH Mac, always the newest release.
app.get('/download/room-analyzer', (req, res) => res.redirect(302, analyzer.DOWNLOAD_URL));
app.get('/api/health', (req, res) => res.json({ ok: true, version: VERSION, commit: COMMIT, bootId: BOOT_ID }));
app.get('/api/dashboard', (req, res) => res.json({ ...dashboardState(), propresenter: pp.getState(), media: media.getState(), osm: osm.getState(), analyzer: analyzer.getState(), level: levelState(), spotify: spotify.getState() }));

// Sound desk: Spotify controls need an admin sign-in (viewing doesn't).
// Level → Reset: start Max and Peak again (both sources, so switching keeps it fair). Anyone at the
// desk can do this without signing in: it only restarts two readings.
app.post('/api/sound/level/reset-peak', (req, res) => {
  const now = Date.now();
  osm.resetPeak(now);
  analyzer.resetPeak(now);
  broadcast('level', levelState());
  res.json({ ok: true });
});
// The playlists Front of House may play: all of them, or only those ticked in Admin → Spotify.
// (Spotify's Web API has no playlist folders, so the choice is per playlist.)
const fohPlaylists = () => {
  const list = store.get().settings.spotify?.fohPlaylists;
  return Array.isArray(list) ? new Set(list) : null;
};
app.post('/api/sound/spotify/:action', auth.requireAdmin, async (req, res) => {
  const allowed = fohPlaylists();
  const ctx = req.body?.contextUri;
  if (allowed && ctx && !allowed.has(ctx)) return res.status(403).json({ error: 'That playlist isn’t one of the playlists chosen for Front of House in Admin → Spotify.' });
  try { res.json(await spotify.control(req.params.action, req.body || {})); } catch (err) { res.status(400).json({ error: err.message }); }
});
app.get('/api/sound/spotify-devices', auth.requireAdmin, async (req, res) => {
  try { res.json(await spotify.devices()); } catch (err) { res.status(400).json({ error: err.message }); }
});
app.get('/api/sound/spotify-playlists', auth.requireAdmin, async (req, res) => {
  try {
    const allowed = fohPlaylists();
    const all = await spotify.playlists();
    res.json(allowed ? all.filter((p) => allowed.has(p.uri)) : all);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// Front of House cards, and the Backstage screens its sidebar can link to.
const SOUND_TOOLS = ['now', 'next', 'level', 'rta', 'spectrogram', 'chat', 'spotify', 'timers', 'recording', 'announcements', 'order', 'roster'];
const SIDEBAR_SCREENS = ['backstage', 'chat', 'monitor', 'phone', 'admin'];

const admin = express.Router();
admin.use(auth.requireAdmin);

// Phone notifications (server/push.js): the phone signs up with the admin sign-in, like chat.
admin.get('/push/key', (req, res) => res.json({ publicKey: push.publicKey() }));
admin.post('/push/subscribe', (req, res) => {
  const out = push.subscribe(req.body?.subscription, req.body?.prefs);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(out);
});
admin.post('/push/status', (req, res) => res.json({ prefs: push.prefsFor(String(req.body?.endpoint || '')) }));
admin.post('/push/unsubscribe', (req, res) => { push.unsubscribe(String(req.body?.endpoint || '')); res.json({ ok: true }); });
admin.post('/push/test', async (req, res) => {
  const endpoint = String(req.body?.endpoint || '');
  if (!push.prefsFor(endpoint)) return res.status(404).json({ error: 'This phone isn’t signed up for notifications. Turn them on first.' });
  const out = await push.notify(() => true, { title: 'Backstage', body: 'Notifications work on this phone.', tag: 'test', url: '/phone/' }, { only: endpoint });
  if (!out.sent) return res.status(502).json({ error: 'The phone’s push service didn’t take it. Turn notifications off and on again, then try once more.' });
  res.json({ ok: true });
});

// New devices on the network (server/discovery.js)
admin.get('/discovery', (req, res) => res.set('Cache-Control', 'no-store').json(discovery.view({ wifi: req.query.wifi === '1' })));
admin.post('/discovery/refresh', async (req, res) => {
  await discovery.poll();
  res.json(discovery.view({ wifi: Boolean(req.body?.wifi) }));
});
admin.post('/discovery/add', (req, res) => {
  const b = req.body || {};
  const group = ['Video', 'Control', 'Audio', 'Computers', 'Smart Plugs', 'Other'].includes(b.group) ? b.group : 'Other';
  const out = discovery.add(String(b.mac || ''), { name: typeof b.name === 'string' && b.name.trim() ? b.name : undefined, group, critical: Boolean(b.critical) });
  if (out.error) return res.status(409).json(out);
  res.json(out);
});
admin.post('/discovery/ignore', (req, res) => { discovery.ignore(String(req.body?.mac || ''), req.body?.ignore !== false); res.json({ ok: true }); });
admin.post('/discovery/unignore-all', (req, res) => { discovery.unignoreAll(); res.json({ ok: true }); });

admin.get('/settings', (req, res) => {
  const { settings } = store.get();
  res.json({
    ...settings,
    pco: { ...settings.pco, secret: settings.pco.secret ? '••••••••' : '', hasSecret: Boolean(settings.pco.secret), envCredentials: Boolean(process.env.PCO_APP_ID) },
    obs: { ...settings.obs, password: settings.obs.password ? '••••••••' : '', hasPassword: Boolean(settings.obs.password) },
    unifi: { ...settings.unifi, token: settings.unifi.token ? '••••••••' : '', hasToken: Boolean(settings.unifi.token) },
    discovery: { ...settings.discovery, apiKey: settings.discovery?.apiKey ? '••••••••' : '', hasApiKey: Boolean(settings.discovery?.apiKey), password: settings.discovery?.password ? '••••••••' : '', hasPassword: Boolean(settings.discovery?.password) },
    spotify: { clientId: settings.spotify.clientId, connected: Boolean(settings.spotify.refreshToken) || spotify.getState().configured, redirectUri: spotify.REDIRECT_URI, fohPlaylists: Array.isArray(settings.spotify.fohPlaylists) ? settings.spotify.fohPlaylists : null },
    admin: undefined,
    demo: pco.isDemo(),
  });
});

admin.put('/settings', (req, res) => {
  const body = req.body || {};
  if (body.phone && !phoneSettings({ ...store.get().settings.phone, ...body.phone }).station) {
    return res.status(400).json({ error: 'Give the phone a station name for chat, like Director.' });
  }
  store.update((db) => {
    const s = db.settings;
    if (body.pco) {
      const { secret, hasSecret, envCredentials, ...rest } = body.pco;
      Object.assign(s.pco, rest);
      if (secret && !secret.startsWith('••')) s.pco.secret = secret;
    }
    if (body.propresenter) Object.assign(s.propresenter, body.propresenter);
    if (body.display) Object.assign(s.display, body.display);
    if (body.live) Object.assign(s.live, body.live);
    if (body.hyperdeck) Object.assign(s.hyperdeck, body.hyperdeck);
    if (body.osm) Object.assign(s.osm, body.osm);
    if (body.sound) {
      // 'numbers' (the old Level numbers tool) is gone: its readings are in the Level section now.
      const allowed = SOUND_TOOLS;
      if (body.sound.tools) s.sound.tools = [...new Set(body.sound.tools.filter((t) => allowed.includes(t)))];
      // Where each card sits, from dragging them on Front of House: { left: [...], mid: [...], right: [...] }.
      if (body.sound.layout === null) delete s.sound.layout;
      else if (body.sound.layout && typeof body.sound.layout === 'object') {
        const seen = new Set();
        const col = (v) => (Array.isArray(v) ? v.filter((t) => allowed.includes(t) && !seen.has(t) && seen.add(t)) : []);
        s.sound.layout = { left: col(body.sound.layout.left), mid: col(body.sound.layout.mid), right: col(body.sound.layout.right) };
      }
      // The sidebar on Front of House: which Backstage screens, and extra links (web pages only).
      if (body.sound.sidebar && typeof body.sound.sidebar === 'object') {
        const sb = body.sound.sidebar;
        const screens = Array.isArray(sb.screens) ? [...new Set(sb.screens.filter((x) => SIDEBAR_SCREENS.includes(x)))] : s.sound.sidebar?.screens ?? SIDEBAR_SCREENS;
        let links = s.sound.sidebar?.links ?? [];
        if (Array.isArray(sb.links)) {
          links = [];
          for (const l of sb.links.slice(0, 12)) {
            const name = String(l?.name ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 40);
            let url;
            try { url = new URL(String(l?.url ?? '').trim()); } catch { url = null; }
            if (!name && !l?.url) continue;
            if (!name) return res.status(400).json({ error: 'Give each sidebar link a name.' });
            if (!url || !['http:', 'https:'].includes(url.protocol)) return res.status(400).json({ error: `The link for “${name}” needs a full web address, starting with http:// or https://.` });
            links.push({ name, url: url.href });
          }
        }
        s.sound.sidebar = { screens, links };
      }
      if (['growpoint', 'pco-dark', 'pco-light'].includes(body.sound.theme)) s.sound.theme = body.sound.theme;
      if (typeof body.sound.showServiceCountdown === 'boolean') s.sound.showServiceCountdown = body.sound.showServiceCountdown;
      if (Array.isArray(body.sound.levelReadings)) s.sound.levelReadings = levelReadings(body.sound.levelReadings);
    }
    if (body.updates && typeof body.updates.auto === 'boolean') s.updates = { ...s.updates, auto: body.updates.auto };
    if (body.levelSource && ['osm', 'analyzer'].includes(body.levelSource)) s.levelSource = body.levelSource;
    if (body.chat) {
      const c = body.chat;
      s.chat ??= {};
      if (typeof c.enabled === 'boolean') s.chat.enabled = c.enabled;
      const list = (v, n, max) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n)).filter(Boolean))].slice(0, max) : null);
      const st = list(c.stations, 24, 20);
      if (st) { if (!st.length) return res.status(400).json({ error: 'Keep at least one station.' }); s.chat.stations = st; }
      delete s.chat.cues; // cue buttons were removed
    }
    if (body.spotify && 'fohPlaylists' in body.spotify) {
      // null = every playlist; otherwise the Spotify playlist URIs Front of House may show and play.
      const v = body.spotify.fohPlaylists;
      if (v === null) s.spotify.fohPlaylists = null;
      else if (Array.isArray(v)) s.spotify.fohPlaylists = [...new Set(v.map(String).filter((u) => /^spotify:playlist:[A-Za-z0-9]{1,64}$/.test(u)))].slice(0, 500);
    }
    if (body.phone) s.phone = phoneSettings({ ...s.phone, ...body.phone });
    if (body.monitor) {
      const mo = body.monitor;
      s.monitor ??= {};
      if (typeof mo.enabled === 'boolean') s.monitor.enabled = mo.enabled;
      for (const [k, lo, hi] of [['intervalSeconds', 1, 60], ['timeoutMs', 200, 5000], ['outageAfterMisses', 1, 10], ['networkWindowSeconds', 2, 60], ['networkMinDevices', 2, 20], ['keepEventDays', 1, 90]]) {
        if (mo[k] !== undefined && Number.isFinite(Number(mo[k]))) s.monitor[k] = Math.min(hi, Math.max(lo, Math.round(Number(mo[k]))));
      }
      // A ping must give up before the next round starts.
      s.monitor.timeoutMs = Math.min(s.monitor.timeoutMs ?? 1000, Math.round((s.monitor.intervalSeconds ?? 2) * 750));
      if (typeof mo.webhookUrl === 'string') s.monitor.webhookUrl = /^https?:\/\/\S+$/.test(mo.webhookUrl.trim()) ? mo.webhookUrl.trim() : '';
      if (['growpoint', 'pco-dark', 'pco-light'].includes(mo.theme)) s.monitor.theme = mo.theme;
      if (['down', 'all', 'off'].includes(mo.fohAlerts)) s.monitor.fohAlerts = mo.fohAlerts;
      if (Array.isArray(mo.devices)) {
        const ipv4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
        const str = (v, n) => String(v ?? '').trim().slice(0, n);
        const bad = mo.devices.find((d) => !str(d?.name, 120) || !ipv4.test(str(d?.ip, 15)));
        if (bad) return res.status(400).json({ error: `Every device needs a name and an IP address like 192.168.1.15 (check “${str(bad?.name, 60) || str(bad?.ip, 15) || 'a blank row'}”).` });
        s.monitor.devices = mo.devices.slice(0, 300).map((d) => {
          const port = Number(d.port);
          return {
            name: str(d.name, 120), ip: str(d.ip, 15), group: str(d.group, 40) || 'Other', location: str(d.location, 160),
            critical: Boolean(d.critical), ...(Number.isInteger(port) && port > 0 && port < 65536 ? { port } : {}),
            ...(d.enabled === false ? { enabled: false } : {}),
            ...(discovery.normMac(d.mac) ? { mac: discovery.normMac(d.mac) } : {}), // lets Backstage follow it to a new IP
          };
        });
      }
    }
    if (body.analyzer) {
      const a = body.analyzer;
      s.analyzer ??= {};
      if (typeof a.enabled === 'boolean') s.analyzer.enabled = a.enabled;
      for (const [k, lo, hi] of [['warn', 40, 140], ['alarm', 40, 140], ['lowEndWarnDb', 0, 40], ['leqMinutes', 1, 60]]) {
        if (a[k] !== undefined && Number.isFinite(Number(a[k]))) s.analyzer[k] = Math.min(hi, Math.max(lo, Number(a[k])));
      }
      if (['1/3', '1/6'].includes(a.resolution)) s.analyzer.resolution = a.resolution;
      if (['A', 'C', 'Z'].includes(a.curve)) s.analyzer.curve = a.curve;
      if (['Slow', 'Fast'].includes(a.time)) s.analyzer.time = a.time;
      if (a.targetCurve !== undefined) s.analyzer.targetCurve = a.targetCurve ? String(a.targetCurve).slice(0, 4000) : null;
      if (s.analyzer.enabled && !s.analyzer.key) s.analyzer.key = analyzer.newKey(); // first time on: make a key
    }
    if (body.studiolive) {
      const { enabled, host, port, maxLength } = body.studiolive;
      s.studiolive ??= {};
      if (typeof enabled === 'boolean') s.studiolive.enabled = enabled;
      if (typeof host === 'string') s.studiolive.host = host.trim();
      if (port !== undefined) s.studiolive.port = Number(port) || studiolive.DEFAULT_PORT;
      if (maxLength !== undefined) s.studiolive.maxLength = Math.max(0, Number(maxLength) || 0);
    }
    if (body.unifi) {
      const { token, hasToken, ...rest } = body.unifi;
      Object.assign(s.unifi, rest);
      if (token !== undefined && !String(token).startsWith('••')) s.unifi.token = token.trim();
    }
    if (body.discovery) {
      const x = body.discovery;
      s.discovery ??= {};
      if (typeof x.enabled === 'boolean') s.discovery.enabled = x.enabled;
      if (typeof x.host === 'string') s.discovery.host = x.host.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').slice(0, 120);
      if (x.port !== undefined) { const n = Number(x.port); s.discovery.port = Number.isInteger(n) && n > 0 && n < 65536 ? n : 443; }
      if (typeof x.site === 'string') s.discovery.site = x.site.trim().slice(0, 60) || 'default';
      if (typeof x.apiKey === 'string' && !x.apiKey.startsWith('••')) s.discovery.apiKey = x.apiKey.trim();
      if (typeof x.username === 'string') s.discovery.username = x.username.trim().slice(0, 120);
      if (typeof x.password === 'string' && !x.password.startsWith('••')) s.discovery.password = x.password.slice(0, 200);
      if (typeof x.autoAdd === 'boolean') {
        if (x.autoAdd && !s.discovery.autoAdd) s.discovery.autoAddSince = Date.now() / 1000; // only devices that join from now on
        s.discovery.autoAdd = x.autoAdd;
      }
    }
    if (body.obs) {
      const { password, hasPassword, ...rest } = body.obs;
      Object.assign(s.obs, rest);
      if (password !== undefined && !String(password).startsWith('••')) s.obs.password = password;
    }
  }, { topic: 'settings' });
  if (body.pco) sync.restart();
  if (body.propresenter) pp.kick();
  if (body.hyperdeck) media.restart(['hyperdeck']);
  if (body.obs) media.restart(['obs']);
  if (body.unifi) unifi.restart();
  if (body.discovery) discovery.restart();
  if (body.osm) osm.restart();
  if (body.analyzer) analyzer.restart();
  if (body.monitor) { monitor.restart(); broadcast('alerts', alerts.forFoh()); }
  if (body.chat || body.phone) broadcast('chat', chat.getState()); // the phone's station is a chat station too
  if (body.levelSource || body.analyzer || body.osm) broadcast('level', levelState()); // Level meter may have changed source
  res.json({ ok: true });
});

// Planning Center helpers
admin.post('/pco/test', async (req, res) => {
  const { appId, secret } = req.body || {};
  const stored = store.get().settings.pco;
  const creds = {
    appId: appId || process.env.PCO_APP_ID || stored.appId,
    secret: secret && !secret.startsWith('••') ? secret : process.env.PCO_SECRET || stored.secret,
  };
  try {
    res.json(await pco.testConnection(creds));
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});
admin.get('/pco/service-types', async (req, res) => {
  try { res.json(await pco.listServiceTypes()); } catch (err) { res.status(502).json({ error: err.message }); }
});
// Item-note columns used in the current plan (e.g. Lead, Sound, Projection) with examples,
// so the Leader column can be picked from real data rather than typed.
admin.get('/pco/note-categories', (req, res) => {
  const detail = sync.getActive();
  const cats = new Map();
  for (const item of detail?.items || []) {
    for (const n of item.notes || []) {
      if (!cats.has(n.category)) cats.set(n.category, { name: n.category, count: 0, examples: [] });
      const c = cats.get(n.category);
      c.count += 1;
      if (c.examples.length < 3) c.examples.push(`${item.title}: ${String(n.content).trim().slice(0, 40)}`);
    }
  }
  res.json({ plan: detail ? detail.plan.dates : null, categories: [...cats.values()].sort((a, b) => a.name.localeCompare(b.name)) });
});

admin.get('/pco/teams', async (req, res) => {
  const ids = String(req.query.serviceTypeIds || '').split(',').filter(Boolean);
  try { res.json(await pco.listTeams(ids.length ? ids : store.get().settings.pco.serviceTypeIds)); } catch (err) { res.status(502).json({ error: err.message }); }
});
admin.post('/sync', async (req, res) => {
  await sync.syncNow();
  res.json(sync.getStatus());
});

// Plans & assignments
const plansPayload = () => ({ plans: sync.getUpcoming(), activeId: sync.getActive()?.plan.id || null, shown: sync.shown(), status: sync.getStatus() });
admin.get('/plans', (req, res) => res.json(plansPayload()));

// Send a service to Backstage (and Front of House), or { auto: true } to go back to the next service.
admin.post('/plans/show', async (req, res) => {
  const { planId, serviceTypeId, auto } = req.body || {};
  if (!auto && (typeof planId !== 'string' || !planId || typeof serviceTypeId !== 'string' || !serviceTypeId)) {
    return res.status(400).json({ error: 'Choose a service to send.' });
  }
  store.update((db) => {
    db.settings.pco.planSelection = auto ? 'auto' : planId;
    db.settings.pco.pinnedServiceTypeId = auto ? null : serviceTypeId;
  });
  await sync.syncNow();
  const out = plansPayload();
  if (out.status.error) return res.status(502).json({ error: out.status.error, ...out });
  res.json(out);
});

admin.get('/plans/:serviceTypeId/:planId', async (req, res) => {
  try {
    const detail = await sync.getPlanDetail(req.params.serviceTypeId, req.params.planId, { fresh: req.query.fresh === '1' });
    const roster = buildRoster(detail, store.get(), { forAdmin: true });
    const db = store.get();
    res.json({ plan: detail.plan, items: detail.items, ...roster, teams: withArrivals(roster.teams), live: db.live[detail.plan.id] || {}, liveCurrent: db.liveCurrent?.planId === detail.plan.id ? db.liveCurrent : null });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

admin.put('/plans/:planId/assignments/:key', (req, res) => {
  const { planId, key } = req.params;
  const { field, deviceId, remember = true, linked = true } = req.body || {};
  // Worship / speaking-pastor assignments are remembered for next time; others (e.g. Production) only for this plan.
  const scope = SCOPES.includes(req.body?.scope) ? req.body.scope : null;
  if (!FIELDS.includes(field)) return res.status(400).json({ error: 'field must be mic, iem or other' });
  const value = deviceId || null;
  const changes = assignmentChanges(store.get(), planId, key, field, value, { linked, scope });

  store.update((db) => {
    db.assignments[planId] ??= {};
    db.assignments[planId][key] ??= {};
    Object.assign(db.assignments[planId][key], changes);
    if (remember && scope && !key.startsWith('x:')) {
      const dk = `${scope}|${key}`;
      db.defaults[dk] ??= { ...(db.defaults[key] || {}) }; // carry over an older unscoped memory
      for (const [f, v] of Object.entries(changes)) {
        if (v) db.defaults[dk][f] = v;
        else delete db.defaults[dk][f];
      }
    }
  });
  res.json({ ok: true, changes });
});

// Live tab: what ProPresenter shows, what it matched, and the timing state.
admin.get('/live', (req, res) => {
  const db = store.get();
  const detail = sync.getActive();
  const p = pp.getState();
  const now = Date.now();
  const win = live.currentWindow(db, detail, now);
  res.json({
    now,
    plan: detail ? { id: detail.plan.id, dates: detail.plan.dates, serviceTypeName: detail.plan.serviceTypeName, times: detail.plan.times } : null,
    items: detail?.items.map(({ id, title, type, length, position }) => ({ id, title, type, length, position })) || [],
    propresenter: { enabled: db.settings.propresenter.enabled || pco.isDemo(), connected: p.connected, error: p.error, activePresentation: p.activePresentation },
    matchedItemId: detail ? live.matchItem(detail.items, p.activePresentation) : null,
    window: win ? { id: win.id, test: Boolean(win.test), start: win.start, end: win.end } : null,
    test: db.liveTest,
    summary: live.summary(detail, db, now),
    testRecorded: Boolean(detail && db.live[detail.plan.id]?.test),
    // Every recorded service time (and test) for this plan, plus the running item.
    records: detail ? Object.fromEntries(Object.entries(db.live[detail.plan.id] || {}).map(([tid, r]) => [tid, r.items || {}])) : {},
    current: detail && db.liveCurrent?.planId === detail.plan.id ? db.liveCurrent : null,
  });
});

// Production test mode on/off.
admin.post('/live/test', (req, res) => {
  const minutes = Math.min(240, Math.max(5, Number(req.body?.minutes) || 60));
  const now = Date.now();
  store.update((db) => { db.liveTest = { startedAt: now, until: now + minutes * 60_000 }; }, { topic: 'live' });
  live.tick();
  res.json({ ok: true, until: store.get().liveTest.until });
});
admin.delete('/live/test', (req, res) => {
  store.update((db) => { db.liveTest = null; }, { topic: 'live' });
  live.tick(); // closes the running test item
  res.json({ ok: true });
});

// "Show on dashboard" for one person on one team (remembered across plans).
admin.put('/visibility', (req, res) => {
  const { teamId, key, show } = req.body || {};
  if (!teamId || !key || typeof show !== 'boolean') return res.status(400).json({ error: 'teamId, key and show are required' });
  store.update((db) => { (db.visibility ??= {})[visibilityKey(teamId, key)] = show; });
  res.json({ ok: true });
});

// Spotify one-time connection (PKCE, paste-back of the 127.0.0.1 redirect URL).
admin.post('/spotify/begin', (req, res) => {
  const clientId = String(req.body?.clientId || '').trim();
  if (!/^[0-9a-f]{32}$/i.test(clientId)) return res.status(400).json({ error: 'Paste the Client ID from your Spotify developer app (32 letters and numbers).' });
  res.json({ url: spotify.beginAuth(clientId), redirectUri: spotify.REDIRECT_URI });
});
admin.post('/spotify/finish', async (req, res) => {
  try { res.json(await spotify.finishAuth(req.body?.url)); } catch (err) { res.status(400).json({ error: err.message }); }
});
// Every playlist on the Spotify account, for choosing which ones Front of House shows.
admin.get('/spotify/playlists', async (req, res) => {
  try { res.json(await spotify.playlists()); } catch (err) { res.status(400).json({ error: err.message }); }
});
admin.post('/spotify/disconnect', (req, res) => { spotify.disconnect(); res.json({ ok: true }); });

// Production Monitor: bring in the standalone monitor's history (its API, or its events.jsonl text).
admin.post('/monitor/import', express.text({ type: ['text/*', 'application/x-ndjson'], limit: '20mb' }), async (req, res) => {
  try {
    const r = typeof req.body === 'string' ? await monitor.importHistory({ text: req.body }) : await monitor.importHistory({ url: req.body?.url });
    res.json(r);
  } catch (err) { res.status(err.status || 502).json({ error: err.name === 'TimeoutError' ? 'The standalone monitor did not answer (is it running, and is the address right?)' : err.message }); }
});
admin.post('/monitor/self-test', async (req, res) => res.json({ ping: await monitor.detectPing(), current: monitor.getPingMethod() }));

// Production chat: new key for Camera Control, and clear the screens (History keeps the messages).
admin.post('/chat/key', (req, res) => {
  const key = chat.newKey();
  store.update((db) => { db.settings.chat.key = key; });
  res.json({ key });
});
admin.post('/chat/clear', (req, res) => { chat.clearScreens(); res.json({ ok: true }); });

// Room Analyzer: make a new key (the old one stops working; connected analyzers are dropped).
admin.post('/analyzer/key', (req, res) => {
  const key = analyzer.newKey();
  store.update((db) => { db.settings.analyzer.key = key; });
  analyzer.restart();
  res.json({ key });
});

// Auto-update (Watchtower sidecar on the NAS): status + "install updates now".
admin.get('/update', (req, res) => {
  res.json({ version: VERSION, commit: COMMIT, autoUpdate: Boolean(process.env.UPDATER_URL), auto: store.get().settings.updates?.auto !== false, watcher: autoupdate.getStatus() });
});
admin.post('/update', async (req, res) => {
  const url = process.env.UPDATER_URL;
  if (!url) return res.status(400).json({ error: 'Automatic updates are not set up on this server (see docs/AUTO-UPDATE.md).' });
  // Watchtower may replace this very container while handling the request, so don't wait for it.
  fetch(`${url.replace(/\/$/, '')}/v1/update`, {
    headers: { Authorization: `Bearer ${process.env.UPDATER_TOKEN || ''}` },
    signal: AbortSignal.timeout(10 * 60_000),
  }).then((r) => console.log(`[update] updater answered ${r.status}`)).catch((err) => console.log(`[update] ${err.message}`));
  res.json({ ok: true });
});

// History of recorded services ---------------------------------------------------------
const tzNow = () => store.get().settings.display.timezone;
admin.get('/history', (req, res) => {
  const db = store.get();
  res.json({ plans: historyList(db, tzNow()), trends: historyTrends(db, tzNow(), Number(req.query.weeks) || 8) });
});
admin.get('/history/export.csv', (req, res) => {
  const planId = req.query.planId || null;
  const csv = historyCsv(store.get(), tzNow(), planId);
  const name = planId ? `service-times-${planId}.csv` : `service-times-all-${new Date().toISOString().slice(0, 10)}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send('\uFEFF' + csv); // BOM so Excel reads UTF-8 names correctly
});
admin.get('/history/:planId', (req, res) => {
  const d = historyDetail(store.get(), req.params.planId, tzNow());
  d ? res.json({ ...d, chat: chat.forPlan(req.params.planId) }) : res.status(404).json({ error: 'No recorded times for that plan' });
});
admin.delete('/history/:planId', (req, res) => {
  store.update((db) => {
    if (db.live[req.params.planId]) {
      for (const k of Object.keys(db.live[req.params.planId])) if (k !== 'test') delete db.live[req.params.planId][k];
      if (!Object.keys(db.live[req.params.planId]).length) delete db.live[req.params.planId];
    }
    delete db.history?.[req.params.planId];
  }, { topic: 'live' });
  res.json({ ok: true });
});

// Clear recorded item times for one service time of a plan.
admin.delete('/plans/:planId/live/:planTimeId', (req, res) => {
  store.update((db) => {
    if (db.live[req.params.planId]) delete db.live[req.params.planId][req.params.planTimeId];
    if (db.liveCurrent?.planId === req.params.planId && db.liveCurrent.planTimeId === req.params.planTimeId) db.liveCurrent = null;
  }, { topic: 'live' });
  res.json({ ok: true });
});

admin.post('/plans/:planId/reset', (req, res) => {
  store.update((db) => { delete db.assignments[req.params.planId]; });
  res.json({ ok: true });
});

admin.post('/plans/:planId/extras', (req, res) => {
  const { name, role } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Name is required' });
  const extra = { key: `x:${store.newId()}`, name: String(name).slice(0, 80), role: String(role || 'Guest').slice(0, 80) };
  store.update((db) => { (db.extras[req.params.planId] ??= []).push(extra); });
  res.json(extra);
});

admin.delete('/plans/:planId/extras/:key', (req, res) => {
  store.update((db) => {
    db.extras[req.params.planId] = (db.extras[req.params.planId] || []).filter((x) => x.key !== req.params.key);
    if (db.assignments[req.params.planId]) delete db.assignments[req.params.planId][req.params.key];
  });
  res.json({ ok: true });
});

// StudioLive channel names ---------------------------------------------------------------
function mixerCfg() {
  const c = store.get().settings.studiolive || {};
  if (!c.host) { const e = new Error('Set the mixer’s address under Admin → Sound meters and mixer'); e.status = 400; throw e; }
  return { host: c.host, port: Number(c.port) || studiolive.DEFAULT_PORT, maxLength: Number(c.maxLength) || 0 };
}
async function mixerPlan(serviceTypeId, planId, { reset = false } = {}) {
  const db = store.get();
  const detail = await sync.getPlanDetail(serviceTypeId, planId);
  const people = reset ? [] : buildRoster(detail, db, { forAdmin: true }).teams.flatMap((t) => t.members)
    .map((m) => ({ name: m.name, short: pco.shortName(m.name), mic: m.mic?.id, iem: m.iem?.id, other: m.other?.id }));
  const devices = db.devices.filter((d) => d.active !== false || reset);
  return { detail, entries: studiolive.planNames(people, devices, { maxLength: mixerCfg().maxLength }) };
}
const sendErr = (res, err) => res.status(err.status || 502).json({ error: err.message });
admin.post('/studiolive/test', async (req, res) => {
  try { const c = mixerCfg(); res.json(await studiolive.test(c.host, c.port)); } catch (err) { sendErr(res, err); }
});
// Preview: what each channel is called now and what it would become.
admin.get('/studiolive/plan/:serviceTypeId/:planId', async (req, res) => {
  try {
    const { entries } = await mixerPlan(req.params.serviceTypeId, req.params.planId, { reset: req.query.reset === '1' });
    let current = null;
    let error = null;
    try { const c = mixerCfg(); const s = await studiolive.open(c.host, c.port); current = s.names; await s.close(); } catch (err) { error = err.message; }
    res.json({ entries: entries.map((e) => ({ ...e, now: current ? current[e.kind]?.[e.ch] ?? null : undefined })), error });
  } catch (err) { sendErr(res, err); }
});
// Send names (or reset to device names). Asks for confirmation during a service time.
admin.post('/studiolive/send/:serviceTypeId/:planId', async (req, res) => {
  try {
    const c = mixerCfg();
    const db = store.get();
    const { detail, entries } = await mixerPlan(req.params.serviceTypeId, req.params.planId, { reset: Boolean(req.body?.reset) });
    const active = sync.getActive();
    const inService = active && db.settings.live.enabled !== false && live.serviceWindow(active.plan.times, Date.now(), db.settings.live);
    if (inService && !req.body?.confirm) return res.status(409).json({ needsConfirm: true, error: 'A service is running right now.' });
    if (!entries.length) return res.status(400).json({ error: 'No devices have mixer channels yet. Add them under Mics and IEMs in Admin.' });
    const results = await studiolive.sendNames(c.host, c.port, entries);
    console.log(`[studiolive] ${req.body?.reset ? 'reset' : 'sent'} ${results.filter((r) => r.ok).length}/${results.length} names for plan ${detail.plan.id}`);
    res.json({ results });
  } catch (err) { sendErr(res, err); }
});
// Rename one channel (to check the console accepts names before trusting it on a Sunday).
admin.post('/studiolive/rename', async (req, res) => {
  try {
    const c = mixerCfg();
    const kind = req.body?.kind === 'aux' ? 'aux' : 'line';
    const ch = Number(req.body?.ch);
    const name = studiolive.asciiName(req.body?.name);
    if (!Number.isInteger(ch) || ch < 1 || !name) return res.status(400).json({ error: 'Pick a channel number and a name' });
    const [r] = await studiolive.sendNames(c.host, c.port, [{ kind, ch, name }]);
    res.json(r);
  } catch (err) { sendErr(res, err); }
});

// Devices
const DEVICE_FIELDS = ['type', 'name', 'channel', 'frequency', 'kind', 'notes', 'active'];
const MIXER_FIELDS = ['mixerCh', 'mixerChTuned', 'mixerAux']; // StudioLive channel / aux numbers
function cleanDevice(body) {
  const d = {};
  for (const f of DEVICE_FIELDS) if (f in body) d[f] = typeof body[f] === 'string' ? body[f].slice(0, 120) : body[f];
  for (const f of MIXER_FIELDS) {
    if (!(f in body)) continue;
    const n = Number(body[f]);
    d[f] = body[f] === '' || body[f] == null || !Number.isInteger(n) || n < 1 || n > 200 ? null : n;
  }
  if (d.type && !FIELDS.includes(d.type)) d.type = 'mic';
  return d;
}
admin.get('/devices', (req, res) => res.json(store.get().devices));
admin.post('/devices', (req, res) => {
  const d = { id: store.newId('d'), type: 'mic', name: 'New device', channel: '', frequency: '', kind: '', notes: '', active: true, linkedId: null, ...cleanDevice(req.body || {}) };
  store.update((db) => { db.devices.push(d); });
  res.json(d);
});
admin.put('/devices/:id', (req, res) => {
  let found = null;
  store.update((db) => {
    found = db.devices.find((d) => d.id === req.params.id);
    if (found) Object.assign(found, cleanDevice(req.body || {}));
  });
  found ? res.json(found) : res.status(404).json({ error: 'Not found' });
});
admin.delete('/devices/:id', (req, res) => {
  store.update((db) => {
    db.devices = db.devices.filter((d) => d.id !== req.params.id);
    for (const d of db.devices) if (d.linkedId === req.params.id) d.linkedId = null;
    for (const map of [db.defaults, ...Object.values(db.assignments)]) {
      for (const a of Object.values(map)) for (const f of FIELDS) if (a[f] === req.params.id) a[f] = null;
    }
  });
  res.json({ ok: true });
});
// Pair a mic with an IEM (symmetric). linkedId null unlinks.
function setLink(db, id, linkedId) {
  const a = db.devices.find((d) => d.id === id);
  if (!a) return false;
  const b = linkedId ? db.devices.find((d) => d.id === linkedId) : null;
  // Only a mic and an IEM can be paired ("other" devices are never linked).
  if (linkedId && (!b || ![a.type, b.type].includes('mic') || ![a.type, b.type].includes('iem'))) return false;
  // Break any existing pairings either device was part of.
  for (const d of db.devices) if (d.linkedId === a.id || (b && d.linkedId === b.id)) d.linkedId = null;
  a.linkedId = b ? b.id : null;
  if (b) b.linkedId = a.id;
  return true;
}
admin.put('/devices/:id/link', (req, res) => {
  let ok = false;
  store.update((db) => { ok = setLink(db, req.params.id, req.body?.linkedId || null); });
  ok ? res.json({ ok: true }) : res.status(400).json({ error: 'Can only link a mic to an IEM' });
});
// Pair Mic #1↔IEM #1, #2↔#2 … in list order.
admin.post('/devices/auto-link', (req, res) => {
  let n = 0;
  store.update((db) => {
    const mics = db.devices.filter((d) => d.type === 'mic');
    const iems = db.devices.filter((d) => d.type === 'iem');
    for (const d of db.devices) d.linkedId = null;
    for (let i = 0; i < Math.min(mics.length, iems.length); i++) { setLink(db, mics[i].id, iems[i].id); n++; }
  });
  res.json({ ok: true, linked: n });
});
admin.put('/devices-order', (req, res) => {
  const ids = req.body?.ids || [];
  store.update((db) => {
    const pos = new Map(ids.map((id, i) => [id, i]));
    db.devices.sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
  });
  res.json({ ok: true });
});

// ProPresenter
// HyperDeck / OBS connection tests
admin.post('/hyperdeck/test', async (req, res) => {
  const cfg = { ...store.get().settings.hyperdeck, ...(req.body || {}) };
  if (!cfg.host) return res.status(400).json({ ok: false, error: 'Enter the HyperDeck IP address' });
  try { res.json(await media.testHyperDeck(cfg)); } catch (err) { res.status(400).json({ ok: false, error: err.code === 'ECONNREFUSED' ? 'Connection refused (is Ethernet control on?)' : err.message }); }
});
admin.post('/obs/test', async (req, res) => {
  const saved = store.get().settings.obs;
  const body = req.body || {};
  const cfg = { ...saved, ...body, password: body.password && !body.password.startsWith('••') ? body.password : saved.password };
  if (!cfg.host) return res.status(400).json({ ok: false, error: 'Enter the OBS computer’s IP address' });
  try { res.json(await media.testObs(cfg)); } catch (err) { res.status(400).json({ ok: false, error: err.message }); }
});

admin.post('/unifi/test', async (req, res) => {
  const saved = store.get().settings.unifi;
  const body = req.body || {};
  const cfg = { ...saved, ...body, token: body.token && !body.token.startsWith('••') ? body.token.trim() : saved.token };
  if (!cfg.host || !cfg.token) return res.status(400).json({ ok: false, error: 'Enter the UniFi console IP address and an API token' });
  const detail = sync.getActive();
  const names = detail ? [...new Set(detail.members.map((m) => m.name))] : [];
  try { res.json(await unifi.test(cfg, names, store.get().settings.display.timezone)); } catch (err) { res.status(400).json({ ok: false, error: err.message }); }
});

admin.post('/propresenter/test', async (req, res) => {
  const cfg = { ...store.get().settings.propresenter, ...(req.body || {}) };
  if (pco.isDemo() && !cfg.host) return res.json({ ok: true, version: { name: 'Demo' }, timers: pp.getState().timers });
  try {
    res.json(await pp.test(cfg));
  } catch (err) {
    res.status(400).json({ ok: false, error: err.name === 'TimeoutError' ? `No response from ${cfg.host}:${cfg.port}` : err.message });
  }
});

app.use('/api/admin', admin);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// --- WebSocket push --------------------------------------------------------------
const server = http.createServer(app);
// Screens on /ws; the Room Analyzer Mac app on /ws/analyzer (with its key). See server/wsroutes.js.
const wss = new WebSocketServer({ noServer: true });
const analyzerWss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
analyzerWss.on('connection', (ws, req) => analyzer.attach(ws, req));
routeUpgrades(server, {
  '/ws': { wss },
  '/ws/analyzer': { wss: analyzerWss, authorize: (req) => analyzer.authorize(req) },
});
const levelState = () => pickLevel(store.get().settings.levelSource, osm.getState(), analyzer.getState());

// A client can ask for only some message types with ?topics=chat,alerts (Camera Control asks for
// chat only, so it isn't sent the analyzer's ten updates a second). No topics: everything.
const wants = (ws, type) => !ws.topics || ws.topics.has(type);
function wsTopics(req) {
  try {
    const list = new URL(req?.url || '/', 'http://x').searchParams.get('topics');
    if (!list) return null;
    const set = new Set(list.split(',').map((t) => t.trim()).filter(Boolean));
    return set.size ? set : null;
  } catch { return null; }
}

function broadcast(type, payload) {
  const msg = JSON.stringify({ type, payload });
  for (const client of wss.clients) if (client.readyState === 1 && wants(client, type)) client.send(msg);
}

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.topics = wsTopics(req);
  ws.on('pong', () => { ws.isAlive = true; });
  const first = [
    ['state', dashboardState], ['propresenter', pp.getState], ['media', media.getState],
    ['level', levelState], ['analyzer', analyzer.getState], ['alerts', () => alerts.forFoh()],
    ['chat', () => chat.getState()], ['spotify', spotify.getState],
  ];
  for (const [type, get] of first) if (wants(ws, type)) ws.send(JSON.stringify({ type, payload: get() }));
});

// Heartbeat: drop dead sockets so clients notice and reconnect.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15_000);

let pending = null;
function scheduleStateBroadcast() {
  if (pending) return;
  pending = setTimeout(() => { pending = null; broadcast('state', dashboardState()); }, 150);
}
store.events.on('change', (topic) => { if (topic !== 'auth' && topic !== 'chat' && topic !== 'push' && topic !== 'discovery') scheduleStateBroadcast(); }); // chat has its own message
chat.events.on('message', (m) => push.onChat(m)); // phone notifications
alerts.events.on('alert', (a) => push.onAlert(a));
monitor.events.on('device', (x) => push.onDevice(x));
sync.events.on('change', scheduleStateBroadcast);
pp.events.on('change', (s) => broadcast('propresenter', s));
media.events.on('change', (s) => broadcast('media', s));
// The Level meter follows whichever source is chosen; the RTA always comes from the analyzer.
osm.events.on('change', () => { if (store.get().settings.levelSource !== 'analyzer') broadcast('level', levelState()); });
analyzer.events.on('change', (s) => {
  broadcast('analyzer', s);
  if (store.get().settings.levelSource === 'analyzer') broadcast('level', levelState());
});
spotify.events.on('change', (s) => broadcast('spotify', s));
unifi.events.on('change', scheduleStateBroadcast);
alerts.events.on('change', (list) => broadcast('alerts', alerts.forFoh(list)));
chat.events.on('change', (state) => broadcast('chat', state)); // FOH, the chat page and Camera Control listen

// --- start -------------------------------------------------------------------------
server.listen(PORT, HOST, () => {
  console.log(`GrowPoint Backstage on http://localhost:${PORT}  (Backstage: /dashboard  Front of House: /sound  admin: /admin)${pco.isDemo() ? '  [DEMO MODE]' : ''}`);
  sync.start();
  pp.start();
  live.start();
  media.start();
  unifi.start();
  osm.start();
  analyzer.start();
  discovery.setOnChange(() => { monitor.restart(); broadcast('alerts', alerts.forFoh()); });
  Promise.resolve(monitor.start()).catch(() => {}).finally(() => discovery.restart()); // after the monitor is up
  serviceLevels.start(() => levelState());
  spotify.start();
  autoupdate.start();
});

function shutdown() {
  try { serviceLevels.flush(); } catch {} // the last minute of this service's levels
  store.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

