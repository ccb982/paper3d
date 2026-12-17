import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME = process.env.WEB_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const BASE = process.env.WEB_URL ?? 'http://127.0.0.1:5274/';
const SEED = Number(process.env.SEED ?? 3009);
const DURATION = Number(process.env.DURATION ?? 6000);
const ARM = process.env.ARM === '1';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'chrome-align-probe-'));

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
await page.goto(`${BASE}?${q.toString()}${process.env.WEB_EXTRA ?? ''}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!globalThis.__SQC_MAIN_READY, { timeout: 60000 });
await wait(1500);
await page.bringToFront();

if (ARM) {
  await page.click('[data-act="g:举手"]');
  await wait(500);
}

const pick = () => {
  const g = globalThis;
  const w = g.__SQC_RISE_WORLD;
  if (!w) return { err: 'no-world' };
  const buf = new Float64Array(3);
  w.body.com(buf);
  const ang = (n, ax = 2) => { const i = w.body.dofByName(n, ax); return i >= 0 ? w.body.dofs[i].angle : 0; };
  const vel = (n, ax = 2) => { const i = w.body.dofByName(n, ax); return i >= 0 ? w.body.dofs[i].vel : 0; };
  const tau = (n, ax = 2) => { const i = w.body.dofByName(n, ax); return i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0; };
  const tmax = (n, ax = 2) => { const i = w.body.dofByName(n, ax); return i >= 0 ? w.body.dofs[i].tauMax : 1; };
  const s0 = g.__SQC_STAGE0 ?? null;
  let worstSym = { name: '-', v: 0 };
  for (const [ln, rn] of [['hip_l', 'hip_r'], ['knee_l', 'knee_r'], ['foot_l', 'foot_r']]) {
    for (const ax of [0, 1, 2]) {
      const sgn = ax === 2 ? 1 : -1;
      const v = Math.abs(ang(ln, ax) - sgn * ang(rn, ax));
      if (v > worstSym.v) worstSym = { name: `${ln}/${ax}-${rn}/${ax}`, v };
    }
  }
  for (const nm of ['spine1', 'spine2', 'spine3', 'neck']) for (const ax of [0, 1]) {
    const v = Math.abs(ang(nm, ax));
    if (v > worstSym.v) worstSym = { name: `${nm}/${ax}`, v };
  }
  let worstVel = { name: '-', v: 0 };
  for (const d of w.body.dofs) {
    if (!/^(hip|knee|foot|ankle|shoulder|elbow)_/.test(d.name)) continue;
    if (Math.abs(d.vel) > worstVel.v) worstVel = { name: `${d.name}/${d.axis}`, v: Math.abs(d.vel) };
  }
  let worstArm = { name: '-', v: 0 };
  for (const pair of [['shoulder_l', 'shoulder_r'], ['elbow_l', 'elbow_r']]) {
    for (const ax of [0, 1, 2]) {
      const v = Math.abs(ang(pair[0], ax) - (ax === 2 ? 1 : -1) * ang(pair[1], ax));
      if (v > worstArm.v) worstArm = { name: `${pair[0]}/${ax}`, v };
    }
  }
  const feetMid = s0?.feet?.length === 2
    ? [0.5 * (s0.feet[0].footX + s0.feet[1].footX), 0.5 * (s0.feet[0].footZ + s0.feet[1].footZ)]
    : [ang('foot_l'), ang('foot_r')];
  return {
    t: +w.clock.toFixed(3),
    com: [+buf[0].toFixed(4), +buf[2].toFixed(4)],
    mid: [Number(feetMid[0]).toFixed(4), Number(feetMid[1]).toFixed(4)],
    fz: [+w.body.footNormalForce('l', w.dt).toFixed(1), +w.body.footNormalForce('r', w.dt).toFixed(1)],
    rt: g.__SQC_STAND_RIGHTING ?? null,
    aw: g.__SQC_SQUAT_ALIGN_WAIT ?? null,
    cp: g.__SQC_CMD_PD ? { cmd: g.__SQC_CMD_PD.cmd, mode: g.__SQC_CMD_PD.mode } : null,
    court: g.__SQC_COURT_STATE ?? null,
    hud: (document.getElementById('hud')?.textContent ?? '').replace(/\n/g, ' | ').slice(0, 160),
    s0f: s0?.feet ? s0.feet.map((f) => ({ st: f.state, grip: f.gripState, why: f.gripStateReason, cxs: +(f.supportCenterX ?? 0).toFixed(3), czs: +(f.supportCenterZ ?? 0).toFixed(3), c: f.contact ? 1 : 0, fz: +(f.fz ?? 0).toFixed(0), fx: +(f.footX ?? 0).toFixed(3), fzpos: +(f.footZ ?? 0).toFixed(3), copX: +(f.copX ?? 0).toFixed(3), copZ: +(f.copZ ?? 0).toFixed(3), flat: f.flat ? 1 : 0, slipV: +(f.slipSpeed ?? 0).toFixed(3), fric: +(f.frictionUse ?? 0).toFixed(2), area: +(f.supportAreaRatio ?? 0).toFixed(2), tilt: +(f.footTilt ?? 0).toFixed(3), rrate: +(f.footRotationRate ?? 0).toFixed(2), cwc: +(f.cwcMargin ?? 0).toFixed(2), cPitchErr: +(f.footPitchTargetError ?? 0).toFixed(3), cRollErr: +(f.footRollTargetError ?? 0).toFixed(3), copM: +(f.copMargin ?? 0).toFixed(2) })) : null,
    arm: {
      shL: +(ang('shoulder_l', 0) * 57.3).toFixed(1), shR: +(ang('shoulder_r', 0) * 57.3).toFixed(1),
      shL2: +(ang('shoulder_l', 2) * 57.3).toFixed(1), shR2: +(ang('shoulder_r', 2) * 57.3).toFixed(1),
      elL: +(ang('elbow_l', 2) * 57.3).toFixed(1), elR: +(ang('elbow_r', 2) * 57.3).toFixed(1),
      vmax: +Math.max(Math.abs(vel('shoulder_l', 0)), Math.abs(vel('shoulder_r', 0)), Math.abs(vel('elbow_l', 2)), Math.abs(vel('elbow_r', 2))).toFixed(2),
    },
    j: {
      hL: +(ang('hip_l', 2) * 57.3).toFixed(2), hR: +(ang('hip_r', 2) * 57.3).toFixed(2),
      kL: +(ang('knee_l', 2) * 57.3).toFixed(2), kR: +(ang('knee_r', 2) * 57.3).toFixed(2),
      fL0: +(ang('foot_l', 0) * 57.3).toFixed(2), fR0: +(ang('foot_r', 0) * 57.3).toFixed(2),
      fL2: +(ang('foot_l', 2) * 57.3).toFixed(2), fR2: +(ang('foot_r', 2) * 57.3).toFixed(2),
      sp0: +(Math.max(Math.abs(ang('spine1', 0)), Math.abs(ang('spine2', 0)), Math.abs(ang('spine3', 0))) * 57.3).toFixed(2),
      sp1: +(Math.max(Math.abs(ang('spine1', 1)), Math.abs(ang('spine2', 1)), Math.abs(ang('spine3', 1))) * 57.3).toFixed(2),
    },
    worst: { sym: `${worstSym.name}:${(worstSym.v*57.3).toFixed(2)}deg`, vel: `${worstVel.name}:${worstVel.v.toFixed(2)}`, arm: `${worstArm.name}:${(worstArm.v*57.3).toFixed(2)}deg` },
    cap: {
      hipFrac: +(Math.max(Math.abs(tau('hip_l', 2)) / tmax('hip_l', 2), Math.abs(tau('hip_r', 2)) / tmax('hip_r', 2))).toFixed(3),
      ankFrac: +(Math.max(Math.abs(tau('foot_l', 2)) / tmax('foot_l', 2), Math.abs(tau('foot_r', 2)) / tmax('foot_r', 2))).toFixed(3),
      ank0Frac: +(Math.max(Math.abs(tau('foot_l', 0)) / tmax('foot_l', 0), Math.abs(tau('foot_r', 0)) / tmax('foot_r', 0))).toFixed(3),
      tauHip: [+tau('hip_l', 2).toFixed(1), +tau('hip_r', 2).toFixed(1)],
      tauAnk: [+tau('foot_l', 2).toFixed(1), +tau('foot_r', 2).toFixed(1)],
      tauAnk0: [+tau('foot_l', 0).toFixed(1), +tau('foot_r', 0).toFixed(1)],
    },
  };
};

if (process.env.CLICK !== '0') await page.click('[data-act="squatdown"]');
const start = Date.now();
let last = -1;
while (Date.now() - start < DURATION) {
  await wait(60);
  const wall = (Date.now() - start) / 1000;
  const s = await page.evaluate(pick);
  if (wall - last < 0.2) continue;
  last = wall;
  const fzL = s.fz?.[0] ?? 0;
  const fzR = s.fz?.[1] ?? 0;
  const share = fzL + fzR > 1 ? fzL / (fzL + fzR) : 0;
  const e = s.rt?.err ?? {};
  console.log(
    `W=${wall.toFixed(2)} t=${s.t} cp=${s.cp?.cmd ?? '-'}/${s.cp?.mode ?? '-'} aw=${s.aw ? `${s.aw.t_wait}/${s.aw.settled}` : '-'} ` +
    `com=(${s.com?.[0]},${s.com?.[1]}) dMid=(${(s.com?.[0] - s.mid?.[0]).toFixed(4)},${(s.com?.[1] - s.mid?.[1]).toFixed(4)}) ` +
    `fz=${fzL.toFixed(1)}/${fzR.toFixed(1)} ${(share * 100).toFixed(0)}% ` +
    `right=${s.rt ? `${s.rt.active}/${s.rt.blend}` : '-'} center=${e.centerErr} load=${e.loadAsym} sym=${e.symErr} armErr=${e.armErr} vel=${e.velMax} ` +
    `arms=[${s.arm?.shL},${s.arm?.shR};${s.arm?.shL2},${s.arm?.shR2};${s.arm?.elL},${s.arm?.elR}] av=${s.arm?.vmax} ` +
    `joints=[${s.j?.hL},${s.j?.hR};${s.j?.kL},${s.j?.kR};${s.j?.fL0},${s.j?.fR0};${s.j?.fL2},${s.j?.fR2}] sp=${s.j?.sp0}/${s.j?.sp1} ` +
    `sc=${s.s0f?.map((f) => `${f.cxs},${f.czs},${f.grip},${f.slipV},t${f.tilt},r${f.rrate}`).join(' | ')} court=${JSON.stringify(s.court)}`,
  );
}
console.log('ERRORS', JSON.stringify(errors.slice(0, 5)));
await browser.close();
try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
