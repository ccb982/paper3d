import type { World } from '../world';
import { qMul, qRotateVec, qInvRotateVec, type Quat } from '../quat';

export interface LowerBodyDynamics {
  dofs: number[];
  names: string[];
  M: number[][];
  gravity: number[];
}

function cross(a: number[], b: number[]): [number, number, number] {
  return [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
}

function inertiaWorld(b: { principalInertia(): { x: number; y: number; z: number }; principalInertiaLocalFrame(): { x: number; y: number; z: number; w: number } }, q: Quat, v: number[]): number[] {
  const qp = b.principalInertiaLocalFrame() as Quat;
  const qe = qMul(q, qp);
  const l = new Float64Array(3);
  qInvRotateVec(qe, v[0]!, v[1]!, v[2]!, l);
  const ii = b.principalInertia();
  const o = new Float64Array(3);
  qRotateVec(qe, ii.x * l[0]!, ii.y * l[1]!, ii.z * l[2]!, o);
  return [o[0]!, o[1]!, o[2]!];
}

export function buildLowerBodyDynamics(w: World): LowerBodyDynamics {
  const dofs: number[] = [];
  const names: string[] = [];
  for (let i = 0; i < w.body.dofs.length; i++) {
    const d = w.body.dofs[i]!;
    if (!/^(hip|knee|foot)_/.test(d.name)) continue;
    dofs.push(i);
    names.push(`${d.name}/${d.axis}`);
  }
  const n = dofs.length;
  const M = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const gravity = new Array<number>(n).fill(0);
  const subs = dofs.map((di) => new Set(w.body.subtree[w.body.dofs[di]!.joint] ?? []));
  for (let bi = 0; bi < w.body.bodies.length; bi++) {
    const b = w.body.bodies[bi]!;
    const m = b.mass();
    if (m <= 0) continue;
    const p = b.worldCom();
    const q = b.rotation() as Quat;
    const Jv: number[][] = [];
    const Jw: number[][] = [];
    for (let j = 0; j < n; j++) {
      if (!subs[j]!.has(bi)) { Jv.push([0, 0, 0]); Jw.push([0, 0, 0]); continue; }
      const d = w.body.dofs[dofs[j]!]!;
      const a = d.axisWorld;
      const an = d.anchorWorld;
      Jv.push(cross([a[0]!, a[1]!, a[2]!], [p.x - an[0]!, p.y - an[1]!, p.z - an[2]!]));
      Jw.push([a[0]!, a[1]!, a[2]!]);
    }
    for (let a = 0; a < n; a++) {
      for (let c = 0; c < n; c++) {
        let s = m * (Jv[a]![0]! * Jv[c]![0]! + Jv[a]![1]! * Jv[c]![1]! + Jv[a]![2]! * Jv[c]![2]!);
        if (subs[a]!.has(bi) && subs[c]!.has(bi)) {
          const iw = inertiaWorld(b, q, Jw[c]!);
          s += Jw[a]![0]! * iw[0]! + Jw[a]![1]! * iw[1]! + Jw[a]![2]! * iw[2]!;
        }
        M[a]![c]! += s;
      }
    }
    for (let j = 0; j < n; j++) {
      if (!subs[j]!.has(bi)) continue;
      const d = w.body.dofs[dofs[j]!]!;
      const an = d.anchorWorld;
      const r = [p.x - an[0]!, p.y - an[1]!, p.z - an[2]!];
      const mf = cross(r, [0, -m * 9.81, 0]);
      const a = d.axisWorld;
      gravity[j]! += a[0]! * mf[0]! + a[1]! * mf[1]! + a[2]! * mf[2]!;
    }
  }
  return { dofs, names, M, gravity };
}
