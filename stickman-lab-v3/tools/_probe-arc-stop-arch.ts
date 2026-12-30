import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
const kind='bomb', hand='l' as const;
const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
const maintain = () => {
  const walking = ctl.walkActive || ctl.singleLegActive;
  applyHandPose(ctl.manual, kind, hand, hand, 'hold');
  if (!walking) applyHandPose(ctl.manual, kind, hand, hand==='l'?'r':'l', 'guard');
  const a = propAnchor(w, kind, hand); w.heldLoad = { mass:6, x:a[0], y:a[1], z:a[2], kind, hand };
};
for(let i=0;i<Math.round(0.6/w.dt);i++){ maintain(); w.advance(1); }
ctl.startWalk('r', true, { targetSpeed:0.16, stage2:true, app:true, turn:{ mode:'arc', headingDelta:2*Math.PI } as any }); maintain();
const c=new Float64Array(3); let stopped=false; const stopStep=Math.round(4/w.dt); let last=-99;
for(let i=0;i<Math.round(12/w.dt);i++){
  if(i===stopStep){ ctl.stopWalk(); stopped=true; console.log('STOP at',w.clock.toFixed(2)); }
  w.advance(1); maintain(); w.body.com(c);
  const g=globalThis as any; const ws=g.__SQC_WALK_STATE||{}; const tr=g.__SQC_FAST_TURN; const tc=g.__SQC_TURN_CYCLE;
  if(stopped && w.clock-last>0.4){ last=w.clock; console.log('t',w.clock.toFixed(2),'cmd',g.__SQC_CMD_PD?.cmd,'phase',ws.phase,'psi',tr?.psi,'mode',tr?.mode,'cycle',tc?`${tc.phase}/${tc.cycles}`:'-','com',[...c].map(v=>+v.toFixed(2)),'yaw',Math.atan2(2*(w.body.torso().rotation().w*w.body.torso().rotation().y+w.body.torso().rotation().x*w.body.torso().rotation().z),1-2*(w.body.torso().rotation().y**2+w.body.torso().rotation().x**2)).toFixed(2)); }
  if(c[1]!<0.55){ console.log('FELL',w.clock.toFixed(2),g.__SQC_CMD_PD?.cmd,ws.phase); break; }
}
