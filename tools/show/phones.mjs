// Phones with the block tower: Amsterdam (80 GPUs) and Middelburg (10 GPUs) in play.
// usage: HYDRA_PASSWORD=... node phones.mjs <baseUrl> <outDir>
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
const OUT = path.resolve(process.argv[3] ?? 'phone3d');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  userDataDir: path.resolve('chrome-profile-3d'),
  args: ['--no-first-run', '--no-default-browser-check', '--force-color-profile=srgb', '--use-angle=d3d11', '--enable-gpu'],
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
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

async function phoneFor(name) {
  const p = await newPage(name, PHONE);
  await p.goto(BASE, { waitUntil: 'domcontentloaded' });
  // These phones have seen the onboarding before: straight to the game.
  await p.evaluate(() => {
    for (const id of ['amsterdam', 'rotterdam', 'utrecht', 'eindhoven', 'groningen', 'zwolle', 'maastricht', 'tilburg', 'enschede', 'middelburg']) localStorage.setItem(`hydra.onboarded.${id}`, '1');
  });
  await p.waitForSelector('#org-list li');
  const idx = await p.$$eval('#org-list li button .org-name', (els, n) => els.findIndex((e) => e.textContent === n), name);
  await (await p.$$('#org-list li button'))[idx].click();
  await p.waitForSelector('#play:not([hidden])');
  return p;
}

async function bot(orgId) {
  const s = io(BASE, { transports: ['websocket'], forceNew: true });
  await new Promise((r) => s.once('connect', r));
  await new Promise((r) => s.emit('hello', { token: `bot-${crypto.randomUUID()}` }, r));
  await new Promise((r) => s.emit('claim', { orgId }, r));
  await new Promise((r) => s.emit('onboarded', r));
  const send = (kind) => new Promise((done) => s.emit('send', { kind, confidential: false }, done));
  return { send, close: () => s.disconnect() };
}

try {
  const board = await newPage('board', { width: 1920, height: 1080, deviceScaleFactor: 1 });
  await board.goto(BASE, { waitUntil: 'domcontentloaded' });
  await board.click('#admin-open');
  await board.type('#admin-pass', PASSWORD);
  await Promise.all([board.waitForNavigation({ waitUntil: 'domcontentloaded' }), board.click('#admin-go')]);
  await board.waitForSelector('#scene');
  await sleep(1200);
  for (const act of ['resetAll']) {
    await board.click('#more');
    await board.click(`#menu [data-act="${act}"]`);
    await sleep(400);
  }
  const ams = await phoneFor('Amsterdam');
  const mid = await phoneFor('Middelburg');
  const rot = await bot('rotterdam');
  await sleep(800);
  await shot(ams, 'p1-amsterdam-lobby');
  await board.click('#start');
  await sleep(1500);
  await shot(mid, 'p2-middelburg-idle');
  // Amsterdam taps fast; Rotterdam bursts to spill onto the mesh.
  for (let i = 0; i < 24; i += 1) {
    await ams.click('#tap');
    await sleep(120);
  }
  await shot(ams, 'p3-amsterdam-busy');
  await sleep(4500);
  for (let i = 0; i < 40; i += 1) {
    await ams.click('#tap');
    await rot.send('tap');
    await sleep(110);
  }
  await ams.click('#burst');
  await rot.send('burst');
  await sleep(900);
  await shot(ams, 'p4-amsterdam-full');
  // Kill the data centre so overflow lands on Middelburg's GPUs.
  await board.click('#attack');
  await sleep(3500);
  await shot(mid, 'p5-middelburg-hosting');
  await shot(board, 'p6-board');
  rot.close();
} catch (e) {
  errors.push(`script: ${e.stack}`);
} finally {
  console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no console errors');
  await browser.close();
  process.exit(0);
}
