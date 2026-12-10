/* global io */
// The big screen in 3D: the server's state and events on the scale model, the presenter's
// controls, and a caption for each moment of the story.

import { FABRIC, World } from './world.js';

const $ = (sel) => document.querySelector(sel);
const fmt = (n) => Math.round(Math.abs(n)).toLocaleString('en-US');
const SHIELD = '<svg class="shield" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.8 20.5 5v6.2c0 5.4-3.6 9.4-8.5 11.2-4.9-1.8-8.5-5.8-8.5-11.2V5Z" fill="#1e3a8a"/><path d="m8.4 12 2.5 2.5 4.8-5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function webgl() {
  try {
    return Boolean(document.createElement('canvas').getContext('webgl2'));
  } catch {
    return false;
  }
}

if (!webgl()) {
  // The flat board works everywhere.
  window.location.replace('/admin/flat');
} else {
  main();
}

function main() {
  const world = new World($('#scene'));

  const S = {
    orgs: new Map(), // id -> static info
    hubs: new Set(),
    last: new Map(), // id -> last snapshot entry
    snapshot: null,
    meshOn: true,
    started: false,
    attacked: false,
    built: false,
    sizes: {},
    board: false, // leaderboard open
  };

  // ---- scale: the HUD is drawn for 1920 x 1080 and scales with the window --------------------

  function fit() {
    const s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    document.documentElement.style.setProperty('--s', String(s));
  }
  window.addEventListener('resize', fit);
  fit();

  // ---- labels over the towers --------------------------------------------------------------------

  const tags = new Map();
  const tagLayer = $('#tags');
  // Towns close together carry their names beside the tower instead of above it.
  const SIDE = { amsterdam: 'left', rotterdam: 'left', tilburg: 'left', utrecht: 'right', eindhoven: 'right' };

  function buildTag(o) {
    const t = document.createElement('div');
    t.className = `tag ${o.hub ? 'hub' : ''} ${SIDE[o.id] ?? 'top'}`;
    t.dataset.id = o.id;
    t.innerHTML = `<div class="tag-name"><span class="tag-dot"></span><span class="tag-text"></span>${o.confidential && !o.hub ? SHIELD : ''}</div><div class="tag-sub"><span class="tag-gpus"></span><span class="tag-load"></span></div>`;
    t.querySelector('.tag-text').textContent = o.name;
    t.querySelector('.tag-gpus').textContent = `${o.gpus} GPUs`;
    if (!o.hub) {
      t.addEventListener('click', (e) => {
        e.stopPropagation();
        openPop(o.id);
      });
    }
    tagLayer.append(t);
    tags.set(o.id, { el: t, load: t.querySelector('.tag-load'), gpus: t.querySelector('.tag-gpus') });
  }

  function updateTag(o) {
    const T = tags.get(o.id);
    if (!T) return;
    const el = T.el;
    el.classList.toggle('claimed', Boolean(o.claimed));
    el.classList.toggle('down', o.down);
    el.dataset.level = o.level;
    const pct = o.slots ? Math.round((o.used / o.slots) * 100) : 0;
    if (o.hub && o.down) {
      const waiting = S.snapshot?.totals.waiting ?? 0;
      T.gpus.textContent = 'Destroyed';
      T.load.textContent = waiting ? ` · ${fmt(waiting)} waiting` : '';
    } else if (o.down) {
      T.gpus.textContent = 'Offline';
      T.load.textContent = '';
    } else if (!S.started && o.claimed && !o.ready) {
      // The phone is still in its onboarding.
      T.gpus.textContent = 'Setting up…';
      T.load.textContent = '';
    } else {
      T.gpus.textContent = `${o.gpus} GPUs`;
      T.load.textContent = S.started ? ` · ${pct}%` : '';
    }
  }

  // Floating numbers over a tower: bursts and refusals only, so a tapping room stays readable.
  const floats = [];
  function floatAt(id, lines, { kind = 'note', n = 0 } = {}) {
    for (const f of floats) if (f.id === id && !f.gone) dropFloat(f);
    const el = document.createElement('div');
    el.className = 'float';
    let first = null;
    for (const l of lines) {
      const row = document.createElement('span');
      row.className = `line ${l.kind}`;
      if (l.shield) row.insertAdjacentHTML('beforeend', SHIELD);
      const text = document.createTextNode(l.text);
      first ??= text;
      row.append(text);
      el.append(row);
    }
    tagLayer.append(el);
    const f = { id, el, t0: performance.now(), gone: false, kind, n, text: first, timer: 0 };
    floats.push(f);
    f.timer = setTimeout(() => dropFloat(f), 2300);
  }

  // Refusals keep coming while a town is full: one number that counts up, not a stack of labels.
  function refusedAt(id, n) {
    const f = floats.find((x) => x.id === id && !x.gone && x.kind === 'refused');
    if (!f) {
      // When the whole country refuses, only three towns carry a number; the total says the rest.
      if (floats.filter((x) => !x.gone && x.kind === 'refused').length >= 3) return;
      floatAt(id, [{ text: `${fmt(n)} refused`, kind: 'refused' }], { kind: 'refused', n });
      return;
    }
    f.n += n;
    f.text.textContent = `${fmt(f.n)} refused`;
    f.t0 = Math.max(f.t0, performance.now() - 500);
    clearTimeout(f.timer);
    f.timer = setTimeout(() => dropFloat(f), 2300);
    f.el.classList.remove('bump');
    void f.el.offsetWidth;
    f.el.classList.add('bump');
  }

  function dropFloat(f) {
    if (f.gone) return;
    f.gone = true;
    f.el.classList.add('gone');
    setTimeout(() => {
      f.el.remove();
      floats.splice(floats.indexOf(f), 1);
    }, 320);
  }

  world.onFrame = (now) => {
    for (const [id, T] of tags) {
      const p = world.screenOf(id, SIDE[id] ? -0.6 : 0.9, SIDE[id] === 'left' ? -1 : SIDE[id] === 'right' ? 1 : 0);
      if (!p) continue;
      T.el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0)`;
      T.el.style.zIndex = String(Math.round((1 - p.z) * 100000));
      T.el.classList.toggle('dim', world.isDim(id));
    }
    for (const f of floats) {
      const p = world.screenOf(f.id, 1.2);
      if (!p) continue;
      const rise = Math.min(1, (now - f.t0) / 2300) * 46;
      f.el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${(p.y - rise).toFixed(1)}px, 0)`;
    }
    if (popId) placePop();
  };

  // Where requests land: a small ring, a few times a second at most per tower.
  const landed = new Map();
  world.arrived = (id, kind, now) => {
    if (kind === 'back' || S.hubs.has(id) || now - (landed.get(id) ?? 0) < 900) return;
    landed.set(id, now);
    world.ripple(id, kind === 'conf' ? '#1e3a8a' : '#3674e1', { grow: 1.8, dur: 520, width: 0.25, opacity: 0.45 });
  };

  // ---- totals ----------------------------------------------------------------------------------

  const tweens = new Map();
  function setNumber(node, value) {
    const from = Number(node.dataset.v ?? 0);
    if (from === value) return;
    node.dataset.v = String(value);
    cancelAnimationFrame(tweens.get(node));
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / 500);
      node.textContent = fmt(from + (value - from) * (1 - (1 - p) ** 3));
      if (p < 1) tweens.set(node, requestAnimationFrame(step));
    };
    tweens.set(node, requestAnimationFrame(step));
  }

  // ---- captions: one line for each moment of the story ----------------------------------------------

  let capTimer = 0;
  let capForcedAt = 0;
  function caption(title, sub, { tone = 'info', hold = 5200, force = false } = {}) {
    const now = performance.now();
    if (!force && now - capForcedAt < 3200) return;
    if (force) capForcedAt = now;
    const box = $('#caption');
    box.classList.remove('show');
    void box.offsetWidth;
    box.dataset.tone = tone;
    $('#cap-t').textContent = title;
    $('#cap-s').textContent = sub ?? '';
    $('#cap-s').hidden = !sub;
    box.classList.add('show');
    clearTimeout(capTimer);
    capTimer = setTimeout(() => box.classList.remove('show'), hold);
  }

  const story = { hub: false, mesh: false, conf: false, full: new Set(), refusedOff: false, rescue: null };
  const nameOf = (id) => S.orgs.get(id)?.name ?? id;
  const resetStory = () => {
    story.hub = false;
    story.mesh = false;
    story.conf = false;
    story.full.clear();
    story.refusedOff = false;
    story.rescue = null;
  };

  // ---- state from the server ---------------------------------------------------------------------

  function setMeshUi(on) {
    S.meshOn = on;
    document.body.classList.toggle('mesh-off', !on);
    $('#mesh').setAttribute('aria-pressed', String(on));
    $('#mesh-state').textContent = on ? 'on' : 'off';
  }

  function setPhaseUi(started) {
    S.started = started;
    document.body.classList.toggle('lobby', !started);
  }

  function setAttackUi(attacked) {
    S.attacked = attacked;
    document.body.classList.toggle('attacked', attacked);
    $('#attack').disabled = attacked || world.missileFlying;
    $('#attack-text').textContent = attacked ? 'Data centre destroyed' : 'Missile attack';
  }

  function onSnapshot(s) {
    const prev = S.snapshot;
    S.snapshot = s;
    if (s.started !== S.started) {
      setPhaseUi(s.started);
      world.setPhase(s.started);
      if (!s.started) resetStory();
    }
    if (s.meshOn !== S.meshOn) {
      setMeshUi(s.meshOn);
      world.setMesh(s.meshOn);
      if (S.started) meshCaption(s.meshOn);
      if (S.started && s.meshOn) handshake(1000);
    }
    if (s.attacked !== S.attacked && !world.missileFlying) setAttackUi(s.attacked);

    const towns = s.orgs.filter((o) => !o.hub);
    $('#lobby-joined').textContent = String(s.joined);
    $('#lobby-total').textContent = String(towns.length);
    $('#start').disabled = false;

    for (const o of s.orgs) {
      const before = S.last.get(o.id);
      if (before && !before.claimed && o.claimed) world.ripple(o.id, '#3674e1', { grow: 6, dur: 1000, width: 0.4, opacity: 0.6 });
      // Its phone finished the onboarding: the town is connected and its tower rises.
      if (before && !before.ready && o.ready && o.claimed) {
        world.ripple(o.id, '#3674e1', { grow: 11, dur: 1400, width: 0.6 });
        floatAt(o.id, [{ text: 'Connected to Hydra', kind: 'info' }]);
      }
      // The first time a town fills up, the room hears what happens next.
      if (S.started && !o.hub && o.level === 'high' && before?.level !== 'high' && !story.full.has(o.id) && story.full.size < 2) {
        story.full.add(o.id);
        const next = !S.meshOn && S.attacked ? 'Its next requests are refused: there is nowhere to go.' : !S.attacked ? 'Its next requests go to the central data centre.' : 'Its next requests run on other town halls over the mesh.';
        caption(`${o.name} is full`, next, { tone: 'info' });
      }
      S.last.set(o.id, o);
      updateTag(o);
    }
    world.update(s);
    updateLeaderboard(towns);

    setNumber($('#t-running'), s.totals.running);
    setNumber($('#t-mesh'), s.totals.viaMesh);
    setNumber($('#t-hub'), s.totals.atHub);
    setNumber($('#t-refused'), s.totals.refused);
    $('#t-ref-box').classList.toggle('has', s.totals.refused > 0);

    // After the strike: tell the room when the last waiting request found a GPU.
    if (story.rescue && prev) {
      if (s.totals.waiting === 0 && story.rescue.waiting && !story.rescue.told) {
        story.rescue.told = true;
        const lost = story.rescue.lost;
        if (!lost) caption('Nothing lost', `The town halls picked up all ${fmt(story.rescue.total)} requests of the data centre.`, { tone: 'good', force: true, hold: 6500 });
      }
    }
    if (popId) refreshPop();
  }

  // When the mesh connects, one light pulse runs along every link: the town halls shake hands.
  function handshake(delay) {
    FABRIC.forEach(([a, b], i) => world.flow(a, b, 20, 'back', delay + i * 80));
  }

  function meshCaption(on) {
    if (on) caption('Mesh on', 'Town halls now share their GPUs.', { tone: 'good', force: true });
    else caption('Mesh off', 'Every organisation is on its own GPUs again.', { tone: 'alert', force: true });
  }

  function onSent(r) {
    const atHub = r.hub.reduce((sum, h) => sum + h.n, 0);
    const onMesh = r.mesh.reduce((sum, m) => sum + m.n, 0);
    if (r.kind === 'burst') {
      const lines = [{ text: `+${fmt(r.sent)}`, kind: 'big', shield: r.confidential }];
      const crowded = floats.filter((f) => !f.gone).length >= 3;
      if (atHub && !crowded) lines.push({ text: `${fmt(atHub)} to the data centre`, kind: 'hub' });
      if (onMesh && !crowded) lines.push({ text: `${fmt(onMesh)} over the mesh`, kind: r.confidential ? 'conf' : 'mesh' });
      if (r.refused) lines.push({ text: `${fmt(r.refused)} refused`, kind: 'refused' });
      floatAt(r.from, lines);
      world.ripple(r.from, '#3674e1', { grow: 7, dur: 900, width: 0.6 });
    } else if (r.refused) {
      refusedAt(r.from, r.refused);
    }
    if (r.local && r.kind === 'burst') world.ripple(r.from, r.confidential ? '#1e3a8a' : '#3674e1', { grow: 4, dur: 620, width: 0.35, opacity: 0.7 });
    for (const h of r.hub) world.flow(r.from, h.to, h.n, r.confidential ? 'conf' : 'open');
    for (const m of r.mesh) world.flow(r.from, m.to, m.n, r.confidential ? 'conf' : 'open');
    if (r.refused) {
      world.shudder(r.from);
      world.spark(r.from, r.refused);
    }
    if (r.confidential && (r.mesh.length || r.hub.length)) world.dimExcept(r.from);

    // Story beats, each told once per game.
    if (atHub && !story.hub) {
      story.hub = true;
      caption('Overflow goes to the data centre', `${nameOf(r.from)} is full, so its extra requests run in the central data centre.`);
    } else if (onMesh && !story.mesh) {
      story.mesh = true;
      const host = nameOf(r.mesh.reduce((a, b) => (b.n > a.n ? b : a)).to);
      caption('The mesh takes over', `${nameOf(r.from)}'s requests now run on the GPUs of ${host}.`, { tone: 'good' });
    } else if (r.confidential && onMesh && !story.conf) {
      story.conf = true;
      caption('Confidential stays confidential', `${nameOf(r.from)}'s requests only go to organisations with a confidential node.`);
    }
    if (r.refused && !S.meshOn && !story.refusedOff) {
      story.refusedOff = true;
      caption(`${fmt(r.refused)} requests refused`, `Without the mesh, ${nameOf(r.from)} has nowhere to send them.`, { tone: 'alert' });
    }
  }

  function onDone(list) {
    for (const d of list) {
      if (d.from === d.to) continue;
      if (!S.meshOn && !S.hubs.has(d.to)) continue;
      world.flow(d.to, d.from, d.n, 'back');
    }
  }

  function outcome(moved, lost, waiting = 0) {
    if (waiting && moved) return `${fmt(moved)} running requests moved over the mesh, ${fmt(waiting)} wait for a free GPU.`;
    if (waiting) return `${fmt(waiting)} running requests wait for a free GPU on the mesh.`;
    if (moved && !lost) return `${fmt(moved)} running requests moved to town halls over the mesh.`;
    if (lost && !moved) return `${fmt(lost)} running requests lost: the mesh is off.`;
    if (moved && lost) return `${fmt(moved)} moved over the mesh, ${fmt(lost)} lost.`;
    return null;
  }

  function onDowned(e) {
    const name = nameOf(e.orgId);
    if (e.down) {
      world.shudder(e.orgId);
      world.ripple(e.orgId, '#e5383b', { grow: 10, dur: 1100, width: 0.7 });
      const lost = e.lost.reduce((s, x) => s + x.n, 0);
      const moved = e.moved.reduce((s, x) => s + x.n, 0);
      if (lost) world.spark(e.orgId, lost);
      for (const m of e.moved) world.flow(e.orgId, m.to, m.n, m.conf ? 'conf' : 'open', 260);
      caption(`${name} is offline`, outcome(moved, lost, e.waiting) ?? 'Its GPUs are gone.', { tone: 'alert', force: true });
    } else {
      world.ripple(e.orgId, '#1fa05a', { grow: 8, dur: 1000, width: 0.6 });
      caption(`${name} is back online`, null, { tone: 'good', force: true });
    }
  }

  function onRetried(e) {
    for (const m of e.moved) world.flow(m.via, m.to, m.n, m.conf ? 'conf' : 'open');
    const lost = new Map();
    for (const l of e.lost) lost.set(l.via, (lost.get(l.via) ?? 0) + l.n);
    for (const [via, n] of lost) {
      world.spark(via, n);
      floatAt(via, [{ text: `${fmt(n)} lost`, kind: 'refused' }], { kind: 'lost', n });
      if (story.rescue) story.rescue.lost += n;
    }
  }

  // The data centre was hit: everything it ran moves over the mesh, or waits for a free GPU.
  function onAttacked(e) {
    setAttackUi(true);
    world.destroy(e.orgId); // no-op when this screen fired the missile
    const lost = e.lost.reduce((s, x) => s + x.n, 0);
    const moved = e.moved.reduce((s, x) => s + x.n, 0);
    story.rescue = { total: moved + (e.waiting ?? 0), waiting: e.waiting ?? 0, lost, told: false };
    if (lost) world.spark(e.orgId, lost, 1.6);
    for (const m of e.moved) world.flow(e.orgId, m.to, m.n, m.conf ? 'conf' : 'open', 350);
    const sub = moved || e.waiting || lost ? outcome(moved, lost, e.waiting) : 'It was empty: nothing to rescue.';
    caption('Missile strike: the data centre is gone', sub, { tone: 'alert', force: true, hold: 7000 });
    // Everything moved at once and nothing waits: say so after the dust settles.
    if (moved && !e.waiting && !lost) {
      story.rescue.told = true;
      setTimeout(() => caption('Nothing lost', `The town halls picked up all ${fmt(moved)} requests of the data centre.`, { tone: 'good', force: true, hold: 6500 }), 7400);
    }
  }

  // ---- leaderboard ----------------------------------------------------------------------------------

  const lbRows = new Map();
  const LB_ROW = 52;
  const LB_BAR = 220;
  const SVGNS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };

  function buildLbRow(o) {
    const row = document.createElement('div');
    row.className = 'lb-row';
    const rank = document.createElement('span');
    rank.className = 'lb-rank';
    const name = document.createElement('span');
    name.className = 'lb-name';
    name.textContent = o.name;
    const bar = svgEl('svg', { class: 'lb-bar', width: LB_BAR, height: 22, viewBox: `0 0 ${LB_BAR} 22`, 'aria-hidden': 'true' });
    const used = svgEl('rect', { class: 'used', x: LB_BAR / 2, y: 3, width: 0, height: 16, rx: 3 });
    const shared = svgEl('rect', { class: 'shared', x: LB_BAR / 2, y: 3, width: 0, height: 16, rx: 3 });
    bar.append(used, shared, svgEl('line', { class: 'mid', x1: LB_BAR / 2, x2: LB_BAR / 2, y1: 0, y2: 22 }));
    const net = document.createElement('span');
    net.className = 'lb-net';
    row.append(rank, name, bar, net);
    $('#lb-rows').append(row);
    lbRows.set(o.id, { row, rank, used, shared, net });
  }

  function updateLeaderboard(orgs) {
    const ranked = [...orgs].sort(
      (a, b) =>
        b.stats.helped - b.stats.viaMesh - (a.stats.helped - a.stats.viaMesh) || b.stats.helped - a.stats.helped || a.name.localeCompare(b.name),
    );
    const top = Math.max(1, ...orgs.map((o) => Math.max(o.stats.helped, o.stats.viaMesh)));
    const half = LB_BAR / 2 - 4;
    ranked.forEach((o, i) => {
      const R = lbRows.get(o.id);
      if (!R) return;
      R.row.style.transform = `translateY(${i * LB_ROW}px)`;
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

  function toggleBoard(open = !S.board) {
    S.board = open;
    $('#board').classList.toggle('open', open);
    document.body.classList.toggle('board-open', open);
  }

  // ---- presenter controls ---------------------------------------------------------------------------

  let popId = null;

  function openPop(id) {
    const o = S.orgs.get(id);
    if (!o || o.hub) return;
    closeMenu();
    popId = id;
    $('#pop-name').textContent = o.name;
    $('#pop-gpus').textContent = `${o.gpus} GPUs`;
    $('#pop-as').textContent = o.name;
    $('#pop-tap').textContent = `+${S.sizes[id]?.tap ?? ''}`;
    $('#pop-burst').textContent = `+${S.sizes[id]?.burst ?? ''}`;
    refreshPop();
    $('#pop').hidden = false;
    placePop();
  }

  // Beside the tower, on the side away from the middle of the screen.
  function placePop() {
    const pop = $('#pop');
    const p = world.screenOf(popId, -2);
    if (!p) return;
    const s = Number(getComputedStyle(document.documentElement).getPropertyValue('--s')) || 1;
    const w = pop.offsetWidth * s;
    const h = pop.offsetHeight * s;
    const gap = 60 * s;
    let x = p.x < window.innerWidth / 2 ? p.x - gap - w : p.x + gap;
    if (x < 12) x = p.x + gap;
    if (x + w > window.innerWidth - 12) x = p.x - gap - w;
    const y = Math.max(12, Math.min(window.innerHeight - h - 12, p.y - h / 2));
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
    world.setMesh(on);
    meshCaption(on);
    if (on) handshake(1000);
    socket.emit('mesh', { on });
  }

  function launch() {
    if (!S.started || S.attacked || world.missileFlying) return;
    const hub = [...S.hubs][0];
    if (!hub) return;
    $('#attack').disabled = true;
    closePop();
    world.missile(hub, () => socket.emit('attack'));
  }

  $('#mesh').addEventListener('click', toggleMesh);
  $('#attack').addEventListener('click', launch);
  $('#start').addEventListener('click', () => {
    $('#start').disabled = true;
    setPhaseUi(true);
    world.setPhase(true);
    resetStory();
    caption('The town halls are live', 'Every block is one GPU. Send requests from your phone.', { tone: 'good', force: true, hold: 6000 });
    if (S.meshOn) handshake(2700); // the game normally starts without the mesh
    socket.emit('start');
  });
  // The address may only break after a dot, never inside a word.
  const host = $('#join-host');
  window.location.host.split('.').forEach((part, i, all) => {
    host.append(document.createTextNode(i < all.length - 1 ? `${part}.` : part));
    if (i < all.length - 1) host.append(document.createElement('wbr'));
  });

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
    closePop();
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
      if (act === 'board') {
        toggleBoard();
        closeMenu();
        return;
      }
      const ask = {
        resetAll:
          'Back to the lobby, a fresh start? Every phone goes back to the list and picks again, the data centre is rebuilt, the mesh goes off, every town hall comes back online and all counts go to zero.',
        releaseAll: 'Free every municipality? All phones go back to the list.',
      }[act];
      if (ask && !window.confirm(ask)) return;
      socket.emit(act);
      closeMenu();
    });
  }
  $('#board-x').addEventListener('click', () => toggleBoard(false));

  // A click on a tower opens its card; anywhere else closes cards and menus.
  $('#scene').addEventListener('click', (e) => {
    const id = world.pick(e.clientX, e.clientY);
    if (id && !S.hubs.has(id)) {
      e.stopPropagation();
      openPop(id);
      return;
    }
    closePop();
    closeMenu();
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('#pop, #menu, #more, .tag, #scene')) return;
    closePop();
    closeMenu();
  });

  // A mouse click leaves no focus ring on the projector; the keyboard still gets one.
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('button');
    if (b && e.detail > 0) b.blur();
  });

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'm' || e.key === 'M') toggleMesh();
    if (e.key === 'l' || e.key === 'L') toggleBoard();
    if (e.key === 'Escape') {
      closePop();
      closeMenu();
      toggleBoard(false);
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
        buildTag({ ...h, hub: true });
      }
      for (const o of d.orgs) {
        S.orgs.set(o.id, o);
        buildTag(o);
        buildLbRow(o);
      }
      world.build({ orgs: d.orgs, hubs });
      S.built = true;
    }
    setMeshUi(d.snapshot.meshOn);
    setPhaseUi(d.snapshot.started);
    setAttackUi(d.snapshot.attacked);
    world.meshOn = d.snapshot.meshOn;
    world.setPhase(d.snapshot.started, { instant: true });
    S.snapshot = null;
    onSnapshot(d.snapshot);
  });
  socket.on('snapshot', onSnapshot);
  socket.on('sent', onSent);
  socket.on('done', onDone);
  socket.on('downed', onDowned);
  socket.on('attacked', onAttacked);
  socket.on('retried', onRetried);
}
