import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Mesh, loadLevel, MAX_SEND, REQUESTS_PER_GPU } from '../src/mesh.js';
import { ORGS, HUBS } from '../src/orgs.js';

const T0 = 1_000_000;
const TOTAL = ORGS.reduce((s, o) => s + o.gpus, 0);
const CONFIDENTIAL = new Set(ORGS.filter((o) => o.confidential).map((o) => o.id));
const CONF_GPUS = ORGS.filter((o) => o.confidential).reduce((s, o) => s + o.gpus, 0);
const gpus = (id) => ORGS.find((o) => o.id === id).gpus;
const sum = (list) => list.reduce((s, x) => s + x.n, 0);

// random() fixed at 0.5 makes every request take exactly durationMs.
const fixed = () => new Mesh({ orgs: ORGS, random: () => 0.5, perGpu: 1 });

// Where each organisation's requests are running: { sender: { node: n } }
function placement(m) {
  const out = {};
  for (const node of m.nodes.values()) {
    for (const job of node.jobs) {
      out[job.from] ??= {};
      out[job.from][node.id] = (out[job.from][node.id] ?? 0) + 1;
    }
  }
  return out;
}

test('the demo has GPUs from 10 to 80 per organisation', () => {
  assert.equal(ORGS.length, 10);
  assert.equal(Math.min(...ORGS.map((o) => o.gpus)), 10);
  assert.equal(Math.max(...ORGS.map((o) => o.gpus)), 80);
  assert.equal(new Set(ORGS.map((o) => o.id)).size, 10);
});

test('one GPU runs five requests at a time', () => {
  const m = new Mesh({ orgs: ORGS, random: () => 0.5 });
  assert.equal(REQUESTS_PER_GPU, 5);
  const r = m.send('middelburg', 60, false, T0); // 10 GPUs: 50 requests at once
  assert.equal(r.local, 50);
  assert.equal(r.refused + r.mesh.reduce((s, x) => s + x.n, 0), 10);
  const v = m.view('middelburg', T0);
  assert.equal(v.slots, 50);
  assert.equal(v.level, 'high');
  assert.equal(m.view('amsterdam', T0).slots, 400);
});

test('load levels: idle, low, medium, high', () => {
  assert.equal(loadLevel(0, 80), 'idle');
  assert.equal(loadLevel(1, 80), 'low');
  assert.equal(loadLevel(39, 80), 'low');
  assert.equal(loadLevel(40, 80), 'medium');
  assert.equal(loadLevel(67, 80), 'medium');
  assert.equal(loadLevel(68, 80), 'high');
  assert.equal(loadLevel(80, 80), 'high');
});

test("a small batch stays on the sender's own GPUs", () => {
  const m = fixed();
  const r = m.send('amsterdam', 10, false, T0);
  assert.deepEqual(r, { from: 'amsterdam', sent: 10, confidential: false, local: 10, hub: [], mesh: [], refused: 0 });
  const v = m.view('amsterdam', T0);
  assert.equal(v.used, 10);
  assert.equal(v.level, 'low');
});

test('when its own GPUs are full, the rest goes to the mesh', () => {
  const m = fixed();
  const r = m.send('amsterdam', 100, false, T0);
  assert.equal(r.local, 80);
  assert.equal(r.refused, 0);
  assert.equal(sum(r.mesh), 20);
  assert.ok(r.mesh.every((x) => x.to !== 'amsterdam'));
  const s = m.snapshot(T0);
  assert.equal(s.totals.running, 100);
  assert.equal(s.totals.viaMesh, 20);
  assert.equal(s.orgs.find((o) => o.id === 'amsterdam').level, 'high');
});

test('the mesh fills the freest nodes first, so load stays even', () => {
  const m = fixed();
  m.send('amsterdam', 300, false, T0);
  const others = m.snapshot(T0).orgs.filter((o) => o.id !== 'amsterdam');
  const u = others.map((o) => o.used / o.gpus);
  // Even within one request of the smallest node (10 GPUs).
  assert.ok(Math.max(...u) - Math.min(...u) <= 1 / 10 + 1e-9, `uneven: ${u}`);
});

test('a tie goes to the nearest node', () => {
  const m = fixed();
  const r = m.send('middelburg', 11, false, T0); // 10 local, 1 left over
  assert.deepEqual(r.mesh, [{ to: 'rotterdam', n: 1 }]);
});

test('the presenter\'s script fits with the mesh on: 10, 50, 100, 200 from Amsterdam', () => {
  const m = fixed();
  let refused = 0;
  for (const [k, size] of [10, 50, 100, 200].entries()) refused += m.send('amsterdam', size, false, T0 + k * 3000).refused;
  assert.equal(refused, 0);
  assert.equal(m.snapshot(T0).totals.running, 360);
});

test('with the mesh off, what does not fit is refused and nothing else is touched', () => {
  const m = fixed();
  m.setMesh(false);
  const r = m.send('amsterdam', 100, false, T0);
  assert.equal(r.local, 80);
  assert.equal(r.refused, 20);
  assert.deepEqual(r.mesh, []);
  const r2 = m.send('amsterdam', 10, false, T0 + 1);
  assert.equal(r2.refused, 10);
  assert.equal(m.freeFor('amsterdam', false), 0);
  assert.equal(m.nextFreeAt('amsterdam', false), T0 + 10_000);
  const s = m.snapshot(T0);
  assert.equal(s.totals.refused, 30);
  assert.equal(s.orgs.filter((o) => o.id !== 'amsterdam').every((o) => o.used === 0), true);
});

test('confidential requests leave the sender only for confidential nodes', () => {
  const m = fixed();
  const r = m.send('eindhoven', 200, true, T0);
  assert.equal(r.local, 50);
  assert.equal(r.refused, 0);
  assert.ok(r.mesh.length > 0);
  for (const x of r.mesh) assert.ok(CONFIDENTIAL.has(x.to), `${x.to} is not a confidential node`);
  const s = m.snapshot(T0);
  for (const o of s.orgs) {
    if (o.id !== 'eindhoven' && !CONFIDENTIAL.has(o.id)) assert.equal(o.used, 0, `${o.id} got work`);
  }
  assert.ok(s.links.every((l) => l.conf === l.n));
});

test('confidential capacity runs out before open capacity does', () => {
  const m = fixed();
  const r = m.send('eindhoven', 500, true, T0);
  assert.equal(r.local + sum(r.mesh), gpus('eindhoven') + CONF_GPUS);
  assert.equal(r.refused, 500 - gpus('eindhoven') - CONF_GPUS);
  assert.equal(m.freeFor('eindhoven', true), 0);
  assert.ok(m.freeFor('eindhoven', false) > 0, 'open requests still fit elsewhere');
});

test('a flood fills the whole country and refuses the rest', () => {
  const m = fixed();
  const r = m.send('amsterdam', MAX_SEND, false, T0);
  assert.equal(r.refused, MAX_SEND - TOTAL);
  assert.equal(m.snapshot(T0).totals.running, TOTAL);
  assert.equal(m.send('rotterdam', 10, false, T0).refused, 10);
});

test('sizes are clamped to whole numbers between 0 and the maximum', () => {
  const m = fixed();
  assert.equal(m.send('amsterdam', -5, false, T0).sent, 0);
  assert.equal(m.send('amsterdam', 2.9, false, T0).sent, 2);
  assert.equal(m.send('amsterdam', 'abc', false, T0).sent, 0);
  assert.equal(m.send('amsterdam', 99999, false, T0).sent, MAX_SEND);
  assert.throws(() => m.send('nowhere', 10, false, T0));
});

test('requests finish after about ten seconds, give or take 15 percent', () => {
  let i = 0;
  const m = new Mesh({ orgs: ORGS, random: () => (i++ % 2 ? 0 : 0.999999), perGpu: 1 });
  m.send('amsterdam', 200, false, T0);
  assert.deepEqual(m.tick(T0 + 8_499), []);
  const early = m.tick(T0 + 8_500);
  assert.equal(sum(early), 100);
  const late = m.tick(T0 + 11_500);
  assert.equal(sum(late), 100);
  assert.equal(m.snapshot(T0 + 11_500).totals.running, 0);
  assert.ok(early.every((d) => d.from === 'amsterdam'));
});

test('finished requests free capacity for the next batch', () => {
  const m = fixed();
  m.setMesh(false);
  m.send('tilburg', 20, false, T0);
  assert.equal(m.send('tilburg', 10, false, T0 + 5_000).refused, 10);
  m.tick(T0 + 10_000);
  assert.equal(m.send('tilburg', 10, false, T0 + 10_000).refused, 0);
});

test('turning the mesh off leaves running guests to finish', () => {
  const m = fixed();
  m.send('amsterdam', 150, false, T0);
  m.setMesh(false);
  assert.equal(m.snapshot(T0).totals.viaMesh, 70);
  m.tick(T0 + 10_000);
  assert.equal(m.snapshot(T0 + 10_000).totals.running, 0);
});

test('a phone view shows own, guest and remote requests', () => {
  const m = fixed();
  m.send('amsterdam', 120, false, T0); // 80 here, 40 elsewhere
  m.send('rotterdam', 50, false, T0);
  const a = m.view('amsterdam', T0);
  assert.equal(a.local, 80);
  assert.equal(a.away, 40);
  assert.equal(a.guests, 0);
  assert.equal(a.gpus, 80);
  const r = m.view('rotterdam', T0);
  assert.ok(r.guests > 0, "Rotterdam runs some of Amsterdam's requests");
  assert.equal(r.shared, r.guests);
  assert.equal(r.local + r.away, 50);
  assert.equal(r.used, r.local + r.guests);
  assert.equal(a.nextFreeAt.open, T0 + 10_000);
});

test('stats add up: everything sent ran locally, ran elsewhere or was refused', () => {
  const m = new Mesh({ orgs: ORGS, perGpu: 1 });
  const senders = ['amsterdam', 'eindhoven', 'middelburg', 'rotterdam'];
  for (let k = 0; k < 40; k += 1) m.send(senders[k % 4], [10, 50, 100, 200, 500][k % 5], k % 3 === 0, T0 + k * 300);
  const s = m.snapshot(T0);
  let helped = 0;
  let viaMesh = 0;
  for (const o of s.orgs) {
    assert.equal(o.stats.sent, o.stats.local + o.stats.viaHub + o.stats.viaMesh + o.stats.refused, o.id);
    helped += o.stats.helped;
    viaMesh += o.stats.viaMesh;
  }
  assert.equal(helped, viaMesh);
  for (const o of s.orgs) assert.ok(o.used <= o.gpus, `${o.id} over capacity`);
});

test('a node that goes down hands its running requests to the mesh', () => {
  const m = fixed();
  m.send('rotterdam', 60, false, T0); // all on Rotterdam's own GPUs
  m.send('amsterdam', 120, false, T0); // 80 on Amsterdam, 40 on the others (Rotterdam is already full)
  const before = m.snapshot(T0).totals.running;
  const r = m.setDown('rotterdam', true, T0 + 1000);
  assert.equal(r.changed, true);
  assert.deepEqual(r.lost, []);
  assert.equal(sum(r.moved), 60);
  assert.ok(r.moved.every((x) => x.to !== 'rotterdam'));
  const s = m.snapshot(T0 + 1000);
  assert.equal(s.totals.running, before, 'nothing was lost');
  const rot = s.orgs.find((o) => o.id === 'rotterdam');
  assert.equal(rot.down, true);
  assert.equal(rot.level, 'down');
  assert.equal(rot.used, 0);
  assert.equal(rot.away, 60);
});

test('an organisation whose GPUs are down still works through the mesh', () => {
  const m = fixed();
  m.setDown('rotterdam', true, T0);
  const r = m.send('rotterdam', 100, false, T0);
  assert.equal(r.local, 0);
  assert.equal(sum(r.mesh), 100);
  assert.equal(r.refused, 0);
  assert.ok(m.freeFor('rotterdam', false) > 0);
  const v = m.view('rotterdam', T0);
  assert.equal(v.down, true);
  assert.equal(v.away, 100);
});

test('without the mesh, a node that goes down loses its work and its organisation has no AI', () => {
  const m = fixed();
  m.send('rotterdam', 60, false, T0);
  m.setMesh(false);
  const r = m.setDown('rotterdam', true, T0 + 1000);
  assert.deepEqual(r.lost, [{ from: 'rotterdam', n: 60 }]);
  assert.equal(m.send('rotterdam', 10, false, T0 + 2000).refused, 10);
  assert.equal(m.freeFor('rotterdam', false), 0);
  assert.equal(m.snapshot(T0).totals.refused, 70);
});

test('a node that is down gets no new work, and comes back empty', () => {
  const m = fixed();
  m.setDown('utrecht', true, T0);
  m.send('amsterdam', 300, false, T0);
  assert.equal(m.snapshot(T0).orgs.find((o) => o.id === 'utrecht').used, 0);
  assert.equal(m.setDown('utrecht', true, T0).changed, false);
  assert.equal(m.setDown('utrecht', false, T0).changed, true);
  assert.equal(m.send('utrecht', 10, false, T0).local, 10);
  m.setDown('groningen', true, T0);
  m.restoreAll();
  assert.ok([...m.nodes.values()].every((n) => !n.down));
});

test('retried confidential requests still only go to confidential nodes', () => {
  const m = fixed();
  m.send('eindhoven', 120, true, T0); // 50 local, 70 on confidential nodes
  assert.ok(placement(m).eindhoven.utrecht > 0);
  m.setDown('utrecht', true, T0 + 500);
  const where = placement(m).eindhoven;
  for (const node of Object.keys(where)) {
    assert.ok(node === 'eindhoven' || CONFIDENTIAL.has(node), `confidential request moved to ${node}`);
  }
  assert.equal(where.utrecht, undefined);
  assert.equal(Object.values(where).reduce((a, b) => a + b, 0), 120);
});

test('a phone holds one organisation, and a taken one stays taken', () => {
  const m = fixed();
  assert.deepEqual(m.claim('amsterdam', 'phone-1'), { ok: true });
  assert.deepEqual(m.claim('amsterdam', 'phone-2'), { ok: false, reason: 'taken' });
  assert.deepEqual(m.claim('amsterdam', 'phone-1'), { ok: true }, 'claiming again is fine');
  assert.deepEqual(m.claim('rotterdam', 'phone-1'), { ok: true });
  assert.equal(m.orgOf('phone-1'), 'rotterdam');
  assert.deepEqual(m.claim('amsterdam', 'phone-2'), { ok: true }, 'amsterdam was freed');
  assert.deepEqual(m.claim('nowhere', 'phone-3'), { ok: false, reason: 'unknown' });
  m.releaseAll();
  assert.equal(m.orgOf('phone-1'), null);
});

// ---- the central data centre ---------------------------------------------------------------

const withHub = () => new Mesh({ orgs: [...ORGS, ...HUBS], random: () => 0.5, perGpu: 1 });
const HUB = HUBS[0].id;
const HUB_GPUS = HUBS[0].gpus;

test('what does not fit on its own GPUs goes to the data centre before the mesh', () => {
  const m = withHub();
  const r = m.send('amsterdam', 200, false, T0);
  assert.equal(r.local, 80);
  assert.deepEqual(r.hub, [{ to: HUB, n: 120 }]);
  assert.deepEqual(r.mesh, []);
  const v = m.view('amsterdam', T0);
  assert.equal(v.atHub, 120);
  assert.equal(v.away, 0);
  assert.equal(v.hubDown, false);
  assert.equal(m.snapshot(T0).totals.atHub, 120);
});

test('the data centre serves even with the mesh off; the mesh takes what it cannot', () => {
  const m = withHub();
  m.setMesh(false);
  assert.equal(m.send('amsterdam', 200, false, T0).refused, 0);
  m.setMesh(true);
  const r = m.send('rotterdam', 300, false, T0);
  assert.equal(r.local, 60);
  assert.equal(sum(r.hub), HUB_GPUS - 120);
  assert.equal(sum(r.mesh), 300 - 60 - (HUB_GPUS - 120));
});

test('nobody can pick the data centre on a phone, and it sends nothing', () => {
  const m = withHub();
  assert.deepEqual(m.claim(HUB, 'phone-1'), { ok: false, reason: 'unknown' });
  assert.throws(() => m.send(HUB, 10, false, T0));
});

test('a missile on the data centre: its requests move over the mesh and keep running', () => {
  const m = withHub();
  m.send('amsterdam', 200, false, T0); // 80 local, 120 in the data centre
  m.send('middelburg', 60, true, T0); // 10 local, 50 in the data centre (confidential)
  const r = m.setDown(HUB, true, T0 + 1000);
  assert.deepEqual(r.lost, []);
  assert.equal(sum(r.moved), 170);
  assert.ok(r.moved.every((x) => x.to !== HUB));
  for (const x of r.moved.filter((y) => y.conf)) assert.ok(CONFIDENTIAL.has(x.to), `confidential moved to ${x.to}`);
  const s = m.snapshot(T0 + 1000);
  assert.equal(s.totals.running, 260, 'the traffic keeps going');
  assert.equal(s.totals.atHub, 0);
  assert.equal(s.orgs.find((o) => o.id === HUB).level, 'down');
  assert.equal(m.view('amsterdam', T0).hubDown, true);
  // From now on, what does not fit goes straight to the mesh.
  const next = m.send('eindhoven', 100, false, T0 + 2000);
  assert.deepEqual(next.hub, []);
  assert.equal(next.local + sum(next.mesh), 100, "own GPUs (partly busy with rescued work), then the mesh");
});

test("a missile with the mesh off: the data centre's requests are lost", () => {
  const m = withHub();
  m.send('amsterdam', 200, false, T0);
  m.setMesh(false);
  const r = m.setDown(HUB, true, T0 + 1000);
  assert.deepEqual(r.lost, [{ from: 'amsterdam', n: 120 }]);
  assert.equal(m.send('amsterdam', 10, false, T0 + 2000).refused, 10);
  m.restoreAll();
  assert.equal(m.send('amsterdam', 10, false, T0 + 3000).hub[0].n, 10, 'reset brings it back');
});

test("with every town hall full, the data centre's requests wait and move as GPUs free up", () => {
  const m = withHub();
  m.send('amsterdam', 1000, false, T0); // every town hall and the data centre full
  const r = m.setDown(HUB, true, T0 + 1000);
  assert.equal(sum(r.moved), 0, 'no room yet');
  assert.deepEqual(r.lost, [], 'nothing is lost while the mesh is on');
  assert.equal(r.waiting, HUB_GPUS);
  assert.equal(m.snapshot(T0 + 1000).totals.waiting, HUB_GPUS);
  assert.equal(m.view('amsterdam', T0 + 1000).waiting, HUB_GPUS);
  assert.deepEqual(m.retry(T0 + 2000), { moved: [], lost: [] }, 'still no room');
  m.tick(T0 + 10_000); // the town halls' requests finish
  const later = m.retry(T0 + 10_000);
  assert.equal(sum(later.moved), HUB_GPUS, 'the traffic keeps going');
  assert.ok(later.moved.every((x) => x.via === HUB && x.to !== HUB));
  assert.equal(m.snapshot(T0 + 10_000).totals.waiting, 0);
});

test('requests that wait too long for a free GPU are lost', () => {
  const m = new Mesh({ orgs: [...ORGS, ...HUBS], random: () => 0.5, perGpu: 1, retryMs: 2000 });
  m.send('amsterdam', 1000, false, T0);
  m.setDown(HUB, true, T0 + 1000);
  const r = m.retry(T0 + 3000);
  assert.deepEqual(r.lost, [{ from: 'amsterdam', n: HUB_GPUS, via: HUB }]);
  assert.equal(m.snapshot(T0 + 3000).totals.waiting, 0);
});

test('switching the mesh off drops what was waiting', () => {
  const m = withHub();
  m.send('amsterdam', 1000, false, T0);
  m.setDown(HUB, true, T0 + 1000);
  m.setMesh(false);
  assert.equal(sum(m.retry(T0 + 1500).lost), HUB_GPUS);
});
