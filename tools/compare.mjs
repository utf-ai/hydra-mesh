// Compares tunings of the phone rules. Two questions:
//   1. Can one person make their own town hall full by tapping (and a burst)? How fast, and
//      how much of their work spills onto the network?
//   2. Does a room of people tapping as fast as they can still leave the board readable?
// usage: node tools/compare.mjs
//        VARIANTS='{"name":{"tapShare":0.05}}' node tools/compare.mjs   (extra tunings to compare)
import { Mesh } from '../src/mesh.js';
import { HUBS, ORGS } from '../src/orgs.js';
import { PLAY, Throttle, burstSize, tapSize } from '../src/throttle.js';

const DT = 50;
const GPUS = Object.fromEntries([...ORGS, ...HUBS].map((o) => [o.id, o.gpus]));
const SLOTS = (id) => GPUS[id] * 5;
const ALL = ORGS.map((o) => o.id);
// A person mashing Send: about five taps a second; the red one whenever it lights up.
const masher = { every: 200, burst: true };
// A casual player: a tap a second or so, a burst now and then.
const casual = { every: 1100, burstEvery: 30_000 };

function sim(play, people, { seconds = 40, missileAt = null, seed = 1, watch = null } = {}) {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const mesh = new Mesh({ orgs: [...ORGS, ...HUBS], random: rnd });
  const th = new Throttle(play, rnd);
  th.begin(0);
  const st = new Map(
    people.map(([id, b]) => [id, { tap: rnd() * b.every, burstAt: b.burstEvery ? play.firstBurstAfterMs + rnd() * b.burstEvery : 0 }]),
  );
  let sent = 0;
  let tries = 0;
  let accepted = 0;
  let peak = 0;
  let at80 = null;
  let full = null;
  let red = null;
  let rescue = null;
  for (let t = 0; t <= seconds * 1000; t += DT) {
    mesh.tick(t);
    mesh.retry(t);
    if (missileAt !== null && t === missileAt * 1000) {
      const r = mesh.setDown('datacentre', true, t);
      rescue = { moved: r.moved.reduce((a, b) => a + b.n, 0), lost: r.lost.reduce((a, b) => a + b.n, 0) };
    }
    for (const [id, b] of people) {
      const n = st.get(id);
      if (b.burst) {
        const ready = th.status(id, t).burstReadyAt === null;
        if (ready && n.react === undefined) n.react = t + rnd() * 3000;
        if (ready && t >= n.react && th.burst(id, t)) {
          sent += mesh.send(id, burstSize(SLOTS(id), play), false, t).sent;
          n.react = undefined;
        }
      }
      if (b.burstEvery && t >= n.burstAt && th.burst(id, t)) {
        sent += mesh.send(id, burstSize(SLOTS(id), play), false, t).sent;
        n.burstAt = t + b.burstEvery * (0.6 + rnd() * 0.8);
      }
      if (t >= n.tap) {
        tries += 1;
        if (th.tap(id, t)) {
          accepted += 1;
          sent += mesh.send(id, tapSize(SLOTS(id), play), false, t).sent;
        }
        n.tap = t + b.every * (0.85 + rnd() * 0.3);
      }
    }
    if (t % 250 === 0) {
      const s = mesh.snapshot(t);
      const cap = s.orgs.filter((o) => !o.down).reduce((a, o) => a + o.slots, 0);
      const load = (100 * s.totals.running) / cap;
      peak = Math.max(peak, load);
      if (at80 === null && load >= 80) at80 = t / 1000;
      if (full === null && load >= 99) full = t / 1000;
      if (watch && red === null && s.orgs.find((o) => o.id === watch).level === 'high') red = t / 1000;
    }
  }
  const s = mesh.snapshot(seconds * 1000);
  const me = watch ? s.orgs.find((o) => o.id === watch) : null;
  const spill = me && me.stats.sent ? (100 * (me.stats.viaHub + me.stats.viaMesh + me.stats.refused)) / me.stats.sent : null;
  return {
    refusedPct: sent ? (100 * s.totals.refused) / sent : 0,
    peak,
    at80,
    full,
    red,
    rescue,
    spill,
    takes: tries ? (100 * accepted) / tries : 0,
  };
}

const VARIANTS = { 'chosen (src/throttle.js PLAY)': PLAY };
for (const [name, v] of Object.entries(JSON.parse(process.env.VARIANTS ?? '{}'))) VARIANTS[name] = { ...PLAY, ...v };

const f = (v, w = 4) => (v === null || v === undefined ? '-' : typeof v === 'number' ? v.toFixed(0) : v).toString().padStart(w);
for (const [vn, play] of Object.entries(VARIANTS)) {
  const desc = { tap: play.tapSize ?? play.tapShare, taps: play.tapTokens, refill: play.tapRefillMs, burst: play.burstSize ?? play.burstShare, cooldown: play.burstCooldownMs };
  console.log(`\n### ${vn}: ${JSON.stringify(desc)}`);
  console.log('one person mashing (5 taps/s, burst when lit), 25 s:');
  for (const id of ['amsterdam', 'utrecht', 'tilburg', 'middelburg']) {
    const r = sim(play, [[id, { ...masher, burst: false }]], { seconds: 20, watch: id });
    const rb = sim(play, [[id, masher]], { seconds: 25, watch: id });
    console.log(
      `  ${id.padEnd(10)} ${String(SLOTS(id)).padStart(3)} at once, tap +${tapSize(SLOTS(id), play)}, burst +${burstSize(SLOTS(id), play)}:` +
        ` red after ${f(r.red, 2)} s (taps) / ${f(rb.red, 2)} s (with burst); spilled to the network ${f(rb.spill, 3)}%; taps accepted ${f(r.takes, 3)}%`,
    );
  }
  console.log('room                               refused% peak%  80%@  full@  missile moved/lost');
  const rooms = [
    ['3 mashing', ['amsterdam', 'tilburg', 'middelburg'].map((id) => [id, masher]), {}],
    ['3 mashing + missile@15', ['amsterdam', 'tilburg', 'middelburg'].map((id) => [id, masher]), { missileAt: 15 }],
    ['6 mashing + missile@20', ALL.slice(0, 6).map((id) => [id, masher]), { missileAt: 20 }],
    ['10 casual + missile@20', ALL.map((id) => [id, casual]), { missileAt: 20, seconds: 45 }],
    ['10 mashing', ALL.map((id) => [id, masher]), {}],
    ['10 mashing + missile@20', ALL.map((id) => [id, masher]), { missileAt: 20 }],
  ];
  for (const [rn, people, opt] of rooms) {
    const runs = [1, 2, 3].map((seed) => sim(play, people, { ...opt, seed: seed * 7919 }));
    const avg = (k) => runs.reduce((a, r) => a + (r[k] ?? 0), 0) / runs.length;
    const first = (k) => (runs.every((r) => r[k] === null) ? null : Math.min(...runs.map((r) => r[k] ?? 99)));
    const resc = runs[0].rescue ? `${runs[0].rescue.moved}/${runs[0].rescue.lost}` : '';
    console.log(`  ${rn.padEnd(32)} ${f(avg('refusedPct'), 6)} ${f(avg('peak'), 5)} ${f(first('at80'), 5)} ${f(first('full'), 6)}   ${resc}`);
  }
}
