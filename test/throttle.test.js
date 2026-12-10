import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAY, Throttle, burstSize, tapSize } from '../src/throttle.js';

const T0 = 50_000;

test('four taps in a row, then one back every two seconds', () => {
  const th = new Throttle();
  th.begin(T0);
  for (let i = 0; i < PLAY.tapTokens; i += 1) assert.equal(th.tap('amsterdam', T0 + i), true);
  assert.equal(th.tap('amsterdam', T0 + 10), false, 'spamming hits the limit');
  assert.equal(th.status('amsterdam', T0 + 10).tokens, 0);
  assert.equal(th.status('amsterdam', T0 + 10).nextTokenAt, T0 + PLAY.tapRefillMs);
  assert.equal(th.tap('amsterdam', T0 + PLAY.tapRefillMs - 1), false);
  assert.equal(th.tap('amsterdam', T0 + PLAY.tapRefillMs), true);
  assert.equal(th.tap('amsterdam', T0 + PLAY.tapRefillMs + 1), false);
});

test('taps refill to the maximum and no further', () => {
  const th = new Throttle();
  th.begin(T0);
  th.tap('tilburg', T0);
  assert.equal(th.status('tilburg', T0 + 10 * PLAY.tapRefillMs).tokens, PLAY.tapTokens);
  assert.equal(th.status('tilburg', T0 + 10 * PLAY.tapRefillMs).nextTokenAt, null);
});

test('the burst unlocks a few seconds after the start, then once per cooldown', () => {
  const th = new Throttle({ ...PLAY, firstBurstSpreadMs: 0 });
  th.begin(T0);
  assert.equal(th.burst('rotterdam', T0 + 1000), false, 'locked at the start');
  assert.equal(th.status('rotterdam', T0).burstReadyAt, T0 + PLAY.firstBurstAfterMs);
  const t1 = T0 + PLAY.firstBurstAfterMs;
  assert.equal(th.burst('rotterdam', t1), true);
  assert.equal(th.burst('rotterdam', t1 + 1000), false, 'cooling down');
  assert.equal(th.status('rotterdam', t1 + 1000).burstReadyAt, t1 + PLAY.burstCooldownMs);
  assert.equal(th.burst('rotterdam', t1 + PLAY.burstCooldownMs), true);
});

test('each organisation has its own limits, and a new game resets them', () => {
  const th = new Throttle();
  th.begin(T0);
  for (let i = 0; i < PLAY.tapTokens; i += 1) th.tap('amsterdam', T0);
  assert.equal(th.tap('amsterdam', T0), false);
  assert.equal(th.tap('rotterdam', T0), true);
  th.begin(T0 + 1);
  assert.equal(th.tap('amsterdam', T0 + 1), true);
});

test('first bursts unlock at different moments, so the waves roll in one by one', () => {
  let i = 0;
  const steps = [0, 0.5, 0.999];
  const th = new Throttle(PLAY, () => steps[i++ % 3]);
  th.begin(T0);
  const at = ['a', 'b', 'c'].map((id) => th.status(id, T0).burstReadyAt - T0);
  const spread = PLAY.firstBurstSpreadMs;
  assert.deepEqual(at, [0, 0.5, 0.999].map((r) => PLAY.firstBurstAfterMs + Math.round(r * spread)));
});

test('sizes follow the town: a tap is 4% of its capacity, a burst half', () => {
  assert.equal(tapSize(400), 16, 'Amsterdam: 80 GPUs, 400 requests at once');
  assert.equal(burstSize(400), 200);
  assert.equal(tapSize(50), 2, 'Middelburg: 10 GPUs, 50 at once');
  assert.equal(burstSize(50), 25);
  assert.equal(tapSize(10), 2, 'never less than two');
  assert.equal(burstSize(10), 10, 'never less than ten');
});
