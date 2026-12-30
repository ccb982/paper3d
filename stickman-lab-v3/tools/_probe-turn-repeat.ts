import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
import { WEB_DEFAULTS } from '../src/core/webDefaults';
for (const [k,v] of Object.entries(WEB_DEFAULTS)) process.env[k] ??= v;
function run(kind:'knife'|'bomb', hand:'l'|'r', cycles:number) {
  const w=new World(); const ctl=new ControlModule(w,{postureTone:8}); ctl.actions.idleEnabled=false; w.controller=ctl; w.reset();
  const rt=new SummonRuntime(w,ctl,{kind,hand}); rt.start(); for(let i=0;i<10/w.dt&&!rt.finished;i++) rt.step();
  const maintain=()=>{ if(kind==='knife') for(const s of ['l','r'] as const) applyHandPose(ctl.manual,kind,hand,s,'hold'); else {applyHandPose(ctl.manual,kind,hand,hand,'hold'); applyHandPose(ctl.manual,kind,hand,hand==='l'?'r':'l','guard');} const a=propAnchor(w,kind,hand); w.heldLoad={mass:kind==='knife'?1.2:6,x:a[0],y:a[1],z:a[2],kind,hand}; };
  for(let i=0;i<120;i++){maintain(); w.advance(1);}
  const yaw=()=>{const q=w.body.torso().rotation();return Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x));};
  const c=new Float64Array(3);
  for(let cyc=1;cyc<=cycles;cyc++){
    const y0=yaw(), t0=w.clock; let fell=false,minY=9,stand=false,minPost=9,postT=0,maxSteps=0;
    ctl.startWalk('r',true,{targetSpeed:0,stage2:true,app:true,turn:{mode:'in-place',headingDelta:-2*Math.PI} as any}); maintain();
    for(let i=0;i<Math.round(65/w.dt);i++){
      w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
      if(cyc===2 && i%200===0){ const g=globalThis as any; console.log('C2', (w.clock-t0).toFixed(1), g.__SQC_CMD_PD?.cmd, g.__SQC_WALK_STATE?.phase, g.__SQC_WALK_STATE?.completedSteps, [+c[0].toFixed(2),+c[1].toFixed(2),+c[2].toFixed(2)], yaw().toFixed(2)); }
      const g=globalThis as any; const cmd=g.__SQC_CMD_PD?.cmd; maxSteps=Math.max(maxSteps,g.__SQC_WALK_STATE?.completedSteps??0);
      if(c[1]!<0.55){fell=true;break;}
      if(cmd==='stand'){ if(!stand){stand=true; postT=w.clock;} minPost=Math.min(minPost,c[1]!); if(w.clock-postT>2.2) break; }
    }
    w.body.com(c);
    const feetNow=['l','r'].map(sd=>{const b=w.bodies[w.body.indexByKey.get('foot_'+sd)]!;const p=b.translation(),q=b.rotation();return {s:sd,x:+p.x.toFixed(2),z:+p.z.toFixed(2),yaw:+Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x)).toFixed(2),fz:Math.round(w.body.footNormalForce(sd as 'l'|'r',w.dt))};});
    console.log('CYCLE',kind,hand,cyc,fell?'FELL':'OK','minY',minY.toFixed(2),'stand',stand,'postMin',minPost.toFixed(2),'simT',(w.clock-t0).toFixed(1),'yawΔ',(yaw()-y0).toFixed(2),'steps',maxSteps,'com',[...c].map(v=>+v.toFixed(2)),'feet',JSON.stringify(feetNow));
    if(fell||!stand) break;
  }
}
run('knife','r',2);
