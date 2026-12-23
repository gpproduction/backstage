import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'discovery-test-'));
delete process.env.DEMO;
const store = await import('../server/store.js');
const d = await import('../server/discovery.js');

const wired = (mac, ip, name, port = 3) => ({ mac, ip, wired: true, switchName: 'Amp Room USW', port, name });
const setMonitor = (devices) => store.update((db) => { db.settings.monitor.devices = devices; db.discovery = { seen: {}, ignored: [], autoAdded: [], added: [], baselineAt: null }; });

test('discovery: MAC addresses and private IP addresses', () => {
  assert.equal(d.normMac('AA-BB-CC-dd-ee-ff'), 'aa:bb:cc:dd:ee:ff');
  assert.equal(d.normMac('aabb.ccdd.eeff'), 'aa:bb:cc:dd:ee:ff');
  assert.equal(d.normMac('nope'), '');
  for (const ip of ['192.168.1.5', '10.0.0.1', '172.16.4.4', '172.31.0.1']) assert.ok(d.isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '192.168.1', '192.168.1.300', '', '100.65.231.22']) assert.ok(!d.isPrivateIp(ip), ip);
});

test('discovery: reads both UniFi APIs into one shape', () => {
  const sw = new Map([['11:22:33:44:55:66', 'Amp Room USW']]);
  assert.deepEqual(d.fromClassic({ mac: 'AA:BB:CC:00:00:01', ip: '192.168.1.120', is_wired: true, sw_mac: '11:22:33:44:55:66', sw_port: 9, hostname: 'dante-sl' }, sw),
    { mac: 'aa:bb:cc:00:00:01', ip: '192.168.1.120', wired: true, switchName: 'Amp Room USW', port: 9, name: 'dante-sl' });
  assert.equal(d.fromClassic({ mac: 'AA:BB:CC:00:00:02', ip: '192.168.1.7', is_wired: false, name: 'iPad' }).switchName, '');
  assert.deepEqual(d.fromIntegration({ type: 'WIRED', macAddress: 'aa:bb:cc:00:00:03', ipAddress: '192.168.1.9', name: 'BirdDog', uplinkDeviceId: 'u1' }, new Map([['u1', 'Sound Booth USW']])),
    { mac: 'aa:bb:cc:00:00:03', ip: '192.168.1.9', wired: true, switchName: 'Sound Booth USW', port: null, name: 'BirdDog' });
  assert.equal(d.fromIntegration({ type: 'VPN', name: 'x' }), null);
  assert.equal(d.whereOf({ wired: true, switchName: 'Amp Room USW', port: 9 }), 'Amp Room USW, Port 9');
  assert.equal(d.whereOf({ wired: true, switchName: 'Amp Room USW', port: null }), 'Amp Room USW');
  assert.equal(d.whereOf({ wired: false }), 'Wi-Fi');
});

test('discovery: lists connected devices the monitor doesn’t watch, wired unless asked', () => {
  const list = [wired('aa:00:00:00:00:01', '192.168.1.15', 'ATEM'), wired('aa:00:00:00:00:02', '192.168.1.120', 'Dante SL'),
    { ...wired('aa:00:00:00:00:03', '192.168.1.140', 'iPad'), wired: false }, wired('aa:00:00:00:00:04', '192.168.1.99', 'Printer'),
    wired('aa:00:00:00:00:05', '192.168.1.50', 'Moved'), wired('aa:00:00:00:00:06', '', 'No IP')];
  const mon = [{ name: 'ATEM', ip: '192.168.1.15' }, { name: 'Moved', ip: '192.168.1.51', mac: 'AA:00:00:00:00:05' }];
  assert.deepEqual(d.findNew(list, mon, { ignored: ['aa:00:00:00:00:04'] }).map((x) => x.name), ['Dante SL']);
  assert.deepEqual(d.findNew(list, mon, { wifi: true }).map((x) => x.name).sort(), ['Dante SL', 'Printer', 'iPad']);
});

test('discovery: learns a device’s MAC at its IP and follows it to a new IP, never onto another device', () => {
  const list = [wired('aa:00:00:00:00:01', '192.168.1.15', 'ATEM'), wired('aa:00:00:00:00:05', '192.168.1.60', 'Moved'), wired('aa:00:00:00:00:07', '192.168.1.33', 'Clash')];
  const mon = [{ name: 'ATEM', ip: '192.168.1.15' }, { name: 'Moved', ip: '192.168.1.50', mac: 'aa:00:00:00:00:05' },
    { name: 'Mixer', ip: '192.168.1.33' }, { name: 'Other', ip: '192.168.1.70', mac: 'aa:00:00:00:00:07' }];
  assert.deepEqual(d.addressChanges(list, mon), [{ index: 0, mac: 'aa:00:00:00:00:01' }, { index: 1, ip: '192.168.1.60', from: '192.168.1.50' }]);
});

test('discovery: the first look is the baseline; later new wired devices are added once when asked', () => {
  let changed = 0;
  d.setOnChange(() => { changed += 1; });
  setMonitor([{ name: 'ATEM', ip: '192.168.1.15', group: 'Video', location: '', critical: true }]);
  store.update((db) => { db.settings.discovery = { ...db.settings.discovery, enabled: true, autoAdd: true, autoAddSince: 0 }; });
  const base = [wired('aa:00:00:00:00:01', '192.168.1.15', 'ATEM'), wired('aa:00:00:00:00:02', '192.168.1.99', 'Printer')];
  d.ingest(base, 'test');
  assert.equal(store.get().settings.monitor.devices.length, 1, 'nothing added from the first look');
  assert.equal(store.get().settings.monitor.devices[0].mac, 'aa:00:00:00:00:01', 'learned the ATEM’s MAC');
  assert.deepEqual(d.view().candidates.map((x) => x.name), ['Printer'], 'already there, so only listed');

  store.update((db) => { db.discovery.baselineAt -= 10; for (const v of Object.values(db.discovery.seen)) v.firstSeen -= 10; }); // ten seconds later
  d.ingest([...base, wired('aa:00:00:00:00:03', '192.168.1.120', 'Dante SL', 9), { ...wired('aa:00:00:00:00:04', '192.168.1.140', 'iPad'), wired: false }], 'test');
  const devs = store.get().settings.monitor.devices;
  assert.deepEqual(devs.map((x) => x.name), ['ATEM', 'Dante SL']);
  assert.deepEqual(devs[1], { name: 'Dante SL', ip: '192.168.1.120', group: 'Other', location: 'Amp Room USW, Port 9', critical: false, mac: 'aa:00:00:00:00:03' });
  assert.equal(store.get().discovery.added[0].auto, true);
  assert.ok(changed >= 1, 'the monitor was told');

  // Removed in Admin: not added back by itself.
  store.update((db) => { db.settings.monitor.devices.pop(); });
  d.ingest([...base, wired('aa:00:00:00:00:03', '192.168.1.120', 'Dante SL', 9)], 'test');
  assert.equal(store.get().settings.monitor.devices.length, 1);
  assert.ok(d.view().candidates.some((x) => x.name === 'Dante SL'), 'still listed, to add by hand');
});

test('discovery: add, ignore and the limits', () => {
  setMonitor([]);
  store.update((db) => { db.settings.discovery.autoAdd = false; });
  d.ingest([wired('aa:00:00:00:00:02', '192.168.1.99', 'Printer'), wired('aa:00:00:00:00:03', '192.168.1.120', 'Dante SL', 9)], 'test');
  assert.equal(d.add('aa:00:00:00:00:09').error, 'That device isn’t connected any more. Refresh the list and try again.');
  const r = d.add('AA:00:00:00:00:03', { name: 'Dante stage left', group: 'Audio', critical: true });
  assert.deepEqual(r.device, { name: 'Dante stage left', ip: '192.168.1.120', group: 'Audio', location: 'Amp Room USW, Port 9', critical: true, mac: 'aa:00:00:00:00:03' });
  assert.match(d.add('aa:00:00:00:00:03').error, /already in the Production Monitor/);
  d.ignore('aa:00:00:00:00:02');
  assert.deepEqual(d.view().candidates, []);
  assert.equal(d.view().ignoredCount, 1);
  d.unignoreAll();
  assert.deepEqual(d.view().candidates.map((x) => x.name), ['Printer']);
});

// A stand-in UniFi console (self-signed HTTPS): sign-in, the classic API, the Integration API.
import https from 'node:https';
import { execFileSync } from 'node:child_process';
let cert = null;
try {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unifi-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
  cert = { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
} catch { /* no openssl: skipped */ }
const consoleLog = [];
let classicTakesKey = true;
let tokenOk = true;
const STA = [{ mac: 'AA:00:00:00:00:21', ip: '192.168.1.120', is_wired: true, sw_mac: '11:22:33:44:55:66', sw_port: 9, hostname: 'dante-sl' }];
const fake = cert && https.createServer(cert, (req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    consoleLog.push(`${req.method} ${req.url.split('?')[0]}`);
    const send = (st, j, h = {}) => { res.writeHead(st, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(j)); };
    const signedIn = tokenOk && /TOKEN=abc/.test(req.headers.cookie || '');
    const keyed = req.headers['x-api-key'] === 'k1';
    if (req.url === '/api/auth/login') {
      const b = JSON.parse(body);
      return b.username === 'backstage' && b.password === 'pw' ? (tokenOk = true, send(200, {}, { 'Set-Cookie': ['TOKEN=abc; path=/; HttpOnly'], 'X-CSRF-Token': 'c1' })) : send(401, {});
    }
    if (req.url.startsWith('/proxy/network/api/s/default/stat/sta')) return signedIn || (keyed && classicTakesKey) ? send(200, { data: STA }) : send(401, {});
    if (req.url.startsWith('/proxy/network/api/s/default/stat/device')) return send(200, { data: [{ mac: '11:22:33:44:55:66', name: 'Amp Room USW' }] });
    if (!keyed) return send(401, {});
    if (req.url.startsWith('/proxy/network/integration/v1/sites?')) return send(200, { data: [{ id: 's1', internalReference: 'default', name: 'Default' }], totalCount: 1 });
    if (req.url.startsWith('/proxy/network/integration/v1/sites/s1/clients')) return send(200, { data: [{ type: 'WIRED', macAddress: 'aa:00:00:00:00:21', ipAddress: '192.168.1.120', name: 'dante-sl', uplinkDeviceId: 'u1' }], totalCount: 1 });
    if (req.url.startsWith('/proxy/network/integration/v1/sites/s1/devices')) return send(200, { data: [{ id: 'u1', name: 'Amp Room USW' }], totalCount: 1 });
    send(404, {});
  });
});
if (fake) await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const at = (extra) => ({ host: '127.0.0.1', port: fake.address().port, site: 'default', ...extra });

test('discovery: reads the console with an API key, classic API first, then the Integration API', { skip: !fake && 'needs openssl' }, async () => {
  classicTakesKey = true;
  let got = await d.fetchClients(at({ apiKey: 'k1' }));
  assert.equal(got.source, 'classic');
  assert.deepEqual(got.list, [{ mac: 'aa:00:00:00:00:21', ip: '192.168.1.120', wired: true, switchName: 'Amp Room USW', port: 9, name: 'dante-sl' }]);
  classicTakesKey = false;
  got = await d.fetchClients(at({ apiKey: 'k1' }));
  assert.equal(got.source, 'integration');
  assert.deepEqual(got.list[0], { mac: 'aa:00:00:00:00:21', ip: '192.168.1.120', wired: true, switchName: 'Amp Room USW', port: null, name: 'dante-sl' });
  await assert.rejects(d.fetchClients(at({ apiKey: 'wrong' })), /refused the API key/);
});

test('discovery: signs in with a local account, reuses the session and signs in again when it runs out', { skip: !fake && 'needs openssl' }, async () => {
  d.signOut();
  consoleLog.length = 0;
  const c = at({ username: 'backstage', password: 'pw' });
  let got = await d.fetchClients(c);
  assert.equal(got.list[0].port, 9);
  got = await d.fetchClients(c);
  assert.equal(consoleLog.filter((x) => x === 'POST /api/auth/login').length, 1, 'one sign-in for two reads');
  tokenOk = false; // the console forgot the session
  got = await d.fetchClients(c);
  assert.equal(got.list.length, 1);
  assert.equal(consoleLog.filter((x) => x === 'POST /api/auth/login').length, 2);
  d.signOut();
  await assert.rejects(d.fetchClients(at({ username: 'backstage', password: 'nope' })), /didn’t accept that username and password/);
  await assert.rejects(d.fetchClients(at({})), /API key, or the username and password/);
  assert.equal(d.cookieFrom(['TOKEN=abc; path=/; HttpOnly', 'other=1; Secure']), 'TOKEN=abc; other=1');
  fake.close();
});
