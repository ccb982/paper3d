import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(hand:'l'|'r', stopAt:number) {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const kind='bomb';
  const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
  for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  const maintain = () => {
    const walking = ctl.walkActive || ctl.singleLegActive;
    applyHandPose(ctl.manual, kind, hand, hand, 'hold');
    if (!walking) applyHandPose(ctl.manual, kind, hand, hand==='l'?'r':'l', 'guard');
    const a = propAnchor(w, kind, hand); w.heldLoad = { mass:6, x:a[0], y:a[1], z:a[2], kind, hand };
  };
  for(let i=0;i<Math.round(0.6/w.dt);i++){ maintain(); w.advance(1); }
  const stance = hand==='l' ? 'r' : 'l';
  const ok=ctl.startWalk(stance, true, { targetSpeed:0.16, stage2:true, app:true, turn:{ mode:'arc', headingDelta:2*Math.PI } as any, maxSteps: 0 }); maintain();
  const c=new Float64Array(3); let fell=false,minY=9,stand=false,stopped=false; const stopStep=Math.round(stopAt/w.dt);
  for(let i=0;i<Math.round((stopAt+10)/w.dt);i++){
    if(i===stopStep){ ctl.stopWalk(); stopped=true; }
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
    if(c[1]!<0.55){fell=true;break;}
    if(stopped && i>stopStep+100 && (globalThis as any).__SQC_CMD_PD?.cmd==='stand'){stand=true;break;}
  }
  const g=globalThis as any;
  console.log(hand,'stance',stance,'start',ok,'stopAt',stopAt,fell?'FELL':'OK','minY',minY.toFixed(2),'stand',stand,'cmd',g.__SQC_CMD_PD?.cmd,'t',w.clock.toFixed(1),'phase',g.__SQC_WALK_STATE?.phase);
}
for(const t of [2,3,4,5,6]) run('l',t);
