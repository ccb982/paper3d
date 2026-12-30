import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(label: string, hand: 'l'|'r') {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const kind = 'bomb';
  const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
  for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  const maintain = () => {
    const walking = ctl.walkActive || ctl.singleLegActive;
    applyHandPose(ctl.manual, kind, hand, hand, 'hold');
    if (!walking) applyHandPose(ctl.manual, kind, hand, hand==='l'?'r':'l', 'guard');
    const a = propAnchor(w, kind, hand);
    w.heldLoad = { mass: 6, x:a[0], y:a[1], z:a[2], kind, hand };
  };
  for(let i=0;i<Math.round(0.6/w.dt);i++){ maintain(); w.advance(1); }
  ctl.startWalk('r', true, { targetSpeed:0.20, stage2:true, app:true, maxSteps:20 }); maintain();
  const c=new Float64Array(3); let fell=false,minY=9,stand=false,stopped=false; const stopStep=Math.round(4/w.dt);
  for(let i=0;i<Math.round(14/w.dt);i++){
    if(i===stopStep){ ctl.stopWalk(); stopped=true; }
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
    const g=globalThis as any; const ws=g.__SQC_WALK_STATE||{};
    if(i%200===0 || c[1]!<0.75) console.log(label,'t',w.clock.toFixed(2),'cmd',g.__SQC_CMD_PD?.cmd,'phase',ws.phase,'steps',ws.completedSteps,'com',[...c].map(v=>+v.toFixed(2)),'prop',g.__SQC_HELD_PROP?{v:g.__SQC_HELD_PROP.visible,load:g.__SQC_HELD_PROP.load}:null);
    if(c[1]!<0.55){fell=true;break;}
    if(stopped && i>stopStep+100 && g.__SQC_CMD_PD?.cmd==='stand'){stand=true;break;}
  }
  w.body.com(c);
  console.log('RESULT',label,fell?'FELL':'OK','minY',minY.toFixed(2),'stand',stand,'com',[...c].map(v=>+v.toFixed(2)),'cmd',(globalThis as any).__SQC_CMD_PD?.cmd);
}
run('bombL','l');
run('bombR','r');
