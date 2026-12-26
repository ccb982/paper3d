// Runtime-only world-space ABI adapter. The released shape and shading code stay frozen.
import {vertexShader,fragmentShader} from '../../studio-v1/preview/studioShader';
const pose='gl_Position=projectionMatrix*modelViewMatrix*vec4(q,0.,1.);';
if(!vertexShader.includes(pose)||!fragmentShader.includes('uniform float uMaterialSeed;'))
  throw new Error('[fx] incompatible Studio world-instance shader ABI');
export const worldVertexShader=vertexShader
  .replace('attribute vec4 aPose;',`attribute vec4 aPose;
attribute vec3 aWorldOrigin;
attribute vec3 aWorldRight;
attribute vec3 aWorldUp;
attribute float aReleaseSeed;
varying float vReleaseSeed;`)
  .replace('void main() {','void main() { vReleaseSeed=aReleaseSeed;')
  .replace(pose,'gl_Position=projectionMatrix*viewMatrix*vec4(aWorldOrigin+aWorldRight*q.x+aWorldUp*q.y,1.);');
export const worldFragmentShader=fragmentShader.replace('uniform float uMaterialSeed;','varying float vReleaseSeed;').replace(/uMaterialSeed/g,'vReleaseSeed');
