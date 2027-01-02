import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {parseProject,resolve} from '../src/vfx/presets.ts'
import {planBudget} from '../src/vfx/budget.ts'
import {forms} from '../src/vfx/runtime/forms.ts'
import {packZip,fnv1a32} from '../src/assetBundle/zipStore.ts'

// V1 remains available for old packages. This script deliberately rejects unsupported
// assets before writing anything, so editor upgrades cannot silently change the game.
const studio=path.resolve(import.meta.dirname,'..')
const game=path.resolve(studio,'../全新的游戏')
const runtimeAbi=7
const out=path.join(game,'src/fx/studio-v'+runtimeAbi)
const preview=process.argv.includes('--preview')
const files=['presets.ts','budget.ts','ftxStyle.ts','preview/BatchBuffers.ts','preview/studioShader.ts','preview/studioWarp.ts',
  'runtime/forms.ts','runtime/formsGlsl.ts','runtime/fractal.ts','runtime/eclipse.ts',
  'runtime/beam.ts','runtime/beamGlsl.ts','runtime/cloudMaterialGlsl.ts','runtime/dawnBurst.ts','runtime/ftxGlsl.ts','runtime/magic.ts',
  'runtime/particleRandom.ts','runtime/smokeGlsl.ts','runtime/sparkGlsl.ts','runtime/uvWarp.ts','runtime/volumeFire.ts','runtime/warpModes.ts']
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const source=path.join(studio,'src/vfx')
const snapshot=files.map(file=>[file,fs.readFileSync(path.join(source,file),'utf8')
  .replace(/\r\n/g,'\n').replace(/(from\s+['"][^'"]+)\.ts(['"])/g,'$1$2')])
const coreHash=sha(JSON.stringify(snapshot))
const lockPath=path.join(out,'abi-lock.json')
const existing=fs.existsSync(lockPath)?JSON.parse(fs.readFileSync(lockPath,'utf8')):null
if(existing&&!existing.preview&&(existing.runtimeAbi!==runtimeAbi||existing.coreHash!==coreHash))
  throw new Error('VFX runtime ABI '+runtimeAbi+' snapshot differs. Review the change and release a new ABI.')
const store=path.join(studio,'vfx-store')
const {unitIds,...rest}=JSON.parse(fs.readFileSync(path.join(store,'project.json'),'utf8'))
const project=parseProject(JSON.stringify({...rest,units:unitIds.map(id=>JSON.parse(fs.readFileSync(path.join(store,'units',id+'.json'),'utf8')))}))
const materials={textureBytes:()=>null,stencilCost:()=>null}
const permitted=new Set(['ribbon','ring','spark','smoke','decal','flame','volume-flame','beam-emitter','beam-core','beam-flow','beam-impact','magic-core','magic-trail','dawn-burst','eclipse',...forms])
const groups=project.groups.map(g=>{
  const rows=g.tracks.map(t=>resolve(project,t)).filter(r=>!r.muted)
  for(const r of rows)if(!permitted.has(r.kind)||r.look.texture||r.look.stencil)throw new Error('Unsupported runtime ABI '+runtimeAbi+' track: '+g.name+'/'+r.kind+'; FTX/stencil/outline need a newer adapter.')
  for(const lite of [true,false]) {
    const plan=planBudget(rows,lite,materials)
    if(plan.skipped.length)throw new Error('Budget rejected '+g.id+' '+JSON.stringify(plan.skipped.map(s=>s.reason)))
  }
  return {id:g.id,name:g.name,tracks:g.tracks}
})
const payload={version:1,units:project.units.map(({group,...unit})=>unit),groups}
parseProject(JSON.stringify(payload))
const revision=sha(JSON.stringify(payload))
const manifest={type:'studio-vfx',formatVersion:1,runtimeAbi,coreHash,revision,projectChecksum:fnv1a32(new TextEncoder().encode(JSON.stringify(payload))),requiredFeatures:['procedural-groups','shared-cloud','instanced-particles','volume-fire','dawn-burst','field-forms','shared-cloud-grain','field-ring','field-volume','eclipse'],groupIds:groups.map(g=>g.id)}
const packageData={manifest,project:payload}
const packageText=JSON.stringify(packageData,null,2)+'\n'
const zip=packZip([{path:'manifest.json',data:new TextEncoder().encode(JSON.stringify(manifest,null,2))},
  {path:'project.json',data:new TextEncoder().encode(JSON.stringify(payload,null,2))}])
if(!existing||existing.preview){
  for(const [file,data] of snapshot){const dest=path.join(out,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,data)}
  fs.writeFileSync(lockPath,JSON.stringify({runtimeAbi,coreHash,...(preview?{preview:true}:{})},null,2)+'\n')
  fs.writeFileSync(path.join(out,'README.md'),'Generated immutable SDK snapshot, ABI '+runtimeAbi+'. Source of truth: editor src/vfx; update by reviewing a new runtime ABI, not editing this directory.\n')
}
fs.writeFileSync(path.join(out,'catalog.json'),packageText)
if(preview){console.log('Preview only, no release package written');process.exit(0)}
const releaseDir=path.join(studio,'vfx-store/releases')
fs.mkdirSync(releaseDir,{recursive:true})
fs.writeFileSync(path.join(releaseDir,'studio-v'+runtimeAbi+'-'+revision.slice(0,12)+'.vfx.zip'),zip)
console.log('Released ABI',runtimeAbi,groups.length,'groups,',project.units.length,'units,',revision.slice(0,12),zip.byteLength,'bytes')
