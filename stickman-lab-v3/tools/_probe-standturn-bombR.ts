import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
import { resetStandRighting } from '../src/core/standServo/standRighting';
process.env.SQC_STAND_RIGHT_ANGLE_ENTER = '99';
function run(label: string, opts: {dur:number; hipYaw:number; hand:'l'|'r'; mass?:number; yawSign?:number}) {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const hand = opts.hand, kind = 'bomb', mass = opts.mass ?? 6;
  const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
  for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  const maintain = () => {
    for (const s of ['l','r'] as const) applyHandPose(ctl.manual, kind, hand, s, s===hand?'hold':'guard');
    const a = propAnchor(w, kind, hand); w.heldLoad = { mass, x:a[0], y:a[1], z:a[2] };
  };
  for(let i=0;i<40;i++){ maintain(); w.advance(1); }
  resetStandRighting(w); maintain();
  ctl.startStandTurn({ hipYaw: (opts.yawSign ?? 1)*opts.hipYaw*Math.PI/180, duration: opts.dur, ankleYawShare: 0.15, ankleRollComp: 0.5 });
  maintain();
  const c = new Float64Array(3); let fell=false; let minY=9; let maxX=0;
  for(let i=0;i<Math.round((opts.dur+2.5)/w.dt);i++){
    w.advance(1); maintain();
    w.body.com(c); minY=Math.min(minY,c[1]!); maxX=Math.max(maxX,Math.abs(c[0]!)); if(c[1]!<0.55){fell=true;break;}
  }
  w.body.com(c);
  console.log(label, fell?'FELL':'OK', 'minY',minY.toFixed(3),'maxX',maxX.toFixed(2),'end',[...c].map(v=>+v.toFixed(3)));
}
run('R6 dur2 h40', {dur:2,hipYaw:40,hand:'r'});
run('R6 dur3 h40', {dur:3,hipYaw:40,hand:'r'});
run('R6 dur4 h40', {dur:4,hipYaw:40,hand:'r'});
run('R6 dur2 h20', {dur:2,hipYaw:20,hand:'r'});
run('R6 dur2 h-40', {dur:2,hipYaw:40,yawSign:-1,hand:'r'});
run('L6 dur2 h40', {dur:2,hipYaw:40,hand:'l'});
run('L6 dur2 h-40', {dur:2,hipYaw:40,yawSign:-1,hand:'l'});
run('R6 mass0 h40', {dur:2,hipYaw:40,hand:'r',mass:0});
run('R6 mass1 h40', {dur:2,hipYaw:40,hand:'r',mass:1});
