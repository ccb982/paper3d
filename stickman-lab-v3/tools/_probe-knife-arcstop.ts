import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
import { WEB_DEFAULTS } from '../src/core/webDefaults';
for (const [k,v] of Object.entries(WEB_DEFAULTS)) process.env[k] ??= v;
const stopAt=7;
const w=new World(); const ctl=new ControlModule(w,{postureTone:8}); ctl.actions.idleEnabled=false; w.controller=ctl; w.reset();
const kind='knife', hand='r'; const rt=new SummonRuntime(w,ctl,{kind,hand}); rt.start(); for(let i=0;i<10/w.dt&&!rt.finished;i++) rt.step();
const maintain=()=>{ for(const s of ['l','r'] as const) applyHandPose(ctl.manual,kind,hand,s,'hold'); const a=propAnchor(w,kind,hand); w.heldLoad={mass:1.2,x:a[0],y:a[1],z:a[2],kind,hand}; };
for(let i=0;i<300;i++){ maintain(); w.advance(1); }
ctl.startWalk('l',true,{targetSpeed:0.16,stage2:true,app:true,turn:{mode:'arc',headingDelta:2*Math.PI} as any} as any); maintain();
const c=new Float64Array(3); let stopped=false; const stopStep=Math.round(stopAt/w.dt); let lastLog=0;
for(let i=0;i<Math.round((stopAt+10)/w.dt);i++){
  if(i===stopStep){ ctl.stopWalk(); stopped=true; console.log('STOP'); }
  w.advance(1); maintain(); w.body.com(c);
  if(stopped && i%250===0){
    const g=globalThis as any; const ws=g.__SQC_WALK_STATE||{}; const s0=g.__SQC_STAGE0; const tc=g.__SQC_TURN_CYCLE; const ws1=g.__SQC_WALK_STAGE1;
    console.log('t',w.clock.toFixed(2),'cmd',g.__SQC_CMD_PD?.cmd,'phase',ws.phase,'steps',ws.completedSteps,'com',[+c[0].toFixed(2),+c[1].toFixed(2),+c[2].toFixed(2)],'v',[Number(s0?.comVX??0).toFixed(2),Number(s0?.comVZ??0).toFixed(2)],'feet',s0?.feet?.map((f:any)=>({x:+f.footX.toFixed(2),z:+f.footZ.toFixed(2),fz:Math.round(f.fz)})),'cyc',tc?`${tc.phase}/${tc.cycles}/${tc.action}`:'-');
  }
  if(c[1]!<0.55){ console.log('FELL',w.clock.toFixed(2)); break; }
}
