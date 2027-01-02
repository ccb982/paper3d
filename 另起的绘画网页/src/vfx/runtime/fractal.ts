import type { Form } from './forms.ts'

export const FRACTAL_SCALE = .52
// Shared dynamic cloud intensity and feature size, in local space. Existing projects opt in per unit or per track.
export const grainDefaults: Record<Form,[number,number]> = {
  arc:[.41,.46], 'shock-jet':[.54,.49], frost:[.46,.30], splash:[.64,.55], helix:[.56,.56],
  'hex-shell':[.44,.36], fault:[.96,.47], chips:[.87,.74], petals:[.52,.80], bubbles:[.39,.74],
}

export const CLOUD_GRAIN_COORDS_GLSL = /* glsl */ `
// Coordinate mapping only. No independent noise generation: the existing dynamic cloud provides the material.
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
  if(uKind==22)return turn(.13*a-.4*length(p))*p;
  return p*.5;
}
`
