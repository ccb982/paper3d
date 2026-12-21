import * as THREE from 'three'
import { defaultOutlineParams, type OutlineSpec, type PresetId, type Resolved } from '../presets'
import { generateVariant } from '../../effectShape/variantGenerator'
import type { EffectShapeDef } from '../../effectShape/types'
import { triangulateEntity } from '../../core/regionGeometry'
import { StudioCloud } from '../cloud/StudioCloud'
import { disposeStudioTextures, getStudioTextures, getStencilGeometry, retainStudioResources, writePalette } from '../studioTextures'
import { baseTexture } from '../texturePool'
import { PALETTE_BYTES, PALETTE_SIZE, paletteKey } from '../ftxStyle'
import { activeAt, particleCount, pixelRatio, sameStencil, segments, SPAN, type Plan } from '../budget'
import { fragmentShader, vertexShader } from './studioShader'
import { measureDraws } from './ftxTiming'
import { pixelsPerUnit } from '../transformMath'
import { DEFAULT_WARP, WARP_MODES } from '../runtime/warpModes'

const kindId: Record<PresetId,number> = { ribbon:0, ring:1, spark:2, smoke:3, decal:4, sheet:5, outline:6 }
type Row = Resolved
type MaskMesh = THREE.Mesh<THREE.BufferGeometry,THREE.MeshBasicMaterial>
type StencilPass = {row:Row; write:MaskMesh; restore:MaskMesh}
type Batch = {
  rows:Row[]; mesh:THREE.Mesh<THREE.InstancedBufferGeometry,THREE.ShaderMaterial>; stencil?:StencilPass
}
type OutlineItem = {
  row:Row
  mesh:THREE.Mesh<THREE.BufferGeometry,THREE.ShaderMaterial>
  stencil?:StencilPass
  sig:string
  order:number
}

// 轮廓击中：顶点按 earcut 剖分的轮廓，着色器里完成外扩、继续旋转和消隐。
const outlineVertex = /* glsl */ `
uniform float uClock, uStart, uLife, uDuration, uSpin, uScaleX, uScaleY, uEase;
varying vec2 vBase;
varying float vRaw;
void main() {
  float elapsed = max(0., uClock - uStart);
  float d = uDuration > 0. ? clamp(elapsed / uDuration, 0., 1.) : 1.;
  float e = uEase > .5 ? 1. - pow(1. - d, 3.) : d;
  vec2 p = position.xy;
  float a = uSpin * elapsed;
  float c = cos(a), s = sin(a);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  p *= vec2(mix(1., uScaleX, e), mix(1., uScaleY, e));
  vBase = position.xy;
  vRaw = clamp(elapsed / max(1e-4, uLife), 0., 1.);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0., 1.);
}
`
const outlineFragment = /* glsl */ `
uniform vec3 uColor;
uniform float uPower, uOpacity, uExtent;
varying vec2 vBase;
varying float vRaw;
void main() {
  float r = clamp(length(vBase) / max(1e-4, uExtent), 0., 1.);
  float core = mix(1.35, .55, smoothstep(0., 1., r));
  float fade = smoothstep(0., .05, vRaw) * (1. - smoothstep(.78, 1., vRaw));
  gl_FragColor = vec4(uColor * (uPower * core), uOpacity * fade);
}
`
const FALLBACK_OUTLINE = [{ x: -.5, y: -.5 }, { x: .5, y: -.5 }, { x: 0, y: .5 }]
// 由轮廓生成归一化几何（最长边缩放到 1）与本次随机变体参数，复用纯函数生成器。
function buildOutlineGeometry(spec: OutlineSpec | undefined, seedValue: number) {
  const params = spec?.params ?? defaultOutlineParams()
  const source = spec?.outline && spec.outline.length >= 3 ? spec.outline : FALLBACK_OUTLINE
  const def: EffectShapeDef = { id: 0, name: '', outline: source, fill: { h: 0, s: 0, l: 0, a: 1 }, params }
  const variant = generateVariant(def, seedValue)
  const tri = triangulateEntity({ boundary: [variant.vertices] }) ?? triangulateEntity({ boundary: [FALLBACK_OUTLINE] })!
  const outer = tri.rings[0]
  let cx = 0, cy = 0
  for (const p of outer) { cx += p.x; cy += p.y }
  cx /= outer.length; cy /= outer.length
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of outer) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y
  }
  const span = Math.max(1e-6, maxX - minX, maxY - minY)
  const points = new Float32Array((tri.positions.length / 2) * 3)
  let extent = 0
  for (let i = 0; i < tri.positions.length; i += 2) {
    const x = (tri.positions[i] - cx) / span, y = (tri.positions[i + 1] - cy) / span
    const j = (i / 2) * 3
    points[j] = x; points[j + 1] = y; points[j + 2] = 0
    extent = Math.max(extent, Math.hypot(x, y))
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(points, 3))
  geometry.setIndex(tri.indices)
  return { geometry, extent, variant, params }
}

export interface PreviewRendererOptions {
  /**
   * 游戏运行时天空云场始终存在时，预览也保持同样的场景基线。
   * 关闭后恢复旧的按需创建行为，主要用于低成本 UI 预览。
   */
  alwaysCloud?: boolean
}

function seed(str:string) {
  let h=17
  for(let i=0;i<str.length;i++) h=Math.imul(31,h)+str.charCodeAt(i)|0
  return (h>>>0)/4294967296
}

export class PreviewRenderer {
  private gl: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.OrthographicCamera(-1,1,1,-1,.1,10)
  private cloud: StudioCloud | undefined
  private maskMat = new THREE.MeshBasicMaterial({
    colorWrite:false, side:THREE.DoubleSide, transparent:true, depthTest:false, depthWrite:false,
    stencilWrite:true, stencilWriteMask:1, stencilFunc:THREE.AlwaysStencilFunc, stencilZPass:THREE.InvertStencilOp
  })
  private meshes: Batch[]=[]
  private outlines=new Map<string,OutlineItem>()
  private palettes?:THREE.DataTexture
  private stencilPasses: StencilPass[]=[]
  private planes=new Map<number,THREE.PlaneGeometry>()
  private width=1
  private height=1
  private lite=false
  private zoom=1
  private showNoise=false
  private clock={value:0}
  private cur={value:null as THREE.Texture|null}
  private prev={value:null as THREE.Texture|null}
  private blend={value:1}
  private cloudAvailable={value:false}
  private initCloud=true
  private readonly alwaysCloud: boolean
  private shaderError=''
  constructor(canvas: HTMLCanvasElement, options: PreviewRendererOptions = {}) {
    this.alwaysCloud = options.alwaysCloud ?? true
    this.gl=new THREE.WebGLRenderer({canvas,alpha:true,antialias:false,stencil:true,premultipliedAlpha:false})
    this.gl.debug.onShaderError=(gl,program,vs,fs)=>{
      this.shaderError=gl.getShaderInfoLog(vs)||gl.getShaderInfoLog(fs)||gl.getProgramInfoLog(program)||'着色器初始化失败'
      console.error(this.shaderError)
    }
    this.maskMat.forceSinglePass=true
    this.camera.position.z=2
    this.gl.setClearColor(0,0)
    if (this.alwaysCloud) this.ensureCloud()
  }
  private ensureCloud(): boolean {
    if (this.cloud) return true
    if (!this.initCloud) return false
    this.initCloud=false
    if (!this.gl.extensions.has('EXT_color_buffer_float')) return false
    try {
      this.cloud=new StudioCloud(this.gl)
      return true
    } catch(err) {
      console.warn('天空云未启动',err)
      return false
    }
  }
  resize(w:number,h:number) {
    this.width=Math.max(1,Math.floor(w))
    this.height=Math.max(1,Math.floor(h))
    const dpr=pixelRatio(this.width,this.height,this.zoom,devicePixelRatio||1,this.lite)
    this.gl.setDrawingBufferSize(this.width,this.height,dpr)
    const px=pixelsPerUnit(this.width,this.height,SPAN/this.zoom)
    this.camera.top=this.height/(2*px)
    this.camera.bottom=-this.camera.top
    this.camera.right=this.width/(2*px)
    this.camera.left=-this.camera.right
    this.camera.updateProjectionMatrix()
  }
  private createBatch():Batch {
    const geo=new THREE.InstancedBufferGeometry()
    const material=new THREE.ShaderMaterial({
      uniforms:{
        uKind:{value:0}, uClock:this.clock, uParticles:{value:1}, uAspect:{value:1},
        uFtx:{value:false}, uLiveFtx:{value:false}, uImage:{value:null}, uPalettes:{value:null}, uBox:{value:new THREE.Vector4()},
        uCur:this.cur, uPrev:this.prev, uBlend:this.blend, uCloud:this.cloudAvailable,
        uLite:{value:false}, uNoiseView:{value:false},
      }, vertexShader, fragmentShader, transparent:true, side:THREE.DoubleSide, depthWrite:false, depthTest:false,
      toneMapped:false, stencilWriteMask:0, stencilFuncMask:1, stencilFunc:THREE.EqualStencilFunc,
    })
    material.forceSinglePass=true
    const mesh=new THREE.Mesh(geo,material)
    mesh.frustumCulled=false
    this.scene.add(mesh)
    return {rows:[],mesh}
  }
  private stencilPass(row:Row,index:number):StencilPass {
    const geometry=getStencilGeometry(row.look.stencil)!
    let pass=this.stencilPasses[index]
    if(!pass){
      const write=new THREE.Mesh(geometry,this.maskMat)
      const restore=new THREE.Mesh(geometry,this.maskMat)
      write.frustumCulled=restore.frustumCulled=false
      this.scene.add(write,restore)
      pass=this.stencilPasses[index]={row,write,restore}
    }
    pass.row=row
    for(const mesh of [pass.write,pass.restore]){
      mesh.geometry=geometry
      mesh.position.set(row.x,row.y,0)
      mesh.rotation.z=row.angle*Math.PI/180
      mesh.scale.setScalar(row.scale*2)
    }
    return pass
  }
  // 一张小型调色板纹理供整组使用。相同的调色板仅占一行，残差强度留给实例属性。
  private configurePalettes(groups:Row[][]) {
    const rows=new Map<string,number>()
    const looks=new Map<string,Row['look']>()
    for(const batch of groups)for(const {look} of batch) {
      if(look.texture && look.liveFtx)looks.set(paletteKey(look),look)
    }
    if(this.palettes && this.palettes.image.height!==looks.size){
      this.palettes.dispose()
      this.palettes=undefined
    }
    if(!looks.size)return rows
    const data=new Uint8Array(PALETTE_BYTES*looks.size)
    for(const [key,look] of looks){
      writePalette(look,data,rows.size*PALETTE_BYTES)
      rows.set(key,rows.size)
    }
    if(!this.palettes)this.palettes=baseTexture(data,PALETTE_SIZE,looks.size,THREE.UnsignedByteType)
    else {
      const old=this.palettes.image.data as Uint8Array
      if(data.some((v,i)=>v!==old[i])){
        old.set(data)
        this.palettes.needsUpdate=true
      }
    }
    return rows
  }
  /** 编辑改变时更新实例属性。一个引用占一条记录，由 divisor 让同组粒子共用。 */
  configure(plan:Plan,zoom:number,noise:boolean) {
    const {lite}=plan
    if(lite!==this.lite || zoom!==this.zoom){
      this.lite=lite
      this.zoom=zoom
      this.resize(this.width,this.height)
    }
    this.showNoise=noise
    retainStudioResources(plan.textures,plan.stencils)
    // 预算器已在纹理分配前决定实际批次。云调试视图单独绘制一张平面。
    const outlineRows:Row[]=[]
    const baseGroups=noise?[[{
      id:'cloud',kind:'sheet',start:-1,life:1000,x:0,y:0,scale:1,angle:0,
      look:{color:'#ffffff',opacity:1,shape:.44,power:1,blend:'normal',width:0,warp:0,cloud:1,tint:0}
    } as Row]]:plan.batches
    const groups=noise?baseGroups:baseGroups.filter(items=>{
      if(items[0].kind!=='outline')return true
      outlineRows.push(...items)
      return false
    })
    const paletteRows=this.configurePalettes(groups)
    while(this.meshes.length>groups.length) this.release(this.meshes.pop()!)
    let pass:StencilPass|undefined
    let passCount=0
    groups.forEach((items,i)=>{
      const b=this.meshes[i]??(this.meshes[i]=this.createBatch())
      const first=items[0], l=first.look
      const n=particleCount(first,lite)
      b.rows=items
      const divisions=segments(first.kind,lite)
      let plane=this.planes.get(divisions)
      if(!plane) { plane=new THREE.PlaneGeometry(1,1,divisions,1); this.planes.set(divisions,plane) }
      const capacity=items.length
      const prev=b.mesh.geometry.getAttribute('aPose') as THREE.InstancedBufferAttribute|undefined
      if(!prev || prev.count!==capacity || prev.meshPerAttribute!==n ||
          b.mesh.geometry.index!==plane.index) {
        b.mesh.geometry.dispose()
        const geo=b.mesh.geometry=new THREE.InstancedBufferGeometry()
        geo.setIndex(plane.index)
        for(const attr of ['position','uv'])geo.setAttribute(attr,plane.getAttribute(attr))
        for(const attr of ['aPose','aColor','aStyle','aTime','aPowerWarp']) {
          geo.setAttribute(attr,new THREE.InstancedBufferAttribute(new Float32Array(4*capacity),4,false,n))
        }
      }
      const geo=b.mesh.geometry
      geo.instanceCount=capacity*n
      items.forEach((r,k)=>{
        const {look:q}=r
        const rgb=parseInt(q.color.slice(1),16)
        const angle=r.angle*Math.PI/180
        geo.getAttribute('aPose').setXYZW(k,r.x,r.y,Math.cos(angle)*r.scale,Math.sin(angle)*r.scale)
        geo.getAttribute('aColor').setXYZW(k,(rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,q.opacity)
        const slot=q.texture && q.liveFtx ? paletteRows.get(paletteKey(q))! : 0
        geo.getAttribute('aPowerWarp').setXYZW(k,q.power,WARP_MODES[q.warpMode??DEFAULT_WARP].id,slot,q.residualGain??1)
        geo.getAttribute('aStyle').setXYZW(k,q.shape,q.width,q.warp,q.cloud)
        geo.getAttribute('aTime').setXYZW(k,r.start,r.start+r.life,q.tint,seed(r.id))
      })
      for(const attr of ['aPose','aColor','aStyle','aTime','aPowerWarp'])geo.getAttribute(attr).needsUpdate=true
      const mat=b.mesh.material,u=mat.uniforms
      const ftx=l.texture?getStudioTextures(l):null
      u.uKind.value=kindId[first.kind]
      u.uParticles.value=n
      u.uFtx.value=!!ftx
      u.uLiveFtx.value=!!ftx && l.liveFtx
      u.uImage.value=ftx?.image??null
      u.uPalettes.value=ftx && l.liveFtx ? this.palettes : null
      u.uAspect.value=ftx ? ftx.width/ftx.height : 1
      if(ftx)u.uBox.value.set(...ftx.box)
      u.uLite.value=lite
      u.uNoiseView.value=noise
      mat.blending=l.blend==='add'?THREE.AdditiveBlending:THREE.NormalBlending
      b.mesh.renderOrder=i*3+1
      mat.stencilWrite=!!l.stencil
      mat.stencilRef=l.invert?0:1
      if(l.stencil){
        if(!pass||!sameStencil(pass.row,first))pass=this.stencilPass(first,passCount++)
        b.stencil=pass
      }else{
        b.stencil=undefined
      }
    })
    const liveOutlines=new Set(outlineRows.map(r=>r.id))
    for(const [id,item] of this.outlines)if(!liveOutlines.has(id)){
      this.releaseOutline(item)
      this.outlines.delete(id)
    }
    let slot=groups.length
    for(const r of outlineRows){
      const l=r.look
      const item=this.outlines.get(r.id)??this.createOutline(r)
      const sig=JSON.stringify([r.outline?.outline,r.outline?.params])
      if(item.sig!==sig){
        const {geometry,extent,variant,params}=buildOutlineGeometry(r.outline,Math.floor(seed(r.id)*0xffffffff))
        item.mesh.geometry.dispose()
        item.mesh.geometry=geometry
        item.sig=sig
        const u=item.mesh.material.uniforms
        u.uExtent.value=extent
        u.uScaleX.value=variant.scaleX
        u.uScaleY.value=variant.scaleY
        u.uSpin.value=variant.spin
        u.uDuration.value=params.expand.duration
        u.uEase.value=params.expand.easing==='easeOut'?1:0
      }
      const mat=item.mesh.material,u=mat.uniforms
      const rgb=parseInt(l.color.slice(1),16)
      u.uColor.value.setRGB((rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255)
      u.uPower.value=l.power
      u.uOpacity.value=l.opacity
      u.uStart.value=r.start
      u.uLife.value=r.life
      mat.blending=l.blend==='add'?THREE.AdditiveBlending:THREE.NormalBlending
      mat.stencilWrite=!!l.stencil
      mat.stencilRef=l.invert?0:1
      item.mesh.position.set(r.x,r.y,0)
      item.mesh.rotation.z=r.angle*Math.PI/180
      item.mesh.scale.setScalar(r.scale)
      item.mesh.renderOrder=slot*3+1
      item.order=slot
      slot++
      item.row=r
      item.stencil=undefined
      if(l.stencil){
        if(!pass||!sameStencil(pass.row,r))pass=this.stencilPass(r,passCount++)
        item.stencil=pass
      }
    }
    this.releaseStencilPasses(passCount)
  }
  render(time:number,dt:number) {
    this.clock.value=time
    let visible=0, instances=0, needsCloud=this.alwaysCloud || this.showNoise
    let pass:StencilPass|undefined
    for(const pair of this.stencilPasses)pair.write.visible=pair.restore.visible=false
    const startsPass=(meshOrder:number,stencil:StencilPass)=>{
      if(!pass || !sameStencil(pass.row,stencil.row)){
        pass=stencil
        pass.write.visible=pass.restore.visible=true
        pass.write.renderOrder=meshOrder-1
      }
      pass.restore.renderOrder=meshOrder+1
    }
    for(const b of this.meshes) {
      let active=false
      for(const r of b.rows) if(activeAt(r,time)) {
        visible++
        active=true
        if(r.look.cloud>0)needsCloud=true
      }
      b.mesh.visible=active
      if(!active)continue
      instances+=b.mesh.geometry.instanceCount
      if(b.stencil)startsPass(b.mesh.renderOrder,b.stencil)
    }
    for(const item of [...this.outlines.values()].sort((a,b)=>a.order-b.order)) {
      const active=activeAt(item.row,time)
      item.mesh.visible=active
      if(!active)continue
      visible++
      instances++
      if(item.stencil)startsPass(item.mesh.renderOrder,item.stencil)
    }
    if(needsCloud) this.ensureCloud()
    if(this.cloud && needsCloud) {
      if(dt>0)this.cloud.update(dt)
      this.cur.value=this.cloud.cur
      this.prev.value=this.cloud.prev
      this.blend.value=this.cloud.blend
      this.cloudAvailable.value=true
    }
    this.gl.render(this.scene,this.camera)
    return {calls:this.gl.info.render.calls,visible,instances,cloudBaseline:this.alwaysCloud,cloudReady:!!this.cloud,
      warning:this.shaderError||(!this.cloud && needsCloud?'浮点云场不可用，已保留主体轮廓':'')}
  }
  async compareFtx(time:number,cached:Plan,live:Plan,original:Plan) {
    if(cached.skipped.length || live.skipped.length)
      throw new Error('有方案超出当前档位预算，无法用相同轨道比较。可切换完整档或减少轨道。')
    if(!live.batches.some(batch=>batch.some(r=>r.look.liveFtx && r.look.texture && activeAt(r,time))))
      throw new Error('当前帧没有使用调色板的 FTX。请暂停到贴图可见时再测。')
    const draw=()=>{
      const stats=this.render(time,0)
      if(this.shaderError)throw new Error(this.shaderError)
      return stats.calls
    }
    const result=await measureDraws(this.gl.getContext() as WebGL2RenderingContext,
      enabled=>this.configure(enabled?live:cached,this.zoom,false),draw,
      ()=>{this.configure(original,this.zoom,false);this.render(time,0)})
    return {...result,time}
  }
  private createOutline(row:Row):OutlineItem {
    const material=new THREE.ShaderMaterial({
      uniforms:{
        uClock:this.clock, uStart:{value:row.start}, uLife:{value:row.life}, uDuration:{value:.5},
        uSpin:{value:0}, uScaleX:{value:1}, uScaleY:{value:1}, uEase:{value:1},
        uColor:{value:new THREE.Color('#ffffff')}, uPower:{value:1}, uOpacity:{value:1}, uExtent:{value:1},
      }, vertexShader:outlineVertex, fragmentShader:outlineFragment, transparent:true, side:THREE.DoubleSide,
      depthWrite:false, depthTest:false, toneMapped:false, stencilWriteMask:0, stencilFuncMask:1,
      stencilFunc:THREE.EqualStencilFunc,
    })
    material.forceSinglePass=true
    const mesh=new THREE.Mesh(new THREE.BufferGeometry(),material)
    mesh.frustumCulled=false
    this.scene.add(mesh)
    const item:OutlineItem={row,mesh,sig:'',order:0}
    this.outlines.set(row.id,item)
    return item
  }
  private releaseOutline(item:OutlineItem) {
    this.scene.remove(item.mesh)
    item.mesh.material.dispose()
    item.mesh.geometry.dispose()
  }
  private release(b:Batch) {
    this.scene.remove(b.mesh)
    b.mesh.material.dispose()
    b.mesh.geometry.dispose()
  }
  private releaseStencilPasses(keep:number) {
    while(this.stencilPasses.length>keep){
      const {write,restore}=this.stencilPasses.pop()!
      this.scene.remove(write,restore)
    }
  }
  dispose(){
    this.meshes.forEach(b=>this.release(b))
    this.outlines.forEach(item=>this.releaseOutline(item))
    this.outlines.clear()
    this.releaseStencilPasses(0)
    this.maskMat.dispose()
    this.planes.forEach(p=>p.dispose())
    this.cloud?.dispose()
    this.palettes?.dispose()
    disposeStudioTextures()
    this.gl.dispose()
  }
}
