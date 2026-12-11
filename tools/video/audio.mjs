// The video's soundtrack, written from scratch (no samples, no licence to clear): soft pads, a
// gentle pulse, bells, a whoosh and a deep impact, all placed on the video's own cues. Calm under
// the captions; tense before the strike; dark after the loss; bright once the mesh carries the
// work; warm at the end. renderAudio(cues, seconds, file) writes a 48 kHz stereo WAV.
import fs from 'node:fs';

const SR = 48000;
const BODY_RMS = 0.13; // the level of the mix outside the impact
const TAU = Math.PI * 2;
const midi = (n) => 440 * 2 ** ((n - 69) / 12);

// One cycle of a soft saw: few harmonics, falling fast. "dark" is softer still.
function table(harmonics, fall) {
  const T = 4096;
  const out = new Float32Array(T + 1);
  let peak = 0;
  for (let i = 0; i < T; i++) {
    let v = 0;
    for (let k = 1; k <= harmonics; k++) v += Math.sin((TAU * k * i) / T) / k ** fall;
    out[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  for (let i = 0; i < T; i++) out[i] /= peak;
  out[T] = out[0];
  return out;
}
const WARM = table(8, 1.6);
const DARK = table(5, 2.5);

// A seeded random, so every render sounds the same.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function renderAudio(cues, duration, file) {
  const N = Math.ceil(duration * SR);
  const bus = () => [new Float32Array(N), new Float32Array(N)];
  const music = bus(); // pads, pulse, drone: ducked under the impact
  const musicSend = bus();
  const fx = bus(); // bells, clicks, whoosh, impact
  const fxSend = bus();
  const rand = rng(7);

  const put = (b, send, i, l, r, wet) => {
    if (i < 0 || i >= N) return;
    b[0][i] += l;
    b[1][i] += r;
    send[0][i] += l * wet;
    send[1][i] += r * wet;
  };
  const env = (t, len, attack, release) => {
    if (t < 0 || t > len) return 0;
    const a = t < attack ? 0.5 - 0.5 * Math.cos((Math.PI * t) / attack) : 1;
    const r = t > len - release ? 0.5 - 0.5 * Math.cos((Math.PI * (len - t)) / release) : 1;
    return a * r;
  };

  // ---- instruments --------------------------------------------------------------------------------
  // A pad chord: three slightly detuned voices per note, spread left, centre, right.
  function pad(notes, t0, t1, amp, tone = WARM, attack = 1.4, release = 1.8) {
    const len = t1 - t0;
    const i0 = Math.max(0, Math.floor(t0 * SR));
    const i1 = Math.min(N, Math.ceil(t1 * SR));
    for (const n of notes) {
      for (const [cents, pl, pr] of [[-7, 0.85, 0.25], [0, 0.6, 0.6], [7, 0.25, 0.85]]) {
        const inc = ((midi(n) * 2 ** (cents / 1200)) / SR) * 4096;
        let ph = rand() * 4096;
        for (let i = i0; i < i1; i++) {
          const k = ph | 0;
          const v = tone[k] + (tone[k + 1] - tone[k]) * (ph - k);
          ph += inc;
          if (ph >= 4096) ph -= 4096;
          const e = env(i / SR - t0, len, attack, release) * amp;
          put(music, musicSend, i, v * e * pl, v * e * pr, 0.45);
        }
      }
    }
  }
  // A sub bass under the pad.
  function bass(n, t0, t1, amp) {
    const f = midi(n);
    const len = t1 - t0;
    for (let i = Math.max(0, Math.floor(t0 * SR)); i < Math.min(N, Math.ceil(t1 * SR)); i++) {
      const t = i / SR - t0;
      const v = (Math.sin(TAU * f * t) + 0.25 * Math.sin(TAU * 2 * f * t)) * env(t, len, 0.8, 1.5) * amp;
      put(music, musicSend, i, v, v, 0.1);
    }
  }
  // A soft plucked note.
  function pluck(n, t0, amp, pan = 0.5, decay = 0.32) {
    const f = midi(n);
    const len = decay * 6;
    for (let i = Math.max(0, Math.floor(t0 * SR)); i < Math.min(N, Math.ceil((t0 + len) * SR)); i++) {
      const t = i / SR - t0;
      const e = Math.min(1, t / 0.004) * Math.exp(-t / decay) * amp;
      const v = (Math.sin(TAU * f * t) + 0.3 * Math.sin(TAU * 2 * f * t) + 0.08 * Math.sin(TAU * 3 * f * t)) * e;
      put(music, musicSend, i, v * (1 - pan), v * pan, 0.5);
    }
  }
  // A bell: a few slightly stretched partials that fade at their own pace.
  function bell(n, t0, amp, pan = 0.5) {
    const f = midi(n);
    const parts = [[1, 1, 1.8], [2.01, 0.45, 1.2], [2.99, 0.3, 0.8], [4.17, 0.16, 0.5], [5.43, 0.1, 0.32]];
    for (let i = Math.max(0, Math.floor(t0 * SR)); i < Math.min(N, Math.ceil((t0 + 6) * SR)); i++) {
      const t = i / SR - t0;
      let v = 0;
      for (const [r, a, d] of parts) v += a * Math.sin(TAU * f * r * t) * Math.exp(-t / d);
      v *= Math.min(1, t / 0.002) * amp;
      put(fx, fxSend, i, v * (1 - pan), v * pan, 0.55);
    }
  }
  // A small interface click.
  function click(t0, amp) {
    for (let i = Math.max(0, Math.floor(t0 * SR)); i < Math.min(N, Math.ceil((t0 + 0.06) * SR)); i++) {
      const t = i / SR - t0;
      const v = (Math.sin(TAU * 2600 * t) * Math.exp(-t / 0.012) + (rand() * 2 - 1) * 0.4 * Math.exp(-t / 0.003)) * amp;
      put(fx, fxSend, i, v, v, 0.15);
    }
  }
  // Noise through a band-pass that rises: the missile coming in.
  function whoosh(t0, t1, amp) {
    const len = t1 - t0;
    const st = [[0, 0], [0, 0]];
    for (let i = Math.max(0, Math.floor(t0 * SR)); i < Math.min(N, Math.ceil(t1 * SR)); i++) {
      const t = i / SR - t0;
      const x = t / len;
      const fc = 220 * (2600 / 220) ** x;
      const f = 2 * Math.sin((Math.PI * fc) / SR);
      const q = 0.6;
      const e = x ** 2.2 * Math.min(1, (len - t) / 0.03) * amp;
      const out = [0, 0];
      for (let c = 0; c < 2; c++) {
        const s = st[c];
        const hp = rand() * 2 - 1 - s[0] - q * s[1];
        s[1] += f * hp;
        s[0] += f * s[1];
        out[c] = s[1] * e;
      }
      put(fx, fxSend, i, out[0], out[1], 0.35);
    }
  }
  // The impact: a falling sub, a thud and a burst of low noise, into a long tail.
  function boom(t0, amp) {
    let lp = 0;
    let ph = 0;
    for (let i = Math.max(0, Math.floor(t0 * SR)); i < Math.min(N, Math.ceil((t0 + 5) * SR)); i++) {
      const t = i / SR - t0;
      const f = 34 + 80 * Math.exp(-t / 0.22);
      ph += (TAU * f) / SR;
      const sub = Math.sin(ph) * Math.exp(-t / 0.95);
      const thud = Math.sin(TAU * 68 * t) * Math.exp(-t / 0.14);
      lp += 0.06 * (rand() * 2 - 1 - lp);
      const noise = lp * 3.2 * Math.exp(-t / 0.4);
      const v = (sub + 0.6 * thud + noise) * Math.min(1, t / 0.004) * amp;
      put(fx, fxSend, i, v, v, 0.6);
    }
  }
  // A low drone that breathes: what is left after the loss.
  function drone(notes, t0, t1, amp) {
    const len = t1 - t0;
    for (let i = Math.max(0, Math.floor(t0 * SR)); i < Math.min(N, Math.ceil(t1 * SR)); i++) {
      const t = i / SR - t0;
      const breathe = 0.75 + 0.25 * Math.sin(TAU * 0.18 * t);
      let v = 0;
      for (const n of notes) v += Math.sin(TAU * midi(n) * t);
      v *= env(t, len, 1.6, 1.6) * breathe * amp;
      put(music, musicSend, i, v, v, 0.3);
    }
  }

  // ---- the score ----------------------------------------------------------------------------------
  const C = cues;
  const Bm = [54, 59, 62, 66];
  const G = [55, 59, 62, 66];
  const D = [54, 57, 62, 66];
  const A = [52, 57, 61, 64];
  const Em = [55, 59, 62, 67];
  const Dadd9 = [54, 57, 62, 64, 66];
  const chords = (list, amp, tone) => {
    // Each chord overlaps the next by about two seconds, so the bed never dips between them.
    for (const [notes, root, t0, t1] of list) {
      pad(notes, t0 - 0.3, t1 + 1.6, amp, tone, 1.7, 2.1);
      if (root) bass(root, t0 - 0.2, t1 + 1.0, amp * 1.5);
    }
  };
  const pulse = (t0, t1, list, amp) => {
    const step = 0.375; // eighths at 80 beats a minute
    let k = 0;
    for (let t = t0; t < t1; t += step, k++) {
      const notes = (list.find(([, , a, b]) => t >= a && t < b) ?? list.at(-1))[0];
      const n = notes[[0, 2, 1, 3][k % 4] % notes.length] + 12;
      const swell = Math.min(1, (t - t0) / 2) * Math.min(1, (t1 - t) / 1.5);
      pluck(n, t, amp * (0.65 + 0.35 * (k % 2 === 0)) * swell, k % 2 ? 0.35 : 0.65);
    }
  };

  // Act 1, today: thoughtful, then tense.
  const act1 = [
    [Bm, 35, 0, C.a2 - 1.2],
    [G, 31, C.a2 - 1.2, C.a3 - 1.6],
    [D, 38, C.a3 - 1.6, C.a3 + 1.4],
    [A, 33, C.a3 + 1.4, C.impact1 - 0.25],
  ];
  chords(act1, 0.05, WARM);
  pulse(C.a2, C.impact1 - 1.5, act1, 0.06);
  whoosh(C.impact1 - 1.7, C.impact1, 0.22);
  boom(C.impact1, 0.5);
  // After the loss: dark and low.
  drone([35, 42], C.impact1 + 0.6, C.dip - 0.2, 0.06);
  pad([47, 54, 59, 62], C.impact1 + 1.8, C.dip - 0.2, 0.03, DARK, 2.2, 1.2);

  // Act 2, with Hydra: the switch, then brighter.
  click(C.meshAt, 0.18);
  bell(74, C.meshAt + 0.12, 0.07, 0.4);
  bell(81, C.meshAt + 0.3, 0.06, 0.6);
  const act2 = [
    [D, 38, C.dip + 0.1, C.s2],
    [A, 33, C.s2, C.s3 - 1.2],
    [Bm, 35, C.s3 - 1.2, C.s3],
    [Dadd9, 38, C.s3, C.act2End + 0.6],
  ];
  chords(act2, 0.05, WARM);
  pulse(C.dip + 0.6, C.s3 + 1.5, act2, 0.06);
  bell(78, C.s3 + 0.15, 0.08, 0.5);

  // Act 3, the hard part: pads only, a sparkle as the tiles come in, a bell for the blue tile.
  const act3 = [
    [G, 31, C.act2End + 0.6, C.c2],
    [D, 38, C.c2, C.c3],
    [Em, 40, C.c3, C.ps - 1.5],
    [A, 33, C.ps - 1.5, C.ps + 0.3],
  ];
  chords(act3, 0.045, WARM);
  const sparkle = [74, 76, 78, 81, 83, 86];
  for (let k = 0; k < 34; k++) {
    const t = C.gridFrom + 0.3 + rand() * 1.6;
    bell(sparkle[(rand() * sparkle.length) | 0], t, 0.012 + rand() * 0.012, 0.2 + rand() * 0.6);
  }
  bell(81, C.tileBlue + 0.1, 0.08, 0.5);

  // Act 4, what Hydra does: light and moving; clicks on the phone, a chime when it is live.
  const act4 = [
    [D, 38, C.ps + 0.3, C.ps + 4.3],
    [Bm, 35, C.ps + 4.3, C.ps + 8.3],
    [G, 31, C.ps + 8.3, C.setup[1] - 1.0],
    [A, 33, C.setup[1] - 1.0, C.endpoint + 0.2],
    [Dadd9, 38, C.endpoint + 0.2, C.endCard + 0.8],
  ];
  chords(act4, 0.045, WARM);
  pulse(C.ps + 0.6, C.endCard - 0.4, act4, 0.05);
  for (const t of C.taps) click(t, 0.16);
  const [su0, su1] = C.setup;
  for (let k = 1; k <= 4; k++) click(su0 + ((su1 - su0) * k) / 4.6, 0.09);
  bell(74, C.endpoint + 0.1, 0.07, 0.4);
  bell(81, C.endpoint + 0.28, 0.06, 0.6);
  click(C.flag, 0.1);

  // The end card: one warm chord to close.
  pad([50, 54, 57, 62, 64, 69], C.endCard, duration - 0.2, 0.05, WARM, 1.0, 3.2);
  bass(38, C.endCard, duration - 0.4, 0.07);
  bell(86, C.endCard + 0.4, 0.06, 0.55);

  // ---- mix ----------------------------------------------------------------------------------------
  // The music steps back under the impact and comes back over three seconds.
  for (let i = 0; i < N; i++) {
    const t = i / SR - C.impact1 + 0.05;
    const g = t < 0 || t > 3.5 ? 1 : 0.18 + 0.82 * Math.min(1, t / 3.5) ** 2;
    music[0][i] *= g;
    music[1][i] *= g;
    musicSend[0][i] *= g;
    musicSend[1][i] *= g;
  }
  const wet = freeverb(musicSend[0].map((v, i) => v + fxSend[0][i]), musicSend[1].map((v, i) => v + fxSend[1][i]));
  const out = [new Float32Array(N), new Float32Array(N)];
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < N; i++) out[c][i] = music[c][i] + fx[c][i] + wet[c][i] * 0.32;
  }
  // Level: the body of the mix (all but the impact) to a steady loudness for a feed, about
  // -17 LUFS; a soft limiter with a -1 dBFS ceiling rounds off the impact; a fade at the end.
  let sum = 0;
  let count = 0;
  for (let i = 0; i < N; i += 4) {
    if (Math.abs(i / SR - C.impact1 - 1) < 2.5) continue;
    sum += (out[0][i] ** 2 + out[1][i] ** 2) / 2;
    count++;
  }
  const gain = BODY_RMS / Math.sqrt(sum / count);
  const ceiling = 0.89;
  const fadeFrom = duration - 2.5;
  let peak = 0;
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < N; i++) {
      const t = i / SR;
      const fade = t < fadeFrom ? 1 : Math.max(0, 1 - (t - fadeFrom) / 2.5) ** 2;
      const x = out[c][i] * gain;
      peak = Math.max(peak, Math.abs(x));
      out[c][i] = ceiling * Math.tanh(x / ceiling) * fade;
    }
  }
  writeWav(file, out);
  return { gain, peakBeforeLimit: peak, seconds: duration };
}

// Freeverb: eight combs and four allpasses a side, the right side a little offset.
function freeverb(inL, inR) {
  const scale = SR / 44100;
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const alls = [556, 441, 341, 225];
  const run = (input, spread) => {
    const out = new Float32Array(input.length);
    const cb = combs.map((d) => ({ buf: new Float32Array(Math.round((d + spread) * scale)), i: 0, f: 0 }));
    const ab = alls.map((d) => ({ buf: new Float32Array(Math.round((d + spread) * scale)), i: 0 }));
    const room = 0.86;
    const damp = 0.3;
    for (let n = 0; n < input.length; n++) {
      const x = input[n] * 0.015;
      let y = 0;
      for (const c of cb) {
        const o = c.buf[c.i];
        c.f = o * (1 - damp) + c.f * damp;
        c.buf[c.i] = x + c.f * room;
        c.i = (c.i + 1) % c.buf.length;
        y += o;
      }
      for (const a of ab) {
        const o = a.buf[a.i];
        a.buf[a.i] = y + o * 0.5;
        a.i = (a.i + 1) % a.buf.length;
        y = o - y;
      }
      out[n] = y;
    }
    return out;
  };
  return [run(inL, 0), run(inR, 23)];
}

function writeWav(file, [l, r]) {
  const n = l.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(l[i] * 32767))), 44 + i * 4);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(r[i] * 32767))), 46 + i * 4);
  }
  fs.writeFileSync(file, buf);
}
