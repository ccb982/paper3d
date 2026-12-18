import * as THREE from 'three'
import type { PresetId, Resolved } from '../presets'
import { StudioCloud } from '../cloud/StudioCloud'
import { disposeStudioTextures, getStudioTextures, getStencilGeometry } from '../studioTextures'
import { fragmentShader, vertexShader } from './studioShader'

const kindId: Record<PresetId,number> = { ribbon:0, ring:1, spark:2, smoke:3, decal:4, sheet:5 }
type Row = Resolved
type Batch = { rows: Row[]; particles: number; mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>; masks: THREE.Mesh[] }

export function particleCount(r: Row, lite: boolean) {
  if (r.kind !== 'smoke' && r.kind !== 'spark') return 1
  return lite ? Math.ceil(r.look.count * (r.kind === 'smoke' ? .4 : .55)) : r.look.count
}
export function compatible(a: Row,b: Row,lite: boolean) {
  return !a.look.stencil && !b.look.stencil && a.kind===b.kind && a.look.texture===b.look.texture
    && a.look.blend===b.look.blend && particleCount(a,lite)===particleCount(b,lite)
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
  private warning=''
  private shaderError=''
  constructor(canvas: HTMLCanvasElement) {
    this.gl=new THREE.WebGLRenderer({canvas,alpha:true,antialias:false,stencil:true,premultipliedAlpha:false})
    this.gl.debug.onShaderError=(gl,program,vs,fs)=>{
      this.shaderError=gl.getShaderInfoLog(vs)||gl.getShaderInfoLog(fs)||gl.getProgramInfoLog(program)||'着色器初始化失败'
      console.error(this.shaderError)
    }
    this.maskMat.forceSinglePass=true
    this.camera.position.z=2
    this.gl.setClearColor(0,0)
  }
  resize(w:number,h:number) {
    this.width=Math.max(1,Math.floor(w))
    this.height=Math.max(1,Math.floor(h))
    const dpr=Math.min(devicePixelRatio||1,this.lite?1:1.6)
    this.gl.setDrawingBufferSize(this.width,this.height,dpr)
    const aspect=this.width/this.height
    const span=1.24/this.zoom
    this.camera.top=span*Math.max(1,1/aspect)
    this.camera.bottom=-this.camera.top
    this.camera.right=span*Math.max(1,aspect)
    this.camera.left=-this.camera.right
    this.camera.updateProjectionMatrix()
  }
  private createBatch():Batch {
    const geo=new THREE.InstancedBufferGeometry()
    const material=new THREE.ShaderMaterial({
      uniforms:{
        uKind:{value:0}, uClock:this.clock, uParticles:{value:1}, uAspect:{value:1},
        uFtx:{value:false}, uBase:{value:null}, uResidual:{value:null}, uBox:{value:new THREE.Vector4()},
        uCur:this.cur, uPrev:this.prev, uBlend:this.blend, uCloud:this.cloudAvailable,
        uLite:{value:false}, uNoiseView:{value:false},
      }, vertexShader, fragmentShader, transparent:true, side:THREE.DoubleSide, depthWrite:false, depthTest:false,
      toneMapped:false, stencilWriteMask:0, stencilFuncMask:1, stencilFunc:THREE.EqualStencilFunc,
    })
    material.forceSinglePass=true
    const mesh=new THREE.Mesh(geo,material)
    mesh.frustumCulled=false
    this.scene.add(mesh)
    return {rows:[], particles:1, mesh, masks:[]}
  }
  /** 编辑改变时更新实例属性。一个引用占一条记录，由 divisor 让同组粒子共用。 */
  configure(rows:Row[],lite:boolean,zoom:number,noise:boolean) {
    if(lite!==this.lite || zoom!==this.zoom){
      this.lite=lite
      this.zoom=zoom
      this.resize(this.width,this.height)
    }
    this.showNoise=noise
    const groups:Row[][]=[]
    this.warning=''
    for(const r of rows) {
      if(r.muted) continue
      if((r.kind==='sheet'||r.look.texture)&&!getStudioTextures(r.look.texture)) {
        this.warning='有轨道缺少 FTX，请绑定纹理或重新导入原文件'
        continue
      }
      if(r.look.stencil&&!getStencilGeometry(r.look.stencil)){
        this.warning='模板图层缺少有效轮廓，请先在绘画页刷新区域'
        continue
      }
      const last=groups[groups.length-1]
      if(last && compatible(last[0],r,lite))last.push(r)
      else groups.push([r])
    }
    if(noise) groups.splice(0,groups.length,[{
      id:'cloud',kind:'sheet',start:-1,life:1000,x:0,y:0,scale:1,angle:0,
      look:{color:'#ffffff',opacity:1,shape:.44,power:1,blend:'normal',width:0,warp:0,cloud:1,tint:0}
    } as Row])
    while(this.meshes.length>groups.length) this.release(this.meshes.pop()!)
    groups.forEach((items,i)=>{
      const b=this.meshes[i]??(this.meshes[i]=this.createBatch())
      const first=items[0], l=first.look
      const n=particleCount(first,lite)
      b.rows=items
      b.particles=n
      const segments=first.kind==='ribbon'?(lite?36:72):first.kind==='ring'?(lite?64:112):1
      let plane=this.planes.get(segments)
      if(!plane) { plane=new THREE.PlaneGeometry(1,1,segments,1); this.planes.set(segments,plane) }
      const capacity=items.length
      const prev=b.mesh.geometry.getAttribute('aPose') as THREE.InstancedBufferAttribute|undefined
      if(!prev || prev.count!==capacity || prev.meshPerAttribute!==n ||
          b.mesh.geometry.index!==plane.index) {
        b.mesh.geometry.dispose()
        const geo=b.mesh.geometry=new THREE.InstancedBufferGeometry()
        geo.setIndex(plane.index)
        for(const attr of ['position','uv'])geo.setAttribute(attr,plane.getAttribute(attr))
        for(const attr of ['aPose','aColor','aStyle','aTime']) {
          geo.setAttribute(attr,new THREE.InstancedBufferAttribute(new Float32Array(4*capacity),4,false,n))
        }
        geo.setAttribute('aPower',new THREE.InstancedBufferAttribute(new Float32Array(capacity),1,false,n))
      }
      const geo=b.mesh.geometry
      geo.instanceCount=capacity*n
      items.forEach((r,k)=>{
        const {look:q}=r
        const rgb=parseInt(q.color.slice(1),16)
        const angle=r.angle*Math.PI/180
        geo.getAttribute('aPose').setXYZW(k,r.x,r.y,Math.cos(angle)*r.scale,Math.sin(angle)*r.scale)
        geo.getAttribute('aColor').setXYZW(k,(rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,q.opacity)
        geo.getAttribute('aPower').setX(k,q.power)
        geo.getAttribute('aStyle').setXYZW(k,q.shape,q.width,q.warp,q.cloud)
        geo.getAttribute('aTime').setXYZW(k,r.start,r.life,q.tint,seed(r.id))
      })
      for(const attr of ['aPose','aColor','aStyle','aTime','aPower'])geo.getAttribute(attr).needsUpdate=true
      const mat=b.mesh.material,u=mat.uniforms
      const ftx=l.texture?getStudioTextures(l.texture):null
      u.uKind.value=kindId[first.kind]
      u.uParticles.value=n
      u.uFtx.value=!!ftx
      u.uBase.value=ftx?.base??null
      u.uResidual.value=ftx?.residual??null
      u.uAspect.value=ftx ? ftx.width/ftx.height : 1
      if(ftx)u.uBox.value.set(...ftx.box)
      u.uLite.value=lite
      u.uNoiseView.value=noise
      mat.blending=l.blend==='add'?THREE.AdditiveBlending:THREE.NormalBlending
      b.mesh.renderOrder=i*3+1
      mat.stencilWrite=!!l.stencil
      mat.stencilRef=l.invert?0:1
      for(const mask of b.masks)this.scene.remove(mask)
      b.masks.length=0
      if(l.stencil) {
        // 绘制前翻转最低位，绘制后同一轮廓再翻一次，保留其他引用的缓冲。
        const stencil=getStencilGeometry(l.stencil)!
        for(const order of [0,2]){
          const mask=new THREE.Mesh(stencil,this.maskMat)
          mask.frustumCulled=false
          mask.renderOrder=i*3+order
          mask.position.set(first.x,first.y,0)
          mask.rotation.z=first.angle*Math.PI/180
          mask.scale.setScalar(first.scale*2)
          b.masks.push(mask)
          this.scene.add(mask)
        }
      }
    })
  }
  render(time:number,dt:number) {
    this.clock.value=time
    let visible=0, instances=0, needsCloud=this.showNoise
    for(const b of this.meshes) {
      let active=false
      for(const r of b.rows) if(time>=r.start && time<r.start+r.life) {
        visible++
        active=true
        if(r.look.cloud>0)needsCloud=true
      }
      b.mesh.visible=active
      if(active)instances+=b.mesh.geometry.instanceCount
      for(const m of b.masks)m.visible=active
    }
    if(needsCloud && this.initCloud){
      this.initCloud=false
      if(this.gl.extensions.has('EXT_color_buffer_float')){
        try {this.cloud=new StudioCloud(this.gl)}
        catch(err) {console.warn('天空云未启动',err)}
      }
    }
    if(this.cloud && needsCloud) {
      if(dt>0)this.cloud.update(dt)
      this.cur.value=this.cloud.cur
      this.prev.value=this.cloud.prev
      this.blend.value=this.cloud.blend
      this.cloudAvailable.value=true
    }
    this.gl.render(this.scene,this.camera)
    return {calls:this.gl.info.render.calls,visible,instances,
      warning:this.shaderError||this.warning||(!this.cloud && needsCloud?'浮点云场不可用，已保留主体轮廓':'')}
  }
  private release(b:Batch) {
    this.scene.remove(b.mesh,...b.masks)
    b.mesh.material.dispose()
    b.mesh.geometry.dispose()
  }
  dispose(){
    this.meshes.forEach(b=>this.release(b))
    this.maskMat.dispose()
    this.planes.forEach(p=>p.dispose())
    this.cloud?.dispose()
    disposeStudioTextures()
    this.gl.dispose()
  }
}
