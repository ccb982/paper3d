import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, palmPoint, propAnchor } from '../src/core/combat/handPoses';
import { WEB_DEFAULTS } from '../src/core/webDefaults';
for (const [k,v] of Object.entries(WEB_DEFAULTS)) process.env[k] ??= v;
function run(kind:'knife'|'bomb', hand:'l'|'r'){
 const w=new World(); const ctl=new ControlModule(w,{postureTone:8}); ctl.actions.idleEnabled=false; w.controller=ctl; w.reset();
 const rt=new SummonRuntime(w,ctl,{kind,hand}); rt.start(); for(let i=0;i<10/w.dt&&!rt.finished;i++) rt.step();
 const maintain=()=>{ if(kind==='knife') for(const s of ['l','r'] as const) applyHandPose(ctl.manual,kind,hand,s,'hold'); else {applyHandPose(ctl.manual,kind,hand,hand,'hold'); applyHandPose(ctl.manual,kind,hand,hand==='l'?'r':'l','guard');} const a=propAnchor(w,kind,hand); w.heldLoad={mass:kind==='knife'?1.2:6,x:a[0],y:a[1],z:a[2],kind,hand}; };
 for(let i=0;i<Math.round(1.0/w.dt);i++){maintain(); w.advance(1);}
 const c=new Float64Array(3); w.body.com(c); const tp=w.body.torso().translation(); const a=propAnchor(w,kind,hand); const l=palmPoint(w,'l'), r=palmPoint(w,'r');
 const fj=(p:number[])=>p.map((v,i)=>+(v-[tp.x,tp.y,tp.z][i]!).toFixed(3));
 console.log(kind,hand,'torso',[tp.x,tp.y,tp.z].map(v=>+v.toFixed(2)),'com',[...c].map(v=>+v.toFixed(2)),'anchorRelTorso',fj(a),'pLrel',fj(l),'pRrel',fj(r));
}
run('knife','r'); run('bomb','l'); run('bomb','r');
