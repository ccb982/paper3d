import type { World } from '../world';
import { buildLegJacobian6 } from './contact6d';
import { sampleFootContact } from './footContact';
import type { Stage0State } from './pipelineTypes';
import type { Stage1Out } from './pipelineTypes';

export interface LegAuthority {
  fCorrN: number;
  fCopN: number;
  fFzN: number;
  authorityN: number;
  copReserveX: number;
  copReserveZ: number;
  tauCapNorm: number;
}

export interface Stage2Authority {
  l: LegAuthority;
  r: LegAuthority;
  authorityN: number;
}

function solve6(A: number[][], b: number[]): number[] | null {
  const n = 6;
  const a = A.map((row, r) => [...row, b[r]!]);
  for (let col = 0; col < n; col++) {
    let p = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[p]![col]!)) p = r;
    if (Math.abs(a[p]![col]!) < 1e-10) return null;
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

function legAuthority(w: World, side: 'l' | 'r', shared?: Stage0State): LegAuthority {
  const f = shared?.feet?.[side === 'l' ? 0 : 1]?.sensor ?? sampleFootContact(w, side);
  if (!f.contact) return { fCorrN: 0, fCopN: 0, fFzN: 0, authorityN: 0, copReserveX: 0, copReserveZ: 0, tauCapNorm: 0 };
  const jac = buildLegJacobian6(w, side, f.footX, f.footY, f.footZ);
  const tau = new Array<number>(jac.dofs.length).fill(0);
  for (let k = 0; k < jac.dofs.length; k++) {
    const d = w.body.dofs[jac.dofs[k]!];
    tau[k] = d ? Math.max(0, d.tauMax - Math.abs(w.executor.ledger[jac.dofs[k]!]?.applied ?? 0)) : 0;
  }
  const A = Array.from({ length: 6 }, () => new Array<number>(6).fill(0));
  const b = new Array<number>(6).fill(0);
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      let s = 0;
      for (let k = 0; k < jac.dofs.length; k++) s += jac.J[r]![k]! * jac.J[c]![k]!;
      A[r]![c] = s + (r === c ? 1e-6 : 0);
    }
    let s = 0;
    for (let k = 0; k < jac.dofs.length; k++) s += jac.J[r]![k]! * tau[k]!;
    b[r] = s;
  }
  const dW = solve6(A, b) ?? [0, 0, 0, 0, 0, 0];
  const fCorrN = Math.hypot(dW[0]!, dW[1]!, dW[2]!);
  const fz = Math.max(1, f.fzFiltered);
  const contactCenterOn = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_CONTACT_CENTER ?? 0) !== 0;
  const copReserveX = contactCenterOn
    ? Math.min(f.copXFiltered - f.supportMinX, f.supportMaxX - f.copXFiltered)
    : Math.abs(f.copHalfX) - Math.abs(f.copXFiltered - f.footX);
  const copReserveZ = contactCenterOn
    ? Math.min(f.copZFiltered - f.supportMinZ, f.supportMaxZ - f.copZFiltered)
    : Math.abs(f.copHalfZ) - Math.abs(f.copZFiltered - f.footZ);
  const hipY = w.body.dofs[jac.dofs[0]!]?.anchorWorld[1] ?? 0.1;
  const lever = Math.max(0.05, Math.abs(f.footY - hipY));
  const fCopN = Math.max(0, copReserveX) / lever * fz;
  const fFzN = Math.max(0, 0.2 * fz);
  return {
    fCorrN, fCopN, fFzN,
    authorityN: Math.max(0, Math.min(fCorrN, fCopN, fFzN)),
    copReserveX, copReserveZ,
    tauCapNorm: Math.hypot(...tau),
  };
}

export function authorityStage2(w: World, shared?: Stage0State): Stage2Authority {
  const l = legAuthority(w, 'l', shared);
  const r = legAuthority(w, 'r', shared);
  const st1 = (globalThis as { __SQC_STAGE1_OUT?: Stage1Out }).__SQC_STAGE1_OUT;
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const gateOn = Number(env.SQC_STAGE2_SUPPORT_GATE ?? 1) !== 0;
  const gateDead = Math.max(0, Math.min(0.99, Number(env.SQC_STAGE2_SUPPORT_GATE_DEAD ?? 0.7)));
  const rawSupport = st1 ? Math.max(0, Math.min(1, st1.supportScale)) : 1;
  const soft = rawSupport >= gateDead || gateDead <= 1e-9 ? 1 : rawSupport / gateDead;
  const supportScale = gateOn ? soft : 1;
  const scaleLeg = (a: LegAuthority): LegAuthority => ({
    ...a,
    fCorrN: a.fCorrN * supportScale,
    fCopN: a.fCopN * supportScale,
    fFzN: a.fFzN * supportScale,
    authorityN: a.authorityN * supportScale,
  });
  (globalThis as { __SQC_STAGE2_AUTHORITY_GATE?: unknown }).__SQC_STAGE2_AUTHORITY_GATE = { supportScale, rawSupport, gateDead, copResidual: st1?.copResidual ?? 0, ankleReserveUsed: st1?.ankleReserveUsed ?? 0 };
  return { l: scaleLeg(l), r: scaleLeg(r), authorityN: Math.min(l.authorityN, r.authorityN) * supportScale };
}
