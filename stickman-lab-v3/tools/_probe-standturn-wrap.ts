import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, propAnchor } from '../src/core/combat/handPoses';
import { resetStandRighting } from '../src/core/standServo/standRighting';
function run(label: string, kind: 'knife'|'bomb', hand: 'l'|'r', mass: number, opts: { reset?: boolean; noLoad?: boolean; noHold?: boolean; dur?: number; hipYaw?: number }) {
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false; w.controller = ctl; w.reset();
  const rt = new SummonRuntime(w, ctl, { kind, hand }); rt.start();
  for (let i=0;i<10/w.dt && !rt.finished;i++) rt.step();
  const maintain = () => {
    if (opts.noHold) { ctl.manual.clear(); }
    else for (const s of ['l','r'] as const) applyHandPose(ctl.manual, kind, hand, s, kind==='knife'||s===hand?'hold':'guard');
    const a = propAnchor(w, kind, hand); w.heldLoad = opts.noLoad ? null : { mass, x:a[0], y:a[1], z:a[2] };
  };
  for(let i=0;i<40;i++){ maintain(); w.advance(1); }
  if (opts.reset) resetStandRighting(w);
  maintain();
  ctl.startStandTurn({ hipYaw: (opts.hipYaw??40)*Math.PI/180, duration: opts.dur??2.0, ankleYawShare: 0.15, ankleRollComp: 0.5 });
  maintain();
  if (opts.noHold) ctl.manual.clear();
  const c = new Float64Array(3); let fell=false; let minY=9;
  for(let i=0;i<Math.round(4.5/w.dt);i++){
    w.advance(1); maintain(); if (opts.noHold) ctl.manual.clear();
    w.body.com(c); minY=Math.min(minY,c[1]!); if(c[1]!<0.55){fell=true;break;}
  }
  w.body.com(c);
  const g=globalThis as any;
  console.log(label, fell?'FELL':'OK', 'minY',minY.toFixed(3),'end', [...c].map(v=>+v.toFixed(3)), 'right', g.__SQC_STAND_RIGHTING?{a:g.__SQC_STAND_RIGHTING.active,b:g.__SQC_STAND_RIGHTING.blend,d:g.__SQC_STAND_RIGHTING.danger}:null);
}
run('knife reset','knife','r',1.2,{reset:true});
run('bombL0 reset','bomb','l',0,{reset:true});
run('bombL1 reset','bomb','l',1,{reset:true});
run('bombL2 reset','bomb','l',2,{reset:true});
run('bombL3 reset','bomb','l',3,{reset:true});
run('bombL6 reset','bomb','l',6,{reset:true});
run('bombL6 noLoad reset','bomb','l',0,{reset:true,noLoad:true});
run('bombL6 noHold','bomb','l',6,{noHold:true});
run('bombL6 dur3','bomb','l',6,{reset:true,dur:3});
run('bombL6 hip20','bomb','l',6,{reset:true,hipYaw:20});
run('bombR6 reset','bomb','r',6,{reset:true});
