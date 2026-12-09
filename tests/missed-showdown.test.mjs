import test from 'node:test';
import assert from 'node:assert/strict';
import { missedShowdown } from '../lib/client/missed-showdown.mjs';

const hand = number => ({ number, board: [0, 1, 2, 3, 4] });
const snapshot = (completed, changes = {}) => ({
  code: 'ABC234', createdAt: 940, completed, phase: 'preflop',
  history: [hand(completed), hand(completed - 1)], ...changes
});

test('a snapshot that skips a result exposes its history without changing the table view', () => {
  const current = snapshot(9);
  const frozen = JSON.stringify(current);
  assert.equal(missedShowdown(snapshot(8), current), current.history[0]);
  assert.equal(JSON.stringify(current), frozen);
  assert.equal(missedShowdown(current, current), null);
  assert.equal(missedShowdown(null, current), null);
  assert.equal(missedShowdown(snapshot(8, { code: 'DEF234' }), current), null);
  assert.equal(missedShowdown(snapshot(8, { createdAt: 941 }), current), null);
  assert.equal(missedShowdown(snapshot(10), current), null);
});

test('an ordinary visible showdown takes precedence over only its own catch-up, not earlier skipped hands', () => {
  const current = snapshot(9, { phase: 'showdown', serverTime: 980, payoutFinishedAt: 1000 });
  assert.equal(missedShowdown(snapshot(8), current), null);
  assert.equal(missedShowdown(snapshot(6), current), current.history[1]);
  assert.equal(missedShowdown(snapshot(8), { ...current, serverTime: 1000 }), current.history[0]);
  assert.equal(missedShowdown(snapshot(9), current), null);
});

test('with only compact history available, pick the most recent available completed hand', () => {
  const current = snapshot(12, { history: [hand(11), hand(12)] });
  assert.equal(missedShowdown(snapshot(4), current), current.history[1]);
  assert.equal(missedShowdown(snapshot(4), { ...current, history: [] }), null);
});
