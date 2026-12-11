import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME = process.env.WEB_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const BASE = process.env.WEB_URL ?? 'http://localhost:5274/';
const SEED = Number(process.env.SEED ?? 394527);
const SIGN = Number(process.env.COP_SIGN ?? 1);
const KP = Number(process.env.COP_KP ?? 2);
const STEP = Number(process.env.COP_STEP ?? 0.02);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'chrome-cop-step-'));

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

const url = `${BASE}?seed=${SEED}&SQC_BROWSER_PROBE=1&SQC_AUTO_RISE_ENABLE=0`;
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!globalThis.__SQC_MAIN_READY, { timeout: 60000 });
await wait(1200);
await page.click('[data-act="squatdown"]');

// 等到 handoff：__SQC_PROBE 开始有帧
for (let i = 0; i < 150; i++) {
  await wait(200);
  const n = await page.evaluate(() => globalThis.__SQC_PROBE?.frames?.length ?? 0);
  if (n > 0) break;
}
await wait(250);
await page.evaluate((sign, kp) => {
  const env = globalThis.__ENV;
  env.SQC_ANKLE_COP_FB = '1';
  env.SQC_ANKLE_COP_SIGN = String(sign);
  env.SQC_ANKLE_COP_KP = String(kp);
  env.SQC_ANKLE_COP_STEP = '0';
}, SIGN, KP);

const read = () => {
  const st0 = globalThis.__SQC_STAGE0;
  const fb = globalThis.__SQC_ANKLE_COP_FB;
  const bud = globalThis.__SQC_ANKLE_BUDGET;
  const fr = globalThis.__SQC_PROBE?.frames ?? [];
  const last = fr[fr.length - 1];
  const side = (k) => {
    const L = k === 'l';
    return {
      cop: st0?.feet?.[L ? 0 : 1]?.copX ?? 0,
      fz: st0?.feet?.[L ? 0 : 1]?.fz ?? 0,
      tauCop: fb?.[k]?.tauCop ?? 0,
      copErr: fb?.[k]?.copErr ?? 0,
      support: bud?.[k]?.alloc?.support ?? 0,
      ankleCmd: bud?.[k]?.ankleCmd ?? 0,
      footLockReserve: bud?.[k]?.footLockReserve ?? 0,
      remainCap: bud?.[k]?.remainCap ?? 0,
    };
  };
  return {
    t: +(last?.t ?? 0).toFixed(3), fall: last?.fall ?? -1,
    copL: +side('l').cop.toFixed(4), copR: +side('r').cop.toFixed(4),
    fzL: +side('l').fz.toFixed(1), fzR: +side('r').fz.toFixed(1),
    l: side('l'), r: side('r'),
    court: globalThis.__SQC_COURT_STATE ?? null,
  };
};

const sample = async (label) => {
  const s = await page.evaluate(read);
  console.log(`STEP ${label} ` + JSON.stringify(s));
  return s;
};

await sample('base0');
await wait(120);
await sample('base1');
for (const [label, step] of [['plus', STEP], ['minus', -STEP], ['zero', 0]]) {
  await page.evaluate((v) => { globalThis.__ENV.SQC_ANKLE_COP_STEP = String(v); }, step);
  await wait(300);
  const s = await sample(label);
  if (s.fall >= 0) break;
}

console.log('ERRORS ' + JSON.stringify(errors.slice(0, 5)));
await browser.close();
try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
