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
    q0L: +(x.q0L ?? 0).toFixed(4), q2L: +(x.q2L ?? 0).toFixed(4),
    q0R: +(x.q0R ?? 0).toFixed(4), q2R: +(x.q2R ?? 0).toFixed(4),
    ar0L: +(x.ar0L ?? 0).toFixed(4), ar2L: +(x.ar2L ?? 0).toFixed(4),
    ar0R: +(x.ar0R ?? 0).toFixed(4), ar2R: +(x.ar2R ?? 0).toFixed(4),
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
  const k0 = firstBoth >= 0 ? f[firstBoth] : null;
  let maxDrift0L = 0, maxDrift2L = 0, maxDrift0R = 0, maxDrift2R = 0;
  let rollMinL = Infinity, rollMaxL = -Infinity, rollMinR = Infinity, rollMaxR = -Infinity;
  const stop = lossT >= 0 ? Math.min(f.length, firstBoth + Math.round(Math.max(0.1, lossT) / Math.max(1e-6, f[1]?.t - f[0]?.t || 1/240))) : f.length;
  for (let i = firstBoth; i < Math.min(f.length, stop); i++) {
    const x = f[i];
    if ((x.t ?? 0) > 2.0) break;
    if (k0) {
      maxDrift0L = Math.max(maxDrift0L, Math.abs((x.q0L ?? 0) - (k0.q0L ?? 0)));
      maxDrift2L = Math.max(maxDrift2L, Math.abs((x.q2L ?? 0) - (k0.q2L ?? 0)));
      maxDrift0R = Math.max(maxDrift0R, Math.abs((x.q0R ?? 0) - (k0.q0R ?? 0)));
      maxDrift2R = Math.max(maxDrift2R, Math.abs((x.q2R ?? 0) - (k0.q2R ?? 0)));
    }
    rollMinL = Math.min(rollMinL, x.footRollL ?? 0); rollMaxL = Math.max(rollMaxL, x.footRollL ?? 0);
    rollMinR = Math.min(rollMinR, x.footRollR ?? 0); rollMaxR = Math.max(rollMaxR, x.footRollR ?? 0);
  }
  return {
    frames: f.length, firstBoth, lastBoth, lossT, lossSide, totalT: f.length ? f[f.length - 1].t : 0,
    maxDrift0L, maxDrift2L, maxDrift0R, maxDrift2R,
    rollRangeL: [Number.isFinite(rollMinL) ? rollMinL : 0, Number.isFinite(rollMaxL) ? rollMaxL : 0],
    rollRangeR: [Number.isFinite(rollMinR) ? rollMinR : 0, Number.isFinite(rollMaxR) ? rollMaxR : 0],
    first: f.slice(0, 8).map(pick),
    seq: seq.filter((_, i) => i % step === 0),
    last: f.slice(-8).map(pick),
    errors,
  };
}, errors);
console.log(JSON.stringify(data, null, 2));
await browser.close();
