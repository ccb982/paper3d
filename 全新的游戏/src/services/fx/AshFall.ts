import * as THREE from 'three';
import {hash2} from '../map/TerrainNoise';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';

/** Screen-size limited flakes of soot in a camera-relative world volume.
 * A minority are still glowing when they descend from the hot plume. */
export function ashFall(){
  const count=MOBILE_RUNTIME?460:1450;
  const pos=new Float32Array(count*3);
  for(let i=0;i<pos.length;i++)pos[i]=hash2(i,52,759);
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.BufferAttribute(pos,3));
  const m=new THREE.ShaderMaterial({
    uniforms:{uAsh:{value:new THREE.Vector2()}},
    transparent:true,depthWrite:false,
    vertexShader:`
      uniform vec2 uAsh;
      varying vec4 vAsh;
      void main(){
        float age=uAsh.y,seed=position.x*711.;
        vec3 w=vec3(2.4+position.x,-1.4-position.y,-.53);
        vec3 p=position*30.+w*age+vec3(1.2*cos(seed+age),sin(seed+age*2.)*.44,sin(seed+age*.75));
        p=mod(p-cameraPosition+15.,30.)-15.;
        vec3 eye=mat3(viewMatrix)*p;
        float d=length(p);
        float lit=step(.84,position.z)*(1.-smoothstep(40.,120.,age));
        float flicker=.3+.7*abs(sin(seed+age*3.));
        float fade=smoothstep(.4,3.,d)*(1.-smoothstep(9.,15.,d));
        vAsh=vec4(mix(vec3(.053,.046,.05),vec3(1.,.28+.36*flicker,.046),lit),fade*flicker*uAsh.x);
        gl_Position=projectionMatrix*vec4(eye,1.);
        gl_PointSize=clamp((8.+22.*position.z+19.*lit)/max(.8,d),1.,12.);
      }`,
    fragmentShader:`
      varying vec4 vAsh;
      void main(){
        vec2 p=gl_PointCoord*2.-1.;
        gl_FragColor=vec4(vAsh.rgb,vAsh.a*(1.-smoothstep(.02,1.,dot(p,p))));
      }`,
  });
  const points=new THREE.Points(g,m);
  points.name='meteor:fallout';points.frustumCulled=false;points.renderOrder=9;
  points.visible=false;return points;
}
