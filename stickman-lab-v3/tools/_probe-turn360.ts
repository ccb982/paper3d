import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
import { WEB_DEFAULTS } from '../src/core/webDefaults';
for (const [k,v] of Object.entries(WEB_DEFAULTS)) process.env[k] ??= v;
function run(kind:'knife'|'bomb', hand:'l'|'r', dir:-1|1 = -1) {
  const w=new World(); const ctl=new ControlModule(w,{postureTone:8}); ctl.actions.idleEnabled=false; w.controller=ctl; w.reset();
  const rt=new SummonRuntime(w,ctl,{kind,hand}); rt.start(); for(let i=0;i<10/w.dt&&!rt.finished;i++) rt.step();
  const maintain=()=>{ if(kind==='knife') for(const s of ['l','r'] as const) applyHandPose(ctl.manual,kind,hand,s,'hold'); else {applyHandPose(ctl.manual,kind,hand,hand,'hold'); applyHandPose(ctl.manual,kind,hand,hand==='l'?'r':'l','guard');} const a=propAnchor(w,kind,hand); w.heldLoad={mass:kind==='knife'?1.2:6,x:a[0],y:a[1],z:a[2],kind,hand}; };
  for(let i=0;i<120;i++){maintain(); w.advance(1);}
  const stance = 'r';
  ctl.startWalk(stance,true,{targetSpeed:0,stage2:true,app:true,turn:{mode:'in-place',headingDelta:dir*2*Math.PI} as any}); maintain();
  const c=new Float64Array(3); let fell=false,minY=9,stand=false,minPost=9; const yaw=()=>{const q=w.body.torso().rotation();return Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x));}; const y0=yaw(), t0=w.clock; let postT=0,maxSteps=0;
  for(let i=0;i<Math.round(30/w.dt);i++){
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
    const g=globalThis as any; const cmd=g.__SQC_CMD_PD?.cmd; maxSteps=Math.max(maxSteps,g.__SQC_WALK_STATE?.completedSteps??0);
    if(c[1]!<0.55){fell=true;break;}
    if(cmd==='stand'){ if(!stand){stand=true; postT=w.clock;} minPost=Math.min(minPost,c[1]!); if(w.clock-postT>2.5) break; }
  }
  console.log('RESULT',kind,hand,'dir',dir,fell?'FELL':'OK','minY',minY.toFixed(2),'stand',stand,'postMin',minPost.toFixed(2),'simT',(w.clock-t0).toFixed(1),'yawΔ',(yaw()-y0).toFixed(2),'steps',maxSteps,'tw',JSON.stringify((globalThis as any).__SQC_TURN_W));
}
run('bomb','r');
