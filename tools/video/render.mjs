// Renders the LinkedIn video (1080 x 1350, 30 frames a second) from recorded takes: opens
// compose.html in headless Chrome, draws every frame with renderAt(t), screenshots it and pipes
// the frames to ffmpeg (H.264, BT.709, fast start).
//
// usage:
//   node render.mjs --outage raw-today --board raw --out hydra.mp4
//   node render.mjs ... --stills 2,10,30 --out stills/       (review single frames)
//   node render.mjs ... --from 30 --to 40 --out part.mp4    (a part of the video, silent)
//   node render.mjs ... --audio-only --video silent.mp4 --out hydra.mp4  (a new soundtrack only)
// The soundtrack is written by audio.mjs on the video's own cues and muxed in (AAC); --no-audio
// leaves it out.
// The takes come from record.mjs: --outage is the "outage" scenario (today, mesh off), --board
// the "phone" scenario; --onboard and --play may take the phone from other phone takes.
// --brand points at public/brand (logo and font).
import puppeteer from 'puppeteer-core';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import { renderAudio } from './audio.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv
    .slice(2)
    .reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') ? true : (all[i + 1] ?? true)]] : acc), []),
);
const takes = { outage: args.outage, board: args.board, play: args.play ?? args.board, onboard: args.onboard ?? args.play ?? args.board };
if (!takes.outage || !takes.board || !args.out) {
  console.error('usage: node render.mjs --outage <take> --board <take> [--play <take>] [--onboard <take>] --out <file.mp4|dir> [--stills t,t] [--from s] [--to s]');
  process.exit(2);
}
const BRAND = path.resolve(args.brand ?? path.join(HERE, '..', '..', 'public', 'brand'));
const FPS = Number(args.fps ?? 30);
const W = 1080;
const H = 1350;

// ---- a small file server: the page, the brand files and the takes -------------------------------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
function within(root, rel) {
  const p = path.resolve(root, rel);
  return p.startsWith(path.resolve(root) + path.sep) ? p : null;
}
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = null;
  if (url === '/favicon.ico') {
    res.writeHead(204).end();
    return;
  }
  if (url === '/compose.html' || url === '/compose.js') file = path.join(HERE, url.slice(1));
  else if (url.startsWith('/brand/')) file = within(BRAND, url.slice(7));
  else {
    const m = url.match(/^\/takes\/(\w+)\/(.+)$/);
    if (m && takes[m[1]]) file = within(path.resolve(takes[m[1]]), m[2]);
  }
  if (!file || !fs.existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const BASE = `http://127.0.0.1:${server.address().port}`;

const cfg = { takes: {} };
for (const [key, dir] of Object.entries(takes)) {
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf8'));
  cfg.takes[key] = { url: `/takes/${key}`, board: s.board, phone: s.phone, events: s.events };
}

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  userDataDir: path.resolve('chrome-profile-compose'),
  args: ['--no-first-run', '--no-default-browser-check', '--force-color-profile=srgb', '--hide-scrollbars'],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/compose.html`, { waitUntil: 'load' });
  const info = await page.evaluate((c) => window.setup(c), cfg);
  console.log('timeline', JSON.stringify(info));
  if (info.tooLong?.length) throw new Error(`captions longer than two lines: ${info.tooLong.join(' | ')}`);
  const clip = { x: 0, y: 0, width: W, height: H };

  const ffmpeg = (list) =>
    new Promise((resolve, reject) => {
      const p = spawn(ffmpegInstaller.path, ['-y', '-loglevel', 'error', ...list], { stdio: ['ignore', 'inherit', 'inherit'] });
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`))));
    });
  const mux = async (video, out) => {
    const wav = `${out}.wav`;
    renderAudio(info.cues, info.duration, wav);
    await ffmpeg(['-i', video, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out]);
    fs.rmSync(wav);
    console.log('wrote', out, 'with sound');
  };

  if (args['audio-only'] !== undefined) {
    await mux(path.resolve(args.video), path.resolve(args.out));
  } else if (args.stills) {
    fs.mkdirSync(args.out, { recursive: true });
    for (const t of args.stills.split(',').map(Number)) {
      await page.evaluate((x) => window.renderAt(x), t);
      const file = path.join(args.out, `still-${t.toFixed(2).padStart(5, '0')}.jpg`);
      fs.writeFileSync(file, await page.screenshot({ type: 'jpeg', quality: 90, clip }));
      console.log(file);
    }
  } else {
    const from = Math.round(Number(args.from ?? 0) * FPS);
    const to = Math.round(Number(args.to ?? info.duration) * FPS);
    const whole = from === 0 && to === Math.round(info.duration * FPS) && args['no-audio'] === undefined;
    const silent = whole ? `${path.resolve(args.out)}.silent.mp4` : path.resolve(args.out);
    const ff = spawn(
      ffmpegInstaller.path,
      [
        '-y', '-loglevel', 'error',
        '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
        '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-profile:v', 'high', '-level', '4.1',
        '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
        '-movflags', '+faststart', silent,
      ],
      { stdio: ['pipe', 'inherit', 'inherit'] },
    );
    const started = Date.now();
    for (let i = from; i < to; i++) {
      await page.evaluate((x) => window.renderAt(x), i / FPS);
      const png = await page.screenshot({ type: 'png', clip, optimizeForSpeed: true });
      if (!ff.stdin.write(png)) await once(ff.stdin, 'drain');
      if ((i - from) % 150 === 0) console.log(`frame ${i - from}/${to - from} at ${((Date.now() - started) / 1000).toFixed(0)} s`);
    }
    ff.stdin.end();
    const [code] = await once(ff, 'close');
    if (code !== 0) throw new Error(`ffmpeg exited with ${code}`);
    console.log('frames', `${to - from} in ${((Date.now() - started) / 1000).toFixed(0)} s`);
    if (whole) {
      await mux(silent, path.resolve(args.out));
      fs.rmSync(silent);
    }
  }
  if (errors.length) {
    console.error('page errors:\n' + errors.join('\n'));
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  server.close();
}
