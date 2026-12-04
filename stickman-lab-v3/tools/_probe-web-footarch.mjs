import puppeteer from 'puppeteer-core';

const CHROME = 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const URL = process.env.PROBE_URL ?? 'http://127.0.0.1:5173/?SQC_FOOT_ARCH=1&seed=102&SQC_BROWSER_PROBE=1';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: false,
  userDataDir: 'C:/Users/22641/AppData/Local/Temp/opencode/chrome-footarch',
  defaultViewport: null,
  args: ['--no-first-run', '--no-default-browser-check', '--start-maximized'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!globalThis.__SQC_MAIN_READY, { timeout: 45000 });
await page.evaluate(() => document.querySelector('[data-act="squatdown"]')?.click());
await page.waitForFunction(() => (globalThis.__SQC_PROBE?.frames?.length ?? 0) > 100, { timeout: 30000 });
await new Promise((r) => setTimeout(r, 9000));
const data = await page.evaluate((errors) => {
  const f = globalThis.__SQC_PROBE?.frames ?? [];
  const both = f.map((x) => x.fzL > 50 && x.fzR > 50);
  let firstBoth = both.findIndex(Boolean);
  let lastBoth = -1;
  for (let i = f.length - 1; i >= 0; i--) if (both[i]) { lastBoth = i; break; }
  const pick = (x) => ({
    t: +(x.t ?? 0).toFixed(3), fzL: +(x.fzL ?? 0).toFixed(1), fzR: +(x.fzR ?? 0).toFixed(1),
    archL: +(x.archL ?? 0).toFixed(1), archR: +(x.archR ?? 0).toFixed(1),
    mfootL: +(x.mfootL ?? 0).toFixed(1), mfootR: +(x.mfootR ?? 0).toFixed(1),
    rollL: +(x.footRollL ?? 0).toFixed(3), rollR: +(x.footRollR ?? 0).toFixed(3),
    gripL: +(x.gripRollL ?? 0).toFixed(3),
    planL: +(x.planFzL ?? 0).toFixed(1), planR: +(x.planFzR ?? 0).toFixed(1),
    rhL: +(x.rhTauL ?? 0).toFixed(1), rhR: +(x.rhTauR ?? 0).toFixed(1),
    hU: +(x.handoffU ?? 0).toFixed(2), comZ: +(x.comZ ?? 0).toFixed(3),
  });
  let lossT = -1;
  let lossSide = '';
  for (let i = 1; i < f.length; i++) {
    const t = f[i].t ?? 0;
    if (t < 0.6) continue;
    if ((f[i].fzL ?? 0) < 10 && (f[i - 1].fzL ?? 0) >= 50) { lossT = t; lossSide = 'L'; break; }
    if ((f[i].fzR ?? 0) < 10 && (f[i - 1].fzR ?? 0) >= 50) { lossT = t; lossSide = 'R'; break; }
  }
  const start = firstBoth >= 0 ? Math.max(0, firstBoth - 24) : 0;
  const end = firstBoth >= 0 ? Math.min(f.length, firstBoth + 960) : Math.min(f.length, 240);
  const seq = f.slice(start, end).map(pick);
  const step = Math.max(1, Math.floor(seq.length / 40));
  return {
    frames: f.length, firstBoth, lastBoth, lossT, lossSide, totalT: f.length ? f[f.length - 1].t : 0,
    first: f.slice(0, 8).map(pick),
    seq: seq.filter((_, i) => i % step === 0),
    last: f.slice(-8).map(pick),
    errors,
  };
}, errors);
console.log(JSON.stringify(data, null, 2));
await browser.close();
