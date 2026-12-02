import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.APP_COMMIT = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const listen = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });

test('updates wait from 30 min before a service or rehearsal until 15 min after', async () => {
  const { busyWith } = await import('../server/autoupdate.js');
  const t = (type, start, end) => ({ type, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() });
  const nine = Date.parse('2026-12-06T14:00:00Z');
  const times = [t('service', nine, nine + 75 * 60_000), t('rehearsal', nine - 3 * 3600_000, nine - 2 * 3600_000)];
  assert.equal(busyWith(times, nine - 31 * 60_000), null);
  assert.equal(busyWith(times, nine - 29 * 60_000)?.type, 'service');
  assert.equal(busyWith(times, nine + 89 * 60_000)?.type, 'service');
  assert.equal(busyWith(times, nine + 91 * 60_000), null);
  assert.equal(busyWith(times, nine - 2.5 * 3600_000)?.type, 'rehearsal');
  assert.equal(busyWith([], nine), null);
});

test('installs a newly published version, and does nothing when up to date', async () => {
  const digests = { latest: 'sha256:new', [process.env.APP_COMMIT]: 'sha256:old' };
  const registry = await listen((req, res) => {
    if (req.url.startsWith('/token')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"token":"t"}'); }
    const tag = req.url.split('/manifests/')[1];
    if (req.headers.authorization !== 'Bearer t' || !digests[tag]) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'docker-content-digest': digests[tag] }); res.end();
  });
  let updates = 0;
  const updater = await listen((req, res) => { if (req.url === '/v1/update') updates += 1; res.writeHead(200); res.end(); });
  process.env.UPDATER_URL = `http://127.0.0.1:${updater.address().port}`;
  const reg = `http://127.0.0.1:${registry.address().port}`;
  try {
    const au = await import('../server/autoupdate.js');
    const s = await au.check({ registry: reg });
    assert.equal(s.available, true);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(updates, 1);
    await au.check({ registry: reg }); // still "new" while Watchtower works: not asked again
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(updates, 1);
    digests[process.env.APP_COMMIT] = 'sha256:new'; // now running the latest
    const s2 = await au.check({ registry: reg, now: Date.now() + 11 * 60_000 });
    assert.equal(s2.available, false);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(updates, 1);
  } finally { registry.close(); updater.close(); delete process.env.UPDATER_URL; }
});
