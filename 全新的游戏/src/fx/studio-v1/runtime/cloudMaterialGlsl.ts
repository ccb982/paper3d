// Shared optical material response, separate from effect geometry.
// Receives the existing cloud sample; no texture reads, uniforms, or program variants.
export const CLOUD_MATERIAL_GLSL = /* glsl */ `
float cloudGrain(float n){return smoothstep(.035,.965,n);}
float cloudVein(float n){return 1.-smoothstep(.035,.22,abs(n-.52));}
// An opt-in density for ghost layers and trails. No additional sampling.
float cloudFill(float grain,float strength){
  return (.20+.80*smoothstep(.09,.86,grain))*sat(strength);
}
vec3 cloudPigment(vec3 ink,float grain,float vein,float strength){
  float luma=dot(ink,vec3(.299,.587,.114));
  vec3 mid=mix(ink,vec3(luma),.28);
  vec3 shadow=max(vec3(0.),mid*.43+(ink.brg-ink.gbr)*.055);
  vec3 pale=mix(mid,vec3(1.),.32);
  vec3 pigment=mix(shadow,mid,smoothstep(.03,.59,grain));
  pigment=mix(pigment,pale,smoothstep(.35,1.,grain));
  // Very small neutral ridge; never replace the user's main hue with the cloud color.
  pigment=mix(pigment,pale,vein*.075);
  return mix(ink,pigment,sat(strength)*.94);
}
// Straight-alpha composition of two optical layers in a single fragment.
// The auxiliary layer has its own opacity; do not multiply a faint pigment by itself.
vec4 cloudComposite(vec3 mainColor,float mainAlpha,vec3 auxColor,float auxAlpha){
  float a=mainAlpha+auxAlpha*(1.-mainAlpha);
  vec3 light=mainColor*mainAlpha+auxColor*auxAlpha*(1.-mainAlpha);
  return vec4(light/max(.0001,a),a);
}
`
