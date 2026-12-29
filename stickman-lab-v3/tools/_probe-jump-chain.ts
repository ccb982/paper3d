import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { resetBaseTable } from '../src/core/servo/baseTable';
import { resetRescueState } from '../src/core/servo/rescue';
import { supportCleanReset } from '../src/core/servo/supportClean';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import {
  DEFAULT_STAGE2_PHASE_VECTOR, stage2PhaseFromVector, setStage2PhaseTable,
} from '../src/core/servo/stage2PhaseTable';
import { freezeUpperStep } from '../src/core/servo/rescue';

const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WEB_SEED?: number;
  __PRED_OFF_RT?: boolean;
  __SQC_STAGE0?: { feet: Array<{ footX: number; footY: number; footZ: number; contact: boolean; fz: number }> };
  __SQC_BOUNCE_ACTIVE?: unknown;
  __SQC_BOUNCE_OUT?: unknown;
  __SQC_RISE_CMD?: { p?: number; done?: number };
  __SQC_JUMP_STATE?: { phase?: string; p?: number; jumpT?: number };
  __SQC_JUMP_ACTIVE?: unknown;
  __SQC_PRE_SQUAT_ALIGN?: { active?: boolean; reason?: string; total?: number };
  __SQC_CMD_PD?: { cmd?: string };
};
const [descArg = '1.0', roundsArg = '3', seedArg = '3009', waitArg = '0.4'] = g.__PROBE_ARGS ?? [];
const descentT = Number(descArg) || 1.0;
const rounds = Math.max(1, Number(roundsArg) || 3);
const seed = Number(seedArg) || 3009;
const waitAfterFinish = Math.max(0, Number(waitArg) || 0.4);
g.__SQC_WEB_SEED = seed;
g.__PRED_OFF_RT = true;
process.env.V3_AR_MODE ??= 'assist';
let rng = (seed * 100 + 1) >>> 0;
Math.random = () => {
  rng = (rng + 0x6d2b79f5) >>> 0;
  let t = Math.imul(rng ^ (rng >>> 15), 1 | rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const report = console.log;
console.log = () => {};
setStage2Baseline(DEFAULT_STAGE2_BASELINE);
setStage2PhaseTable(stage2PhaseFromVector(DEFAULT_STAGE2_PHASE_VECTOR));
resetBaseTable();
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
supportCleanReset();
resetRescueState();
ctl.actions.idleEnabled = false;
const body = w.body;
const out: Array<Record<string, unknown>> = [];

const footYawNow = (side: 'l' | 'r'): number => {
  const bi = w.body.indexByKey.get(`foot_${side}`);
  if (bi === undefined) return 0;
  const q = w.body.bodies[bi]!.rotation();
  const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  const x = q.x / n, y = q.y / n, z = q.z / n, ww = q.w / n;
  return Math.atan2(-2 * (x * z - y * ww), 1 - 2 * (y * y + z * z));
};
const legQ = (): Record<string, number> => {
  const o: Record<string, number> = {};
  for (const nm of ['hip_l','hip_r','knee_l','knee_r','foot_l','foot_r']) for (const ax of [0,1,2]) {
    const i = w.body.dofByName(nm, ax); if (i >= 0) o[`${nm}${ax}`] = +w.body.dofs[i]!.angle.toFixed(3);
  }
  return o;
};


const trimK = Number(process.env.SQC_PROBE_TRIM_K) || 0;
const trimStart = Number(process.env.SQC_PROBE_TRIM_Z0 ?? -0.024);
const trimWK = Number(process.env.SQC_PROBE_TRIM_WK) || 0;
let trimZ = trimStart, trimW = 0;
const homeC0 = new Float64Array(3); w.body.com(homeC0);
const homeFeet0 = g.__SQC_STAGE0?.feet ?? [];
const homeZ = homeC0[2]!;
let homeW = homeFeet0.length >= 2 ? Math.abs(homeFeet0[0]!.footZ - homeFeet0[1]!.footZ) : 0.326;
if (!(homeW > 0.05)) homeW = 0.326;
let homeX = homeC0[0]!;
for (let round = 1; round <= rounds; round++) {
  if (round > 1 && (trimK > 0 || trimWK > 0)) {
    const cc = new Float64Array(3); w.body.com(cc);
    if (trimK > 0) {
      const ez = cc[2]! - homeZ;
      trimZ += -trimK * ez;
      trimZ = Math.max(-0.09, Math.min(0.09, trimZ));
      process.env.SQC_JUMP_PLACE_Z_OFF = String(trimZ);
    }
    if (trimWK > 0) {
      const ff = g.__SQC_STAGE0?.feet ?? [];
      const cw = ff.length >= 2 ? Math.abs(ff[0]!.footZ - ff[1]!.footZ) : homeW;
      trimW += trimWK * (homeW - cw);
      trimW = Math.max(-0.02, Math.min(0.04, trimW));
      process.env.SQC_JUMP_PLACE_HALF_L = String(0.159 + trimW);
      process.env.SQC_JUMP_PLACE_HALF_R = '0.173';
    }
  }
  let preCenter: Record<string, number> | null = null;
  if (process.env.SQC_JUMP_PRECENTER === '1') {
    const c = new Float64Array(3); w.body.com(c);
    const st = g.__SQC_STAGE0?.feet ?? [];
    if (st.length >= 2) {
      const midZ = 0.5 * (st[0]!.footZ + st[1]!.footZ);
      const midX = 0.5 * (st[0]!.footX + st[1]!.footX);
      const ctl2 = ctl as unknown as { startStandTurn: (o: Record<string, number>) => boolean };
      const pcT = Math.max(0.2, Number(process.env.SQC_PRE_CENTER_T) || 0.8);
      let dz = midZ - c[2]!;
      let cycles = 0, totalT = 0;
      for (; cycles < 3; cycles++) {
        const cc = new Float64Array(3); w.body.com(cc);
        const ff = g.__SQC_STAGE0?.feet ?? [];
        if (ff.length < 2) break;
        const mz = 0.5 * (ff[0]!.footZ + ff[1]!.footZ);
        dz = mz - cc[2]!;
        if (Math.abs(dz) < 0.002) break;
        ctl2.startStandTurn({ hipYaw: 0, duration: pcT, ankleYawShare: 0, ankleRollComp: 0, comShiftZ: Math.max(-0.05, Math.min(0.05, dz)) });
        for (let i = 0; i < Math.round(pcT / w.dt); i++) w.advance(1);
        totalT += pcT;
      }
      const c2 = new Float64Array(3); w.body.com(c2);
      const ff2 = g.__SQC_STAGE0?.feet ?? [];
      const mz2 = ff2.length >= 2 ? 0.5 * (ff2[0]!.footZ + ff2[1]!.footZ) : midZ;
      preCenter = { cycles, t: +totalT.toFixed(2), dzAfter: +(mz2 - c2[2]!).toFixed(4), comX: +c2[0]!.toFixed(4), midX: +((ff2.length >= 2 ? 0.5 * (ff2[0]!.footX + ff2[1]!.footX) : midX)).toFixed(4), comZ: +c2[2]!.toFixed(4), midZ: +mz2.toFixed(4) };
    }
  }
  const rt = new SquatRuntime(w, ctl, { skipPreAlign: process.env.SQC_JUMP_SKIP_PREALIGN === '1' });
  supportCleanReset();
  resetRescueState();
  process.env.SQD_T = String(descentT);
  process.env.SQC_AUTO_RISE_ENABLE = '1';
  process.env.SQC_JUMP_MODE = process.env.SQC_JUMP_OFF === '1' ? '0' : '1';
  rt.start();
  const preAlign = g.__SQC_PRE_SQUAT_ALIGN ? { active: !!g.__SQC_PRE_SQUAT_ALIGN.active, reason: g.__SQC_PRE_SQUAT_ALIGN.reason ?? null, total: g.__SQC_PRE_SQUAT_ALIGN.total ?? 0 } : null;
  const rStart = w.clock;
  let launchT: number | null = null, airT: number | null = null, landT: number | null = null, finT: number | null = null;
  let liftT: number | null = null, tdT: number | null = null;
  let prevAny = true, minY = 9, maxY = 0, maxX = 0, maxZ = 0;
  const events: string[] = [];
  const phaseLog: Array<Record<string, unknown>> = [];
  let lastPh: string | null = null;
  let lastPA = '';
  let finished = false;
  for (let i = 0; i < Math.round(35 / w.dt); i++) {
    freezeUpperStep(body as never, ctl.warner.manual as never);
    const r = rt.step();
    const t = w.clock - rStart;
    const com = ctl.sensors.com;
    minY = Math.min(minY, com[1]!); maxY = Math.max(maxY, com[1]!);
    maxX = Math.max(maxX, Math.abs(com[0]!)); maxZ = Math.max(maxZ, Math.abs(com[2]!));
    const js = g.__SQC_JUMP_STATE;
    if (js?.phase && js.phase !== lastPh) {
      lastPh = js.phase;
      phaseLog.push({ ph: js.phase, t: +t.toFixed(2), com: [+com[0]!.toFixed(3), +com[1]!.toFixed(3), +com[2]!.toFixed(3)], feet: (g.__SQC_STAGE0?.feet ?? []).map((f) => [+f.footX.toFixed(3), +f.footZ.toFixed(3), Math.round(f.fz)]), yaw: [+footYawNow('l').toFixed(3), +footYawNow('r').toFixed(3)] });
    }
    const pa = (globalThis as { __SQC_PRE_SQUAT_ALIGN?: Record<string, unknown> }).__SQC_PRE_SQUAT_ALIGN;
    if (pa?.active) {
      const key = `${pa.phase}|${pa.index}/${pa.total}|${pa.started ? 'S' : ''}|${pa.timeout ? 'T:' + pa.timeout : ''}|${pa.result ? 'R:' + JSON.stringify(pa.result) : ''}`;
      const paSettleTick = pa.phase === 'settle' && (Math.round(t * 20) % 4 === 0);
      const paLast = (globalThis as { __paLastTick?: number }).__paLastTick ?? -1;
      if (key !== lastPA || (paSettleTick && paLast !== Math.round(t * 5))) {
        if (key !== lastPA) lastPA = key;
        if (paSettleTick) (globalThis as { __paLastTick?: number }).__paLastTick = Math.round(t * 5);
        const ff = g.__SQC_STAGE0?.feet ?? [];
        events.push(`PA ${key}@${t.toFixed(2)} com=[${com[0]!.toFixed(3)},${com[1]!.toFixed(3)},${com[2]!.toFixed(3)}] feet=${JSON.stringify(ff.map((x) => [+x.footX.toFixed(3), +x.footZ.toFixed(3), Math.round(x.fz)]))} cmd=${g.__SQC_CMD_PD?.cmd ?? null}`);
      }
    } else lastPA = '';
    if (js?.phase === 'launch' && launchT === null) launchT = t;
    if (js?.phase === 'air' && airT === null) { airT = t; events.push(`air@${t.toFixed(2)}`); }
    if (js?.phase === 'land' && landT === null) { landT = t; events.push(`land@${t.toFixed(2)}`); }
    const feet = g.__SQC_STAGE0?.feet ?? [];
    const anyC = feet.some((f) => f.contact);
    if (prevAny && !anyC) { liftT = t; events.push(`liftoff@${t.toFixed(2)}`); }
    if (!prevAny && anyC) { tdT = t; events.push(`touchdown@${t.toFixed(2)}`); }
    prevAny = anyC;
    if (rt.finished) { finished = true; finT = t; events.push(`finished@${t.toFixed(2)}`); break; }
    if (r.court?.fall != null && r.court.fall >= 0) { events.push(`courtfall@${t.toFixed(2)}:${r.court.reason}`); break; }
    if (com[1]! > 1e-6 && com[1]! < 0.3) { events.push(`low@${t.toFixed(2)} com=[${com[0]!.toFixed(3)},${com[1]!.toFixed(3)},${com[2]!.toFixed(3)}] pre=${rt.court ? 'court' : 'nocourt'} prePhase=${(globalThis as { __SQC_PRE_SQUAT_ALIGN?: { active?: boolean; phase?: string } }).__SQC_PRE_SQUAT_ALIGN?.phase ?? '-'} cmd=${g.__SQC_CMD_PD?.cmd ?? null}`); break; }
  }
  const finishFeet = (g.__SQC_STAGE0?.feet ?? []).map((f) => [+f.footX.toFixed(3), +f.footZ.toFixed(3), Math.round(f.fz), f.contact ? 1 : 0]);
  const finishYaw = { l: +footYawNow('l').toFixed(3), r: +footYawNow('r').toFixed(3) };
  const finishLegQ = legQ();
  { const fc = new Float64Array(3); w.body.com(fc); var finishCom = [+fc[0]!.toFixed(3), +fc[1]!.toFixed(3), +fc[2]!.toFixed(3)]; }
  // let normal standing servo take over and observe
  const waitS = round < rounds ? waitAfterFinish : Math.max(waitAfterFinish, 5);
  let standOk = false, postMinY = 9, postMaxX = 0, postMaxZ = 0;
  let standCom: number[] | null = null, standFeet: unknown = null, standFz: number[] | null = null;
  for (let i = 0; i < Math.round(waitS / w.dt); i++) {
    w.advance(1);
    const cb = new Float64Array(3); ctl.world.body.com(cb);
    postMinY = Math.min(postMinY, cb[1]!);
    postMaxX = Math.max(postMaxX, Math.abs(cb[0]!));
    postMaxZ = Math.max(postMaxZ, Math.abs(cb[2]!));
  }
  const pdCmd = g.__SQC_CMD_PD?.cmd ?? null;
  { const sc = new Float64Array(3); w.body.com(sc); standOk = pdCmd === 'stand' && sc[1]! > 0.9 && !!(g.__SQC_STAGE0?.feet ?? []).every((f) => f.contact); standCom = [+sc[0]!.toFixed(3), +sc[1]!.toFixed(3), +sc[2]!.toFixed(3)]; }
  standFeet = (g.__SQC_STAGE0?.feet ?? []).map((f) => [+f.footX.toFixed(3), +f.footZ.toFixed(3), Math.round(f.fz), f.contact ? 1 : 0]);
  standFz = (g.__SQC_STAGE0?.feet ?? []).map((f) => Math.round(f.fz));
  const standYaw = { l: +footYawNow('l').toFixed(3), r: +footYawNow('r').toFixed(3) };
  const standLegQ = legQ();
  out.push({
    round, preAlign, preCenter, launchT: launchT != null ? +launchT.toFixed(2) : null, airT: airT != null ? +airT.toFixed(2) : null,
    landT: landT != null ? +landT.toFixed(2) : null, liftT: liftT != null ? +liftT.toFixed(2) : null, tdT: tdT != null ? +tdT.toFixed(2) : null,
    finT: finT != null ? +finT.toFixed(2) : null, finished, minY: +minY.toFixed(3), maxY: +maxY.toFixed(3),
    maxX: +maxX.toFixed(3), maxZ: +maxZ.toFixed(3), finishCom, finishFeet, events,
    waitS, standOk, standCom, standFeet, standFz, finishYaw, finishLegQ, standYaw, standLegQ, postMinY: +postMinY.toFixed(3), postMaxX: +postMaxX.toFixed(3), postMaxZ: +postMaxZ.toFixed(3), phaseLog, trimZ, trimW,
  });
}
report(JSON.stringify({ descentT, rounds, seed, waitAfterFinish, clock: +w.clock.toFixed(2), out }, null, 1));
