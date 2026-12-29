import { WARP_MODES } from '../runtime/warpModes'

/** 全部样式使用同一组 UV，保持 FTX 底色、残差和程序形状对齐。 */
export const STUDIO_WARP_GLSL = /* glsl */ `
vec2 warpStudioUv(vec2 uv, float t, float amount, int mode){
  if(mode==${WARP_MODES.wave.id}) return warpDrawingUv(uv,t*2.,amount*.078,15.,-4.3,.36);
  vec2 warped=uv;
  if(mode==${WARP_MODES.heat.id}){
    float rise=sin(24.*uv.y-10.*t+5.*uv.x);
    float fine=sin(66.*uv.y-30.*t);
    warped+=amount*vec2(.079*rise+.028*fine,.032*rise);
  }else if(mode==${WARP_MODES.ripple.id}){
    vec2 p=uv-.5;
    float r=length(p);
    float wave=sin(r*36.-t*20.)*(1.-smoothstep(.36,.73,r));
    warped+=p*(.38*amount*wave);
  }else if(mode==${WARP_MODES.vortex.id}){
    vec2 p=uv-.5;
    float core=1.-smoothstep(.025,.64,length(p));
    warped=.5+turn((1.8+1.2*t)*amount*core*core)*p;
  }else if(mode==${WARP_MODES.slices.id}){
    float band=floor(14.*uv.y)+1.;
    float tick=floor(t*12.);
    float shift=fract(band*.618034+tick*(.38+fract(band*.2954)*.37))-.5;
    warped.x+=shift*.31*amount;
  }
  // 环带的 U=0 和 U=1 接在一起，新增样式在接缝旁收回原有坐标。
  return uKind==1?mix(uv,warped,smoothstep(0.,.1,min(uv.x,1.-uv.x))):warped;
}
`
