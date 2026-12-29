import type { Form } from './forms'

export const FRACTAL_SCALE = .52
// Intensity and feature size, in local space. Existing projects opt in per unit or per track.
export const grainDefaults: Record<Form,[number,number]> = {
  arc:[.41,.46], 'shock-jet':[.54,.49], frost:[.46,.30], splash:[.64,.55], helix:[.56,.56],
  'hex-shell':[.44,.36], fault:[.96,.47], chips:[.87,.74], petals:[.52,.80], bubbles:[.39,.74],
}

export const FRACTAL_GLSL = /* glsl */ `
// Smooth lattice interpolation. Four corners in parallel, no texture or random frame index.
float inkNoise(vec2 p){
  vec2 cell=floor(p), f=fract(p);
  f=f*f*f*(f*(f*6.-15.)+10.);
  vec4 x=cell.x+vec4(0.,1.,0.,1.);
  vec4 y=cell.y+vec4(0.,0.,1.,1.);
  vec4 a=fract(x*.1031+y*.11369);
  vec4 b=fract(x*.13787-y*.0973);
  a+=b*(a+19.19);
  vec4 corners=fract(a*(a+b));
  vec2 rows=mix(corners.xz,corners.yw,f.x);
  return mix(rows.x,rows.y,f.y)*2.-1.;
}

// Base octave carries pigment. Subsequent rotated octaves cut veins in it.
// Stop before an octave becomes smaller than the pixel footprint.
vec2 materialFbm(vec2 uv,float size,float seed,bool lite){
  vec2 p=uv*exp2(4.1-3.25*size)+vec2(23.71,71.38)*seed;
  float footprint=max(length(dFdx(p)),length(dFdy(p)));
  vec2 sum=vec2(0.);
  float weight=.60;
  for(int layer=0;layer<4;layer++){
    if((lite&&layer>=2)||footprint>=.93)break;
    float sampleValue=inkNoise(p);
    float gain=weight*(1.-smoothstep(.34,.93,footprint));
    sum+=gain*vec2(sampleValue,.56-abs(sampleValue));
    p=mat2(1.63,1.21,-1.21,1.63)*p+vec2(9.7,-5.3);
    footprint*=2.03;
    weight*=.55;
  }
  return sum;
}

// Flow follows the local material. A rotating stone or petal keeps its grain attached.
vec2 grainCoordinates(vec2 uv,vec2 p,float t,float a){
  if(uKind==1)return vec2(cos(uv.x*TAU),sin(uv.x*TAU))*(.58+.42*uv.y);
  if(uKind==0||uKind==2||uKind==9)return uv*vec2(1.6,.55)-vec2(.65*t,0.);
  if(uKind==3)return turn(a*.46)*p*.68-vec2(0.,a*.32);
  if(uKind==7||uKind==10||uKind==13)return p*vec2(.87,.49)-vec2(0.,1.93*t);
  if(uKind==8)return vec2(vBase.x+.5*vOutline.x-t,vBase.y*1.47);
  if(uKind==12)return p-vec2(0.,1.1*t);
  if(uKind==14)return turn(.22*t)*p;
  if(uKind==15)return p*vec2(1.04,.64)/(1.+.61*t)-vec2(0.,.51*t);
  if(uKind==16)return vec2(p.x+.18*sin(p.y*4.-6.*t),p.y-1.37*t);
  if(uKind==17)return p*(1.+.37*dot(p,p));
  if(uKind==18)return p*vec2(1.36,.89);
  return p*.5;
}
`
