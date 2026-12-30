import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
import { resetStandRighting } from '../src/core/standServo/standRighting';
function run(label: string, hand: 'l'|'r', mass: number) {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const kind = 'bomb';
  const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
  for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  const maintain = () => {
    for (const s of ['l','r'] as const) applyHandPose(ctl.manual, kind, hand, s, s===hand?'hold':'guard');
    const a = propAnchor(w, kind, hand); w.heldLoad = { mass, x:a[0], y:a[1], z:a[2] };
  };
  for(let i=0;i<40;i++){ maintain(); w.advance(1); }
  resetStandRighting(w); maintain();
  ctl.startStandTurn({ hipYaw: 40*Math.PI/180, duration: 2.0, ankleYawShare: 0.15, ankleRollComp: 0.5 });
  maintain();
  const c = new Float64Array(3); let fell=false; let minY=9;
  for(let i=0;i<Math.round(4.5/w.dt);i++){
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!); if(c[1]!<0.55){fell=true;break;}
  }
  w.body.com(c);
  const g=globalThis as any;
  console.log(label, fell?'FELL':'OK', 'minY',minY.toFixed(3),'end',[...c].map(v=>+v.toFixed(3)), 'right', g.__SQC_STAND_RIGHTING?{a:g.__SQC_STAND_RIGHTING.active,d:+g.__SQC_STAND_RIGHTING.danger.toFixed(2)}:null);
}
for(const hand of ['l','r'] as const) for(const m of [1,1.5,2,2.5,3]) run(`bomb${hand}${m}`,hand,m);
