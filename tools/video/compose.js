// The LinkedIn video, one frame at a time. render.mjs calls setup(config) once, then
// renderAt(t) for every frame and takes a screenshot. Nothing here runs on a clock of its own:
// every position, fade and source frame is a function of t, so a frame renders the same way
// every time.
//
// Three recorded takes feed it (they may be the same take): `onboard` gives the phone's
// onboarding, `play` the phone while it sends, `board` the big screen. Times inside a take are
// seconds since its start; the script places them relative to the take's own events (pick,
// diy, join, ...), so a new recording drops in without new numbers.
//
// The pace is deliberately calm: one thing changes at a time. A caption changes, then the
// camera moves, then it holds; busy footage plays slower than real time (the source has 60
// frames a second, so half speed is still smooth).
'use strict';

(() => {
  const W = 1080;
  const H = 1350;
  const BG = '#dce3ed';
  const BG0 = 'rgba(220, 227, 237, 0)';
  const SRC_W = 1920;
  const SRC_H = 1080;
  const END_CARD = 6; // seconds the end card holds

  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high'; // big frames shrink a lot: filter them well

  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, x) => a + (b - a) * x;
  const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
  const easeOut = (x) => 1 - (1 - x) ** 3;
  const easeIn = (x) => x ** 3;
  // 0 before a, up to 1 at b, 1 until c, down to 0 at d.
  const win = (t, a, b, c, d) => (t <= a || t >= d ? 0 : t < b ? (t - a) / (b - a) : t <= c ? 1 : (d - t) / (d - c));

  // ---- images ----------------------------------------------------------------------------------
  const cache = new Map();
  function load(url) {
    let p = cache.get(url);
    if (!p) {
      const img = new Image();
      img.src = url;
      p = img.decode().then(() => img);
      cache.set(url, p);
      if (cache.size > 40) cache.delete(cache.keys().next().value);
    }
    return p;
  }
  // The last frame painted at or before s: a phone repaints only when something changes, so a
  // later frame would show a change too early.
  function frameAt(list, s) {
    if (s <= list[0].t) return list[0];
    let lo = 0;
    let hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (list[mid].t <= s) lo = mid;
      else hi = mid - 1;
    }
    return list[lo];
  }

  // ---- the timeline ------------------------------------------------------------------------------
  let TK; // takes by key: { url, board, phone, events, ev }
  let TL; // the timeline, built from the takes' events

  // Segments [compFrom, compTo, take, srcFrom, srcTo] laid end to end from `start`. A duration
  // of null plays the source at real speed; srcFrom === srcTo holds one frame.
  function seq(start, items) {
    let t = start;
    return items.map(([d, take, a, b]) => {
      const g = [t, t + (d ?? b - a), take, a, b];
      t = g[1];
      return g;
    });
  }
  const srcIn = (g, t) => g[3] + ((t - g[0]) * (g[4] - g[3])) / (g[1] - g[0]);
  function segAt(segs, t) {
    const g = segs.find((x) => t >= x[0] && t < x[1]) ?? (t < segs[0][0] ? segs[0] : segs.at(-1));
    return { take: g[2], s: srcIn(g, clamp(t, g[0], g[1])) };
  }
  // When a source moment plays in the video (for taps): the first moving segment that holds it.
  function compOf(segs, take, s) {
    for (const g of segs) {
      if (g[2] !== take || g[4] === g[3]) continue;
      if (s >= g[3] && s < g[4]) return lerp(g[0], g[1], (s - g[3]) / (g[4] - g[3]));
    }
    return null;
  }
  function camAt(keys, t) {
    if (t <= keys[0][0]) return keys[0].slice(1);
    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i];
      const b = keys[i + 1];
      if (t <= b[0]) {
        const x = easeInOut((t - a[0]) / (b[0] - a[0]));
        return [lerp(a[1], b[1], x), lerp(a[2], b[2], x), lerp(a[3], b[3], x)];
      }
    }
    return keys.at(-1).slice(1);
  }

  function build() {
    const O = TK.onboard.ev;
    const P = TK.play.ev;
    const B = TK.board.ev; // the phone session: the mesh goes on, then the missile
    const U = TK.outage.ev; // today's setup: the mesh stays off, then the missile
    const FLY = 2.0; // from the missile button to the impact

    // ---- acts 1 and 2 on the big screen: today, then the same country with Hydra
    const u = U.sendStart.t;
    const um = U.missile.t;
    const st = B.sendStart.t;
    const m = B.missile.t;
    const boardSegs = seq(0, [
      [4.6, 'outage', u + 0.2, u + 3.0], // a1 every organisation runs its own GPUs
      [4.6, 'outage', u + 3.0, u + 5.8], // a2 full: the work goes to the data centre
      [4.5, 'outage', um - 1.4, um + FLY], // a3 the missile
      [2.5, 'outage', um + FLY, um + FLY + 1.25], // a4 the impact, at half speed
      [5.5, 'outage', um + FLY + 1.25, um + FLY + 5.1], // a5 its work is lost, new work refused
      // Straight to the same loss with Hydra: the data centre is still gone, the mesh carries
      // its work (no second strike, no data centre coming back).
      [4.4, 'board', m + FLY + 2.5, m + FLY + 4.6], // s1 with Hydra: one mesh
      [4.0, 'board', m + FLY + 4.6, m + FLY + 6.6], // s2 the work runs on idle GPUs
      [4.4, 'board', m + FLY + 6.6, m + FLY + 8.8], // s3 nothing is lost (fades out at the end)
    ]);
    const [a1, a2, a3, a4, a5, s1, s2, s3] = boardSegs.map((g) => g[0]);
    const ACT2_END = boardSegs.at(-1)[1];
    const meshAt = s1 + 0.05; // the switch flips while the screen dips between the two takes

    // ---- act 3, the hard part: one tile for every government organisation, then one of them
    const c1 = ACT2_END + 0.1;
    const c2 = c1 + 4.1;
    const c3 = c2 + 4.2;
    const PS = c3 + 4.1;
    const grid = { from: ACT2_END - 0.3, blue: c3 + 0.4, zoom: [c3 + 0.8, PS + 0.2], out: [PS - 0.5, PS + 0.3] };

    // ---- act 4, what Hydra does: that organisation's phone, from the moment it owns 80 GPUs to
    // its endpoint (the confidential flag ringed at the end)
    const bought = O.pick.t + 0.45;
    const phoneSegs = seq(PS, [
      [0.8, 'onboard', bought, bought], // 0 slides in
      [null, 'onboard', bought, O.diy.t - 0.05], // 1 you just bought 80 GPUs
      [0.8, 'onboard', O.diy.t - 0.05, O.diy.t - 0.05], // 2 both choices, still
      [null, 'onboard', O.diy.t - 0.05, O.join.t - 0.12], // 3 do it yourself: wrong choice
      [0.7, 'onboard', O.join.t - 0.12, O.join.t - 0.12], // 4 time to read it
      [null, 'onboard', O.join.t - 0.12, O.join.t + 0.08], // 5 join Hydra
      [5.45, 'onboard', O.join.t + 0.08, O.endpoint.t + 0.04], // 6 the set-up, a touch faster
      [null, 'onboard', O.endpoint.t + 0.04, O.endpoint.t + 2.84], // 7 the endpoint and keys
      [4.9, 'onboard', O.endpoint.t + 2.84, O.endpoint.t + 2.84], // 8 still: the confidential flag; leaves in its last 0.7 s
    ]);
    const ph = phoneSegs.map((g) => g[0]);
    const PHONE_END = phoneSegs.at(-1)[1];

    const taps = [];
    for (const e of TK.onboard.events) {
      if (!['diy', 'join'].includes(e.name) || e.x == null) continue;
      const c = compOf(phoneSegs, 'onboard', e.t);
      if (c != null) taps.push({ c, x: e.x, y: e.y });
    }

    // The endpoint card's confidential rows, in phone pixels (measured on the recording).
    const FLAG_ROWS = { x: 50, y: 732, w: 610, h: 104 };
    // The map with the counters beside it; the buttons at the top right stay out of it.
    const MAP = [755, 540, 0.74];
    const MED = [930, 540, 1.15]; // the full towers and the data centre
    const DC = [1140, 470, 1.05]; // the data centre and the towns around it
    // The big screen's counters, in its own pixels (generous: the column shifts a little when the
    // data centre reads Destroyed).
    const ON_MESH = { x: 46, y: 538, w: 166, h: 120 };
    const REFUSED = { x: 46, y: 650, w: 108, h: 122 };
    TL = {
      ACT2_END,
      PS,
      PHONE_END,
      DURATION: PHONE_END - 0.3 + END_CARD,
      boardSegs,
      grid,
      phoneSegs,
      meshAt,
      impacts: [a4],
      taps,
      boardCam: [
        [0, ...MAP],
        [a2 + 0.4, ...MAP],
        [a2 + 2.9, ...MED],
        [a3 + 0.4, ...MED],
        [a3 + 2.9, ...DC],
        [a5 + 0.2, ...DC],
        [a5 + 2.8, ...MAP],
        [s1, ...MAP],
        [ACT2_END, 755, 545, 0.75],
      ],
      caps: [
        [0, a2 - 0.1, 'Today, every government organisation runs its own GPUs.'],
        [a2, a3 - 0.1, 'When they are full, the work goes to one central data centre.'],
        [a3, a4 + 0.8, 'But what if the data centre goes down?'],
        [a4 + 0.9, s1 - 0.3, 'Its work is lost. New work has nowhere to go.'],
        [s1 + 0.2, s2 - 0.1, "With Hydra, every organisation's GPUs form one mesh."],
        [s2, s3 - 0.1, "The data centre's work runs on idle GPUs across the country."],
        [s3, ACT2_END - 0.9, 'Nothing is lost.'],
        [c1, c2 - 0.1, 'There are more than 600 government organisations.'],
        [c2, c3 - 0.1, 'Most see joining as a problem, not an opportunity.'],
        [c3, PS - 0.1, 'So we built a simulation that shows them the value.'],
        [PS + 0.1, ph[3] - 0.05, 'You just bought 80 GPUs. Now what?'],
        [ph[3], ph[6] - 0.05, 'Do it all yourself? Wrong choice.'],
        [ph[6], ph[7] - 0.1, 'Plug them into Hydra. It finds the best set-up for your hardware.'],
        [ph[7], ph[8] + 0.6, 'Your AI is live. Your own work runs on your GPUs first.'],
        [ph[8] + 0.7, PHONE_END - 0.75, 'Confidential work runs only on approved nodes.'],
      ],
      labels: [
        [0, s1 - 0.3, 'Today'],
        [s1 + 0.2, ACT2_END - 0.9, 'With Hydra'],
        [c1, PS - 0.1, 'The hard part'],
        [PS + 0.1, PHONE_END - 0.75, 'What Hydra does'],
      ],
      chip: [s1 - 0.6, s2 - 0.2],
      // A ring on the endpoint's confidential flag, in phone pixels (780 wide).
      phoneMark: { ...FLAG_ROWS, from: ph[8] + 1.0, to: PHONE_END - 0.8 },
      legend: [-1, ACT2_END - 0.8],
      // Where the soundtrack's moments fall (audio.mjs).
      cues: {
        a2,
        a3,
        impact1: a4,
        dip: s1,
        meshAt,
        s2,
        s3,
        act2End: ACT2_END,
        c1,
        c2,
        c3,
        gridFrom: grid.from,
        tileBlue: grid.blue,
        ps: PS,
        taps: taps.map((x) => x.c),
        setup: [ph[6], ph[7]],
        endpoint: ph[7],
        flag: ph[8] + 1.0,
        endCard: PHONE_END - 0.3,
      },
      // Outlines on the big screen's counters, one at a time.
      marks: [
        { ...REFUSED, from: a5 + 2.9, to: s1 - 0.5 }, // today: the work that was lost
        { ...ON_MESH, from: s2 + 0.2, to: s3 + 0.1 }, // with Hydra: the work that moved
        { ...REFUSED, from: s3 + 0.3, to: ACT2_END - 0.9 }, // and none lost
      ],
    };
  }

  // ---- DOM text ----------------------------------------------------------------------------------
  const capEls = [];
  const labelEls = [];
  function makeText() {
    const caps = document.getElementById('caps');
    const labels = document.getElementById('labels');
    for (const [, , text] of TL.caps) {
      const el = document.createElement('div');
      el.className = 'cap';
      el.textContent = text;
      caps.append(el);
      capEls.push(el);
    }
    for (const [, , text] of TL.labels) {
      const el = document.createElement('div');
      el.className = 'label';
      el.textContent = text;
      labels.append(el);
      labelEls.push(el);
    }
  }
  function show(el, op, y = 0, x = 0) {
    el.style.visibility = op > 0.001 ? 'visible' : 'hidden';
    el.style.opacity = String(clamp(op));
    el.style.transform = `translate(${x}px, ${y}px)`;
  }
  // In over half a second from just below, out over a third of a second; the very first one is
  // there from frame one (it is the thumbnail).
  function textState(t, a, b) {
    const fin = a <= 0 ? 1 : easeOut(clamp((t - a) / 0.5));
    const fout = easeOut(clamp((b - t) / 0.35));
    return { op: t < a || t > b ? 0 : Math.min(fin, fout), y: (1 - fin) * 12 - (1 - fout) * 6 };
  }

  // ---- drawing -----------------------------------------------------------------------------------
  const BOARD_AREA = { x: 0, y: 290, w: W, h: 870 };
  // Big-screen pixels that the video covers with the background: the header's logos (when cut
  // off) and its buttons (the video shows its own mesh switch).
  const LOGOS = { x: 40, y: 22, w: 528, h: 98 };
  const BUTTONS = { x: 1258, y: 16, w: 660, h: 106 };

  function boardXform(cam, area) {
    const [cx, cy, s] = cam;
    return { s, ox: area.x + area.w / 2 - cx * s, oy: area.y + area.h / 2 - cy * s };
  }

  // A layer is drawn whole at full strength on its own canvas, then faded as one: faded piece by
  // piece, whatever a cover hides would show through it.
  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const o = off.getContext('2d');
  o.imageSmoothingEnabled = true;
  o.imageSmoothingQuality = 'high';
  function layer(alpha, draw) {
    if (alpha <= 0) return;
    o.save();
    o.clearRect(0, 0, W, H);
    draw();
    o.restore();
    ctx.save();
    ctx.globalAlpha = clamp(alpha);
    ctx.drawImage(off, 0, 0);
    ctx.restore();
  }

  function drawBoard(layers, cam, area, alpha, covers, fadeTop, fadeBottom) {
    const { s, ox, oy } = boardXform(cam, area);
    layer(alpha, () => {
      o.beginPath();
      o.rect(area.x, area.y, area.w, area.h);
      o.clip();
      for (const [img, a] of layers) {
        o.globalAlpha = a;
        o.drawImage(img, ox, oy, SRC_W * s, SRC_H * s);
      }
      o.fillStyle = BG;
      for (const c of covers) {
        if (c.a === 0) continue;
        o.globalAlpha = c.a ?? 1;
        const f = 8 * s;
        o.filter = `blur(${(f / 2).toFixed(2)}px)`;
        o.fillRect(ox + c.x * s - f, oy + c.y * s - f, c.w * s + 2 * f, c.h * s + 2 * f);
      }
      o.filter = 'none';
      o.globalAlpha = 1;
      if (fadeTop) {
        const g = o.createLinearGradient(0, area.y, 0, area.y + fadeTop);
        g.addColorStop(0, BG);
        g.addColorStop(1, BG0);
        o.fillStyle = g;
        o.fillRect(area.x, area.y, area.w, fadeTop);
      }
      if (fadeBottom) {
        const g = o.createLinearGradient(0, area.y + area.h - fadeBottom, 0, area.y + area.h);
        g.addColorStop(0, BG0);
        g.addColorStop(1, BG);
        o.fillStyle = g;
        o.fillRect(area.x, area.y + area.h - fadeBottom, area.w, fadeBottom);
      }
    });
  }

  const K = 500 / 780; // phone frames are 780 wide (twice a 390-pixel phone)
  const BODY = { x: 276, y: 300, w: 528, h: 1112, r: 72 };
  const SCREEN = { x: 290, y: 314, w: 500, h: 1688 * K, r: 58 };
  function drawPhone(img, linkFix, alpha, dy, t) {
    layer(alpha, () => {
      o.translate(0, dy);
      o.shadowColor = 'rgba(15, 23, 42, 0.22)';
      o.shadowBlur = 64;
      o.shadowOffsetY = 28;
      o.fillStyle = '#111827';
      o.beginPath();
      o.roundRect(BODY.x, BODY.y, BODY.w, BODY.h, BODY.r);
      o.fill();
      o.shadowColor = 'transparent';
      o.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      o.lineWidth = 2;
      o.stroke();
      o.beginPath();
      o.roundRect(SCREEN.x, SCREEN.y, SCREEN.w, SCREEN.h, SCREEN.r);
      o.clip();
      o.drawImage(img, SCREEN.x, SCREEN.y, SCREEN.w, SCREEN.h);
      if (linkFix) {
        // The play take predates the wording fix: its "Switch municipality" link gets the fixed
        // link from the onboarding take, same place, same style.
        o.drawImage(linkFix, 150, 1520, 480, 80, SCREEN.x + 150 * K, SCREEN.y + 1520 * K, 480 * K, 80 * K);
      }
      const pm = TL.phoneMark;
      const pmOp = win(t, pm.from, pm.from + 0.4, pm.to - 0.3, pm.to);
      if (pmOp > 0) {
        o.save();
        o.globalAlpha = pmOp;
        o.strokeStyle = '#3674e1';
        o.lineWidth = 3;
        o.shadowColor = 'rgba(54, 116, 225, 0.35)';
        o.shadowBlur = 14;
        o.beginPath();
        o.roundRect(SCREEN.x + pm.x * K, SCREEN.y + pm.y * K, pm.w * K, pm.h * K, 18);
        o.stroke();
        o.restore();
      }
      for (const tp of TL.taps) {
        const age = t - tp.c;
        if (age < 0 || age > 0.55) continue;
        const a = age / 0.55;
        const x = SCREEN.x + tp.x * K;
        const y = SCREEN.y + tp.y * K;
        o.globalAlpha = 1 - a;
        o.beginPath();
        o.arc(x, y, 20 + 28 * easeOut(a), 0, Math.PI * 2);
        o.fillStyle = 'rgba(15, 23, 42, 0.18)';
        o.fill();
        o.strokeStyle = 'rgba(255, 255, 255, 0.95)';
        o.lineWidth = 3;
        o.stroke();
      }
    });
  }

  function drawMarks(t, cam) {
    const { s, ox, oy } = boardXform(cam, BOARD_AREA);
    for (const mk of TL.marks) {
      const op = win(t, mk.from, mk.from + 0.4, mk.to - 0.3, mk.to);
      if (op <= 0) continue;
      ctx.save();
      ctx.globalAlpha *= op;
      ctx.strokeStyle = '#3674e1';
      ctx.lineWidth = 3;
      ctx.shadowColor = 'rgba(54, 116, 225, 0.35)';
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.roundRect(ox + mk.x * s, oy + mk.y * s, mk.w * s, mk.h * s, 14);
      ctx.stroke();
      ctx.restore();
    }
  }

  // The big screen at t: { layers: [take, source time, strength], fade }. Where the story skips
  // ahead in one take, a short dissolve (the earlier frame at full strength, the later fading in
  // over it). Where the take changes (today, then with Hydra), the screen dips through the
  // background instead: the two takes' cameras differ, and a dissolve would show both at once.
  function boardSources(t) {
    const segs = TL.boardSegs;
    let i = segs.findIndex((x) => t >= x[0] && t < x[1]);
    if (i < 0) i = t < segs[0][0] ? 0 : segs.length - 1;
    const g = segs[i];
    const at = (x, k) => [x[2], srcIn(x, k), 1];
    const prev = segs[i - 1];
    const next = segs[i + 1];
    const DIP = 0.45;
    const D = 0.2;
    if (prev && prev[2] !== g[2] && t < g[0] + DIP) return { layers: [at(g, t)], fade: (t - g[0]) / DIP };
    if (next && next[2] !== g[2] && t > g[1] - DIP) return { layers: [at(g, t)], fade: (g[1] - t) / DIP };
    if (prev && Math.abs(prev[4] - g[3]) > 0.05 && t < g[0] + D) {
      return { layers: [at(prev, t), [g[2], srcIn(g, t), clamp((t - (g[0] - D)) / (2 * D))]], fade: 1 };
    }
    if (next && Math.abs(g[4] - next[3]) > 0.05 && t > g[1] - D) {
      return { layers: [at(g, t), [next[2], srcIn(next, t), clamp((t - (g[1] - D)) / (2 * D))]], fade: 1 };
    }
    return { layers: [[g[2], srcIn(g, clamp(t, g[0], g[1])), 1]], fade: 1 };
  }

  // ---- act 3: one tile for every government organisation ---------------------------------------
  // 26 x 24 = 624 tiles, white like an idle GPU on the big screen. They come in as a slow
  // diagonal wave; then one turns blue and the camera closes in on it, and its phone takes over.
  const GRID = { cols: 26, rows: 24, x0: 98, y0: 336, pitch: 34, size: 26, pick: [8, 9] };
  const GRID_AREA = { x: 0, y: 290, w: W, h: H - 290 };
  function drawGrid(t) {
    const G = TL.grid;
    const op = win(t, G.from, G.from + 0.5, G.out[0], G.out[1]);
    if (op <= 0) return;
    const [pc, pr] = GRID.pick;
    const half = GRID.size / 2;
    const px = GRID.x0 + pc * GRID.pitch + half;
    const py = GRID.y0 + pr * GRID.pitch + half;
    const z = easeInOut(clamp((t - G.zoom[0]) / (G.zoom[1] - G.zoom[0])));
    const scale = lerp(1, 2.6, z);
    const tx = lerp(px, 540, z);
    const ty = lerp(py, 790, z);
    const blue = easeInOut(clamp((t - G.blue) / 0.6));
    layer(op, () => {
      o.beginPath();
      o.rect(GRID_AREA.x, GRID_AREA.y, GRID_AREA.w, GRID_AREA.h);
      o.clip();
      for (let r = 0; r < GRID.rows; r++) {
        for (let c = 0; c < GRID.cols; c++) {
          const appear = easeOut(clamp((t - (G.from + 0.2 + (c + r) * 0.03)) / 0.45));
          if (appear <= 0) continue;
          const picked = c === pc && r === pr;
          const cx = tx + (GRID.x0 + c * GRID.pitch + half - px) * scale;
          const cy = ty + (GRID.y0 + r * GRID.pitch + half - py) * scale;
          const sz = GRID.size * scale * lerp(0.7, 1, appear);
          if (cx < -sz || cx > W + sz || cy < GRID_AREA.y - sz || cy > H + sz) continue;
          o.globalAlpha = appear * (picked ? 1 : lerp(1, 0.4, z));
          o.beginPath();
          o.roundRect(cx - sz / 2, cy - sz / 2, sz, sz, 6 * scale);
          if (picked && blue > 0) {
            o.save();
            o.shadowColor = `rgba(54, 116, 225, ${0.45 * blue})`;
            o.shadowBlur = 24 * scale;
            o.fillStyle = blue > 0.5 ? '#3674e1' : '#ffffff';
            o.fill();
            o.restore();
            if (blue < 1) {
              o.fillStyle = `rgba(54, 116, 225, ${blue})`;
              o.fill();
            }
          } else {
            o.fillStyle = '#ffffff';
            o.fill();
            o.strokeStyle = '#cfd7e3';
            o.lineWidth = 1.5;
            o.stroke();
          }
        }
      }
      o.globalAlpha = 1;
      const g = o.createLinearGradient(0, GRID_AREA.y, 0, GRID_AREA.y + 60);
      g.addColorStop(0, BG);
      g.addColorStop(1, BG0);
      o.fillStyle = g;
      o.fillRect(0, GRID_AREA.y, W, 60);
    });
  }

  // ---- one frame ---------------------------------------------------------------------------------
  async function renderAt(t) {
    const jobs = [];
    const need = (take, kind, s) => {
      const f = frameAt(TK[take][kind], s);
      const p = load(`${TK[take].url}/${kind}/${f.file}`);
      jobs.push(p);
      return p;
    };

    // What is on screen at t.
    const { ACT2_END, PS, PHONE_END } = TL;
    const bs = t < ACT2_END ? boardSources(t) : { layers: [], fade: 0 };
    const boardOp = (t >= ACT2_END ? 0 : 1 - clamp((t - (ACT2_END - 0.8)) / 0.8)) * easeInOut(clamp(bs.fade));
    const phoneIn = easeOut(clamp((t - PS) / 0.8));
    const phoneOut = easeIn(clamp((t - (PHONE_END - 0.7)) / 0.7));
    // Opaque at once, then it slides: a see-through phone over the map looks muddled.
    const phoneOp = t < PS || t > PHONE_END ? 0 : Math.min(clamp((t - PS) / 0.22), 1 - phoneOut);
    const endOp = easeOut(clamp((t - (PHONE_END - 0.3)) / 0.8));

    const boardLayers = boardOp > 0 ? bs.layers.map(([take, s, a]) => [need(take, 'board', s), a]) : [];
    let phoneImg = null;
    let linkFix = null;
    if (phoneOp > 0) {
      const at = segAt(TL.phoneSegs, t);
      phoneImg = need(at.take, 'phone', at.s);
      if (at.take === 'play' && TK.play.url !== TK.onboard.url) {
        linkFix = need('onboard', 'phone', TK.onboard.ev.sendStart.t + 1.5);
      }
    }
    const imgs = await Promise.all(jobs);
    const got = new Map(jobs.map((p, i) => [p, imgs[i]]));

    ctx.globalAlpha = 1;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);

    if (boardLayers.length) {
      const c = camAt(TL.boardCam, t);
      // The logos show only while the whole row is in view; closer in, a cut-off logo would show.
      const { s: cs, ox: cox } = boardXform(c, BOARD_AREA);
      const covers = [BUTTONS, { ...LOGOS, a: clamp((16 - (cox + 56 * cs)) / 36) }];
      drawBoard(boardLayers.map(([p, a]) => [got.get(p), a]), c, BOARD_AREA, boardOp, covers, 40, 40);
      ctx.save();
      ctx.globalAlpha = boardOp;
      drawMarks(t, c);
      ctx.restore();
    }
    drawGrid(t);
    if (phoneImg) {
      const dy = (1 - phoneIn) * 170 + phoneOut * 220;
      drawPhone(got.get(phoneImg), linkFix && got.get(linkFix), phoneOp, dy, t);
    }

    // Text and the small pieces of interface.
    TL.caps.forEach(([a, b], i) => {
      const s = textState(t, a, b);
      show(capEls[i], s.op, s.y);
    });
    TL.labels.forEach(([a, b], i) => {
      const s = textState(t, a, b);
      show(labelEls[i], s.op, 0);
    });
    const chip = document.getElementById('chip');
    const [c0, c1] = TL.chip;
    // It stays through the dip between the two takes: it is what changed.
    show(chip, win(t, c0, c0 + 0.4, c1 - 0.35, c1), 0, (1 - easeOut(clamp((t - c0) / 0.45))) * -24);
    const on = easeInOut(clamp((t - TL.meshAt) / 0.3));
    chip.querySelector('.sw').style.background = on > 0.5 ? '#3674e1' : '#cbd5e1';
    chip.querySelector('.sw i').style.transform = `translateX(${(on * 30).toFixed(2)}px)`;
    chip.querySelector('.tx').textContent = on > 0.5 ? 'Mesh on' : 'Mesh off';
    const [l0, l1] = TL.legend;
    show(document.getElementById('legend'), win(t, l0, l0 + 0.6, l1 - 0.5, l1));
    show(document.getElementById('end'), endOp, (1 - endOp) * 18);
  }

  async function setup(cfg) {
    TK = {};
    for (const [key, take] of Object.entries(cfg.takes)) {
      const ev = {};
      for (const e of take.events) if (e.name !== 'tap' && !ev[e.name]) ev[e.name] = e;
      TK[key] = { ...take, ev };
    }
    build();
    makeText();
    await document.fonts.load('700 62px "Libre Franklin"');
    await document.fonts.load('600 24px "Libre Franklin"');
    await document.fonts.load('400 32px "Libre Franklin"');
    await document.fonts.load('500 25px "Libre Franklin"');
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => i.decode()));
    const r = (x) => Math.round(x * 100) / 100;
    // A caption is at most two lines: a third runs into the phone or the map.
    const tooLong = capEls
      .filter((el) => el.offsetHeight > 2 * 62 * 1.1 + 2)
      .map((el) => el.textContent);
    return {
      tooLong,
      duration: r(TL.DURATION),
      board: [0, r(TL.ACT2_END)],
      phone: [r(TL.PS), r(TL.PHONE_END)],
      beats: TL.boardSegs.map((g) => r(g[0])),
      meshAt: r(TL.meshAt),
      impacts: TL.impacts.map(r),
      taps: TL.taps.length,
      cues: TL.cues,
    };
  }

  window.setup = setup;
  window.renderAt = renderAt;
})();
