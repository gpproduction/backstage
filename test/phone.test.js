import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHONE_CARDS, phoneCards, phoneSettings } from '../server/phone.js';

test('phone cards: defaults, saved order, unknown and repeated ids dropped, missing cards filled in', () => {
  assert.deepEqual(phoneCards(null), PHONE_CARDS);
  const saved = [{ id: 'level', show: false }, { id: 'bogus' }, { id: 'current' }, { id: 'level', show: true }];
  const out = phoneCards(saved);
  // problems wasn't saved, so it goes back at the top; the saved cards keep their order and settings
  const ids = out.map((c) => c.id);
  assert.equal(ids[0], 'problems');
  assert.ok(ids.indexOf('level') < ids.indexOf('current'));
  assert.equal(out.find((c) => c.id === 'level').show, false);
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

test('a card added in an update goes in after the one before it, not at the end', () => {
  // Saved before OBS record was a card of its own.
  const saved = [{ id: 'times' }, { id: 'recording', show: false }, { id: 'current' }];
  const ids = phoneCards(saved).map((c) => c.id);
  assert.equal(ids.indexOf('obsrecord'), ids.indexOf('recording') + 1);
  assert.equal(phoneCards(saved).find((c) => c.id === 'obsrecord').show, true);
  assert.deepEqual(ids.slice(0, 2), ['problems', 'times']); // the first card goes at the top
});
