export interface Support6dFoot {
  active: boolean;
  x: number;
  z: number;
  halfX: number;
  halfZ: number;
  fyRef: number;
  fxRef: number;
  copXRef: number;
  copZRef: number;
  fzMin: number;
  fzMax: number;
  mu: number;
}

export interface Support6dInput {
  mass: number;
  gravity: number;
  aY: number;
  aZ: number;
  feet: [Support6dFoot, Support6dFoot];
}

export interface Support6dFootOut {
  active: boolean;
  fx: number;
  fy: number;
  copX: number;
  copZ: number;
  feasible: boolean;
}

export interface Support6dOutput {
  feet: [Support6dFootOut, Support6dFootOut];
  totalFy: number;
  totalFx: number;
  feasible: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function bounds(f: Support6dFoot): [number, number] {
  if (!f.active) return [0, 0];
  return [Math.max(0, f.fzMin), Math.max(0, f.fzMax)];
}

export function solveSupport6d(i: Support6dInput): Support6dOutput {
  const mass = Math.max(1e-6, i.mass);
  const totalFy = Math.max(0, mass * (i.gravity + i.aY));
  const totalFx = mass * i.aZ;
  const [loL, hiL] = bounds(i.feet[0]);
  const [loR, hiR] = bounds(i.feet[1]);
  const both = i.feet[0].active && i.feet[1].active;
  let fL = 0;
  let fR = 0;
  if (both) {
    const refL = Math.max(1e-6, i.feet[0].fyRef);
    const refR = Math.max(1e-6, i.feet[1].fyRef);
    fL = totalFy * refL / (refL + refR);
    fL = clamp(fL, Math.max(loL, totalFy - hiR), Math.min(hiL, totalFy - loR));
    fR = totalFy - fL;
  } else if (i.feet[0].active) fL = clamp(totalFy, loL, hiL);
  else if (i.feet[1].active) fR = clamp(totalFy, loR, hiR);
  const fxL = both ? totalFx * (Math.abs(i.feet[0].fxRef) + 1e-6) / (Math.abs(i.feet[0].fxRef) + Math.abs(i.feet[1].fxRef) + 2e-6) : i.feet[0].active ? totalFx : 0;
  const fxR = totalFx - fxL;
  const mk = (f: Support6dFoot, fy: number, fx: number): Support6dFootOut => {
    const mu = Math.max(0, f.mu);
    const copX = clamp(f.copXRef, f.x - Math.abs(f.halfX), f.x + Math.abs(f.halfX));
    const copZ = clamp(f.copZRef, f.z - Math.abs(f.halfZ), f.z + Math.abs(f.halfZ));
    const ok = !f.active || (fy >= f.fzMin - 1e-9 && fy <= f.fzMax + 1e-9 && Math.abs(fx) <= mu * fy + 1e-9);
    return { active: f.active, fx, fy, copX, copZ, feasible: ok };
  };
  const L = mk(i.feet[0], fL, fxL);
  const R = mk(i.feet[1], fR, fxR);
  return { feet: [L, R], totalFy: fL + fR, totalFx: fxL + fxR, feasible: (!L.active || L.feasible) && (!R.active || R.feasible) };
}
