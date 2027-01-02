// Versioned data catalog. Never accepts a newer renderer ABI or silently drops tracks.
import catalog from '../../studio-v7/catalog.json';
import lock from '../../studio-v7/abi-lock.json';
import curtainLegacyLock from '../../studio-v6/abi-lock.json';
import volumeLegacyLock from '../../studio-v5/abi-lock.json';
import fieldLegacyLock from '../../studio-v4/abi-lock.json';
import grainLegacyLock from '../../studio-v3/abi-lock.json';
import dawnLock from '../../studio-v2/abi-lock.json';
import legacyLock from '../../studio-v1/abi-lock.json';
import {forms,isForm} from '../../studio-v7/runtime/forms';
import { parseProject, resolve, type Resolved } from '../../studio-v7/presets';
import { planBudget, activeAt, type Plan, type Cost } from '../../studio-v7/budget';
import { readZip,fnv1a32 } from '../../../vendor/player/core/bundle';
import {groupRadius} from './visibility';

export type StudioGroup = { id:string; name:string; rows:Resolved[]; duration:number; radius:number; mobile:Plan; full:Plan };
export const STUDIO_FEATURES = ['procedural-groups','shared-cloud','instanced-particles','volume-fire','dawn-burst','field-forms','material-fbm','shared-cloud-grain','field-ring','field-volume','eclipse'] as const;
const supportedKinds = new Set(['ribbon','ring','spark','smoke','decal','flame','volume-flame','beam-emitter','beam-core','beam-flow','beam-impact','magic-core','magic-trail','dawn-burst','eclipse',...forms]);
const resources={textureBytes:()=>null,stencilCost:()=>null};
type ScheduledPlan=Plan&{fxSchedule?:{at:number;cost:Cost}[]};
function compileSchedule(plan:Plan,rows:Resolved[]){
  const starts=Array.from(new Set([0,...rows.flatMap(r=>[Math.fround(r.start),Math.fround(r.start+r.life)])])).sort((a,b)=>a-b);
  (plan as ScheduledPlan).fxSchedule=starts.map(at=>{
    const active=rows.filter(r=>activeAt(r,at));
    const cost=planBudget(active,plan.lite,resources).peak;
    cost.calls=plan.batches.filter(batch=>batch.some(r=>activeAt(r,at))).length;
    return {at,cost};
  });
}
export function studioFrameCost(plan:Plan,time:number){
  const schedule=(plan as ScheduledPlan).fxSchedule;
  if(!schedule)return plan.peak;
  const t=Math.fround(time);let cost=schedule[0].cost;
  for(const entry of schedule){if(entry.at>t)break;cost=entry.cost;}
  return cost;
}
export function readStudioCatalog(input:unknown):Map<string,StudioGroup> {
  const p=input as typeof catalog;
  const abi=[legacyLock,dawnLock,grainLegacyLock,fieldLegacyLock,volumeLegacyLock,curtainLegacyLock,lock].find(a=>a.runtimeAbi===p?.manifest?.runtimeAbi);
  if(!p?.manifest || p.manifest.type!=='studio-vfx' || p.manifest.formatVersion!==1
      || !abi || p.manifest.coreHash!==abi.coreHash
      || !Array.isArray(p.manifest.requiredFeatures)
      || (abi===legacyLock&&p.manifest.requiredFeatures.includes('dawn-burst'))
      || (abi.runtimeAbi<3&&p.manifest.requiredFeatures.some(f=>f==='field-forms'||f==='material-fbm'||f==='shared-cloud-grain'))
      || (abi.runtimeAbi<4&&p.manifest.requiredFeatures.includes('shared-cloud-grain'))
      || (abi.runtimeAbi>=4&&p.manifest.requiredFeatures.includes('material-fbm'))
      || (abi.runtimeAbi<5&&p.manifest.requiredFeatures.includes('field-ring'))
      || (abi.runtimeAbi<6&&p.manifest.requiredFeatures.includes('field-volume'))
      || (abi.runtimeAbi<7&&p.manifest.requiredFeatures.includes('eclipse'))
      || p.manifest.requiredFeatures.some(f=>!(STUDIO_FEATURES as readonly string[]).includes(f)))
    throw new Error('[fx] incompatible studio package');
  if(!/^[a-f0-9]{64}$/.test(p.manifest.revision))throw new Error('[fx] invalid package revision');
  const project=parseProject(JSON.stringify(p.project));
  if(!p.manifest.requiredFeatures.includes('dawn-burst')&&project.units.some(u=>u.kind==='dawn-burst'))
    throw new Error('[fx] undeclared dawn-burst feature');
  if(!p.manifest.requiredFeatures.includes('field-forms')&&project.units.some(u=>isForm(u.kind)))
    throw new Error('[fx] undeclared field-forms feature');
  const hasField=(look:{ringMotion?:string})=>look.ringMotion==='field'||look.ringMotion==='field-volume';
  if(!p.manifest.requiredFeatures.includes('field-ring')&&(project.units.some(u=>hasField(u.look))||project.groups.some(g=>g.tracks.some(t=>hasField(t.overrides)))))
    throw new Error('[fx] undeclared field-ring feature');
  const hasVolume=(look:{ringMotion?:string;fieldHeight?:number})=>look.ringMotion==='field-volume'||look.fieldHeight!==undefined;
  if(!p.manifest.requiredFeatures.includes('field-volume')&&(project.units.some(u=>hasVolume(u.look))||project.groups.some(g=>g.tracks.some(t=>hasVolume(t.overrides)))))
    throw new Error('[fx] undeclared field-volume feature');
  if(!p.manifest.requiredFeatures.includes('eclipse')&&project.units.some(u=>u.kind==='eclipse'))
    throw new Error('[fx] undeclared eclipse feature');
  const grainFeature=abi.runtimeAbi>=4?'shared-cloud-grain':'material-fbm';
  if(!p.manifest.requiredFeatures.includes(grainFeature)){
    const hasGrain=(look:{fractal?:number;fractalScale?:number})=>look.fractal!==undefined||look.fractalScale!==undefined;
    if(project.units.some(u=>hasGrain(u.look))||project.groups.some(g=>g.tracks.some(t=>hasGrain(t.overrides))))
      throw new Error('[fx] undeclared '+grainFeature+' feature');
  }
  if(fnv1a32(new TextEncoder().encode(JSON.stringify(p.project)))!==p.manifest.projectChecksum)
    throw new Error('[fx] studio package checksum mismatch');
  if(JSON.stringify(project.groups.map(g=>g.id))!==JSON.stringify(p.manifest.groupIds))
    throw new Error('[fx] inconsistent studio group list');
  const result=new Map<string,StudioGroup>();
  for(const g of project.groups){
    const rows=g.tracks.map(t=>resolve(project,t)).filter(r=>!r.muted);
    if(rows.some(r=>!supportedKinds.has(r.kind)||r.look.texture||r.look.stencil))
      throw new Error('[fx] unsupported track in '+g.id);
    const mobile=planBudget(rows,true,resources), full=planBudget(rows,false,resources);
    if(mobile.skipped.length||full.skipped.length)throw new Error('[fx] budget overflow in '+g.id);
    compileSchedule(mobile,rows);compileSchedule(full,rows);
    result.set(g.id,{id:g.id,name:g.name,rows,duration:Math.max(0,...rows.map(r=>r.start+r.life)),radius:groupRadius(rows),mobile,full});
  }
  return result;
}
export function readStudioZip(input:ArrayBuffer|Uint8Array):unknown {
  if(input.byteLength<22||input.byteLength>2*1024*1024)throw new Error('[fx] invalid studio ZIP size');
  const bytes=input instanceof Uint8Array?input.slice().buffer:input;
  const entries=readZip(bytes);
  if(entries.size!==2||!entries.has('manifest.json')||!entries.has('project.json'))throw new Error('[fx] invalid studio ZIP members');
  const decode=(name:string)=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(entries.get(name)!));
  return {manifest:decode('manifest.json'),project:decode('project.json')};
}
export function packageSmokeLook(pack:unknown){
  const unit=parseProject(JSON.stringify((pack as typeof catalog).project)).units.find(u=>u.id==='smoke'&&u.kind==='smoke'&&!u.look.texture&&!u.look.stencil);
  return unit?.look;
}
export function builtinSmokeLook(){
  const look=packageSmokeLook(catalog);
  if(!look)throw new Error('[fx] package requires smoke unit');return look;
}
export function builtinStudioCatalog(){return readStudioCatalog(catalog);}
/** Game-only palette variant, preserving the installed package and shared shader ABI. */
export function spellFireVariant(source:StudioGroup):StudioGroup {
  const rows=source.rows.filter(r=>r.kind==='volume-flame'||r.kind==='spark').map(r=>({
    ...r,look:{...r.look,...(r.kind==='volume-flame'?{color:'#db3c33',opacity:.69,power:.65,cloud:.72,width:.92}:{color:'#ffbd80',count:12,opacity:.55})},
  }));
  const mobile=planBudget(rows,true,resources),full=planBudget(rows,false,resources);
  if(!rows.some(r=>r.kind==='volume-flame')||mobile.skipped.length||full.skipped.length)throw new Error('[fx] spell fire budget');
  compileSchedule(mobile,rows);compileSchedule(full,rows);
  return {id:'ifrit-spell-flame',name:'小火龙的残焰',rows,duration:source.duration,radius:groupRadius(rows),mobile,full};
}

export function prepareBuiltinStudio(){const groups=builtinStudioCatalog();return {groups,spell:spellFireVariant(groups.get('volume-fire-demo')!),smoke:builtinSmokeLook()};}
export type PreparedStudio=ReturnType<typeof prepareBuiltinStudio>;
