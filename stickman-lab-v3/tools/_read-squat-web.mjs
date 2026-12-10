import puppeteer from 'puppeteer-core';

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await puppeteer.launch({
  headless: false,
  executablePath: edge,
  args: ['--no-first-run', '--no-default-browser-check', '--window-size=1280,900'],
  defaultViewport: { width: 1280, height: 900 },
});
const page = await browser.newPage();
const logs = [];
page.on('console', (m) => logs.push(`[console:${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const url = process.env.SQUAT_URL || 'http://127.0.0.1:5173/';
const buttonSel = process.env.SQUAT_BUTTON || '#actions button[data-act="squatdown"]';
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForSelector(buttonSel, { timeout: 30000 });
await page.waitForFunction(() => globalThis.__jointDump !== undefined, { timeout: 30000 });
await new Promise((r) => setTimeout(r, 1500));
await page.bringToFront();
await page.click(buttonSel);
await new Promise((r) => setTimeout(r, 800));
const clicked = await page.evaluate(() => {
  const hud = document.getElementById('hud');
  return {
    hud: hud ? hud.textContent.split('\n').slice(0, 6) : [],
    frame: globalThis.__SQC_FRAME_COUNT,
    vis: document.visibilityState,
    last: globalThis.__SQC_LAST_FRAME_AT,
  };
});
console.log('CLICKED ' + JSON.stringify(clicked));

const pick = () => {
  const g = globalThis;
  const hud = document.getElementById('hud')?.textContent ?? '';
  const dump = g.__jointDump ? g.__jointDump() : [];
  const row = (name, ax) => dump.find((l) => l.startsWith(`${name}/${ax}\t`)) ?? '';
  return {
    frame: g.__SQC_FRAME_COUNT,
    last: +(g.__SQC_LAST_FRAME_AT ?? 0).toFixed(0),
    envAuto: g.__ENV?.SQC_AUTO_RISE_ENABLE,
    baseHud: hud.split('\n').slice(0, 6).join(' | '),
    court: g.__SQC_COURT_STATE ?? null,
    rise: g.__SQC_RISE_CMD ?? null,
    wait: g.__SQC_RISE_WAIT ?? null,
    dyn: g.__SQC_STAGE1_DYNAMIC ?? null,
    hipL: row('hip_l', 2), kneeL: row('knee_l', 2), footL: row('foot_l', 2),
    hipR: row('hip_r', 2), kneeR: row('knee_r', 2), footR: row('foot_r', 2),
  };
};
const t0 = Date.now();
for (let i = 0; i < 22; i++) {
  await new Promise((r) => setTimeout(r, 800));
  const s = await page.evaluate(pick);
  console.log('WEB ' + JSON.stringify({ elapsed: +((Date.now() - t0) / 1000).toFixed(1), ...s }));
}
console.log('LOGS ' + JSON.stringify(logs.slice(-10)));
await browser.close();
