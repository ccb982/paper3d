// Runtime-only world-space ABI adapter. The released shape and shading code stay frozen.
import {runtimeVertexShader} from './studioRuntimeShader';
import {fragmentShader} from '../../studio-v6/preview/studioShader';
const pose='gl_Position=projectionMatrix*modelViewMatrix*vec4(q,position.z+fieldLift*length(aPose.zw),1.);';
if(!runtimeVertexShader.includes(pose)||!fragmentShader.includes('uniform float uMaterialSeed;'))
  throw new Error('[fx] incompatible Studio world-instance shader ABI');
export const worldVertexShader=runtimeVertexShader
  .replace('attribute vec4 aPose;',`attribute vec4 aPose;
attribute vec3 aWorldOrigin;
attribute vec3 aWorldRight;
attribute vec3 aWorldUp;
attribute float aReleaseSeed;
varying float vReleaseSeed;`)
  .replace('void main() {','void main() { vReleaseSeed=aReleaseSeed;')
  .replace(pose,`vec4 studioView=viewMatrix*vec4(aWorldOrigin+aWorldRight*q.x+aWorldUp*q.y+normalize(cross(aWorldRight,aWorldUp))*length(aWorldRight)*fieldLift*length(aPose.zw),1.);
    // Endpoint illumination is a visual layer on the selected character sprite.
    // Bias its render depth slightly, without moving its actual world anchor.
    // Depth testing stays enabled: scenery can still occlude it.
    if(uKind==8&&(aRig.w==1.||aRig.w==4.)){
      float d=max(0.,-studioView.z);
      float bias=min(.14,d*.04);
      if(abs(projectionMatrix[3][3])<.5) studioView.xyz*=1.-bias/max(.001,d);
      else studioView.z+=bias;
    }
    gl_Position=projectionMatrix*studioView;`);
export const worldFragmentShader=fragmentShader.replace('uniform float uMaterialSeed;','varying float vReleaseSeed;').replace(/uMaterialSeed/g,'vReleaseSeed')
  // Fade the outer edge of cropped runtime core quads; leave all authored
  // internal beam shading intact, including endpoint shape and cloud detail.
  .replace('if(uKind!=8)coverage*=smoothstep(0.,.068,margin.x)*smoothstep(0.,.085,margin.y);',
    'if(uKind!=8)coverage*=smoothstep(0.,.068,margin.x)*smoothstep(0.,.085,margin.y); else if(int(vPhase.y+.5)==2)coverage*=smoothstep(0.,.10,margin.y);');
