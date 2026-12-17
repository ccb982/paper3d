import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME = process.env.WEB_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const BASE = process.env.WEB_URL ?? 'http://127.0.0.1:5274/';
const SEED = Number(process.env.SEED ?? 3009);
const CYCLES = Number(process.env.CYCLES ?? 2);
const CYCLE_MS = Number(process.env.CYCLE_MS ?? 25000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'chrome-cycles-'));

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
const q = new URLSearchParams({ SQC_BROWSER_PROBE: '1', seed: String(SEED) });
await page.goto(`${BASE}?${q.toString()}${process.env.WEB_EXTRA ?? ''}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!globalThis.__SQC_MAIN_READY, { timeout: 60000 });
await wait(1500);
await page.bringToFront();

const pick = () => {
  const g = globalThis;
  const w = g.__SQC_RISE_WORLD;
  if (!w) return { err: 'no-world' };
  const buf = new Float64Array(3);
  w.body.com(buf);
  const rt = g.__SQC_STAND_RIGHTING ?? null;
  const aw = g.__SQC_SQUAT_ALIGN_WAIT ?? null;
  const cp = g.__SQC_CMD_PD ?? null;
  const s0 = g.__SQC_STAGE0 ?? null;
  const court = g.__SQC_COURT_STATE ?? null;
  const hud = (document.getElementById('hud')?.textContent ?? '').replace(/\n/g, ' | ');
  const arm = (n, ax = 2) => { const i = w.body.dofByName(n, ax); return i >= 0 ? +(w.body.dofs[i].angle * 57.3).toFixed(1) : 0; };
  let worstSym = { name: '-', v: 0 };
  for (const [ln, rn] of [['hip_l', 'hip_r'], ['knee_l', 'knee_r'], ['foot_l', 'foot_r']]) {
    for (const ax of [0, 1, 2]) {
      const sgn = ax === 2 ? 1 : -1;
      const iL = w.body.dofByName(ln, ax), iR = w.body.dofByName(rn, ax);
      if (iL < 0 || iR < 0) continue;
      const v = Math.abs(w.body.dofs[iL].angle - sgn * w.body.dofs[iR].angle);
      if (v > worstSym.v) worstSym = { name: `${ln}/${ax}-${rn}/${ax}`, v };
    }
  }
  for (const nm of ['spine1', 'spine2', 'spine3', 'neck']) for (const ax of [0, 1]) {
    const i = w.body.dofByName(nm, ax); if (i < 0) continue;
    const v = Math.abs(w.body.dofs[i].angle);
    if (v > worstSym.v) worstSym = { name: `${nm}/${ax}`, v };
  }
  return {
    worstSym: `${worstSym.name}:${(worstSym.v * 57.3).toFixed(2)}deg`,
    t: +w.clock.toFixed(2),
    com: [+buf[0].toFixed(3), +buf[2].toFixed(3)],
    fz: [+w.body.footNormalForce('l', w.dt).toFixed(0), +w.body.footNormalForce('r', w.dt).toFixed(0)],
    rt: rt ? { a: rt.active, f: rt.force, al: rt.align, b: rt.blend, err: rt.err } : null,
    aw: aw ? { w: aw.t_wait, s: aw.settled } : null,
    cp: cp ? `${cp.cmd}/${cp.mode}` : '-',
    state: g.__SQC_RISE_V2_ACTIVE ?? 0,
    autoRise: g.__SQC_AUTO_RISE ?? null,
    riseCmd: g.__SQC_RISE_CMD ? { p: g.__SQC_RISE_CMD.p, done: g.__SQC_RISE_CMD.done } : null,
    court,
    feet: s0?.feet?.map((f) => ({ grip: f.gripState, why: f.gripStateReason, fz: +(f.fz ?? 0).toFixed(0), x: +(f.footX ?? 0).toFixed(3), z: +(f.footZ ?? 0).toFixed(3), cxs: +(f.supportCenterX ?? 0).toFixed(3), czs: +(f.supportCenterZ ?? 0).toFixed(3), slip: +(f.slipSpeed ?? 0).toFixed(3), flat: f.flat ? 1 : 0 })) ?? null,
    hipL: arm('hip_l'), kneeL: arm('knee_l'), hipR: arm('hip_r'), kneeR: arm('knee_r'),
    fallHud: /倒下@([\d.]+)/.exec(hud)?.[1] ?? null,
    baseMatch: /伺服: (\w+)/.exec(hud)?.[1] ?? null,
    actMatch: /动作: ([^\s]+)/.exec(hud)?.[1] ?? null,
    stageMatch: /阶段: ([^\s|]+)/.exec(hud)?.[1] ?? null,
  };
};

for (let cycle = 1; cycle <= CYCLES; cycle++) {
  console.log(`\n=== CYCLE ${cycle} click squat ===`);
  // pick arm action sometimes before squat to test preemption
  if (process.env.ARM_CYCLE === String(cycle)) {
    await page.click('[data-act="g:举手"]');
    await wait(400);
  }
  await page.click('[data-act="squat"]');
  const start = Date.now();
  let lastKey = '';
  let sawSquat = false;
  let sawRise = false;
  let done = false;
  let alignSettled = false;
  let badGrip = 0;
  let maxSlip = 0;
  let foot0 = null;
  let lastLog = 0;
  while (Date.now() - start < CYCLE_MS) {
    await wait(100);
    const wall = (Date.now() - start) / 1000;
    const s = await page.evaluate(pick);
    if (s.err) continue;
    const key = `${s.cp}|${s.baseMatch}|${s.stageMatch}|${s.aw?.s ?? '-'}|${s.state}|${s.riseCmd?.done ?? '-'}`;
    if (foot0 === null && s.feet) foot0 = s.feet.map((f) => [f.x, f.z]);
    if (s.feet) {
      for (const f of s.feet) {
        if (f.grip === 'slipping' || f.grip === 'rocking' || f.grip === 'lost') badGrip++;
        maxSlip = Math.max(maxSlip, f.slip || 0);
      }
    }
    if (s.cp === 'squat/squat' || s.court?.exists) sawSquat = true;
    if (s.riseCmd || s.state === 1) sawRise = true;
    if (s.aw && s.aw.s === 1 && !alignSettled && s.rt?.al) {
      alignSettled = true;
      const e = s.rt.err;
      console.log(`ALIGN_SETTLED W=${wall.toFixed(2)} wait=${s.aw.w} center=${e.centerErr} load=${e.loadAsym} sym=${e.symErr} armErr=${e.armErr} armSym=${e.armSymErr} vel=${e.velMax} fz=${s.fz.join('/')} com=(${s.com.join(',')})`);
    }
    if (key !== lastKey || wall - lastLog > 1.5) {
      lastKey = key; lastLog = wall;
      console.log(`W=${wall.toFixed(2)} t=${s.t} cp=${s.cp} base=${s.baseMatch} stage=${s.stageMatch} aw=${s.aw ? `${s.aw.w}/${s.aw.s}` : '-'} rt=${s.rt ? `${s.rt.a}/${s.rt.b} E=${s.rt.err ? `c${s.rt.err.centerErr} l${s.rt.err.loadAsym} s${s.rt.err.symErr} a${s.rt.err.armErr} as${s.rt.err.armSymErr} v${s.rt.err.velMax} ws=${s.worstSym}` : '-'}` : '-'} court=${JSON.stringify(s.court)} fz=${s.fz.join('/')} com=(${s.com.join(',')}) hip/knee=${s.hipL}/${s.kneeL} feet=${JSON.stringify(s.feet)}`);
    }
    if (s.fallHud) { console.log(`FALL W=${wall.toFixed(2)} at ${s.fallHud}`); break; }
    if (sawSquat && s.cp === 'stand/standV2' && s.baseMatch === 'stand' && !s.aw && !s.riseCmd && !s.rt?.al && !s.rt?.force) {
      // back to stand after a squat cycle; give it a moment
      console.log(`BACK_TO_STAND W=${wall.toFixed(2)} t=${s.t} com=(${s.com.join(',')}) fz=${s.fz.join('/')} feet=${JSON.stringify(s.feet)}`);
      done = true;
      break;
    }
  }
  console.log(`CYCLE ${cycle} ${done ? 'DONE' : 'NOT-DONE'} badGripSamples=${badGrip} maxSlip=${maxSlip.toFixed(3)} footStart=${JSON.stringify(foot0)}`);
  if (!done) break;
  await wait(1200);
}
console.log('ERRORS', JSON.stringify(errors.slice(0, 5)));
await browser.close();
try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
