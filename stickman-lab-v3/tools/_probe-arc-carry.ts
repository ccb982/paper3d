import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(label: string, kind: 'knife'|'bomb'|null, hand: 'l'|'r', stopAt: number, dir: 'ccw'|'cw') {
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
  const headingDelta = dir==='ccw' ? -2*Math.PI : 2*Math.PI;
  const stance = dir==='ccw' ? 'r' : 'l';
  const ok = ctl.startWalk(stance, true, { targetSpeed:0.16, stage2:true, app:true, turn:{ mode:'arc', headingDelta } as any });
  maintain();
  const c = new Float64Array(3); let fell=false; let stopped=false; let minY=9; let maxSteps=0;
  const yaw = () => { const q=w.body.torso().rotation(); return Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x)); };
  let y0=yaw();
  const total = Math.round((stopAt+10)/w.dt);
  for(let i=0;i<total;i++){
    if (!stopped && i===Math.round(stopAt/w.dt)) { ctl.stopWalk(); stopped=true; }
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
    const st=(globalThis as any).__SQC_WALK_STATE;
    maxSteps=Math.max(maxSteps, st?.completedSteps??0);
    if(c[1]!<0.55){fell=true;break;}
    if (stopped && i>Math.round(stopAt/w.dt)+100 && (globalThis as any).__SQC_CMD_PD?.cmd==='stand') break;
  }
  w.body.com(c);
  console.log(label, 'start', ok, fell?'FELL':'OK', 'minY',minY.toFixed(3),'steps',maxSteps,'cmd',(globalThis as any).__SQC_CMD_PD?.cmd, 'yawΔ',(yaw()-y0).toFixed(2),'simT',w.clock.toFixed(1),'end',[...c].map(v=>+v.toFixed(2)));
}
run('empty cw','none' as any,'r',4,'cw');
run('knife cw','knife' as any,'r',4,'cw');
run('bombL cw','bomb','l',4,'cw');
