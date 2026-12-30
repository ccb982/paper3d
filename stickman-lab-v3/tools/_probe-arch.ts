import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(label: string, kind: 'knife'|'bomb'|null, hand:'l'|'r', action:'walkapp'|'turnInL'|'turnArcR'|'standTurnL') {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  if (kind) {
    const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
    for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  }
  const maintain = () => {
    if (!kind) return;
    const walking = ctl.walkActive || ctl.singleLegActive;
    if (kind === 'knife') for (const s of ['l','r'] as const) applyHandPose(ctl.manual, kind, hand, s, 'hold');
    else {
      applyHandPose(ctl.manual, kind, hand, hand, 'hold');
      if (!walking) applyHandPose(ctl.manual, kind, hand, hand === 'l' ? 'r' : 'l', 'guard');
    }
    const a = propAnchor(w, kind, hand);
    w.heldLoad = { mass: kind==='knife'?1.2:6, x:a[0], y:a[1], z:a[2], kind, hand };
  };
  for(let i=0;i<Math.round((kind?0.6:1.2)/w.dt);i++){ maintain(); w.advance(1); }
  if (action === 'walkapp') ctl.startWalk('r', true, { targetSpeed:0.20, stage2:true, app:true, maxSteps:20 });
  else if (action === 'turnInL') ctl.startWalk('r', true, { targetSpeed:0, stage2:true, app:true, turn:{ mode:'in-place', headingDelta:-2*Math.PI } as any });
  else if (action === 'turnArcR') ctl.startWalk('l', true, { targetSpeed:0.16, stage2:true, app:true, turn:{ mode:'arc', headingDelta:2*Math.PI } as any });
  else ctl.startStandTurn({ hipYaw: 40*Math.PI/180, duration:2.0, ankleYawShare:0.15, ankleRollComp:0.5 });
  maintain();
  const c=new Float64Array(3); let fell=false, minY=9, stand=false, stopped=false, maxSteps=0; const stopStep=Math.round(4/w.dt);
  const yaw=()=>{const q=w.body.torso().rotation();return Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x));}; const y0=yaw();
  for(let i=0;i<Math.round((action==='standTurnL'?4:14)/w.dt);i++){
    if(action!=='standTurnL' && i===stopStep){ ctl.stopWalk(); stopped=true; }
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!); maxSteps=Math.max(maxSteps,(globalThis as any).__SQC_WALK_STATE?.completedSteps??0);
    if(c[1]!<0.55){fell=true;break;}
    if(stopped && i>stopStep+100 && (globalThis as any).__SQC_CMD_PD?.cmd==='stand'){stand=true;break;}
    if(action==='standTurnL' && i>Math.round(3.5/w.dt)) break;
  }
  w.body.com(c); const st=(globalThis as any).__SQC_WALK_STATE||{};
  console.log(label,action,fell?'FELL':'OK','minY',minY.toFixed(2),'stand',stand,'steps',maxSteps,'phase',st.phase,'yawΔ',(yaw()-y0).toFixed(2),'cmd',(globalThis as any).__SQC_CMD_PD?.cmd,'t',w.clock.toFixed(1));
}
for (const [lbl,kind,hand] of [['empty',null,'r'],['knife','knife','r'],['bombL','bomb','l'],['bombR','bomb','r']] as const) run(lbl, kind as any, hand as any, 'walkapp');
