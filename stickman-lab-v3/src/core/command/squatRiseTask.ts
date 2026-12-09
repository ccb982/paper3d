const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smooth = (u: number): number => { const x = clamp(u, 0, 1); return x * x * (3 - 2 * x); };
const lerp = (a: number, b: number, u: number): number => a + (b - a) * u;

export type RisePhase = 'flexion' | 'transfer' | 'extension' | 'stabilize';

export interface RiseTaskOut {
  phase: RisePhase;
  /** 0..1 within the whole rise task. */
  u: number;
  comX: number;
  comZ: number;
  legU: number;
  upU: number;
}

/**
 * STS 任务层：按 Schenkman/Kralj 四相组织 CoM 前移/上升。
 * 不生成关节 PD；只给 phase/gate/CoM 目标，stage0/1 和 command 消费。
 */
export function riseTask(t: number, riseT: number, comX0: number, comZ0: number, footX: number, footZ: number): RiseTaskOut {
  const T = Math.max(0.3, riseT);
  const p = clamp(t / T, 0, 1);
  let phase: RisePhase = 'flexion';
  let comX = comX0, comZ = comZ0, legU = 0, upU = 0;
  if (p < 0.25) {
    phase = 'flexion';
    const u = smooth(p / 0.25);
    comX = lerp(comX0, footX, 0.35 * u);
    legU = 0; upU = 0;
  } else if (p < 0.45) {
    phase = 'transfer';
    const u = smooth((p - 0.25) / 0.20);
    comX = lerp(comX0, footX, 0.35 + 0.65 * u);
    comZ = lerp(comZ0, comZ0 + 0.08, 0.35 * u);
    legU = 0.15 * u; upU = 0.10 * u;
  } else if (p < 0.85) {
    phase = 'extension';
    const u = smooth((p - 0.45) / 0.40);
    comX = footX;
    comZ = lerp(comZ0 + 0.08, footZ, u);
    legU = 0.15 + 0.85 * u;
    upU = 0.10 + 0.90 * u;
  } else {
    phase = 'stabilize';
    const u = smooth((p - 0.85) / 0.15);
    comX = footX; comZ = footZ;
    legU = 1; upU = 1;
    void u;
  }
  return { phase, u: p, comX, comZ, legU, upU };
}
