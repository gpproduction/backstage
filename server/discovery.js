// New devices on the production network, from the UniFi Network console's list of connected clients.
//
// Every 5 minutes Backstage asks the console (HTTPS, an API key made in UniFi Network → Settings →
// Integrations) which devices are connected, and compares them with the Production Monitor's
// devices. Admin lists the ones that aren't monitored yet ("New on the network") with an Add
// button, and can add new wired devices by themselves. It only ever talks to the UniFi console;
// it never connects to the devices it finds. Without an API key it signs in with a local account
// on the console instead (UniFi OS /api/auth/login) and reads the classic API.
//
// Two ways in, tried in order:
//   1. the console's classic API (/proxy/network/api/s/<site>/stat/sta), which also says which
//      switch and port each wired device is on, when the console accepts the API key there;
//   2. the official Integration API (/proxy/network/integration/v1), which gives the switch but
//      not the port.
//
// It also keeps the monitor's addresses right: a device it knows the MAC address of (one it added,
// or one whose IP it saw) gets its new IP address if the console says it changed.
import https from 'node:https';
import * as store from './store.js';

const EVERY_MS = 5 * 60 * 1000;
const FORGET_AFTER_S = 30 * 86400; // forget a device not seen for 30 days
const MAX_SEEN = 2000;

let state = { enabled: false, connected: false, error: null, lastPoll: null, source: null, ports: false, demo: false };
let clients = []; // latest list, normalised
let timer = null;
let onChange = () => {}; // set by index.js: restart the monitor after devices change
let polling = null;

export const getState = () => state;
export const setOnChange = (fn) => { onChange = fn; };

const cfg = () => store.get().settings.discovery || {};
const db = () => store.get().discovery || { seen: {}, ignored: [], autoAdded: [], added: [], baselineAt: null };

// ---- pure helpers (unit-tested) -----------------------------------------------------------------

export const normMac = (m) => {
  const hex = String(m || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return hex.length === 12 ? hex.match(/../g).join(':') : '';
};

export function isPrivateIp(ip) {
  const p = String(ip || '').split('.');
  if (p.length !== 4 || !p.every((x) => /^\d{1,3}$/.test(x) && Number(x) <= 255)) return false;
  const [a, b] = p.map(Number);
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** "Where it connects", in the words the device list uses. */
export function whereOf(c) {
  if (!c.wired) return 'Wi-Fi';
  if (!c.switchName) return '';
  return c.port ? `${c.switchName}, Port ${c.port}` : c.switchName;
}

/** A client from the classic API (stat/sta), with switch names by MAC from stat/device. */
export function fromClassic(sta, switches = new Map()) {
  const mac = normMac(sta?.mac);
  if (!mac) return null;
  const wired = Boolean(sta.is_wired);
  const switchName = wired ? (switches.get(normMac(sta.sw_mac)) || sta.last_uplink_name || '') : '';
  return {
    mac, ip: String(sta.ip || sta.fixed_ip || ''), wired, switchName,
    port: wired && Number.isInteger(Number(sta.sw_port)) && Number(sta.sw_port) > 0 ? Number(sta.sw_port) : null,
    name: String(sta.name || sta.hostname || sta.oui || mac).trim().slice(0, 120),
  };
}

/** A client from the Integration API, with device names by id. */
export function fromIntegration(c, devices = new Map()) {
  const mac = normMac(c?.macAddress || c?.mac);
  if (!mac) return null; // VPN and Teleport clients have none
  const wired = String(c.type || '').toUpperCase() === 'WIRED';
  return {
    mac, ip: String(c.ipAddress || c.ip || ''), wired,
    switchName: wired ? (devices.get(c.uplinkDeviceId) || '') : '', port: null,
    name: String(c.name || c.hostname || mac).trim().slice(0, 120),
  };
}

/**
 * Connected devices the monitor doesn't watch yet: a private IP address, not monitored by IP or
 * MAC, not ignored, wired unless wifi is asked for. Newest first.
 */
export function findNew(list, monitored, { ignored = [], seen = {}, wifi = false } = {}) {
  const ips = new Set(monitored.map((d) => d.ip));
  const macs = new Set(monitored.map((d) => normMac(d.mac)).filter(Boolean));
  const skip = new Set(ignored);
  return list
    .filter((c) => isPrivateIp(c.ip) && !ips.has(c.ip) && !macs.has(c.mac) && !skip.has(c.mac) && (wifi || c.wired))
    .map((c) => ({ ...c, where: whereOf(c), firstSeen: seen[c.mac]?.firstSeen ?? null }))
    .sort((a, b) => (b.firstSeen ?? 0) - (a.firstSeen ?? 0) || a.name.localeCompare(b.name));
}

/**
 * What to change on monitored devices: learn the MAC of a device found at its IP, and follow a
 * device (by MAC) to a new IP. Returns [{ index, mac?, ip?, from? }]. A learned or followed address
 * is never one another monitored device already uses.
 */
export function addressChanges(list, monitored) {
  const byMac = new Map(list.map((c) => [c.mac, c]));
  const byIp = new Map(list.filter((c) => c.ip).map((c) => [c.ip, c]));
  const used = new Set(monitored.map((d) => d.ip));
  const taken = new Set(monitored.map((d) => normMac(d.mac)).filter(Boolean));
  const out = [];
  monitored.forEach((d, index) => {
    const mac = normMac(d.mac);
    if (mac) {
      const c = byMac.get(mac);
      if (c && isPrivateIp(c.ip) && c.ip !== d.ip && !used.has(c.ip)) { out.push({ index, ip: c.ip, from: d.ip }); used.add(c.ip); }
    } else {
      const c = byIp.get(d.ip);
      if (c && !taken.has(c.mac)) { out.push({ index, mac: c.mac }); taken.add(c.mac); }
    }
  });
  return out;
}

// ---- talking to the console ---------------------------------------------------------------------

// Signed in with a local account (when there's no API key): the session, reused until it expires.
let session = { who: '', cookie: '', csrf: '' };

/** The console uses a self-signed certificate, so verification is skipped for this host only. */
function request(c, path, { method = 'GET', body = null, auth = true } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = { Accept: 'application/json' };
    if (auth && c.apiKey) headers['X-API-KEY'] = c.apiKey;
    else if (auth && session.cookie) { headers.Cookie = session.cookie; if (session.csrf) headers['X-CSRF-Token'] = session.csrf; }
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    const req = https.request({ host: c.host, port: Number(c.port) || 443, method, path, rejectUnauthorized: false, timeout: 10000, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { data += d; if (data.length > 20e6) req.destroy(new Error('The UniFi console sent too much data.')); });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json, headers: res.headers });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`The UniFi console at ${c.host} didn't answer.`)));
    req.on('error', (err) => reject(err.code === 'ECONNREFUSED' ? new Error(`The UniFi console at ${c.host} refused the connection. Check the address.`) : err));
    if (payload) req.write(payload);
    req.end();
  });
}

/** The cookie header to send back, from a response's Set-Cookie lines. */
export function cookieFrom(setCookie) {
  return (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [])
    .map((line) => String(line).split(';')[0].trim()).filter((kv) => /^[^=\s]+=/.test(kv)).join('; ');
}

async function login(c) {
  session = { who: '', cookie: '', csrf: '' };
  const r = await request(c, '/api/auth/login', { method: 'POST', body: { username: c.username, password: c.password, rememberMe: false }, auth: false });
  if (r.status === 429) throw new Error('The UniFi console is refusing sign-ins for a while after too many tries. Backstage tries again in 5 minutes.');
  if (r.status === 401 || r.status === 403 || r.status === 400) {
    throw new Error('The UniFi console didn’t accept that username and password. Use a local account on the console (not a UI.com account), without two-step sign-in.');
  }
  if (r.status !== 200) throw new Error(`The UniFi console answered ${r.status} when Backstage signed in.`);
  const cookie = cookieFrom(r.headers['set-cookie']);
  if (!cookie) throw new Error('The UniFi console signed Backstage in but sent no session. Check that the address is the console itself.');
  session = { who: `${c.host}|${c.username}`, cookie, csrf: String(r.headers['x-csrf-token'] || '') };
}

const refused = (r) => r.status === 401 || r.status === 403;

async function viaClassic(c) {
  const site = encodeURIComponent(c.site || 'default');
  const sta = await request(c, `/proxy/network/api/s/${site}/stat/sta`);
  if (sta.status !== 200 || !Array.isArray(sta.json?.data)) return null;
  const dev = await request(c, `/proxy/network/api/s/${site}/stat/device`).catch(() => null);
  const switches = new Map((dev?.json?.data || []).map((d) => [normMac(d.mac), String(d.name || d.model || '')]));
  return { source: 'classic', list: sta.json.data.map((s) => fromClassic(s, switches)).filter(Boolean) };
}

async function pages(c, path) {
  const out = [];
  for (let offset = 0; offset < 5000; offset += 200) {
    const r = await request(c, `${path}${path.includes('?') ? '&' : '?'}offset=${offset}&limit=200`);
    if (refused(r)) throw new Error('The UniFi console refused the API key. Make a new one in UniFi Network → Settings → Integrations.');
    if (r.status !== 200) throw new Error(`The UniFi console answered ${r.status} for ${path.split('?')[0]}.`);
    const data = Array.isArray(r.json?.data) ? r.json.data : [];
    out.push(...data);
    const total = Number(r.json?.totalCount);
    if (data.length < 200 || (Number.isFinite(total) && out.length >= total)) break;
  }
  return out;
}

async function viaIntegration(c) {
  const base = '/proxy/network/integration/v1';
  const sites = await pages(c, `${base}/sites`);
  if (!sites.length) throw new Error('The UniFi console has no sites this API key can see.');
  const want = String(c.site || 'default').toLowerCase();
  const site = sites.find((s) => String(s.internalReference || '').toLowerCase() === want || String(s.name || '').toLowerCase() === want) || sites[0];
  const [list, devs] = await Promise.all([pages(c, `${base}/sites/${site.id}/clients`), pages(c, `${base}/sites/${site.id}/devices`).catch(() => [])]);
  const devices = new Map(devs.map((d) => [d.id, String(d.name || d.model || '')]));
  return { source: 'integration', list: list.map((x) => fromIntegration(x, devices)).filter(Boolean) };
}

export async function fetchClients(c) {
  if (!c.host) throw new Error('Add the UniFi console address first.');
  if (c.apiKey) return (await viaClassic(c).catch(() => null)) || viaIntegration(c);
  if (!c.username || !c.password) throw new Error('Add an API key, or the username and password of a local account on the console.');
  // Signed in: the classic API, which also gives switch ports. Sign in again once if the session ran out.
  if (session.who !== `${c.host}|${c.username}`) await login(c);
  let got = await viaClassic(c).catch(() => null);
  if (!got) { await login(c); got = await viaClassic(c); }
  if (!got) throw new Error('Backstage signed in to the UniFi console but couldn’t read its device list. Check the Site name, and that the account can view UniFi Network.');
  return got;
}

/** Forget the signed-in session (settings changed). */
export function signOut() { session = { who: '', cookie: '', csrf: '' }; }

// Demo: a small made-up network so Admin has something to show.
function demoClients() {
  const mon = store.get().settings.monitor?.devices || [];
  const known = mon.slice(0, 6).map((d, i) => ({ mac: `02:00:00:00:00:${String(10 + i).padStart(2, '0')}`, ip: d.ip, wired: true, switchName: 'Amp Room USW', port: i + 2, name: d.name }));
  return [...known,
    { mac: '02:00:00:00:01:01', ip: '192.168.1.120', wired: true, switchName: 'Amp Room USW', port: 9, name: 'Dante device (Stage left)' },
    { mac: '02:00:00:00:01:02', ip: '192.168.1.122', wired: true, switchName: 'Sound Booth USW', port: 11, name: 'BirdDog P200' },
    { mac: '02:00:00:00:01:03', ip: '192.168.1.140', wired: false, switchName: '', port: null, name: 'iPad (Stage)' }];
}

// ---- the loop -----------------------------------------------------------------------------------

/** Ask the console now, record what's new, follow addresses and add new wired devices if asked. */
export function poll() {
  polling ??= (async () => {
    const c = cfg();
    const demo = process.env.DEMO === '1' && !(c.enabled && c.host && (c.apiKey || c.password));
    try {
      const got = demo ? { source: 'demo', list: demoClients() } : await fetchClients(c);
      ingest(got.list, got.source, demo);
    } catch (err) {
      state = { ...state, connected: false, error: err.message || String(err), lastPoll: Date.now(), demo };
    } finally { polling = null; }
  })();
  return polling;
}

/** Take in a fresh client list (from the console, the demo or a test). */
export function ingest(list, source, demo = false) {
  clients = list;
  state = { ...state, connected: true, error: null, lastPoll: Date.now(), source, ports: list.some((x) => x.port), demo };
  record();
}

function record() {
  const now = Date.now() / 1000;
  let devicesChanged = false;
  const c = cfg();
  store.update((db) => {
    db.discovery ??= { seen: {}, ignored: [], autoAdded: [], added: [], baselineAt: null };
    const d = db.discovery;
    const first = d.baselineAt == null;
    if (first) d.baselineAt = now;
    for (const x of clients) {
      const s = d.seen[x.mac] || { firstSeen: now };
      d.seen[x.mac] = { ...s, lastSeen: now, ip: x.ip, name: x.name };
    }
    const keys = Object.keys(d.seen);
    for (const k of keys) if (now - d.seen[k].lastSeen > FORGET_AFTER_S) delete d.seen[k];
    if (keys.length > MAX_SEEN) {
      for (const k of Object.keys(d.seen).sort((a, b) => d.seen[a].lastSeen - d.seen[b].lastSeen).slice(0, keys.length - MAX_SEEN)) delete d.seen[k];
    }

    const mon = db.settings.monitor;
    if (!mon || state.demo) return; // the demo never changes the device list
    for (const ch of addressChanges(clients, mon.devices || [])) {
      const dev = mon.devices[ch.index];
      if (ch.mac) dev.mac = ch.mac;
      if (ch.ip) { console.log(`[discovery] ${dev.name} moved from ${ch.from} to ${ch.ip}`); dev.ip = ch.ip; }
      devicesChanged = true;
    }
    if (c.autoAdd && !first) {
      const since = Math.max(d.baselineAt, Number(c.autoAddSince) || 0);
      const fresh = findNew(clients, mon.devices || [], { ignored: [...d.ignored, ...d.autoAdded], seen: d.seen })
        .filter((x) => x.firstSeen > since);
      for (const x of fresh.slice(0, 20)) {
        if ((mon.devices || []).length >= 300) break;
        mon.devices.push(deviceFrom(x));
        d.autoAdded.push(x.mac);
        d.added.unshift({ name: x.name, ip: x.ip, at: now, auto: true });
        devicesChanged = true;
      }
      d.autoAdded = d.autoAdded.slice(-500);
    }
    d.added = d.added.slice(0, 20);
  }, { topic: devicesChanged ? 'settings' : 'discovery' });
  if (devicesChanged) onChange();
}

const deviceFrom = (x, extra = {}) => ({
  name: String(extra.name || x.name).trim().slice(0, 120), ip: x.ip, group: extra.group || 'Other',
  location: whereOf(x), critical: Boolean(extra.critical), mac: x.mac,
});

/** What Admin shows. */
export function view({ wifi = false } = {}) {
  const d = db();
  const mon = store.get().settings.monitor?.devices || [];
  return {
    state: { ...state, enabled: Boolean(cfg().enabled) || state.demo, autoAdd: Boolean(cfg().autoAdd) },
    candidates: findNew(clients, mon, { ignored: d.ignored, seen: d.seen, wifi }).slice(0, 200),
    wifiCount: findNew(clients, mon, { ignored: d.ignored, seen: d.seen, wifi: true }).filter((x) => !x.wired).length,
    added: d.added || [],
    ignoredCount: (d.ignored || []).length,
  };
}

/** Add one found device to the monitor. */
export function add(mac, extra = {}) {
  const x = clients.find((c) => c.mac === normMac(mac));
  if (!x) return { error: 'That device isn’t connected any more. Refresh the list and try again.' };
  const mon = store.get().settings.monitor?.devices || [];
  if (mon.some((d) => d.ip === x.ip || normMac(d.mac) === x.mac)) return { error: `${x.name} is already in the Production Monitor.` };
  if (mon.length >= 300) return { error: 'The Production Monitor already has 300 devices, the most it watches.' };
  const dev = deviceFrom(x, extra);
  store.update((db) => {
    db.settings.monitor.devices.push(dev);
    db.discovery ??= { seen: {}, ignored: [], autoAdded: [], added: [], baselineAt: null };
    db.discovery.added.unshift({ name: dev.name, ip: dev.ip, at: Date.now() / 1000, auto: false });
    db.discovery.added = db.discovery.added.slice(0, 20);
  }, { topic: 'settings' });
  onChange();
  return { device: dev };
}

export function ignore(mac, on = true) {
  const m = normMac(mac);
  if (!m) return;
  store.update((db) => {
    db.discovery ??= { seen: {}, ignored: [], autoAdded: [], added: [], baselineAt: null };
    db.discovery.ignored = db.discovery.ignored.filter((x) => x !== m);
    if (on) db.discovery.ignored.push(m);
  }, { topic: 'discovery' });
}

export function unignoreAll() {
  store.update((db) => { if (db.discovery) db.discovery.ignored = []; }, { topic: 'discovery' });
}

export function restart() {
  clearInterval(timer);
  signOut();
  timer = null;
  const c = cfg();
  const demo = process.env.DEMO === '1' && !(c.enabled && c.host && (c.apiKey || c.password));
  if (!c.enabled && !demo) { state = { enabled: false, connected: false, error: null, lastPoll: null, source: null, ports: false, demo: false }; clients = []; return; }
  poll();
  timer = setInterval(poll, EVERY_MS);
  timer.unref?.();
}
