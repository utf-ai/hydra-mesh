// The big screen's 3D world: a white scale model of the Netherlands.
//
// Every organisation is a tower of cubes on its town, one cube per GPU, so a tower's height is
// its capacity. A cube lights up when its GPU runs requests: in the town's load colour for its
// own requests, in blue for requests from other organisations. The central data centre is one
// wide block of 300 cubes. Requests fly between towers: along the ground lines to the data
// centre, along the arcs of the mesh between neighbouring towns.
//
// This module only draws. board.js feeds it the server's state and events.

import * as THREE from '/static/vendor/three/three.module.js';
import { RoundedBoxGeometry } from './rounded-box.js';
import { MAP } from '../map-data.js';

// ---- scale and colours -----------------------------------------------------------------------

const S = 0.1; // world units per map pixel: the country is about 85 x 100 units
const LAND_H = 1.2; // thickness of the country
const PLINTH_H = 0.34;
const BASE_Y = LAND_H + PLINTH_H; // cubes stand here
const PITCH = 1.3; // cube spacing
const CUBE = 1.08;
export const PER_GPU = 5;
const DEG = Math.PI / 180;

const C = (hex) => new THREE.Color(hex);
const COL = {
  bg: C('#eef3f9'),
  table: C('#e3eaf4'),
  land: C('#ffffff'),
  idle: C('#f4f6fa'),
  idleHub: C('#dde3ec'),
  off: C('#a3abb8'),
  rubble: C('#687080'),
  dim: C('#e9edf3'),
  low: C('#1fa05a'),
  medium: C('#f6c400'),
  busy: C('#8fb1ee'),
  busyConf: C('#8e9bc6'),
  high: C('#e5383b'),
  open: C('#3674e1'),
  conf: C('#1e3a8a'),
  back: C('#9cb9ee'),
  wire: C('#9dbaec'),
  wireOff: C('#d3d9e2'),
  spoke: C('#bcc6d4'),
  red: C('#e5383b'),
};
const LEVEL = { low: COL.low, medium: COL.medium, high: COL.high };

// The mesh: every town wired to its neighbours. Requests between towns travel these arcs.
export const FABRIC = [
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

// Cameras: the lobby looks down on the map, the game tilts it into a model on a table.
const VIEW = {
  lobby: { tx: 1.5, ty: 0, tz: 3, dist: 218, elev: 70, azim: 0 },
  play: { tx: 3, ty: 1.5, tz: 4.5, dist: 172, elev: 46, azim: -9 },
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t) => 1 - (1 - t) ** 3;
const easeOutBack = (t, s = 1.25) => 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2;
const meshKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function toWorld(id, y = 0) {
  const [mx, my] = MAP.towns[id];
  return new THREE.Vector3((mx - MAP.width / 2) * S, y, (my - MAP.height / 2) * S);
}

// A soft round spot, for smoke, dust and the shadow under each tower.
function spotTexture(inner = 'rgba(255,255,255,1)', outer = 'rgba(255,255,255,0)') {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, inner);
  grd.addColorStop(1, outer);
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// SVG province paths (M, L and Z only) to three.js shapes in the map's own plane.
function provinceShapes(d) {
  const sp = new THREE.ShapePath();
  for (const m of d.matchAll(/([MLZ])([^MLZ]*)/g)) {
    if (m[1] === 'Z') continue;
    const [x, y] = m[2].split(',').map(Number);
    const X = (x - MAP.width / 2) * S;
    const Y = (y - MAP.height / 2) * S;
    if (m[1] === 'M') sp.moveTo(X, Y);
    else sp.lineTo(X, Y);
  }
  return sp.toShapes(true);
}

// ---- a route: one or more curves end to end, walked at constant speed ------------------------

class Route {
  constructor(segs) {
    this.segs = segs; // [{ curve, rev }]
    this.cum = [0];
    for (const s of segs) {
      s.len = s.curve.getLength();
      this.cum.push(this.cum[this.cum.length - 1] + s.len);
    }
    this.len = this.cum[this.cum.length - 1] || 1;
  }

  at(d, pos, tan) {
    let i = 0;
    while (i < this.segs.length - 1 && this.cum[i + 1] < d) i += 1;
    const s = this.segs[i];
    let t = clamp((d - this.cum[i]) / (s.len || 1), 0, 1);
    if (s.rev) t = 1 - t;
    s.curve.getPointAt(t, pos);
    if (tan) {
      s.curve.getTangentAt(t, tan);
      if (s.rev) tan.negate();
    }
    return pos;
  }
}

// ---- the world ----------------------------------------------------------------------------------

export class World {
  constructor(canvas) {
    this.canvas = canvas;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    scene.background = COL.bg.clone();
    scene.fog = new THREE.Fog(COL.bg.clone(), 300, 640);
    this.scene = scene;

    this.camera = new THREE.PerspectiveCamera(26, 16 / 9, 1, 2000);
    this.cam = { ...VIEW.lobby };
    this.camTween = null;
    this.shakeAmp = 0;
    this.drift = 0; // idle sway, on while the game runs
    this.reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    // Light: a soft sky and one key light from the front left, so towers cast long, soft shadows
    // away from the room.
    scene.add(new THREE.HemisphereLight('#ffffff', '#c4d2e8', 1.55));
    const key = new THREE.DirectionalLight('#ffffff', 2.3);
    key.position.set(-80, 150, 95);
    key.castShadow = true;
    key.shadow.mapSize.set(4096, 4096);
    const sc = key.shadow.camera;
    sc.left = -80;
    sc.right = 80;
    sc.top = 80;
    sc.bottom = -80;
    sc.near = 20;
    sc.far = 420;
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.03;
    key.shadow.radius = 4;
    scene.add(key);
    this.key = key;

    this.sites = new Map();
    this.cubes = [];
    this.wires = new Map(); // mesh arcs by key, spokes by 'spoke|town'
    this.graph = new Map();
    this.routes = new Map();
    this.down = new Set();
    this.pulses = [];
    this.sparks = [];
    this.ripples = [];
    this.puffs = [];
    this.debris = null;
    this.missileState = null;
    this.flash = null;
    this.meshOn = true;
    this.started = false;
    this.hubAlive = true;
    this.onFrame = null;
    this.last = performance.now();

    this.#buildTable();
    this.#buildLand();
    this.#buildPools();

    this.resize();
    window.addEventListener('resize', () => this.resize());
    renderer.setAnimationLoop((t) => this.#frame(t));
  }

  // ---- the table and the country ----------------------------------------------------------------

  #buildTable() {
    const table = new THREE.Mesh(
      new THREE.PlaneGeometry(1600, 1600),
      new THREE.MeshStandardMaterial({ color: COL.table, roughness: 1, metalness: 0 }),
    );
    table.rotation.x = -Math.PI / 2;
    table.receiveShadow = true;
    this.scene.add(table);
  }

  #buildLand() {
    const mat = new THREE.MeshStandardMaterial({ color: COL.land, roughness: 0.9, metalness: 0 });
    const bt = 0.1;
    for (const d of MAP.provinces) {
      const shapes = provinceShapes(d);
      const geo = new THREE.ExtrudeGeometry(shapes, {
        depth: LAND_H - 2 * bt,
        bevelEnabled: true,
        bevelThickness: bt,
        bevelSize: 0.16,
        bevelOffset: -0.16,
        bevelSegments: 2,
        curveSegments: 1,
      });
      geo.rotateX(Math.PI / 2);
      geo.translate(0, LAND_H - bt, 0);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
  }

  #buildPools() {
    // Requests in flight: open ones are small blue drops stretched along their way, confidential
    // ones dark blue diamonds, finished results pale blue on their way home.
    const MAXP = 1600;
    const drop = new THREE.InstancedMesh(new THREE.SphereGeometry(0.36, 16, 12), new THREE.MeshBasicMaterial(), MAXP);
    drop.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    drop.setColorAt(0, COL.open);
    drop.instanceColor.setUsage(THREE.DynamicDrawUsage);
    drop.frustumCulled = false;
    drop.count = 0;
    drop.renderOrder = 2;
    this.scene.add(drop);
    this.drops = drop;

    const dia = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.55), new THREE.MeshBasicMaterial({ color: COL.conf }), 800);
    dia.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    dia.frustumCulled = false;
    dia.count = 0;
    dia.renderOrder = 2;
    this.scene.add(dia);
    this.diamonds = dia;

    // Refused requests: small red beads thrown off a tower.
    const beads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.2, 10, 8), new THREE.MeshBasicMaterial({ color: COL.red }), 700);
    beads.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    beads.frustumCulled = false;
    beads.count = 0;
    this.scene.add(beads);
    this.beads = beads;

    this.smokeTex = spotTexture('rgba(255,255,255,0.95)', 'rgba(255,255,255,0)');
    this.shadowTex = spotTexture('rgba(28,40,64,0.34)', 'rgba(28,40,64,0)');
    this.scorchTex = spotTexture('rgba(40,44,52,0.62)', 'rgba(40,44,52,0)');

    this.tmp = {
      m: new THREE.Matrix4(),
      q: new THREE.Quaternion(),
      v: new THREE.Vector3(),
      t: new THREE.Vector3(),
      s: new THREE.Vector3(),
      up: new THREE.Vector3(0, 1, 0),
      c: new THREE.Color(),
    };
  }

  // ---- organisations ------------------------------------------------------------------------------

  // Called once with the server's list: towers, lines to the data centre, the mesh.
  build({ orgs, hubs }) {
    const all = [...hubs.map((h) => ({ ...h, hub: true })), ...orgs];
    let n = 0;
    for (const o of all) n += o.gpus;

    const geo = new RoundedBoxGeometry(CUBE, CUBE, CUBE, 2, 0.13);
    const glow = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    glow.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aGlow', glow);
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.48, metalness: 0 });
    // Lit cubes glow a little in their own colour, so a busy GPU reads as switched on even on
    // its shaded side.
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aGlow;\nvarying float vGlow;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvGlow = aGlow;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vGlow;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += diffuseColor.rgb * vGlow;');
    };
    const mesh = new THREE.InstancedMesh(geo, mat, n);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.setColorAt(0, COL.idle);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(mesh);
    this.cubeMesh = mesh;
    this.glow = glow;

    const plinthMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7, metalness: 0 });
    let start = 0;
    for (const o of all) {
      const site = this.#site(o, start, plinthMat);
      start += o.gpus;
      this.sites.set(o.id, site);
    }
    this.#buildWires(orgs, hubs);
  }

  #site(o, start, plinthMat) {
    const hub = Boolean(o.hub);
    const cols = hub ? 10 : 3;
    const rows = hub ? 6 : 3;
    const floors = Math.ceil(o.gpus / (cols * rows));
    const center = toWorld(o.id, LAND_H);
    const w = cols * PITCH + 0.7;
    const dpt = rows * PITCH + 0.7;

    const plinth = new THREE.Mesh(new RoundedBoxGeometry(w, PLINTH_H * 2, dpt, 2, 0.16), plinthMat);
    plinth.position.set(center.x, LAND_H, center.z); // half sunk into the land
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    this.scene.add(plinth);

    // A soft dark spot under the tower grounds it on the map.
    const spot = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 2.1, dpt * 2.1),
      new THREE.MeshBasicMaterial({ map: this.shadowTex, transparent: true, depthWrite: false, opacity: 0.9 }),
    );
    spot.rotation.x = -Math.PI / 2;
    spot.position.set(center.x, LAND_H + 0.012, center.z);
    spot.renderOrder = 1;
    this.scene.add(spot);

    // A blue frame on the plinth: someone in the room plays this organisation.
    const frame = new THREE.Mesh(
      this.#frameGeo(w + 0.5, dpt + 0.5, 0.2),
      new THREE.MeshBasicMaterial({ color: COL.open, transparent: true, opacity: 0, depthWrite: false }),
    );
    frame.position.set(center.x, LAND_H + 0.02, center.z);
    frame.renderOrder = 1;
    this.scene.add(frame);

    const site = {
      id: o.id,
      name: o.name,
      gpus: o.gpus,
      hub,
      confidential: Boolean(o.confidential),
      center,
      cols,
      rows,
      floors,
      start,
      plinth,
      frame,
      frameOn: 0,
      frameTo: 0,
      built: 0, // 0..1, how much of the tower stands (for the label's height)
      builtTo: 0,
      down: false,
      dim: 0,
      dimTo: 0,
      level: 'idle',
      w,
      dpt,
    };

    for (let k = 0; k < o.gpus; k += 1) {
      const per = cols * rows;
      const f = Math.floor(k / per);
      const r = k % per;
      const x = (r % cols) - (cols - 1) / 2;
      const z = (rows - 1) / 2 - Math.floor(r / cols); // the front row (facing the room) fills first
      const home = new THREE.Vector3(center.x + x * PITCH, BASE_Y + f * PITCH + CUBE / 2, center.z + z * PITCH);
      this.cubes.push({
        site,
        k,
        floor: f,
        home,
        pos: home.clone(),
        quat: new THREE.Quaternion(),
        scale: 0,
        col: (hub ? COL.idleHub : COL.idle).clone(),
        tgt: (hub ? COL.idleHub : COL.idle).clone(),
        glow: 0,
        glowTo: 0,
        anim: null,
      });
    }
    return site;
  }

  // A flat rectangular frame, lying on the ground.
  #frameGeo(w, d, t) {
    const shape = new THREE.Shape();
    const r = 0.5;
    const rr = (s, x, y, ww, hh, rad) => {
      s.moveTo(x + rad, y);
      s.lineTo(x + ww - rad, y);
      s.quadraticCurveTo(x + ww, y, x + ww, y + rad);
      s.lineTo(x + ww, y + hh - rad);
      s.quadraticCurveTo(x + ww, y + hh, x + ww - rad, y + hh);
      s.lineTo(x + rad, y + hh);
      s.quadraticCurveTo(x, y + hh, x, y + hh - rad);
      s.lineTo(x, y + rad);
      s.quadraticCurveTo(x, y, x + rad, y);
    };
    rr(shape, -w / 2, -d / 2, w, d, r);
    const hole = new THREE.Path();
    rr(hole, -w / 2 + t, -d / 2 + t, w - 2 * t, d - 2 * t, Math.max(0.05, r - t));
    shape.holes.push(hole);
    const g = new THREE.ShapeGeometry(shape, 6);
    g.rotateX(-Math.PI / 2);
    return g;
  }

  // ---- lines: to the data centre on the ground, the mesh in arcs ------------------------------

  #buildWires(orgs, hubs) {
    const arcMat = () => new THREE.MeshBasicMaterial({ color: COL.wire, transparent: true, opacity: 0.95 });
    const busyMat = (color) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false });
    const start = (id) => toWorld(id, BASE_Y + 0.7);

    FABRIC.forEach(([a, b], i) => {
      const pa = start(a);
      const pb = start(b);
      const L = pa.distanceTo(pb);
      const apex = BASE_Y + 3.2 + 0.13 * L;
      const mid = pa.clone().add(pb).multiplyScalar(0.5);
      mid.y = 2 * apex - (pa.y + pb.y) / 2;
      const curve = new THREE.QuadraticBezierCurve3(pa, mid, pb);
      this.#wire(meshKey(a, b), curve, [a, b], 0.095, 0.22, arcMat(), busyMat(COL.busy), i);
      const w = curve.getLength();
      for (const [x, y] of [
        [a, b],
        [b, a],
      ]) {
        if (!this.graph.has(x)) this.graph.set(x, []);
        this.graph.get(x).push({ to: y, w });
      }
    });

    for (const h of hubs) {
      orgs.forEach((t, i) => {
        const pa = toWorld(t.id, LAND_H + 0.09);
        const pb = toWorld(h.id, LAND_H + 0.09);
        const curve = new THREE.LineCurve3(pa, pb);
        const mat = new THREE.MeshBasicMaterial({ color: COL.spoke, transparent: true, opacity: 1 });
        this.#wire(`spoke|${t.id}`, curve, [h.id, t.id], 0.07, 0.17, mat, busyMat(COL.busy), i, true);
        // Requests glide just above the line.
        const lifted = new THREE.LineCurve3(pa.clone().setY(LAND_H + 0.55), pb.clone().setY(LAND_H + 0.55));
        this.wires.get(`spoke|${t.id}`).path = lifted;
      });
    }
  }

  #wire(key, curve, ends, r, rb, mat, busy, i, spoke = false) {
    const SEG = spoke ? 40 : 72;
    const RAD = 6;
    const geo = new THREE.TubeGeometry(curve, SEG, r, RAD, false);
    const geoB = new THREE.TubeGeometry(curve, SEG, rb, 8, false);
    const base = new THREE.Mesh(geo, mat);
    const over = new THREE.Mesh(geoB, busy);
    over.renderOrder = 1;
    geo.setDrawRange(0, 0);
    geoB.setDrawRange(0, 0);
    this.scene.add(base, over);
    this.wires.set(key, {
      key,
      curve,
      path: curve,
      ends,
      spoke,
      base,
      over,
      seg: SEG,
      stride: RAD * 6,
      strideB: 8 * 6,
      shown: 0, // 0..1 how much of the line is drawn
      showFrom: 0,
      showTo: 0,
      showT0: 0,
      showDur: 1,
      order: i,
      load: 0,
      loadTo: 0,
      conf: false,
    });
  }

  #reveal(w, to, delay, dur) {
    w.showFrom = w.shown;
    w.showTo = to;
    w.showT0 = performance.now() + delay;
    w.showDur = dur;
  }

  // ---- phases --------------------------------------------------------------------------------

  // Lobby: a map seen from above, only the towers of who joined (and the data centre) stand.
  // Game: the camera tilts, every tower rises, the lines to the data centre and the mesh appear.
  setPhase(started, { instant = false } = {}) {
    const changed = started !== this.started;
    this.started = started;
    this.flyTo(started ? VIEW.play : VIEW.lobby, instant ? 0 : started ? 2600 : 1800);
    this.drift = started ? 1 : 0;
    for (const w of this.wires.values()) {
      if (w.spoke) this.#reveal(w, started && this.hubAlive ? 1 : 0, instant ? -1e4 : started ? 500 + w.order * 70 : 0, instant ? 1 : 900);
      else this.#reveal(w, started && this.meshOn ? 1 : 0, instant ? -1e4 : started ? 1500 + w.order * 85 : w.order * 20, instant ? 1 : 1000);
    }
    if (changed || instant) for (const s of this.sites.values()) this.#ensureBuilt(s, instant);
  }

  setMesh(on, { instant = false } = {}) {
    this.meshOn = on;
    for (const w of this.wires.values()) {
      if (w.spoke) continue;
      this.#reveal(w, this.started && on ? 1 : 0, instant ? -1e4 : on ? w.order * 70 : w.order * 30, instant ? 1 : on ? 950 : 650);
    }
  }

  // Which towers stand: all of them in the game; in the lobby the data centre and every town
  // whose phone has finished its onboarding (connected to Hydra).
  #shouldStand(s) {
    return this.started || s.hub || Boolean(s.claimed && s.ready);
  }

  #ensureBuilt(s, instant = false) {
    const stand = this.#shouldStand(s);
    if (stand && s.builtTo < 1) this.#raise(s, instant);
    if (!stand && s.builtTo > 0) this.#lower(s, instant);
  }

  // Cubes drop in floor by floor.
  #raise(s, instant) {
    s.builtTo = 1;
    const now = performance.now();
    const base = Math.random() * 260;
    for (let i = s.start; i < s.start + s.gpus; i += 1) {
      const c = this.cubes[i];
      if (instant) {
        c.anim = null;
        c.scale = 1;
        c.pos.copy(c.home);
        c.quat.identity();
        continue;
      }
      c.anim = {
        kind: 'drop',
        t0: now + base + c.floor * 95 + (c.k % (s.cols * s.rows)) * 9 + Math.random() * 60,
        dur: 560,
        from: c.home.clone().add(new THREE.Vector3(0, 9 + c.floor * 0.6, 0)),
      };
    }
    if (instant) s.built = 1;
  }

  #lower(s, instant) {
    s.builtTo = 0;
    const now = performance.now();
    for (let i = s.start; i < s.start + s.gpus; i += 1) {
      const c = this.cubes[i];
      if (instant) {
        c.anim = null;
        c.scale = 0;
        continue;
      }
      c.anim = { kind: 'shrink', t0: now + (s.floors - c.floor) * 45, dur: 320, from: c.pos.clone(), s0: c.scale };
    }
    if (instant) s.built = 0;
  }

  // ---- state -------------------------------------------------------------------------------------

  // The server's snapshot: who is claimed, down, how busy, which lines carry what.
  update(snap) {
    this.down = new Set(snap.orgs.filter((o) => o.down).map((o) => o.id));
    const confAt = new Map(); // confidential guests per host
    for (const l of snap.links) if (l.conf) confAt.set(l.to, (confAt.get(l.to) ?? 0) + l.conf);

    for (const o of snap.orgs) {
      const s = this.sites.get(o.id);
      if (!s) continue;
      const wasClaimed = s.claimed;
      s.claimed = o.claimed;
      s.ready = o.ready;
      s.level = o.level;
      if (s.hub) {
        if (o.down && this.hubAlive && !this.missileState && !this.debris) this.#collapse(s, true);
        if (!o.down && !this.hubAlive) this.#rebuildHub(s);
      } else {
        s.down = o.down;
      }
      if (wasClaimed !== s.claimed || s.builtTo !== (this.#shouldStand(s) ? 1 : 0)) this.#ensureBuilt(s);
      s.frameTo = o.claimed && !s.hub ? 1 : 0;
      this.#paint(s, o, confAt.get(o.id) ?? 0);
    }

    // Lines: brighter and wider the more they carry.
    const load = new Map();
    for (const l of snap.links) {
      const r = this.route(l.from, l.to);
      for (const k of r.keys) {
        const e = load.get(k) ?? { n: 0, conf: 0 };
        e.n += l.n;
        e.conf += l.conf;
        load.set(k, e);
      }
    }
    for (const w of this.wires.values()) {
      const e = load.get(w.key);
      w.loadTo = e ? clamp(0.28 + Math.sqrt(e.n / 400), 0.3, 0.95) : 0;
      const conf = Boolean(e) && e.conf === e.n;
      if (conf !== w.conf) {
        w.conf = conf;
        w.over.material.color.copy(conf ? COL.busyConf : COL.busy);
      }
      const dead = w.ends.some((id) => this.down.has(id));
      w.base.material.color.copy(dead ? COL.wireOff : w.spoke ? COL.spoke : COL.wire);
    }
  }

  // Colour the cubes of one tower: own requests at the bottom in the load colour, other
  // organisations' requests above them in blue (confidential ones dark blue).
  #paint(s, o, confGuests) {
    const used = s.down || (s.hub && !this.hubAlive) ? 0 : o.used;
    const lit = Math.min(s.gpus, Math.ceil(used / PER_GPU));
    const own = s.hub ? 0 : Math.min(lit, Math.ceil(o.local / PER_GPU));
    const conf = Math.min(lit - own, Math.ceil(confGuests / PER_GPU));
    const levelCol = LEVEL[o.level] ?? COL.low;
    const now = performance.now();
    for (let k = 0; k < s.gpus; k += 1) {
      const c = this.cubes[s.start + k];
      // A cube that changes from one lit colour to another (own to guest, or a new load level)
      // switches quickly, so red never fades through purple into blue.
      const kind = s.hub && !this.hubAlive ? 'rubble' : s.down ? 'off' : k < own ? 'own' : k < own + conf ? 'conf' : k < lit ? 'open' : 'idle';
      const litNow = kind === 'own' || kind === 'conf' || kind === 'open';
      if (litNow && c.lit && (kind !== c.kind || (kind === 'own' && c.level !== o.level))) c.fast = now + 220;
      c.kind = kind;
      c.lit = litNow;
      c.level = o.level;
      if (s.hub && !this.hubAlive) {
        c.tgt.copy(COL.rubble);
        c.glowTo = 0;
      } else if (s.down) {
        c.tgt.copy(COL.off);
        c.glowTo = 0;
      } else if (k < own) {
        c.tgt.copy(levelCol);
        c.glowTo = 0.42;
      } else if (k < own + conf) {
        c.tgt.copy(COL.conf);
        c.glowTo = 0.35;
      } else if (k < lit) {
        c.tgt.copy(COL.open);
        c.glowTo = 0.42;
      } else {
        c.tgt.copy(s.hub ? COL.idleHub : COL.idle);
        c.glowTo = 0;
      }
    }
  }

  // While a confidential batch spreads, fade the towers it may not use.
  dimExcept(senderId, ms = 3600) {
    for (const s of this.sites.values()) s.dimTo = s.id !== senderId && !s.confidential ? 1 : 0;
    clearTimeout(this.dimTimer);
    this.dimTimer = setTimeout(() => {
      for (const s of this.sites.values()) s.dimTo = 0;
    }, ms);
  }

  isDim(id) {
    return (this.sites.get(id)?.dimTo ?? 0) > 0;
  }

  // ---- routes --------------------------------------------------------------------------------------

  // Straight down the line to or from the data centre; between towns the shortest way along the
  // mesh, never through a town that is down.
  route(from, to) {
    const key = `${from}>${to}#${[...this.down].sort().join(',')}`;
    const hit = this.routes.get(key);
    if (hit) return hit;
    const fs = this.sites.get(from);
    const ts = this.sites.get(to);
    let segs = [];
    let keys = [];
    if (fs?.hub || ts?.hub) {
      const town = fs?.hub ? to : from;
      const w = this.wires.get(`spoke|${town}`);
      if (w) {
        // spoke paths run town -> hub
        segs = [{ curve: w.path, rev: Boolean(fs?.hub) }];
        keys = [w.key];
      }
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
        for (const e of this.graph.get(u) ?? []) {
          if (e.to !== to && this.down.has(e.to)) continue;
          if (d + e.w < (best.get(e.to) ?? Infinity)) {
            best.set(e.to, d + e.w);
            prev.set(e.to, u);
          }
        }
      }
      if (best.has(to) && from !== to) {
        const ids = [to];
        for (let c = to; c !== from; ) {
          c = prev.get(c);
          ids.unshift(c);
        }
        for (let i = 1; i < ids.length; i += 1) {
          const w = this.wires.get(meshKey(ids[i - 1], ids[i]));
          segs.push({ curve: w.curve, rev: w.ends[0] !== ids[i - 1] });
          keys.push(w.key);
        }
      }
    }
    if (!segs.length) {
      const a = toWorld(from, BASE_Y + 0.7);
      const b = toWorld(to, BASE_Y + 0.7);
      const mid = a.clone().add(b).multiplyScalar(0.5).setY(BASE_Y + 8);
      segs = [{ curve: new THREE.QuadraticBezierCurve3(a, mid, b), rev: false }];
    }
    const r = new Route(segs);
    r.keys = keys;
    this.routes.set(key, r);
    return r;
  }

  // ---- effects -------------------------------------------------------------------------------------

  // Requests travelling from one tower to another. kind: open, conf or back (results home).
  flow(fromId, toId, n, kind, delay = 0) {
    if (!this.sites.has(fromId) || !this.sites.has(toId) || n <= 0 || fromId === toId) return;
    const r = this.route(fromId, toId);
    const back = kind === 'back';
    const count = back ? clamp(Math.round(n / 20), 1, 6) : clamp(Math.round(n / 5), 1, 26);
    const dur = (back ? 1100 : 900) + r.len * (back ? 34 : 26);
    const t0 = performance.now() + delay;
    for (let i = 0; i < count; i += 1) {
      this.pulses.push({ r, to: toId, kind, t0: t0 + i * (back ? 95 : 48) + Math.random() * 40, dur: dur * (0.94 + Math.random() * 0.12), spin: Math.random() * 6 });
    }
  }

  // A ring spreading on the ground around a tower.
  ripple(id, color, { grow = 6, dur = 900, delay = 0, width = 0.5, opacity = 0.9 } = {}) {
    const s = this.sites.get(id);
    if (!s) return;
    const r0 = Math.max(s.w, s.dpt) * 0.62;
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(1 - width / (r0 + grow), 1, 72).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: C(color), transparent: true, opacity: 0, depthWrite: false }),
    );
    mesh.position.set(s.center.x, LAND_H + 0.05, s.center.z);
    mesh.renderOrder = 1;
    this.scene.add(mesh);
    this.ripples.push({ mesh, r0, r1: r0 + grow, t0: performance.now() + delay, dur, opacity });
  }

  // Refused or lost requests: red beads thrown off the top of a tower.
  spark(id, n, spread = 1) {
    const s = this.sites.get(id);
    if (!s) return;
    const top = this.anchorY(s);
    const now = performance.now();
    // A town that keeps refusing throws a few beads now and then, not a constant shower.
    if (spread <= 1 && now - (s.lastSpark ?? 0) < 420) return;
    s.lastSpark = now;
    const k = clamp(Math.ceil(n / 6), 4, 40);
    for (let i = 0; i < k; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const sp = (2.5 + Math.random() * 4.5) * spread;
      this.sparks.push({
        p: new THREE.Vector3(s.center.x + Math.cos(a) * 0.8, top - 0.6, s.center.z + Math.sin(a) * 0.8),
        v: new THREE.Vector3(Math.cos(a) * sp, 6 + Math.random() * 7 * spread, Math.sin(a) * sp),
        t0: now + Math.random() * 160,
        life: 1100 + Math.random() * 500,
      });
    }
  }

  // A tower shudders: refused work, or taken offline.
  shudder(id) {
    const s = this.sites.get(id);
    if (!s) return;
    s.shudder = performance.now();
  }

  shake(amp = 1.2) {
    if (this.reduced) return;
    this.shakeAmp = Math.max(this.shakeAmp, amp);
  }

  // ---- the missile ---------------------------------------------------------------------------------

  // From high up beyond the north east, curving down onto the data centre. onHit runs at impact.
  missile(id, onHit) {
    const s = this.sites.get(id);
    if (!s || this.missileState) return;
    const top = new THREE.Vector3(s.center.x, BASE_Y + s.floors * PITCH, s.center.z);
    const from = top.clone().add(new THREE.Vector3(46, 36, -6));
    const ctrl = top.clone().add(new THREE.Vector3(24, 42, 2));
    const curve = new THREE.QuadraticBezierCurve3(from, ctrl, top);

    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.55, 0.55, 5, 18),
      new THREE.MeshStandardMaterial({ color: '#2f3846', roughness: 0.45, metalness: 0.2 }),
    );
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.8, 18), new THREE.MeshStandardMaterial({ color: '#e5383b', roughness: 0.5 }));
    nose.position.y = 3.4;
    g.add(body, nose);
    for (let i = 0; i < 4; i += 1) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.3, 1.1), body.material);
      fin.position.set(0, -1.9, 0);
      fin.rotation.y = (i * Math.PI) / 2;
      fin.translateZ(0.7);
      g.add(fin);
    }
    g.traverse((m) => {
      if (m.isMesh) m.castShadow = false;
    });
    this.scene.add(g);
    this.missileState = { id, curve, g, t0: performance.now(), dur: 1900, onHit, lastPuff: 0 };

    // A red target ring closes in on the data centre while the missile falls.
    const reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.965, 1, 120).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: COL.red, transparent: true, opacity: 0, depthWrite: false }),
    );
    reticle.position.set(s.center.x, LAND_H + 0.06, s.center.z);
    reticle.renderOrder = 2;
    this.scene.add(reticle);
    this.reticle = { mesh: reticle, t0: performance.now(), dur: 1900, r0: 26, r1: Math.max(s.w, s.dpt) * 0.66 };

    // The camera leans towards the target while it falls.
    this.flyTo(this.#focusView(s), 1600);
  }

  #focusView(s) {
    const v = { ...VIEW.play };
    v.tx = lerp(v.tx, s.center.x, 0.3);
    v.tz = lerp(v.tz, s.center.z, 0.3);
    v.dist *= 0.88;
    v.elev = 45;
    v.azim = -4;
    return v;
  }

  #impact(s) {
    const now = performance.now();
    const at = new THREE.Vector3(s.center.x, BASE_Y + 2, s.center.z);
    // A short warm flash.
    const flash = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 16),
      new THREE.MeshBasicMaterial({ color: '#ffd9a1', transparent: true, opacity: 0.95, depthWrite: false }),
    );
    flash.position.copy(at);
    this.scene.add(flash);
    this.flash = { mesh: flash, t0: now, dur: 650 };
    this.exposureKick = now;
    // Shock waves over the land.
    this.ripple(s.id, '#e5383b', { grow: 42, dur: 1500, width: 0.9, opacity: 0.85 });
    this.ripple(s.id, '#7a828f', { grow: 70, dur: 2300, delay: 140, width: 0.6, opacity: 0.5 });
    // Dust.
    for (let i = 0; i < 46; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 6;
      this.#puff(
        new THREE.Vector3(s.center.x + Math.cos(a) * r, BASE_Y + Math.random() * 4, s.center.z + Math.sin(a) * r),
        new THREE.Vector3(Math.cos(a) * (2 + Math.random() * 5), 2.5 + Math.random() * 4, Math.sin(a) * (2 + Math.random() * 5)),
        { color: i % 3 ? '#9aa1ad' : '#6b7280', size: 3 + Math.random() * 3, grow: 9 + Math.random() * 6, life: 2200 + Math.random() * 1600, opacity: 0.55 },
      );
    }
    this.shake(1.6);
    this.#collapse(s, false);
    this.spark(s.id, 200, 1.6);
  }

  // The data centre falls apart: its cubes fly off and lie scattered and dark.
  #collapse(s, instant) {
    this.hubAlive = false;
    const now = performance.now();
    const pieces = [];
    for (let i = s.start; i < s.start + s.gpus; i += 1) {
      const c = this.cubes[i];
      const off = c.home.clone().sub(s.center);
      off.y = 0;
      const dir = off.lengthSq() > 0.01 ? off.normalize() : new THREE.Vector3(Math.random() - 0.5, 0, Math.random() - 0.5).normalize();
      const sp = 2 + Math.random() * 6;
      const rest = new THREE.Vector3(
        s.center.x + dir.x * (2.5 + Math.random() * 7) + (Math.random() - 0.5) * 3,
        LAND_H + CUBE / 2,
        s.center.z + dir.z * (2.5 + Math.random() * 7) + (Math.random() - 0.5) * 3,
      );
      const yaw = new THREE.Quaternion().setFromAxisAngle(this.tmp.up, Math.random() * Math.PI * 2);
      if (instant) {
        c.anim = null;
        c.pos.copy(rest);
        c.quat.copy(yaw);
        c.scale = 0.92;
        c.col.copy(COL.rubble);
        c.tgt.copy(COL.rubble);
        continue;
      }
      c.anim = {
        kind: 'fly',
        t0: now + Math.random() * 60,
        v: new THREE.Vector3(dir.x * sp, 6 + Math.random() * 9 + c.floor * 1.2, dir.z * sp),
        w: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(14),
        yaw,
        bounces: 0,
      };
      c.col.copy(C('#ffb26b'));
      c.glow = 0.9;
      pieces.push(c);
    }
    this.debris = { site: s, t0: now };
    if (!this.scorch) {
      const scorch = new THREE.Mesh(
        new THREE.PlaneGeometry(36, 36),
        new THREE.MeshBasicMaterial({ map: this.scorchTex, transparent: true, depthWrite: false, opacity: 0 }),
      );
      scorch.rotation.x = -Math.PI / 2;
      scorch.renderOrder = 1;
      this.scene.add(scorch);
      this.scorch = scorch;
    }
    this.scorch.position.set(s.center.x, LAND_H + 0.02, s.center.z);
    this.scorchTo = 1;
    if (instant) this.scorch.material.opacity = 1;
    for (const w of this.wires.values()) if (w.spoke) this.#reveal(w, 0, instant ? -1e4 : 200 + w.order * 40, instant ? 1 : 700);
  }

  // Back to the lobby: the data centre rebuilds itself.
  #rebuildHub(s) {
    this.hubAlive = true;
    this.debris = null;
    const now = performance.now();
    for (let i = s.start; i < s.start + s.gpus; i += 1) {
      const c = this.cubes[i];
      c.anim = { kind: 'return', t0: now + c.floor * 80 + Math.random() * 500, dur: 900, from: c.pos.clone(), q0: c.quat.clone() };
    }
    this.scorchTo = 0;
    for (const w of this.wires.values()) if (w.spoke) this.#reveal(w, this.started ? 1 : 0, 400 + w.order * 40, 800);
  }

  #puff(p, v, { color = '#9aa1ad', size = 2, grow = 6, life = 1600, opacity = 0.5 } = {}) {
    const mat = new THREE.SpriteMaterial({ map: this.smokeTex, color: C(color), transparent: true, depthWrite: false, opacity: 0 });
    const sp = new THREE.Sprite(mat);
    sp.position.copy(p);
    sp.scale.setScalar(size);
    sp.renderOrder = 3;
    this.scene.add(sp);
    this.puffs.push({ sp, v, t0: performance.now(), life, size, grow, opacity });
  }

  // ---- camera -------------------------------------------------------------------------------------

  flyTo(view, ms) {
    if (!ms) {
      Object.assign(this.cam, view);
      this.camTween = null;
      return;
    }
    this.camTween = { from: { ...this.cam }, to: { ...view }, t0: performance.now(), dur: ms };
  }

  back(ms = 2200) {
    this.flyTo(this.started ? VIEW.play : VIEW.lobby, ms);
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.width = w;
    this.height = h;
  }

  #placeCamera(now, dt) {
    if (this.camTween) {
      const T = this.camTween;
      const p = clamp((now - T.t0) / T.dur, 0, 1);
      const e = easeInOut(p);
      for (const k of Object.keys(T.to)) this.cam[k] = lerp(T.from[k], T.to[k], e);
      if (p >= 1) this.camTween = null;
    }
    const c = this.cam;
    // Narrower screens step back so the whole country stays in view.
    const narrow = Math.max(0, 16 / 9 - this.camera.aspect);
    const fit = Math.max(1, 16 / 9 / this.camera.aspect) ** 1.02;
    // and slide the country right, clear of the numbers on the left.
    const tx = c.tx - narrow * 18;
    const sway = this.reduced ? 0 : this.drift * Math.sin(now / 9000) * 1.6;
    const el = c.elev * DEG;
    const az = (c.azim + sway) * DEG;
    const d = c.dist * fit;
    const cam = this.camera;
    const tz = c.tz - narrow * 9;
    cam.position.set(tx + d * Math.cos(el) * Math.sin(az), c.ty + d * Math.sin(el), tz + d * Math.cos(el) * Math.cos(az));
    const look = this.tmp.t.set(tx, c.ty, tz);
    if (this.shakeAmp > 0.01) {
      const a = this.shakeAmp;
      cam.position.x += (Math.random() - 0.5) * a;
      cam.position.y += (Math.random() - 0.5) * a;
      look.x += (Math.random() - 0.5) * a * 0.6;
      this.shakeAmp *= Math.exp(-dt * 5.5);
    }
    cam.lookAt(look);
  }

  // ---- labels ------------------------------------------------------------------------------------

  anchorY(s) {
    if (s.hub && !this.hubAlive) return BASE_Y + 1.2;
    return BASE_Y + 0.25 + s.built * s.floors * PITCH;
  }

  // The data centre destroyed without a missile in view (a second screen, or a late join).
  destroy(id) {
    const s = this.sites.get(id);
    if (!s || !this.hubAlive || this.missileState) return;
    this.#impact(s);
  }

  get missileFlying() {
    return Boolean(this.missileState);
  }

  // Where a tower's label goes on screen, in CSS pixels.
  screenOf(id, lift = 0.9, side = 0) {
    const s = this.sites.get(id);
    if (!s) return null;
    const v = this.tmp.v.set(s.center.x + side * (s.w / 2 + 0.5), this.anchorY(s) + lift, s.center.z).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.width, y: ((1 - v.y) / 2) * this.height, z: v.z };
  }

  // The tower under a point on the screen, if any.
  pick(x, y) {
    const ndc = new THREE.Vector2((x / this.width) * 2 - 1, -(y / this.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    let best = null;
    let bestD = Infinity;
    for (const s of this.sites.values()) {
      const h = this.anchorY(s) + 0.5;
      const box = new THREE.Box3(
        new THREE.Vector3(s.center.x - s.w / 2, LAND_H, s.center.z - s.dpt / 2),
        new THREE.Vector3(s.center.x + s.w / 2, h, s.center.z + s.dpt / 2),
      );
      const hit = ray.ray.intersectBox(box, this.tmp.s);
      if (hit) {
        const d = hit.distanceTo(ray.ray.origin);
        if (d < bestD) {
          bestD = d;
          best = s.id;
        }
      }
    }
    return best;
  }

  // ---- the frame loop ------------------------------------------------------------------------------

  #frame(now) {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const k = 1 - Math.exp(-dt * 12);
    const kFast = 1 - Math.exp(-dt * 40);
    const T = this.tmp;

    // Missile in flight, then the impact.
    const M = this.missileState;
    if (M) {
      const p = clamp((now - M.t0) / M.dur, 0, 1);
      const e = p * p * (1.6 - 0.6 * p); // speeds up on the way down
      M.curve.getPointAt(e, M.g.position);
      M.curve.getTangentAt(e, T.t);
      M.g.quaternion.setFromUnitVectors(T.up, T.t);
      if (now - M.lastPuff > 22) {
        M.lastPuff = now;
        this.#puff(M.g.position.clone().addScaledVector(T.t, -1.6), new THREE.Vector3(0, 0.3, 0), {
          color: '#98a1af',
          size: 1.7,
          grow: 4.6,
          life: 1400,
          opacity: 0.55,
        });
      }
      if (p >= 1) {
        this.scene.remove(M.g);
        this.missileState = null;
        const s = this.sites.get(M.id);
        this.#impact(s);
        M.onHit?.();
        setTimeout(() => this.back(2600), 1900);
      }
    }

    if (this.reticle) {
      const R = this.reticle;
      const p = clamp((now - R.t0) / R.dur, 0, 1);
      R.mesh.scale.setScalar(lerp(R.r0, R.r1, easeOut(p)));
      const blink = p > 0.6 ? 0.7 + 0.3 * Math.sin(now / 45) : 1;
      R.mesh.material.opacity = Math.min(1, p * 3) * 0.9 * blink;
      if (p >= 1) {
        this.scene.remove(R.mesh);
        R.mesh.geometry.dispose();
        R.mesh.material.dispose();
        this.reticle = null;
      }
    }

    // Exposure: a brief overexposure at impact reads as a flash.
    if (this.exposureKick) {
      const p = (now - this.exposureKick) / 700;
      this.renderer.toneMappingExposure = p >= 1 ? 1 : 1 + 0.75 * (1 - p) ** 2;
      if (p >= 1) this.exposureKick = 0;
    }
    if (this.flash) {
      const F = this.flash;
      const p = clamp((now - F.t0) / F.dur, 0, 1);
      F.mesh.scale.setScalar(1 + easeOut(p) * 15);
      F.mesh.material.opacity = 0.95 * (1 - p) ** 1.5;
      if (p >= 1) {
        this.scene.remove(F.mesh);
        F.mesh.geometry.dispose();
        F.mesh.material.dispose();
        this.flash = null;
      }
    }
    if (this.scorch) {
      const o = this.scorch.material.opacity;
      this.scorch.material.opacity = o + ((this.scorchTo ?? 0) - o) * (1 - Math.exp(-dt * 2));
    }

    // Towers: cubes animate, colours ease to their targets.
    for (const s of this.sites.values()) {
      s.built += (s.builtTo - s.built) * (1 - Math.exp(-dt * 3.2));
      s.frameOn += (s.frameTo - s.frameOn) * k;
      s.frame.material.opacity = s.frameOn * 0.95;
      s.dim += (s.dimTo - s.dim) * (1 - Math.exp(-dt * 6));
    }
    const mesh = this.cubeMesh;
    if (mesh) {
      for (let i = 0; i < this.cubes.length; i += 1) {
        const c = this.cubes[i];
        const s = c.site;
        if (c.anim) this.#animateCube(c, now, dt);
        // colour
        T.c.copy(c.tgt);
        if (s.dim > 0.01) T.c.lerp(COL.dim, s.dim * 0.8);
        c.col.lerp(T.c, c.fast > now ? kFast : k);
        c.glow += (c.glowTo * (1 - s.dim) - c.glow) * k;
        mesh.setColorAt(i, c.col);
        this.glow.array[i] = c.glow;
        // place
        let x = c.pos.x;
        let z = c.pos.z;
        if (s.shudder && !c.anim) {
          const q = (now - s.shudder) / 600;
          if (q < 1) {
            const amp = 0.22 * (1 - q) * (c.floor + 1) * 0.35;
            x += Math.sin(q * 40) * amp;
            z += Math.cos(q * 33) * amp * 0.5;
          }
        }
        T.v.set(x, c.pos.y, z);
        T.s.setScalar(c.scale);
        T.m.compose(T.v, c.quat, T.s);
        mesh.setMatrixAt(i, T.m);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      this.glow.needsUpdate = true;
    }

    // Lines: drawn in, carrying load.
    for (const w of this.wires.values()) {
      const p = clamp((now - w.showT0) / w.showDur, 0, 1);
      w.shown = lerp(w.showFrom, w.showTo, easeInOut(p));
      const segs = Math.round(w.shown * w.seg);
      w.base.geometry.setDrawRange(0, segs * w.stride);
      w.over.geometry.setDrawRange(0, segs * w.strideB);
      w.load += (w.loadTo - w.load) * (1 - Math.exp(-dt * 4));
      w.over.material.opacity = w.shown > 0.98 ? w.load : 0;
      w.base.visible = segs > 0;
      w.over.visible = segs > 0 && w.load > 0.01;
    }

    this.#drawPulses(now);
    this.#drawSparks(now, dt);
    this.#drawRipples(now);
    this.#drawPuffs(now, dt);
    this.#placeCamera(now, dt);
    this.renderer.render(this.scene, this.camera);
    this.onFrame?.(now);
  }

  #animateCube(c, now, dt) {
    const A = c.anim;
    if (now < A.t0) {
      if (A.kind === 'drop') c.scale = 0;
      return;
    }
    if (A.kind === 'drop') {
      const p = clamp((now - A.t0) / A.dur, 0, 1);
      c.pos.lerpVectors(A.from, c.home, easeOutBack(p, 0.9));
      c.scale = lerp(0.55, 1, easeOut(Math.min(1, p * 1.6)));
      c.quat.identity();
      if (p >= 1) {
        c.anim = null;
        c.pos.copy(c.home);
        c.scale = 1;
      }
    } else if (A.kind === 'shrink') {
      const p = clamp((now - A.t0) / A.dur, 0, 1);
      c.scale = A.s0 * (1 - easeOut(p));
      if (p >= 1) {
        c.anim = null;
        c.scale = 0;
        c.pos.copy(c.home);
      }
    } else if (A.kind === 'fly') {
      const floorY = LAND_H + CUBE / 2;
      A.v.y -= 32 * dt;
      c.pos.addScaledVector(A.v, dt);
      const spin = this.tmp.q.setFromEuler(new THREE.Euler(A.w.x * dt, A.w.y * dt, A.w.z * dt));
      c.quat.multiply(spin);
      if (c.pos.y <= floorY) {
        c.pos.y = floorY;
        A.bounces += 1;
        A.v.y = Math.abs(A.v.y) * 0.28;
        A.v.x *= 0.55;
        A.v.z *= 0.55;
        A.w.multiplyScalar(0.4);
        if (A.bounces >= 3 || Math.abs(A.v.y) < 0.8) {
          c.anim = { kind: 'settle', t0: now, dur: 260, q0: c.quat.clone(), yaw: A.yaw };
        }
      }
      c.scale = 0.92;
      c.tgt.copy(COL.rubble);
      c.glowTo = 0;
    } else if (A.kind === 'settle') {
      const p = clamp((now - A.t0) / A.dur, 0, 1);
      c.quat.slerpQuaternions(A.q0, A.yaw, easeOut(p));
      c.pos.y = LAND_H + (CUBE / 2) * 0.92;
      if (p >= 1) c.anim = null;
    } else if (A.kind === 'return') {
      const p = clamp((now - A.t0) / A.dur, 0, 1);
      const e = easeInOut(p);
      c.pos.lerpVectors(A.from, c.home, e);
      c.pos.y += Math.sin(p * Math.PI) * 8;
      c.quat.slerpQuaternions(A.q0, this.tmp.q.identity(), e);
      c.scale = lerp(0.92, 1, e);
      if (p >= 1) {
        c.anim = null;
        c.pos.copy(c.home);
        c.quat.identity();
        c.scale = 1;
      }
    }
  }

  #drawPulses(now) {
    const T = this.tmp;
    let nd = 0;
    let nc = 0;
    const keep = [];
    for (const pt of this.pulses) {
      const p = (now - pt.t0) / pt.dur;
      if (p >= 1) {
        this.arrived?.(pt.to, pt.kind, now);
        continue;
      }
      keep.push(pt);
      if (p < 0) continue;
      const e = easeInOut(p);
      pt.r.at(e * pt.r.len, T.v, T.t);
      if (pt.kind === 'conf') {
        if (nc >= this.diamonds.instanceMatrix.count) continue;
        T.q.setFromAxisAngle(T.up, pt.spin + now / 300);
        T.s.setScalar(1);
        T.m.compose(T.v, T.q, T.s);
        this.diamonds.setMatrixAt(nc, T.m);
        nc += 1;
      } else {
        if (nd >= this.drops.instanceMatrix.count) continue;
        const back = pt.kind === 'back';
        // Stretch along the way it travels: faster mid-flight, rounder at the ends.
        const speed = Math.sin(p * Math.PI);
        T.q.setFromUnitVectors(T.up, T.t.normalize());
        const r = back ? 0.62 : 1;
        T.s.set(r, r * (1 + speed * (back ? 0.8 : 1.9)), r);
        T.m.compose(T.v, T.q, T.s);
        this.drops.setMatrixAt(nd, T.m);
        this.drops.setColorAt(nd, back ? COL.back : COL.open);
        nd += 1;
      }
    }
    this.pulses = keep;
    this.drops.count = nd;
    this.diamonds.count = nc;
    this.drops.instanceMatrix.needsUpdate = true;
    if (this.drops.instanceColor) this.drops.instanceColor.needsUpdate = true;
    this.diamonds.instanceMatrix.needsUpdate = true;
  }

  #drawSparks(now, dt) {
    const T = this.tmp;
    let n = 0;
    this.sparks = this.sparks.filter((sp) => {
      const age = now - sp.t0;
      if (age >= sp.life) return false;
      if (age < 0) return true;
      sp.v.y -= 22 * dt;
      sp.p.addScaledVector(sp.v, dt);
      if (sp.p.y < LAND_H + 0.2) {
        sp.p.y = LAND_H + 0.2;
        sp.v.multiplyScalar(0.3);
      }
      if (n < this.beads.instanceMatrix.count) {
        const f = 1 - age / sp.life;
        T.s.setScalar(0.4 + f * 0.9);
        T.q.identity();
        T.m.compose(sp.p, T.q, T.s);
        this.beads.setMatrixAt(n, T.m);
        n += 1;
      }
      return true;
    });
    this.beads.count = n;
    this.beads.instanceMatrix.needsUpdate = true;
  }

  #drawRipples(now) {
    this.ripples = this.ripples.filter((r) => {
      const p = (now - r.t0) / r.dur;
      if (p >= 1) {
        this.scene.remove(r.mesh);
        r.mesh.geometry.dispose();
        r.mesh.material.dispose();
        return false;
      }
      if (p < 0) return true;
      const e = easeOut(p);
      r.mesh.scale.setScalar(lerp(r.r0, r.r1, e));
      r.mesh.material.opacity = r.opacity * (1 - p) ** 1.2;
      return true;
    });
  }

  #drawPuffs(now, dt) {
    this.puffs = this.puffs.filter((f) => {
      const p = (now - f.t0) / f.life;
      if (p >= 1) {
        this.scene.remove(f.sp);
        f.sp.material.dispose();
        return false;
      }
      f.sp.position.addScaledVector(f.v, dt);
      f.v.multiplyScalar(Math.exp(-dt * 1.4));
      f.sp.scale.setScalar(f.size + f.grow * easeOut(p));
      f.sp.material.opacity = f.opacity * Math.min(1, p * 8) * (1 - p) ** 1.4;
      return true;
    });
  }
}
