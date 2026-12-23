// Tiny JSON-file store. The data set is small (settings, a few dozen devices,
// assignments per plan) so a single file with atomic writes is plenty and
// avoids native database dependencies on the church PC.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { DEFAULT_MONITOR_DEVICES } from './monitor-inventory.js';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'db.json');

export const events = new EventEmitter();

function defaults() {
  return {
    settings: {
      pco: {
        appId: '',
        secret: '',
        serviceTypeIds: [], // which service types to pull plans from
        teamIds: [], // which teams appear on the dashboard (ordered); empty = all
        planSelection: 'auto', // 'auto' or a pinned plan id
        pinnedServiceTypeId: null,
        pollSeconds: 60,
        hideDeclined: true,
        defaultVisibleTeamIds: null, // teams whose members show by default; null = teams named like "Worship"
        useNativeLeaders: true, // Planning Center's native "Leader" column (item assignments)
        leaderNoteCategories: 'Lead', // fallback: item note categories holding a leader as text (comma-separated)
      },
      propresenter: {
        enabled: false,
        host: '',
        port: 1025,
        timerIds: [], // timer uuids to show; empty = all
        timerNames: {}, // uuid -> name, remembered so the choice is visible while ProPresenter is off
        showActiveItem: true,
      },
      display: {
        showLogo: true,
        logoVersion: 0, // bumped when the logo changes (cache-busting)
        timezone: 'America/New_York',
        showOrderOfService: true,
        showTimers: true,
        showServiceCountdown: true,
        showPrefixes: true, // "Pastor Pat Kim": name prefixes from Planning Center
        itemDescriptions: 'announcements', // 'announcements' | 'all' | 'none'
        theme: 'growpoint', // 'growpoint' | 'pco-dark' | 'pco-light'
        // Announcements box: pulled from Planning Center (announcement items' descriptions and/or plan notes)
        announcements: { enabled: false, source: 'both', noteCategory: 'Announcements', hideInOrder: true },
        // Song notes: a song's Planning Center description (+ any item-note columns listed) under the song
        songNotes: { enabled: true, noteCategories: '' },
        // Service starting alarm: a flashing countdown bar this many minutes before each service time
        // Holiday theme: falling snow, lights under the header, snow on the footer and on panels
        holiday: { enabled: false, snow: true, lights: true, pile: true, caps: true, foh: true },
        startAlarm: { enabled: true, minutes: 2, title: 'Service starts in', message: 'Worship team to the stage', foh: true },
        reloadHours: 6,
      },
      live: {
        enabled: true, // record actual item times during service times
        preRollMinutes: 5, // start recording this long before each service time
        postRollMinutes: 15, // keep recording this long after it ends
      },
      hyperdeck: { enabled: false, host: '', port: 9993 }, // Blackmagic HyperDeck Ethernet protocol
      obs: { enabled: false, host: '', port: 4455, password: '' }, // obs-websocket v5
      // StudioLive console: names mixer channels after whoever has each mic / IEM (Assign tab)
      updates: { auto: true }, // install new versions by themselves (never during services/rehearsals)
      studiolive: { enabled: false, host: '192.168.1.33', port: 53000, maxLength: 0 },
      unifi: { enabled: false, host: '', port: 12445, token: '', leadMinutes: 60 }, // UniFi Access developer API; arrivals count from leadMinutes before today's first rehearsal/service
      // Room Analyzer (our own SPL + RTA Mac app). It connects to /ws/analyzer with this key.
      // targetCurve: "freq dB" lines (relative dB) drawn over the RTA, or null.
      analyzer: { enabled: false, key: '', warn: 95, alarm: 100, lowEndWarnDb: 8, resolution: '1/3', targetCurve: null, leqMinutes: 15 },
      // Production Monitor: pings the production gear from the NAS (see server/monitor.js).
      // Off until turned on in Admin, so it never runs alongside the old standalone monitor by surprise.
      monitor: {
        enabled: false, intervalSeconds: 2, timeoutMs: 1000, outageAfterMisses: 2,
        networkWindowSeconds: 6, networkMinDevices: 3, keepEventDays: 30, webhookUrl: '', theme: 'growpoint',
        fohAlerts: 'down', // Front of House banner: 'down' (devices down / back) | 'all' (plus network events) | 'off'
        devices: DEFAULT_MONITOR_DEVICES,
      },
      // New devices on the network, from the UniFi Network console (see server/discovery.js).
      // apiKey: made in UniFi Network → Settings → Integrations. autoAdd: add new wired devices by
      // themselves (autoAddSince: when that was turned on, so only devices first seen after it).
      discovery: { enabled: false, host: '', port: 443, apiKey: '', username: '', password: '', site: 'default', autoAdd: false, autoAddSince: null }, // no API key: a local account signs in
      // Production chat between stations (see server/chat.js). The key is for Camera Control.
      chat: { enabled: true, key: '', stations: ['FOH', 'Cameras', 'ProPresenter', 'Stage'] },
      phone: { station: 'Director', cards: null, monitorAll: true }, // the phone app (/phone): chat station and Now cards
      levelSource: 'osm', // which source feeds the Level meter on Front of House: 'osm' | 'analyzer'
      osm: { enabled: false, source: '', curve: 'A', time: 'Slow', offset: 0, leqMinutes: 15, warn: 95, alarm: 100 }, // Open Sound Meter levels
      spotify: { clientId: '', refreshToken: '' }, // Spotify Web API (PKCE)
      // Front of House cards: now | next | level | spotify | timers | recording | order | roster.
      // layout (where each card sits, set by dragging) is absent until someone arranges them.
      sound: { tools: ['now', 'next', 'level', 'spotify', 'order'], sidebar: { screens: ['backstage', 'chat', 'monitor', 'admin'], links: [] }, theme: 'growpoint', showServiceCountdown: true },
      admin: { passwordHash: null },
    },
    devices: [], // { id, type: 'mic'|'iem'|'other', name, channel, frequency, kind, notes, active, linkedId }
    assignments: {}, // planId -> personKey -> { mic?: deviceId|null, iem?: deviceId|null }
    defaults: {}, // personKey -> { mic, iem, other }   (last-used, auto-fills future plans)
    visibility: {}, // "teamId|personKey" -> true/false   ("show on dashboard" choice, remembered across plans)
    extras: {}, // planId -> [{ key, name, role }]   (guests not in Planning Center)
    lastPlan: null, // cached copy of the last good plan detail for offline resilience
    sessions: {}, // sha256(token) -> expiresAt (admin logins)
    live: {}, // planId -> planTimeId -> { items: { itemId: seconds }, segments: [...] }
    liveCurrent: null, // { planId, planTimeId, itemId, startedAt, windowEnd } while an item is live
    liveTest: null, // { startedAt, until } while production test mode is on
    chat: [], // production chat messages, oldest first (server/chat.js)
    chatClearedAt: 0,
    discovery: { seen: {}, ignored: [], autoAdded: [], added: [], baselineAt: null }, // server/discovery.js: MAC -> first/last seen; ignored and auto-added MACs // screens show messages after this time
    history: {}, // planId -> snapshot of the plan (dates, times, item names/lengths) for recorded services
  };
}

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = k in base && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])
      ? deepMerge(base[k], v)
      : v;
  }
  return out;
}

/** Fill in defaults for anything an older data file doesn't have yet (e.g. new settings). */
export function migrate(raw) {
  const out = deepMerge(defaults(), raw || {});
  // v0.36: Front of House gained the Now card. Turn it on once for a saved tool list that
  // predates it; after that, unticking it in Admin sticks.
  const sound = out.settings?.sound;
  if (sound && !raw?.settings?.sound?.nowCardAdded) {
    if (Array.isArray(sound.tools) && !sound.tools.includes('now')) sound.tools = ['now', ...sound.tools];
    sound.nowCardAdded = true;
  }
  // v0.37: Now and Next became two cards, each with its own tick box. Whoever had Now keeps both.
  if (sound && !raw?.settings?.sound?.nextCardAdded) {
    if (Array.isArray(sound.tools) && sound.tools.includes('now') && !sound.tools.includes('next')) sound.tools.splice(sound.tools.indexOf('now') + 1, 0, 'next');
    sound.nextCardAdded = true;
  }
  return out;
}

let db = load();

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return migrate(raw);
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`[store] could not read ${FILE}:`, err.message);
    return defaults();
  }
}

let saveTimer = null;
function writeNow() {
  saveTimer = null;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
}

export function get() {
  return db;
}

/** Mutate the db inside fn, persist (debounced) and notify listeners. */
export function update(fn, { topic = 'data' } = {}) {
  const result = fn(db);
  if (!saveTimer) saveTimer = setTimeout(writeNow, 200);
  events.emit('change', topic);
  return result;
}

export function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    writeNow();
  }
}

export function newId(prefix = '') {
  return prefix + Math.random().toString(36).slice(2, 10);
}
