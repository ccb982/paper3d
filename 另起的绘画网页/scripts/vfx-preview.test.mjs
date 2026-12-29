// 使用真实的 Three 几何、材质和工作台控制器，替换需要 GPU 的 WebGLRenderer。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { factory, resolve, track } from '../src/vfx/presets.ts'
import { planBudget } from '../src/vfx/budget.ts'

const require=createRequire(import.meta.url)
const three=require('three')
const compiled=buildSync({
  stdin:{ contents:`
    export {PreviewRenderer} from '../src/vfx/preview/PreviewRenderer'
    export {useAppStore} from '../src/stores/useAppStore'
    export * as assets from '../src/vfx/studioTextures'
  `,resolveDir:import.meta.dirname },
  external:['three'],format:'cjs',platform:'node',bundle:true,write:false,
  define:{'import.meta.url':'"test"','process.env.NODE_ENV':'"production"'},
})
class RendererStub {
  debug={}
  extensions={has:()=>false}
  info={render:{calls:0}}
  warmups=0
  compile(){this.warmups++}
  setClearColor(){}
  setDrawingBufferSize(){}
  render(scene){this.info.render.calls=scene.children.filter(m=>m.visible).length}
  dispose(){}
}
const mod={exports:{}}
const stub={...three,WebGLRenderer:RendererStub}
new Function('require','module','exports',compiled.outputFiles[0].text)(
  name=>name==='three'?stub:require(name),mod,mod.exports)
const {PreviewRenderer,useAppStore,assets}=mod.exports
const resources={textureBytes:assets.studioTextureBytes,stencilCost:assets.studioStencilCost,canIndex:assets.canIndex}
const p=factory()
function setup(t){
  globalThis.devicePixelRatio=1
  const engine=new PreviewRenderer({},{alwaysCloud:false})
  t.after(()=>{engine.dispose();delete globalThis.devicePixelRatio})
  const configure=(rows,lite=true)=>{
    const plan=planBudget(rows,lite,resources)
    assert.deepEqual(plan.skipped,[])
    engine.configure(plan,1,false)
    return plan
  }
  return {engine,configure}
}
const row=(kind,overrides={},placement={})=>resolve(p,track(kind,0,1,{scale:.2,...placement,overrides}))

test('分形杂色沿用实例槽位，轨道间独立，颗粒编号在批内从零重新开始',t=>{
  const {engine,configure}=setup(t)
  const a=row('petals',{fractal:0,fractalScale:.25,count:7})
  const b=row('petals',{fractal:.75,fractalScale:.625,count:7})
  configure([a,b],false)
  assert.equal(engine.render(.33,0).calls,1)
  const {geometry,material}=engine.meshes[0].mesh
  assert.equal(material.uniforms.uKind.value,20)
  const {aTime,aPowerWarp,aRig}=geometry.attributes
  let next=0
  for(let i=0;i<geometry.instanceCount;i++){
    if(aTime.getZ(i)===.75&&next===0)next=i
    assert.equal(aPowerWarp.getW(i),next ? .625 : .25)
    assert.equal(aRig.getW(i),i-next)
  }
  assert.ok(next>0)
  assert.equal(engine.gl.warmups,1)
})

test('纯 Shader 换主色只更新 aColor，不创建 FTX、几何或第二次预热',t=>{
  const {engine,configure}=setup(t)
  const a=row('ribbon'),b=row('ribbon',{color:'#4488ff'})
  configure([a,b])
  engine.render(.35,0)
  const {mesh}=engine.meshes[0]
  const geo=mesh.geometry,mat=mesh.material
  const versions=Object.entries(geo.attributes).map(([name,attr])=>[name,attr.version])
  const plan=configure([a,{...b,look:{...b.look,color:'#ff0000'}}])
  assert.equal(engine.render(.35,0).calls,1)
  assert.equal(plan.peak.bytes,0)
  assert.equal(mat.uniforms.uImage.value,null)
  assert.equal(mat.uniforms.uPalettes.value,null)
  assert.equal(engine.gl.warmups,1)
  assert.equal(engine.meshes[0].mesh.geometry,geo)
  assert.equal(engine.meshes[0].mesh.material,mat)
  assert.deepEqual(versions.filter(([name,v])=>geo.attributes[name].version!==v).map(([name])=>name),['aColor'])
  assert.deepEqual(Array.from(geo.attributes.aColor.array.slice(4,8)),[1,0,0,1])
})

test('切组、空组、悬停、粒子数、细分和轮廓复用缓冲，退出统一释放',t=>{
  const {engine,configure}=setup(t)
  const initial=[row('spark',{count:15}),row('ring'),row('flame')]
  configure(initial)
  engine.render(.2,0)
  const slots=engine.meshes.map(({mesh})=>({mesh,geo:mesh.geometry,index:mesh.geometry.index,
    attrs:{...mesh.geometry.attributes},mat:mesh.material}))
  let released=0
  for(const {geo,mat} of slots){
    geo.addEventListener('dispose',()=>released++)
    mat.addEventListener('dispose',()=>released++)
  }
  t.after(()=>assert.equal(released,slots.length*2))
  for(const rows of [[row('smoke',{count:4})],[],[row('ring')],[row('outline')],[row('ribbon')],initial]){
    for(const lite of [true,false]){
      const randomSmoke=rows.some(r=>(r.kind==='smoke'||r.kind==='spark')&&!r.look.texture)
      const plan=configure(rows,lite)
      const stats=engine.render(.3,0)
      assert.equal(stats.calls,plan.peak.calls)
      if(randomSmoke)assert.ok(stats.instances>0 && stats.instances<=plan.peak.instances)
      else assert.equal(stats.instances,plan.peak.instances)
      assert.equal(released,0)
      let triangles=0
      for(const [i,{mesh,geo,index,attrs,mat}] of slots.entries()){
        assert.equal(mesh,engine.meshes[i].mesh)
        assert.equal(geo,mesh.geometry)
        assert.equal(mat,mesh.material)
        assert.equal(index,geo.index)
        for(const [name,attr] of Object.entries(attrs))assert.equal(geo.attributes[name],attr)
        triangles+=geo.drawRange.count/3*geo.instanceCount
      }
      if(randomSmoke)assert.ok(triangles>0 && triangles<=plan.peak.triangles)
      else assert.equal(triangles,plan.peak.triangles)
    }
  }
})

test('错峰批次按时间压紧粒子，轨道顺序、颜色和边界保持正确，稳定帧不重复上传',t=>{
  const {engine,configure}=setup(t)
  const rows=['#ff0000','#00ff00','#0000ff'].map((color,i)=>row('spark',{color,count:43},{start:i===1?1:0}))
  const plan=configure(rows)
  assert.equal(plan.batches.length,1)
  const geo=engine.meshes[0].mesh.geometry
  const initialCount=engine.render(.25,0).instances
  assert.ok(initialCount>=36 && initialCount<=48)
  const red=Array.from({length:initialCount},(_,i)=>geo.attributes.aColor.getX(i)).filter(v=>v===1).length
  assert.ok(red>=18 && red<=24)
  assert.equal(geo.attributes.aColor.getZ(red),1)
  const revision=geo.attributes.aColor.version
  engine.render(.99,0)
  assert.equal(geo.attributes.aColor.version,revision)
  const green=engine.render(1,0).instances
  assert.ok(green>=18 && green<=24)
  assert.equal(geo.attributes.aColor.getY(green-1),1)
  assert.equal(engine.render(2,0).instances,0)
  assert.equal(geo.instanceCount,0)
  assert.equal(engine.render(.2,0).instances,initialCount)
  assert.equal(geo.attributes.aColor.getZ(initialCount-1),1)
})

test('FTX 区域换色只换调色板行，轨道压紧后仍选用正确配色',t=>{
  const {engine,configure}=setup(t)
  const texture='test-layer'
  useAppStore.setState({frameDataMap:{[texture]:{
    rawRegionIdTex:new Uint8Array([1]),baseHslData:{width:1,height:1,data:new Float32Array([0,1,.5,1])},
    boundResidualTexture:{width:1,height:1,data:new Uint8ClampedArray([128,128,128,255])},
  }}})
  const sheet=(color,start)=>row('sheet',{texture,palette:{texture,colors:{1:color}}},{start})
  const a=sheet('#ff0000',0),b=sheet('#0000ff',1)
  const plan=configure([a,b])
  assert.equal(plan.peak.bytes,4+2*1024)
  const {mesh}=engine.meshes[0]
  const {uImage,uPalettes}=mesh.material.uniforms
  const image=uImage.value,palette=uPalettes.value
  engine.render(.5,0)
  assert.equal(mesh.geometry.attributes.aPowerWarp.getZ(0),0)
  engine.render(1,0)
  assert.equal(mesh.geometry.attributes.aPowerWarp.getZ(0),1)
  const version=palette.version
  configure([a,sheet('#00ff00',1)])
  assert.equal(uImage.value,image)
  assert.equal(uPalettes.value,palette)
  assert.ok(palette.version>version)
})

test('smoke replay randomizes count and seed within budget, stable while scrubbing and reused across batches',t=>{
  const {engine,configure}=setup(t)
  const rows=[row('smoke',{count:10}),row('smoke',{count:10})]
  const plan=configure(rows,false)
  const b=engine.meshes[0]
  const geo=b.mesh.geometry, mat=b.mesh.material, seeds=new Set(), counts=new Set()
  for(let i=0;i<24;i++){
    engine.restartPlayback('stage')
    const stats=engine.render(.3,0)
    assert.ok(stats.instances>=16 && stats.instances<=plan.peak.instances)
    const av=geo.attributes.aTime, rig=geo.attributes.aRig
    const first=av.getW(0)
    let split=1
    while(split<stats.instances&&av.getW(split)===first)split++
    assert.ok(split>=8 && split<=10)
    assert.ok(stats.instances-split>=8 && stats.instances-split<=10)
    assert.equal(rig.getW(0),0)
    assert.equal(rig.getW(split-1),split-1)
    assert.equal(rig.getW(split),0)
    seeds.add(first);counts.add(stats.instances)
    const version=av.version
    engine.render(.4,0);engine.render(.15,0)
    assert.equal(av.version,version)
    assert.equal(geo.instanceCount,stats.instances)
    engine.restartPlayback('detail')
    engine.render(.2,0)
    assert.equal(av.version,version)
    assert.equal(b.mesh.geometry,geo);assert.equal(b.mesh.material,mat)
  }
  assert.ok(seeds.size>20);assert.ok(counts.size>1)
  assert.equal(engine.gl.warmups,1)
})

test('cloud auxiliary layers reseed only upon replay and share identical program and buffers',t=>{
  const {engine,configure}=setup(t)
  configure([row('decal'),row('ribbon')],true)
  engine.render(.35,0)
  const [a,b]=engine.meshes
  const seed=a.mesh.material.uniforms.uMaterialSeed
  assert.equal(seed,b.mesh.material.uniforms.uMaterialSeed)
  const geo=a.mesh.geometry,mat=a.mesh.material,first=seed.value
  const version=geo.attributes.aTime.version
  engine.render(.4,0);engine.render(.1,0)
  assert.equal(seed.value,first)
  engine.restartPlayback('detail')
  assert.equal(seed.value,first)
  engine.restartPlayback('stage')
  assert.notEqual(seed.value,first)
  const next=seed.value
  engine.render(.35,0)
  assert.equal(seed.value,next)
  assert.equal(geo.attributes.aTime.version,version)
  assert.equal(a.mesh.geometry,geo);assert.equal(a.mesh.material,mat)
  assert.equal(engine.gl.warmups,1)
})

test('sparks reroll independently on playback, retain the same particle budget and geometry',t=>{
  const {engine,configure}=setup(t)
  const rows=[row('spark',{count:30})]
  const plan=configure(rows,false)
  const batch=engine.meshes[0],geo=batch.mesh.geometry,mat=batch.mesh.material
  const counts=new Set(),seeds=new Set()
  for(let j=0;j<20;j++){
    engine.restartPlayback('stage')
    const stats=engine.render(.35,0)
    assert.ok(stats.instances>=22&&stats.instances<=plan.peak.instances)
    counts.add(stats.instances);seeds.add(geo.attributes.aTime.getW(0))
    assert.equal(geo.attributes.aRig.getW(stats.instances-1),stats.instances-1)
    const ver=geo.attributes.aTime.version
    engine.render(.4,0)
    assert.equal(geo.attributes.aTime.version,ver)
    assert.equal(batch.mesh.geometry,geo);assert.equal(batch.mesh.material,mat)
  }
  assert.ok(counts.size>1&&seeds.size>18)
  assert.equal(engine.gl.warmups,1)
})
