import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { ReassembleRuntime } from '../src/core/reassembleRuntime';
import { WEB_DEFAULTS } from '../src/core/webDefaults';
for (const [k,v] of Object.entries(WEB_DEFAULTS)) process.env[k] ??= v;
const w=new World(); const ctl=new ControlModule(w,{postureTone:8}); ctl.actions.idleEnabled=false; w.controller=ctl; w.reset();
const feet=()=>['l','r'].map(s=>{const b=w.bodies[w.body.indexByKey.get('foot_'+s)]!;const p=b.translation(),q=b.rotation();return {s,x:+p.x.toFixed(3),y:+p.y.toFixed(3),z:+p.z.toFixed(3),yaw:+Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.x*q.x)).toFixed(2)};});
console.log('HOME',JSON.stringify(feet()));
const rt=new ReassembleRuntime(w,ctl,{targetX:0.04,targetZ:0.05}); rt.start(); let last='';
for(let i=0;i<Math.round(8/w.dt)&&!rt.finished;i++){
  rt.step();
  if(rt.phase!==last){last=rt.phase; const g=globalThis as any; const c=new Float64Array(3); w.body.com(c); console.log('PHASE',rt.phase,'t',w.clock.toFixed(2),'com',[...c].map(v=>+v.toFixed(2)),'feet',JSON.stringify(feet()),'lat',JSON.stringify(g.__SQC_SQD_LAT??null));}
}
console.log('DONE',rt.finished,rt.phase,'cmd',(globalThis as any).__SQC_CMD_PD?.cmd,'feet',JSON.stringify(feet()));
const c=new Float64Array(3); w.body.com(c); console.log('FINALCOM',[...c].map(v=>+v.toFixed(3)),'sva',(globalThis as any).__SQC_STAND_V2_ACTIVE);
for(let i=0;i<Math.round(1/w.dt);i++){ w.advance(1); }
const g=globalThis as any; w.body.com(c); console.log('POST',['l','r'].map(s=>{const b=w.bodies[w.body.indexByKey.get('foot_'+s)]!;const p=b.translation();return {s,x:+p.x.toFixed(3),z:+p.z.toFixed(3),fz:Math.round(w.body.footNormalForce(s as 'l'|'r',w.dt))};}),'cmd',g.__SQC_CMD_PD?.cmd,'com',[...c].map(v=>+v.toFixed(3)),'sva',g.__SQC_STAND_V2_ACTIVE);
