import './_boot';
import { Quaternion, Vector3 } from 'three';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { applyArmPose, guardPose, holdPose, palmPoint, propAnchor, BOMB_RADIUS, type ArmPose } from '../src/core/combat/handPoses';
import { WEB_DEFAULTS } from '../src/core/webDefaults';
for (const [k,v] of Object.entries(WEB_DEFAULTS)) process.env[k] ??= v;
const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
const toVec = (p: ArmPose) => [p.shoulder0,p.shoulder1,p.shoulder2,p.elbow0,p.elbow1,p.elbow2,p.wrist0,p.wrist1,p.wrist2];
const fromVec = (v: number[]): ArmPose => ({ shoulder0:v[0]!, shoulder1:v[1]!, shoulder2:v[2]!, elbow0:v[3]!, elbow1:v[4]!, elbow2:v[5]!, wrist0:v[6]!, wrist1:v[7]!, wrist2:v[8]! });
const torso = () => w.body.torso().translation();
const measure = () => {
  const a = propAnchor(w, 'bomb', 'r');
  const tr = torso();
  const i = w.body.indexByKey.get('palm_r')!;
  const q = w.bodies[i]!.rotation();
  const n = new Vector3(1,0,0).applyQuaternion(new Quaternion(q.x,q.y,q.z,q.w));
  return { rel: new Vector3(a[0]-tr.x, a[1]-tr.y, a[2]-tr.z), n };
};
const targetRel = new Vector3(0.35, -0.12, -0.10);
const targetN = new Vector3(0, 0.98, 0).normalize();
const NW = 0.10;
const apply = (v:number[]) => { applyArmPose(ctl.manual,'r',fromVec(v)); applyArmPose(ctl.manual,'l',guardPose('l')); };
let vec = toVec(holdPose('r','bomb'));
for(let i=0;i<80;i++){ apply(vec); w.advance(1); }
function solveLin(A:number[][], b:number[]){ const n=b.length; const M=A.map((r,i)=>[...r,b[i]!]); for(let i=0;i<n;i++){ let p=i; for(let j=i+1;j<n;j++) if(Math.abs(M[j]![i]!)>Math.abs(M[p]![i]!)) p=j; [M[i],M[p]]=[M[p]!,M[i]!]; const pv=M[i]![i]!; if(Math.abs(pv)<1e-10) continue; for(let j=i;j<=n;j++) M[i]![j]!/=pv; for(let k=0;k<n;k++){ if(k===i) continue; const f=M[k]![i]!; if(Math.abs(f)<1e-14) continue; for(let j=i;j<=n;j++) M[k]![j]!-=f*M[i]![j]!; } } return M.map(r=>r[n]!); }
const eps=0.12, settle=22, restore=10;
for(let iter=0;iter<7;iter++){
  apply(vec); for(let i=0;i<25;i++) w.advance(1);
  const base=measure();
  const e0=base.rel.clone().sub(targetRel); const n0=base.n.clone().sub(targetN);
  const err=[...e0.toArray(), ...n0.toArray().map(v=>v*NW)];
  const J:number[][]=Array.from({length:6},()=>new Array(9).fill(0));
  for(let j=0;j<9;j++){
    const v=[...vec]; v[j]!+=eps; apply(v); for(let i=0;i<settle;i++) w.advance(1);
    const m=measure(); const dp=m.rel.clone().sub(base.rel); const dn=m.n.clone().sub(base.n);
    const col=[...dp.toArray(), ...dn.toArray().map(v=>v*NW)];
    for(let r=0;r<6;r++) J[r]![j]=col[r]!/eps;
    apply(vec); for(let i=0;i<restore;i++) w.advance(1);
  }
  const A:number[][]=Array.from({length:9},()=>new Array(9).fill(0)); const rhs=new Array(9).fill(0);
  for(let a=0;a<9;a++){ for(let b=0;b<9;b++){ let s=0; for(let r=0;r<6;r++) s+=J[r]![a]!*J[r]![b]!; A[a]![b]=s+(a===b?0.02:0); } let s=0; for(let r=0;r<6;r++) s+=J[r]![a]!*err[r]!; rhs[a]=s; }
  const d=solveLin(A,rhs.map(v=>-v)); let mx=0; for(const v of d) mx=Math.max(mx,Math.abs(v)); const sc=mx>0.25?0.25/mx:1;
  for(let j=0;j<9;j++) vec[j]!+=d[j]!*sc;
  apply(vec); for(let i=0;i<25;i++) w.advance(1);
  const m=measure(); const pe=m.rel.clone().sub(targetRel).length(), ne=m.n.clone().sub(targetN).length();
  console.log('ITER',iter,'err',Math.hypot(...err).toFixed(4),'move',(mx*sc).toFixed(3),'posErr',pe.toFixed(4),'nErr',ne.toFixed(3),'comY',(()=>{const c=new Float64Array(3);w.body.com(c);return +c[1]!.toFixed(2);})());
  if(pe<0.012&&ne<0.12) break;
}
const m=measure();
console.log('FINAL',vec.map(v=>+v.toFixed(3)),JSON.stringify({rel:m.rel.toArray().map(v=>+v.toFixed(3)),n:m.n.toArray().map(v=>+v.toFixed(3))}));
