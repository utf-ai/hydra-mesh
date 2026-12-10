import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createHydraServer } from '../src/app.js';
import { PLAY, burstSize, tapSize } from '../src/throttle.js';

// The real rules, with the waits shortened so the test runs in seconds, and a bigger burst so a
// small town overflows in one press.
const TEST_PLAY = { ...PLAY, burstShare: 1.5, firstBurstAfterMs: 300, firstBurstSpreadMs: 0, burstCooldownMs: 600, tapRefillMs: 300 };
const TAP_AMSTERDAM = tapSize(400, TEST_PLAY); // 80 GPUs, five requests each
const BURST_MIDDELBURG = burstSize(50, TEST_PLAY); // 10 GPUs: 50 requests at once

const PASSWORD = 'test-password';
let server;
let base;
const opened = [];

before(async () => {
  server = createHydraServer({ password: PASSWORD, durationMs: 400, tickMs: 50, play: TEST_PLAY });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.httpServer.address().port}`;
});

after(async () => {
  for (const s of opened) s.disconnect();
  await server.close();
});

function socket(path = '', opts = {}) {
  const s = connect(`${base}${path}`, { transports: ['websocket'], forceNew: true, reconnection: false, ...opts });
  opened.push(s);
  return s;
}

const once = (s, event) => new Promise((resolve) => s.once(event, resolve));
const call = (s, event, payload) => new Promise((resolve) => s.emit(event, payload, resolve));
const until = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('timed out');
};

// A phone that keeps the last state the server pushed to it.
async function phone(token) {
  const s = socket();
  const p = { s, hello: null, last: null };
  s.on('state', (v) => {
    p.last = v;
  });
  await once(s, 'connect');
  p.hello = await call(s, 'hello', { token });
  return p;
}

const login = (password) =>
  fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });

async function adminCookie() {
  const res = await login(PASSWORD);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/i);
  return cookie.split(';')[0];
}

test('health check and pages', async () => {
  assert.equal(await (await fetch(`${base}/healthz`)).text(), 'ok');
  const phonePage = await fetch(`${base}/`);
  assert.equal(phonePage.status, 200);
  assert.match(phonePage.headers.get('content-security-policy'), /default-src 'self'/);
  const html = await phonePage.text();
  assert.match(html, /id="admin-open"/, 'one page for everyone, with the Admin button');
  assert.equal((await fetch(`${base}/static/brand/utf-logo-donker.svg`)).status, 200);
  assert.equal((await fetch(`${base}/static/js/board.js`)).status, 200);
  assert.equal((await fetch(`${base}/static/js/scene/board.js`)).status, 200);
  assert.equal((await fetch(`${base}/nope`)).status, 404);
});

test('three.js comes from the installed package, and nothing else from node_modules', async () => {
  for (const file of ['three.module.js', 'three.core.js']) {
    const res = await fetch(`${base}/static/vendor/three/${file}`);
    assert.equal(res.status, 200, file);
    assert.match(res.headers.get('content-type'), /javascript/);
  }
  for (const file of ['package.json', 'three.cjs', '..%2Fpackage.json', 'three.webgpu.js']) {
    assert.equal((await fetch(`${base}/static/vendor/three/${file}`)).status, 404, file);
  }
});

test('the admin view needs the password', async () => {
  const away = await fetch(`${base}/admin`, { redirect: 'manual' });
  assert.equal(away.status, 303);
  assert.equal(away.headers.get('location'), '/?admin');

  const wrong = await login('not-the-password');
  assert.equal(wrong.status, 401);
  assert.deepEqual(await wrong.json(), { ok: false });
  assert.equal(wrong.headers.get('set-cookie'), null);
  assert.equal((await login(undefined)).status, 401);

  const flatAway = await fetch(`${base}/admin/flat`, { redirect: 'manual' });
  assert.equal(flatAway.status, 303, 'the flat board needs the password too');

  const cookie = await adminCookie();
  const page = await (await fetch(`${base}/admin`, { headers: { cookie } })).text();
  assert.match(page, /id="mesh"/);
  assert.match(page, /scene\/board\.js/, 'the big screen is the 3D board');
  const flat = await (await fetch(`${base}/admin/flat`, { headers: { cookie } })).text();
  assert.match(flat, /js\/board\.js/, 'the flat board stays as the fallback');
  assert.match(flat, /id="mesh"/);

  const out = await fetch(`${base}/admin/logout`, { method: 'POST', headers: { cookie }, redirect: 'manual' });
  assert.equal(out.headers.get('location'), '/');

  const s = socket('/admin');
  const err = await once(s, 'connect_error');
  assert.equal(err.message, 'unauthorized');

  const forged = socket('/admin', { extraHeaders: { cookie: 'hydra_admin=forged' } });
  assert.equal((await once(forged, 'connect_error')).message, 'unauthorized');
});

test('a phone is connected to Hydra once it finishes the onboarding', async () => {
  const cookie = await adminCookie();
  const admin = socket('/admin', { extraHeaders: { cookie } });
  let snap = (await once(admin, 'init')).snapshot;
  admin.on('snapshot', (s) => {
    snap = s;
  });
  const zwolle = () => snap.orgs.find((o) => o.id === 'zwolle');

  const p = await phone('onboarding-phone-1');
  const claimed = await call(p.s, 'claim', { orgId: 'zwolle' });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.view.ready, false, 'a fresh claim is not connected yet');
  await until(() => zwolle().claimed);
  assert.equal(zwolle().ready, false);

  assert.deepEqual(await new Promise((r) => p.s.emit('onboarded', r)), { ok: true });
  await until(() => zwolle().ready);
  await until(() => p.last?.ready);

  // Leaving the municipality forgets it; the next holder goes through the onboarding again.
  await new Promise((r) => p.s.emit('release', r));
  await until(() => !zwolle().claimed);
  assert.equal(zwolle().ready, false);

  // A phone without a municipality cannot connect anything.
  const q = await phone('onboarding-phone-2');
  assert.deepEqual(await new Promise((r) => q.s.emit('onboarded', r)), { ok: false });
});

test('a socket from another site is refused', async () => {
  const s = socket('', { extraHeaders: { origin: 'https://elsewhere.example' } });
  const err = await once(s, 'connect_error');
  assert.ok(err);
});

test('phones pick, send and see the mesh; the presenter controls it', async () => {
  const cookie = await adminCookie();
  const admin = socket('/admin', { extraHeaders: { cookie } });
  const init = await once(admin, 'init');
  assert.equal(init.orgs.length, 10);
  assert.deepEqual(init.sizes.amsterdam, { tap: TAP_AMSTERDAM, burst: burstSize(400, TEST_PLAY) });
  assert.equal(init.sizes.middelburg.burst, BURST_MIDDELBURG);
  admin.emit('releaseAll');
  admin.emit('resetAll'); // back to the lobby
  assert.equal(init.snapshot.started, false, 'the game opens in the lobby');
  assert.equal(init.snapshot.meshOn, false, 'as today: own GPUs and the data centre, no mesh');

  const a = await phone('phone-aaaa-1111');
  assert.equal(a.hello.ok, true);
  assert.equal(a.hello.org, null);
  assert.equal(a.hello.lobby.length, 10);

  assert.deepEqual(await call(a.s, 'hello', { token: 'bad token!' }), { ok: false, reason: 'token' });
  await call(a.s, 'hello', { token: 'phone-aaaa-1111' });

  const lobbySeen = once(a.s, 'lobby');
  const claimed = await call(a.s, 'claim', { orgId: 'amsterdam' });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.view.name, 'Amsterdam');
  assert.equal((await lobbySeen).find((o) => o.id === 'amsterdam').taken, true);

  const b = await phone('phone-bbbb-2222');
  assert.deepEqual(await call(b.s, 'claim', { orgId: 'amsterdam' }), { ok: false, reason: 'taken' });
  assert.equal((await call(b.s, 'claim', { orgId: 'middelburg' })).ok, true);

  // In the lobby nobody can send yet; the phone shows who has joined.
  assert.deepEqual(await call(a.s, 'send', { kind: 'tap' }), { ok: false, reason: 'not-started' });
  const waiting = await until(() => a.last && a.last.joined === 2 && a.last);
  assert.equal(waiting.started, false);
  assert.equal(waiting.total, 10);

  // The presenter starts the game, with only two of ten in.
  const startedSeen = once(admin, 'started');
  admin.emit('start');
  await startedSeen;
  await until(() => a.last && a.last.started === true);
  assert.equal(a.last.play.tokens, PLAY.tapTokens);
  assert.ok(a.last.play.burstReadyAt, 'the burst starts locked');

  // A tap sends a few requests; spamming runs out of taps.
  assert.deepEqual(await call(a.s, 'send', { kind: 'huge' }), { ok: false, reason: 'kind' });
  const sentSeen = once(admin, 'sent');
  const tap = await call(a.s, 'send', { kind: 'tap', confidential: false });
  assert.equal(tap.ok, true);
  assert.equal(tap.result.local, TAP_AMSTERDAM);
  assert.equal(tap.result.kind, 'tap');
  assert.equal((await sentSeen).from, 'amsterdam');
  for (let i = 1; i < PLAY.tapTokens; i += 1) assert.equal((await call(a.s, 'send', { kind: 'tap' })).ok, true);
  const spam = await call(a.s, 'send', { kind: 'tap' });
  assert.equal(spam.ok, false);
  assert.equal(spam.reason, 'no-taps');
  assert.equal(spam.play.tokens, 0);
  assert.equal((await call(a.s, 'send', { kind: 'burst' })).reason, 'burst-cooling', 'locked right after the start');

  // The phone's own state arrives on its own.
  const state = await until(() => a.last && a.last.play.tokens === 0 && a.last);
  assert.equal(state.name, 'Amsterdam');

  // Requests finish and the presenter sees them come back.
  const done = await once(admin, 'done');
  assert.ok(done.length > 0);

  // Middelburg (10 GPUs, 50 requests at once) bursts: what does not fit goes to the data centre.
  await until(() => b.last && b.last.started && b.last.play.burstReadyAt === null, 3000);
  const burst = await call(b.s, 'send', { kind: 'burst' });
  assert.equal(burst.ok, true);
  assert.equal(burst.result.kind, 'burst');
  assert.equal(burst.result.local, 50);
  assert.deepEqual(burst.result.hub, [{ to: 'datacentre', n: BURST_MIDDELBURG - 50 }], 'the central data centre takes the rest');
  assert.equal((await call(b.s, 'send', { kind: 'burst' })).reason, 'burst-cooling', 'one burst per cooldown');

  // The presenter switches the mesh on, then the missile: the data centre goes down once;
  // a second attack does nothing.
  admin.emit('mesh', { on: true });
  await until(() => a.last && a.last.meshOn === true);
  const attackedSeen = once(admin, 'attacked');
  const alertSeen = once(a.s, 'alert');
  admin.emit('attack');
  const attacked = await attackedSeen;
  assert.equal(attacked.orgId, 'datacentre');
  assert.equal(attacked.moved.reduce((n, m) => n + m.n, 0), BURST_MIDDELBURG - 50, 'its requests move over the mesh');
  assert.equal(attacked.waiting, 0);
  assert.equal((await alertSeen).kind, 'attack');
  let second = false;
  admin.once('attacked', () => {
    second = true;
  });
  admin.emit('attack');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(second, false, 'one missile per game');
  await until(() => a.last && a.last.hubDown === true);

  // Mesh off: what does not fit on Middelburg's own GPUs is refused.
  admin.emit('mesh', { on: false });
  await until(() => b.last && b.last.meshOn === false && b.last.used === 0 && b.last.play.burstReadyAt === null, 3000);
  const off = await call(b.s, 'send', { kind: 'burst', confidential: true });
  assert.equal(off.result.local, 50);
  assert.equal(off.result.refused, BURST_MIDDELBURG - 50);
  assert.deepEqual(off.result.mesh, []);

  // A town hall goes down with the mesh off: its running work is lost.
  const downSeen = once(admin, 'downed');
  admin.emit('down', { orgId: 'middelburg', down: true });
  const downed = await downSeen;
  assert.equal(downed.orgId, 'middelburg');
  assert.ok(downed.lost.length === 1 && downed.lost[0].from === 'middelburg');
  await until(() => b.last && b.last.down === true);
  const upSeen = once(admin, 'downed');
  admin.emit('down', { orgId: 'middelburg', down: false });
  assert.equal((await upSeen).down, false);

  // The presenter can send for an organisation that has no phone, without limits.
  const asSeen = once(admin, 'sent');
  admin.emit('sendAs', { orgId: 'zwolle', kind: 'burst', confidential: false });
  const as = await asSeen;
  assert.equal(as.from, 'zwolle');
  assert.equal(as.sent, burstSize(150, TEST_PLAY), 'Zwolle: 30 GPUs, 150 requests at once');

  // Back to the lobby brings the data centre back and resets the limits.
  const back = new Promise((resolve) => {
    const h = (snap) => {
      if (snap.started === false && snap.attacked === false) {
        admin.off('snapshot', h);
        resolve(snap);
      }
    };
    admin.on('snapshot', h);
  });
  // ...and is a fresh start: every phone back to the list, no municipality held.
  const released = once(a.s, 'released');
  const resetSeen = once(b.s, 'reset');
  admin.emit('resetAll');
  const fresh = await back;
  assert.equal(fresh.orgs.find((o) => o.id === 'datacentre').down, false);
  await released;
  await resetSeen;
  assert.equal(fresh.joined, 0, 'every municipality is free again');
  assert.deepEqual(await call(a.s, 'send', { kind: 'tap' }), { ok: false, reason: 'no-organisation' });
  const again = await call(a.s, 'hello', { token: 'phone-aaaa-1111', orgId: 'amsterdam' });
  assert.equal(again.org, null, 'after a reset a phone picks again; it is not put back by what it stored');
});

test('a phone never gets a municipality by naming it when it says hello', async () => {
  const s = socket();
  await once(s, 'connect');
  const hello = await call(s, 'hello', { token: 'phone-cccc-3333', orgId: 'zwolle' });
  assert.equal(hello.org, null, 'only a claim from the list assigns a municipality');
  assert.ok(hello.lobby.find((o) => o.id === 'zwolle').taken === false);
});
