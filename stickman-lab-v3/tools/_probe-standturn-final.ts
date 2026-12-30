import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(label: string, kind: 'knife'|'bomb'|null, hand: 'l'|'r', mass: number) {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  let k = kind;
  if (k) {
    const rt = new SummonRuntime(w, ctl, { kind: k, hand }); rt.start();
    for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  }
  const maintain = () => {
    if (!k) return;
    for (const s of ['l','r'] as const) applyHandPose(ctl.manual, k!, hand, s, k==='knife'||s===hand?'hold':'guard');
    const a = propAnchor(w, k as 'knife'|'bomb', hand); w.heldLoad = { mass, x:a[0], y:a[1], z:a[2] };
  };
  for(let i=0;i<Math.round((k?0.25:1.2)/w.dt);i++){ maintain(); w.advance(1); }
  maintain();
  const ok = ctl.startStandTurn({ hipYaw: 40*Math.PI/180, duration: 2.0, ankleYawShare: 0.15, ankleRollComp: 0.5 });
  maintain();
  const c = new Float64Array(3); let fell=false; let minY=9; let maxTilt=0;
  for(let i=0;i<Math.round(4.5/w.dt);i++){
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
    const q=w.body.torso().rotation(); maxTilt=Math.max(maxTilt, Math.hypot(q.x,q.z));
    if(c[1]!<0.55){fell=true;break;}
  }
  w.body.com(c);
  console.log(label, ok?'start':'REJECT', fell?'FELL':'OK', 'minY',minY.toFixed(3),'tiltMax',maxTilt.toFixed(2),'end',[...c].map(v=>+v.toFixed(3)));
}
run('empty',null,'r',0);
run('knife','knife','r',1.2);
run('bombL6','bomb','l',6);
run('bombR6','bomb','r',6);
