import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
import { resetStandRighting } from '../src/core/standServo/standRighting';
function run(label: string, kind: 'knife'|'bomb', hand: 'l'|'r', mass: number, extReset: boolean) {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
  for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  const maintain = () => {
    for (const s of ['l','r'] as const) applyHandPose(ctl.manual, kind, hand, s, kind==='knife'||s===hand?'hold':'guard');
    const a = propAnchor(w, kind, hand); w.heldLoad = { mass, x:a[0], y:a[1], z:a[2] };
  };
  for(let i=0;i<50;i++){ maintain(); w.advance(1); }
  maintain();
  if (extReset) resetStandRighting(w);
  const ok=ctl.startStandTurn({ hipYaw: 40*Math.PI/180, duration: 2.0, ankleYawShare: 0.15, ankleRollComp: 0.5 });
  maintain();
  const c = new Float64Array(3);
  console.log('==',label,'ok',ok,'g',((globalThis as any).__SQC_STAND_RIGHTING?{a:(globalThis as any).__SQC_STAND_RIGHTING.active,b:(globalThis as any).__SQC_STAND_RIGHTING.blend}:null));
  for(let i=0;i<Math.round(4/w.dt);i++){
    w.advance(1); maintain(); w.body.com(c);
    if(i%100===0){const g=globalThis as any;const sr=g.__SQC_STAND_RIGHTING; console.log('t',w.clock.toFixed(2),'com',[+c[0].toFixed(3),+c[1].toFixed(3),+c[2].toFixed(3)],'scale',w.heldLoadScale,'right',sr?{a:sr.active,b:sr.blend,d:+sr.danger.toFixed(2)}:null);}
    if(c[1]!<0.55){console.log('FELL',w.clock.toFixed(2));break;}
  }
}
run('knife intReset','knife','r',1.2,false);
run('knife extReset','knife','r',1.2,true);
run('bombL6 intReset','bomb','l',6,false);
run('bombR6 intReset','bomb','r',6,false);
