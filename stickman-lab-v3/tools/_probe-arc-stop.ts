import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
type Variant = 'align'|'noalign'|'cancel';
function run(label: string, kind: 'knife'|'bomb'|null, hand: 'l'|'r', variant: Variant) {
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
  ctl.startWalk('l', true, { targetSpeed:0.16, stage2:true, app:true, turn:{ mode:'arc', headingDelta: 2*Math.PI } as any });
  maintain();
  const stopStep = Math.round(4.5/w.dt);
  const c = new Float64Array(3); let fell=false; let minY=9;
  for(let i=0;i<Math.round(14/w.dt);i++){
    if(i===stopStep){
      if(variant==='align') ctl.stopWalk();
      else if(variant==='noalign') (ctl as unknown as { walkCommand: { requestStop(o?: {align?: boolean}): void } }).walkCommand.requestStop({align:false});
      else ctl.cancelWalk();
    }
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
    if(c[1]!<0.55){fell=true;break;}
    if(i>stopStep+100 && (globalThis as any).__SQC_CMD_PD?.cmd==='stand') break;
  }
  w.body.com(c);
  const g=globalThis as any; const st=g.__SQC_WALK_STATE;
  console.log(label, variant, fell?'FELL':'OK', 'minY',minY.toFixed(3),'t',w.clock.toFixed(1),'cmd',g.__SQC_CMD_PD?.cmd,'phase',st?.phase,'steps',st?.completedSteps,'result',g.__SQC_WALK_RESULT?.reason);
}
run('knife', 'knife','r', 'cancel');
run('bombL', 'bomb','l', 'cancel');
