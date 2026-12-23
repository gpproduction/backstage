import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-test-'));
process.env.DATA_DIR = dir;
const store = await import('../server/store.js');
const push = await import('../server/push.js');
const ece = createRequire(import.meta.url)('http_ece'); // comes with web-push

// A stand-in push service on this machine (https, self-signed), standing in for Apple's.
let cert = null;
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
  cert = { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
} catch { /* no openssl: the send test is skipped */ }
const received = [];
let status = 201;
const server = cert ? https.createServer(cert, (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => { received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(status); res.end(); });
}) : null;
if (server) await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => server?.close());

// A phone's keys, as an iPhone makes them when it signs up.
function phone(id) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: `https://127.0.0.1:${server?.address().port || 1}/push/${id}`, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') } };
  return { sub, ecdh, auth };
}
const reset = () => store.update((db) => { db.push = { vapid: db.push?.vapid, subs: [] }; db.settings.phone = { ...db.settings.phone, station: 'Director' }; });

test('push: Backstage makes its key pair once and keeps it', () => {
  const k = push.publicKey();
  assert.match(k, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(push.publicKey(), k);
  assert.ok(store.get().push.vapid.privateKey);
});

test('push: a phone signs up, changes its choices, and signs off', () => {
  reset();
  const { sub } = phone('a');
  const all = { chat: true, down: true, recovered: true, network: true, devices: null };
  assert.deepEqual(push.subscribe(sub, { chat: false }).prefs, { ...all, chat: false });
  assert.deepEqual(push.prefsFor(sub.endpoint), { ...all, chat: false });
  push.subscribe(sub, { recovered: false, devices: ['ATEM', 'ATEM', '', 'HyperDeck'] }); // same phone again: updated, not doubled
  assert.equal(store.get().push.subs.length, 1);
  assert.deepEqual(push.prefsFor(sub.endpoint), { ...all, recovered: false, devices: ['ATEM', 'HyperDeck'] });
  push.unsubscribe(sub.endpoint);
  assert.equal(push.prefsFor(sub.endpoint), null);
});

test('push: a phone signed up before v0.41 keeps what it chose', () => {
  assert.deepEqual(push.cleanPrefs({ chat: true, monitor: false }), { chat: true, down: false, recovered: false, network: false, devices: null });
  assert.deepEqual(push.cleanPrefs({ chat: false, monitor: true }), { chat: false, down: true, recovered: true, network: true, devices: null });
});

test('push: a bad sign-up is refused', () => {
  reset();
  assert.ok(push.subscribe({ endpoint: 'http://example.com/x', keys: { p256dh: 'a', auth: 'b' } }).error); // not https
  assert.ok(push.subscribe({ endpoint: 'https://example.com/x' }).error); // no keys
  assert.ok(push.subscribe(null).error);
  assert.equal(store.get().push.subs.length, 0);
});

test('push: at most 20 phones, the oldest drop off', () => {
  reset();
  for (let i = 0; i < 23; i += 1) push.subscribe(phone(`n${i}`).sub, {});
  assert.equal(store.get().push.subs.length, 20);
  assert.equal(push.prefsFor(phone('n0').sub.endpoint), null);
});

test('push: sends an encrypted, signed notification the phone can read', { skip: !server && 'needs openssl' }, async () => {
  reset();
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // the stand-in service's certificate is self-signed
  const p = phone('enc');
  push.subscribe(p.sub, {});
  received.length = 0;
  const out = await push.notify(() => true, { title: 'FOH to you', body: 'Mic 3 is low', tag: 't1', url: '/phone/?tab=chat' });
  assert.deepEqual(out, { sent: 1, total: 1 });
  const r = received[0];
  assert.equal(r.url, '/push/enc');
  assert.equal(r.headers['content-encoding'], 'aes128gcm');
  assert.match(r.headers.authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
  assert.equal(r.headers.urgency, 'high');
  const plain = ece.decrypt(r.body, { version: 'aes128gcm', privateKey: p.ecdh, authSecret: p.auth.toString('base64url') });
  assert.deepEqual(JSON.parse(plain.toString()), { title: 'FOH to you', body: 'Mic 3 is low', tag: 't1', url: '/phone/?tab=chat' });
});

test('push: a phone that turned notifications off (410) is forgotten', { skip: !server && 'needs openssl' }, async () => {
  reset();
  const p = phone('gone');
  push.subscribe(p.sub, {});
  status = 410;
  const out = await push.notify(() => true, { title: 'x', body: 'y' });
  status = 201;
  assert.deepEqual(out, { sent: 0, total: 1 });
  assert.equal(push.prefsFor(p.sub.endpoint), null);
});

test('push: chat notifies for messages to the phone or to everyone, not its own', { skip: !server && 'needs openssl' }, async () => {
  reset();
  const yes = phone('chat-yes'), no = phone('chat-no');
  push.subscribe(yes.sub, { chat: true });
  push.subscribe(no.sub, { chat: false });
  const sent = async (m) => { received.length = 0; push.onChat(m); await new Promise((r) => setTimeout(r, 400)); return received.map((x) => x.url); };
  assert.deepEqual(await sent({ id: '1', from: 'FOH', to: 'all', text: 'hi' }), ['/push/chat-yes']);
  assert.deepEqual(await sent({ id: '2', from: 'FOH', to: 'Director', text: 'hi' }), ['/push/chat-yes']);
  assert.deepEqual(await sent({ id: '3', from: 'FOH', to: 'Cameras', text: 'hi' }), []); // someone else's
  assert.deepEqual(await sent({ id: '4', from: 'Director', to: 'all', text: 'hi' }), []); // the phone's own
});

test('push: devices going down or coming back, critical ones or the ones a phone picks', { skip: !server && 'needs openssl' }, async () => {
  reset();
  const crit = phone('crit'), pick = phone('pick'), nodown = phone('nodown');
  push.subscribe(crit.sub, {}); // critical devices, everything on
  push.subscribe(pick.sub, { devices: ['Lobby TV'] }); // just this one
  push.subscribe(nodown.sub, { down: false }); // critical, only "back"
  const sent = async (x) => { received.length = 0; push.onDevice(x); await new Promise((r) => setTimeout(r, 400)); return received.map((r) => r.url).sort(); };
  assert.deepEqual(await sent({ kind: 'down', device: 'ATEM', critical: true, message: 'm' }), ['/push/crit']);
  assert.deepEqual(await sent({ kind: 'recovered', device: 'ATEM', critical: true, message: 'm' }), ['/push/crit', '/push/nodown']);
  assert.deepEqual(await sent({ kind: 'down', device: 'Lobby TV', critical: false, message: 'm' }), ['/push/pick']);
  assert.deepEqual(await sent({ kind: 'down', device: 'Printer', critical: false, message: 'm' }), []);
});

test('push: network problems, for phones that want them; device alerts come through onDevice', { skip: !server && 'needs openssl' }, async () => {
  reset();
  const a = phone('net-yes'), b = phone('net-no');
  push.subscribe(a.sub, {});
  push.subscribe(b.sub, { network: false });
  received.length = 0;
  push.onAlert({ id: 'n1', source: 'monitor', level: 'warn', kind: 'network', title: 'Network event', message: '5 devices dropped' });
  push.onAlert({ source: 'monitor', level: 'critical', kind: 'down', title: 'x', message: 'y', device: 'ATEM' }); // not twice
  push.onAlert({ source: 'analyzer', level: 'warn', kind: 'network', title: 'x', message: 'y' });
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(received.map((x) => x.url), ['/push/net-yes']);
});
