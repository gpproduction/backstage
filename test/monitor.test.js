import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-test-'));
const m = await import('../server/monitor.js');
const { DEFAULT_MONITOR_DEVICES } = await import('../server/monitor-inventory.js');
const { MonitorCore, tcpAllowed, parseFping, parsePingTime, describeFailure, readEventLines, eventsCsv, networkNote, switchOf, fmtDur, tcpCheck } = m;

const SETTINGS = { outageAfterMisses: 2, networkWindowSeconds: 6, networkMinDevices: 3 };
const spec = (name, ip, extra = {}) => ({ name, ip, group: 'Video', location: 'Amp Room USW · Port 1', critical: true, ...extra });

/** A core plus a helper to run one 2-second round where `down` lists the device names that fail. */
function rig(specs, settings = SETTINGS) {
  const saved = [];
  const alerts = [];
  const core = new MonitorCore({ settings, specs, onEvent: (e) => saved.push(structuredClone(e)), onAlert: (a) => alerts.push(a) });
  const round = (t, down = [], extra = {}) => {
    const res = new Map();
    for (const d of core.devices) {
      const fail = down.includes(d.spec.name);
      res.set(d.key, { pingOk: extra[d.spec.name]?.pingOk ?? !fail, pingMs: fail ? null : 0.6, tcpOk: d.mode === 'tcp' ? (extra[d.spec.name]?.tcpOk ?? !fail) : null, tcpMs: null });
    }
    core.apply(t, res);
  };
  return { core, saved, alerts, round, events: () => core.log.filter((e) => e.kind !== 'monitor') };
}

test('a single dropped check is a "missed check", not an outage', () => {
  const r = rig([spec('ATEM', '10.0.0.15')]);
  r.round(1000);
  r.round(1002, ['ATEM']);
  assert.equal(r.core.devices[0].status, 'blip');
  r.round(1004);
  const ev = r.events();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].kind, 'blip');
  assert.equal(ev[0].start, 1002);
  assert.equal(ev[0].end, 1004);
  assert.equal(ev[0].duration, 2);
  assert.equal(r.alerts.length, 0);
  assert.equal(r.core.devices[0].status, 'up');
});

test('about 10 s unplugged is an outage starting at the FIRST miss, with down and back alerts for critical gear', () => {
  const r = rig([spec('HyperDeck', '10.0.0.10'), spec('TouchOSC Mini', '10.0.0.151', { critical: false, group: 'Control', location: 'Wi-Fi' })]);
  r.round(2000);
  for (let t = 2002; t <= 2012; t += 2) r.round(t, ['HyperDeck', 'TouchOSC Mini']);
  assert.equal(r.core.devices[0].status, 'down');
  const open = r.events().find((e) => e.device === 'HyperDeck');
  assert.equal(open.kind, 'outage');
  assert.equal(open.start, 2002); // first miss, not 2004 when it was confirmed
  assert.equal(open.end, null); // "still down"
  assert.equal(open.note, 'Not answering on the network.');
  r.round(2014);
  const closed = r.events().find((e) => e.device === 'HyperDeck');
  assert.equal(closed.end, 2014);
  assert.equal(closed.duration, 12);
  // Critical: one "down" and one "back" alert. Non-critical TouchOSC: none.
  assert.deepEqual(r.alerts.map((a) => [a.kind, a.device]), [['down', 'HyperDeck'], ['recovered', 'HyperDeck']]);
  assert.match(r.alerts[1].message, /back after 12s/);
  assert.equal(r.events().filter((e) => e.kind === 'outage').length, 2);
  // Saved twice: when it opened and when it closed (later line updates the earlier one).
  assert.equal(r.saved.filter((e) => e.id === closed.id).length, 2);
});

test('three devices failing within 6 s make one network event naming their switches', () => {
  const r = rig([
    spec('ATEM', '10.0.0.15', { location: 'Amp Room USW · Port 13' }),
    spec('Videohub', '10.0.0.25', { location: 'Amp Room USW · Port 14' }),
    spec('StudioLive 64S', '10.0.0.33', { group: 'Audio', location: 'Sound Booth USW · Port 2' }),
    spec('Lightkey iMac', '10.0.0.36', { group: 'Computers', location: 'Sanctuary Projection USW · Port 2' }),
  ]);
  r.round(3000);
  r.round(3002, ['ATEM']);
  r.round(3004, ['ATEM', 'Videohub']);
  r.round(3006, ['ATEM', 'Videohub', 'StudioLive 64S']); // third first-miss within 6 s of the first
  const net1 = r.events().filter((e) => e.kind === 'network');
  assert.equal(net1.length, 1);
  assert.equal(net1[0].start, 3002);
  assert.deepEqual(net1[0].devices.sort(), ['ATEM', 'StudioLive 64S', 'Videohub']);
  assert.equal(net1[0].note, 'Where they connect: Amp Room USW (2), Sound Booth USW (1).');
  assert.deepEqual(r.alerts.filter((a) => a.kind === 'network').length, 1);
  // A fourth device a moment later joins the same event instead of making a new one.
  r.round(3008, ['ATEM', 'Videohub', 'StudioLive 64S', 'Lightkey iMac']);
  const net2 = r.events().filter((e) => e.kind === 'network');
  assert.equal(net2.length, 1);
  assert.equal(net2[0].devices.length, 4);
});

test('devices already down before the window do not count toward a network event', () => {
  const r = rig([spec('A', '10.0.0.1'), spec('B', '10.0.0.2'), spec('C', '10.0.0.3')]);
  r.round(4000);
  r.round(4002, ['A']);
  for (let t = 4004; t <= 4020; t += 2) r.round(t, ['A']); // A has been down for a while
  r.round(4022, ['A', 'B']);
  r.round(4024, ['A', 'B', 'C']); // only B and C newly failed: 2 < 3
  assert.equal(r.events().filter((e) => e.kind === 'network').length, 0);
});

test('two devices are not enough; first misses more than 6 s apart are not one event', () => {
  const r = rig([spec('A', '10.0.0.1'), spec('B', '10.0.0.2'), spec('C', '10.0.0.3')]);
  r.round(5000);
  r.round(5002, ['A']);
  r.round(5004, []);
  r.round(5010, ['B']);
  r.round(5012, []);
  r.round(5018, ['C']); // 16 s after A
  assert.equal(r.events().filter((e) => e.kind === 'network').length, 0);
});

test('failure notes say which part stopped answering', () => {
  const d = (pingOk, tcpOk) => ({ mode: 'tcp', spec: { port: 1025 }, pingOk, tcpOk });
  assert.equal(describeFailure(d(true, false)), 'Answers ping but its service on port 1025 is not answering.');
  assert.equal(describeFailure(d(false, true)), 'Service answers but ping does not.');
  assert.equal(describeFailure(d(false, false)), 'Not answering on the network.');
  assert.equal(describeFailure({ mode: 'ping', spec: {}, pingOk: false }), 'Not answering on the network.');
  // End to end: the TCP result decides; ping is recorded too.
  const r = rig([spec('ProPresenter Mac Studio', '10.0.0.5', { port: 1025, group: 'Computers' })]);
  assert.equal(r.core.devices[0].mode, 'tcp');
  r.round(6000);
  r.round(6002, [], { 'ProPresenter Mac Studio': { pingOk: true, tcpOk: false } });
  r.round(6004, [], { 'ProPresenter Mac Studio': { pingOk: true, tcpOk: false } });
  assert.equal(r.events()[0].note, 'Answers ping but its service on port 1025 is not answering.');
});

test('never a TCP connection to the docks, ATEM, HyperDeck, Videohub or plugs — only the four safe services', () => {
  const allowed = DEFAULT_MONITOR_DEVICES.filter(tcpAllowed).map((d) => [d.name, d.port]);
  assert.deepEqual(allowed, [
    ['PTZOptics Camera 1', 80], ['Southbooth Mac mini (Companion, QLab)', 8000],
    ['ProPresenter Mac Studio', 1025], ['Video Control iMac (Camera Control, OBS)', 8080],
  ]);
  // Even if someone adds a port by mistake:
  for (const name of ['ATEM 1 M/E Production Studio 4K', 'HyperDeck', 'Videohub', 'Stream Deck Dock · Control Room', 'Plug 4 · Lobby Lamp', 'Kasa plug']) {
    assert.equal(tcpAllowed({ name, port: 80, group: 'Video' }), false, name);
    assert.equal(tcpAllowed({ name, port: 9993, group: 'Video' }), false, name);
  }
  assert.equal(tcpAllowed({ name: 'Something', port: 80, group: 'Smart Plugs' }), false);
  assert.equal(tcpAllowed({ name: 'Unknown box', port: 22 }), false); // not on the safe list
  assert.equal(tcpAllowed({ name: 'ProPresenter', port: 8080 }), false); // right name, wrong port
  const core = new MonitorCore({ settings: SETTINGS, specs: DEFAULT_MONITOR_DEVICES });
  assert.equal(core.devices.filter((d) => d.mode === 'tcp').length, 4);
});

test('without ping, only the safe TCP services are monitored; the rest say "not monitored"', () => {
  const core = new MonitorCore({ settings: SETTINGS, specs: DEFAULT_MONITOR_DEVICES, pingAvailable: false });
  assert.equal(core.devices.filter((d) => d.status === 'unmonitored').length, DEFAULT_MONITOR_DEVICES.length - 4);
  assert.equal(core.devices.filter((d) => d.mode === 'tcp').length, 4);
});

test('history survives a restart: later lines update earlier ones, open events are closed', () => {
  const now = 2_000_000_000;
  const lines = [
    { id: 'a', kind: 'outage', start: now - 100, end: null, device: 'ATEM' },
    { id: 'a', kind: 'outage', start: now - 100, end: now - 90, duration: 10, device: 'ATEM' }, // closed later
    { id: 'b', kind: 'outage', start: now - 50, end: null, device: 'HyperDeck', note: 'Not answering on the network.' }, // left open
    { id: 'c', kind: 'blip', start: now - 40 * 86400, end: now - 40 * 86400 + 2, device: 'Old' }, // past 30 days
    { id: 'd', kind: 'monitor', start: now - 30, end: null, note: 'Monitor started' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\nnot json\n';
  const list = readEventLines(lines, { keepDays: 30, now });
  assert.deepEqual(list.map((e) => e.id), ['a', 'b', 'd']);
  assert.equal(list[0].duration, 10);
  assert.equal(list[1].end, list[1].start);
  assert.equal(list[1].note, 'Not answering on the network. (monitor stopped before it recovered)');
  assert.equal(list[2].end, null); // "monitor started" markers stay as they are
});

test('CSV export has the agreed columns and opens in a spreadsheet', () => {
  const csv = eventsCsv([
    { id: '1', kind: 'network', start: 1765720000, end: 1765720004, duration: 4, devices: ['ATEM', 'Videohub'], note: 'Where they connect: Amp Room USW (2).' },
    { id: '2', kind: 'outage', start: 1765710000, end: 1765710012, duration: 12, device: 'HyperDeck', ip: '192.168.1.10', location: 'Amp Room USW · Port 12', note: 'Says "hi", then, nothing' },
  ], 'America/New_York');
  const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(lines[0], 'start,end,duration_seconds,kind,device,ip,location,note');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^"2025-12-14 \d\d:\d\d:\d\d","2025-12-14 \d\d:\d\d:\d\d","12","outage","HyperDeck","192.168.1.10","Amp Room USW · Port 12","Says ""hi"", then, nothing"$/);
  assert.match(lines[2], /"network","ATEM; Videohub",""/);
});

test('minute strip, loss over the last hour and 24 h uptime', () => {
  const r = rig([spec('Cam', '10.0.0.9')]);
  const t0 = 60 * 1_000_000; // start of a minute
  for (let i = 0; i < 30; i += 1) r.round(t0 + i * 2, i === 5 ? ['Cam'] : []); // 30 checks, 1 missed
  for (let i = 0; i < 30; i += 1) r.round(t0 + 60 + i * 2, i >= 10 && i < 25 ? ['Cam'] : []); // next minute: 15 of 30 missed
  const s = r.core.summary(r.core.devices[0], t0 + 119);
  const [prev, last] = s.strip.slice(-2);
  assert.deepEqual(prev.slice(0, 2), [30, 1]);
  assert.deepEqual(last.slice(0, 2), [30, 15]);
  assert.equal(s.strip.slice(0, -2).every((b) => b === null), true);
  assert.equal(s.loss1h, 26.67);
  assert.equal(s.uptime24h, 73.33);
  assert.equal(s.avgMs1h, 0.6);
});

test('fping and ping output are read correctly', () => {
  const p = parseFping('192.168.1.5 : 0.52\n192.168.1.15 : -\n192.168.1.10   : 1.20\ngarbage\n');
  assert.deepEqual(p.get('192.168.1.5'), { ok: true, ms: 0.52 });
  assert.deepEqual(p.get('192.168.1.15'), { ok: false, ms: null });
  assert.deepEqual(p.get('192.168.1.10'), { ok: true, ms: 1.2 });
  assert.equal(parsePingTime('64 bytes from 127.0.0.1: icmp_seq=1 ttl=64 time=0.042 ms'), 0.042); // iputils / busybox
  assert.equal(parsePingTime('64 bytes from 10.0.0.1: seq=0 ttl=64 time=1.234 ms'), 1.234); // busybox
  assert.equal(parsePingTime('timeout'), null);
  assert.equal(switchOf('Video Control Room USW · Port 16 (unmanaged switch)'), 'Video Control Room USW');
  assert.equal(switchOf('Wi-Fi'), 'Wi-Fi');
  assert.equal(fmtDur(5), '5s');
  assert.equal(fmtDur(125), '2m 5s');
  assert.equal(fmtDur(3700), '1h 1m');
  assert.equal(networkNote(['X'], new Map()), 'Where they connect: Unknown (1).');
});

test('TCP check: answers on an open port, fails fast on a closed one', async () => {
  const srv = net.createServer((s) => s.end());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const ok = await tcpCheck('127.0.0.1', port, 1000);
  assert.equal(ok.ok, true);
  assert.ok(ok.ms >= 0);
  srv.close();
  const closed = await tcpCheck('127.0.0.1', port, 1000);
  assert.equal(closed.ok, false);
});

test('the real fping path parses a live reply (skipped where fping is not installed)', { skip: spawnSync('fping', ['-v']).status !== 0 }, async () => {
  const det = await m.detectPing();
  assert.equal(det.method, 'fping');
});

test('imports the standalone monitor history over the network, once, without id clashes', async () => {
  const http = await import('node:http');
  const now = Date.now() / 1000;
  const mac = [ // newest first, as its /api/events returns them
    { id: `${Math.round((now - 60) * 1000)}-7`, kind: 'outage', start: now - 60, end: null, device: 'ATEM', ip: '192.168.1.15', note: 'Not answering on the network.' },
    { id: `${Math.round((now - 3600) * 1000)}-3`, kind: 'blip', start: now - 3600, end: now - 3598, duration: 2, device: 'Videohub', ip: '192.168.1.25' },
    { id: '1-1', kind: 'blip', start: now - 40 * 86400, end: now - 40 * 86400 + 2, device: 'Old', ip: '192.168.1.9' },
  ];
  let asked = '';
  const srv = http.createServer((req, res) => { asked = req.url; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(mac)); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  process.env.DEMO = '1';
  try {
    await m.start();
    const r1 = await m.importHistory({ url });
    assert.equal(asked, '/api/events?days=30');
    assert.deepEqual(r1, { added: 2, skipped: 0 }); // the 40-day-old one is past the 30 days kept
    const got = m._core().log.filter((e) => e.imported);
    assert.ok(got.every((e) => e.id.startsWith('mac-')));
    const open = got.find((e) => e.device === 'ATEM');
    assert.equal(open.end, open.start);
    assert.match(open.note, /\(monitor stopped before it recovered\)$/);
    assert.deepEqual(await m.importHistory({ url }), { added: 0, skipped: 2 });
    await assert.rejects(m.importHistory({ url: 'ftp://nope' }), /http:\/\/192\.168\.1\.39:8090/);
  } finally {
    m.stop();
    delete process.env.DEMO;
    srv.close();
  }
});

test('demo start-up fills in the past hour without raising alerts for it', async () => {
  const alerts = await import('../server/alerts.js');
  alerts._reset();
  process.env.DEMO = '1';
  try {
    await m.start();
    const past = m._core().log.filter((e) => e.kind === 'network' || e.kind === 'outage');
    assert.ok(past.length > 0, 'the replayed hour has outages and network events');
    assert.deepEqual(alerts.recent(), []);
  } finally {
    m.stop();
    delete process.env.DEMO;
  }
});

test('Front of House shows only devices down and back unless set to show everything', async () => {
  const { forFoh } = await import('../server/alerts.js');
  const list = [
    { id: '1', kind: 'network', level: 'warn' },
    { id: '2', kind: 'down', level: 'critical' },
    { id: '3', kind: 'recovered', level: 'ok' },
  ];
  assert.deepEqual(forFoh(list, 'down').map((a) => a.id), ['2', '3']);
  assert.equal(forFoh(list, 'all').length, 3);
  assert.equal(forFoh(list, 'off').length, 0);
});

test('monitor: every device, critical or not, reports going down and coming back (phone notifications)', () => {
  const seen = [];
  const core = new MonitorCore({ settings: SETTINGS, specs: [spec('ATEM', '10.0.0.1'), spec('Lobby TV', '10.0.0.2', { critical: false })], onDevice: (x) => seen.push(`${x.kind} ${x.device} ${x.critical}`) });
  const round = (t, down) => core.apply(t, new Map(core.devices.map((d) => [d.key, { pingOk: !down.includes(d.spec.name), pingMs: 1 }])));
  round(0, []); round(2, ['Lobby TV']); round(4, ['Lobby TV']); round(6, ['Lobby TV']); round(8, []);
  assert.deepEqual(seen, ['down Lobby TV false', 'recovered Lobby TV false']);
});
