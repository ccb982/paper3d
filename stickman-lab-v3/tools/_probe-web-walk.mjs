import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME = process.env.WEB_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const BASE = process.env.WEB_URL ?? 'http://127.0.0.1:5274/';
const SEED = Number(process.env.SEED ?? 3009);
const DURATION = Number(process.env.DURATION ?? 9000);
const ACT = process.env.ACT ?? 'walk';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'chrome-walk-probe-'));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: false,
  userDataDir: profile,
  defaultViewport: { width: 1280, height: 900 },
  args: [
    '--no-first-run', '--no-default-browser-check', '--window-size=1280,900',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion',
  ],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const q = new URLSearchParams({ SQC_BROWSER_PROBE: '1', SQC_AUTO_RISE_ENABLE: '0', seed: String(SEED) });
await page.goto(`${BASE}?${q.toString()}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!globalThis.__SQC_MAIN_READY, { timeout: 60000 });
await wait(1500);
await page.bringToFront();
await page.click(`[data-act="${ACT}"]`);
const t0 = Date.now();
let last = -1;
while (Date.now() - t0 < DURATION) {
  await wait(100);
  const wall = (Date.now() - t0) / 1000;
  if (wall - last < 0.25) continue;
  last = wall;
  const s = await page.evaluate(() => {
    const g = globalThis;
    const w = g.__SQC_RISE_WORLD;
    if (!w) return { err: 'no-world' };
    const st = g.__SQC_WALK_STATE ?? {};
    const d = g.__SQC_WALK_DBG ?? {};
    const feet = g.__SQC_WALK_FEET ?? {};
    const land = g.__SQC_WALK_LANDING ?? {};
    const log = g.__SQC_WALK_FOOT_LOG ?? [];
    const st0 = g.__SQC_STAGE0 ?? null;
    const fz = (side) => +(w.body.footNormalForce(side, w.dt)).toFixed(0);
    const com = new Float64Array(3); w.body.com(com);
    const hud = (document.getElementById('hud')?.textContent ?? '').replace(/\n/g, ' | ');
    return {
      t: +w.clock.toFixed(2),
      phase: st.phase ?? d.phase ?? '-',
      support: st.support ?? '-',
      stance: st.stanceSide ?? '-',
      swing: st.swingSide ?? '-',
      swU: d.swingU ?? st.swingU,
      rU: d.reachU ?? st.reachU,
      hU: d.heelU ?? st.heelU,
      com: [+com[0].toFixed(3), +com[2].toFixed(3)],
      fz: [fz('l'), fz('r')],
      feet,
      land,
      logCount: Array.isArray(log) ? log.length : 0,
      lastLog: Array.isArray(log) && log.length ? log[log.length - 1] : null,
      obs: d.observation ?? null,
      dec: d.decision ?? null,
      td: d.transferDecision ?? null,
      latP: d.lateralPriority ?? null,
      latDev: d.lateralDeviation ?? null,
      dc: d.decisionConstraints ?? null,
      hud: hud.slice(0, 220),
      st0: st0?.feet?.map((f) => ({ c: f.contact ? 1 : 0, flat: f.flat ? 1 : 0, grip: f.gripState, x: +f.footX.toFixed(3), y: +f.footY.toFixed(3), z: +f.footZ.toFixed(3), fz: +Number(f.fz || 0).toFixed(0) })) ?? null,
    };
  });
  console.log(`W=${wall.toFixed(1)} t=${s.t} ph=${s.phase}/${s.support}/${s.stance}>${s.swing} swU=${s.swU} rU=${s.rU} hU=${s.hU} com=${JSON.stringify(s.com)} fz=${JSON.stringify(s.fz)} land=${JSON.stringify(s.land)} log=${s.logCount} obs=${JSON.stringify(s.obs)} dec=${s.dec} td=${s.td} latP=${s.latP} hud=${s.hud}`);
}
console.log('ERRORS', JSON.stringify(errors.slice(0, 8)));
await browser.close();
try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
