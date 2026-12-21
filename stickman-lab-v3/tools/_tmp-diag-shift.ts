import './_boot';
import './_env-web';
import { ControlModule } from '../src/core/control';
import { World } from '../src/core/world';
import type { SingleLegState } from '../src/core/singleLegServo/singleLegReducedCommand';
const g = globalThis as any;
const [sideArg='l', preArg='3.6', seedArg='11', limitArg='15'] = g.__PROBE_ARGS ?? [];
const side = sideArg==='r'?'r':'l'; const pre=Number(preArg), seed=Number(seedArg), limit=Number(limitArg);
g.__SQC_WEB_SEED=seed; g.__PRED_OFF_RT=true; process.env.V3_AR_MODE ??= 'assist';
let rng=(seed*100+1)>>>0; Math.random=()=>{rng=(rng+0x6d2b79f5)>>>0;let t=Math.imul(rng^(rng>>>15),1|rng);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};
const report=console.log; console.log=()=>{};
const w=new World(); const ctl=new ControlModule(w,{postureTone:8}); w.controller=ctl; w.reset(); ctl.actions.idleEnabled=true;
while(w.clock<pre) w.advance(1);
const qBefore=Object.fromEntries(['hip_l','knee_l','foot_l','hip_r','knee_r','foot_r','spine1','spine2','spine3','shoulder_l','elbow_l','shoulder_r','elbow_r'].flatMap(n=>[0,2].map(a=>[n+'/'+a, +(w.body.dofs[w.body.dofByName(n,a)]?.angle??0).toFixed(3)])));
ctl.startWalk(side as 'l'|'r', true);
const counts: Record<string,number>={}; const vals: Record<string,{min?:number,max?:number,sum:number,n:number}>={}; let frames=0;
const add=(k:string,v:number)=>{const o=vals[k]??(vals[k]={sum:0,n:0}); o.min=o.min===undefined?v:Math.min(o.min,v); o.max=o.max===undefined?v:Math.max(o.max,v); o.sum+=v; o.n++;};
const samples:any[]=[];
while(w.clock<pre+limit){
  w.advance(1); const st:SingleLegState|undefined=g.__SQC_SLS_STATE; if(!st) continue;
  if(st.phase==='shift'){
    frames++;
    for(const b of st.shiftBlockers??[]){const k=b.split(':')[0]!; counts[k]=(counts[k]??0)+1;}
    const bl=st.shiftBlockers??[];
    if(frames%120===1) samples.push({t:+(w.clock-pre).toFixed(2),f:frames,bl,sl:+(st.stanceLoad*100).toFixed(1),swl:+(st.swingLoad*100).toFixed(1),swC:st.swingContact, swTilt:+(st.swingTilt*57.3).toFixed(1), mr: st.motionRef?[+(st.motionRef.z*1000).toFixed(1),+(st.motionRef.vz*1000).toFixed(1)]:null});
    if(st.stanceLoad!==undefined) add('stanceLoad',st.stanceLoad*100);
    if(st.swingLoad!==undefined) add('swingLoad',st.swingLoad*100);
  }
  if(st.phase==='lift'||st.phase==='return'||st.phase==='done') break;
}
report(JSON.stringify({side,pre,seed,idle:ctl.actions.status,qBefore,frames,counts,vals,samples,final:{phase:g.__SQC_SLS_STATE?.phase,res:g.__SQC_SLS_STATE?.result,shift:g.__SQC_SLS_STATE?.shiftBlockers}}));
