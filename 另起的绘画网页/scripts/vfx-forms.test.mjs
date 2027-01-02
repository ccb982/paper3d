import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {factory, parseProject, resolve, track, upgradeDemo} from '../src/vfx/presets.ts'
import {foldFieldVariants} from '../src/vfx/legacyField.ts'
import {FORM_ID,forms,isForm,isParticle} from '../src/vfx/runtime/forms.ts'
import {planBudget,particleCount} from '../src/vfx/budget.ts'
import {CLOUD_GRAIN_COORDS_GLSL} from '../src/vfx/runtime/fractal.ts'

const read=name=>fs.readFileSync(path.resolve(import.meta.dirname,'..',name),'utf8')
const json=name=>JSON.parse(read(name+'.json'))
const before=json('../全新的游戏/src/fx/studio-v2/catalog').project
const {unitIds,...meta}=json('vfx-store/project')
const active=parseProject(JSON.stringify({...meta,units:unitIds.map(id=>json('vfx-store/units/'+id))}))
const resources={textureBytes:()=>null,stencilCost:()=>null}
const refs=p=>p.groups.flatMap(g=>g.tracks.map(t=>resolve(p,t)))
// Compare the evaluated look and pose. The authored difference moves from unit into overrides.
const looks=p=>refs(p).map(({unit,overrides,...t})=>t)

test('旧版 46 个变体折回原单体，所有轨道的实际外观、时序和位置保持一致',()=>{
  const p=parseProject(JSON.stringify(before))
  const custom=structuredClone(p.units.find(u=>u.id==='field-claw'))
  custom.id='field-mine'
  p.units.push(custom)
  const claw=p.groups.flatMap(g=>g.tracks).find(t=>t.unit==='field-claw')
  claw.overrides={color:'#ff4488',width:0,count:5}
  const q=foldFieldVariants(p)
  assert.equal(p.units.length-q.units.length,46)
  assert.deepEqual(looks(q),looks(p))
  const folded=q.groups.flatMap(g=>g.tracks).find(t=>t.id===claw.id)
  assert.equal(folded.unit,'ribbon')
  assert.equal(folded.overrides.width,0)
  assert.ok(q.units.includes(custom))
  assert.equal(foldFieldVariants(q),q)
  assert.equal(upgradeDemo(q).units.filter(u=>isForm(u.kind)).length,10)
  const personal=p.units.find(u=>u.id==='field-nectar')
  personal.look.color='#ffeeff'
  assert.ok(foldFieldVariants(p).units.includes(personal))
  assert.deepEqual(looks(foldFieldVariants(p)),looks(p))
})

test('共享工程与发布包的单体和轨道一致，内置组合仅引用基础定义',()=>{
  const current=json('../全新的游戏/src/fx/studio-v7/catalog').project
  const builtin=new Set(factory().units.map(u=>u.id))
  assert.deepEqual(current.groups,active.groups)
  assert.deepEqual(current.units,active.units.map(({group,...u})=>u))
  const files=fs.readdirSync(path.resolve(import.meta.dirname,'../vfx-store/units')).filter(f=>f.endsWith('.json'))
  assert.deepEqual(files.sort(),unitIds.map(id=>id+'.json').sort())
  const field=current.groups.filter(g=>g.id.startsWith('field-'))
  for(const g of field){
    assert.ok(g.tracks.some(t=>isForm(t.unit)),g.id)
    for(const t of g.tracks)assert.ok(builtin.has(t.unit),g.id+' '+t.unit)
  }
  assert.equal(new Set(Object.values(FORM_ID)).size,forms.length)
  for(const f of forms){
    assert.ok(field.some(g=>g.tracks.some(t=>t.unit===f)),f)
    assert.equal(current.units.filter(u=>u.kind===f).length,1)
  }
  const oldDawn=before.groups.find(g=>g.id==='dawn-burst-demo')
  assert.deepEqual(current.groups.find(g=>g.id===oldDawn.id),oldDawn)
  assert.deepEqual(current.units.find(u=>u.id==='dawn-burst'),before.units.find(u=>u.id==='dawn-burst'))
  assert.equal(read('../全新的游戏/src/fx/studio-v7/runtime/dawnBurst.ts').replaceAll('\r',''),read('../全新的游戏/src/fx/studio-v2/runtime/dawnBurst.ts').replaceAll('\r',''))
})

test('分形杂色可局部关闭，继承不改原单体，非法强度拒绝导入，两档不增加绘制和纹理读取',()=>{
  const p=factory()
  for(const kind of forms){
    const row=resolve(p,track(kind))
    assert.ok(row.look.fractal>0)
    const off=resolve(p,track(kind,0,1,{overrides:{fractal:0,fractalScale:1}}))
    assert.equal(off.look.fractal,0)
    assert.equal(resolve(p,row).look.fractal,row.look.fractal)
    for(const lite of [true,false]){
      const plan=r=>planBudget([r],lite,resources)
      assert.deepEqual(plan(row).peak,plan(off).peak)
      assert.equal(plan(row).skipped.length,0)
      assert.equal(particleCount(row,lite)>1,isParticle(kind))
    }
  }
  for(const [kind,patch] of [['arc',{fractal:-.1}],['frost',{fractalScale:1.1}],['dawn-burst',{fractal:.1}]]){
    const invalid=factory()
    Object.assign(invalid.units.find(u=>u.kind===kind).look,patch)
    assert.throws(()=>parseProject(JSON.stringify(invalid)))
  }
  assert.doesNotMatch(CLOUD_GRAIN_COORDS_GLSL,/texture2D|texelFetch|sampler|gl_FragCoord|uClock|inkNoise|materialFbm/)
  const shader=read('src/vfx/preview/studioShader.ts')
  assert.doesNotMatch(shader,/materialFbm|inkNoise/)
  assert.match(shader,/float n=\(vStyle\.w>0\. \|\| cloudGrainEnabled\) \? density\(cuv\) : \.5;/)
  assert.match(shader,/if\(cloudGrainEnabled && uCloud\)/)
  for(const lite of [true,false]){
    const row=resolve(p,track('fault',0,1,{overrides:{cloud:0,fractal:.8}}))
    const off=resolve(p,track('fault',0,1,{overrides:{cloud:0,fractal:0}}))
    const existing=resolve(p,track('fault',0,1,{overrides:{cloud:.8,fractal:0}}))
    const budget=r=>planBudget([r],lite,resources).peak
    assert.equal(budget(row).reads,budget(existing).reads)
    assert.ok(budget(row).reads>budget(off).reads)
  }
})

test('据点光雾使用原环形单体的轨道覆盖，双档预算通过，原扩散环不变',()=>{
  const group=active.groups.find(g=>g.id==='support-zone');
  assert.equal(group.tracks.length,1);
  assert.equal(group.tracks[0].unit,'ring');
  const r=resolve(active,group.tracks[0]);
  assert.equal(r.look.ringMotion,'field-volume');
  assert.equal(r.look.fieldHeight,.26);
  assert.equal(active.units.find(u=>u.id==='ring').look.ringMotion,undefined);
  for(const lite of [true,false]){
    const plan=planBudget([r],lite,resources);
    assert.equal(plan.skipped.length,0);
    assert.equal(plan.peak.calls,1);
    assert.equal(plan.peak.triangles,lite?512:896);
  }
  const invalid=structuredClone(active);
  invalid.units.find(u=>u.id==='smoke').look.ringMotion='field';
  assert.throws(()=>parseProject(JSON.stringify(invalid)));
});
