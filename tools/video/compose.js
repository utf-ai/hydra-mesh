// The LinkedIn video, one frame at a time. render.mjs calls setup(config) once, then
// renderAt(t) for every frame and takes a screenshot. Nothing here runs on a clock of its own:
// every position, fade and source frame is a function of t, so a frame renders the same way
// every time.
//
// Three recorded takes feed it (they may be the same take): `onboard` gives the phone's
// onboarding, `play` the phone while it sends, `board` the big screen. Times inside a take are
// seconds since its start; the script places them relative to the take's own events (pick,
// diy, join, ...), so a new recording drops in without new numbers.
'use strict';

(() => {
  const W = 1080;
  const H = 1350;
  const BG = '#dce3ed';
  const BG0 = 'rgba(220, 227, 237, 0)';
  const SRC_W = 1920;
  const SRC_H = 1080;
  const DURATION = 48;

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
  let TK; // takes by key: { url, board, phone, ev, taps }
  let TL; // the timeline, built from the takes' events

  // Piecewise-linear source time: segments [compFrom, compTo, take, srcFrom, srcTo].
  function segAt(segs, t) {
    for (const g of segs) {
      if (t >= g[0] && t < g[1]) return { take: g[2], s: lerp(g[3], g[4], (t - g[0]) / (g[1] - g[0])) };
    }
    return null;
  }
  // When a source time plays in the video (for taps): the first segment that holds it.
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
    return keys[keys.length - 1].slice(1);
  }

  function build() {
    const O = TK.onboard.ev;
    const P = TK.play.ev;
    const B = TK.board.ev;

    const phoneSegs = [
      [3.3, 4.2, 'onboard', O.pick.t - 1.55, O.pick.t - 1.55], // held while it slides in
      [4.2, 5.95, 'onboard', O.pick.t - 1.55, O.pick.t + 0.2],
      [5.95, 8.95, 'onboard', O.pick.t + 0.2, O.diy.t - 0.05],
      [8.95, 11.35, 'onboard', O.diy.t - 0.05, O.join.t + 0.08],
      [11.35, 14.35, 'onboard', O.join.t + 0.08, O.endpoint.t + 0.04], // the set-up, twice as fast
      [14.35, 17.0, 'onboard', O.endpoint.t + 0.04, O.endpoint.t + 2.69],
      [17.0, 17.25, 'onboard', O.continue.t - 0.15, O.continue.t + 0.1],
      [17.25, 21.7, 'play', P.sendStart.t - 0.17, P.sendStart.t + 4.28],
    ];

    // The opening shot (and the feed's thumbnail): the country at work, towers full.
    const hookSeg = [0, 3.9, 'board', B.sendStart.t + 6.4, B.sendStart.t + 10.3];
    const fillSeg = [20.8, 32.6, 'board', B.sendStart.t + 0.18, B.sendStart.t + 11.98];
    const attackSeg = [32.6, 43.6, 'board', B.missile.t - 1.2, B.missile.t + 9.8];
    const srcToComp = (g, s) => lerp(g[0], g[1], (s - g[3]) / (g[4] - g[3]));
    const meshAt = srcToComp(fillSeg, B.meshOn.t);
    const impactAt = srcToComp(attackSeg, B.missile.t + 1.95); // the missile flies about 1.95 s

    const taps = [];
    for (const [key, names] of [['onboard', ['pick', 'diy', 'join', 'continue']], ['play', ['tap', 'burst']]]) {
      for (const e of TK[key].events) {
        if (!names.includes(e.name) || e.x == null) continue;
        const c = compOf(phoneSegs, key, e.t);
        if (c != null) taps.push({ c, x: e.x, y: e.y });
      }
    }

    // The map with the counters beside it; the buttons at the top right stay out of it.
    const MAP = [755, 540, 0.74];
    TL = {
      phoneSegs,
      hookSeg,
      fillSeg,
      attackSeg,
      meshAt,
      impactAt,
      taps,
      hookCam: [[0, 930, 530, 0.92], [3.9, 930, 530, 0.96]],
      boardCam: [
        [20.8, 960, 540, 0.5625],
        [22.0, 960, 540, 0.5625],
        [23.6, ...MAP],
        [24.6, ...MAP],
        [26.2, 820, 470, 1.25], // close to the towers: one block is one GPU
        [26.9, 830, 470, 1.26],
        [28.6, 980, 500, 1.0], // full towers, and the data centre they spill into
        [29.3, 975, 505, 0.98],
        [30.2, ...MAP], // the whole country for the mesh
        [32.6, ...MAP],
        [33.9, 1140, 470, 1.05], // the data centre
        [36.9, 1150, 480, 1.1],
        [38.8, ...MAP],
        [43.6, 755, 545, 0.745],
      ],
      caps: [
        [0, 3.35, 'What if government organisations shared their GPUs?'],
        [3.55, 5.95, 'Each person in the room plays an organisation.'],
        [5.95, 9.0, 'You just bought 80 GPUs. Now what?'],
        [9.0, 11.3, 'Do it all yourself? Wrong choice.'],
        [11.3, 14.4, 'Join Hydra: set up in seconds.'],
        [14.4, 17.25, 'Your AI is live, with an endpoint and API keys.'],
        [17.25, 20.85, 'Then everyone sends AI work at once.'],
        [21.0, 24.6, 'The big screen shows the whole country.'],
        [24.6, 26.9, 'Each block is a GPU.'],
        [26.9, 29.4, 'Full towers spill over to the central data centre.'],
        [29.4, 32.6, 'Switch on the mesh: every idle GPU can now help.'],
        [32.6, impactAt + 0.2, 'Then the central data centre goes down.'],
        [impactAt + 0.2, 39.6, 'Its work moves to idle GPUs across the country.'],
        [39.6, 42.8, 'Nothing is lost.'],
      ],
      labels: [
        [0, 3.35, 'Hydra · a live simulation'],
        [3.55, 20.85, 'On your phone'],
        [21.0, 42.8, 'On the big screen'],
      ],
      // Outlines on the big screen's counters, in its own pixels.
      marks: [
        { x: 46, y: 538, w: 166, h: 120, from: 38.5, to: 39.75 }, // On the mesh
        { x: 46, y: 650, w: 108, h: 122, from: 39.75, to: 42.75 }, // Refused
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
  // In over 0.3 s from below, out over 0.2 s upwards; the very first one is there from frame one.
  function textState(t, a, b) {
    const fin = a <= 0 ? 1 : easeOut(clamp((t - a) / 0.3));
    const fout = clamp((b - t) / 0.2);
    return { op: t < a || t > b ? 0 : Math.min(fin, fout), y: (1 - fin) * 16 - (1 - fout) * 8 };
  }

  // ---- drawing -----------------------------------------------------------------------------------
  const HOOK_AREA = { x: 0, y: 290, w: W, h: H - 290 };
  const BOARD_AREA = { x: 0, y: 290, w: W, h: 870 };
  // Big-screen pixels that the video covers with the background: the header's logos (hook) and
  // its buttons (the video shows its own mesh switch).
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
      for (const tp of TL.taps) {
        const age = t - tp.c;
        if (age < 0 || age > 0.5) continue;
        const a = age / 0.5;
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
    for (const m of TL.marks) {
      const op = win(t, m.from, m.from + 0.3, m.to - 0.25, m.to);
      if (op <= 0) continue;
      ctx.save();
      ctx.globalAlpha = op;
      ctx.strokeStyle = '#3674e1';
      ctx.lineWidth = 3;
      ctx.shadowColor = 'rgba(54, 116, 225, 0.35)';
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.roundRect(ox + m.x * s, oy + m.y * s, m.w * s, m.h * s, 14);
      ctx.stroke();
      ctx.restore();
    }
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
    const hookOp = 1 - easeInOut(clamp((t - 3.3) / 0.6));
    const phoneIn = easeOut(clamp((t - 3.3) / 0.7));
    const phoneOut = easeIn(clamp((t - 21.0) / 0.6));
    // Opaque at once, then it slides: a see-through phone over the map looks muddled.
    const phoneOp = t < 3.3 || t > 21.6 ? 0 : Math.min(clamp((t - 3.3) / 0.22), 1 - phoneOut);
    const boardOp = win(t, 20.8, 21.5, 42.8, 43.4);
    const endOp = easeOut(clamp((t - 42.9) / 0.6));

    let hookImg = null;
    if (hookOp > 0) {
      const g = TL.hookSeg;
      hookImg = need('board', 'board', lerp(g[3], g[4], clamp((t - g[0]) / (g[1] - g[0]))));
    }
    let phoneImg = null;
    let phoneTake = null;
    let linkFix = null;
    if (phoneOp > 0) {
      const at = segAt(TL.phoneSegs, t) ?? { take: 'play', s: TL.phoneSegs.at(-1)[4] };
      phoneTake = at.take;
      phoneImg = need(at.take, 'phone', at.s);
      if (at.take === 'play' && TK.play.url !== TK.onboard.url) {
        linkFix = need('onboard', 'phone', TK.onboard.ev.sendStart.t + 1.5);
      }
    }
    // The big screen, with a short dissolve where the story skips ahead.
    const boardLayers = [];
    if (boardOp > 0) {
      const f = TL.fillSeg;
      const a = TL.attackSeg;
      const src = (g) => g[3] + ((t - g[0]) * (g[4] - g[3])) / (g[1] - g[0]);
      const x = clamp((t - (a[0] - 0.15)) / 0.3);
      if (x < 1) boardLayers.push([need('board', 'board', src(f)), 1]);
      if (x > 0) boardLayers.push([need('board', 'board', src(a)), x < 1 ? x : 1]);
    }
    const imgs = await Promise.all(jobs);
    const got = new Map(jobs.map((p, i) => [p, imgs[i]]));

    ctx.globalAlpha = 1;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);

    if (hookImg) {
      const cam = camAt(TL.hookCam, t);
      const area = { ...HOOK_AREA, y: HOOK_AREA.y + easeIn(clamp((t - 3.3) / 0.6)) * 40 };
      drawBoard([[got.get(hookImg), 1]], cam, area, hookOp, [LOGOS, BUTTONS], 70, 0);
    }
    let cam = null;
    if (boardLayers.length) {
      cam = camAt(TL.boardCam, t);
      const grow = lerp(0.96, 1, easeOut(clamp((t - 20.8) / 0.8)));
      const c = [cam[0], cam[1], cam[2] * grow];
      // The logos show only while the whole row is in view; closer in, a cut-off logo would show.
      const { s: cs, ox: cox } = boardXform(c, BOARD_AREA);
      const covers = [BUTTONS, { ...LOGOS, a: clamp((16 - (cox + 56 * cs)) / 36) }];
      drawBoard(boardLayers.map(([p, a]) => [got.get(p), a]), c, BOARD_AREA, boardOp, covers, 40, 40);
      ctx.save();
      ctx.globalAlpha = boardOp;
      drawMarks(t, c);
      ctx.restore();
    }
    if (phoneImg) {
      const dy = (1 - phoneIn) * 170 + phoneOut * 220;
      drawPhone(got.get(phoneImg), linkFix && got.get(linkFix), phoneOp, dy, t);
    }

    // Text and the small pieces of interface.
    TL.caps.forEach(([a, b], i) => {
      const st = textState(t, a, b);
      show(capEls[i], st.op, st.y);
    });
    TL.labels.forEach(([a, b], i) => {
      const st = textState(t, a, b);
      show(labelEls[i], st.op, 0);
    });
    const chip = document.getElementById('chip');
    const chipOp = win(t, 29.6, 29.9, 32.3, 32.6);
    show(chip, chipOp * boardOp, 0, (1 - easeOut(clamp((t - 29.6) / 0.35))) * -24);
    const on = easeInOut(clamp((t - TL.meshAt) / 0.25));
    chip.querySelector('.sw').style.background = on > 0.5 ? '#3674e1' : '#cbd5e1';
    chip.querySelector('.sw i').style.transform = `translateX(${(on * 30).toFixed(2)}px)`;
    chip.querySelector('.tx').textContent = on > 0.5 ? 'Mesh on' : 'Mesh off';
    show(document.getElementById('legend'), win(t, 21.3, 21.9, 42.6, 43.1));
    show(document.getElementById('end'), endOp, (1 - endOp) * 18);
    return { phoneTake };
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
    return { duration: DURATION, meshAt: TL.meshAt, impactAt: TL.impactAt, taps: TL.taps.length };
  }

  window.setup = setup;
  window.renderAt = renderAt;
})();
