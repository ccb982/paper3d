import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(label: string, kind: 'knife'|'bomb'|null, hand:'l'|'r', action: 'walkapp'|'turnInL'|'turnArcR') {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  if (kind) {
    const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
    for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  }
  const maintain = () => {
    if (!kind) return;
    for (const s of ['l','r'] as const) applyHandPose(ctl.manual, kind, hand, s, kind==='knife'||s===hand?'hold':'guard');
    const a = propAnchor(w, kind, hand); w.heldLoad = { mass: kind==='knife'?1.2:6, x:a[0], y:a[1], z:a[2] };
  };
  for(let i=0;i<Math.round((kind?0.6:1.2)/w.dt);i++){ maintain(); w.advance(1); }
  if (action==='walkapp') ctl.startWalk('r', true, { targetSpeed:0.20, stage2:true, app:true, maxSteps:20 });
  else {
    const ccw = action==='turnInL';
    ctl.startWalk(ccw?'r':'l', true, { targetSpeed: action==='turnInL'?0:0.16, stage2:true, app:true, turn: action==='turnInL' ? { mode:'in-place', headingDelta:-2*Math.PI } as any : { mode:'arc', headingDelta:2*Math.PI } as any });
  }
  maintain();
  const c = new Float64Array(3); let fell=false; let minY=9; let stopped=false; let stand=false; let maxSteps=0; let yaw0=0;
  const yaw=()=>{const q=w.body.torso().rotation();return Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x));};
  yaw0=yaw();
  const stopStep=Math.round(4.0/w.dt);
  for(let i=0;i<Math.round(14/w.dt);i++){
    if(i===stopStep){ ctl.stopWalk(); stopped=true; }
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!); maxSteps=Math.max(maxSteps,(globalThis as any).__SQC_WALK_STATE?.completedSteps??0);
    if(c[1]!<0.55){fell=true;break;}
    if(stopped && i>stopStep+100 && (globalThis as any).__SQC_CMD_PD?.cmd==='stand'){stand=true;break;}
  }
  w.body.com(c);
  console.log(label,action,fell?'FELL':'OK','minY',minY.toFixed(2),'stand',stand,'steps',maxSteps,'yawΔ',(yaw()-yaw0).toFixed(2),'cmd',(globalThis as any).__SQC_CMD_PD?.cmd,'t',w.clock.toFixed(1));
}
run('empty','none' as any,'r','walkapp');
run('knife','knife','r','walkapp');
run('bombL','bomb','l','walkapp');
run('bombR','bomb','r','walkapp');
run('knife','knife','r','turnInL');
run('bombL','bomb','l','turnArcR');
