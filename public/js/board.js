/* global io */
// The big screen: the mesh as a game board.
//
// Layers, bottom to top: map, spokes and wires (svg#board), requests in flight (canvas#fx),
// town halls (svg#towns), floating numbers and headlines (div#floats), controls.

import { MAP } from './map-data.js';

const W = 1920;
const H = 1080;
const MAP_X = 352; // where the map sits on the stage
const MAP_Y = 44;
const PANEL_X = 1290; // the right-hand panel starts here
const SVGNS = 'http://www.w3.org/2000/svg';
const LABEL_SIDE = {
  amsterdam: 'left',
  rotterdam: 'left',
  tilburg: 'left',
  utrecht: 'right',
  eindhoven: 'right',
  groningen: 'right',
  zwolle: 'right',
  maastricht: 'right',
  enschede: 'below',
  middelburg: 'below',
  datacentre: 'below',
};
// The mesh: every town hall wired to its neighbours. Requests between town halls travel these.
const FABRIC = [
  ['amsterdam', 'utrecht'],
  ['amsterdam', 'rotterdam'],
  ['amsterdam', 'zwolle'],
  ['rotterdam', 'utrecht'],
  ['rotterdam', 'middelburg'],
  ['rotterdam', 'tilburg'],
  ['utrecht', 'tilburg'],
  ['utrecht', 'eindhoven'],
  ['utrecht', 'zwolle'],
  ['zwolle', 'groningen'],
  ['zwolle', 'enschede'],
  ['groningen', 'enschede'],
  ['enschede', 'eindhoven'],
  ['tilburg', 'eindhoven'],
  ['tilburg', 'middelburg'],
  ['eindhoven', 'maastricht'],
];
const INK = { open: '#3674e1', conf: '#1e3a8a', back: '#9cb9ee', red: '#e5383b', green: '#1fa05a', flash: '#ffd27a' };
const MISSILE_MS = 1100;

const $ = (sel) => document.querySelector(sel);
const fmt = (n) => Math.round(Math.abs(n)).toLocaleString('en-US');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function el(tag, attrs = {}, text) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

const S = {
  orgs: new Map(), // id -> static info, town halls and the data centre
  hubs: new Set(),
  last: new Map(), // id -> last snapshot entry
  meshOn: true,
  started: false,
  attacked: false,
  snapshot: null,
  built: false,
  view: 'gpus',
  sizes: {}, // per town: how many requests a tap and a burst send
};
const nodes = new Map();
const rows = new Map();
const lbRows = new Map();
const wires = new Map(); // mesh wires and data-centre spokes, by key
const down = new Set();
const radius = (o) => (o.hub ? 58 : 17 + 3.5 * Math.sqrt(o.gpus));

// ---- stage ---------------------------------------------------------------------------------

const stage = $('#stage');
const world = $('#world');
const canvas = $('#fx');
const ctx = canvas.getContext('2d');

function fit() {
  const s = Math.min(window.innerWidth / W, window.innerHeight / H);
  const x = (window.innerWidth - W * s) / 2;
  const y = (window.innerHeight - H * s) / 2;
  stage.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
  const k = s * (window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(W * k));
  canvas.height = Math.max(1, Math.round(H * k));
  fx.k = k;
}

function pos(id) {
  const [x, y] = MAP.towns[id];
  return [MAP_X + x, MAP_Y + y];
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const meshKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const spokeKey = (town) => `spoke|${town}`;

// ---- map, spokes and wires ---------------------------------------------------------------------

const svg = $('#board');
const gMap = el('g', { class: 'map', transform: `translate(${MAP_X} ${MAP_Y})` });
for (const d of MAP.provinces) gMap.append(el('path', { class: 'prov', d }));
const gSpokes = el('g', { class: 'spokes' });
const gWires = el('g', { class: 'wires' });
svg.append(gMap, gSpokes, gWires);
const gNodes = el('g', { class: 'nodes' });
$('#towns').append(gNodes);

function line(cls, a, b, delay) {
  const pa = pos(a);
  const pb = pos(b);
  const path = el('path', {
    class: cls,
    d: `M${pa[0].toFixed(1)},${pa[1].toFixed(1)} L${pb[0].toFixed(1)},${pb[1].toFixed(1)}`,
    pathLength: 1,
  });
  path.style.setProperty('--d', `${Math.round(delay)}ms`);
  return path;
}

const graph = new Map(); // town -> [{ to, w }]
function buildWires(towns, hubs) {
  FABRIC.forEach(([a, b], i) => {
    const path = line('wire', a, b, i * 45);
    gWires.append(path);
    wires.set(meshKey(a, b), { path, ends: [a, b] });
    const w = dist(pos(a), pos(b));
    if (!graph.has(a)) graph.set(a, []);
    if (!graph.has(b)) graph.set(b, []);
    graph.get(a).push({ to: b, w });
    graph.get(b).push({ to: a, w });
  });
  // Today's model: every town hall has its own line to the central data centre.
  for (const hub of hubs) {
    towns.forEach((t, i) => {
      const path = line('spoke', hub.id, t.id, i * 40);
      gSpokes.append(path);
      wires.set(spokeKey(t.id), { path, ends: [hub.id, t.id] });
    });
  }
}

// How a request travels: straight down a spoke to or from the data centre, otherwise the
// shortest way along the mesh wires, never through a town hall that is down.
const routes = new Map();
function route(from, to) {
  const key = `${from}>${to}#${[...down].sort().join(',')}`;
  const hit = routes.get(key);
  if (hit) return hit;
  let ids = [from, to];
  let keys = [];
  if (S.hubs.has(from) || S.hubs.has(to)) {
    keys = [spokeKey(S.hubs.has(from) ? to : from)];
  } else {
    const best = new Map([[from, 0]]);
    const prev = new Map();
    const done = new Set();
    for (;;) {
      let u = null;
      let d = Infinity;
      for (const [n, v] of best) {
        if (!done.has(n) && v < d) {
          u = n;
          d = v;
        }
      }
      if (u === null || u === to) break;
      done.add(u);
      for (const e of graph.get(u) ?? []) {
        if (e.to !== to && down.has(e.to)) continue;
        if (d + e.w < (best.get(e.to) ?? Infinity)) {
          best.set(e.to, d + e.w);
          prev.set(e.to, u);
        }
      }
    }
    if (best.has(to)) {
      ids = [to];
      for (let c = to; c !== from; ) {
        c = prev.get(c);
        ids.unshift(c);
      }
      keys = ids.slice(1).map((id, i) => meshKey(ids[i], id));
    }
  }
  const pts = ids.map(pos);
  const cum = [0];
  for (let i = 1; i < pts.length; i += 1) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  const r = { ids, pts, cum, len: cum[cum.length - 1] || 1, keys };
  routes.set(key, r);
  return r;
}

function along(r, d) {
  let i = 1;
  while (i < r.cum.length - 1 && r.cum[i] < d) i += 1;
  const seg = r.cum[i] - r.cum[i - 1] || 1;
  const t = clamp((d - r.cum[i - 1]) / seg, 0, 1);
  const [x1, y1] = r.pts[i - 1];
  const [x2, y2] = r.pts[i];
  return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
}

// Light up the lines that carry requests right now.
function updateWires(links) {
  const load = new Map();
  for (const l of links) {
    for (const k of route(l.from, l.to).keys) {
      const e = load.get(k) ?? { n: 0, conf: 0 };
      e.n += l.n;
      e.conf += l.conf;
      load.set(k, e);
    }
  }
  for (const [k, E] of wires) {
    const t = load.get(k);
    E.path.classList.toggle('busy', Boolean(t));
    E.path.classList.toggle('conf', Boolean(t) && t.conf === t.n);
    E.path.classList.toggle('down', E.ends.some((id) => down.has(id)));
    E.path.style.strokeWidth = t ? String(3.5 + Math.min(11, Math.sqrt(t.n / 5) * 1.4)) : '';
  }
}

// ---- town halls and the data centre -------------------------------------------------------------

function buildNode(o) {
  const [x, y] = pos(o.id);
  const r = radius(o);
  const C = 2 * Math.PI * r;
  const g = el('g', {
    class: o.hub ? 'node hub' : 'node',
    transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})`,
    'data-id': o.id,
    'data-level': 'idle',
    tabindex: o.hub ? undefined : 0,
    role: o.hub ? undefined : 'button',
    'aria-label': `${o.name}, ${o.gpus} GPUs`,
  });
  const body = el('g', { class: 'body' });
  const arc = el('circle', { class: 'arc', r: r.toFixed(1), transform: 'rotate(-90)' });
  arc.style.strokeDasharray = `${C} ${C}`;
  arc.style.strokeDashoffset = String(C);
  const glyph = (r - 8) * (o.hub ? 1.05 : 1.28);
  const d = r * 0.7071;
  body.append(
    el('circle', { class: 'hit', r: (r + 18).toFixed(1) }),
    el('circle', { class: 'halo', r: (r + 14).toFixed(1) }),
    el('circle', { class: 'iso', r: (r + 11).toFixed(1) }),
    el('circle', { class: 'track', r: r.toFixed(1), filter: 'url(#shadow)' }),
    arc,
    el('circle', { class: 'plate', r: (r - 5.5).toFixed(1) }),
    el('use', { class: 'glyph', href: o.hub ? '#i-datacentre' : '#i-townhall', x: -glyph / 2, y: -glyph / 2 - 1, width: glyph, height: glyph }),
  );
  if (o.confidential && !o.hub) body.append(el('use', { href: '#i-shield', x: d - 15, y: -d - 15, width: 30, height: 30 }));
  body.append(el('use', { class: 'down-mark', href: '#i-down', x: -d - 15, y: -d - 15, width: 30, height: 30 }));

  const side = LABEL_SIDE[o.id] ?? 'below';
  let lx = 0;
  let ly = r + 36;
  let anchor = 'middle';
  if (side === 'left' || side === 'right') {
    lx = side === 'left' ? -(r + 20) : r + 20;
    ly = -6;
    anchor = side === 'left' ? 'end' : 'start';
  }
  const label = el('g', { class: 'label', transform: `translate(${lx.toFixed(1)} ${ly.toFixed(1)})`, 'text-anchor': anchor });
  const count = el('text', { class: 'count', y: 26 }, `0 / ${o.gpus}`);
  const away = el('text', { class: 'away', y: 50 }, '');
  label.append(el('text', { class: 'name', y: 0 }, o.name), count, away);

  g.append(body, label);
  gNodes.append(g);
  if (!o.hub) {
    g.addEventListener('click', (e) => {
      e.stopPropagation();
      openPop(o.id);
    });
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openPop(o.id);
      }
    });
  }
  nodes.set(o.id, { g, arc, C, r, x, y, count, away, lastPulse: 0 });
}

// Who is pushing the most work out right now: only they get a line under their name, so the
// room sees who floods the data centre or the mesh without the map filling with text.
let loudest = new Set();
function pickLoudest(orgs) {
  loudest = new Set(
    orgs
      .filter((o) => !o.hub && o.away + o.atHub >= 40)
      .sort((a, b) => b.away + b.atHub - (a.away + a.atHub))
      .slice(0, 2)
      .map((o) => o.id),
  );
}

function updateNode(o) {
  const n = nodes.get(o.id);
  if (!n) return;
  n.g.dataset.level = o.level;
  n.g.classList.toggle('claimed', o.claimed);
  n.g.classList.toggle('down', o.down);
  const u = o.down ? 0 : Math.min(1, o.used / o.slots);
  n.arc.style.strokeDashoffset = String(n.C * (1 - u));
  const waiting = o.hub ? S.snapshot?.totals.waiting ?? 0 : 0;
  n.count.textContent = o.down
    ? o.hub
      ? waiting
        ? `Destroyed: ${fmt(waiting)} waiting`
        : 'Destroyed'
      : 'Offline'
    : `${fmt(o.used)} / ${fmt(o.slots)}`;
  let note = '';
  if (loudest.has(o.id) && o.atHub > o.away) note = `${fmt(o.atHub)} at the data centre`;
  else if (loudest.has(o.id) && o.away > 0) note = `${fmt(o.away)} on the mesh`;
  n.away.textContent = note;
}

// ---- panel: GPUs per organisation ----------------------------------------------------------------

function buildRow(o) {
  const row = document.createElement('div');
  row.className = 'row';
  const nameCell = document.createElement('div');
  nameCell.className = 'r-name';
  const nm = document.createElement('span');
  nm.className = 'nm';
  nm.textContent = o.name;
  nameCell.append(nm);
  if (o.confidential) {
    nameCell.insertAdjacentHTML('beforeend', '<svg class="r-shield" width="20" height="20" aria-label="Confidential node"><use href="#i-shield"/></svg>');
  }

  // One square per GPU, in columns of four: the rack's length is how many GPUs there are.
  const cols = Math.ceil(o.gpus / 4);
  const rack = document.createElement('div');
  rack.className = 'rack';
  const s = el('svg', { width: cols * 10 - 2, height: 38, viewBox: `0 0 ${cols * 10 - 2} 38`, 'aria-hidden': 'true' });
  const rects = [];
  for (let i = 0; i < o.gpus; i += 1) {
    const rect = el('rect', { x: Math.floor(i / 4) * 10, y: (i % 4) * 10, width: 8, height: 8, rx: 1.6 });
    s.append(rect);
    rects.push(rect);
  }
  const cap = document.createElement('span');
  cap.className = 'rack-n';
  cap.textContent = String(o.gpus);
  rack.append(s, cap);

  const shared = document.createElement('div');
  shared.className = 'num';
  shared.textContent = '0';
  const used = document.createElement('div');
  used.className = 'num';
  used.textContent = '0';

  row.append(nameCell, rack, shared, used);
  $('#rows').append(row);
  rows.set(o.id, { row, rects, cap, shared, used, state: [] });
}

function updateRow(o) {
  const R = rows.get(o.id);
  if (!R) return;
  R.row.classList.toggle('claimed', o.claimed);
  R.row.classList.toggle('down', o.down);
  // One square per GPU; a GPU runs several requests, so a square fills as its share is used.
  const perGpu = o.slots / o.gpus;
  const busy = o.down ? 0 : Math.min(o.gpus, Math.ceil(o.used / perGpu));
  const own = o.down ? 0 : Math.min(busy, Math.round(o.local / perGpu));
  const guests = busy - own;
  R.rects.forEach((rect, i) => {
    const cls = i < own ? 'own' : i < own + guests ? 'guest' : '';
    if (R.state[i] !== cls) {
      rect.setAttribute('class', cls);
      R.state[i] = cls;
    }
  });
  R.cap.textContent = o.down ? 'Offline' : String(o.gpus);
  R.shared.textContent = fmt(o.stats.helped);
  R.used.textContent = fmt(o.stats.viaMesh);
}

// ---- panel: leaderboard ----------------------------------------------------------------------------

const LB_ROW = 56;
const LB_BAR = 230;

function buildLbRow(o) {
  const row = document.createElement('div');
  row.className = 'lb-row';
  const rank = document.createElement('span');
  rank.className = 'lb-rank';
  const name = document.createElement('span');
  name.className = 'lb-name';
  name.textContent = o.name;
  const bar = el('svg', { class: 'lb-bar', width: LB_BAR, height: 24, viewBox: `0 0 ${LB_BAR} 24`, 'aria-hidden': 'true' });
  const used = el('rect', { class: 'used', x: LB_BAR / 2, y: 3, width: 0, height: 18, rx: 3 });
  const shared = el('rect', { class: 'shared', x: LB_BAR / 2, y: 3, width: 0, height: 18, rx: 3 });
  bar.append(used, shared, el('line', { class: 'mid', x1: LB_BAR / 2, x2: LB_BAR / 2, y1: 0, y2: 24 }));
  const net = document.createElement('span');
  net.className = 'lb-net';
  row.append(rank, name, bar, net);
  $('#lb-rows').append(row);
  lbRows.set(o.id, { row, rank, used, shared, net });
}

function updateLeaderboard(orgs) {
  const ranked = [...orgs].sort(
    (a, b) =>
      b.stats.helped - b.stats.viaMesh - (a.stats.helped - a.stats.viaMesh) ||
      b.stats.helped - a.stats.helped ||
      a.name.localeCompare(b.name),
  );
  const top = Math.max(1, ...orgs.map((o) => Math.max(o.stats.helped, o.stats.viaMesh)));
  const half = LB_BAR / 2 - 4;
  ranked.forEach((o, i) => {
    const R = lbRows.get(o.id);
    if (!R) return;
    R.row.style.transform = `translateY(${i * LB_ROW}px)`;
    R.row.classList.toggle('first', i === 0 && o.stats.helped > 0);
    R.rank.textContent = String(i + 1);
    const wu = (o.stats.viaMesh / top) * half;
    const ws = (o.stats.helped / top) * half;
    R.used.setAttribute('x', String(LB_BAR / 2 - wu));
    R.used.setAttribute('width', String(wu));
    R.shared.setAttribute('width', String(ws));
    const balance = o.stats.helped - o.stats.viaMesh;
    R.net.textContent = balance > 0 ? `+${fmt(balance)}` : balance < 0 ? `−${fmt(balance)}` : '0';
    R.net.classList.toggle('plus', balance > 0);
  });
}

function showView(view) {
  S.view = view;
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.view === view));
  $('#view-gpus').hidden = view !== 'gpus';
  $('#view-board').hidden = view !== 'board';
}

// ---- totals ----------------------------------------------------------------------------------------

const tweens = new Map();
function setNumber(node, value) {
  const from = Number(node.dataset.v ?? 0);
  if (from === value) return;
  node.dataset.v = String(value);
  cancelAnimationFrame(tweens.get(node));
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / 450);
    node.textContent = fmt(from + (value - from) * (1 - (1 - p) ** 3));
    if (p < 1) tweens.set(node, requestAnimationFrame(step));
  };
  tweens.set(node, requestAnimationFrame(step));
}

// ---- effects: requests travelling, rings, sparks, the missile ------------------------------------

const fx = { k: 1, parts: [], rings: [], sparks: [], missile: null, running: false };

function flow(fromId, toId, n, kind, delay = 0) {
  const a = nodes.get(fromId);
  const b = nodes.get(toId);
  if (!a || !b || n <= 0 || fromId === toId) return;
  const r = route(fromId, toId);
  const back = kind === 'back';
  const count = back ? clamp(Math.round(n / 20), 1, 6) : clamp(Math.round(n / 6), 1, 24);
  const dur = (back ? 900 : 650) + r.len * 0.8;
  const t0 = performance.now() + delay;
  for (let i = 0; i < count; i += 1) {
    fx.parts.push({ r, ra: a.r + 6, rb: b.r + 6, to: toId, t0: t0 + i * (back ? 85 : 40) + Math.random() * 30, dur, kind });
  }
  start();
}

function ring(id, color, { grow = 30, dur = 800, w = 4, delay = 0, fill = false } = {}) {
  const n = nodes.get(id);
  if (!n) return;
  fx.rings.push({ x: n.x, y: n.y, r0: n.r + 4, r1: n.r + grow, t0: performance.now() + delay, dur, color, w, fill });
  start();
}

// Refused or lost requests: red sparks thrown off.
function sparks(id, n, spread = 1) {
  const N = nodes.get(id);
  if (!N) return;
  const now = performance.now();
  for (let i = 0, k = clamp(Math.ceil(n / 6), 6, 30); i < k; i += 1) {
    const a = Math.random() * Math.PI * 2;
    fx.sparks.push({
      x: N.x,
      y: N.y,
      a,
      r0: N.r + 6,
      r1: N.r + (34 + Math.random() * 46) * spread,
      t0: now + Math.random() * 140,
      dur: 650 + Math.random() * 350 * spread,
    });
  }
  start();
}

// A missile from the top right corner onto a target; calls hit() on impact.
function missile(targetId, hit) {
  const n = nodes.get(targetId);
  if (!n) return;
  // In from above the map, clear of the buttons, curving down onto the target.
  fx.missile = { from: [n.x + 230, -90], c: [n.x + 300, n.y - 380], to: [n.x, n.y], t0: performance.now(), dur: MISSILE_MS, trail: [], hit };
  start();
}

function start() {
  if (fx.running) return;
  fx.running = true;
  requestAnimationFrame(frame);
}

function frame(now) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(fx.k, 0, 0, fx.k, 0, 0);

  fx.rings = fx.rings.filter((g) => {
    const p = (now - g.t0) / g.dur;
    if (p >= 1) return false;
    if (p < 0) return true;
    const e = 1 - (1 - p) ** 2;
    const rr = g.r0 + (g.r1 - g.r0) * e;
    ctx.beginPath();
    ctx.arc(g.x, g.y, rr, 0, Math.PI * 2);
    if (g.fill) {
      ctx.globalAlpha = (1 - p) * 0.55;
      ctx.fillStyle = g.color;
      ctx.fill();
    } else {
      ctx.globalAlpha = (1 - p) * 0.85;
      ctx.strokeStyle = g.color;
      ctx.lineWidth = g.w * (1 - p * 0.5);
      ctx.stroke();
    }
    return true;
  });

  fx.sparks = fx.sparks.filter((s) => {
    const p = (now - s.t0) / s.dur;
    if (p >= 1) return false;
    if (p < 0) return true;
    const e = 1 - (1 - p) ** 3;
    const rr = s.r0 + (s.r1 - s.r0) * e;
    ctx.globalAlpha = 1 - p;
    ctx.fillStyle = INK.red;
    ctx.beginPath();
    ctx.arc(s.x + Math.cos(s.a) * rr, s.y + Math.sin(s.a) * rr, 4.5 * (1 - p * 0.4), 0, Math.PI * 2);
    ctx.fill();
    return true;
  });

  if (fx.missile) {
    const m = fx.missile;
    const p = Math.min(1, (now - m.t0) / m.dur);
    const e = p * p; // speeds up on the way down
    const u = 1 - e;
    const x = u * u * m.from[0] + 2 * u * e * m.c[0] + e * e * m.to[0];
    const y = u * u * m.from[1] + 2 * u * e * m.c[1] + e * e * m.to[1];
    m.trail.push([x, y]);
    if (m.trail.length > 34) m.trail.shift();
    for (let i = 1; i < m.trail.length; i += 1) {
      ctx.globalAlpha = (i / m.trail.length) * 0.85;
      ctx.strokeStyle = INK.red;
      ctx.lineWidth = 1.5 + (i / m.trail.length) * 7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(m.trail[i - 1][0], m.trail[i - 1][1]);
      ctx.lineTo(m.trail[i][0], m.trail[i][1]);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#7f1d1d';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
    if (p >= 1) {
      fx.missile = null;
      m.hit();
    }
  }

  ctx.globalAlpha = 1;
  fx.parts = fx.parts.filter((pt) => {
    const p = (now - pt.t0) / pt.dur;
    if (p >= 1) {
      if (pt.kind !== 'back') arrive(pt.to, pt.kind, now);
      return false;
    }
    if (p < 0) return true;
    const e = p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
    const [x, y] = along(pt.r, e * pt.r.len);
    const [x1, y1] = pt.r.pts[0];
    const [x2, y2] = pt.r.pts[pt.r.pts.length - 1];
    if (Math.hypot(x - x1, y - y1) < pt.ra || Math.hypot(x - x2, y - y2) < pt.rb) return true;
    dot(x, y, pt.kind);
    return true;
  });

  if (fx.parts.length || fx.rings.length || fx.sparks.length || fx.missile) {
    requestAnimationFrame(frame);
  } else {
    fx.running = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

// A small ring where requests land, at most a few times a second per town hall.
function arrive(id, kind, now) {
  const n = nodes.get(id);
  if (!n || now - n.lastPulse < 220) return;
  n.lastPulse = now;
  fx.rings.push({ x: n.x, y: n.y, r0: n.r + 3, r1: n.r + 16, t0: now, dur: 480, color: kind === 'conf' ? INK.conf : INK.open, w: 3 });
}

function dot(x, y, kind) {
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = '#fff';
  ctx.beginPath();
  if (kind === 'conf') {
    ctx.fillStyle = INK.conf;
    ctx.moveTo(x, y - 8.5);
    ctx.lineTo(x + 8.5, y);
    ctx.lineTo(x, y + 8.5);
    ctx.lineTo(x - 8.5, y);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
  } else if (kind === 'back') {
    ctx.fillStyle = INK.back;
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = INK.open;
    ctx.arc(x, y, 6.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
  }
}

// ---- floating numbers and headlines --------------------------------------------------------------

const SHIELD = '<svg width="26" height="26" aria-hidden="true"><use href="#i-shield"/></svg>';

// Rises from a town hall. One at a time per town hall: a new one clears the old.
function floatAt(id, lines) {
  const n = nodes.get(id);
  if (!n) return;
  for (const old of document.querySelectorAll(`.float[data-id="${id}"]`)) {
    old.classList.add('gone');
    setTimeout(() => old.remove(), 260);
  }
  const f = document.createElement('div');
  f.className = 'float';
  f.dataset.id = id;
  for (const l of lines) {
    const row = document.createElement('span');
    row.className = `line ${l.kind}`;
    if (l.shield) row.insertAdjacentHTML('beforeend', SHIELD);
    row.append(document.createTextNode(l.text));
    f.append(row);
  }
  f.style.left = `${n.x}px`;
  f.style.top = `${n.y - n.r - 16}px`;
  f.addEventListener('animationend', () => f.remove());
  $('#floats').append(f);
}

function banner(title, sub, kind) {
  for (const old of document.querySelectorAll('.banner')) old.remove();
  const b = document.createElement('div');
  b.className = `banner ${kind}`;
  const t = document.createElement('div');
  t.className = 't';
  t.textContent = title;
  b.append(t);
  if (sub) {
    const s = document.createElement('div');
    s.className = 's';
    s.textContent = sub;
    b.append(s);
  }
  b.addEventListener('animationend', () => b.remove());
  $('#floats').append(b);
}

function shake(id) {
  const n = nodes.get(id);
  if (!n) return;
  n.g.classList.remove('shake');
  n.g.getBoundingClientRect();
  n.g.classList.add('shake');
  setTimeout(() => n.g.classList.remove('shake'), 600);
}

function quake() {
  world.classList.remove('quake');
  world.getBoundingClientRect();
  world.classList.add('quake');
  setTimeout(() => world.classList.remove('quake'), 750);
}

const sendTimers = new Map();
function pulse(id) {
  const n = nodes.get(id);
  if (!n) return;
  n.g.classList.add('sending');
  clearTimeout(sendTimers.get(id));
  sendTimers.set(id, setTimeout(() => n.g.classList.remove('sending'), 1600));
}

// While a confidential batch spreads, fade what it may not use.
let dimTimer = 0;
function dimFor(senderId) {
  for (const [id, n] of nodes) n.g.classList.toggle('dim', id !== senderId && !S.orgs.get(id).confidential);
  clearTimeout(dimTimer);
  dimTimer = setTimeout(() => {
    for (const n of nodes.values()) n.g.classList.remove('dim');
  }, 3600);
}

// ---- state from the server ---------------------------------------------------------------------

function setWired() {
  stage.classList.toggle('wired', S.started && S.meshOn);
  stage.classList.toggle('hub-live', S.started && !S.attacked);
}

function setMeshUi(on) {
  S.meshOn = on;
  stage.classList.toggle('mesh-off', !on);
  $('#mesh').setAttribute('aria-pressed', String(on));
  $('#mesh-state').textContent = on ? 'on' : 'off';
  setWired();
}

function setPhaseUi(started) {
  S.started = started;
  stage.classList.toggle('lobby', !started);
  setWired();
}

function setAttackUi(attacked) {
  S.attacked = attacked;
  stage.classList.toggle('attacked', attacked);
  const b = $('#attack');
  b.disabled = attacked;
  $('#attack-text').textContent = attacked ? 'Data centre down' : 'Missile attack';
  setWired();
}

function meshBanner(on) {
  if (on) banner('Mesh on', 'Town halls share their GPUs again', 'on');
  else banner('Mesh off', 'Every organisation is on its own GPUs', 'off');
}

function onSnapshot(s) {
  S.snapshot = s;
  if (s.started !== S.started) setPhaseUi(s.started);
  if (s.attacked !== S.attacked && !fx.missile) setAttackUi(s.attacked);
  if (s.meshOn !== S.meshOn) {
    setMeshUi(s.meshOn);
    if (S.started) meshBanner(s.meshOn);
  }
  const towns = s.orgs.filter((o) => !o.hub);
  $('#lobby-joined').textContent = String(s.joined);
  $('#lobby-total').textContent = String(towns.length);

  down.clear();
  for (const o of s.orgs) if (o.down) down.add(o.id);
  pickLoudest(s.orgs);

  for (const o of s.orgs) {
    const before = S.last.get(o.id);
    if (before && !before.claimed && o.claimed) {
      ring(o.id, INK.open, { grow: 40, dur: 950, w: 4 });
      floatAt(o.id, [{ text: 'Joined', kind: 'info' }]);
    }
    S.last.set(o.id, o);
    updateNode(o);
    if (!o.hub) updateRow(o);
  }
  updateWires(s.links);
  updateLeaderboard(towns);
  setNumber($('#t-running'), s.totals.running);
  setNumber($('#t-mesh'), s.totals.viaMesh);
  setNumber($('#t-refused'), s.totals.refused);
  $('#t-ref-box').classList.toggle('has', s.totals.refused > 0);
  if (popId) refreshPop();
}

function onSent(r) {
  pulse(r.from);
  const atHub = r.hub.reduce((sum, h) => sum + h.n, 0);
  const onMesh = r.mesh.reduce((sum, m) => sum + m.n, 0);
  // A burst is an event: it gets a floating headline. A tap only shows in the rings and dots,
  // so a room full of tapping stays readable.
  if (r.kind === 'burst') {
    const lines = [{ text: `+${fmt(r.sent)}`, kind: 'big', shield: r.confidential }];
    // With several bursts in the air at once, keep each to its number.
    const crowded = document.querySelectorAll('.float:not(.gone)').length >= 3;
    if (atHub && !crowded) lines.push({ text: `${fmt(atHub)} to the data centre`, kind: 'hub' });
    if (onMesh && !crowded) lines.push({ text: `${fmt(onMesh)} over the mesh`, kind: r.confidential ? 'conf' : 'mesh' });
    if (r.refused) lines.push({ text: `${fmt(r.refused)} refused`, kind: 'refused' });
    floatAt(r.from, lines);
    ring(r.from, '#d62f33', { grow: 46, dur: 900, w: 4 });
  } else if (r.refused) {
    floatAt(r.from, [{ text: `${fmt(r.refused)} refused`, kind: 'refused' }]);
  }
  if (r.local) ring(r.from, r.confidential ? INK.conf : INK.open, { grow: r.kind === 'burst' ? 34 : 22, dur: 700, w: 3 });
  for (const h of r.hub) flow(r.from, h.to, h.n, r.confidential ? 'conf' : 'open');
  for (const m of r.mesh) flow(r.from, m.to, m.n, r.confidential ? 'conf' : 'open');
  if (r.refused) {
    shake(r.from);
    sparks(r.from, r.refused);
  }
  if (r.confidential && (r.mesh.length || r.hub.length)) dimFor(r.from);
}

function onDone(list) {
  for (const d of list) {
    if (d.from === d.to) continue;
    if (!S.meshOn && !S.hubs.has(d.to)) continue;
    flow(d.to, d.from, d.n, 'back');
  }
}

function onDowned(e) {
  const name = S.orgs.get(e.orgId)?.name ?? e.orgId;
  if (e.down) {
    down.add(e.orgId);
    shake(e.orgId);
    ring(e.orgId, INK.red, { grow: 70, dur: 1100, w: 6 });
    ring(e.orgId, INK.red, { grow: 125, dur: 1500, w: 3, delay: 180 });
    const lost = e.lost.reduce((s, x) => s + x.n, 0);
    const moved = e.moved.reduce((s, x) => s + x.n, 0);
    if (lost) sparks(e.orgId, lost);
    for (const m of e.moved) flow(e.orgId, m.to, m.n, m.conf ? 'conf' : 'open', 260);
    banner(`${name} is offline`, outcome(moved, lost, e.waiting) ?? 'Its GPUs are gone', 'off');
  } else {
    down.delete(e.orgId);
    ring(e.orgId, INK.green, { grow: 44, dur: 950, w: 4 });
    banner(`${name} is back online`, null, 'on');
  }
}

function outcome(moved, lost, waiting = 0) {
  if (waiting && moved) return `${fmt(moved)} moved over the mesh, ${fmt(waiting)} waiting for a free GPU`;
  if (waiting) return `${fmt(waiting)} running requests wait for a free GPU on the mesh`;
  if (moved && !lost) return `${fmt(moved)} running requests moved to town halls over the mesh`;
  if (lost && !moved) return `${fmt(lost)} running requests lost: the mesh is off`;
  if (moved && lost) return `${fmt(moved)} moved over the mesh, ${fmt(lost)} lost`;
  return null;
}

// Requests that waited for a free GPU move now; some may have waited too long.
function onRetried(e) {
  for (const m of e.moved) flow(m.via, m.to, m.n, m.conf ? 'conf' : 'open');
  const lost = new Map();
  for (const l of e.lost) lost.set(l.via, (lost.get(l.via) ?? 0) + l.n);
  for (const [via, n] of lost) {
    sparks(via, n);
    floatAt(via, [{ text: `${fmt(n)} lost`, kind: 'refused' }]);
  }
}

// The data centre was hit: everything it was running tries to move over the mesh.
function onAttacked(e) {
  setAttackUi(true);
  down.add(e.orgId);
  const lost = e.lost.reduce((s, x) => s + x.n, 0);
  const moved = e.moved.reduce((s, x) => s + x.n, 0);
  if (lost) sparks(e.orgId, lost, 1.8);
  for (const m of e.moved) flow(e.orgId, m.to, m.n, m.conf ? 'conf' : 'open', 200);
  banner('Missile attack', outcome(moved, lost, e.waiting) ?? 'The central data centre is down', 'off');
}

function impact(id) {
  quake();
  shake(id);
  ring(id, INK.flash, { grow: 70, dur: 520, fill: true });
  ring(id, INK.red, { grow: 110, dur: 1100, w: 8 });
  ring(id, INK.red, { grow: 190, dur: 1500, w: 4, delay: 140 });
  ring(id, INK.red, { grow: 280, dur: 1900, w: 2, delay: 300 });
  sparks(id, 120, 2.2);
}

// ---- presenter controls --------------------------------------------------------------------------

let popId = null;

function openPop(id) {
  const o = S.orgs.get(id);
  const n = nodes.get(id);
  if (!o || !n || o.hub) return;
  closeMenu();
  popId = id;
  $('#pop-name').textContent = o.name;
  $('#pop-gpus').textContent = `${o.gpus} GPUs`;
  $('#pop-as').textContent = o.name;
  $('#pop-tap').textContent = `+${S.sizes[id]?.tap ?? ''}`;
  $('#pop-burst').textContent = `+${S.sizes[id]?.burst ?? ''}`;
  refreshPop();
  const pop = $('#pop');
  pop.hidden = false;
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  // Open on the side away from the middle of the map, so it covers as little as possible.
  const left = n.x - n.r - 30 - w;
  const right = n.x + n.r + 30;
  let x = n.x < MAP_X + MAP.width / 2 ? left : right;
  if (x < 16) x = right;
  if (x + w > PANEL_X - 10) x = left;
  const y = Math.max(24, Math.min(H - h - 24, n.y - h / 2));
  pop.style.left = `${x}px`;
  pop.style.top = `${y}px`;
}

function refreshPop() {
  const o = S.last.get(popId);
  if (!o) return;
  const b = $('#pop-down');
  b.textContent = o.down ? 'Bring back online' : 'Take offline';
  b.classList.toggle('danger', !o.down);
  $('#pop-release').hidden = !o.claimed;
}

function closePop() {
  popId = null;
  $('#pop').hidden = true;
}

function closeMenu() {
  $('#menu').hidden = true;
  $('#more').setAttribute('aria-expanded', 'false');
}

function toggleMesh() {
  if (!S.started) return;
  const on = !S.meshOn;
  setMeshUi(on);
  meshBanner(on);
  socket.emit('mesh', { on });
}

function launch() {
  if (!S.started || S.attacked || fx.missile) return;
  const hub = [...S.hubs][0];
  if (!hub) return;
  $('#attack').disabled = true;
  closePop();
  missile(hub, () => {
    impact(hub);
    socket.emit('attack');
  });
}

$('#mesh').addEventListener('click', toggleMesh);
$('#attack').addEventListener('click', launch);

$('#start').addEventListener('click', () => {
  setPhaseUi(true);
  banner('Go!', 'The town halls are connected', 'on');
  socket.emit('start');
});
$('#join-host').textContent = window.location.host;

for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => showView(b.dataset.view));

for (const b of document.querySelectorAll('#pop-sizes button')) {
  b.addEventListener('click', () => {
    if (!popId) return;
    socket.emit('sendAs', { orgId: popId, kind: b.dataset.kind, confidential: $('#pop-conf').checked });
  });
}
$('#pop-conf').addEventListener('change', (e) => $('#pop').classList.toggle('conf', e.target.checked));
$('#pop-down').addEventListener('click', () => {
  const o = S.last.get(popId);
  if (!o) return;
  socket.emit('down', { orgId: popId, down: !o.down });
  closePop(); // let the room see it happen
});
$('#pop-release').addEventListener('click', () => {
  if (popId) socket.emit('release', { orgId: popId });
});
$('#pop-x').addEventListener('click', closePop);
$('#pop').addEventListener('click', (e) => e.stopPropagation());

$('#more').addEventListener('click', (e) => {
  e.stopPropagation();
  closePop();
  const menu = $('#menu');
  menu.hidden = !menu.hidden;
  $('#more').setAttribute('aria-expanded', String(!menu.hidden));
});
$('#menu').addEventListener('click', (e) => e.stopPropagation());
for (const b of document.querySelectorAll('#menu [data-act]')) {
  b.addEventListener('click', () => {
    const act = b.dataset.act;
    const ask = {
      resetAll:
        'Back to the lobby, a fresh start? Every phone goes back to the list and picks again, the data centre is rebuilt, the mesh goes on, every town hall comes back online and all counts go to zero.',
      releaseAll: 'Free every municipality? All phones go back to the list.',
    }[act];
    if (ask && !window.confirm(ask)) return;
    socket.emit(act);
    closeMenu();
  });
}

stage.addEventListener('click', () => {
  closePop();
  closeMenu();
});

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'm' || e.key === 'M') toggleMesh();
  if (e.key === 'l' || e.key === 'L') showView(S.view === 'board' ? 'gpus' : 'board');
  if (e.key === 'Escape') {
    closePop();
    closeMenu();
  }
});

// ---- connection ------------------------------------------------------------------------------------

const socket = io('/admin', { reconnectionDelay: 500, reconnectionDelayMax: 3000 });

socket.on('connect', () => {
  $('#conn').hidden = true;
});
socket.on('disconnect', () => {
  $('#conn').hidden = false;
});
socket.on('connect_error', (err) => {
  if (err?.message === 'unauthorized') window.location.replace('/?admin');
  else $('#conn').hidden = false;
});

socket.on('init', (d) => {
  if (d.sizes) S.sizes = d.sizes;
  if (!S.built) {
    const hubs = d.hubs ?? [];
    for (const h of hubs) {
      S.hubs.add(h.id);
      S.orgs.set(h.id, { ...h, hub: true });
    }
    buildWires(d.orgs, hubs);
    for (const h of hubs) buildNode({ ...h, hub: true });
    for (const o of d.orgs) {
      S.orgs.set(o.id, o);
      buildNode(o);
      buildRow(o);
      buildLbRow(o);
    }
    S.built = true;
  }
  setMeshUi(d.snapshot.meshOn);
  setPhaseUi(d.snapshot.started);
  setAttackUi(d.snapshot.attacked);
  onSnapshot(d.snapshot);
});
socket.on('snapshot', onSnapshot);
socket.on('sent', onSent);
socket.on('done', onDone);
socket.on('downed', onDowned);
socket.on('attacked', onAttacked);
socket.on('retried', onRetried);

window.addEventListener('resize', fit);
fit();
