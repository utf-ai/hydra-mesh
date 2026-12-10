// HTTP routes and live wiring. server.js starts it; the tests start it on a free port.

import crypto from 'node:crypto';
import path from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { Server } from 'socket.io';
import { Mesh } from './mesh.js';
import { HUBS, ORGS } from './orgs.js';
import { COOKIE, makeAuth } from './auth.js';
import { PLAY, Throttle, burstSize, tapSize } from './throttle.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const THREE_DIR = path.dirname(createRequire(import.meta.url).resolve('three'));
const THREE_FILES = new Set(['three.module.js', 'three.core.js']);
const TOKEN_RE = /^[A-Za-z0-9-]{8,64}$/;
const FULL_SYNC_MS = 2000; // resend state at least this often, to keep clocks in step

export function createHydraServer({
  password,
  secret = crypto.randomBytes(32).toString('hex'),
  durationMs = 10_000,
  tickMs = 200,
  production = false,
  now = () => Date.now(),
  play = PLAY,
} = {}) {
  const auth = makeAuth({ password, secret });
  const mesh = new Mesh({ orgs: [...ORGS, ...HUBS], durationMs });
  // The game opens as today: own GPUs and the central data centre, no mesh. The presenter
  // switches the mesh on during the show.
  mesh.setMesh(false);

  // ---- HTTP --------------------------------------------------------------------------------

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'"],
          connectSrc: ["'self'", (req) => `wss://${req.headers.host}`, (req) => `ws://${req.headers.host}`],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          upgradeInsecureRequests: production ? [] : null,
        },
      },
      hsts: production,
    }),
  );

  app.get('/healthz', (_req, res) => res.type('text').send('ok'));

  // three.js for the big screen's 3D board, straight from the installed package: only its two
  // module files, nothing else from node_modules.
  app.get('/static/vendor/three/:file', (req, res, next) => {
    if (!THREE_FILES.has(req.params.file)) return next();
    res.set('Cache-Control', production ? 'public, max-age=3600' : 'no-store');
    res.type('application/javascript');
    return res.sendFile(path.join(THREE_DIR, req.params.file));
  });

  app.use('/static', express.static(PUBLIC, { index: false, maxAge: production ? '5m' : 0 }));

  const page = (name) => (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(PUBLIC, name));
  };
  // One address for everyone. Phones get the player view. On a laptop the same page shows a
  // small Admin button; the right password switches to the admin view (the big screen).
  app.get('/', page('index.html'));
  app.get('/admin', (req, res, next) =>
    auth.isAdmin(req.headers.cookie) ? page('admin.html')(req, res, next) : res.redirect(303, '/?admin'),
  );
  // The flat 2D board: the fallback when the projector's laptop cannot draw 3D.
  app.get('/admin/flat', (req, res, next) =>
    auth.isAdmin(req.headers.cookie) ? page('admin-flat.html')(req, res, next) : res.redirect(303, '/?admin'),
  );
  app.post('/admin/login', express.json({ limit: '2kb' }), (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!auth.checkPassword(req.body?.password)) return res.status(401).json({ ok: false });
    res.cookie(COOKIE, auth.cookieValue, {
      httpOnly: true,
      secure: production,
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 3600 * 1000,
    });
    return res.json({ ok: true });
  });
  app.post('/admin/logout', (_req, res) => {
    res.clearCookie(COOKIE, { path: '/' });
    res.redirect(303, '/');
  });
  app.use((_req, res) => res.status(404).type('text').send('Not found'));

  const httpServer = createServer(app);

  // ---- live ---------------------------------------------------------------------------------

  const io = new Server(httpServer, {
    pingInterval: 15_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 10_000,
    // Same-origin only: a page on another site may not open a socket with our cookies.
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      if (!origin) return cb(null, true);
      try {
        return cb(null, new URL(origin).host === req.headers.host);
      } catch {
        return cb(null, false);
      }
    },
  });
  const admins = io.of('/admin');
  const phones = io.of('/');

  // The game opens in the lobby: phones pick a municipality and wait. The presenter starts it.
  let started = false;

  const sockets = new Map(); // phone token -> number of open sockets
  const throttle = new Throttle(play); // how fast each municipality may send
  // Organisations whose phone went through the onboarding and is "connected to Hydra": the big
  // screen raises their tower at that moment.
  const ready = new Set();

  const lobby = () =>
    ORGS.map((o) => ({ id: o.id, name: o.name, gpus: o.gpus, confidential: o.confidential, taken: mesh.claims.has(o.id) }));

  const online = (orgId) => {
    const token = mesh.claims.get(orgId);
    return Boolean(token && sockets.get(token));
  };

  const snapshot = () => {
    const s = mesh.snapshot(now());
    for (const o of s.orgs) {
      o.online = online(o.id);
      o.ready = ready.has(o.id);
    }
    s.started = started;
    s.joined = mesh.claims.size;
    s.attacked = HUBS.some((h) => s.orgs.find((o) => o.id === h.id)?.down);
    return s;
  };

  // Sizes follow the town: a tap is a small share of its capacity, a burst a big one.
  const sizeOf = (orgId, kind) => (kind === 'burst' ? burstSize : tapSize)(mesh.nodes.get(orgId).slots, play);

  const phoneView = (orgId, t = now()) => ({
    ...mesh.view(orgId, t),
    ready: ready.has(orgId),
    started,
    joined: mesh.claims.size,
    joinedIds: [...mesh.claims.keys()],
    total: ORGS.length,
    play: { tapSize: sizeOf(orgId, 'tap'), burstSize: sizeOf(orgId, 'burst'), ...throttle.status(orgId, t) },
  });

  const lastView = new Map();
  let lastBoard = '';
  let lastFull = 0;

  function push(force = false) {
    const t = now();
    const full = force || t - lastFull >= FULL_SYNC_MS;
    if (full) lastFull = t;

    const s = snapshot();
    const key = JSON.stringify({ ...s, t: 0 });
    if (full || key !== lastBoard) {
      lastBoard = key;
      admins.emit('snapshot', s);
    }
    for (const orgId of mesh.claims.keys()) {
      const v = phoneView(orgId, t);
      const k = JSON.stringify({ ...v, t: 0 });
      if (full || lastView.get(orgId) !== k) {
        lastView.set(orgId, k);
        phones.to(`org:${orgId}`).emit('state', v);
      }
    }
  }

  function lobbyChanged() {
    phones.emit('lobby', lobby());
    push(true);
  }

  function release(orgId) {
    ready.delete(orgId);
    if (!mesh.release(orgId)) return;
    phones.to(`org:${orgId}`).emit('released');
    phones.in(`org:${orgId}`).socketsLeave(`org:${orgId}`);
    lastView.delete(orgId);
  }

  function runSend(orgId, kind, confidential) {
    const result = { ...mesh.send(orgId, sizeOf(orgId, kind), confidential, now()), kind };
    admins.emit('sent', result);
    push();
    return result;
  }

  phones.on('connection', (socket) => {
    socket.on('hello', (msg, ack) => {
      if (typeof ack !== 'function') return;
      const token = typeof msg?.token === 'string' && TOKEN_RE.test(msg.token) ? msg.token : null;
      if (!token) return ack({ ok: false, reason: 'token' });
      if (socket.data.token !== token) {
        if (socket.data.token) sockets.set(socket.data.token, (sockets.get(socket.data.token) ?? 1) - 1);
        socket.data.token = token;
        sockets.set(token, (sockets.get(token) ?? 0) + 1);
      }

      // Only the server remembers who holds what. A phone that lost its municipality (a reset,
      // "free every municipality", a restart) starts again from the list, whatever it stored.
      const orgId = mesh.orgOf(token);
      if (orgId) {
        socket.join(`org:${orgId}`);
        push(true);
      }
      ack({ ok: true, org: orgId, lobby: lobby(), view: orgId ? phoneView(orgId) : null });
    });

    socket.on('claim', (msg, ack) => {
      if (typeof ack !== 'function') return;
      const token = socket.data.token;
      if (!token) return ack({ ok: false, reason: 'hello' });
      const before = mesh.orgOf(token);
      const r = mesh.claim(String(msg?.orgId ?? ''), token);
      if (!r.ok) return ack(r);
      if (before && before !== msg.orgId) {
        phones.in(`org:${before}`).socketsLeave(`org:${before}`);
        lastView.delete(before);
        ready.delete(before);
      }
      socket.join(`org:${msg.orgId}`);
      lobbyChanged();
      return ack({ ok: true, view: phoneView(msg.orgId) });
    });

    socket.on('release', (ack) => {
      const orgId = socket.data.token ? mesh.orgOf(socket.data.token) : null;
      if (orgId) {
        release(orgId);
        lobbyChanged();
      }
      if (typeof ack === 'function') ack({ ok: true, lobby: lobby() });
    });

    // The phone finished its onboarding: this organisation is connected to Hydra.
    socket.on('onboarded', (...args) => {
      const ack = args.find((a) => typeof a === 'function');
      const orgId = socket.data.token ? mesh.orgOf(socket.data.token) : null;
      if (orgId && !ready.has(orgId)) {
        ready.add(orgId);
        push(true);
      }
      if (typeof ack === 'function') ack({ ok: Boolean(orgId) });
    });

    socket.on('send', (msg, ack) => {
      if (typeof ack !== 'function') return;
      const token = socket.data.token;
      const orgId = token ? mesh.orgOf(token) : null;
      if (!orgId) return ack({ ok: false, reason: 'no-organisation' });
      if (!started) return ack({ ok: false, reason: 'not-started' });
      const kind = msg?.kind;
      if (kind !== 'tap' && kind !== 'burst') return ack({ ok: false, reason: 'kind' });
      const t = now();
      const allowed = kind === 'burst' ? throttle.burst(orgId, t) : throttle.tap(orgId, t);
      if (!allowed) {
        push();
        return ack({ ok: false, reason: kind === 'burst' ? 'burst-cooling' : 'no-taps', play: throttle.status(orgId, t) });
      }
      return ack({ ok: true, result: runSend(orgId, kind, Boolean(msg?.confidential)) });
    });

    socket.on('disconnect', () => {
      const token = socket.data.token;
      if (!token) return;
      const n = (sockets.get(token) ?? 1) - 1;
      if (n > 0) sockets.set(token, n);
      else sockets.delete(token);
      push(true);
    });
  });

  admins.use((socket, next) => (auth.isAdmin(socket.request.headers.cookie) ? next() : next(new Error('unauthorized'))));
  admins.on('connection', (socket) => {
    socket.emit('init', {
      orgs: lobby(),
      hubs: HUBS.map((h) => ({ id: h.id, name: h.name, gpus: h.gpus, confidential: h.confidential })),
      sizes: Object.fromEntries(ORGS.map((o) => [o.id, { tap: sizeOf(o.id, 'tap'), burst: sizeOf(o.id, 'burst') }])),
      durationMs,
      snapshot: snapshot(),
    });

    socket.on('start', () => {
      if (started) return;
      started = true;
      throttle.begin(now());
      admins.emit('started');
      push(true);
    });
    socket.on('mesh', (msg) => {
      mesh.setMesh(Boolean(msg?.on));
      push(true);
    });
    // The presenter may send for anyone, without the phones' limits.
    socket.on('sendAs', (msg) => {
      const orgId = String(msg?.orgId ?? '');
      const kind = msg?.kind === 'burst' ? 'burst' : 'tap';
      if (mesh.has(orgId) && !mesh.isHub(orgId)) runSend(orgId, kind, Boolean(msg?.confidential));
    });
    // The missile: takes the central data centre down, once. Only a reset brings it back.
    socket.on('attack', () => {
      if (!started) return;
      for (const h of HUBS) {
        const r = mesh.setDown(h.id, true, now());
        if (!r.changed) continue;
        admins.emit('attacked', { orgId: h.id, moved: r.moved, lost: r.lost, waiting: r.waiting });
        phones.emit('alert', { kind: 'attack', name: h.name });
      }
      push(true);
    });
    socket.on('down', (msg) => {
      const orgId = String(msg?.orgId ?? '');
      if (!mesh.has(orgId) || mesh.isHub(orgId)) return;
      const r = mesh.setDown(orgId, Boolean(msg?.down), now());
      if (r.changed) admins.emit('downed', { orgId, down: Boolean(msg?.down), moved: r.moved, lost: r.lost, waiting: r.waiting ?? 0 });
      push(true);
    });
    socket.on('clear', () => {
      mesh.reset();
      lastView.clear();
      push(true);
    });
    // Back to the lobby, a fresh start: every municipality free, mesh off, every node up, no
    // requests, no counts. Every phone forgets its municipality and its onboarding, including
    // phones that are asleep now (they find out when they reconnect).
    socket.on('resetAll', () => {
      started = false;
      throttle.reset();
      mesh.reset();
      mesh.restoreAll();
      mesh.setMesh(false);
      for (const orgId of [...mesh.claims.keys()]) release(orgId);
      ready.clear();
      lastView.clear();
      phones.emit('reset');
      lobbyChanged();
    });
    socket.on('release', (msg) => {
      release(String(msg?.orgId ?? ''));
      lobbyChanged();
    });
    socket.on('releaseAll', () => {
      for (const orgId of [...mesh.claims.keys()]) release(orgId);
      lobbyChanged();
    });
  });

  const timer = setInterval(() => {
    const t = now();
    const done = mesh.tick(t);
    // Requests that lost their GPU move as soon as one frees up.
    const retried = mesh.retry(t);
    if (retried.moved.length || retried.lost.length) admins.emit('retried', retried);
    if (done.length) admins.emit('done', done);
    push();
  }, tickMs);
  timer.unref();

  return {
    app,
    httpServer,
    io,
    mesh,
    close: () =>
      new Promise((resolve) => {
        clearInterval(timer);
        io.close(() => resolve());
      }),
  };
}
