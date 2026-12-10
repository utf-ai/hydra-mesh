// The phone onboarding, tapped through like a person: wrong answer three times, then Join
// Hydra, the setup, the endpoint and two API keys. The big screen should raise the tower when connected.
// usage: HYDRA_PASSWORD=... node onboarding.mjs <baseUrl> <outDir> [width height]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const PASSWORD = process.env.HYDRA_PASSWORD;
if (!PASSWORD) {
  console.error('Set HYDRA_PASSWORD to the presenter password first.');
  process.exit(2);
}
const BASE = process.argv[2] ?? 'http://localhost:3123';
const OUT = path.resolve(process.argv[3] ?? 'onboard');
const W = Number(process.argv[4] ?? 390);
const H = Number(process.argv[5] ?? 844);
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
const shot = async (page, name, full = false) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full });
  log('shot', name);
};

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

  const phone = await newPage('phone', { width: W, height: H, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.goto(BASE, { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector('#org-list li');
  const idx = await phone.$$eval('#org-list li button .org-name', (els) => els.findIndex((e) => e.textContent === 'Amsterdam'));
  await (await phone.$$('#org-list li button'))[idx].click();
  await phone.waitForSelector('#onboard:not([hidden])');
  await sleep(1300);
  await shot(phone, 'o1-bought');
  const overflow = await phone.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  log('choose screen overflow px', overflow);
  await shot(board, 'o1b-board-setting-up');

  await phone.click('#ob-diy');
  await sleep(700);
  await shot(phone, 'o2-wrong-choice');
  await phone.click('#ob-diy');
  await sleep(500);
  await phone.click('#ob-diy');
  await sleep(700);
  await shot(phone, 'o3-trust-us');

  await phone.click('#ob-hydra');
  await sleep(2300);
  await shot(phone, 'o4-setting-up');
  await sleep(2700);
  await shot(phone, 'o5-done');
  await sleep(300);
  await shot(board, 'o5b-board-connected');
  await phone.waitForSelector('[data-for="endpoint"]:not([hidden])');
  await sleep(700);
  await shot(phone, 'o6-endpoint');
  await phone.click('#ob-new-key');
  await sleep(300);
  await phone.click('#ob-new-key');
  await sleep(500);
  await shot(phone, 'o7-keys', true);
  await phone.click('#ob-done');
  await sleep(800);
  await shot(phone, 'o8-lobby');
  await sleep(1200);
  await shot(board, 'o9-board-lobby');
} catch (e) {
  errors.push(`script: ${e.stack}`);
} finally {
  console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no console errors');
  await browser.close();
  process.exit(0);
}
