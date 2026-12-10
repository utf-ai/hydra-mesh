// Plays the demo with simulated people, to tune how fast phones may send.
// usage: node tools/simulate.mjs
//
// Each scenario prints, per few seconds: how full the country is, how many town halls are red,
// and how many requests were refused so far.

import { Mesh } from '../src/mesh.js';
import { HUBS, ORGS } from '../src/orgs.js';
import { PLAY, Throttle, burstSize, tapSize } from '../src/throttle.js';

const DT = 100;
const GPUS = Object.fromEntries([...ORGS, ...HUBS].map((o) => [o.id, o.gpus * 5])); // requests at once

// Behaviours: what one person does every 100 ms.
const spammer = { tapEvery: 0, burstWhenReady: true }; // taps whenever it can, bursts when it lights up (after a human 0 to 5 s)
const casual = { tapEvery: 2000, burstEvery: 45_000 }; // a tap every ~2 s, a burst now and then
const idle = { tapEvery: Infinity };

function run({ name, people, seconds = 60, events = [], play = PLAY, seed = 7 }) {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const mesh = new Mesh({ orgs: [...ORGS, ...HUBS], random: rnd });
  const th = new Throttle(play);
  th.begin(0);
  const next = new Map(people.map(([id, b]) => [id, { tap: rnd() * (b.tapEvery || 1), burst: b.burstEvery ? rnd() * b.burstEvery : 0 }]));
  let sent = 0;
  const out = [];
  for (let t = 0; t <= seconds * 1000; t += DT) {
    mesh.tick(t);
    mesh.retry(t);
    for (const e of events) if (e.at * 1000 === t) e.do(mesh, t);
    for (const [id, b] of people) {
      const n = next.get(id);
      if (typeof b.script === 'function') {
        for (const act of b.script(t)) act === 'burst' ? th.burst(id, t) && (sent += mesh.send(id, burstSize(GPUS[id], play), false, t).sent) : th.tap(id, t) && (sent += mesh.send(id, tapSize(GPUS[id], play), false, t).sent);
        continue;
      }
      if (b.burstWhenReady) {
        const ready = th.status(id, t).burstReadyAt === null;
        if (ready && n.react === undefined) n.react = t + rnd() * 5000;
        if (ready && t >= n.react && th.burst(id, t)) {
          sent += mesh.send(id, burstSize(GPUS[id], play), false, t).sent;
          n.react = undefined;
        }
      }
      if (b.burstEvery && t >= n.burst && th.burst(id, t)) {
        sent += mesh.send(id, burstSize(GPUS[id], play), false, t).sent;
        n.burst = t + b.burstEvery * (0.6 + rnd() * 0.8);
      }
      if (b.tapEvery === 0 || (Number.isFinite(b.tapEvery) && t >= n.tap)) {
        if (th.tap(id, t)) sent += mesh.send(id, tapSize(GPUS[id], play), false, t).sent;
        n.tap = t + (b.tapEvery || 0) * (0.5 + rnd());
      }
    }
    if (t % 1000 === 0) {
      const s = mesh.snapshot(t);
      const cap = s.orgs.filter((o) => !o.down).reduce((a, o) => a + o.slots, 0);
      const red = s.orgs.filter((o) => !o.hub && o.level === 'high').length;
      out.push({ t: t / 1000, load: Math.round((100 * s.totals.running) / cap), running: s.totals.running, red, refused: s.totals.refused, hub: s.totals.atHub, mesh: s.totals.viaMesh });
    }
  }
  const s = mesh.snapshot(seconds * 1000);
  const peak = Math.max(...out.map((r) => r.load));
  const first80 = out.find((r) => r.load >= 80)?.t ?? '-';
  console.log(`\n## ${name}`);
  console.log(`sent ${sent}, refused ${s.totals.refused} (${sent ? Math.round((100 * s.totals.refused) / sent) : 0}%), peak load ${peak}%, first at 80%: ${first80} s`);
  console.log('  s  load  running  red  dc  mesh  refused');
  for (const r of out.filter((q) => q.t % 3 === 0 || q.t <= 5)) {
    console.log(`${String(r.t).padStart(3)}  ${String(r.load).padStart(3)}%  ${String(r.running).padStart(6)}  ${String(r.red).padStart(3)}  ${String(r.hub).padStart(3)}  ${String(r.mesh).padStart(4)}  ${String(r.refused).padStart(6)}`);
  }
  const used = s.orgs.filter((o) => !o.hub && o.stats.sent).map((o) => `${o.name} ${Math.round((100 * o.stats.viaMesh) / o.stats.sent)}%`);
  if (used.length) console.log(`share of each sender's requests that ran on the mesh: ${used.join(', ')}`);
}

const missile = (at) => ({ at, do: (m, t) => {
  const r = m.setDown('datacentre', true, t);
  const moved = r.moved.reduce((a, b) => a + b.n, 0);
  const lost = r.lost.reduce((a, b) => a + b.n, 0);
  console.log(`   missile at ${at} s: ${moved} moved over the mesh, ${lost} lost`);
} });
const meshOff = (at) => ({ at, do: (m) => m.setMesh(false) });
const ALL = ORGS.map((o) => o.id);

const scenarios = [
  { name: '3 people tapping as fast as they can (Amsterdam, Eindhoven, Middelburg)', people: [['amsterdam', spammer], ['eindhoven', spammer], ['middelburg', spammer]], seconds: 40 },
  { name: 'all 10 tapping as fast as they can', people: ALL.map((id) => [id, spammer]), seconds: 40 },
  { name: 'all 10 tapping as fast as they can, missile at 20 s', people: ALL.map((id) => [id, spammer]), seconds: 40, events: [missile(20)] },
  { name: '5 tapping as fast as they can, 5 casual, missile at 20 s', people: ALL.map((id, i) => [id, i % 2 ? spammer : casual]), seconds: 45, events: [missile(20)] },
  { name: '10 casual players (a tap every ~2 s, a burst now and then), missile at 20 s', people: ALL.map((id) => [id, casual]), seconds: 50, events: [missile(20)] },
  {
    name: 'the stage script: Amsterdam taps 4x, bursts at 11 s; missile at 14 s; Eindhoven bursts at 20 s; mesh off at 29 s, Rotterdam bursts at 31 s',
    people: [
      ['amsterdam', { script: (t) => ([0, 800, 1600, 2400].includes(t) ? ['tap'] : t === 11000 ? ['burst'] : []) }],
      ['eindhoven', { script: (t) => (t === 20000 ? ['burst'] : []) }],
      ['rotterdam', { script: (t) => (t === 31000 ? ['burst'] : []) }],
      ...ALL.filter((id) => !['amsterdam', 'eindhoven', 'rotterdam'].includes(id)).map((id) => [id, idle]),
    ],
    seconds: 40,
    events: [missile(14), meshOff(29)],
  },
];

console.log('rules:', JSON.stringify(PLAY));
for (const s of scenarios) run(s);
