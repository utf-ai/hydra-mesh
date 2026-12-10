// The 3D big screen, played headlessly: lobby, start, overflow, missile, mesh off and on.
// usage: HYDRA_PASSWORD=... node show.mjs <baseUrl> <outDir> [quick|story|pop|sizes|ten] [gpu|swift]
import puppeteer from 'puppeteer-core';
import { io } from 'socket.io-client';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const PASSWORD = process.env.HYDRA_PASSWORD;
if (!PASSWORD) {
  console.error('Set HYDRA_PASSWORD to the presenter password first.');
  process.exit(2);
}
const BASE = process.argv[2] ?? 'http://localhost:3123';
const OUT = path.resolve(process.argv[3] ?? 'v3d');
const MODE = process.argv[4] ?? 'quick';
const GL = process.argv[5] ?? 'gpu';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const glArgs =
  GL === 'gpu'
    ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl'];
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  userDataDir: path.resolve('chrome-profile-3d'),
  args: ['--no-first-run', '--no-default-browser-check', '--force-color-profile=srgb', ...glArgs],
});
const errors = [];
async function newPage(name, viewport) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(viewport);
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warn' || m.type() === 'warning') errors.push(`[${name}] ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
  page.on('dialog', (d) => d.accept());
  return page;
}
const shot = async (page, name) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  log('shot', name);
};

async function bot(orgId) {
  const s = io(BASE, { transports: ['websocket'], forceNew: true });
  await new Promise((r) => s.once('connect', r));
  await new Promise((r) => s.emit('hello', { token: `bot-${crypto.randomUUID()}` }, r));
  const res = await new Promise((r) => s.emit('claim', { orgId }, r));
  if (!res.ok) throw new Error(`claim ${orgId}: ${res.reason}`);
  await new Promise((r) => s.emit('onboarded', r));
  let stop = false;
  const send = (kind, confidential = false) => new Promise((done) => s.emit('send', { kind, confidential }, done));
  return {
    send,
    // A person mashing Send about 8 times a second, and Burst whenever it lights up.
    mash: async (ms, { burst = true, confidential = false } = {}) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !stop) {
        if (burst) await send('burst', confidential);
        await send('tap', confidential);
        await sleep(125);
      }
    },
    close: () => {
      stop = true;
      s.disconnect();
    },
  };
}

const admin = (page, ev, payload) => page.evaluate((e, p) => window.__hydraSocket?.emit(e, p), ev, payload);

try {
  const board = await newPage('board', { width: 1920, height: 1080, deviceScaleFactor: 1 });
  await board.goto(BASE, { waitUntil: 'domcontentloaded' });
  await board.click('#admin-open');
  await board.type('#admin-pass', PASSWORD);
  await Promise.all([board.waitForNavigation({ waitUntil: 'domcontentloaded' }), board.click('#admin-go')]);
  await board.waitForSelector('#scene');
  const info = await board.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return { url: location.pathname, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : String(gl) };
  });
  log('board', info);
  await sleep(1200);
  for (const act of ['resetAll']) {
    await board.click('#more');
    await board.click(`#menu [data-act="${act}"]`);
    await sleep(400);
  }
  await sleep(2500);
  await shot(board, '01-lobby-empty');

  const bots = {};
  const ids = MODE === 'ten' ? ['amsterdam', 'utrecht', 'rotterdam', 'middelburg', 'eindhoven', 'groningen', 'zwolle', 'maastricht', 'tilburg', 'enschede'] : ['amsterdam', 'utrecht', 'rotterdam', 'middelburg', 'eindhoven', 'groningen'];
  for (const id of ids) {
    bots[id] = await bot(id);
    await sleep(350);
  }
  await sleep(1800);
  await shot(board, '02-lobby-joined');

  await board.click('#start');
  await sleep(1300);
  await shot(board, '03-start-mid');
  await sleep(2600);
  await shot(board, '04-start-done');

  if (MODE === 'ten') {
    const all = Object.values(bots).map((b) => b.mash(14000));
    await sleep(5000);
    await shot(board, 'ten-5s');
    const fps = await board.evaluate(() => new Promise((res) => {
      let n = 0;
      const t0 = performance.now();
      const step = () => {
        n += 1;
        if (performance.now() - t0 < 3000) requestAnimationFrame(step);
        else res(Math.round((n / (performance.now() - t0)) * 1000));
      };
      requestAnimationFrame(step);
    }));
    log('fps with ten mashing', fps);
    await sleep(1500);
    await shot(board, 'ten-10s');
    await board.click('#attack');
    await sleep(4200);
    await shot(board, 'ten-after-missile');
    await Promise.all(all);
    throw new Error('quick done');
  }
  // Amsterdam mashes: its tower fills, then spills to the data centre.
  const m1 = bots.amsterdam.mash(9000);
  const m2 = bots.rotterdam.mash(9000);
  await sleep(4000);
  await shot(board, '05-mashing-4s');
  await sleep(4000);
  await shot(board, '06-mashing-8s');
  await Promise.all([m1, m2]);
  if (MODE === 'quick') throw new Error('quick done');
  if (MODE === 'pop') {
    const m7 = bots.amsterdam.mash(6000);
    await sleep(2500);
    await board.click('.tag[data-id="utrecht"] .tag-name');
    await sleep(500);
    await shot(board, 'pop-1-card');
    await board.click('#pop-down');
    await sleep(1400);
    await shot(board, 'pop-2-utrecht-offline');
    await m7;
    await sleep(1500);
    await board.click('.tag[data-id="utrecht"] .tag-name');
    await sleep(300);
    await board.click('#pop-down');
    await sleep(1200);
    await shot(board, 'pop-3-utrecht-back');
    await board.click('#mesh');
    await sleep(1500);
    await board.click('#mesh');
    await sleep(1600);
    await shot(board, 'pop-4-handshake');
    throw new Error('quick done');
  }
  if (MODE === 'sizes') {
    const m5 = bots.amsterdam.mash(12000);
    const m6 = bots.rotterdam.mash(12000);
    for (const [w, h, dpr] of [[1366, 768, 1], [1280, 800, 1], [1024, 768, 1], [1920, 1200, 1], [2560, 1440, 1], [1280, 720, 2]]) {
      await board.setViewport({ width: w, height: h, deviceScaleFactor: dpr });
      await sleep(1500);
      await shot(board, `size-${w}x${h}@${dpr}`);
    }
    await Promise.all([m5, m6]);
    throw new Error('quick done');
  }

  // The game starts without the mesh: switch it on, then the missile.
  await board.click('#mesh');
  await sleep(1800);
  await shot(board, '06b-mesh-on');

  // Missile.
  await board.click('#attack');
  await sleep(500);
  await shot(board, '07a-missile');
  await sleep(700);
  await shot(board, '07b-missile');
  await sleep(750);
  await shot(board, '08a-impact');
  await sleep(500);
  await shot(board, '08b-impact');
  await sleep(900);
  await shot(board, '09-rescue');
  await sleep(4000);
  await shot(board, '10-after');

  // Confidential overflow from Eindhoven.
  await Promise.all([bots.eindhoven.mash(5000, { confidential: true }), bots.amsterdam.mash(5000)]);
  await shot(board, '11-confidential');
  await sleep(2000);

  // Mesh off.
  await board.click('#mesh');
  await sleep(1200);
  const m3 = bots.rotterdam.mash(5000);
  const m4 = bots.amsterdam.mash(5000);
  await sleep(3500);
  await shot(board, '12-mesh-off');
  await Promise.all([m3, m4]);
  await board.click('#mesh');
  await sleep(2000);
  await shot(board, '13-mesh-on');
  await board.keyboard.press('l');
  await sleep(900);
  await shot(board, '14-leaderboard');
  await board.keyboard.press('l');

  // Frames per second while the room mashes.
  const mA = bots.amsterdam.mash(4000);
  const mB = bots.utrecht.mash(4000);
  const fps = await board.evaluate(() => new Promise((res) => {
    let n = 0;
    const t0 = performance.now();
    const step = () => {
      n += 1;
      if (performance.now() - t0 < 3000) requestAnimationFrame(step);
      else res(Math.round((n / (performance.now() - t0)) * 1000));
    };
    requestAnimationFrame(step);
  }));
  log('fps while mashing', fps);
  await Promise.all([mA, mB]);

  // A reload mid-game: the data centre is still rubble, the towers stand.
  await board.reload({ waitUntil: 'domcontentloaded' });
  await sleep(3500);
  await shot(board, '14b-reloaded');

  // Back to the lobby: the data centre rebuilds itself.
  await board.click('#more');
  await board.click('#menu [data-act="resetAll"]');
  await sleep(900);
  await shot(board, '14c-reset-rebuilding');
  await sleep(2600);
  await shot(board, '14d-reset-lobby');

  await board.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  await sleep(800);
  await shot(board, '15-1280x720');
  await board.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await sleep(800);
  await shot(board, '15b-1280x800');
  await board.setViewport({ width: 1024, height: 768, deviceScaleFactor: 1 });
  await sleep(800);
  await shot(board, '16-1024x768');

  for (const b of Object.values(bots)) b.close();
} catch (e) {
  if (e.message !== 'quick done') errors.push(`script: ${e.stack}`);
} finally {
  console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no console errors');
  await browser.close();
  process.exit(0);
}
