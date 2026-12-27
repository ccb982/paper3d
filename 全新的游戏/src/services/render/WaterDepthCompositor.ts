// World transparent/water composition. The scene still uses its original material
// programs, render order within each phase and opaque depth buffer.
// One water-only depth pass; two color phases split non-depth-writing transparent
// fragments by *screen pixel*, including instanced meshes spanning both sides.
import * as THREE from 'three';
import {sharedWaterMaterial} from '../map/WaterMaterial';
import {vramAdd,vramRemove} from '../debug/VramMeter';

type SortItem={material:THREE.Material;groupOrder:number;renderOrder:number;z:number;id:number};
type RenderObject=THREE.Object3D&{material?:THREE.Material|THREE.Material[];geometry?:THREE.BufferGeometry};
const MASK_GLSL = `uniform sampler2D uWorldWaterDepth;
uniform vec2 uWorldWaterSize;
uniform float uWorldWaterSide;
void worldWaterClip(){
  if(uWorldWaterSide==0.)return;
  vec2 uv=gl_FragCoord.xy/uWorldWaterSize;
  #if __VERSION__ >= 300
    float surface=texture(uWorldWaterDepth,uv).r;
  #else
    float surface=texture2D(uWorldWaterDepth,uv).r;
  #endif
  // Empty depth texels contain 1. Only actual water pixels split the fragments.
  bool behind=surface<1. && gl_FragCoord.z>surface+0.00000012;
  if((uWorldWaterSide<0. && !behind)||(uWorldWaterSide>0. && behind))discard;
}
`;
const MAIN=/void\s+main\s*\(\s*(?:void\s*)?\)\s*\{/;
function standardTransparent(a:SortItem,b:SortItem){
  return a.groupOrder-b.groupOrder||a.renderOrder-b.renderOrder||b.z-a.z||a.id-b.id;
}
function waterFirst(a:SortItem,b:SortItem){
  return Number(b.material===sharedWaterMaterial)-Number(a.material===sharedWaterMaterial)||standardTransparent(a,b);
}
// One active world composition at a time; uniforms are shared by every patched
// material, so a renderer recreation cannot wrap the same shader twice.
const patched=new WeakSet<THREE.Material>();
const depth={value:null as THREE.DepthTexture|null};
const size={value:new THREE.Vector2(1,1)};
const side={value:0};
const enum Phase {OpaqueOrCutout=0,Split=1,Overlay=2,Water=3}
export class WaterDepthCompositor{
  private readonly depthScene=new THREE.Scene();
  // Reuse the exact water vertex program and its live uniforms: waves, impact
  // displacement, water curtains/roof and moving geometry have identical depth.
  private readonly depthMaterial=new THREE.ShaderMaterial({
    vertexShader:sharedWaterMaterial.vertexShader,
    fragmentShader:'void main(){gl_FragColor=vec4(0.);}',
    uniforms:sharedWaterMaterial.uniforms,side:sharedWaterMaterial.side,
    depthTest:true,depthWrite:true,colorWrite:false,fog:false,toneMapped:false,
  });
  private readonly proxies:THREE.Mesh[]=[];
  private readonly materials=new Map<THREE.Material,Phase>();
  private splitCount=0;
  private readonly waters:THREE.Mesh[]=[];
  private target:THREE.WebGLRenderTarget|null=null;
  private readonly frustum=new THREE.Frustum();
  private readonly projection=new THREE.Matrix4();
  private readonly sphere=new THREE.Sphere();
  private readonly bufferSize=new THREE.Vector2();
  private readonly viewport=new THREE.Vector4();
  private readonly scissor=new THREE.Vector4();
  private readonly clearColor=new THREE.Color();
  private _active=false;
  get active(){return this._active;}
  get visibleWaterCount(){return this.waters.length;}

  constructor(private readonly renderer:THREE.WebGLRenderer){}

  private patch(material:THREE.Material){
    if(patched.has(material))return;
    patched.add(material);
    const original=material.onBeforeCompile,originalKey=material.customProgramCacheKey;
    material.onBeforeCompile=function(shader,renderer){
      original.call(this,shader,renderer);
      if(!MAIN.test(shader.fragmentShader))throw new Error('[water] fragment main required for world transparency');
      // Insertion before main preserves #version and precision declarations.
      shader.fragmentShader=shader.fragmentShader.replace(MAIN,m=>MASK_GLSL+m+'\nworldWaterClip();\n');
      shader.uniforms.uWorldWaterDepth=depth;
      shader.uniforms.uWorldWaterSize=size;
      shader.uniforms.uWorldWaterSide=side;
    };
    // A single reusable shader variant per existing material program, not per
    // phase, position, item, frame or water state. Preserve prior shader hooks.
    material.customProgramCacheKey=function(){
      return originalKey.call(this)+'|'+original.toString()+'|world-water-split-v1';
    };
    material.needsUpdate=true;
  }

  private collect(scene:THREE.Scene,camera:THREE.Camera){
    this.materials.clear();this.waters.length=0;this.splitCount=0;
    scene.updateMatrixWorld();camera.updateWorldMatrix(true,false);
    this.projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projection);
    scene.traverseVisible(object=>{
      if(!object.layers.test(camera.layers))return;
      const o=object as RenderObject;
      if(!o.material)return;
      if(o.material===sharedWaterMaterial&&o.geometry&&o.material.visible){
        // Match renderer culling, with a conservative allowance for displaced waves.
        const geo=o.geometry;if(!geo.boundingSphere)geo.computeBoundingSphere();
        if(geo.boundingSphere){
          this.sphere.copy(geo.boundingSphere).applyMatrix4(o.matrixWorld);this.sphere.radius+=1;
          if(o.frustumCulled&&!this.frustum.intersectsSphere(this.sphere))return;
        }
        this.waters.push(o as THREE.Mesh);
      }
      const mats=Array.isArray(o.material)?o.material:[o.material];
      for(const mat of mats){
        if(!mat.visible)continue;
        const prev=this.materials.get(mat);
        // Intentionally depth-independent overlays are not spatial surfaces.
        const overlay=mat.transparent&&!mat.depthTest&&o.renderOrder>=10;
        if(prev!==undefined){if(overlay&&prev===Phase.OpaqueOrCutout)this.materials.set(mat,Phase.Overlay);continue;}
        const phase=mat===sharedWaterMaterial?Phase.Water:mat.transparent&&mat.depthTest&&!mat.depthWrite?Phase.Split:overlay?Phase.Overlay:Phase.OpaqueOrCutout;
        if(phase===Phase.Split)this.splitCount++;
        this.materials.set(mat,phase);
      }
    });
  }

  private ensureTarget(){
    const renderer=this.renderer;
    renderer.getDrawingBufferSize(this.bufferSize);
    const w=Math.max(1,this.bufferSize.x),h=Math.max(1,this.bufferSize.y);
    if(!this.target){
      const depth=new THREE.DepthTexture(w,h,THREE.UnsignedIntType);
      depth.minFilter=depth.magFilter=THREE.NearestFilter;
      this.target=new THREE.WebGLRenderTarget(w,h,{format:THREE.RedFormat,depthBuffer:true,stencilBuffer:false,depthTexture:depth,minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter});
      this.target.texture.name='WorldWaterDepthColor';depth.name='WorldWaterDepth';
    }else if(this.target.width!==w||this.target.height!==h){this.target.setSize(w,h);}
    depth.value=this.target.depthTexture;
    size.value.set(w,h);
    vramAdd('water',this.target,w*h*5);
    return this.target;
  }

  private renderDepth(camera:THREE.Camera){
    const renderer=this.renderer,target=this.ensureTarget();
    for(let i=0;i<this.waters.length;i++){
      const source=this.waters[i];
      let proxy=this.proxies[i];
      if(!proxy){
        proxy=new THREE.Mesh(source.geometry,this.depthMaterial);
        proxy.matrixAutoUpdate=false;proxy.frustumCulled=false;
        this.proxies.push(proxy);this.depthScene.add(proxy);
      }
      proxy.geometry=source.geometry;proxy.matrix.copy(source.matrixWorld);proxy.matrixWorldNeedsUpdate=true;
      proxy.visible=true;proxy.layers.mask=camera.layers.mask;
    }
    for(let i=this.waters.length;i<this.proxies.length;i++)this.proxies[i].visible=false;
    // Clear full frame depth, then match the actual color viewport in pixels.
    target.viewport.set(0,0,target.width,target.height);target.scissorTest=false;
    renderer.setRenderTarget(target);
    renderer.autoClear=false;renderer.clear(false,true,false);
    target.viewport.copy(this.viewport).multiplyScalar(renderer.getPixelRatio()).floor();
    renderer.setRenderTarget(target);
    try{renderer.render(this.depthScene,camera);}
    finally{
      for(const proxy of this.proxies){proxy.visible=false;proxy.geometry=emptyGeometry;}
    }
  }

  render(scene:THREE.Scene,camera:THREE.Camera){
    const renderer=this.renderer;
    side.value=0;this._active=false;
    // The compositor owns only the on-screen world pass, never editor/FTX/cloud RTs.
    if(renderer.getRenderTarget()!==null||!sharedWaterMaterial.enabled){
      this.materials.clear();this.waters.length=0;
      renderer.render(scene,camera);return;
    }
    this.collect(scene,camera);
    if(!this.waters.length||!this.splitCount){
      renderer.render(scene,camera);return;
    }
    this._active=true;
    const autoClear=renderer.autoClear,infoReset=renderer.info.autoReset;
    const background=scene.background,scissorTest=renderer.getScissorTest(),matrixAuto=scene.matrixWorldAutoUpdate;
    renderer.getViewport(this.viewport);renderer.getScissor(this.scissor);
    renderer.getClearColor(this.clearColor);const clearAlpha=renderer.getClearAlpha();
    if(infoReset)renderer.info.reset();
    renderer.info.autoReset=false;scene.matrixWorldAutoUpdate=false;
    try{
      for(const [mat,phase] of this.materials)if(phase===Phase.Split)this.patch(mat);
      this.renderDepth(camera);
      renderer.setRenderTarget(null);renderer.setViewport(this.viewport);renderer.setScissor(this.scissor);renderer.setScissorTest(scissorTest);
      renderer.setClearColor(this.clearColor,clearAlpha);
      // Phase A: opaque and alpha-cutout/depth-writing sprites retain their
      // real scene depth; only behind-water translucent pixels pass the mask.
      side.value=-1;
      for(const [mat,phase] of this.materials)mat.visible=phase!==Phase.Water&&phase!==Phase.Overlay;
      renderer.autoClear=autoClear;renderer.render(scene,camera);
      // Phase B: water composites over behind pixels; then foreground-only
      // transparency. No depth clear, so terrain/solid sprite occlusion survives.
      side.value=1;scene.background=null;renderer.autoClear=false;
      for(const [mat,phase] of this.materials)mat.visible=phase!==Phase.OpaqueOrCutout;
      renderer.setTransparentSort(waterFirst);
      renderer.render(scene,camera);
    }finally{
      side.value=0;
      scene.background=background;scene.matrixWorldAutoUpdate=matrixAuto;
      for(const mat of this.materials.keys())mat.visible=true;
      renderer.setTransparentSort(null!); // Restore Three's native comparator.
      renderer.setRenderTarget(null);renderer.setViewport(this.viewport);renderer.setScissor(this.scissor);renderer.setScissorTest(scissorTest);
      renderer.setClearColor(this.clearColor,clearAlpha);
      renderer.autoClear=autoClear;renderer.info.autoReset=infoReset;
    }
  }
  dispose(){
    if(this.target){vramRemove('water',this.target);this.target.dispose();}
    if(depth.value===this.target?.depthTexture)depth.value=null;
    this.target=null;side.value=0;
    this.depthMaterial.dispose();this.depthScene.clear();this.proxies.length=0;
  }
}
const emptyGeometry=new THREE.BufferGeometry();
