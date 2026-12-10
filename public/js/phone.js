/* global io */
// The phone: pick a municipality, then send requests and watch your GPUs.

const $ = (sel) => document.querySelector(sel);
const fmt = (n) => Number(n).toLocaleString('en-US');
const LEVEL_TEXT = { idle: 'Idle', low: 'Low load', medium: 'Medium load', high: 'High load', down: 'Offline' };
const TOKEN_RE = /^[A-Za-z0-9-]{8,64}$/;

function newToken() {
  if (window.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `p-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const storage = {
  get(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      /* private mode: the phone keeps its organisation until the page closes */
    }
  },
};

// Forget the municipality, the onboarding and the chosen model: after a reset (or when the
// presenter frees everyone) a phone starts again from the list, as if it were new.
function forget() {
  storage.set('hydra.org', null);
  storage.set('hydra.model', null);
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('hydra.onboarded.')) localStorage.removeItem(k);
  } catch {
    /* private mode: nothing was stored */
  }
}

let token = storage.get('hydra.token');
if (!token || !TOKEN_RE.test(token)) {
  token = newToken();
  storage.set('hydra.token', token);
}

const st = {
  screen: null,
  lobby: [],
  view: null,
  offset: 0, // server clock minus ours
  conf: false,
  noteUntil: 0,
  noteKind: '',
  claiming: false,
};

// ---- elements --------------------------------------------------------------------------

const pick = $('#pick');
const play = $('#play');
const list = $('#org-list');
const items = new Map(); // orgId -> <li>
const tapBtn = $('#tap');
const burstBtn = $('#burst');
const segButtons = [...document.querySelectorAll('.seg button')];

function setPill(state, text) {
  const pill = $('#pill');
  pill.hidden = false;
  pill.dataset.state = state;
  $('#pill-text').textContent = text;
}

function setNote(parts, kind = '') {
  const note = $('#note');
  note.replaceChildren(
    ...parts.map((p) => {
      if (typeof p === 'string') return document.createTextNode(p);
      const span = document.createElement('span');
      span.className = p.cls;
      span.textContent = p.text;
      return span;
    }),
  );
  note.className = `note ${kind}`;
  st.noteKind = kind;
}

// ---- pick a municipality ---------------------------------------------------------------

function showPick() {
  st.screen = 'pick';
  st.view = null;
  obClear();
  onboard.hidden = true;
  play.hidden = true;
  pick.hidden = false;
  if (!socket.connected) setPill('wait', 'Reconnecting');
  else $('#pill').hidden = true;
  renderLobby();
}

function renderLobby() {
  let before = null;
  for (const o of [...st.lobby].reverse()) {
    let li = items.get(o.id);
    if (o.taken) {
      if (li && !li.classList.contains('gone')) {
        li.classList.add('gone');
        setTimeout(() => {
          if (li.classList.contains('gone')) li.remove();
        }, 320);
      }
      continue;
    }
    if (!li || li.classList.contains('gone')) {
      li?.remove();
      li = makeItem(o);
      items.set(o.id, li);
    }
    if (li.nextSibling !== before || li.parentNode !== list) list.insertBefore(li, before);
    before = li;
  }
  // Everything taken: say so, show who plays, and stay ready for a seat that comes free.
  const full = st.lobby.length > 0 && st.lobby.every((o) => o.taken);
  $('#all-taken').hidden = !full;
  $('#pick-title').hidden = full;
  list.hidden = full;
  if (full) {
    $('#full-title').textContent = `All ${st.lobby.length} municipalities are taken`;
    $('#full-chips').replaceChildren(
      ...st.lobby.map((o) => {
        const chip = document.createElement('span');
        chip.className = 'in';
        chip.textContent = o.name;
        return chip;
      }),
    );
  }
}

function makeItem(o) {
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'org';
  const name = document.createElement('span');
  name.className = 'org-name';
  name.textContent = o.name;
  b.append(name);
  if (o.confidential) {
    b.insertAdjacentHTML(
      'beforeend',
      '<svg class="org-shield" width="18" height="18" aria-label="Confidential node"><use href="#i-shield"/></svg>',
    );
  }
  const gpus = document.createElement('span');
  gpus.className = 'org-gpus';
  gpus.textContent = `${o.gpus} GPUs`;
  const chev = document.createElement('span');
  chev.className = 'org-chev';
  b.append(gpus, chev);
  b.addEventListener('click', () => claim(o));
  li.append(b);
  return li;
}

function claim(o) {
  if (st.claiming) return;
  st.claiming = true;
  for (const b of list.querySelectorAll('button')) b.disabled = true;
  socket.timeout(5000).emit('claim', { orgId: o.id }, (err, res) => {
    st.claiming = false;
    for (const b of list.querySelectorAll('button')) b.disabled = false;
    if (!err && res?.ok) {
      storage.set('hydra.org', o.id);
      $('#pick-note').textContent = '';
      enter(res.view);
      return;
    }
    $('#pick-note').textContent = err ? 'No connection. Try again.' : `${o.name} was just taken. Pick another one.`;
  });
}

// ---- your tower: the same blocks as on the big screen ---------------------------------------
// Three by three GPUs a floor, drawn in isometric view at one fixed scale, so a town with 80
// GPUs has a tall tower and one with 10 a small one. Own requests light up in the load colour,
// other organisations' requests in blue.

const SVGNS = 'http://www.w3.org/2000/svg';
const ISO = { e: 16, c: Math.cos(Math.PI / 6), s: 0.5, maxFloors: 9, per: 9 };
const FACES = {
  idle: ['#ffffff', '#eef2f7', '#e0e6ee'],
  low: ['#57c287', '#1fa05a', '#18804a'],
  medium: ['#ffd24d', '#f2b100', '#cf9600'],
  high: ['#f07a7c', '#e5383b', '#bf2a2d'],
  guest: ['#79a3ee', '#3674e1', '#2a5fc4'],
  down: ['#d5dae2', '#b9c0cb', '#a3abb8'],
};
FACES.scan = ['#e6effd', '#c7daf8', '#adc6f2'];

// One tower in one <svg>: build it for a number of GPUs, then colour each block.
function makeTower(svg) {
  const t = { svg, gpus: 0, cubes: [] };
  t.build = (gpus) => {
    svg.replaceChildren();
    t.gpus = gpus;
    const { e, c, s, maxFloors, per } = ISO;
    const P = (x, y, z) => `${((x - z) * c * e).toFixed(2)},${((x + z) * s * e - y * e).toFixed(2)}`;
    // Each floor fills from its front corner, so lit blocks are the ones you see.
    const SLOTS = [[2, 2], [1, 2], [2, 1], [0, 2], [1, 1], [2, 0], [0, 1], [1, 0], [0, 0]];
    const list = [];
    for (let k = 0; k < gpus; k += 1) {
      const [x, z] = SLOTS[k % per];
      list.push({ k, x, y: Math.floor(k / per), z });
    }
    // Back to front, bottom to top, so nearer blocks cover farther ones.
    const order = [...list].sort((q, r) => q.x + q.y + q.z - (r.x + r.y + r.z) || q.y - r.y);
    const byK = new Map();
    order.forEach((q, i) => {
      const g = document.createElementNS(SVGNS, 'g');
      const { x, y, z } = q;
      const top = document.createElementNS(SVGNS, 'polygon');
      top.setAttribute('points', [P(x, y + 1, z), P(x + 1, y + 1, z), P(x + 1, y + 1, z + 1), P(x, y + 1, z + 1)].join(' '));
      const left = document.createElementNS(SVGNS, 'polygon');
      left.setAttribute('points', [P(x, y, z + 1), P(x + 1, y, z + 1), P(x + 1, y + 1, z + 1), P(x, y + 1, z + 1)].join(' '));
      const right = document.createElementNS(SVGNS, 'polygon');
      right.setAttribute('points', [P(x + 1, y, z), P(x + 1, y, z + 1), P(x + 1, y + 1, z + 1), P(x + 1, y + 1, z)].join(' '));
      g.append(left, right, top);
      g.style.setProperty('--d', `${y * 85 + (i % per) * 12}ms`);
      svg.append(g);
      byK.set(q.k, { g, faces: [top, left, right], kind: '', floor: y });
    });
    t.cubes = list.map((q) => byK.get(q.k));
    t.cubes.forEach((_, i) => t.set(i, 'idle'));
    // A fixed frame: the tallest town fills it, smaller towns stand lower.
    const w = 3 * c * e + 2;
    svg.setAttribute('viewBox', `${(-w).toFixed(1)} ${(-maxFloors * e - 2).toFixed(1)} ${(2 * w).toFixed(1)} ${(3 * e + maxFloors * e + 4).toFixed(1)}`);
  };
  t.set = (i, kind) => {
    const cube = t.cubes[i];
    if (!cube || cube.kind === kind) return;
    cube.kind = kind;
    cube.g.dataset.kind = kind;
    FACES[kind].forEach((fill, f) => cube.faces[f].setAttribute('fill', fill));
  };
  t.fill = (n, kind) => t.cubes.forEach((_, i) => t.set(i, i < n ? kind : 'idle'));
  t.floors = () => (t.gpus ? Math.ceil(t.gpus / ISO.per) : 0);
  return t;
}

const tower = makeTower($('#tower'));
const obTower = makeTower($('#ob-tower'));

function paintTower(v) {
  if (tower.gpus !== v.gpus) tower.build(v.gpus);
  const per = v.slots / v.gpus;
  const lit = v.down ? 0 : Math.min(v.gpus, Math.ceil(v.used / per));
  const own = v.down ? 0 : Math.min(lit, Math.ceil(v.local / per));
  const level = FACES[v.level] ? v.level : 'low';
  tower.cubes.forEach((_, i) => tower.set(i, v.down ? 'down' : i < own ? level : i < lit ? 'guest' : 'idle'));
}

// ---- onboarding: you just bought GPUs, now what? --------------------------------------------
// A short play before the lobby. Doing it yourself is the wrong answer (with a wink); joining
// Hydra sets everything up in a few seconds (the hardware analysed, the model that fits it
// installed and tuned) and hands out an endpoint with API keys. The big screen raises this
// town's tower the moment it is connected.

const onboard = $('#onboard');
const MODELS = [
  { id: 'gemma', name: 'Gemma 4 31B' },
  { id: 'mistral-small', name: 'Mistral Small 4' },
  { id: 'mistral-medium', name: 'Mistral Medium 3.5' },
];
const NOPE = [
  ['Wrong choice.', 'Choose the other one.'],
  ['Still the wrong one.', 'That is a year of work, and a team nobody can hire.'],
  ['The blue one.', 'Trust us.'],
];
const ob = { view: null, nope: 0, timers: [], keys: 0, step: '' };

function obLater(fn, ms) {
  ob.timers.push(setTimeout(fn, ms));
}

function obClear() {
  for (const t of ob.timers) clearTimeout(t);
  ob.timers = [];
}

function obStep(step, kicker, title) {
  ob.step = step;
  onboard.dataset.step = step;
  $('#ob-k').textContent = kicker;
  $('#ob-title').textContent = title;
  for (const el of onboard.querySelectorAll('.ob-step')) {
    const on = el.dataset.for === step;
    el.hidden = !on;
    if (on) {
      el.classList.remove('in');
      void el.offsetWidth;
      el.classList.add('in');
    }
  }
  window.scrollTo(0, 0);
}

function showOnboarding(view) {
  obClear();
  st.screen = 'onboard';
  st.view = view;
  ob.view = view;
  ob.nope = 0;
  ob.keys = 0;
  pick.hidden = true;
  play.hidden = true;
  onboard.hidden = false;
  setPill('wait', 'Setting up');
  $('#ob-verdict').replaceChildren();
  $('#ob-diy').classList.remove('nope', 'shake');
  $('#ob-hydra').classList.remove('nudge');
  $('#ob-keys').replaceChildren();
    $('#ob-install').replaceChildren();
  obTower.build(view.gpus);
  onboard.classList.remove('drop');
  void onboard.offsetWidth;
  onboard.classList.add('drop');
  obStep('choose', view.name, `You just bought ${fmt(view.gpus)} GPUs.`);
  obSkip();
}

// Offer a way out once the presenter has started the game.
function obSkip() {
  $('#ob-skip').hidden = !st.view?.started || ob.step === 'endpoint';
}

$('#ob-diy').addEventListener('click', () => {
  const [title, line] = NOPE[Math.min(ob.nope, NOPE.length - 1)];
  ob.nope += 1;
  const b = document.createElement('b');
  b.textContent = title;
  $('#ob-verdict').replaceChildren(b, document.createTextNode(` ${line}`));
  const card = $('#ob-diy');
  card.classList.remove('shake');
  void card.offsetWidth;
  card.classList.add('shake', 'nope');
  const go = $('#ob-hydra');
  go.classList.remove('nudge');
  void go.offsetWidth;
  go.classList.add('nudge');
  navigator.vibrate?.([40, 60, 40]);
});

$('#ob-hydra').addEventListener('click', () => obSetup());

// Hydra picks the model that fits the GPUs: no choice to make, so joining takes seconds.
function bestModel(gpus) {
  const id = gpus <= 20 ? 'mistral-small' : gpus >= 60 ? 'mistral-medium' : 'gemma';
  return MODELS.find((m) => m.id === id);
}

function obSetup() {
  const v = ob.view;
  const m = bestModel(v.gpus);
  storage.set('hydra.model', m.name);
  obStep('install', v.name, 'Setting up');
  $('#ob-pick').textContent = `${m.name} fits your ${fmt(v.gpus)} GPUs best.`;
  const steps = [
    [`Analysing your hardware: ${fmt(v.gpus)} GPUs`, 900],
    [`Installing ${m.name}`, 1200],
    ['Optimising for concurrency', 1000],
    ['Optimising for speed', 900],
    ['Connecting to the Hydra mesh', 800],
  ];
  const ul = $('#ob-install');
  ul.replaceChildren();
  const total = steps.reduce((a, x) => a + x[1], 0);
  let at = 0;
  for (const [text, ms] of steps) {
    const start = at;
    obLater(() => {
      const li = document.createElement('li');
      const tick = document.createElement('span');
      tick.className = 'ob-tick';
      const label = document.createElement('span');
      label.className = 'ob-label';
      label.textContent = text;
      const bar = document.createElement('span');
      bar.className = 'ob-bar';
      const fill = document.createElement('span');
      fill.style.transitionDuration = `${ms}ms`;
      bar.append(fill);
      li.append(tick, label, bar);
      ul.append(li);
      void fill.offsetWidth;
      fill.style.width = '100%';
      obLater(() => li.classList.add('done'), ms);
    }, start);
    // The tower lights up as the work goes on.
    for (let q = 1; q <= 4; q += 1) {
      obLater(() => obTower.fill(Math.round((v.gpus * (start + (ms * q) / 4)) / total), 'scan'), start + (ms * q) / 4);
    }
    at += ms;
  }
  obLater(() => {
    storage.set(`hydra.onboarded.${v.id}`, '1');
    socket.emit('onboarded', () => {});
    $('#ob-title').textContent = 'Done.';
    setPill('on', 'Connected');
    obTower.fill(v.gpus, 'guest');
    navigator.vibrate?.([20, 40, 60]);
  }, at + 150);
  obLater(obEndpoint, at + 1100);
}

function obEndpoint() {
  const v = ob.view;
  obStep('endpoint', v.name, 'Your AI is live.');
  obTower.fill(v.gpus, 'scan');
  $('#ob-url').textContent = `https://hydra.internal/${v.id}/v1`;
  if (!ob.keys) obNewKey();
  obSkip();
}

function randomKey(n) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => abc[b % abc.length]).join('');
}

function obNewKey() {
  ob.keys += 1;
  const key = `hyd-${(ob.view?.id ?? 'org').slice(0, 4)}-${randomKey(28)}`;
  const li = document.createElement('li');
  const name = document.createElement('span');
  name.className = 'ob-key-n';
  name.textContent = `Key ${ob.keys}`;
  const code = document.createElement('code');
  code.textContent = `${key.slice(0, 13)}…${key.slice(-4)}`;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'ob-copy';
  copy.textContent = 'Copy';
  copy.addEventListener('click', () => copyText(key, copy));
  li.append(name, code, copy);
  $('#ob-keys').append(li);
}

function copyText(text, btn) {
  const done = () => {
    btn.textContent = 'Copied';
    btn.classList.add('ok');
    setTimeout(() => {
      btn.textContent = 'Copy';
      btn.classList.remove('ok');
    }, 1400);
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, done);
  else done();
}

$('#ob-copy-url').addEventListener('click', (e) => copyText($('#ob-url').textContent, e.currentTarget));
$('#ob-new-key').addEventListener('click', () => {
  obNewKey();
  navigator.vibrate?.(10);
});

function obFinish() {
  obClear();
  const v = ob.view ?? st.view;
  if (v) storage.set(`hydra.onboarded.${v.id}`, '1');
  socket.emit('onboarded', () => {});
  onboard.hidden = true;
  showPlay(st.view);
}

$('#ob-done').addEventListener('click', obFinish);
$('#ob-skip').addEventListener('click', obFinish);

// After the pick, or when a phone comes back: onboard once per municipality, then play.
function enter(view) {
  if (st.screen === 'onboard' && ob.view?.id === view.id) {
    st.view = view;
    ob.view = view;
    obSkip();
    return;
  }
  if (view.ready || storage.get(`hydra.onboarded.${view.id}`) === '1') {
    if (!view.ready) socket.emit('onboarded', () => {});
    showPlay(view);
    return;
  }
  showOnboarding(view);
}

// ---- play --------------------------------------------------------------------------------

function showPlay(view) {
  st.screen = 'play';
  pick.hidden = true;
  onboard.hidden = true;
  play.hidden = false;
  setNote([]);
  renderPlay(view);
  window.scrollTo(0, 0);
}

function renderPlay(v) {
  if (!v) return;
  st.view = v;
  st.offset = v.t - Date.now();

  $('#org-name').textContent = v.name;
  $('#org-gpus').textContent = `${fmt(v.gpus)} GPUs`;
  const model = storage.get('hydra.model');
  $('#org-model').hidden = !model;
  $('#org-model').textContent = model ?? '';
  $('#org-conf').hidden = !v.confidential;

  play.dataset.level = v.level;
  play.dataset.down = v.down ? '1' : '0';
  paintTower(v);
  $('#busy').textContent = fmt(v.down ? 0 : v.used);
  $('#cap').textContent = fmt(v.slots);
  $('#load-text').textContent = LEVEL_TEXT[v.level] ?? '';
  $('#guests').textContent = v.guests > 0 ? `${fmt(v.guests)} running for others` : '';

  $('#n-proc').textContent = fmt(v.local + v.atHub + v.away);
  $('#hub-row').hidden = !v.hasHub;
  $('#hub-row').classList.toggle('down', v.hubDown);
  $('#n-hub').textContent = v.hubDown ? (v.waiting ? `${fmt(v.waiting)} waiting` : 'Down') : fmt(v.atHub);
  $('#n-mesh').textContent = fmt(v.away);
  $('#n-ref').textContent = fmt(v.refused);
  $('#ref-row').classList.toggle('has', v.refused > 0);

  if (v.started) setPill(v.meshOn ? 'on' : 'off', v.meshOn ? 'Mesh on' : 'Mesh off');
  else setPill('wait', 'Lobby');
  renderLobbyWait(v);

  const banner = $('#down-banner');
  banner.hidden = !v.down;
  banner.textContent = v.meshOn
    ? 'Your GPUs are offline. Hydra runs your requests on the mesh.'
    : 'Your GPUs are offline and the mesh is off. You have no AI.';

  renderControls();
}

// Before the presenter starts: wait, and watch the room fill up.
function renderLobbyWait(v) {
  const waiting = !v.started;
  $('#wait-start').hidden = !waiting;
  const controls = $('#controls');
  if (waiting) {
    controls.hidden = true;
    const chips = $('#ws-chips');
    const joined = new Set(v.joinedIds ?? []);
    chips.replaceChildren(
      ...st.lobby.map((o) => {
        const c = document.createElement('span');
        c.textContent = o.id === v.id ? `${o.name} (you)` : o.name;
        c.classList.toggle('in', joined.has(o.id));
        c.classList.toggle('you', o.id === v.id);
        return c;
      }),
    );
    $('#ws-joined').textContent = String(v.joined);
    $('#ws-total').textContent = String(v.total);
  } else if (controls.hidden) {
    controls.hidden = false;
    controls.classList.remove('enter');
    void controls.offsetWidth;
    controls.classList.add('enter');
    if (st.wasWaiting) navigator.vibrate?.([30, 50, 30]);
  }
  st.wasWaiting = waiting;
}

// Server time now, from our clock and the offset of the last state.
const serverNow = () => Date.now() + st.offset;

// The two buttons: taps left (refilling), and the burst (recharging).
function renderControls() {
  const v = st.view;
  if (!v || st.screen !== 'play' || !v.play) return;
  const p = v.play;
  const key = st.conf ? 'confidential' : 'open';
  const full = v.free[key] <= 0;
  const now = serverNow();

  // Taps left, the next one filling up.
  const pips = $('#tap-pips');
  while (pips.children.length < p.maxTokens) pips.append(document.createElement('span'));
  const fill = p.nextTokenAt ? Math.min(1, Math.max(0, 1 - (p.nextTokenAt - now) / p.tapRefillMs)) : 0;
  [...pips.children].forEach((pip, i) => {
    pip.style.setProperty('--p', i < p.tokens ? '1' : i === p.tokens ? String(fill * 0.999) : '0');
  });
  $('#tap-size').textContent = `+${p.tapSize}`;
  $('#tap-left').textContent = `${p.tokens} of ${p.maxTokens} taps left`;
  tapBtn.disabled = full;
  tapBtn.classList.toggle('empty', p.tokens <= 0);

  // The burst recharges.
  $('#burst-size').textContent = `+${p.burstSize}`;
  const wait = p.burstReadyAt ? Math.max(0, p.burstReadyAt - now) : 0;
  const ready = wait <= 0 && !full;
  if (ready && burstBtn.disabled) {
    burstBtn.classList.remove('ready');
    void burstBtn.offsetWidth;
    burstBtn.classList.add('ready');
    if (st.burstSeen) navigator.vibrate?.(25);
  }
  st.burstSeen = true;
  burstBtn.disabled = !ready;
  $('#burst-fill').style.transform = `scaleX(${wait > 0 ? Math.min(1, Math.max(0, 1 - wait / p.burstLockMs)) : 1})`;
  $('#burst-wait').textContent = wait > 0 ? `ready in ${Math.ceil(wait / 1000)} s` : full ? '' : 'ready';

  // When every GPU you may use is busy, say when one frees up.
  if (Date.now() < st.noteUntil) return; // let the last result be read first
  if (full) {
    const at = v.nextFreeAt[key];
    const sec = at ? Math.max(1, Math.ceil((at - now) / 1000)) : null;
    setNote([sec ? `Every GPU you can use is busy. One frees up in ${sec} s.` : 'No GPU you can use is available.'], 'wait');
  } else if (st.noteKind === 'wait' || (st.noteKind === 'result' && Date.now() > st.noteUntil + 4000)) {
    setNote([]);
  }
}
setInterval(renderControls, 100);

function showResult(r) {
  const onMesh = r.mesh.reduce((s, x) => s + x.n, 0);
  const atHub = (r.hub ?? []).reduce((s, x) => s + x.n, 0);
  const parts = [`${r.kind === 'burst' ? 'Burst' : 'Sent'} ${fmt(r.sent)}: `];
  const bits = [];
  if (r.local) bits.push(`${fmt(r.local)} on your GPUs`);
  if (atHub) bits.push(`${fmt(atHub)} to the data centre`);
  if (onMesh) bits.push(`${fmt(onMesh)} on the mesh`);
  bits.forEach((b, i) => parts.push(i ? `, ${b}` : b));
  if (r.refused) parts.push(bits.length ? ', ' : '', { cls: 'refused', text: `${fmt(r.refused)} refused` });
  parts.push('.');
  setNote(parts, 'result');
  st.noteUntil = Date.now() + 2600;
}

function send(kind, btn) {
  const p = st.view?.play;
  if (!p) return;
  if (kind === 'tap' && p.tokens <= 0) {
    // Out of taps: say so with the pips, send nothing.
    const pips = $('#tap-pips');
    pips.classList.remove('shake');
    void pips.offsetWidth;
    pips.classList.add('shake');
    navigator.vibrate?.(8);
    return;
  }
  navigator.vibrate?.(kind === 'burst' ? [30, 40, 60] : 12);
  burst(btn, kind === 'burst' ? 22 : 9);
  // Show the cost at once; the server's next state confirms it.
  if (kind === 'tap') {
    if (p.tokens === p.maxTokens) p.nextTokenAt = serverNow() + p.tapRefillMs;
    p.tokens -= 1;
  } else {
    p.burstReadyAt = serverNow() + p.burstLockMs;
  }
  renderControls();
  socket.timeout(5000).emit('send', { kind, confidential: st.conf }, (err, res) => {
    if (err) return setNote(['No connection. Try again.'], 'wait');
    if (res?.ok) return showResult(res.result);
    if (res?.play && st.view) st.view.play = { ...st.view.play, ...res.play };
    if (res?.reason === 'no-organisation' || res?.reason === 'not-started') hello();
    renderControls();
    return undefined;
  });
}

tapBtn.addEventListener('click', () => {
  if (!tapBtn.disabled) send('tap', tapBtn);
});
burstBtn.addEventListener('click', () => {
  if (!burstBtn.disabled) send('burst', burstBtn);
});

for (const b of segButtons) {
  b.addEventListener('click', () => {
    st.conf = b.dataset.conf === '1';
    for (const x of segButtons) x.setAttribute('aria-checked', String(x === b));
    play.dataset.conf = st.conf ? '1' : '0';
    $('#hint').textContent = st.conf
      ? 'Only your own GPUs and confidential nodes may run it.'
      : 'Any GPU on the mesh may run it.';
    st.noteUntil = 0;
    renderControls();
  });
}

$('#leave').addEventListener('click', () => {
  const name = st.view?.name ?? 'this municipality';
  if (!window.confirm(`Leave ${name}? Someone else can take it.`)) return;
  socket.emit('release', (res) => {
    storage.set('hydra.org', null);
    if (res?.lobby) st.lobby = res.lobby;
    showPick();
  });
});

// ---- connection --------------------------------------------------------------------------

const socket = io({ reconnectionDelay: 500, reconnectionDelayMax: 3000 });

function hello() {
  socket.emit('hello', { token }, (res) => {
    if (!res?.ok) return;
    st.lobby = res.lobby;
    if (res.org) {
      storage.set('hydra.org', res.org);
      enter(res.view);
    } else {
      // The server holds no municipality for this phone (a reset while it slept): start fresh.
      forget();
      showPick();
    }
  });
}

socket.on('connect', hello);
socket.on('disconnect', () => setPill('wait', 'Reconnecting'));
socket.on('lobby', (lobby) => {
  st.lobby = lobby;
  if (st.screen === 'pick') renderLobby();
});
socket.on('state', (v) => {
  if (st.screen === 'play') renderPlay(v);
  else if (st.screen === 'onboard' && ob.view?.id === v.id) {
    st.view = v;
    ob.view = v;
    obSkip();
  }
});
socket.on('released', () => {
  forget();
  showPick();
});
// The presenter went back to the lobby: everyone picks again.
socket.on('reset', () => {
  forget();
  if (st.screen !== 'pick') showPick();
});

// ---- admin view (laptop only; the button is hidden on phones) ------------------------------

const dialog = $('#admin-dialog');
// A computer: the same test as the CSS that shows the Admin button. A phone never gets the
// password question, not even through an /admin link; it simply picks a municipality.
const COMPUTER = window.matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)');

function openAdmin() {
  if (!COMPUTER.matches) return;
  $('#admin-wrong').hidden = true;
  $('#admin-pass').value = '';
  dialog.showModal();
  $('#admin-pass').focus();
}

$('#admin-open').addEventListener('click', openAdmin);
$('#admin-cancel').addEventListener('click', () => dialog.close());

$('#admin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const go = $('#admin-go');
  go.disabled = true;
  try {
    const res = await fetch('/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: $('#admin-pass').value }),
    });
    if (res.ok) {
      // The presenter's laptop is not one of the ten: let go of any municipality it picked.
      forget();
      socket.timeout(1500).emit('release', () => window.location.assign('/admin'));
      return;
    }
    $('#admin-wrong').hidden = false;
    dialog.classList.remove('shake');
    void dialog.offsetWidth;
    dialog.classList.add('shake');
    $('#admin-pass').select();
  } catch {
    $('#admin-wrong').textContent = 'No connection. Try again.';
    $('#admin-wrong').hidden = false;
  } finally {
    go.disabled = false;
  }
});

if (new URLSearchParams(window.location.search).has('admin')) {
  window.history.replaceState(null, '', '/');
  openAdmin();
}

// ---- small moments ------------------------------------------------------------------------------

// Your requests leave the button.
function burst(btn, n = 9) {
  const r = btn.getBoundingClientRect();
  for (let i = 0; i < n; i += 1) {
    const s = document.createElement('span');
    s.className = st.conf ? 'spark conf' : btn === burstBtn ? 'spark hot' : 'spark';
    s.style.left = `${r.left + r.width / 2 + (Math.random() - 0.5) * r.width * 0.5}px`;
    s.style.top = `${r.top + r.height / 2}px`;
    s.style.setProperty('--dx', `${(Math.random() - 0.5) * 120}px`);
    s.style.setProperty('--dy', `${-70 - Math.random() * 110}px`);
    s.addEventListener('animationend', () => s.remove());
    document.body.append(s);
  }
}

// The missile: every phone in the room buzzes.
let alertTimer = 0;
socket.on('alert', (a) => {
  if (a?.kind !== 'attack') return;
  $('#alert-text').textContent = `The ${(a.name ?? 'central data centre').toLowerCase()} is down`;
  const box = $('#alert');
  box.hidden = false;
  navigator.vibrate?.([220, 90, 220, 90, 420]);
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => {
    box.hidden = true;
  }, 6000);
});
