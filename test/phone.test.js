import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHONE_CARDS, phoneCards, phoneSettings } from '../server/phone.js';

test('phone cards: defaults, saved order, unknown and repeated ids dropped, new cards added at the end', () => {
  assert.deepEqual(phoneCards(null), PHONE_CARDS);
  const saved = [{ id: 'level', show: false }, { id: 'bogus' }, { id: 'current' }, { id: 'level', show: true }];
  const out = phoneCards(saved);
  assert.deepEqual(out.slice(0, 2), [{ id: 'level', show: false }, { id: 'current', show: true }]);
  assert.equal(out.length, PHONE_CARDS.length);
  assert.deepEqual(new Set(out.map((c) => c.id)), new Set(PHONE_CARDS.map((c) => c.id)));
  assert.equal(out.find((c) => c.id === 'order').show, false); // off unless turned on
});

test('phone settings: station cleaned and capped, monitor shows every device unless turned off', () => {
  assert.deepEqual(phoneSettings({}).station, 'Director');
  assert.equal(phoneSettings({ station: '  Pro\nducer  ' }).station, 'Pro ducer');
  assert.equal(phoneSettings({ station: 'x'.repeat(40) }).station.length, 24);
  assert.equal(phoneSettings({}).monitorAll, true);
  assert.equal(phoneSettings({ monitorAll: false }).monitorAll, false);
});
