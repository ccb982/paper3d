import * as THREE from 'three'
import { ENERGY_DEFAULTS, defaultOutlineParams, isEnergyKind, type OutlineSpec, type PresetId, type Resolved } from '../presets'
import { generateVariant } from '../../effectShape/variantGenerator'
import type { EffectShapeDef } from '../../effectShape/types'
import { triangulateEntity } from '../../core/regionGeometry'
import { StudioCloud } from '../cloud/StudioCloud'
import { disposeStudioTextures, getStudioTextures, getStencilGeometry, retainStudioResources, writePalette } from '../studioTextures'
import { baseTexture } from '../texturePool'
import { PALETTE_BYTES, PALETTE_SIZE, paletteKey } from '../ftxStyle'
import { activeAt, particleCount, pixelRatio, sameStencil, segments, ringRadialSegments, SPAN, type Plan } from '../budget'
import { fragmentShader, vertexShader } from './studioShader'
import { BatchBuffers } from './BatchBuffers'
import { measureDraws } from './ftxTiming'
import { pixelsPerUnit } from '../transformMath'
import { DEFAULT_WARP, WARP_MODES } from '../runtime/warpModes'
import { beamFrame, BEAM_ID, isBeamKind } from '../runtime/beam'
import { MAGIC_ID, isMagicKind } from '../runtime/magic'
import { FORM_ID, isParticle } from '../runtime/forms'
import { FRACTAL_SCALE } from '../runtime/fractal'
import { nextPlaybackSeed, particleVariant, type PlaybackChannel } from '../runtime/particleRandom'

const kindId: Record<PresetId,number> = {
  ...FORM_ID,
  ribbon:0, ring:1, spark:2, smoke:3, decal:4, sheet:5, outline:6,
  'dawn-burst':11, eclipse:22,
  flame:7, 'beam-emitter':8, 'beam-core':8, 'beam-flow':8, 'beam-impact':8, 'magic-core':9, 'magic-trail':9, 'volume-flame':10,
}
type Row = Resolved
type MaskMesh = THREE.Mesh<THREE.BufferGeometry,THREE.MeshBasicMaterial>
type StencilPass = {row:Row; write:MaskMesh; restore:MaskMesh}
type Batch = {
  rows:Row[]; mesh:THREE.Mesh<THREE.InstancedBufferGeometry,THREE.ShaderMaterial>; stencil?:StencilPass
  buffers:BatchBuffers; geoKey?:string; outline?:ReturnType<typeof buildOutlineGeometry>
}

const FALLBACK_OUTLINE = [{ x: -.5, y: -.5 }, { x: .5, y: -.5 }, { x: 0, y: .5 }]
// 轮廓击中不再使用独立 shader：这里只把轮廓变成归一化顶点数据（最长边缩放到 1）
// 与本次随机变体参数，交给与所有单体共用的 studioShader 渲染。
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
  const positions = new Float32Array((tri.positions.length / 2) * 3)
  let extent = 0
  for (let i = 0; i < tri.positions.length; i += 2) {
    const x = (tri.positions[i] - cx) / span, y = (tri.positions[i + 1] - cy) / span
    const j = (i / 2) * 3
    positions[j] = x; positions[j + 1] = y; positions[j + 2] = 0
    extent = Math.max(extent, Math.hypot(x, y))
  }
  return { positions, indices: tri.indices, extent, variant, params }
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
  private batchCount=0
  private effectProgramWarmed=false
  private palettes?:THREE.DataTexture
  private stencilPasses: StencilPass[]=[]
  private planes=new Map<string,THREE.PlaneGeometry>()
  private width=1
  private height=1
  private lite=false
  private zoom=1
  private showNoise=false
  private playbackChannel:PlaybackChannel='stage'
  private playbackSeeds={stage:Math.floor(Math.random()*0x100000000),detail:Math.floor(Math.random()*0x100000000)}
  private materialSeed={value:(this.playbackSeeds.stage>>>8)/16777216}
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
    for(let i=0;i<this.batchCount;i++){
      const {rows,buffers}=this.meshes[i]
      if(!rows.length||!isBeamKind(rows[0].kind))continue
      buffers.begin(1)
      rows.forEach((r,k)=>this.writeBeam(buffers,k,r))
    }
  }
  private writeBeam(buffers:BatchBuffers,k:number,r:Row) {
    if(!isBeamKind(r.kind))return
    const frame=beamFrame(r,this.camera.right,this.camera.top)
    buffers.getAttribute('aPose').setXY(k,frame.x,frame.y)
    buffers.getAttribute('aRig').setW(k,BEAM_ID[r.kind])
    buffers.getAttribute('aRig2').setXYZW(k,frame.source,frame.target,frame.halfWidth,frame.height)
  }
  private createBatch():Batch {
    const buffers=new BatchBuffers()
    const material=new THREE.ShaderMaterial({
      uniforms:{
        uKind:{value:0}, uClock:this.clock, uParticles:{value:1}, uAspect:{value:1},
        uFtx:{value:false}, uLiveFtx:{value:false}, uImage:{value:null}, uPalettes:{value:null}, uBox:{value:new THREE.Vector4()},
        uCur:this.cur, uPrev:this.prev, uBlend:this.blend, uCloud:this.cloudAvailable,
        uLite:{value:false}, uNoiseView:{value:false}, uMaterialSeed:this.materialSeed,
      }, vertexShader, fragmentShader, transparent:true, side:THREE.DoubleSide, depthWrite:false, depthTest:false,
      toneMapped:false, stencilWriteMask:0, stencilFuncMask:1, stencilFunc:THREE.EqualStencilFunc,
    })
    material.forceSinglePass=true
    const mesh=new THREE.Mesh(buffers.geometry,material)
    mesh.frustumCulled=false
    this.scene.add(mesh)
    return {rows:[],mesh,buffers}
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
  /** 槽位按需借用，切组、悬停、改粒子数都保留已分配的网格和材质。 */
  restartPlayback(channel:PlaybackChannel=this.playbackChannel) {
    this.playbackSeeds[channel]=nextPlaybackSeed(this.playbackSeeds[channel])
    if(channel!==this.playbackChannel)return
    this.materialSeed.value=(this.playbackSeeds[channel]>>>8)/16777216
    for(let i=0;i<this.batchCount;i++){
      const b=this.meshes[i]
      b.rows.forEach((row,k)=>this.setParticleVariant(b,k,row))
    }
  }

  private setParticleVariant(b:Batch,k:number,row:Row){
    if(!isParticle(row.kind)||row.look.texture)return
    const variant=particleVariant(row.id,this.playbackSeeds[this.playbackChannel],particleCount(row,this.lite),row.kind==='spark'?.72:.80)
    b.buffers.setParticleVariant(k,variant.count,variant.seed)
  }

  configure(plan:Plan,zoom:number,noise:boolean,playbackChannel:PlaybackChannel='stage') {
    this.playbackChannel=playbackChannel
    this.materialSeed.value=(this.playbackSeeds[playbackChannel]>>>8)/16777216
    const {lite}=plan
    if(lite!==this.lite || zoom!==this.zoom){
      this.lite=lite
      this.zoom=zoom
      this.resize(this.width,this.height)
    }
    this.showNoise=noise
    retainStudioResources(plan.textures,plan.stencils)
    // 预算器已在纹理分配前决定实际批次。云调试视图单独绘制一张平面。
    // 轮廓单体不再拆成独立 shader：和其他单体一样进入 meshes，共用同一材质源码。
    const groups=noise?[[{
      id:'cloud',kind:'sheet',start:-1,life:1000,x:0,y:0,scale:1,angle:0,
      look:{color:'#ffffff',opacity:1,shape:.44,power:1,blend:'normal',width:0,warp:0,cloud:1,tint:0}
    } as Row]]:plan.batches
    const paletteRows=this.configurePalettes(groups)
    // 只归还本次不再使用的槽位。空组也保留已预热的材质，纹理仍按计划释放。
    for(let i=groups.length;i<this.batchCount;i++){
      const idle=this.meshes[i]
      idle.rows=[]
      idle.stencil=undefined
      idle.mesh.visible=false
      idle.buffers.submit(0)
      idle.mesh.material.uniforms.uImage.value=null
      idle.mesh.material.uniforms.uPalettes.value=null
    }
    this.batchCount=groups.length
    let pass:StencilPass|undefined
    let passCount=0
    groups.forEach((items,i)=>{
      const b=this.meshes[i]??(this.meshes[i]=this.createBatch())
      const first=items[0], l=first.look
      const n=particleCount(first,lite)
      const isOutline=first.kind==='outline'
      const divisions=segments(first.kind,lite),radial=ringRadialSegments(first)
      const geoKey=isOutline ? JSON.stringify([first.outline?.outline,first.outline?.params,first.id]) : 'plane|'+divisions+'|'+radial
      const buffers=b.buffers
      b.rows=items
      if(b.geoKey!==geoKey){
        if(isOutline){
          const base=buildOutlineGeometry(first.outline,Math.floor(seed(first.id)*0xffffffff))
          buffers.setTopology(base.positions,base.indices)
          b.outline=base
        }else{
          let plane=this.planes.get(geoKey)
          if(!plane) { plane=new THREE.PlaneGeometry(1,1,divisions,radial); this.planes.set(geoKey,plane) }
          buffers.setTopology(plane.getAttribute('position').array,plane.index!.array,plane.getAttribute('uv').array)
          b.outline=undefined
        }
        b.geoKey=geoKey
      }
      buffers.begin(n,isParticle(first.kind)&&!l.texture)
      items.forEach((r,k)=>{
        const {look:q}=r
        const rgb=parseInt(q.color.slice(1),16)
        const angle=r.angle*Math.PI/180
        buffers.getAttribute('aPose').setXYZW(k,r.x,r.y,Math.cos(angle)*r.scale,Math.sin(angle)*r.scale)
        buffers.getAttribute('aColor').setXYZW(k,(rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,q.opacity)
        const slot=q.texture && q.liveFtx ? paletteRows.get(paletteKey(q))! : 0
        // Procedural materials reuse the two FTX-only channels. Keep texture tint and residuals untouched.
        buffers.getAttribute('aPowerWarp').setXYZW(k,q.power,WARP_MODES[q.warpMode??DEFAULT_WARP].id,slot,q.texture?(q.residualGain??1):(q.fractalScale??FRACTAL_SCALE))
        buffers.getAttribute('aStyle').setXYZW(k,q.shape,q.width,q.warp,q.cloud)
        buffers.getAttribute('aTime').setXYZW(k,r.start,r.start+r.life,q.texture?q.tint:(q.fractal??0),seed(r.id))
        this.setParticleVariant(b,k,r)
        if(r.kind==='outline'){
          const base=b.outline!
          buffers.getAttribute('aRig').setXYZW(k,base.params.expand.duration,base.params.expand.easing==='easeOut'?1:0,
            base.variant.spin,base.variant.scaleX)
          buffers.getAttribute('aRig2').setXYZW(k,base.variant.scaleY,base.extent,0,0)
        }else if(r.kind==='ring'){
          buffers.getAttribute('aRig2').setXYZW(k,q.fieldHeight??.24,0,0,q.ringMotion==='field-volume'?2:q.ringMotion==='field'?1:0)
        }else if(r.kind==='spark'){
          // 程序粒子未来共用发射、运动、拖尾和材质；aRig2.w 选择发射模式，z 保存混合类型。
          buffers.getAttribute('aRig2').setXYZW(k,0,0,q.blend==='add'?1:0,q.particleMotion==='ember'?1:0)
        }else if(r.kind==='smoke'){
          buffers.getAttribute('aRig2').setXYZW(k,q.smokeRise??0,q.smokeRise!==undefined?1:0,0,q.smokeDensity??1)
        }else if(isEnergyKind(r.kind)){
          buffers.getAttribute('aRig').setXYZW(k,q.glow??ENERGY_DEFAULTS.glow,q.shards??ENERGY_DEFAULTS.shards,q.blend==='add'?1:0,isMagicKind(r.kind)?MAGIC_ID[r.kind]:0)
          if(isBeamKind(r.kind))this.writeBeam(buffers,k,r)
        }
      })
      const mat=b.mesh.material,u=mat.uniforms
      const ftx=isOutline?null:l.texture?getStudioTextures(l):null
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
    this.releaseStencilPasses(passCount)
    // Warm the common program with real instance attributes once per WebGL context.
    // Subsequent edits update geometry/instance buffers and uniforms, not source.
    if(groups.length && !this.effectProgramWarmed){
      this.gl.compile(this.scene,this.camera)
      this.effectProgramWarmed=true
    }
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
    for(let i=0;i<this.batchCount;i++){
      const b=this.meshes[i]
      let mask=0
      for(let k=0;k<b.rows.length;k++){
        const r=b.rows[k]
        if(!activeAt(r,time))continue
        visible++
        mask|=1<<k
        if(r.look.cloud>0 || (!r.look.texture && (r.look.fractal??0)>0))needsCloud=true
      }
      b.buffers.submit(mask)
      b.mesh.visible=mask!==0
      if(!mask)continue
      instances+=b.mesh.geometry.instanceCount
      if(b.stencil)startsPass(b.mesh.renderOrder,b.stencil)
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
    this.releaseStencilPasses(0)
    this.maskMat.dispose()
    this.planes.forEach(p=>p.dispose())
    this.cloud?.dispose()
    this.palettes?.dispose()
    disposeStudioTextures()
    this.gl.dispose()
  }
}
