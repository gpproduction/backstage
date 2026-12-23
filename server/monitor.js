// Production Monitor: watches the production gear on 192.168.1.x and logs every drop.
//
// Runs inside Backstage on the NAS (no extra server, nothing on a production Mac):
//   • every `intervalSeconds` (2 s) each device gets an ICMP ping (fping, one process per round),
//     and the four safe services also get a TCP connect check, which then decides up or down;
//   • one failed check then a recovery = a "missed check" (blip); `outageAfterMisses` (2) in a row =
//     an outage that starts at the FIRST miss; `networkMinDevices` (3) devices whose first miss falls
//     within `networkWindowSeconds` (6) = one network event, grouped by switch;
//   • per-minute buckets for 24 h (in memory), events for `keepEventDays` (30) in
//     data/monitor-events.jsonl (later lines with the same id update earlier ones);
//   • alerts when a critical device goes down or comes back, and on every network event.
// Ported from the standalone "Production Monitor" (handoff, Dec 2026); its rules are kept as they were.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import * as store from './store.js';
import * as alerts from './alerts.js';
import { startOfDay } from './unifi.js';

export const events = new EventEmitter();
export const GROUP_ORDER = ['Video', 'Control', 'Audio', 'Computers', 'Smart Plugs'];

// ---- safety: who may get a TCP connection ------------------------------------------------
// Companion holds connections to the Stream Deck docks, the ATEM, the HyperDeck, the Videohub and
// the Kasa plugs; opening extra connections to them every 2 s can knock Companion off. They are
// pinged only, whatever port someone types in. Only these services are TCP-checked.
export const SAFE_TCP = [
  { port: 80, match: /ptz/i, what: 'PTZOptics camera' },
  { port: 8000, match: /companion|south ?booth/i, what: 'Companion' },
  { port: 1025, match: /propresenter/i, what: 'ProPresenter' },
  { port: 8080, match: /camera control|video control/i, what: 'Camera Control' },
];
const NEVER_TCP = /atem|hyperdeck|videohub|stream ?deck|dock|kasa|plug/i;

/** May this device get a TCP check on its port? Only the four safe services, never Companion-held gear. */
export function tcpAllowed(spec) {
  const port = Number(spec?.port);
  if (!Number.isInteger(port) || port < 1) return false;
  const name = String(spec.name || '');
  if (NEVER_TCP.test(name) || /smart plugs/i.test(spec.group || '')) return false;
  return SAFE_TCP.some((s) => s.port === port && s.match.test(name));
}

// ---- pure helpers (unit-tested) ---------------------------------------------------------------

export function fmtDur(s) {
  s = Math.round(s);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** The switch a device hangs off: the part of its location before " · ". */
export const switchOf = (location) => String(location || '').split(' · ')[0].trim() || 'Unknown';

export function describeFailure(dev) {
  if (dev.mode === 'tcp' && dev.pingOk && !dev.tcpOk) return `Answers ping but its service on port ${dev.spec.port} is not answering.`;
  if (dev.mode === 'tcp' && !dev.pingOk && dev.tcpOk) return 'Service answers but ping does not.';
  return 'Not answering on the network.';
}

export function networkNote(names, specsByName) {
  const counts = new Map();
  for (const n of names) {
    const sw = switchOf(specsByName.get(n)?.location);
    counts.set(sw, (counts.get(sw) || 0) + 1);
  }
  const list = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, v]) => `${k} (${v})`);
  return `Where they connect: ${list.join(', ')}.`;
}

/** fping -C 1 -q output ("192.168.1.5 : 0.52" / "192.168.1.5 : -") → Map ip → { ok, ms }. */
export function parseFping(text) {
  const out = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(\S+)\s*:\s*(.+?)\s*$/.exec(line);
    if (!m || m[2].includes('xmt/rcv')) continue;
    const first = m[2].split(/\s+/)[0];
    const ms = Number(first);
    out.set(m[1], first !== '-' && Number.isFinite(ms) ? { ok: true, ms } : { ok: false, ms: null });
  }
  return out;
}

/** ping (iputils or busybox) output → round-trip ms, or null. */
export function parsePingTime(text) {
  const m = /time[=<]\s*([\d.]+)\s*ms/.exec(String(text));
  return m ? Number(m[1]) : null;
}

const pad = (n) => String(n).padStart(2, '0');
function stamp(sec, timeZone) {
  if (sec == null || sec === '') return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(sec * 1000)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${pad(Number(p.hour) % 24)}:${p.minute}:${p.second}`;
}

/** The event log as CSV: start, end, duration_seconds, kind, device, ip, location, note (oldest first). */
export function eventsCsv(list, timeZone = 'America/New_York') {
  const q = (v) => `"${(v == null ? '' : String(v)).replace(/"/g, '""')}"`;
  const rows = ['start,end,duration_seconds,kind,device,ip,location,note'];
  for (const e of [...list].sort((a, b) => a.start - b.start)) {
    const dev = e.device || (e.devices || []).join('; ');
    rows.push([stamp(e.start, timeZone), e.end != null ? stamp(e.end, timeZone) : '', e.duration ?? '', e.kind, dev, e.ip || '', e.location || '', e.note || ''].map(q).join(','));
  }
  return `﻿${rows.join('\r\n')}\r\n`; // BOM so Excel reads the · and accents right
}

/**
 * Read an events.jsonl (ours or the standalone monitor's): later lines with the same id update
 * earlier ones; anything older than `keepDays` is dropped; anything left open is closed at its start
 * "(monitor stopped before it recovered)". Returns the events oldest first.
 */
export function readEventLines(text, { keepDays = 30, now = Date.now() / 1000 } = {}) {
  const cutoff = now - keepDays * 86400;
  const byId = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || typeof e !== 'object' || !e.id || typeof e.start !== 'number' || !e.kind) continue;
    if (e.start >= cutoff) byId.set(String(e.id), e);
    else byId.delete(String(e.id));
  }
  const list = [...byId.values()].sort((a, b) => a.start - b.start);
  for (const e of list) {
    if (e.end == null && e.kind !== 'monitor') {
      e.end = e.start;
      e.duration = 0;
      e.note = `${e.note || ''} (monitor stopped before it recovered)`.trim();
    }
  }
  return list;
}

// ---- the decision core (no I/O: driven by tests and by the runtime loop) ------------------------

const keyOf = (spec) => `${spec.ip}|${spec.name}`;

export class MonitorCore {
  /**
   * settings: { outageAfterMisses, networkWindowSeconds, networkMinDevices }
   * onEvent(e, isNew): persist; onAlert({ level, title, message, kind }): notify (critical devices
   * and network events). onDevice({ kind: 'down'|'recovered', device, ip, group, critical, message }):
   * any device, for phone notifications that pick their own devices.
   */
  constructor({ settings, specs = [], pingAvailable = true, onEvent = () => {}, onAlert = () => {}, onDevice = () => {}, log = [] } = {}) {
    this.settings = settings;
    this.onEvent = onEvent;
    this.onAlert = onAlert;
    this.onDevice = onDevice;
    this.log = log; // events, oldest first
    this.recentFailStarts = []; // [{ t, dev }] first misses, for network events
    this.openNetworkEvent = null;
    this.seq = 0;
    this.devices = [];
    this.pingAvailable = pingAvailable;
    this.setDevices(specs);
  }

  setDevices(specs) {
    const old = new Map(this.devices.map((d) => [d.key, d]));
    this.devices = specs.filter((s) => s && s.ip && s.enabled !== false).map((spec) => {
      const prev = old.get(keyOf(spec));
      const d = prev || {
        key: keyOf(spec), status: 'unknown', misses: 0, failStarted: null, outageEvent: null,
        pingOk: null, pingMs: null, tcpOk: null, tcpMs: null, lastOk: null, lastCheck: null, minutes: new Map(),
      };
      d.spec = spec;
      d.mode = tcpAllowed(spec) ? 'tcp' : this.pingAvailable ? 'ping' : 'none';
      if (d.mode === 'none') d.status = 'unmonitored';
      else if (d.status === 'unmonitored') d.status = 'unknown';
      return d;
    });
  }

  newEvent(kind, start, fields) {
    this.seq += 1;
    const e = { id: `${Math.round(start * 1000)}-${this.seq}`, kind, start, end: null, ...fields };
    this.log.push(e);
    this.onEvent(e, true);
    return e;
  }

  closeEvent(e, end, fields = {}) {
    e.end = end;
    e.duration = Math.round((end - e.start) * 10) / 10;
    Object.assign(e, fields);
    this.onEvent(e, false);
  }

  record(d, now, ok, latency) {
    const m = Math.floor(now / 60);
    let b = d.minutes.get(m);
    if (!b) {
      b = [0, 0, 0, 0, 0];
      d.minutes.set(m, b);
      for (const k of d.minutes.keys()) { if (k <= m - 1440) d.minutes.delete(k); else break; }
    }
    b[0] += 1;
    if (!ok) b[1] += 1;
    if (latency != null) { b[2] += latency; b[3] += 1; b[4] = Math.max(b[4], latency); }
  }

  /** results: Map key → { pingOk, pingMs, tcpOk, tcpMs } for one round, all at time `now` (seconds). */
  apply(now, results) {
    for (const d of this.devices) {
      const r = results.get(d.key);
      if (!r || d.mode === 'none') continue;
      this.applyOne(now, d, r);
    }
  }

  applyOne(now, d, r) {
    const { outageAfterMisses: need } = this.settings;
    d.lastCheck = now;
    d.pingOk = r.pingOk ?? null;
    d.pingMs = r.pingMs ?? null;
    d.tcpOk = d.mode === 'tcp' ? r.tcpOk ?? false : null;
    d.tcpMs = d.mode === 'tcp' ? r.tcpMs ?? null : null;
    const ok = d.mode === 'tcp' ? Boolean(d.tcpOk) : Boolean(d.pingOk);
    this.record(d, now, ok, d.pingMs ?? d.tcpMs);
    const base = () => ({ ip: d.spec.ip, device: d.spec.name, group: d.spec.group || 'Other', location: d.spec.location || '', critical: Boolean(d.spec.critical) });

    if (ok) {
      if (d.status === 'down' && d.outageEvent) {
        this.closeEvent(d.outageEvent, now);
        if (d.spec.critical) this.onAlert({ level: 'ok', kind: 'recovered', device: d.spec.name, title: 'Back online', message: `${d.spec.name} is back after ${fmtDur(now - d.outageEvent.start)}` });
        this.onDevice({ ...base(), kind: 'recovered', message: `${d.spec.name} is back after ${fmtDur(now - d.outageEvent.start)}.` });
        d.outageEvent = null;
      } else if (d.status === 'blip' && d.failStarted != null) {
        const e = this.newEvent('blip', d.failStarted, base());
        this.closeEvent(e, now);
      }
      d.status = 'up';
      d.misses = 0;
      d.failStarted = null;
      d.lastOk = now;
      return;
    }

    d.misses += 1;
    if (d.misses === 1) {
      d.failStarted = now;
      this.recentFailStarts.push({ t: now, dev: d });
      this.detectNetworkEvent(now);
    }
    if (d.misses >= need) {
      if (d.status !== 'down') {
        const note = describeFailure(d);
        // Starts at the first miss, not the check that confirmed it.
        d.outageEvent = this.newEvent('outage', d.failStarted, { ...base(), note });
        if (d.spec.critical) this.onAlert({ level: 'critical', kind: 'down', device: d.spec.name, title: 'Production device down', message: `${d.spec.name} (${d.spec.ip}) stopped answering. ${note}` });
        this.onDevice({ ...base(), kind: 'down', message: `${d.spec.name} (${d.spec.ip}) stopped answering. ${note}`.trim() });
      }
      d.status = 'down';
    } else if (['up', 'blip', 'unknown'].includes(d.status)) {
      d.status = 'blip';
    }
  }

  detectNetworkEvent(now) {
    const win = this.settings.networkWindowSeconds;
    while (this.recentFailStarts.length && now - this.recentFailStarts[0].t > win) this.recentFailStarts.shift();
    const devs = new Map(this.recentFailStarts.map((x) => [x.dev.key, x.dev]));
    if (devs.size < this.settings.networkMinDevices) return;
    const specs = new Map(this.devices.map((d) => [d.spec.name, d.spec]));
    const open = this.openNetworkEvent;
    if (open && now - open.start <= win * 2) {
      for (const d of devs.values()) if (!open.devices.includes(d.spec.name)) open.devices.push(d.spec.name);
      open.note = networkNote(open.devices, specs);
      this.onEvent(open, false);
      return;
    }
    const start = Math.min(...this.recentFailStarts.map((x) => x.t));
    const names = [...devs.values()].map((d) => d.spec.name);
    this.openNetworkEvent = this.newEvent('network', start, { devices: names, note: networkNote(names, specs) });
    this.closeEvent(this.openNetworkEvent, now);
    this.onAlert({ level: 'warn', kind: 'network', title: 'Network event', message: `${names.length} devices dropped at the same time. ${this.openNetworkEvent.note}` });
  }

  summary(d, now) {
    const nowM = Math.floor(now / 60);
    const strip = [];
    for (let m = nowM - 59; m <= nowM; m += 1) {
      const b = d.minutes.get(m);
      strip.push(b ? [b[0], b[1], b[3] ? Math.round((b[2] / b[3]) * 10) / 10 : null, Math.round(b[4] * 10) / 10] : null);
    }
    let checks = 0; let fails = 0; let hChecks = 0; let hFails = 0; const lat = [];
    for (const [m, b] of d.minutes) {
      if (m > nowM - 1440) { checks += b[0]; fails += b[1]; }
      if (m > nowM - 60) { hChecks += b[0]; hFails += b[1]; if (b[3]) lat.push(b[2] / b[3]); }
    }
    const pct = (a, n) => (n ? Math.round((10000 * a) / n) / 100 : null);
    return {
      name: d.spec.name, ip: d.spec.ip, port: d.mode === 'tcp' ? d.spec.port : null,
      group: d.spec.group || 'Other', location: d.spec.location || '', critical: Boolean(d.spec.critical),
      mode: d.mode, status: d.status,
      pingOk: d.pingOk, tcpOk: d.tcpOk, pingMs: d.pingMs, tcpMs: d.tcpMs,
      lastOk: d.lastOk, lastCheck: d.lastCheck,
      downSince: d.status === 'down' ? d.failStarted : null,
      uptime24h: pct(checks - fails, checks),
      loss1h: pct(hFails, hChecks),
      avgMs1h: lat.length ? Math.round((lat.reduce((a, v) => a + v, 0) / lat.length) * 10) / 10 : null,
      strip,
    };
  }
}

// ---- checks (network) ------------------------------------------------------------------------------

let pingMethod = { method: 'none', reason: 'not checked yet' };
export const getPingMethod = () => pingMethod;

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let child;
    try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) { resolve({ code: -1, out: '', error: err }); return; }
    const finish = (code, error) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out, error }); };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(-1, new Error('timeout')); }, timeoutMs);
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    child.on('error', (err) => finish(-1, err));
    child.on('close', (code) => finish(code));
  });
}

/** Work out how this container can ping: fping (one process per round), plain ping, or not at all. */
export async function detectPing() {
  if (spawnSync('fping', ['-v'], { stdio: 'ignore' }).status === 0) {
    const r = await run('fping', ['-C', '1', '-q', '-t', '500', '127.0.0.1'], 4000);
    if (parseFping(r.out).get('127.0.0.1')?.ok) return { method: 'fping', reason: null };
    pingMethod = { method: 'none', reason: `fping is installed but can't send pings here (${r.out.trim().split('\n').pop() || 'no reply'}). The container needs NET_RAW.` };
  }
  const p = await run('ping', ['-c', '1', '-W', '1', '127.0.0.1'], 4000);
  if (p.code === 0) return { method: 'ping', reason: null };
  return { method: 'none', reason: p.error?.code === 'ENOENT' ? 'No ping program in this container.' : `ping can't send pings here (${String(p.out).trim().split('\n').pop() || 'no reply'}). The container needs NET_RAW.` };
}

async function pingAll(ips, timeoutMs) {
  const res = new Map();
  if (pingMethod.method === 'fping' && ips.length) {
    const r = await run('fping', ['-C', '1', '-q', '-t', String(timeoutMs), ...ips], timeoutMs + 2000 + ips.length * 20);
    const parsed = parseFping(r.out);
    for (const ip of ips) res.set(ip, parsed.get(ip) || { ok: false, ms: null });
  } else if (pingMethod.method === 'ping') {
    const secs = String(Math.max(1, Math.round(timeoutMs / 1000)));
    await Promise.all(ips.map(async (ip) => {
      const r = await run('ping', ['-c', '1', '-W', secs, ip], timeoutMs + 1500);
      res.set(ip, r.code === 0 ? { ok: true, ms: parsePingTime(r.out) } : { ok: false, ms: null });
    }));
  }
  return res;
}

export function tcpCheck(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const sock = net.connect({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(ok ? { ok: true, ms: Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10 } : { ok: false, ms: null });
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

/** One round of real checks → Map key → result. */
async function realChecks(devices, timeoutMs) {
  const pingIps = [...new Set(devices.filter((d) => d.mode !== 'none').map((d) => d.spec.ip))];
  const [pings, tcps] = await Promise.all([
    pingAll(pingIps, timeoutMs),
    Promise.all(devices.filter((d) => d.mode === 'tcp').map(async (d) => [d.key, await tcpCheck(d.spec.ip, Number(d.spec.port), timeoutMs)])),
  ]);
  const tcpMap = new Map(tcps);
  const out = new Map();
  for (const d of devices) {
    if (d.mode === 'none') continue;
    const p = pings.get(d.spec.ip) || { ok: false, ms: null };
    const t = tcpMap.get(d.key);
    out.set(d.key, { pingOk: pingMethod.method === 'none' ? null : p.ok, pingMs: p.ms, tcpOk: t ? t.ok : null, tcpMs: t ? t.ms : null });
  }
  return out;
}

// Demo (DEMO=1, monitor not turned on): mostly quiet, the odd missed check, a dock outage every
// 15 minutes, and every 20 minutes three Amp Room devices drop together (a network event).
let demoT = 0;
function demoChecks(devices) {
  demoT += 1;
  const out = new Map();
  const ampRoom = devices.filter((d) => switchOf(d.spec.location) === 'Amp Room USW').slice(0, 3).map((d) => d.key);
  for (const d of devices) {
    let ok = Math.random() > 0.0003; // the odd missed check
    if (d.spec.name.startsWith('Plug 3')) ok = false; // offline when the inventory was taken
    if (/Stream Deck Dock · Control Room/.test(d.spec.name) && demoT % 450 > 440) ok = false; // a 20 s outage every 15 minutes
    if (ampRoom.includes(d.key) && demoT % 600 === 300) ok = false; // a network event every 20 minutes
    const ms = ok ? Math.round((0.4 + Math.random() * (d.spec.location === 'Wi-Fi' ? 12 : 1.5)) * 10) / 10 : null;
    out.set(d.key, { pingOk: ok, pingMs: ms, tcpOk: d.mode === 'tcp' ? ok : null, tcpMs: d.mode === 'tcp' && ok ? ms + 0.4 : null });
  }
  return out;
}

// ---- runtime ----------------------------------------------------------------------------------------

const cfg = () => store.get().settings.monitor;
const eventsFile = () => path.join(store.DATA_DIR, 'monitor-events.jsonl');
let core = null;
let started = null;
let loopTimer = null;
let running = false;
let demo = false;
let replaying = false; // demo start-up: filling in the past hour
let lastCompact = 0;

function persist(e) {
  try {
    fs.mkdirSync(path.dirname(eventsFile()), { recursive: true });
    fs.appendFileSync(eventsFile(), `${JSON.stringify(e)}\n`);
  } catch (err) { console.warn('[monitor] could not save an event:', err.message); }
}

/** Rewrite the log with only events inside the retention window. */
export function compact() {
  if (!core || demo) return; // demo events are never written to disk
  const cutoff = Date.now() / 1000 - (Number(cfg().keepEventDays) || 30) * 86400;
  core.log.splice(0, core.log.length, ...core.log.filter((e) => e.start >= cutoff));
  try {
    fs.mkdirSync(path.dirname(eventsFile()), { recursive: true });
    const tmp = `${eventsFile()}.tmp`;
    fs.writeFileSync(tmp, core.log.map((e) => JSON.stringify(e)).join('\n') + (core.log.length ? '\n' : ''));
    fs.renameSync(tmp, eventsFile());
  } catch (err) { console.warn('[monitor] could not compact the event log:', err.message); }
}

function coreSettings(c) {
  return {
    outageAfterMisses: Math.max(1, Number(c.outageAfterMisses) || 2),
    networkWindowSeconds: Math.max(1, Number(c.networkWindowSeconds) || 6),
    networkMinDevices: Math.max(2, Number(c.networkMinDevices) || 3),
  };
}

async function loop() {
  if (!core) return;
  const c = cfg();
  const t0 = Date.now();
  running = true;
  try {
    const results = demo ? demoChecks(core.devices) : await realChecks(core.devices, Number(c.timeoutMs) || 1000);
    if (core) core.apply(Date.now() / 1000, results);
    if (Date.now() - lastCompact > 6 * 3600_000) { compact(); lastCompact = Date.now(); }
    events.emit('change');
  } catch (err) {
    console.warn('[monitor] round failed:', err.message);
  } finally {
    running = false;
  }
  const interval = Math.max(1, Number(c.intervalSeconds) || 2) * 1000;
  if (core) loopTimer = setTimeout(loop, Math.max(200, interval - (Date.now() - t0)));
}

function loadLog() {
  let text = '';
  try { text = fs.readFileSync(eventsFile(), 'utf8'); } catch { /* first run */ }
  const list = readEventLines(text, { keepDays: Number(cfg().keepEventDays) || 30 });
  return list;
}

export async function start() {
  stop();
  const c = cfg();
  demo = process.env.DEMO === '1' && !c.enabled;
  if (!c.enabled && !demo) return;
  pingMethod = demo ? { method: 'demo', reason: null } : await detectPing();
  if (pingMethod.method === 'none') console.warn(`[monitor] ICMP ping unavailable: ${pingMethod.reason} Only the TCP-checked services are monitored.`);
  const log = demo ? [] : loadLog();
  core = new MonitorCore({
    settings: coreSettings(c),
    specs: c.devices || [],
    pingAvailable: pingMethod.method !== 'none',
    log,
    onEvent: (e) => { if (!demo) persist(e); },
    onAlert: (a) => { if (!replaying) alerts.raise({ source: 'monitor', ...a }); },
    onDevice: (x) => { if (!replaying) events.emit('device', x); }, // phone notifications
  });
  if (!demo) compact(); // writes back closed-on-restart events and trims old ones
  lastCompact = Date.now();
  started = Date.now() / 1000;
  if (demo) {
    // Demo: replay the last hour so the strips, totals and log look like a monitor that has been running.
    started -= 3600;
    core.newEvent('monitor', started, { note: `Monitor started, watching ${core.devices.length} devices` });
    const step = Number(c.intervalSeconds) || 2;
    // No alerts for the replayed hour: they would all appear at once, stamped "now".
    replaying = true;
    try {
      for (let t = started + step; t < Date.now() / 1000; t += step) core.apply(t, demoChecks(core.devices));
    } finally {
      replaying = false;
    }
  } else {
    core.newEvent('monitor', started, { note: `Monitor started, watching ${core.devices.length} devices` });
  }
  console.log(`[monitor] watching ${core.devices.length} devices every ${Number(c.intervalSeconds) || 2}s (${pingMethod.method})`);
  loop();
}

export function stop() {
  clearTimeout(loopTimer);
  loopTimer = null;
  core = null;
}

/** Settings changed: keep state for devices that are still there; restart if on/off changed. */
export async function restart() {
  const c = cfg();
  const shouldRun = c.enabled || process.env.DEMO === '1';
  if (!core || !shouldRun || demo !== (process.env.DEMO === '1' && !c.enabled)) { await start(); events.emit('change'); return; }
  core.settings = coreSettings(c);
  core.setDevices(c.devices || []);
  events.emit('change');
}

export function getStatus(now = Date.now() / 1000) {
  const c = cfg();
  if (!core) return { enabled: Boolean(c.enabled), running: false, now, devices: [], counts: null, ping: pingMethod };
  const dayStart = startOfDay(store.get().settings.display.timezone, now * 1000) / 1000;
  const devs = core.devices.map((d) => core.summary(d, now));
  const today = core.log.filter((e) => e.start >= dayStart);
  return {
    enabled: Boolean(c.enabled), running: true, demo, now, started,
    interval: Number(c.intervalSeconds) || 2, outageAfterMisses: core.settings.outageAfterMisses,
    ping: pingMethod,
    devices: devs,
    counts: {
      total: devs.filter((d) => d.status !== 'unmonitored').length,
      down: devs.filter((d) => d.status === 'down').length,
      blip: devs.filter((d) => d.status === 'blip').length,
      unmonitored: devs.filter((d) => d.status === 'unmonitored').length,
      outagesToday: today.filter((e) => e.kind === 'outage').length,
      blipsToday: today.filter((e) => e.kind === 'blip').length,
      networkToday: today.filter((e) => e.kind === 'network').length,
    },
  };
}

/** Events newest first, last `days` days, at most `limit`. */
export function getEvents(days = 1, limit = 2000) {
  if (!core) return [];
  const cutoff = Date.now() / 1000 - Math.min(Math.max(1, days), Number(cfg().keepEventDays) || 30) * 86400;
  return core.log.filter((e) => e.start >= cutoff).slice(-limit).reverse();
}

export function csv(days = null) {
  const list = core ? core.log.filter((e) => days == null || e.start >= Date.now() / 1000 - days * 86400) : [];
  return eventsCsv(list, store.get().settings.display.timezone);
}

/**
 * Bring in the standalone monitor's history: either its live API (http://<mac>:8090) or the text of
 * its events.jsonl. Events already here (same id) are skipped. Returns { added, skipped }.
 */
export async function importHistory({ url, text }) {
  if (!core) throw Object.assign(new Error('Turn the Production Monitor on first.'), { status: 400 });
  let lines = text;
  if (!lines && url) {
    const base = String(url).trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^/]+/.test(base)) throw Object.assign(new Error('Use an address like http://192.168.1.39:8090'), { status: 400 });
    const res = await fetch(`${base}/api/events?days=${Number(cfg().keepEventDays) || 30}`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw Object.assign(new Error(`The standalone monitor answered ${res.status}`), { status: 502 });
    const list = await res.json();
    if (!Array.isArray(list)) throw Object.assign(new Error('That address did not return an event list'), { status: 502 });
    lines = list.map((e) => JSON.stringify(e)).join('\n');
  }
  const incoming = readEventLines(lines || '', { keepDays: Number(cfg().keepEventDays) || 30 });
  const have = new Set(core.log.map((e) => String(e.id)));
  let added = 0;
  for (const e of incoming) {
    // The standalone monitor uses the same id format as this one, so keep its ids apart.
    const id = String(e.id).startsWith('mac-') ? String(e.id) : `mac-${e.id}`;
    if (have.has(id)) continue;
    core.log.push({ ...e, id, imported: true });
    have.add(id);
    added += 1;
  }
  core.log.sort((a, b) => a.start - b.start);
  if (added) compact();
  events.emit('change');
  return { added, skipped: incoming.length - added };
}

/** For tests. */
export const _core = () => core;
export const _isRunning = () => running;
