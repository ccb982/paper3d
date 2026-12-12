import type { World } from '../world';

/**
 * Whole-body contact wrench allocator (static / quasi-static first).
 *
 * Desired resultant contact force + global CoP are distributed over the active
 * foot support polygons. The output contacts feed wholeBodySupportID; the ID is
 * never asked to realize a CoP that the feet cannot provide.
 */
export interface ContactFootDomain {
  side: 'l' | 'r';
  body: number;
  footX: number;
  footZ: number;
  footY: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  mu: number;
  fzMax: number;
  active: boolean;
}

export interface DesiredContactResultant {
  fx: number;
  fy: number;
  fz: number;
  copX: number;
  copZ: number;
  /** Optional pure contact moment (e.g. desired trunk angular impulse). */
  mx?: number;
  my?: number;
  mz?: number;
}

export interface AllocatedFootContact {
  side: 'l' | 'r';
  body: number;
  x: number;
  y: number;
  z: number;
  fx: number;
  fy: number;
  fz: number;
  mu: number;
}

export interface ContactWrenchAllocation {
  contacts: AllocatedFootContact[];
  feasible: boolean;
  reason: string;
  residualForce: { x: number; y: number; z: number };
  residualMoment: { x: number; y: number; z: number };
  fzTotal: number;
  copX: number;
  copZ: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function cross(px: number, py: number, pz: number, fx: number, fy: number, fz: number): { x: number; y: number; z: number } {
  return { x: py * fz - pz * fy, y: pz * fx - px * fz, z: px * fy - py * fx };
}

export function allocateContactWrench(w: World, domains: ContactFootDomain[], desired: DesiredContactResultant): ContactWrenchAllocation {
  const active = domains.filter((d) => d.active);
  const totalFy = desired.fy;
  const out: AllocatedFootContact[] = [];
  let reason = 'ok';

  if (active.length === 0) {
    return {
      contacts: [], feasible: false, reason: 'no-contact',
      residualForce: { x: desired.fx, y: desired.fy, z: desired.fz },
      residualMoment: { x: desired.mx ?? 0, y: desired.my ?? 0, z: desired.mz ?? 0 },
      fzTotal: 0, copX: desired.copX, copZ: desired.copZ,
    };
  }

  // Per-foot CoP x/z: stay inside each polygon. x is shared as much as possible;
  // z may differ, and the vertical split makes the resultant z equal desired.copZ.
  const copX = active.map((d) => clamp(desired.copX, Math.min(d.minX, d.maxX), Math.max(d.minX, d.maxX)));
  const copZ = active.map((d) => clamp(desired.copZ, Math.min(d.minZ, d.maxZ), Math.max(d.minZ, d.maxZ)));

  let fz = new Array<number>(active.length).fill(0);
  if (active.length === 1) {
    fz[0] = totalFy;
  } else {
    // Choose the two feet that straddle the desired lateral CoP; with 2 feet this
    // is direct. Extra feet fall back to equal split.
    const z0 = copZ[0]!, z1 = copZ[1]!;
    if (Math.abs(z1 - z0) > 1e-6) {
      const a = (z1 - desired.copZ) / (z1 - z0);
      const f0 = totalFy * a;
      fz = [f0, totalFy - f0];
      if (f0 < -1e-9 || f0 > totalFy + 1e-9) {
        // Desired CoP is outside the two support points: saturate both CoP to
        // the target side and let the residual report infeasible.
        const near = desired.copZ <= z0 ? 0 : 1;
        fz = active.map((_, i) => (i === near ? totalFy : 0));
        reason = 'cop-z-outside';
      }
    } else {
      fz = active.map(() => totalFy / active.length);
    }
  }

  for (let k = 0; k < active.length; k++) {
    const d = active[k]!;
    const fy = clamp(fz[k] ?? 0, 0, Math.max(0, d.fzMax));
    const split = totalFy > 1e-9 ? fy / totalFy : 0;
    const fx = desired.fx * split;
    const fzz = desired.fz * split;
    const horiz = Math.hypot(fx, fzz);
    const cap = Math.max(0, d.mu) * Math.max(1e-9, fy);
    if (horiz > cap + 1e-9) reason = 'friction';
    out.push({
      side: d.side, body: d.body, x: copX[k]!, y: d.footY, z: copZ[k]!,
      fx, fy, fz: fzz, mu: d.mu,
    });
  }

  let fxT = 0, fyT = 0, fzT = 0;
  let mxT = 0, myT = 0, mzT = 0;
  for (const c of out) {
    fxT += c.fx; fyT += c.fy; fzT += c.fz;
    const m = cross(c.x, c.y, c.z, c.fx, c.fy, c.fz);
    mxT += m.x; myT += m.y; mzT += m.z;
  }
  const desiredM = cross(desired.copX, desired.copX === 0 && desired.copZ === 0 ? 0 : 0, desired.copZ, desired.fx, desired.fy, desired.fz);
  const rF = { x: desired.fx - fxT, y: desired.fy - fyT, z: desired.fz - fzT };
  const rM = {
    x: desiredM.x + (desired.mx ?? 0) - mxT,
    y: desiredM.y + (desired.my ?? 0) - myT,
    z: desiredM.z + (desired.mz ?? 0) - mzT,
  };
  const feasible = reason === 'ok'
    && Math.hypot(rF.x, rF.y, rF.z) < 1e-3
    && Math.hypot(rM.x, rM.z) < 1e-2;
  return {
    contacts: out, feasible, reason,
    residualForce: rF, residualMoment: rM,
    fzTotal: fyT, copX: desired.copX, copZ: desired.copZ,
  };
}
