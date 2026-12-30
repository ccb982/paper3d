import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(label: string, kind: 'knife'|'bomb', hand:'l'|'r') {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
  for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  const maintain = () => {
    if (kind === 'knife') for (const s of ['l','r'] as const) applyHandPose(ctl.manual, kind, hand, s, 'hold');
    else { applyHandPose(ctl.manual, kind, hand, hand, 'hold'); applyHandPose(ctl.manual, kind, hand, hand==='l'?'r':'l', 'guard'); }
    const a = propAnchor(w, kind, hand); w.heldLoad = { mass: kind==='knife'?1.2:6, x:a[0], y:a[1], z:a[2], kind, hand };
  };
  for(let i=0;i<Math.round(0.4/w.dt);i++){ maintain(); w.advance(1); }
  maintain(); ctl.startStandTurn({ hipYaw: 40*Math.PI/180, duration:2.0, ankleYawShare:0.15, ankleRollComp:0.5 }); maintain();
  const c=new Float64Array(3); let fell=false,minY=9;
  for(let i=0;i<Math.round(4/w.dt);i++){ w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!); if(c[1]!<0.55){fell=true;break;} }
  const yaw=()=>{const q=w.body.torso().rotation();return Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x));};
  w.body.com(c); console.log(label,fell?'FELL':'OK','minY',minY.toFixed(2),'com',[...c].map(v=>+v.toFixed(2)),'yaw',yaw().toFixed(2));
}
run('knife','knife','r');
run('bombL','bomb','l');
run('bombR','bomb','r');
