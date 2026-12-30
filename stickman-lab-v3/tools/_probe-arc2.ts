import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
function run(label: string, kind: 'knife'|'bomb'|null, hand: 'l'|'r', stopAt: number) {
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
  const ok = ctl.startWalk('l', true, { targetSpeed:0.16, stage2:true, app:true, turn:{ mode:'arc', headingDelta: 2*Math.PI } as any });
  maintain();
  const c = new Float64Array(3); let fell=false; let stopped=false; let minY=9; let maxSteps=0; let lastLog=-99;
  const yaw = () => { const q=w.body.torso().rotation(); return Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x)); };
  const y0=yaw(); let yawTot=0; let lastYaw=y0;
  for(let i=0;i<Math.round((stopAt+4)/w.dt);i++){
    if (stopAt>=0 && !stopped && i===Math.round(stopAt/w.dt)) { ctl.stopWalk(); stopped=true; }
    w.advance(1); maintain(); w.body.com(c); minY=Math.min(minY,c[1]!);
    const st=(globalThis as any).__SQC_WALK_STATE; maxSteps=Math.max(maxSteps, st?.completedSteps??0);
    const yy=yaw(); let dy=yy-lastYaw; while(dy>Math.PI)dy-=2*Math.PI; while(dy<-Math.PI)dy+=2*Math.PI; yawTot+=dy; lastYaw=yy;
    if (w.clock-lastLog>2) { lastLog=w.clock; console.log(label,'t',w.clock.toFixed(1),'phase',st?.phase,'steps',st?.completedSteps,'yawTot',yawTot.toFixed(2),'comY',c[1]!.toFixed(2),'cmd',(globalThis as any).__SQC_CMD_PD?.cmd); }
    if(c[1]!<0.55){fell=true;break;}
    if (stopped && i>Math.round(stopAt/w.dt)+50 && (globalThis as any).__SQC_CMD_PD?.cmd==='stand') break;
  }
  w.body.com(c);
  console.log('RESULT',label,'stop',stopAt, fell?'FELL':'OK', 'minY',minY.toFixed(3),'steps',maxSteps,'yawTot',yawTot.toFixed(2),'cmd',(globalThis as any).__SQC_CMD_PD?.cmd,'simT',w.clock.toFixed(1));
}
run('empty nostop','none' as any,'r',-1);
run('bombL nostop','bomb','l',-1);
