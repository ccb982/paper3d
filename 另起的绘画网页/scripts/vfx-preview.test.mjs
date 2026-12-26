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
      const plan=configure(rows,lite)
      const stats=engine.render(.3,0)
      assert.equal(stats.calls,plan.peak.calls)
      assert.equal(stats.instances,plan.peak.instances)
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
      assert.equal(triangles,plan.peak.triangles)
    }
  }
})

test('错峰批次按时间压紧粒子，轨道顺序、颜色和边界保持正确，稳定帧不重复上传',t=>{
  const {engine,configure}=setup(t)
  const rows=['#ff0000','#00ff00','#0000ff'].map((color,i)=>row('spark',{color,count:43},{start:i===1?1:0}))
  const plan=configure(rows)
  assert.equal(plan.batches.length,1)
  const geo=engine.meshes[0].mesh.geometry
  assert.equal(engine.render(.25,0).instances,48)
  assert.equal(geo.attributes.aColor.getX(23),1)
  assert.equal(geo.attributes.aColor.getZ(24),1)
  const revision=geo.attributes.aColor.version
  engine.render(.99,0)
  assert.equal(geo.attributes.aColor.version,revision)
  assert.equal(engine.render(1,0).instances,24)
  assert.equal(geo.attributes.aColor.getY(23),1)
  assert.equal(engine.render(2,0).instances,0)
  assert.equal(geo.instanceCount,0)
  assert.equal(engine.render(.2,0).instances,48)
  assert.equal(geo.attributes.aColor.getZ(47),1)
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
