import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(scale: string, waitSteps: number) {
  process.env.SQC_CARRY_TURN_SUPPORT = scale;
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const rt = new SummonRuntime(w, ctl, { kind: 'knife', hand: 'r' }); rt.start();
  for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  const maintain = () => {
    for (const s of ['l','r'] as const) applyHandPose(ctl.manual, 'knife', 'r', s, 'hold');
    const a = propAnchor(w, 'knife', 'r'); w.heldLoad = { mass: 1.2, x:a[0], y:a[1], z:a[2] };
  };
  for(let i=0;i<waitSteps;i++){ maintain(); w.advance(1); }
  maintain();
  ctl.startStandTurn({ hipYaw: 40*Math.PI/180, duration: 2.0, ankleYawShare: 0.15, ankleRollComp: 0.5 });
  maintain();
  const c = new Float64Array(3); let fell=false; let minY=9;
  for(let i=0;i<Math.round(4/w.dt);i++){
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!); if(c[1]!<0.55){fell=true;break;}
  }
  console.log('scale',scale,'wait',waitSteps,fell?'FELL':'OK','at',w.clock.toFixed(2),'minY',minY.toFixed(3));
}
for(const sc of ['0','0.3','0.5','0.8','1']) run(sc,50);
for(const sc of ['0','0.3','1']) run(sc,300);
