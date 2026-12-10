// A phone that opens the /admin link (say, a QR code made from the big screen's address) must
// land on the municipality list, never on the password question. A laptop gets the question.
// usage: node admin-prompt.mjs <baseUrl>
import puppeteer from 'puppeteer-core';
import path from 'node:path';

const BASE = process.argv[2] ?? 'http://localhost:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  userDataDir: path.resolve('chrome-profile-admin-check'),
  args: ['--no-first-run', '--no-default-browser-check'],
});

const DEVICES = [
  { name: 'phone', expectDialog: false, viewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
  { name: 'phone landscape', expectDialog: false, viewport: { width: 932, height: 430, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
  { name: 'tablet', expectDialog: false, viewport: { width: 1024, height: 1366, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
  { name: 'laptop', expectDialog: true, viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
];

let failed = 0;
try {
  for (const d of DEVICES) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport(d.viewport);
    if (d.viewport.hasTouch) {
      // What a real phone reports: no hover, a coarse pointer.
      const cdp = await page.createCDPSession();
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [
          { name: 'hover', value: 'none' },
          { name: 'pointer', value: 'coarse' },
        ],
      });
    }
    await page.goto(`${BASE}/admin`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#pick:not([hidden]), #play:not([hidden]), #onboard:not([hidden])', { timeout: 15000 });
    await sleep(800);
    const seen = await page.evaluate(() => ({
      dialog: document.querySelector('#admin-dialog').open,
      button: getComputedStyle(document.querySelector('#admin-open')).display !== 'none',
      url: location.pathname + location.search,
      computer: matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)').matches,
    }));
    const ok = seen.dialog === d.expectDialog && seen.button === d.expectDialog && seen.url === '/';
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${d.name}: password question ${seen.dialog ? 'shown' : 'not shown'}, Admin button ${seen.button ? 'shown' : 'hidden'}, address ${seen.url}`);
    await ctx.close();
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
