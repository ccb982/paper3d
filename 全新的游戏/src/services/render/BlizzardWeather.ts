import { Color, Mesh, MeshStandardMaterial, Vector2, Vector3, Vector4, type Object3D } from 'three';

/** Shared by the sky, terrain and both water passes. x = wind, y = snow cover, z = ice. */
// seconds, storm deck, directional gust, whiteout pulse (all visual only).
export const squall={value:new Vector4()};
export const winter = { value:new Vector3() };
// XY tracks the player, Z is the geometry fade radius, W is the remaining
// valley cover after the front has passed. Never drives cold damage or water.
export const groundSnow={value:new Vector4()};
export const winterRange = { value:new Vector2(80,200) };
export const winterSky = { value:new Color() };

// Standard materials share a snow cap on upward faces and lighter frost on the sides.
const prepared=new WeakSet<MeshStandardMaterial>();
export function frostSurface(mat:MeshStandardMaterial){
  if(prepared.has(mat))return;
  prepared.add(mat);
  const original=mat.onBeforeCompile,key=mat.customProgramCacheKey();
  mat.onBeforeCompile=function(shader,renderer){
    original.call(this,shader,renderer);
    shader.uniforms.uWinter=winter;
    shader.uniforms.uWinterSky=winterSky;
    shader.fragmentShader='uniform vec3 uWinter, uWinterSky;\n'+shader.fragmentShader.replace(
      '#include <opaque_fragment>',`
        if(uWinter.y>.001){
          vec3 facing=inverseTransformDirection(normal,viewMatrix);
          float cap=smoothstep(.1,.92,facing.y);
          float cover=uWinter.y*(.14+.62*cap);
          vec3 flake=vec3(.58,.78,.97)*(.25+.75*uWinterSky.g);
          outgoingLight=mix(outgoingLight,flake*(.46+.47*cap),cover);
        }
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey=()=>key+'|snow-cover';
}
export function frostModel(root:Object3D){
  root.traverse(o=>{
    if(!(o instanceof Mesh))return;
    for(const m of Array.isArray(o.material)?o.material:[o.material]){
      if(m instanceof MeshStandardMaterial&&!m.transparent)frostSurface(m);
    }
  });
}
