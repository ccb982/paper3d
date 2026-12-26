// Shared optical material response, separate from effect geometry.
// Receives the existing cloud sample; no texture reads, uniforms, or program variants.
export const CLOUD_MATERIAL_GLSL = /* glsl */ `
float cloudGrain(float n){return smoothstep(.035,.965,n);}
float cloudVein(float n){return 1.-smoothstep(.035,.22,abs(n-.52));}
// An opt-in density for ghost layers and trails. No additional sampling.
float cloudFill(float grain,float strength){
  return smoothstep(.11,.88,grain)*sat(strength);
}
vec3 cloudPigment(vec3 ink,float grain,float vein,float strength){
  float luma=dot(ink,vec3(.299,.587,.114));
  vec3 mid=mix(ink,vec3(luma),.28);
  vec3 shadow=max(vec3(0.),mid*.57+(ink.brg-ink.gbr)*.055);
  vec3 pale=mix(mid,vec3(1.),.23);
  vec3 pigment=mix(shadow,mid,smoothstep(.03,.59,grain));
  pigment=mix(pigment,pale,smoothstep(.35,1.,grain));
  // Very small neutral ridge; never replace the user's main hue with the cloud color.
  pigment=mix(pigment,pale,vein*.075);
  return mix(ink,pigment,sat(strength)*.88);
}
`
