import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, palmPoint, propAnchor } from '../src/core/combat/handPoses';
import { resetStandRighting } from '../src/core/standServo/standRighting';
function run(mode: 'empty'|'knife'|'knife-noRight') {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const kind = mode==='empty'?null:'knife';
  if (kind) {
    const rt = new SummonRuntime(w, ctl, { kind:'knife', hand:'r' }); rt.start();
    for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
    for (let i=0;i<40;i++) {
      for (const s of ['l','r'] as const) applyHandPose(ctl.manual, 'knife', 'r', s, 'hold');
      w.advance(1);
    }
  } else for (let i=0;i<100;i++) w.advance(1);
  const maintain = () => {
    if (!kind) return;
    for (const s of ['l','r'] as const) applyHandPose(ctl.manual, 'knife', 'r', s, 'hold');
    const a = propAnchor(w, 'knife', 'r');
    w.heldLoad = { mass: 1.2, x:a[0], y:a[1], z:a[2] };
  };
  maintain();
  if (mode==='knife-noRight') resetStandRighting(w);
  ctl.startStandTurn({ hipYaw: 40*Math.PI/180, duration: 2.0, ankleYawShare: 0.15, ankleRollComp: 0.5 });
  maintain();
  console.log('==',mode);
  const c = new Float64Array(3);
  for(let i=0;i<Math.round(4/w.dt);i++){
    w.advance(1); maintain();
    if (i%50===0 || i===Math.round(1.5/w.dt)) {
      w.body.com(c);
      const g=globalThis as Record<string, any>;
      const sr=g.__SQC_STAND_RIGHTING;
      const s1=g.__SQC_STAND_STAGE1;
      const s2=g.__SQC_STAND_STAGE2;
      console.log('t',w.clock.toFixed(2),'com',[+c[0].toFixed(3),+c[1].toFixed(3),+c[2].toFixed(3)],'right',sr?{a:sr.active,b:sr.blend,d:sr.danger,err:sr.err?.centerX,hip:sr.corr?.hip}:null,'s1',s1?{sup:s1.support,copX:s1.copX,copZ:s1.copZ,fx:s1.fzL,fz:s1.fzR}:null);
    }
    w.body.com(c); if(c[1]!<0.55){console.log('fell at',w.clock.toFixed(2));break;}
  }
}
run('empty');
run('knife');
run('knife-noRight');
