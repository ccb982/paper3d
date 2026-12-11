import fs from 'node:fs';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import { DEFAULT_STAGE2_PHASE_VECTOR, STAGE2_PHASE_TABLE_LEN, setStage2PhaseTable, stage2PhaseFromVector, stage2PhaseVector, type Stage2PhaseTable } from '../src/core/servo/stage2PhaseTable';

const SEEDS = (process.env.SEEDS ?? '102').split(',').map((s) => Number(s.trim())).filter((s) => Number.isFinite(s));
const FILE = process.env.TRACE_BEST ?? 'data/stage2/best.json';
const DESCENT = Number(process.env.TRACE_DESCENT ?? 5.0);
const T = Number(process.env.TRACE_T ?? 1.2);
const WINDOWS = [0.05, 0.25, 1.2];

type Best = { score?: number; phaseVector?: number[]; phaseParams?: Stage2PhaseTable };
let raw: Best = {};
try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Best; } catch {}
const phase = raw.phaseVector && raw.phaseVector.length === STAGE2_PHASE_TABLE_LEN
  ? raw.phaseVector
  : raw.phaseParams ? stage2PhaseVector(raw.phaseParams) : DEFAULT_STAGE2_PHASE_VECTOR.slice();

const mulberry = (seed: number): (() => number) => {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const f = (v: number, d = 3): string => (Number.isFinite(v) ? v.toFixed(d) : '-');

const JOINTS = [
  ['hip_l', 2], ['hip_r', 2],
  ['knee_l', 2], ['knee_r', 2],
  ['foot_l', 0], ['foot_r', 0],
  ['foot_l', 1], ['foot_r', 1],
  ['foot_l', 2], ['foot_r', 2],
] as const;
const label = (n: string, a: number): string => `${n}/${a}`;

interface Sample {
  rel: number;
  tau: Record<string, number>;
  qd: Record<string, number>;
  fzL: number;
  fzR: number;
  footW: number;
  comV: number;
  comZ: number;
  comVZ: number;
  roll: number;
  loadDiff: number;
  q0L: number;
  q0R: number;
  parts: Record<string, { cmd: number; passive: number; external: number; pair: number; limit: number; applied: number }>;
}

interface Peak { v: number; t: number }

function runSeed(seed: number): void {
  Math.random = mulberry(seed);
  setStage2Baseline(DEFAULT_STAGE2_BASELINE);
  setStage2PhaseTable(stage2PhaseFromVector(phase));
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false;
  const rt = new SquatRuntime(w, ctl);
  const old = process.env.SQD_T;
  const oldRise = process.env.SQC_AUTO_RISE_ENABLE;
  process.env.SQD_T = String(DESCENT);
  process.env.SQC_AUTO_RISE_ENABLE = '0';
  rt.start();
  process.env.SQD_T = old;
  const steps = Math.max(1, Math.round((2 + DESCENT + 2 + T) / w.dt));
  let handoff = -1;
  const samples: Sample[] = [];
  const blocked: Record<'l' | 'r', number> = { l: 0, r: 0 };
  let blockedFootMax = 0;
  let supportAbsMax = 0;
  let footOnlyAbsMax = 0;
  for (let i = 0; i < steps; i++) {
    const r = rt.step();
    if (r.handoff) {
      const st0 = (globalThis as { __SQC_STAGE0?: { feet: Array<{ contact: boolean; fz: number; footX: number; footY: number; footZ: number; halfX: number; halfZ: number; supportMinX: number; supportMaxX: number; supportMinZ: number; supportMaxZ: number }> } }).__SQC_STAGE0;
      const fL = st0?.feet[0];
      const fR = st0?.feet[1];
      const com = ctl.sensors.com;
      const q = (s: 'l' | 'r', ax: number): number => { const j = w.body.dofByName(`foot_${s}`, ax); return j >= 0 ? w.body.dofs[j]!.angle : 0; };
      const bq = (s: 'l' | 'r'): { x: number; y: number; z: number } => { const i = w.body.indexByKey.get(`foot_${s}`); return i === undefined ? { x: 0, y: 0, z: 0 } : w.body.bodies[i]!.translation(); };
      const pL = bq('l');
      const pR = bq('r');
      const minX = Math.min(fL?.supportMinX ?? 0, fR?.supportMinX ?? 0);
      const maxX = Math.max(fL?.supportMaxX ?? 0, fR?.supportMaxX ?? 0);
      const minZ = Math.min(fL?.supportMinZ ?? 0, fR?.supportMinZ ?? 0);
      const maxZ = Math.max(fL?.supportMaxZ ?? 0, fR?.supportMaxZ ?? 0);
      console.log(`HANDOFF_GEOM com=(${(com[0]! * 100).toFixed(1)},${(com[1]! * 100).toFixed(1)},${(com[2]! * 100).toFixed(1)}) stanceZ=${((pL.z - pR.z) * 100).toFixed(1)}cm supportX=[${(minX * 100).toFixed(1)},${(maxX * 100).toFixed(1)}]cm supportZ=[${(minZ * 100).toFixed(1)},${(maxZ * 100).toFixed(1)}]cm halfX=${((fL?.halfX ?? 0) * 1000).toFixed(0)}/${((fR?.halfX ?? 0) * 1000).toFixed(0)}mm halfZ=${((fL?.halfZ ?? 0) * 1000).toFixed(0)}/${((fR?.halfZ ?? 0) * 1000).toFixed(0)}mm footY=${((pL.y + pR.y) * 50).toFixed(1)}cm q0=${(q('l',0)*57.3).toFixed(1)}/${(q('r',0)*57.3).toFixed(1)} q2=${(q('l',2)*57.3).toFixed(1)}/${(q('r',2)*57.3).toFixed(1)} fz=${(fL?.fz ?? 0).toFixed(0)}/${(fR?.fz ?? 0).toFixed(0)} contact=${fL?.contact ? 1 : 0}${fR?.contact ? 1 : 0}`);
      const fg = (globalThis as { __FOOT_GEOM?: { ankleAtFrac?: number; footShiftX?: number; footShiftZ?: number; stanceLock?: boolean } }).__FOOT_GEOM;
      const partsLine = (feet: typeof st0 | undefined): string => {
        const out: string[] = [];
        for (const side of ['l', 'r'] as const) {
          const f = feet?.feet[side === 'l' ? 0 : 1];
          const sens = f?.sensor;
          const p = sens?.parts ?? { foot: 0, arch: 0, mfoot: 0 };
          const cp = f?.contactPatch ?? [];
          const bin = { heel: 0, lat: 0, meta: 0, toe: 0 };
          for (const c of cp) {
            if (c.lx < -0.061) bin.heel++;
            else if (c.lx < 0.020) bin.lat++;
            else if (c.lx < 0.110) bin.meta++;
            else bin.toe++;
          }
          out.push(`${side}: foot=${p.foot.toFixed(0)} arch=${p.arch.toFixed(0)} mfoot=${p.mfoot.toFixed(0)} n=${cp.length} bins=${bin.heel}/${bin.lat}/${bin.meta}/${bin.toe}`);
        }
        return out.join(' | ');
      };
      console.log(`HANDOFF_PARTS ${partsLine(st0)} geom=${fg ? `ankle=${fg.ankleAtFrac?.toFixed(2)} shiftX=${(fg.footShiftX! * 100).toFixed(1)}cm shiftZ=${(fg.footShiftZ! * 100).toFixed(1)}cm lock=${fg.stanceLock ? 1 : 0}` : '-'}`);
      const footLine = (side: 'l' | 'r'): string => {
        const f = st0?.feet[side === 'l' ? 0 : 1] as unknown as {
          footWorldRoll?: number; footWorldPitch?: number; groundRoll?: number; groundPitch?: number;
          footRollTargetError?: number; footPitchTargetError?: number; rightingMode?: string; rightingReason?: string;
          flat?: boolean; gripState?: string; contactConfidence?: number; copMarginNorm?: number;
          cwcMargin?: number; cwcReason?: string; ankleReserve?: number; footOrientationAllowed?: boolean; footOrientationWeight?: number;
        } | undefined;
        const ai = w.body.dofByName(`arch_${side}`, 0);
        const mi = w.body.dofByName(`mfoot_${side}`, 0);
        const ad = ai >= 0 ? w.body.dofs[ai]! : undefined;
        const md = mi >= 0 ? w.body.dofs[mi]! : undefined;
        return `${side} roll=${((f?.footWorldRoll ?? 0) * 57.3).toFixed(2)} gRoll=${((f?.groundRoll ?? 0) * 57.3).toFixed(2)} rollErr=${((f?.footRollTargetError ?? 0) * 57.3).toFixed(2)} pitch=${((f?.footWorldPitch ?? 0) * 57.3).toFixed(2)} gPitch=${((f?.groundPitch ?? 0) * 57.3).toFixed(2)} pitchErr=${((f?.footPitchTargetError ?? 0) * 57.3).toFixed(2)} mode=${f?.rightingMode ?? '-'} why=${f?.rightingReason ?? '-'} flat=${f?.flat ? 1 : 0} grip=${f?.gripState ?? '-'} conf=${(f?.contactConfidence ?? 0).toFixed(2)} copM=${(f?.copMarginNorm ?? 0).toFixed(2)} cwcM=${(f?.cwcMargin ?? 0).toFixed(2)} cwcWhy=${f?.cwcReason ?? '-'} ankRes=${(f?.ankleReserve ?? 0).toFixed(2)} allow=${f?.footOrientationAllowed ? 1 : 0} w=${(f?.footOrientationWeight ?? 0).toFixed(2)} arch=${ad ? `${(ad.angle * 57.3).toFixed(2)}° v=${ad.vel.toFixed(2)} τ=${(w.executor.ledger[ai]?.applied ?? 0).toFixed(1)}` : '-'} mfoot=${md ? `${(md.angle * 57.3).toFixed(2)}° τ=${(w.executor.ledger[mi]?.applied ?? 0).toFixed(1)}` : '-'}`;
      };
      console.log(`HANDOFF_FOOT l: ${footLine('l')} | r: ${footLine('r')}`);
      const plan = (globalThis as { __SQC_FOOT_LOAD_PLAN?: any }).__SQC_FOOT_LOAD_PLAN;
      if (plan) console.log(`HANDOFF_LOAD active=${plan.active} bias=${plan.bias} fz=${plan.target?.fzL?.toFixed?.(0)}/${plan.target?.fzR?.toFixed?.(0)} L=${JSON.stringify(plan.l)} R=${JSON.stringify(plan.r)}`);
      const right = (globalThis as { __SQC_FOOT_RIGHTING?: any }).__SQC_FOOT_RIGHTING;
      if (right) console.log(`HANDOFF_RIGHT L=${JSON.stringify(right.l)} R=${JSON.stringify(right.r)}`);
      const blockMinY = (key: string): number => {
        const bi = w.body.indexByKey.get(key);
        const bd = w.sk.bodies.find((b) => b.key === key);
        if (bi === undefined || !bd) return NaN;
        const rb = w.body.bodies[bi]!;
        const p0 = rb.translation();
        const q = rb.rotation();
        const rot = (x: number, y: number, z: number): [number, number, number] => {
          const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
          return [x + q.w * tx + q.y * tz - q.z * ty, y + q.w * ty + q.z * tx - q.x * tz, z + q.w * tz + q.x * ty - q.y * tx];
        };
        const R = [rot(1, 0, 0), rot(0, 1, 0), rot(0, 0, 1)];
        let minY = Infinity;
        for (const c of bd.colliders) {
          const o = rot(c.offsetX ?? 0, c.offsetY ?? 0, c.offsetZ ?? 0);
          const ex = Math.abs(R[0]![1]!) * c.hx + Math.abs(R[1]![1]!) * c.hy + Math.abs(R[2]![1]!) * c.hz;
          minY = Math.min(minY, p0.y + o[1] - ex);
        }
        return minY;
      };
      console.log(`HANDOFF_BLOCK minYcm foot=${(blockMinY('foot_l') * 100).toFixed(1)}/${(blockMinY('foot_r') * 100).toFixed(1)} arch=${(blockMinY('arch_l') * 100).toFixed(1)}/${(blockMinY('arch_r') * 100).toFixed(1)} mfoot=${(blockMinY('mfoot_l') * 100).toFixed(1)}/${(blockMinY('mfoot_r') * 100).toFixed(1)}`);
    }
    {
      const b = (globalThis as { __SQC_ANKLE_BUDGET?: Record<string, { supportOnly?: number; footOnly?: number; alloc?: { footBlocked?: boolean } }> }).__SQC_ANKLE_BUDGET;
      for (const sd of ['l', 'r'] as const) {
        const ab = b?.[sd];
        if (!ab) continue;
        supportAbsMax = Math.max(supportAbsMax, Math.abs(ab.supportOnly ?? 0));
        footOnlyAbsMax = Math.max(footOnlyAbsMax, Math.abs(ab.footOnly ?? 0));
        if (ab.alloc?.footBlocked) {
          blocked[sd]++;
          blockedFootMax = Math.max(blockedFootMax, Math.abs(ab.footOnly ?? 0));
        }
      }
    }
    if (r.handoff) handoff = r.handoffT;
    if (handoff < 0) continue;
    const rel = w.clock - handoff;
    if (rel < 0 || rel > T) continue;
    const tau: Record<string, number> = {};
    const qd: Record<string, number> = {};
    for (const [n, a] of JOINTS) {
      const j = w.body.dofByName(n, a);
      tau[label(n, a)] = j >= 0 ? (w.executor.ledger[j]?.applied ?? 0) : 0;
      qd[label(n, a)] = j >= 0 ? w.body.dofs[j]!.vel : 0;
    }
    const bL = w.body.bodies[w.body.indexByKey.get('foot_l') ?? -1];
    const bR = w.body.bodies[w.body.indexByKey.get('foot_r') ?? -1];
    const wL = bL ? bL.angvel() : { x: 0, y: 0, z: 0 };
    const wR = bR ? bR.angvel() : { x: 0, y: 0, z: 0 };
    const cv = ctl.sensors.comVel;
    const parts: Sample['parts'] = {};
    for (const key of ['foot_l/0', 'foot_r/0', 'foot_l/1', 'foot_r/1', 'foot_l/2', 'foot_r/2']) {
      const [n, a] = key.split('/');
      const j = w.body.dofByName(n!, Number(a));
      const l = j >= 0 ? w.executor.ledger[j] : undefined;
      parts[key] = { cmd: l?.cmd ?? 0, passive: l?.passive ?? 0, external: l?.external ?? 0, pair: l?.pair ?? 0, limit: l?.limit ?? 0, applied: l?.applied ?? 0 };
    }
    samples.push({
      rel,
      tau,
      qd,
      fzL: w.body.footNormalForce('l', w.dt),
      fzR: w.body.footNormalForce('r', w.dt),
      footW: Math.max(Math.hypot(wL.x, wL.y, wL.z), Math.hypot(wR.x, wR.y, wR.z)),
      comV: Math.hypot(cv[0]!, cv[1]!, cv[2]!),
      comZ: ctl.sensors.com[2]!,
      comVZ: ctl.sensors.comVel[2]!,
      roll: ctl.sensors.torsoTilt[1]!,
      loadDiff: w.body.footNormalForce('l', w.dt) - w.body.footNormalForce('r', w.dt),
      q0L: (() => { const j = w.body.dofByName('foot_l', 0); return j >= 0 ? w.body.dofs[j]!.angle : 0; })(),
      q0R: (() => { const j = w.body.dofByName('foot_r', 0); return j >= 0 ? w.body.dofs[j]!.angle : 0; })(),
      parts,
    });
    if (rt.court && rt.court.fall >= 0) break;
  }
  if (oldRise === undefined) delete process.env.SQC_AUTO_RISE_ENABLE;
  else process.env.SQC_AUTO_RISE_ENABLE = oldRise;
  if (handoff < 0) {
    console.log(`seed=${seed} handoff=none`);
    return;
  }
  const fall = rt.court && rt.court.fall >= 0
    ? `${(rt.court.fall - rt.court.settle).toFixed(3)}s ${rt.court.reason}` : 'none';
  console.log(`seed=${seed} handoff=${handoff.toFixed(3)} fall=${fall} blockL/R=${blocked.l}/${blocked.r} maxBlockedFoot=${blockedFootMax.toFixed(1)} maxSupport=${supportAbsMax.toFixed(1)} maxFootOnly=${footOnlyAbsMax.toFixed(1)}`);
  for (const win of WINDOWS) {
    const s = samples.filter((x) => x.rel <= win);
    if (s.length === 0) continue;
    const peak = (vals: Array<[number, number]>): Peak => {
      let p: Peak = { v: 0, t: 0 };
      for (const [v, t] of vals) if (Math.abs(v) > Math.abs(p.v)) p = { v, t };
      return p;
    };
    const tauLines = JOINTS.map(([n, a]) => {
      const p = peak(s.map((x) => [x.tau[label(n, a)] ?? 0, x.rel]));
      return `${label(n, a)}=${p.v.toFixed(1)}@${(p.t * 1000).toFixed(0)}ms`;
    });
    const qdLines = JOINTS.map(([n, a]) => {
      const p = peak(s.map((x) => [x.qd[label(n, a)] ?? 0, x.rel]));
      return `${label(n, a)}=${p.v.toFixed(2)}@${(p.t * 1000).toFixed(0)}ms`;
    });
    const fzL = peak(s.map((x) => [x.fzL, x.rel]));
    const fzR = peak(s.map((x) => [x.fzR, x.rel]));
    const fzT = peak(s.map((x) => [x.fzL + x.fzR, x.rel]));
    const footW = peak(s.map((x) => [x.footW, x.rel]));
    const comV = peak(s.map((x) => [x.comV, x.rel]));
    console.log(`  [0-${(win * 1000).toFixed(0)}ms] tau ${tauLines.join(' ')}`);
    console.log(`  [0-${(win * 1000).toFixed(0)}ms] qd  ${qdLines.join(' ')}`);
    const comZ0 = s[0]!.comZ;
    const roll0 = s[0]!.roll;
    const comZ = peak(s.map((x) => [x.comZ - comZ0, x.rel]));
    const comVZ = peak(s.map((x) => [x.comVZ, x.rel]));
    const roll = peak(s.map((x) => [x.roll - roll0, x.rel]));
    const loadDiff = peak(s.map((x) => [x.loadDiff, x.rel]));
    const q0L = peak(s.map((x) => [x.q0L, x.rel]));
    const q0R = peak(s.map((x) => [x.q0R, x.rel]));
    console.log(`  [0-${(win * 1000).toFixed(0)}ms] fzL=${fzL.v.toFixed(0)}@${(fzL.t * 1000).toFixed(0)}ms fzR=${fzR.v.toFixed(0)}@${(fzR.t * 1000).toFixed(0)}ms fzSum=${fzT.v.toFixed(0)}@${(fzT.t * 1000).toFixed(0)}ms footW=${footW.v.toFixed(2)}@${(footW.t * 1000).toFixed(0)}ms comV=${comV.v.toFixed(2)}@${(comV.t * 1000).toFixed(0)}ms`);
    console.log(`  [0-${(win * 1000).toFixed(0)}ms] LAT comZ=${(comZ.v * 1000).toFixed(1)}mm@${(comZ.t * 1000).toFixed(0)}ms comVZ=${(comVZ.v * 1000).toFixed(0)}mm/s@${(comVZ.t * 1000).toFixed(0)}ms roll=${(roll.v * 57.3).toFixed(2)}deg@${(roll.t * 1000).toFixed(0)}ms loadDiff=${loadDiff.v.toFixed(0)}N@${(loadDiff.t * 1000).toFixed(0)}ms q0L=${(q0L.v * 57.3).toFixed(1)}deg@${(q0L.t * 1000).toFixed(0)}ms q0R=${(q0R.v * 57.3).toFixed(1)}deg@${(q0R.t * 1000).toFixed(0)}ms`);
    for (const key of ['foot_l/0', 'foot_r/0', 'foot_l/1', 'foot_r/1', 'foot_l/2', 'foot_r/2']) {
      let best: Sample | null = null;
      for (const x of s) if (!best || Math.abs(x.parts[key]?.applied ?? 0) > Math.abs(best.parts[key]?.applied ?? 0)) best = x;
      const p = best?.parts[key];
      if (p) console.log(`    ${key}@${(best!.rel * 1000).toFixed(0)}ms applied=${p.applied.toFixed(1)} = cmd ${p.cmd.toFixed(1)} + passive ${p.passive.toFixed(1)} + ext ${p.external.toFixed(1)} + pair ${p.pair.toFixed(1)} + limit ${p.limit.toFixed(1)}`);
    }
  }
}

for (const seed of SEEDS) runSeed(seed);
