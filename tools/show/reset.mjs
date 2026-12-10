// "Back to the lobby (reset)" is a fresh start: a phone that slept through it wakes up on the
// list, a phone that was awake goes there at once, and the presenter's laptop never holds a
// municipality. Also shoots the lobby with its QR code at three screen sizes.
// usage: HYDRA_PASSWORD=... node reset.mjs <baseUrl> <outDir>
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] ?? 'http://localhost:3000';
const OUT = path.resolve(process.argv[3] ?? 'out/reset');
const PASSWORD = process.env.HYDRA_PASSWORD;
if (!PASSWORD) {
  console.error('Set HYDRA_PASSWORD to the presenter password first.');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  userDataDir: path.resolve('chrome-profile-reset-check'),
  args: ['--no-first-run', '--no-default-browser-check', '--use-angle=d3d11', '--enable-gpu'],
});
const errors = [];
let failed = 0;
const check = (ok, text) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};
async function newPage(name, viewport, ctx = null) {
  const page = await (ctx ?? (await browser.createBrowserContext())).newPage();
  await page.setViewport(viewport);
  page.on('pageerror', (e) => errors.push(`[${name}] ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`[${name}] ${m.text()}`));
  page.on('dialog', (d) => d.accept());
  return page;
}
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

async function pick(page, name) {
  await page.waitForSelector('#org-list li');
  const idx = await page.$$eval('#org-list li button .org-name', (els, n) => els.findIndex((e) => e.textContent === n), name);
  await (await page.$$('#org-list li button'))[idx].click();
}
const screen = (page) =>
  page.evaluate(() => ({
    pick: !document.querySelector('#pick').hidden,
    play: !document.querySelector('#play').hidden,
    onboard: !document.querySelector('#onboard').hidden,
    org: localStorage.getItem('hydra.org'),
    onboarded: Object.keys(localStorage).filter((k) => k.startsWith('hydra.onboarded.')).length,
    model: localStorage.getItem('hydra.model'),
  }));
const joined = (board) => board.$eval('#lobby-joined', (e) => Number(e.textContent));

try {
  // The big screen, from a fresh start.
  const laptop = await browser.createBrowserContext();
  const board = await newPage('board', { width: 1920, height: 1080, deviceScaleFactor: 1 }, laptop);
  await board.goto(BASE, { waitUntil: 'domcontentloaded' });
  await board.click('#admin-open');
  await board.type('#admin-pass', PASSWORD);
  await Promise.all([board.waitForNavigation({ waitUntil: 'domcontentloaded' }), board.click('#admin-go')]);
  await board.waitForSelector('#scene');
  await sleep(1500);
  await board.click('#more');
  await board.click('#menu [data-act="resetAll"]');
  await sleep(1200);

  // On the same laptop the presenter tries the phone page, picks a municipality, then logs in
  // as admin from there: the laptop must not stay one of the ten.
  const tab = await newPage('laptop tab', { width: 1440, height: 900, deviceScaleFactor: 1 }, laptop);
  await tab.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pick(tab, 'Tilburg');
  await tab.waitForSelector('#onboard:not([hidden]), #play:not([hidden])');
  await sleep(800);
  check((await joined(board)) === 1, 'the laptop tab picked Tilburg');
  await tab.click('#admin-open');
  await tab.type('#admin-pass', PASSWORD);
  await Promise.all([tab.waitForNavigation({ waitUntil: 'domcontentloaded' }), tab.click('#admin-go')]);
  await sleep(1500);
  check((await joined(board)) === 0, 'logging in as admin let go of Tilburg: the presenter is not one of the ten');
  await tab.close();

  // Two phones join and finish their onboarding (skipped here by having done it before).
  const awake = await newPage('awake', PHONE);
  const asleep = await newPage('asleep', PHONE);
  for (const [page, town] of [
    [awake, 'Rotterdam'],
    [asleep, 'Utrecht'],
  ]) {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    // After the list shows: a phone without a municipality wipes what it remembers on arrival.
    await page.waitForSelector('#org-list li');
    await page.evaluate((t) => {
      localStorage.setItem(`hydra.onboarded.${t}`, '1');
      localStorage.setItem('hydra.model', 'Gemma 4 31B');
    }, town.toLowerCase());
    await pick(page, town);
    await page.waitForSelector('#play:not([hidden])');
  }
  await sleep(800);
  check((await joined(board)) === 2, 'two phones joined');

  // One phone locks its screen: no connection.
  await asleep.setOfflineMode(true);
  await sleep(4000);

  await board.click('#more');
  await board.click('#menu [data-act="resetAll"]');
  await sleep(1500);
  check((await joined(board)) === 0, 'after the reset nobody holds a municipality');
  const a = await screen(awake);
  check(a.pick && !a.play && a.org === null && a.onboarded === 0 && a.model === null, 'the awake phone is back on the list and forgot everything');

  // The sleeping phone wakes up.
  await asleep.setOfflineMode(false);
  await asleep.waitForFunction(() => !document.querySelector('#pick').hidden, { timeout: 15000 }).catch(() => {});
  await sleep(800);
  const s = await screen(asleep);
  check(s.pick && !s.play && s.org === null && s.onboarded === 0, 'the phone that slept wakes up on the list, not in Utrecht');
  check((await joined(board)) === 0, 'and Utrecht stays free');
  await asleep.screenshot({ path: path.join(OUT, 'phone-after-waking.png') });

  // The lobby with its QR code, at three screen sizes.
  for (const [w, h] of [
    [1920, 1080],
    [1280, 800],
    [1024, 768],
  ]) {
    await board.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await sleep(1200);
    await board.screenshot({ path: path.join(OUT, `lobby-qr-${w}x${h}.png`) });
  }
} catch (e) {
  errors.push(`script: ${e.stack}`);
  failed += 1;
} finally {
  console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no console errors');
  await browser.close();
}
process.exit(failed ? 1 : 0);
