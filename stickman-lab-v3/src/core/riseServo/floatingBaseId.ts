import type { World } from '../world';
import { solveSupportWrenchQp } from './supportWrenchQp';
import { solveContactIdWrenchQp, solveContactIdQp } from './contactIdQp';
import { qMul, qRotateVec, qInvRotateVec, type Quat } from '../quat';

const _dynPrev = new WeakMap<World, { t: number; M: number[][]; jcs: number[][][] }>();

export interface FloatingContact {
  body: number;
  x: number;
  y: number;
  z: number;
  fx: number;
  fy: number;
  fz: number;
  tx: number;
  ty: number;
  tz: number;
  halfX?: number;
  halfZ?: number;
  mu?: number;
  fzMin?: number;
}

export interface FloatingBaseIdInput {
  w: World;
  qdd: number[];
  contacts: FloatingContact[];
  baseCorrect?: boolean;
  ankleWeight?: number;
  pressureWeight?: number;
  pressureRatio?: number;
  baseWeight?: number;
  /** Full QP: solve qdd/tau/contact jointly with floating-base dynamics. */
  fullQp?: boolean;
}

export interface FloatingBaseIdOutput {
  tau: number[];
  baseResidual: number[];
  M: number[][];
  feasible: boolean;
  wrench: number[][];
  G?: number[];
  jacobians?: number[][][];
  qdd?: number[];
  contacts?: FloatingContact[];
  baseTarget?: number[];
  audit?: { baseResidual: number[]; fzTotal: number; cwc: boolean; copOk: boolean; wrench: number[][] };
}

function numEnv(k: string, d: number): number {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
}

function cross(ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

function inertiaWorld(b: { principalInertia(): { x: number; y: number; z: number }; principalInertiaLocalFrame(): { x: number; y: number; z: number; w: number } }, q: Quat, v: number[]): [number, number, number] {
  const qp = b.principalInertiaLocalFrame() as Quat;
  const qe = qMul(q, qp);
  const l = new Float64Array(3);
  qInvRotateVec(qe, v[0]!, v[1]!, v[2]!, l);
  const ii = b.principalInertia();
  const o = new Float64Array(3);
  qRotateVec(qe, ii.x * l[0]!, ii.y * l[1]!, ii.z * l[2]!, o);
  return [o[0]!, o[1]!, o[2]!];
}

function solve6(A: number[][], b: number[]): number[] | null {
  const n = 6;
  const a = A.map((row, r) => [...row, b[r]!]);
  for (let col = 0; col < n; col++) {
    let p = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[p]![col]!)) p = r;
    if (Math.abs(a[p]![col]!) < 1e-12) return null;
    if (p !== col) { const t = a[col]!; a[col] = a[p]!; a[p] = t; }
    const d = a[col]![col]!;
    for (let c = col; c <= n; c++) a[col]![c]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r]![col]!;
      if (Math.abs(f) < 1e-14) continue;
      for (let c = col; c <= n; c++) a[r]![c]! -= f * a[col]![c]!;
    }
  }
  return a.map((row) => row[n]!);
}

export function solveFloatingBaseId(i: FloatingBaseIdInput): FloatingBaseIdOutput {
  const w = i.w;
  const dofs = w.body.dofs;
  const nq = 6 + dofs.length;
  const M = Array.from({ length: nq }, () => new Array<number>(nq).fill(0));
  const G = new Array<number>(nq).fill(0);
  const jointSub = dofs.map((d) => new Set(w.body.subtree[d.joint] ?? []));
  for (let bi = 0; bi < w.body.bodies.length; bi++) {
    const b = w.body.bodies[bi]!;
    const m = b.mass();
    if (m <= 0) continue;
    const p = b.worldCom();
    const q = b.rotation() as Quat;
    const JvRows: number[][] = [
      [1, 0, 0, 0, p.z, -p.y],
      [0, 1, 0, -p.z, 0, p.x],
      [0, 0, 1, p.y, -p.x, 0],
    ];
    const JwRows: number[][] = [
      [0, 0, 0, 1, 0, 0],
      [0, 0, 0, 0, 1, 0],
      [0, 0, 0, 0, 0, 1],
    ];
    const jv: number[][] = Array.from({ length: 3 }, () => new Array<number>(nq).fill(0));
    const jw: number[][] = Array.from({ length: 3 }, () => new Array<number>(nq).fill(0));
    for (let r = 0; r < 3; r++) for (let c = 0; c < 6; c++) { jv[r]![c] = JvRows[r]![c]!; jw[r]![c] = JwRows[r]![c]!; }
    for (let j = 0; j < dofs.length; j++) {
      if (!jointSub[j]!.has(bi)) continue;
      const d = dofs[j]!;
      const a = d.axisWorld;
      const an = d.anchorWorld;
      const v = cross(a[0]!, a[1]!, a[2]!, p.x - an[0]!, p.y - an[1]!, p.z - an[2]!);
      for (let r = 0; r < 3; r++) { jv[r]![6 + j] = v[r]!; jw[r]![6 + j] = a[r]!; }
    }
    const iw0 = inertiaWorld(b, q, [1, 0, 0]);
    const iw1 = inertiaWorld(b, q, [0, 1, 0]);
    const iw2 = inertiaWorld(b, q, [0, 0, 1]);
    for (let a = 0; a < nq; a++) {
      for (let c = 0; c < nq; c++) {
        let s = m * (jv[0]![a]! * jv[0]![c]! + jv[1]![a]! * jv[1]![c]! + jv[2]![a]! * jv[2]![c]!);
        const wx = jw[0]![c]!, wy = jw[1]![c]!, wz = jw[2]![c]!;
        const ix = iw0[0]! * wx + iw1[0]! * wy + iw2[0]! * wz;
        const iy = iw0[1]! * wx + iw1[1]! * wy + iw2[1]! * wz;
        const iz = iw0[2]! * wx + iw1[2]! * wy + iw2[2]! * wz;
        s += jw[0]![a]! * ix + jw[1]![a]! * iy + jw[2]![a]! * iz;
        M[a]![c]! += s;
      }
    }
    const Fy = -m * 9.81;
    G[1]! += Fy;
    G[3]! += p.y * 0 - p.z * Fy;
    G[4]! += p.z * 0 - p.x * 0;
    G[5]! += p.x * Fy - p.y * 0;
    for (let j = 0; j < dofs.length; j++) {
      if (!jointSub[j]!.has(bi)) continue;
      const d = dofs[j]!;
      const an = d.anchorWorld;
      const r = [p.x - an[0]!, p.y - an[1]!, p.z - an[2]!];
      const mf = cross(r[0]!, r[1]!, r[2]!, 0, Fy, 0);
      G[6 + j]! += d.axisWorld[0]! * mf[0]! + d.axisWorld[1]! * mf[1]! + d.axisWorld[2]! * mf[2]!;
    }
  }
  const qdd = i.qdd ?? [];
  const rhs = new Array<number>(nq).fill(0);
  for (let a = 0; a < nq; a++) {
    let s = G[a]!;
    for (let c = 0; c < nq; c++) s += M[a]![c]! * (qdd[c] ?? 0);
    rhs[a] = s;
  }
  // rhs 在加脚端 contact 之前是 G + M qdd；baseCorrect 需要的是
  // -(G + M qdd)_base，而不是已经包含初始 wrench 的 rhs。
  const baseNoContact = rhs.slice(0, 6);
  const baseTarget = baseNoContact.map((v) => -v);
  const jcs: number[][][] = [];
  const Ws: number[][] = [];
  for (const c of i.contacts) {
    const b = w.body.bodies[c.body]!;
    const q = b.rotation() as Quat;
    const jc: number[][] = Array.from({ length: 6 }, () => new Array<number>(nq).fill(0));
    const JvRows: number[][] = [
      [1, 0, 0, 0, c.z, -c.y],
      [0, 1, 0, -c.z, 0, c.x],
      [0, 0, 1, c.y, -c.x, 0],
    ];
    const JwRows: number[][] = [
      [0, 0, 0, 1, 0, 0],
      [0, 0, 0, 0, 1, 0],
      [0, 0, 0, 0, 0, 1],
    ];
    for (let r = 0; r < 3; r++) for (let k = 0; k < 6; k++) { jc[r]![k] = JvRows[r]![k]!; jc[3 + r]![k] = JwRows[r]![k]!; }
    for (let j = 0; j < dofs.length; j++) {
      if (!jointSub[j]!.has(c.body)) continue;
      const d = dofs[j]!;
      const a = d.axisWorld;
      const an = d.anchorWorld;
      const v = cross(a[0]!, a[1]!, a[2]!, c.x - an[0]!, c.y - an[1]!, c.z - an[2]!);
      for (let r = 0; r < 3; r++) { jc[r]![6 + j] = v[r]!; jc[3 + r]![6 + j] = a[r]!; }
    }
    const W = [c.fx, c.fy, c.fz, c.tx, c.ty, c.tz];
    jcs.push(jc);
    Ws.push(W);
    for (let a = 0; a < nq; a++) {
      let s = 0;
      for (let r = 0; r < 6; r++) s += jc[r]![a]! * W[r]!;
      rhs[a]! += s;
    }
  }
  if (numEnv('SQC_CONTACT_WRENCH_QP', 0) !== 0 && jcs.length > 0) {
    const wq = solveContactIdWrenchQp({
      massMatrix: M,
      gravity: G,
      qddTarget: qdd.map((v, k) => (k < 6 ? 0 : v)),
      contacts: i.contacts.map((c, ci) => ({
        jacobian: jcs[ci]!,
        halfX: c.halfX ?? 0.12,
        halfZ: c.halfZ ?? 0.06,
        mu: c.mu ?? 0.7,
        fzMin: c.fzMin ?? 0,
        wrenchRef: Ws[ci],
      })),
      torqueMax: dofs.map((d) => Math.abs(d.tauMax)),
    });
    (globalThis as { __SQC_CONTACT_WRENCH?: unknown }).__SQC_CONTACT_WRENCH = wq;
    const qddW = qdd.map((v, k) => (k < 6 ? 0 : v));
    const baseResidual = new Array<number>(6).fill(0);
    for (let a = 0; a < 6; a++) {
      let s = 0;
      for (let c = 0; c < nq; c++) s += M[a]?.[c]! * (qddW[c] ?? 0);
      s += G[a] ?? 0;
      for (let ci = 0; ci < jcs.length; ci++) for (let r = 0; r < 6; r++) s -= (jcs[ci]![r]?.[a] ?? 0) * (wq.wrenches[ci]?.[r] ?? 0);
      baseResidual[a] = s;
    }
    let fzTotal = 0;
    let cwc = true;
    let copOk = true;
    for (let ci = 0; ci < wq.wrenches.length; ci++) {
      const W = wq.wrenches[ci]!;
      const f = i.contacts[ci]!;
      const fy = W[1] ?? 0;
      fzTotal += fy;
      const mu = Math.max(0, f.mu ?? 0.7);
      const hx = Math.max(1e-4, f.halfX ?? 0.12);
      if (fy < -1e-6 || Math.abs(W[0] ?? 0) > mu * fy + 1e-6 || Math.abs(W[2] ?? 0) > mu * fy + 1e-6 || Math.abs(W[5] ?? 0) > hx * fy + 1e-6) cwc = false;
      if (Math.abs(W[5] ?? 0) > hx * fy + 1e-6) copOk = false;
    }
    const audit = { baseResidual, fzTotal, cwc, copOk, wrench: wq.wrenches };
    if (wq.feasible) return { tau: wq.tau, baseResidual, M, feasible: true, wrench: wq.wrenches, G, jacobians: jcs, qdd, contacts: i.contacts, baseTarget, audit };
  }
  let contactBias: number[][] | undefined;
  let coriolis: number[] | undefined;
  if (numEnv('SQC_CONTACT_FULL_SHADOW', 0) !== 0 && jcs.length > 0) {
    const root = w.body.root();
    const lv = root.linvel();
    const av = root.angvel();
    const qdot = new Array<number>(nq).fill(0);
    qdot[0] = lv.x; qdot[1] = lv.y; qdot[2] = lv.z;
    qdot[3] = av.x; qdot[4] = av.y; qdot[5] = av.z;
    for (let j = 0; j < dofs.length; j++) qdot[6 + j] = dofs[j]!.vel;
    const prev = _dynPrev.get(w);
    contactBias = jcs.map(() => new Array<number>(6).fill(0));
    coriolis = new Array<number>(nq).fill(0);
    if (prev && w.clock > prev.t + 1e-6) {
      const dt = w.clock - prev.t;
      for (let ci = 0; ci < jcs.length; ci++) for (let r = 0; r < 6; r++) {
        let v = 0;
        for (let a = 0; a < nq; a++) v += ((jcs[ci]![r]?.[a] ?? 0) - (prev.jcs[ci]?.[r]?.[a] ?? 0)) / dt * qdot[a]!;
        contactBias[ci]![r] = v;
      }
      for (let a = 0; a < nq; a++) {
        let v = 0;
        for (let c = 0; c < nq; c++) v += ((M[a]?.[c] ?? 0) - (prev.M[a]?.[c] ?? 0)) / dt * qdot[c]!;
        coriolis[a] = v;
      }
    }
    _dynPrev.set(w, { t: w.clock, M, jcs });
  }
  const fullShadowOn = numEnv('SQC_CONTACT_FULL_SHADOW', 0) !== 0 || i.fullQp === true;
  (globalThis as { __SQC_FULL_DEBUG?: unknown }).__SQC_FULL_DEBUG = { on: fullShadowOn ? 1 : 0, contacts: jcs.length, t: w.clock };
  if (fullShadowOn && jcs.length > 0) {
    const full = solveContactIdQp({
      massMatrix: M,
      gravity: G,
      qddTarget: (numEnv('SQC_SUPPORT_ONLY_QP', 0) !== 0 && numEnv('SQC_SUPPORT_ONLY_PLAN_QDD', 0) === 0) ? new Array<number>(nq).fill(0) : qdd.map((v, k) => (numEnv('SQC_FULL_QP_ZERO_BASE', 0) !== 0 && k < 6 ? 0 : v)),
      contacts: i.contacts.map((c, ci) => ({
        jacobian: jcs[ci]!,
        halfX: c.halfX ?? 0.12,
        halfZ: c.halfZ ?? 0.06,
        mu: c.mu ?? 0.7,
        fzMin: c.fzMin ?? 0,
        wrenchRef: Ws[ci],
      })),
      torqueMax: dofs.map((d) => Math.abs(d.tauMax)),
      torqueRef: numEnv('SQC_SUPPORT_ONLY_QP', 0) !== 0 ? new Array<number>(dofs.length).fill(0) : undefined,
      qddWeight: numEnv('SQC_SUPPORT_ONLY_QP', 0) !== 0 ? 10 : Math.abs(numEnv('SQC_FULL_QP_QDD_W', 100)),
      tauWeight: Math.abs(numEnv('SQC_FULL_QP_TAU_W', 10)),
      contactBias, coriolis,
    });
    const fbase = new Array<number>(6).fill(0);
    for (let a = 0; a < 6; a++) {
      let v = -((G[a] ?? 0) + (coriolis?.[a] ?? 0));
      for (let c = 0; c < nq; c++) v += M[a]?.[c]! * (full.qdd[c] ?? 0);
      for (let ci = 0; ci < jcs.length; ci++) for (let r = 0; r < 6; r++) v -= (jcs[ci]![r]?.[a] ?? 0) * (full.wrenches[ci]?.[r] ?? 0);
      fbase[a] = v;
    }
    let fcwc = true;
    for (const W of full.wrenches) { const fy = W[1] ?? 0; if (fy < -1e-6 || Math.abs(W[0] ?? 0) > 0.7 * fy + 1e-6 || Math.abs(W[2] ?? 0) > 0.7 * fy + 1e-6) fcwc = false; }
    (globalThis as { __SQC_FULL_SHADOW?: unknown }).__SQC_FULL_SHADOW = { ...full, baseResidual: fbase, cwc: fcwc, dofNames: dofs.map((d) => `${d.name}/${d.axis}`), qddTarget: qdd, wrenchRef: Ws.map((w) => [...w]), tauWeight: Math.abs(numEnv('SQC_FULL_QP_TAU_W', 10)), contactBias, coriolis };
    (globalThis as { __SQC_FULL_DEBUG?: unknown }).__SQC_FULL_DEBUG = { on: 1, contacts: jcs.length, t: w.clock, feasible: full.feasible ? 1 : 0, tau: full.tau.length };
    if (i.fullQp === true && full.feasible) {
      return {
        tau: full.tau, baseResidual: fbase, M, feasible: true,
        wrench: full.wrenches, G, jacobians: jcs, qdd: full.qdd, contacts: i.contacts, baseTarget,
        audit: { baseResidual: fbase, fzTotal: full.wrenches.reduce((a, W) => a + (W[1] ?? 0), 0), cwc: fcwc, copOk: fcwc, wrench: full.wrenches },
      };
    }
  }
  if (i.baseCorrect && jcs.length > 0) {
    const nc = jcs.length;
    const baseA = Array.from({ length: 6 }, () => new Array<number>(6 * nc).fill(0));
    for (let ci = 0; ci < nc; ci++) {
      const jc = jcs[ci]!;
      for (let r = 0; r < 6; r++) for (let k = 0; k < 6; k++) baseA[r]![ci * 6 + k] = jc[r]![k]!;
    }
    const feet = i.contacts.map((c) => ({
      x: c.x, y: c.y, z: c.z,
      fx: c.fx, fy: c.fy, fz: c.fz,
      tx: c.tx, ty: c.ty, tz: c.tz,
      halfX: c.halfX ?? 0.12, halfZ: c.halfZ ?? 0.06,
      mu: c.mu ?? 0.7, fzMin: c.fzMin ?? 0,
    }));
    const solved = solveSupportWrenchQp({ feet, baseA, baseB: baseTarget, iters: 8, ankleWeight: i.ankleWeight, pressureWeight: i.pressureWeight, pressureRatio: i.pressureRatio, baseWeight: i.baseWeight });
    for (let ci = 0; ci < nc; ci++) {
      const W = Ws[ci]!;
      const old = [...W];
      for (let r = 0; r < 6; r++) W[r] = solved[ci * 6 + r]!;
      for (let a = 0; a < nq; a++) {
        let sum = 0;
        for (let r = 0; r < 6; r++) sum += jcs[ci]![r]![a]! * (W[r]! - old[r]!);
        rhs[a]! += sum;
      }
    }
  }
  const tau = new Array<number>(dofs.length).fill(0);
  for (let j = 0; j < dofs.length; j++) tau[j] = rhs[6 + j]!;
  return { tau, baseResidual: rhs.slice(0, 6), M, feasible: true, wrench: Ws, G, jacobians: jcs, qdd, contacts: i.contacts };
}
