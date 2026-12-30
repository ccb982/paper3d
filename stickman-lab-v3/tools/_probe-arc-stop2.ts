import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(label: string, kind: 'knife'|'bomb', hand:'l'|'r', scale: string, speed: number, stopAtSim: number) {
  process.env.SQC_CARRY_TURN_SUPPORT = scale;
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
  for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  const maintain = () => {
    for (const s of ['l','r'] as const) applyHandPose(ctl.manual, kind, hand, s, kind==='knife'||s===hand?'hold':'guard');
    const a = propAnchor(w, kind, hand); w.heldLoad = { mass: kind==='knife'?1.2:6, x:a[0], y:a[1], z:a[2] };
  };
  for(let i=0;i<Math.round(0.6/w.dt);i++){ maintain(); w.advance(1); }
  ctl.startWalk('l', true, { targetSpeed:speed, stage2:true, app:true, turn:{ mode:'arc', headingDelta: 2*Math.PI } as any });
  maintain();
  const stopStep = Math.round(stopAtSim/w.dt);
  const c = new Float64Array(3); let fell=false; let minY=9; let stopped=false; let reachedStand=false;
  for(let i=0;i<Math.round((stopAtSim+10)/w.dt);i++){
    if(i===stopStep){ ctl.stopWalk(); stopped=true; }
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
    const cmd=(globalThis as any).__SQC_CMD_PD?.cmd;
    if(c[1]!<0.55){fell=true;break;}
    if(stopped && i>stopStep+100 && cmd==='stand'){reachedStand=true;break;}
  }
  const g=globalThis as any;
  console.log(label,'sc',scale,'v',speed,'stopAt',stopAtSim,fell?'FELL':'OK','minY',minY.toFixed(2),'stand',reachedStand,'steps',g.__SQC_WALK_STATE?.completedSteps,'cmd',g.__SQC_CMD_PD?.cmd,'simT',w.clock.toFixed(1));
}
run('knife sc0.3','knife','r','0.3',0.16,4.5);
run('bombL sc0.3','bomb','l','0.3',0.16,4.5);
