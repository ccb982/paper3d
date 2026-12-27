// Compile the real pooled material with the main framebuffer's program key,
// then issue a tiny offscreen draw to upload its geometry/textures. No visible
// effect, gameplay state, user input, or independent duplicate runtime.
import * as THREE from 'three';
import {prepareWorldTransparentMaterial} from '../../services/render/WorldWaterClip';
export class FxWarmupPass{
  readonly camera=new THREE.OrthographicCamera(-4,4,4,-4,.01,100);
  private readonly scene=new THREE.Scene();
  private readonly target=new THREE.WebGLRenderTarget(32,32,{depthBuffer:true,stencilBuffer:false});
  constructor(readonly renderer:THREE.WebGLRenderer,private world:THREE.Scene){
    this.camera.position.z=10;this.camera.updateMatrixWorld(true);
    this.scene.fog=world.fog;this.scene.environment=world.environment;
  }
  draw(objects:readonly THREE.Object3D[]){
    const gl=this.renderer;
    const roots=[...new Set(objects)];
    if(!roots.length)return;
    const saved=roots.map(object=>({object,parent:object.parent,visible:object.visible}));
    const target=gl.getRenderTarget(),viewport=gl.getViewport(new THREE.Vector4()),scissor=gl.getScissor(new THREE.Vector4());
    const scissorTest=gl.getScissorTest(),auto=gl.autoClear,clearColor=gl.getClearColor(new THREE.Color()),clearAlpha=gl.getClearAlpha(),infoReset=gl.info.autoReset;
    try{
      for(const {object} of saved){
        object.visible=true;this.scene.add(object);
        object.traverseVisible(node=>{
          const m=(node as THREE.Mesh).material;if(!m)return;
          for(const mat of Array.isArray(m)?m:[m])prepareWorldTransparentMaterial(mat);
        });
      }
      // Render-target outputColorSpace can differ from the screen. Compile the
      // real screen variant explicitly, without drawing into the user's screen.
      gl.setRenderTarget(null);gl.compile(this.scene,this.camera,this.world);
      gl.setRenderTarget(this.target);gl.autoClear=true;gl.info.autoReset=false;gl.setClearColor(0,0);
      gl.render(this.scene,this.camera);
    }finally{
      for(const {object,parent,visible} of saved){object.visible=visible;if(parent)parent.add(object);else this.scene.remove(object);}
      gl.setRenderTarget(target);if(!target){gl.setViewport(viewport);gl.setScissor(scissor);gl.setScissorTest(scissorTest);}
      gl.setClearColor(clearColor,clearAlpha);gl.autoClear=auto;gl.info.autoReset=infoReset;
    }
  }
  dispose(){this.target.dispose();}
}
