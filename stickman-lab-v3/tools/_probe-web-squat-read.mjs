import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME = process.env.WEB_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const BASE = process.env.WEB_URL ?? 'http://localhost:5274/';
const SEED = process.env.SEED ? Number(process.env.SEED) : null;
const BUTTON = process.env.BUTTON ?? 'squatdown';
const DURATION = Number(process.env.DURATION ?? 14000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'chrome-squat-read-'));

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

const query = new URLSearchParams({ SQC_BROWSER_PROBE: '1', SQC_AUTO_RISE_ENABLE: BUTTON === 'squat' ? '1' : '0' });
if (SEED !== null) query.set('seed', String(SEED));
const EXTRA = process.env.EXTRA ?? '';
const url = `${BASE}?${query.toString()}${EXTRA}`;
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!globalThis.__SQC_MAIN_READY, { timeout: 60000 });
await wait(1200);
await page.click(`[data-act="${BUTTON}"]`);

const pick = () => {
  const g = globalThis;
  const dump = g.__jointDump?.() ?? [];
  const row = (n, a) => dump.find((l) => l.startsWith(`${n}/${a}\t`)) ?? '';
  const val = (n, a) => {
    const r = row(n, a);
    const cols = r.split('\t');
    return cols.length > 3 ? { angle: Number(cols[1]), vel: Number(cols[2]), tau: Number(cols[3]) } : null;
  };
  const rowIdx = (n, a) => dump.findIndex((l) => l.startsWith(`${n}/${a}\t`));
  const frameOf = (n, a) => {
    const i = rowIdx(n, a);
    const c = i > 0 ? g.__SQC_FRAME_COMMAND?.joints?.[i - 1] : null;
    if (!c) return null;
    return { qRef: +(c.qRef ?? 0).toFixed(4), kp: +(c.kp ?? 0).toFixed(1), kd: +(c.kd ?? 0).toFixed(1), tau: +(c.tau ?? 0).toFixed(1), mus: +(c.muscleTau ?? 0).toFixed(1), pas: +(c.passive ?? 0).toFixed(1), ext: +(c.external ?? 0).toFixed(1), drv: +(c.driveTau ?? 0).toFixed(1), grav: +(c.gravityTau ?? 0).toFixed(1), c: c.contact ? 1 : 0, lk: c.locked ? 1 : 0 };
  };
  const full = (n, a) => {
    const c = row(n, a).split('\t');
    if (c.length < 18) return null;
    return { a: +c[1], v: +c[2], tau: +c[3], cmd: +c[4], ap: +c[5], max: +c[6], sat: +c[7], wr: +c[8], act: +c[9], srv: +c[10], stf: +c[11], dmp: +c[12], ff: +c[13], bj: +c[17] };
  };
  const writerOf = (n, a) => (g.__SQC_FINAL_WRITER ?? {})[`${n}/${a}`] ?? '-';
  const allOf = (n, a) => (g.__SQC_ALL_WRITERS ?? {})[`${n}/${a}`] ?? [];
  const st0 = g.__SQC_STAGE0;
  const st1 = g.__SQC_STAGE1;
  const st2 = g.__SQC_STAGE2_STATE;
  const bud = g.__SQC_ANKLE_BUDGET;
  const hud = document.getElementById('hud')?.textContent ?? '';
  const fr = g.__SQC_PROBE?.frames ?? [];
  const last = fr[fr.length - 1];
  return {
    t: last ? +last.t.toFixed(2) : -1,
    hud: hud.split('\n').slice(0, 4).join(' | '),
    court: g.__SQC_COURT_STATE ?? null,
    rise: g.__SQC_RISE_CMD ?? null,
    riseWait: g.__SQC_RISE_WAIT ?? null,
    height: g.__SQR_RISE_HEIGHT ?? null,
    hipCorrDbg: g.__SQC_RISE_HIP_CORR ?? null,
    hip0ComDbg: g.__SQC_RISE_HIP0_COM ?? null,
    squatHandoff: g.__SQC_SQUAT_HANDOFF ? {
      keep: g.__SQC_SQUAT_HANDOFF.keep, fzL: +(g.__SQC_SQUAT_HANDOFF.fzL ?? 0).toFixed(0), fzR: +(g.__SQC_SQUAT_HANDOFF.fzR ?? 0).toFixed(0),
      copL: +(g.__SQC_SQUAT_HANDOFF.copL ?? 0).toFixed(3), copR: +(g.__SQC_SQUAT_HANDOFF.copR ?? 0).toFixed(3),
    } : null,
    riseHandoff: g.__SQC_RISE_HANDOFF ? {
      fzL: +(g.__SQC_RISE_HANDOFF.fzL ?? 0).toFixed(0), fzR: +(g.__SQC_RISE_HANDOFF.fzR ?? 0).toFixed(0),
      copL: +(g.__SQC_RISE_HANDOFF.copL ?? 0).toFixed(3), copR: +(g.__SQC_RISE_HANDOFF.copR ?? 0).toFixed(3),
    } : null,
    hip1: val('hip_l', 1), knee1: val('knee_l', 1), foot1: val('foot_l', 1),
    hip1f: frameOf('hip_l', 1), knee1f: frameOf('knee_l', 1), foot1f: frameOf('foot_l', 1),
    hip1w: writerOf('hip_l', 1), knee1w: writerOf('knee_l', 1), foot1w: writerOf('foot_l', 1),
    hip2w: writerOf('hip_l', 2), knee2w: writerOf('knee_l', 2), foot2w: writerOf('foot_l', 2),
    hip1all: allOf('hip_l', 1), knee1all: allOf('knee_l', 1), foot1all: allOf('foot_l', 1),
    knee1d: full('knee_l', 1), foot1d: full('foot_l', 1), hip1d: full('hip_l', 1),
    hip2f: frameOf('hip_l', 2), knee2f: frameOf('knee_l', 2), foot2f: frameOf('foot_l', 2),
    hip2d: full('hip_l', 2), knee2d: full('knee_l', 2), foot2d: full('foot_l', 2),
    hip2R: frameOf('hip_r', 2), knee2R: frameOf('knee_r', 2), hip2dR: full('hip_r', 2), knee2dR: full('knee_r', 2),
    foot2dL: full('foot_l', 2), foot2dR: full('foot_r', 2),
    hip2allL: allOf('hip_l', 2), hip2allR: allOf('hip_r', 2),
    hip2wL: writerOf('hip_l', 2), hip2wR: writerOf('hip_r', 2),
    execDetail: g.__SQC_EXEC_DETAIL ?? null,
    hip2cmdL: (g.__SQC_PD_COMMAND ?? {})['hip_l'] ?? null,
    hip2cmdR: (g.__SQC_PD_COMMAND ?? {})['hip_r'] ?? null,
    hip2splitL: (g.__PD_SPLIT ?? {})['hip_l/2'] ?? null,
    hip2splitR: (g.__PD_SPLIT ?? {})['hip_r/2'] ?? null,
    foot2wL: writerOf('foot_l', 2), foot2wR: writerOf('foot_r', 2),
    foot2allL: allOf('foot_l', 2), foot2allR: allOf('foot_r', 2),
    cmdPd: g.__SQC_CMD_PD ?? null,
    stage1Ext: g.__SQC_STAGE1_EXT ?? null,
    stage1Own: g.__SQC_STAGE1_OWN ?? null,
    wb: g.__SQC_STAGE1_WB ?? null,
    stage1Use: g.__SQC_USE_STAGE1 ?? null,
    contactQp: g.__SQC_STAGE1_CONTACT_QP ?? null,
    pdCmd: g.__SQC_PD_COMMAND ?? null,
    footForce: g.__SQC_STAGE1_FOOT_FORCE ?? null,
    directDbg: g.__SQC_DIRECT_DBG ?? null,
    targetFz: g.__SQC_TARGET_FZ ?? null,
    proposeDbg: g.__SQC_STAGE1_PROPOSE_DBG ?? null,
    controlBus: g.__SQC_CONTROL_BUS ?? null,
    squatFrameEntry: g.__SQC_SQUATFRAME_ENTRY ?? null,
    trace: g.__SQC_TRACE ?? null,
    stage1Upper: g.__SQC_STAGE1_UPPER ?? null,
    stage1C: g.__SQC_STAGE1C ?? null,
    worldIk: g.__SQC_WORLD_IK ?? null,
    ikSane: g.__SQC_IK_SANE ?? null,
    stage1B: g.__SQC_STAGE1B_ID ?? null,
    hipTarget: g.__SQC_STAGE1_HIP_TARGET ?? null,
    hipPd: g.__SQC_STAGE1_HIP_PD ?? null,
    hipExec: g.__SQC_HIP_EXEC ?? null,
    riseSettle: g.__SQR_RISE_SETTLE ?? null,
    s1bTrace: g.__SQC_STAGE1B_TRACE ?? null,
    copTrace: g.__SQC_STAGE1_COP_TRACE ?? null,
    copSrc: g.__SQC_STAGE1_COP_SRC ?? null,
    stage1BForce: g.__SQC_STAGE1B_FORCE ?? null,
    stage1BWb: g.__SQC_STAGE1B_WB ?? null,
    legId: g.__LEG_ID ?? null,
    hipTarget: g.__SQC_STAGE1_HIP_TARGET ?? null,
    hipPd: g.__SQC_STAGE1_HIP_PD ?? null,
    pdCommand: g.__SQC_PD_COMMAND ?? null,
    own: g.__SQC_STAGE1_OWN ?? null,
    stage1BTrace: g.__SQC_STAGE1B_TRACE ?? null,
    ankleCop: g.__SQC_ANKLE_COP_FB ?? null,
    anklePd: g.__SQC_ANKLE_PD ?? null,
    cmdRate: g.__SQC_STAGE1_CMD_RATE ?? null,
    dyn1: g.__SQC_STAGE1_DYNAMIC ?? null,
    fzBudget: g.__FZ_BUDGET ?? null,
    supportQp: g.__SQC_SUPPORT_QP ?? null,
    contactWrench: g.__SQC_CONTACT_WRENCH ?? null,
    hip0: val('hip_l', 0), knee0: val('knee_l', 0), foot0: val('foot_l', 0),
    hip2: val('hip_l', 2), knee2: val('knee_l', 2), foot2: val('foot_l', 2),
    feet: st0?.feet?.map((f) => ({
      copX: +(f.copX * 100).toFixed(2), fz: +f.fz.toFixed(0), contact: f.contact,
      grip: f.gripState, reserve: +(f.ankleReserve ?? 0).toFixed(2), cwc: +(f.cwcMargin ?? 0).toFixed(2),
    })) ?? null,
    stage1: st1 ? { fzL: +(st1.fzL ?? 0).toFixed(0), fzR: +(st1.fzR ?? 0).toFixed(0), copL: +((st1.copL ?? 0) * 100).toFixed(2), copR: +((st1.copR ?? 0) * 100).toFixed(2), ok: st1.feasible } : null,
    stage2: st2 ? { comX: +((st2.comX ?? 0) * 100).toFixed(2), comZ: +((st2.comZ ?? 0) * 100).toFixed(2), trunkP: +((st2.trunkPitch ?? 0) * 57.3).toFixed(0), trunkR: +((st2.trunkRoll ?? 0) * 57.3).toFixed(0) } : null,
    hipBalance: g.__SQC_HIP_BALANCE ?? null,
    hipLevel: g.__SQC_STAGE2_HIP_LEVEL ?? null,
    riseGate: g.__SQC_RISE_GATE ?? null,
    hipPolicy: g.__SQC_HIP_POLICY ?? null,
    budget: bud ? {
      l: bud.l ? { lock: +(bud.l.footLockReserve ?? 0).toFixed(0), sup: +(bud.l.alloc?.support ?? 0).toFixed(0), cmd: +(bud.l.ankleCmd ?? 0).toFixed(0), cap: +(bud.l.remainCap ?? 0).toFixed(0) } : null,
      r: bud.r ? { lock: +(bud.r.footLockReserve ?? 0).toFixed(0), sup: +(bud.r.alloc?.support ?? 0).toFixed(0), cmd: +(bud.r.ankleCmd ?? 0).toFixed(0), cap: +(bud.r.remainCap ?? 0).toFixed(0) } : null,
    } : null,
  };
};

const start = Date.now();
let lastPrint = 0;
let lastAx = 0;
while (Date.now() - start < DURATION) {
  await wait(100);
  const s = await page.evaluate(pick);
  const wall = (Date.now() - start) / 1000;
  if (wall - lastPrint < 0.25) continue;
  lastPrint = wall;
  const j = (v) => (v ? `${v.angle.toFixed(1)}°/${v.vel.toFixed(2)}` : '-');
  console.log(
    `W=${wall.toFixed(2)} t=${s.t.toFixed(2)} fall=${s.court ? (s.court.fall ?? '-') : '-'} ` +
    `knee1=${j(s.knee1)} foot1=${j(s.foot1)} hip1=${j(s.hip1)} ` +
    `knee2=${j(s.knee2)} foot2=${j(s.foot2)} hip2=${j(s.hip2)} ` +
    `fz=${s.feet?.map((f) => f.fz).join('/') ?? '-'} cop=${s.feet?.map((f) => f.copX).join('/') ?? '-'} grip=${s.feet?.map((f) => f.grip).join('/') ?? '-'} ` +
    `trunk=${s.stage2 ? `${s.stage2.trunkP}/${s.stage2.trunkR}` : '-'} ` +
    `rise=${s.rise ? JSON.stringify(s.rise) : '-'} sh=${s.squatHandoff ? JSON.stringify(s.squatHandoff) : '-'} rh=${s.riseHandoff ? JSON.stringify(s.riseHandoff) : '-'} hud="${s.hud.slice(-160)}"`,
  );
  if (wall - lastAx >= 0.5) { lastAx = wall;
    if (s.height) console.log(`HEIGHT W=${wall.toFixed(2)} ${JSON.stringify(s.height)}`);
    if (s.stage1Ext?.l || s.stage1Ext?.r) {
      const z = (v) => v ? { hip: v.id?.hip !== undefined ? +v.id.hip.toFixed(1) : null, knee: v.id?.knee !== undefined ? +v.id.knee.toFixed(1) : null, ankle: v.id?.ankle !== undefined ? +v.id.ankle.toFixed(1) : null, hipCmd: v.hipCmd !== undefined ? +v.hipCmd.toFixed(1) : null, kneeCmd: v.kneeCmd !== undefined ? +v.kneeCmd.toFixed(1) : null, fz: v.fz !== undefined ? +v.fz.toFixed(0) : null, grip: v.grip } : null;
      console.log(`STG W=${wall.toFixed(2)} t=${s.t.toFixed(2)} l=${JSON.stringify(z(s.stage1Ext.l))} r=${JSON.stringify(z(s.stage1Ext.r))} fzTgt=${s.stage1?.fzL ?? '-'}/${s.stage1?.fzR ?? '-'} copTgt=${s.stage1?.copL ?? '-'}/${s.stage1?.copR ?? '-'} ok=${s.stage1?.ok}`);
    }
    if (s.hip2d || s.knee2d) console.log(`FRC W=${wall.toFixed(2)} t=${s.t.toFixed(2)} hipL=${JSON.stringify({tgt:s.hip2f?.qRef,kp:s.hip2f?.kp,drv:s.hip2f?.drv,ap:s.hip2d?.ap,cmd:s.hip2d?.cmd,sat:s.hip2d?.sat,ff:s.hip2d?.ff})} kneeL=${JSON.stringify({tgt:s.knee2f?.qRef,kp:s.knee2f?.kp,drv:s.knee2f?.drv,ap:s.knee2d?.ap,cmd:s.knee2d?.cmd,sat:s.knee2d?.sat,ff:s.knee2d?.ff})} hipR=${JSON.stringify({tgt:s.hip2R?.qRef,kp:s.hip2R?.kp,drv:s.hip2R?.drv,ap:s.hip2dR?.ap,cmd:s.hip2dR?.cmd,sat:s.hip2dR?.sat,ff:s.hip2dR?.ff})} kneeR=${JSON.stringify({tgt:s.knee2R?.qRef,kp:s.knee2R?.kp,drv:s.knee2R?.drv,ap:s.knee2dR?.ap,cmd:s.knee2dR?.cmd,sat:s.knee2dR?.sat,ff:s.knee2dR?.ff})} fz=${s.feet?.map((f)=>f.fz).join('/')}`);
    if (s.hipCorrDbg || s.hip0ComDbg) console.log(`CORR W=${wall.toFixed(2)} hip=${JSON.stringify(s.hipCorrDbg)} hip0=${JSON.stringify(s.hip0ComDbg)}`);
    console.log(`FOOT W=${wall.toFixed(2)} t=${s.t.toFixed(2)} L=${JSON.stringify(s.foot2dL)} R=${JSON.stringify(s.foot2dR)} w=${s.foot2wL}/${s.foot2wR} allL=${JSON.stringify(s.foot2allL)} allR=${JSON.stringify(s.foot2allR)}`);
    console.log(`HIP W=${wall.toFixed(2)} t=${s.t.toFixed(2)} w=${s.hip2wL}/${s.hip2wR} allL=${JSON.stringify(s.hip2allL)} allR=${JSON.stringify(s.hip2allR)} splitL=${JSON.stringify(s.hip2splitL)} splitR=${JSON.stringify(s.hip2splitR)} cmdL=${JSON.stringify(s.hip2cmdL)} cmdR=${JSON.stringify(s.hip2cmdR)}`);
    if (s.execDetail) console.log(`EXEC W=${wall.toFixed(2)} t=${s.t.toFixed(2)} hipL=${JSON.stringify(s.execDetail['hip_l/2'])} hipR=${JSON.stringify(s.execDetail['hip_r/2'])}`);
    if (s.stage1Own) console.log(`OWN W=${wall.toFixed(2)} ${JSON.stringify(s.stage1Own)}`);
    if (s.stage1Use) console.log(`USE W=${wall.toFixed(2)} ${JSON.stringify(s.stage1Use)}`);
    if (s.contactQp) console.log(`QP W=${wall.toFixed(2)} ${JSON.stringify(s.contactQp)}`);
    if (s.footForce) console.log(`FF W=${wall.toFixed(2)} ${JSON.stringify(s.footForce)}`);
    if (s.directDbg) console.log(`DIR W=${wall.toFixed(2)} ${JSON.stringify(s.directDbg)}`);
    if (s.targetFz) console.log(`TFZ W=${wall.toFixed(2)} ${JSON.stringify(s.targetFz)}`);
    if (s.proposeDbg) console.log(`PROP W=${wall.toFixed(2)} ${JSON.stringify(s.proposeDbg)} bus=${JSON.stringify(s.controlBus)}`);
    if (s.squatFrameEntry) console.log(`SF W=${wall.toFixed(2)} ${JSON.stringify(s.squatFrameEntry)}`);
    if (s.trace) console.log(`TRACE W=${wall.toFixed(2)} ${JSON.stringify(s.trace.slice(-18))}`);
    if (s.stage1Upper) console.log(`UPPER W=${wall.toFixed(2)} ${JSON.stringify(s.stage1Upper)}`);
    if (s.stage1C) console.log(`S1C W=${wall.toFixed(2)} ${JSON.stringify(s.stage1C)}`);
    if (s.worldIk) console.log(`IK W=${wall.toFixed(2)} ${JSON.stringify(s.worldIk)} sane=${JSON.stringify(s.ikSane)}`);
    if (s.stage1B) console.log(`S1B W=${wall.toFixed(2)} ${JSON.stringify(s.stage1B)}`);
    if (s.hipTarget) console.log(`HT W=${wall.toFixed(2)} ${JSON.stringify(s.hipTarget)}`);
    if (s.hipPd) console.log(`HPD W=${wall.toFixed(2)} ${JSON.stringify(s.hipPd)}`);
    if (s.hipExec) console.log(`HEX W=${wall.toFixed(2)} ${JSON.stringify(s.hipExec)}`);
    if (s.riseSettle) console.log(`SETTLE W=${wall.toFixed(2)} ${JSON.stringify(s.riseSettle)}`);
    if (s.s1bTrace) console.log(`S1BT W=${wall.toFixed(2)} ${JSON.stringify(s.s1bTrace.slice(-12))}`);
    if (s.copTrace) console.log(`COPT W=${wall.toFixed(2)} ${JSON.stringify(s.copTrace)}`);
    if (s.copSrc) console.log(`COPSRC W=${wall.toFixed(2)} ${JSON.stringify(s.copSrc)}`);
    if (s.stage1BForce) console.log(`FORCE W=${wall.toFixed(2)} ${JSON.stringify(s.stage1BForce)}`);
    if (s.stage1BWb) console.log(`WB2 W=${wall.toFixed(2)} ${JSON.stringify(s.stage1BWb)}`);
    if (s.legId) console.log(`LEGID W=${wall.toFixed(2)} ${JSON.stringify(s.legId)}`);
    if (s.hipTarget || s.hipPd || s.pdCommand || s.own) console.log(`S1BSTATE W=${wall.toFixed(2)} ${JSON.stringify({ hipTarget: s.hipTarget, hipPd: s.hipPd, own: s.own, hip: s.pdCommand?.hip_l, knee: s.pdCommand?.knee_l, foot0: s.pdCommand?.['foot_l/0'], foot2: s.pdCommand?.['foot_l/2'] })}`);
    if (s.stage1BTrace) console.log(`S1BTR W=${wall.toFixed(2)} ${JSON.stringify(s.stage1BTrace.slice(-10))}`);
    if (s.ankleCop) console.log(`AC W=${wall.toFixed(2)} ${JSON.stringify(s.ankleCop)}`);
    if (s.anklePd) console.log(`AP W=${wall.toFixed(2)} ${JSON.stringify(s.anklePd)}`);
    if (s.pdCmd) console.log(`PD W=${wall.toFixed(2)} footL=${JSON.stringify(s.pdCmd['foot_l/2'])} footR=${JSON.stringify(s.pdCmd['foot_r/2'])}`);
    if (s.cmdRate) console.log(`RATE W=${wall.toFixed(2)} ${JSON.stringify(s.cmdRate)}`);
    if (s.hipBalance) {
      const h = s.hipBalance;
      console.log(`HBAL W=${wall.toFixed(2)} t=${s.t.toFixed(2)} ${JSON.stringify({
        valid: h.valid, strategy: h.strategy, reason: h.reason, stance: h.stanceSide,
        rollRaw: h.frameRollError, rollDev: h.rollDeviation, rollVel: h.pelvisRollVel,
        loadL: h.loadL, loadR: h.loadR, asym: h.loadAsym, unloaded: h.unloadedSide, trend: h.trendelenburg,
        xcomZ: h.xcomZErr, copM: h.copMarginNorm, demL: h.demandVsReserveL, demR: h.demandVsReserveR,
        inten: h.hipStrategy, bias: h.hipBias, biasL: h.hipBiasL, biasR: h.hipBiasR, auth: h.authority,
      })}`);
    }
    if (s.riseGate) console.log(`GATE W=${wall.toFixed(2)} ${JSON.stringify(s.riseGate)}`);
    if (s.hipLevel) console.log(`HLEV W=${wall.toFixed(2)} ${JSON.stringify(s.hipLevel)}`);
    if (s.dyn1) console.log(`DYN W=${wall.toFixed(2)} ${JSON.stringify(s.dyn1)}`);
    if (s.wb) console.log(`WB W=${wall.toFixed(2)} ${JSON.stringify(s.wb)}`);
    console.log(`AX W=${wall.toFixed(2)} t=${s.t.toFixed(2)} hip1=${JSON.stringify(s.hip1d)} knee1=${JSON.stringify(s.knee1d)} foot1=${JSON.stringify(s.foot1d)}`);
    console.log(`LEG W=${wall.toFixed(2)} t=${s.t.toFixed(2)} hip2=${JSON.stringify(s.hip2f ?? s.hip2d)} knee2=${JSON.stringify(s.knee2f ?? s.knee2d)} foot2=${JSON.stringify(s.foot2f ?? s.foot2d)} | w=${s.hip2w}/${s.knee2w}/${s.foot2w}`);
    if (s.knee1w !== '-' || s.foot1w !== '-' || s.hip1w !== '-') console.log(`AXW W=${wall.toFixed(2)} hip1=${s.hip1w} knee1=${s.knee1w} foot1=${s.foot1w} | kneeAll=${JSON.stringify(s.knee1all.slice(-3))} footAll=${JSON.stringify(s.foot1all.slice(-3))}`);
  }
  if (s.hud.includes('倒下@')) break;
}
console.log('ERRORS ' + JSON.stringify(errors.slice(0, 5)));
await browser.close();
try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
