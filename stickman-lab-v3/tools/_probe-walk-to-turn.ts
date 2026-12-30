import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(label: string, kind: 'knife'|'bomb'|null, hand:'l'|'r') {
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
  ctl.startWalk('r', true, { targetSpeed:0.20, stage2:true, app:true, maxSteps:20 }); maintain();
  for(let i=0;i<Math.round(4/w.dt);i++){ w.advance(1); maintain(); }
  ctl.stopWalk();
  let stand=false;
  for(let i=0;i<Math.round(10/w.dt);i++){ w.advance(1); maintain(); const cmd=(globalThis as any).__SQC_CMD_PD?.cmd; if(cmd==='stand'&&i>100){stand=true;break;} }
  for(let i=0;i<60;i++){ w.advance(1); maintain(); }
  const c=new Float64Array(3); w.body.com(c);
  const stBefore={...((globalThis as any).__SQC_STAGE0?.feet?.map((f:any)=>({c:f.contact,x:+f.footX.toFixed(2),z:+f.footZ.toFixed(2),tilt:+(f.footTilt*57.3).toFixed(1)})))};
  const ok=ctl.startWalk('r', true, { targetSpeed:0, stage2:true, app:true, turn:{ mode:'in-place', headingDelta:-2*Math.PI } as any }); maintain();
  let maxSteps=0, phase=''; let fell=false; const yaw=()=>{const q=w.body.torso().rotation();return Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x));}; const y0=yaw();
  for(let i=0;i<Math.round(8/w.dt);i++){ w.advance(1); maintain(); w.body.com(c); const ws=(globalThis as any).__SQC_WALK_STATE||{}; phase=ws.phase; maxSteps=Math.max(maxSteps,ws.completedSteps??0); if(c[1]!<0.55){fell=true;break;} }
  console.log(label,'stopStand',stand,'startTurn',ok,'feet',JSON.stringify(stBefore),'after: phase',phase,'steps',maxSteps,'fall',fell,'yawΔ',(yaw()-y0).toFixed(2),'com',[...c].map(v=>+v.toFixed(2)),'cmd',(globalThis as any).__SQC_CMD_PD?.cmd);
}
run('empty','none' as any,'r');
run('knife','knife','r');
