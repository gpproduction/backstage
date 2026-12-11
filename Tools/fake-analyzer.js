#!/usr/bin/env node
// Fake Room Analyzer: connects to Backstage like the Mac app will and sends synthetic
// frames (pink-ish worship spectrum, slow level drift, an occasional clip), so Front of
// House can be tried before the real app exists. Similar in spirit to Camera Control's
// Tools/fake_atem.py.
//
//   node Tools/fake-analyzer.js --key <key> [--url ws://localhost:8080/ws/analyzer] [--rate 10] [--device "FOH Mac"]
//
// The key is in Backstage: Admin → Settings → Room Analyzer → Copy key.
// Ctrl+C to stop. It reconnects by itself if Backstage restarts.
import WebSocket from 'ws';
import { syntheticFrame } from '../server/analyzer.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? 'true' : all[i + 1]]);
  return acc;
}, []));
const url = args.url || process.env.ANALYZER_URL || 'ws://localhost:8080/ws/analyzer';
const key = args.key || process.env.ANALYZER_KEY;
const rate = Math.min(30, Math.max(1, Number(args.rate) || 10));
const device = args.device || 'FOH Mac (fake)';
if (!key) {
  console.error('Missing --key. Copy it from Backstage: Admin → Settings → Room Analyzer.');
  process.exit(1);
}

const hello = () => ({
  type: 'hello', v: 1, device, app: 'Room Analyzer (fake) 1.0', input: 'Focusrite Scarlett 2i2 — In 1', sampleRate: 48000,
  cal: { offsetDb: 127.4, at: new Date(Date.now() - 3 * 86400_000).toISOString(), correctionFile: 'EMM6-12345.txt' },
});

let backoff = 1000;
function connect() {
  const ws = new WebSocket(url, { headers: { 'x-analyzer-key': key } });
  let frameTimer = null;
  let helloTimer = null;
  const t0 = Date.now();
  let sent = 0;
  ws.on('open', () => {
    backoff = 1000;
    console.log(`Connected to ${url} — sending ${rate} frames/second`);
    ws.send(JSON.stringify(hello()));
    helloTimer = setInterval(() => ws.send(JSON.stringify(hello())), 5000);
    let centersSent = false;
    frameTimer = setInterval(() => {
      const t = (Date.now() - t0) / 1000;
      const clip = Math.random() < 1 / (rate * 20); // about once every 20 s
      ws.send(JSON.stringify(syntheticFrame(t, { clip, includeCenters: !centersSent })));
      centersSent = true;
      sent += 1;
      if (clip) console.log('  (sent a clip)');
      if (sent % (rate * 10) === 0) console.log(`  ${sent} frames sent`);
    }, 1000 / rate);
  });
  ws.on('unexpected-response', (req, res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => {
      console.error(`Backstage said ${res.statusCode}: ${body || res.statusMessage}`);
      if (res.statusCode === 401 || res.statusCode === 403) process.exit(2);
    });
  });
  ws.on('close', (code, reason) => {
    clearInterval(frameTimer); clearInterval(helloTimer);
    console.log(`Disconnected${reason?.length ? ` (${reason})` : ''}. Retrying in ${backoff / 1000}s…`);
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 15000);
  });
  ws.on('error', (err) => { if (err.code === 'ECONNREFUSED') console.error(`Can't reach ${url}`); });
}
connect();
