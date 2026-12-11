// Records one real session for the video. Frames come straight from Chrome, each with its own
// time stamp, so phone, screen and every tap share one clock. Writes <outDir>/board/*.jpg,
// <outDir>/phone/*.jpg and <outDir>/session.json.
//   phone  (default): a phone (the Ministry, 80 GPUs, drawn at twice its size) onboards and sends
//          beside the big screen, bot phones play the others; the mesh goes on, then the missile.
//   phone-only: the same phone, without recording the big screen (lighter, so smoother).
//   outage: today's setup on the big screen only, every organisation a bot; the mesh stays off,
//          so the missile takes the data centre's work with it.
//   rescue: the same, with the mesh switched on before the missile.
// With GENERIC=1 (for a server started with NAMES=generic) the phone's own wording follows the
// generic names: organisations instead of municipalities, /ministry/ in the endpoint.
// usage: HYDRA_PASSWORD=... node record.mjs <baseUrl> <outDir> [phone|phone-only|outage|rescue]
import puppeteer from 'puppeteer-core';
import { io } from 'socket.io-client';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BASE = process.argv[2] ?? 'http://localhost:3200';
const OUT = path.resolve(process.argv[3] ?? 'raw');
const SCENARIO = process.argv[4] ?? 'phone';
if (!['phone', 'phone-only', 'outage', 'rescue'].includes(SCENARIO)) {
  console.error(`Unknown scenario ${SCENARIO}: phone, phone-only, outage or rescue.`);
  process.exit(2);
}
const GENERIC = process.env.GENERIC === '1';
const PHONE_ORG = GENERIC ? 'Ministry' : 'Amsterdam'; // the org with 80 GPUs
const OTHERS = ['rotterdam', 'utrecht', 'eindhoven', 'groningen', 'zwolle', 'maastricht', 'tilburg', 'enschede', 'middelburg'];
const PASSWORD = process.env.HYDRA_PASSWORD;
if (!PASSWORD) {
  console.error('Set HYDRA_PASSWORD first.');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  userDataDir: path.resolve('chrome-profile-video'),
  args: ['--no-first-run', '--no-default-browser-check', '--force-color-profile=srgb', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const errors = [];
async function newPage(name, viewport) {
  const page = await (await browser.createBrowserContext()).newPage();
  // Only this recording page: lets the script hide a few elements with its own style tag.
  await page.setBypassCSP(true);
  await page.setViewport(viewport);
  page.on('pageerror', (e) => errors.push(`[${name}] ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`[${name}] ${m.text()}`));
  page.on('dialog', (d) => d.accept());
  return page;
}

// Frames as Chrome paints them, at full resolution, with Chrome's own time stamps (seconds).
async function capture(page, dir, { maxWidth, maxHeight, quality = 92 }) {
  fs.mkdirSync(dir, { recursive: true });
  const client = await page.createCDPSession();
  const frames = [];
  let n = 0;
  client.on('Page.screencastFrame', (f) => {
    const file = `${String(n).padStart(5, '0')}.jpg`;
    n += 1;
    fs.writeFileSync(path.join(dir, file), Buffer.from(f.data, 'base64'));
    frames.push({ file, wall: f.metadata.timestamp * 1000 });
    client.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await client.send('Page.startScreencast', { format: 'jpeg', quality, maxWidth, maxHeight, everyNthFrame: 1 });
  return {
    stop: async () => {
      await client.send('Page.stopScreencast').catch(() => {});
      return frames;
    },
  };
}

const events = []; // { name, wall, x?, y? }
const mark = (name, extra = {}) => {
  events.push({ name, wall: Date.now(), ...extra });
  log('event', name);
};

async function bot(orgId) {
  const s = io(BASE, { transports: ['websocket'], forceNew: true });
  await new Promise((r) => s.once('connect', r));
  await new Promise((r) => s.emit('hello', { token: `bot-${crypto.randomUUID()}` }, r));
  const res = await new Promise((r) => s.emit('claim', { orgId }, r));
  if (!res.ok) throw new Error(`claim ${orgId}: ${res.reason}`);
  await new Promise((r) => s.emit('onboarded', r));
  const send = (kind) => new Promise((done) => s.emit('send', { kind, confidential: false }, done));
  let stop = false;
  return {
    mash: async (ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !stop) {
        await send('burst');
        await send('tap');
        await sleep(125);
      }
    },
    close: () => {
      stop = true;
      s.disconnect();
    },
  };
}

try {
  // ---- the big screen, logged in, reset to the lobby -------------------------------------------
  const board = await newPage('board', { width: 1920, height: 1080, deviceScaleFactor: 1 });
  await board.goto(BASE, { waitUntil: 'domcontentloaded' });
  await board.click('#admin-open');
  await board.type('#admin-pass', PASSWORD);
  await Promise.all([board.waitForNavigation({ waitUntil: 'domcontentloaded' }), board.click('#admin-go')]);
  await board.waitForSelector('#scene');
  await sleep(1500);
  await board.click('#more');
  await board.click('#menu [data-act="resetAll"]');
  // The video tells the story in its own captions; the QR code and the join card stay out of it.
  await board.addStyleTag({ content: '.corner.rc, .corner.qr, .join, .legend { display: none !important; }' });
  await sleep(1500);

  const bots = {};
  let T0 = 0;
  const at = (sec) => sleep(Math.max(0, T0 + sec * 1000 - Date.now()));
  let mashers = [];
  let recBoard = null;
  let recPhone = null;

  if (SCENARIO === 'outage' || SCENARIO === 'rescue') {
    // ---- the big screen only: today's setup, and in `rescue` the mesh before the missile --------
    recBoard = await capture(board, path.join(OUT, 'board'), { maxWidth: 1920, maxHeight: 1080, quality: 92 });
    T0 = Date.now();
    for (const [i, id] of ['amsterdam', ...OTHERS].entries()) {
      await at(0.6 + i * 0.5);
      bots[id] = await bot(id);
    }
    await at(7.0);
    mark('start');
    await board.evaluate(() => document.querySelector('#start').click()); // its card is hidden in the video
    await at(9.0);
    mark('sendStart');
    // As in the phone session: the Ministry sends for 9 s, the Agency and the City keep going.
    mashers = [bots.amsterdam.mash(9000), bots.rotterdam.mash(21500), bots.eindhoven.mash(21500)];
    if (SCENARIO === 'rescue') {
      await at(18.9);
      mark('meshOn');
      await board.click('#mesh');
    }
    await at(24.4);
    mark('missile'); // in `outage` the mesh is off: what ran in the data centre is lost
    await board.click('#attack');
    await at(35.4);
    mark('end');
  } else {
    // ---- the phone: the public video names no real body, nor its address ------------------------------
    // A 390-pixel phone, drawn at twice the size: Chrome's frames come in layout pixels, so the page
    // is zoomed to 200% on a 780-pixel screen and lays out exactly as on the phone.
    const phone = await newPage('phone', { width: 780, height: 1688, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    if (GENERIC) await phone.evaluateOnNewDocument(() => {
      const fix = () => {
        const t = document.querySelector('#pick-title');
        if (t && t.textContent !== 'Pick your organisation') t.textContent = 'Pick your organisation';
        const url = document.querySelector('#ob-url');
        if (url && url.textContent.includes('/amsterdam/')) url.textContent = url.textContent.replace('/amsterdam/', '/ministry/');
        for (const c of document.querySelectorAll('#ob-keys code')) {
          if (c.textContent.startsWith('hyd-amst-')) c.textContent = c.textContent.replace('hyd-amst-', 'hyd-mini-');
        }
        // The kinds are not all municipalities: the phone speaks of organisations.
        if (!document.body) return;
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const v = n.nodeValue;
          if (!/municipalit|your town/.test(v)) continue;
          n.nodeValue = v.replace(/municipalities/g, 'organisations').replace(/municipality/g, 'organisation')
            .replace('your town just joined', 'you just joined');
        }
      };
      new MutationObserver(fix).observe(document, { subtree: true, childList: true, characterData: true });
    });
    await phone.goto(BASE, { waitUntil: 'domcontentloaded' });
    // As on a phone narrower than 480 pixels, the word Hydra gives way to the two logos.
    await phone.addStyleTag({ content: 'html { zoom: 2; } .bar .brand .product { display: none; }' });
    await phone.waitForSelector('#org-list li');
    await sleep(600);

    const tap = async (selector, name) => {
      const box = await (await phone.$(selector)).boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      mark(name, { x, y });
      await phone.tap(selector);
    };
    const tapOrg = async (orgName) => {
      const idx = await phone.$$eval('#org-list li button .org-name', (els, n) => els.findIndex((e) => e.textContent === n), orgName);
      const btn = (await phone.$$('#org-list li button'))[idx];
      const box = await btn.boundingBox();
      mark('pick', { x: box.x + box.width / 2, y: box.y + box.height / 2 });
      await btn.tap();
    };

    // ---- record ---------------------------------------------------------------------------------
    if (SCENARIO === 'phone') recBoard = await capture(board, path.join(OUT, 'board'), { maxWidth: 1920, maxHeight: 1080, quality: 92 });
    recPhone = await capture(phone, path.join(OUT, 'phone'), { maxWidth: 780, maxHeight: 1688, quality: 94 });
    T0 = Date.now();

    // The others join one by one: their towers rise on the big screen.
    (async () => {
      for (const [i, id] of OTHERS.entries()) {
        await at(0.6 + i * 0.9);
        bots[id] = await bot(id);
      }
    })();

    // The phone's onboarding.
    await at(1.6);
    await tapOrg(PHONE_ORG);
    await at(4.9);
    await tap('#ob-diy', 'diy');
    await at(7.2);
    await tap('#ob-hydra', 'join');
    await phone.waitForSelector('[data-for="endpoint"]:not([hidden])', { timeout: 20000 });
    mark('endpoint');
    await at(16.0);
    await tap('#ob-done', 'continue');

    // The presenter starts the game: the mesh is off, as today.
    await at(17.2);
    mark('start');
    await board.evaluate(() => document.querySelector('#start').click()); // its card is hidden in the video

    // Everyone sends: the Ministry from this phone, the Agency and the City from bots.
    await at(19.6);
    mark('sendStart');
    // They keep sending through the missile, so the data centre is full when it falls.
    mashers = [bots.rotterdam, bots.eindhoven].filter(Boolean).map((b) => b.mash(21500));
    let burstDone = false;
    const sendUntil = Date.now() + 9000;
    while (Date.now() < sendUntil) {
      if (!burstDone && (await phone.$('#burst:not([disabled])'))) {
        await tap('#burst', 'burst');
        burstDone = true;
      } else {
        await tap('#tap', 'tap');
      }
      await sleep(150);
    }

    // The mesh goes on; then the missile.
    await at(29.5);
    mark('meshOn');
    await board.click('#mesh');
    await at(35.0);
    mark('missile');
    await board.click('#attack');
    await at(46.0);
    mark('end');
  }
  await Promise.all(mashers);

  const boardFrames = recBoard ? await recBoard.stop() : [];
  const phoneFrames = recPhone ? await recPhone.stop() : [];
  for (const b of Object.values(bots)) b.close();

  // One clock for everything: seconds since T0.
  const rel = (list) => list.map(({ wall, ...rest }) => ({ ...rest, t: Math.round(wall - T0) / 1000 }));
  fs.writeFileSync(
    path.join(OUT, 'session.json'),
    JSON.stringify({ events: rel(events), board: rel(boardFrames), phone: rel(phoneFrames), phoneSize: [780, 1688] }, null, 1),
  );
  log('frames', boardFrames.length, 'board', phoneFrames.length, 'phone');
  log('saved', OUT);
} catch (e) {
  errors.push(`script: ${e.stack}`);
} finally {
  console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no console errors');
  await browser.close();
  process.exit(0);
}
