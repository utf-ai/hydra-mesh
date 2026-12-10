// The Hydra demo engine: which GPUs run which request, and for how long.
//
// No I/O and no timers. The server calls send() and tick() with the current time,
// so the tests can drive time by hand.
//
// Rules:
// 1. One GPU runs `perGpu` requests at a time (5 in the demo: LLM serving batches requests).
//    A node's capacity in requests is its GPUs times that. A request runs on the sender's own
//    GPUs first.
// 2. Then on a central data centre (a hub), if there is one and it is up. Today's model:
//    the hub serves everyone, with or without the mesh.
// 3. Then, when the mesh is on, on another organisation's GPUs: the one with the most free
//    room (lowest load); a tie goes to the nearest.
// 4. A confidential request may only leave the sender for a confidential node.
// 5. What fits nowhere is refused. Nothing queues.
// 6. A request takes durationMs, give or take `jitter`, so a batch drains over a few seconds.
// 7. A node can go down (a missile, fire, sabotage, a power cut). Its running requests are
//    retried by the rules above. With the mesh on, what finds no room yet waits for a free GPU
//    (up to retryMs) and moves the moment one frees up; with the mesh off it is lost.

export const MAX_SEND = 1000;

export const REQUESTS_PER_GPU = 5;
export const RETRY_MS = 15_000;

export function loadLevel(used, slots) {
  if (used <= 0 || slots <= 0) return 'idle';
  const u = used / slots;
  if (u < 0.5) return 'low';
  if (u < 0.85) return 'medium';
  return 'high';
}

function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371;
}

function emptyStats() {
  // sent:    requests this organisation sent
  // local:   ran on its own GPUs
  // viaHub:  ran on the central data centre
  // viaMesh: ran on another organisation's GPUs ("used")
  // helped:  other organisations' requests run on its GPUs ("shared")
  // refused: found no free GPU, or were lost when a node went down
  return { sent: 0, local: 0, viaHub: 0, viaMesh: 0, helped: 0, refused: 0 };
}

const sum = (list) => list.reduce((s, x) => s + x.n, 0);

export class Mesh {
  constructor({ orgs, durationMs = 10_000, jitter = 0.15, random = Math.random, perGpu = REQUESTS_PER_GPU, retryMs = RETRY_MS } = {}) {
    if (!orgs?.length) throw new Error('Mesh needs organisations');
    this.durationMs = durationMs;
    this.retryMs = retryMs;
    this.jitter = jitter;
    this.random = random;
    this.perGpu = perGpu;
    this.meshOn = true;
    this.nodes = new Map(
      orgs.map((o) => [o.id, { ...o, hub: Boolean(o.hub), slots: o.gpus * perGpu, down: false, jobs: [] }]),
    );
    this.claims = new Map(); // orgId -> token of the phone that holds it
    this.reset();
  }

  // ---- organisations and phones ------------------------------------------------------

  has(orgId) {
    return this.nodes.has(orgId);
  }

  isHub(orgId) {
    return Boolean(this.nodes.get(orgId)?.hub);
  }

  claim(orgId, token) {
    const node = this.nodes.get(orgId);
    if (!node || node.hub) return { ok: false, reason: 'unknown' };
    const holder = this.claims.get(orgId);
    if (holder && holder !== token) return { ok: false, reason: 'taken' };
    for (const [id, t] of this.claims) if (t === token && id !== orgId) this.claims.delete(id);
    this.claims.set(orgId, token);
    return { ok: true };
  }

  orgOf(token) {
    for (const [id, t] of this.claims) if (t === token) return id;
    return null;
  }

  release(orgId) {
    return this.claims.delete(orgId);
  }

  releaseAll() {
    this.claims.clear();
  }

  // ---- the mesh and its nodes ------------------------------------------------------------

  setMesh(on) {
    this.meshOn = Boolean(on);
  }

  // Take a node down or bring it back. Requests running on a node that goes down are retried:
  // on the sender's own GPUs if there is room, then the data centre, then the mesh.
  setDown(orgId, down, now) {
    const node = this.nodes.get(orgId);
    const want = Boolean(down);
    if (!node || node.down === want) return { changed: false, moved: [], lost: [] };
    node.down = want;
    if (!want) return { changed: true, moved: [], lost: [] };

    const groups = new Map();
    for (const job of node.jobs) {
      const key = `${job.from}|${job.conf ? 1 : 0}`;
      const g = groups.get(key) ?? { from: job.from, conf: job.conf, n: 0 };
      g.n += 1;
      groups.set(key, g);
    }
    node.jobs = [];

    const moved = [];
    const lost = [];
    let waiting = 0;
    for (const g of groups.values()) {
      const left = this.#rehome(g.from, g.n, g.conf, now, orgId, moved);
      if (!left) continue;
      if (this.meshOn) {
        // The mesh will find room as requests finish: wait for a free GPU.
        this.waiting.push({ from: g.from, conf: g.conf, n: left, since: now, via: orgId });
        waiting += left;
      } else {
        lost.push({ from: g.from, n: left });
        this.#lose(g.from, left);
      }
    }
    return { changed: true, moved, lost, waiting };
  }

  // Requests that lost their GPU and wait for a free one. Call after tick(): moves what fits
  // now, gives up on what waited longer than retryMs.
  retry(now) {
    const moved = [];
    const lost = [];
    if (!this.waiting.length) return { moved, lost };
    const keep = [];
    for (const w of this.waiting) {
      const left = this.#rehome(w.from, w.n, w.conf, now, w.via, moved);
      if (!left) continue;
      if (!this.meshOn || now - w.since >= this.retryMs) {
        lost.push({ from: w.from, n: left, via: w.via });
        this.#lose(w.from, left);
      } else {
        keep.push({ ...w, n: left });
      }
    }
    this.waiting = keep;
    return { moved, lost };
  }

  restoreAll() {
    for (const node of this.nodes.values()) node.down = false;
  }

  // Place requests that lost their GPU: own GPUs, the data centre, then the mesh. Records the
  // moves (from the node that went down) and the stats; returns what found no room.
  #rehome(from, n, conf, now, via, moved) {
    const r = this.#place(this.nodes.get(from), n, conf, now);
    const st = this.stats.get(from);
    if (r.local) {
      moved.push({ from, to: from, n: r.local, conf, via });
      st.local += r.local;
    }
    for (const h of r.hub) {
      moved.push({ from, to: h.to, n: h.n, conf, via });
      st.viaHub += h.n;
    }
    for (const m of r.mesh) {
      moved.push({ from, to: m.to, n: m.n, conf, via });
      st.viaMesh += m.n;
      this.stats.get(m.to).helped += m.n;
    }
    return r.refused;
  }

  #lose(from, n) {
    this.stats.get(from).refused += n;
    this.totalRefused += n;
  }

  // Clear every running request and every count.
  reset() {
    for (const node of this.nodes.values()) node.jobs = [];
    this.waiting = [];
    this.stats = new Map([...this.nodes.keys()].map((id) => [id, emptyStats()]));
    this.totalRefused = 0;
  }

  // ---- running requests ----------------------------------------------------------------

  send(fromId, count, confidential, now) {
    const from = this.nodes.get(fromId);
    if (!from || from.hub) throw new Error(`unknown organisation ${fromId}`);
    const n = Math.min(MAX_SEND, Math.max(0, Math.floor(Number(count) || 0)));
    const conf = Boolean(confidential);
    const { local, hub, mesh, refused } = this.#place(from, n, conf, now);

    const st = this.stats.get(fromId);
    st.sent += n;
    st.local += local;
    st.viaHub += sum(hub);
    st.viaMesh += sum(mesh);
    st.refused += refused;
    for (const m of mesh) this.stats.get(m.to).helped += m.n;
    this.totalRefused += refused;

    return { from: fromId, sent: n, confidential: conf, local, hub, mesh, refused };
  }

  // Finish every request whose time is up. Returns what finished, per sender and node.
  tick(now) {
    const done = new Map();
    for (const node of this.nodes.values()) {
      if (!node.jobs.length) continue;
      const keep = [];
      for (const job of node.jobs) {
        if (job.endAt <= now) {
          const key = `${job.from}>${node.id}`;
          const e = done.get(key) ?? { from: job.from, to: node.id, n: 0 };
          e.n += 1;
          done.set(key, e);
        } else {
          keep.push(job);
        }
      }
      node.jobs = keep;
    }
    return [...done.values()];
  }

  // How many requests this organisation could start right now.
  freeFor(fromId, confidential) {
    return this.#reachable(this.nodes.get(fromId), confidential).reduce((s, node) => s + this.#free(node), 0);
  }

  // The moment the first GPU this organisation may use becomes free (null if none is busy).
  nextFreeAt(fromId, confidential) {
    let t = Infinity;
    for (const node of this.#reachable(this.nodes.get(fromId), confidential)) {
      for (const job of node.jobs) if (job.endAt < t) t = job.endAt;
    }
    return Number.isFinite(t) ? t : null;
  }

  // ---- views ---------------------------------------------------------------------------------

  // Everything the big screen draws.
  snapshot(now) {
    const mine = new Map([...this.nodes.keys()].map((id) => [id, { local: 0, hub: 0, away: 0 }]));
    const links = new Map();
    for (const node of this.nodes.values()) {
      for (const job of node.jobs) {
        const m = mine.get(job.from);
        if (job.from === node.id) {
          m.local += 1;
          continue;
        }
        if (node.hub) m.hub += 1;
        else m.away += 1;
        const key = `${job.from}>${node.id}`;
        const l = links.get(key) ?? { from: job.from, to: node.id, n: 0, conf: 0 };
        l.n += 1;
        if (job.conf) l.conf += 1;
        links.set(key, l);
      }
    }

    let running = 0;
    let viaMesh = 0;
    let atHub = 0;
    const orgs = [...this.nodes.values()].map((node) => {
      const m = mine.get(node.id);
      const used = node.jobs.length;
      running += used;
      viaMesh += m.away;
      atHub += m.hub;
      return {
        id: node.id,
        name: node.name,
        gpus: node.gpus,
        slots: node.slots, // how many requests it can run at once
        confidential: node.confidential,
        hub: node.hub,
        down: node.down,
        used,
        level: node.down ? 'down' : loadLevel(used, node.slots),
        guests: used - m.local, // other organisations' requests on these GPUs
        local: m.local, // own requests on own GPUs
        atHub: m.hub, // own requests on the central data centre
        away: m.away, // own requests on other organisations' GPUs
        claimed: this.claims.has(node.id),
        stats: { ...this.stats.get(node.id) },
      };
    });

    return {
      t: now,
      meshOn: this.meshOn,
      orgs,
      links: [...links.values()],
      totals: { running, viaMesh, atHub, refused: this.totalRefused, waiting: this.waiting.reduce((a, w) => a + w.n, 0) },
    };
  }

  // What one phone shows.
  view(orgId, now) {
    const node = this.nodes.get(orgId);
    let local = 0;
    let atHub = 0;
    let away = 0;
    for (const n of this.nodes.values()) {
      for (const job of n.jobs) {
        if (job.from !== orgId) continue;
        if (n.id === orgId) local += 1;
        else if (n.hub) atHub += 1;
        else away += 1;
      }
    }
    const used = node.jobs.length;
    const st = this.stats.get(orgId);
    const hubs = [...this.nodes.values()].filter((n) => n.hub);
    return {
      t: now,
      meshOn: this.meshOn,
      id: node.id,
      name: node.name,
      gpus: node.gpus,
      slots: node.slots,
      confidential: node.confidential,
      down: node.down,
      used,
      level: node.down ? 'down' : loadLevel(used, node.slots),
      guests: used - local,
      local,
      atHub,
      away,
      hasHub: hubs.length > 0,
      hubDown: hubs.length > 0 && hubs.every((h) => h.down),
      waiting: this.waiting.filter((w) => w.from === orgId).reduce((a, w) => a + w.n, 0),
      refused: st.refused,
      sent: st.sent,
      shared: st.helped,
      free: { open: this.freeFor(orgId, false), confidential: this.freeFor(orgId, true) },
      nextFreeAt: { open: this.nextFreeAt(orgId, false), confidential: this.nextFreeAt(orgId, true) },
    };
  }

  // ---- internals -----------------------------------------------------------------------------

  #free(node) {
    return node.down ? 0 : Math.max(0, node.slots - node.jobs.length);
  }

  #hubs(confidential) {
    return [...this.nodes.values()].filter((o) => o.hub && !o.down && (!confidential || o.confidential));
  }

  // Other organisations on the mesh this sender may use.
  #eligible(from, confidential) {
    return [...this.nodes.values()].filter(
      (o) => !o.hub && o.id !== from.id && !o.down && (!confidential || o.confidential),
    );
  }

  // Every node this sender may use right now, in the order the rules use them.
  #reachable(from, confidential) {
    return [from, ...this.#hubs(confidential), ...(this.meshOn ? this.#eligible(from, confidential) : [])].filter(
      (n) => !n.down,
    );
  }

  // Own GPUs first, then the data centre, then the mesh. Returns what went where; no stats.
  #place(from, n, conf, now) {
    let left = n;
    const local = Math.min(left, this.#free(from));
    this.#start(from, from.id, local, conf, now);
    left -= local;

    const hub = [];
    for (const h of this.#hubs(conf)) {
      if (left <= 0) break;
      const k = Math.min(left, this.#free(h));
      if (k <= 0) continue;
      this.#start(h, from.id, k, conf, now);
      hub.push({ to: h.id, n: k });
      left -= k;
    }

    const mesh = [];
    if (left > 0 && this.meshOn) {
      for (const [toId, k] of this.#spread(from, left, conf)) {
        this.#start(this.nodes.get(toId), from.id, k, conf, now);
        mesh.push({ to: toId, n: k });
        left -= k;
      }
    }
    return { local, hub, mesh, refused: left };
  }

  #spread(from, count, confidential) {
    const cands = this.#eligible(from, confidential).map((o) => ({
      id: o.id,
      slots: o.slots,
      used: o.jobs.length,
      add: 0,
      d: distanceKm(from, o),
    }));
    let left = count;
    while (left > 0) {
      let best = null;
      let bestU = Infinity;
      for (const c of cands) {
        if (c.used + c.add >= c.slots) continue;
        const u = (c.used + c.add) / c.slots;
        if (u < bestU - 1e-9 || (Math.abs(u - bestU) <= 1e-9 && c.d < best.d)) {
          best = c;
          bestU = u;
        }
      }
      if (!best) break;
      best.add += 1;
      left -= 1;
    }
    return cands.filter((c) => c.add > 0).map((c) => [c.id, c.add]);
  }

  #start(node, fromId, k, conf, now) {
    for (let i = 0; i < k; i += 1) {
      const factor = 1 - this.jitter + 2 * this.jitter * this.random();
      node.jobs.push({ from: fromId, conf, endAt: now + this.durationMs * factor });
    }
  }
}
