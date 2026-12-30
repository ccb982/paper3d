import './_boot';
import { Quaternion, Vector3 } from 'three';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { applyArmPose, holdPose, type ArmPose } from '../src/core/combat/handPoses';
import { palmPoint } from '../src/core/combat/handPoses';
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
for (const s of ['l','r'] as const) applyArmPose(ctl.manual, s, holdPose(s, 'knife'));
for (let i=0;i<120;i++) w.advance(1);
const rb = (key: string) => w.bodies[w.body.indexByKey.get(key)!]!;
const toVec = (p: ArmPose) => [p.shoulder0,p.shoulder1,p.shoulder2,p.elbow0,p.elbow1,p.elbow2,p.wrist0,p.wrist1,p.wrist2];
const fromVec = (v: number[]): ArmPose => ({ shoulder0:v[0]!, shoulder1:v[1]!, shoulder2:v[2]!, elbow0:v[3]!, elbow1:v[4]!, elbow2:v[5]!, wrist0:v[6]!, wrist1:v[7]!, wrist2:v[8]! });
const torsoPos = () => new Vector3().copy(rb('spine4').translation());
const measure = (side: 'l'|'r') => {
  const p = new Vector3(...palmPoint(w, side));
  const n = new Vector3(1,0,0).applyQuaternion(new Quaternion().copy(rb('palm_'+side).rotation()));
  return { p, n, rel: p.clone().sub(torsoPos()) };
};
const d = new Vector3(0.95, 0.30, 0).normalize();
const anchorRel = new Vector3(0.36, -0.04, 0);
const target = {
  l: { rel: anchorRel.clone().addScaledVector(d, 0.060).add(new Vector3(0,0, 0.025)), n: new Vector3(0,0,-1) },
  r: { rel: anchorRel.clone().addScaledVector(d, -0.045).add(new Vector3(0,0,-0.025)), n: new Vector3(0,0,1) },
};
const N_WEIGHT = 0.12;
const apply = (side: 'l'|'r', v: number[]) => applyArmPose(ctl.manual, side, fromVec(v));
function solveLin(A: number[][], b: number[]): number[] {
  const n=b.length; const M=A.map((r,i)=>[...r,b[i]!]);
  for(let i=0;i<n;i++){
    let piv=i; for(let j=i+1;j<n;j++) if(Math.abs(M[j]![i]!)>Math.abs(M[piv]![i]!)) piv=j;
    [M[i],M[piv]]=[M[piv]!,M[i]!];
    const pv=M[i]![i]!; if(Math.abs(pv)<1e-10) continue;
    for(let j=i;j<=n;j++) M[i]![j]! /= pv;
    for(let k=0;k<n;k++){ if(k===i) continue; const f=M[k]![i]!; if(Math.abs(f)<1e-14) continue; for(let j=i;j<=n;j++) M[k]![j]! -= f*M[i]![j]!; }
  }
  return M.map(r=>r[n]!);
}
const poses: Record<'l'|'r', number[]> = { l: toVec(holdPose('l','knife')), r: toVec(holdPose('r','knife')) };
for (const side of ['l','r'] as const) {
  console.log('START', side, poses[side].map(v=>+v.toFixed(3)), JSON.stringify({rel:measure(side).rel.toArray().map(v=>+v.toFixed(3)), n:measure(side).n.toArray().map(v=>+v.toFixed(2))}));
  const eps = 0.10, settle = 18, restore = 10;
  for (let iter=0; iter<6; iter++) {
    apply(side, poses[side]); for(let i=0;i<16;i++) w.advance(1);
    const base = measure(side);
    const e0 = new Vector3().copy(base.rel).sub(target[side].rel);
    const n0 = new Vector3().copy(base.n).sub(target[side].n);
    const err = [...e0.toArray(), ...n0.toArray().map(v=>v*N_WEIGHT)];
    const errNorm = Math.hypot(...err);
    const J: number[][] = Array.from({length:6},()=>new Array(9).fill(0));
    for (let j=0;j<9;j++) {
      const v = [...poses[side]!]; v[j]! += eps;
      apply(side, v); for(let i=0;i<settle;i++) w.advance(1);
      const m = measure(side);
      const dp = m.rel.clone().sub(base.rel);
      const dn = m.n.clone().sub(base.n);
      const col = [...dp.toArray(), ...dn.toArray().map(v=>v*N_WEIGHT)];
      for(let r=0;r<6;r++) J[r]![j] = col[r]! / eps;
      apply(side, poses[side]); for(let i=0;i<restore;i++) w.advance(1);
    }
    // J^T J + lambda I
    const A: number[][] = Array.from({length:9},()=>new Array(9).fill(0));
    const rhs = new Array(9).fill(0);
    for(let a=0;a<9;a++){
      for(let b=0;b<9;b++){ let s=0; for(let r=0;r<6;r++) s+=J[r]![a]!*J[r]![b]!; A[a]![b]=s + (a===b?0.015:0); }
      let s=0; for(let r=0;r<6;r++) s+=J[r]![a]!*err[r]!; rhs[a]=s;
    }
    // We want delta = -J^+ err ; our err = current - target => solve (J^T J) d = -J^T err
    const dlt = solveLin(A, rhs.map(v=>-v));
    let maxd=0; for(const v of dlt) maxd=Math.max(maxd,Math.abs(v));
    const scale = maxd>0.32?0.32/maxd:1;
    for(let j=0;j<9;j++) poses[side]![j]! += dlt[j]!*scale;
    apply(side, poses[side]); for(let i=0;i<24;i++) w.advance(1);
    const m = measure(side);
    const pe = m.rel.clone().sub(target[side].rel).length();
    const ne = m.n.clone().sub(target[side].n).length();
    console.log('ITER', side, iter, 'err', errNorm.toFixed(4), 'move', (maxd*scale).toFixed(3), 'posErr', pe.toFixed(4), 'nErr', ne.toFixed(3), 'com', (()=>{const c=new Float64Array(3);w.body.com(c);return +c[1]!.toFixed(3);})());
    if (pe < 0.012 && ne < 0.15) break;
  }
  const m = measure(side);
  console.log('FINAL', side, poses[side].map(v=>+v.toFixed(3)), JSON.stringify({rel:m.rel.toArray().map(v=>+v.toFixed(3)), n:m.n.toArray().map(v=>+v.toFixed(3)), targetRel: target[side].rel.toArray().map(v=>+v.toFixed(3))}));
}
// combined final stability check
const c = new Float64Array(3); w.body.com(c);
console.log('FINAL COM', [...c].map(v=>+v.toFixed(3)));
