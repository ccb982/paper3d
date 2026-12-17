import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = process.env.WEB_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const profile = mkdtempSync(join(tmpdir(), 'chrome-oneleg-'));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: false, userDataDir: profile, defaultViewport: { width: 1280, height: 900 }, args: ['--no-first-run','--no-default-browser-check','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-features=CalculateNativeWinOcclusion'] });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5274/?SQC_BROWSER_PROBE=1&seed=3009', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!globalThis.__SQC_MAIN_READY, { timeout: 60000 });
await wait(1500);
await page.bringToFront();
await page.click('[data-act="oneleg"]');
const t0 = Date.now();
for (let i = 0; i < 30; i++) {
  await wait(200);
  const s = await page.evaluate(() => {
    const g = globalThis; const w = g.__SQC_RISE_WORLD;
    const fy = (k) => { const i = w.body.indexByKey.get(k); return i === undefined ? 0 : +w.body.bodies[i].translation().y.toFixed(3); };
    const hud = (document.querySelector('#hud')?.textContent ?? '').replace(/\n/g, '|');
    return { t: +w.clock.toFixed(2), fL: fy('foot_l'), fR: fy('foot_r'), fz: [+w.body.footNormalForce('l', w.dt).toFixed(0), +w.body.footNormalForce('r', w.dt).toFixed(0)], cmd: g.__SQC_CMD_PD ? `${g.__SQC_CMD_PD.cmd}/${g.__SQC_CMD_PD.mode}` : '-', fall: /倒下@([\d.]+)/.exec(hud)?.[1] ?? null, stage: /阶段: ([^\s|]+)/.exec(hud)?.[1] ?? null };
  });
  if (i % 2 === 0) console.log(`W=${((Date.now()-t0)/1000).toFixed(1)} t=${s.t} cmd=${s.cmd} stage=${s.stage} footY=${s.fL}/${s.fR} fz=${s.fz.join('/')} fall=${s.fall}`);
  if (s.fall) break;
}
await browser.close();
try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {}
