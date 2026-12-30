import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, adopt, holdPose, guardPose, applyArmPose, palmPoint, propAnchor } from '../src/core/combat/handPoses';
type Mode = 'empty'|'knife'|'knife-noload'|'knife-reducedkp'|'bomb0';
function run(mode: Mode, log=false) {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const kind = mode === 'empty' ? null : mode.startsWith('knife') ? 'knife' : 'bomb';
  if (kind) {
    const rt = new SummonRuntime(w, ctl, { kind, hand: 'r' }); rt.start();
    for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
    for (let i=0;i<40;i++) {
      for (const s of ['l','r'] as const) applyHandPose(ctl.manual, kind, 'r', s, kind==='knife'||s==='r'?'hold':'guard');
      w.advance(1);
    }
  } else for (let i=0;i<100;i++) w.advance(1);
  const maintain = () => {
    if (!kind) return;
    for (const s of ['l','r'] as const) {
      if (mode==='knife-reducedkp') {
        const p = kind==='knife'||s==='r' ? holdPose(s, kind) : guardPose(s);
        const m = ctl.manual as unknown as { setAngle(j:string,a:number,r:number,kp?:number,kd?:number):void };
        m.setAngle('shoulder_'+s,0,p.shoulder0,80,14);m.setAngle('shoulder_'+s,1,p.shoulder1,80,14);m.setAngle('shoulder_'+s,2,p.shoulder2,80,14);
        m.setAngle('elbow_'+s,0,p.elbow0,60,10);m.setAngle('elbow_'+s,1,p.elbow1,60,10);m.setAngle('elbow_'+s,1,p.elbow1,60,10);m.setAngle('elbow_'+s,2,p.elbow2,60,10);
        m.setAngle('wrist_'+s,0,p.wrist0,40,6);m.setAngle('wrist_'+s,1,p.wrist1,40,6);m.setAngle('wrist_'+s,2,p.wrist2,40,6);
      } else applyHandPose(ctl.manual, kind, 'r', s, kind==='knife'||s==='r'?'hold':'guard');
    }
    if (mode === 'knife-noload') { w.heldLoad = null; return; }
    const a = propAnchor(w, kind, 'r');
    w.heldLoad = mode === 'bomb0' ? { mass: 0, x:a[0], y:a[1], z:a[2] } : { mass: 1.2, x:a[0], y:a[1], z:a[2] };
  };
  maintain();
  const okStart = ctl.startStandTurn({ hipYaw: 40*Math.PI/180, duration: 2.0, ankleYawShare: 0.15, ankleRollComp: 0.5 });
  maintain();
  console.log('==',mode,'started',okStart,'claims',ctl.manual.hasAngle(w.body.dofByName('shoulder_r',0)));
  const c = new Float64Array(3);
  let fell=false;
  for(let i=0;i<Math.round(4.0/w.dt);i++){
    w.advance(1); maintain();
    if (i%40===0 || (i%10===0 && w.clock<1.5)) { w.body.com(c); if (log) console.log(' t',w.clock.toFixed(2),'com',[+c[0].toFixed(3),+c[1].toFixed(3),+c[2].toFixed(3)],'claimed',ctl.manual.hasAngle(w.body.dofByName('shoulder_r',0))?1:0); }
    w.body.com(c); if(c[1]!<0.55){fell=true;break;}
  }
  w.body.com(c);
  console.log(' ',fell?'FELL':'OK', [...c].map(v=>+v.toFixed(3)));
}
for (const m of ['empty','knife','knife-noload','knife-reducedkp','bomb0'] as const) run(m, m==='knife');
