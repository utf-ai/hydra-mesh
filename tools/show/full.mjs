// More people than municipalities: the eleventh phone sees a calm "all taken" card, and takes the
// first municipality that comes free.
// usage: HYDRA_PASSWORD=... node full.mjs <baseUrl> <outDir>
import puppeteer from 'puppeteer-core';
import { io } from 'socket.io-client';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BASE = process.argv[2] ?? 'http://localhost:3000';
const OUT = path.resolve(process.argv[3] ?? 'out/full');
const PASSWORD = process.env.HYDRA_PASSWORD;
if (!PASSWORD) {
  console.error('Set HYDRA_PASSWORD to the presenter password first.');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, text) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};

// Back to the lobby first, so every municipality is free.
const login = await fetch(`${BASE}/admin/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ password: PASSWORD }),
});
const cookie = login.headers.get('set-cookie').split(';')[0];
const admin = io(`${BASE}/admin`, { transports: ['websocket'], extraHeaders: { cookie }, forceNew: true });
const init = await new Promise((r) => admin.once('init', r));
admin.emit('resetAll');
await sleep(800);

const bots = [];
for (const o of init.orgs) {
  const s = io(BASE, { transports: ['websocket'], forceNew: true });
  await new Promise((r) => s.once('connect', r));
  await new Promise((r) => s.emit('hello', { token: `bot-${crypto.randomUUID()}` }, r));
  const res = await new Promise((r) => s.emit('claim', { orgId: o.id }, r));
  if (!res.ok) throw new Error(`claim ${o.id}: ${res.reason}`);
  bots.push({ id: o.id, name: o.name, s });
}

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  userDataDir: path.resolve('chrome-profile-full-check'),
  args: ['--no-first-run', '--no-default-browser-check'],
});
try {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#all-taken:not([hidden])', { timeout: 10000 });
  const full = await page.evaluate(() => ({
    title: document.querySelector('#full-title').textContent,
    chips: document.querySelectorAll('#full-chips span').length,
    list: !document.querySelector('#org-list').hidden,
  }));
  check(full.title === 'All 10 municipalities are taken' && full.chips === 10 && !full.list, `the eleventh phone sees "${full.title}" with ${full.chips} names`);
  await page.screenshot({ path: path.join(OUT, 'eleventh-phone.png') });

  // Utrecht's player leaves: the eleventh phone sees Utrecht at once and takes it.
  const leaver = bots.find((b) => b.id === 'utrecht');
  await new Promise((r) => leaver.s.emit('release', r));
  await page.waitForSelector('#org-list:not([hidden]) li', { timeout: 10000 });
  const names = await page.$$eval('#org-list li .org-name', (els) => els.map((e) => e.textContent));
  check(names.length === 1 && names[0] === 'Utrecht', `a seat came free: the list shows ${names.join(', ')}`);
  await page.screenshot({ path: path.join(OUT, 'seat-came-free.png') });
  await page.click('#org-list li button');
  await page.waitForSelector('#onboard:not([hidden]), #play:not([hidden])', { timeout: 10000 });
  check(true, 'the eleventh phone took Utrecht');
} catch (e) {
  failed += 1;
  console.log(`FAIL ${e.message}`);
} finally {
  await browser.close();
  for (const b of bots) b.s.disconnect();
  admin.emit('resetAll');
  await sleep(500);
  admin.disconnect();
}
process.exit(failed ? 1 : 0);
