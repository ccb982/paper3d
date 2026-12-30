import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
import { WEB_DEFAULTS } from '../src/core/webDefaults';
for (const [k,v] of Object.entries(WEB_DEFAULTS)) process.env[k] ??= v;
function run(stopAt:number){
 const w=new World(); const ctl=new ControlModule(w,{postureTone:8}); ctl.actions.idleEnabled=false; w.controller=ctl; w.reset();
 const kind='knife', hand='r'; const rt=new SummonRuntime(w,ctl,{kind,hand}); rt.start(); for(let i=0;i<10/w.dt&&!rt.finished;i++) rt.step();
 const maintain=()=>{ for(const s of ['l','r'] as const) applyHandPose(ctl.manual,kind,hand,s,'hold'); const a=propAnchor(w,kind,hand); w.heldLoad={mass:1.2,x:a[0],y:a[1],z:a[2],kind,hand}; };
 for(let i=0;i<300;i++){ maintain(); w.advance(1); }
 ctl.startWalk('l',true,{targetSpeed:0.16,stage2:true,app:true,turn:{mode:'arc',headingDelta:2*Math.PI} as any} as any); maintain();
 const c=new Float64Array(3); let fell=false,minY=9,stand=false,stopped=false; const stopStep=Math.round(stopAt/w.dt);
 for(let i=0;i<Math.round((stopAt+10)/w.dt);i++){
  if(i===stopStep){ ctl.stopWalk(); stopped=true; const g0=globalThis as any; w.body.com(c); console.log('STOPAT',stopAt,'phase',g0.__SQC_WALK_STATE?.phase,'steps',g0.__SQC_WALK_STATE?.completedSteps,'com',[...c].map(v=>+v.toFixed(2)),'cyc',g0.__SQC_TURN_CYCLE?.phase); }
  w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
  if(c[1]!<0.55){fell=true;break;}
  if(stopped && i>stopStep+100 && (globalThis as any).__SQC_CMD_PD?.cmd==='stand'){stand=true;break;}
 }
 const g=globalThis as any;
 console.log('knife arcR stopAt',stopAt,fell?'FELL':'OK','minY',minY.toFixed(2),'stand',stand,'cmd',g.__SQC_CMD_PD?.cmd,'phase',g.__SQC_WALK_STATE?.phase,'t',w.clock.toFixed(1));
}
for(const t of [7,8,9]) run(t);
