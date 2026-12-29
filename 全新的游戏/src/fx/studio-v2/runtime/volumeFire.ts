/** Real-time procedural 3-D emissive density, integrated in the shared effect shader.
 * Geometry envelope and maximum ray samples are also used by the admission budget.
 * Not a fluid solver: buoyancy, turbulence and combustion are analytic approximations.
 */
export const FIRE_STEPS = Object.freeze({ lite:6, full:12 })
export function fireEnvelope(shape:number,width:number){
  return 4*(.46+.36*width)*(.49+.45*shape)
}
export const VOLUME_FIRE_GLSL = /* glsl */ `
vec4 fireHash4(vec4 n){
  n=fract(n*.1031);
  n*=n+33.33;
  return fract(n*(n+n));
}
// Smooth, continuous 3-D lattice; no additional noise resource or animation frames.
float fireNoise3(vec3 p){
  vec3 i=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  float k=dot(i,vec3(1.,157.,113.));
  vec4 a=fireHash4(k+vec4(0.,1.,157.,158.));
  vec4 b=fireHash4(k+vec4(113.,114.,270.,271.));
  vec4 q=mix(a,b,f.z);
  return mix(mix(q.x,q.y,f.x),mix(q.z,q.w,f.x),f.y);
}
// Elongated, tapering reacting gas lobes, joined at the foot, curled in x/z.
float fireTongue(vec3 p,vec2 center,float height,float radius,vec2 bend){
  float h=clamp(p.y/height,0.,1.);
  float r=radius*(.82+.24*smoothstep(0.,.20,h))*pow(max(.003,1.-h),.67);
  vec2 d=p.xz-center*mix(.22,1.,h*h)-bend*h;
  return min(1.-length(d*vec2(1.,1.17))/max(.015,r),(height-p.y)*9.);
}
float fireUnion(float a,float b,float softness){
  float blend=max(0.,softness-abs(a-b))/softness;
  return max(a,b)+.25*softness*blend*blend;
}
vec4 fireVolume(vec2 uv,float age,float seed,float cloud,float materialStrength){
  vec2 p=vec2((uv.x-.5)*1.24,uv.y*1.19-.055);
  float y=p.y;
  float h=clamp(y,0.,1.);
  float edge=smoothstep(-.038,.055,y)*(1.-smoothstep(.94,1.13,y))
    *(1.-smoothstep(.51,.615,abs(p.x)));
  if(edge<.001)return vec4(0.);
  float phase=seed*TAU;
  float flow=age*(1.42+.28*fract(seed*19.7));
  float lean=.13*h*sin(5.5*h-3.2*age+phase)+.035*sin(12.*h-6.*age+phase)*h;
  // Each tongue moves independently; fresh gas is advected upward through a 3-D field.
  float h0=.98+.075*sin(age*4.1+phase);
  float h1=.69+.105*sin(age*5.3+phase+2.1);
  float h2=.83+.11*sin(age*3.7+phase+4.5);
  vec2 b0=vec2(lean,.06*sin(5.*h-3.7*age+phase));
  vec2 b1=vec2(.06*sin(7.*h-4.2*age+phase+1.),.035);
  vec2 b2=vec2(.075*sin(6.*h-3.9*age+phase+4.),-.07);
  // Integrate directly through the local volume, without an extra UV remap.
  float depth=.50-.25*h;
  int steps=uLite?${FIRE_STEPS.lite}:${FIRE_STEPS.full};
  float ds=2.*depth/float(steps);
  float jitter=.5+.22*(fireNoise3(vec3(p*8.,phase))-.5);
  vec3 emission=vec3(0.);
  float trans=1.;
  for(int i=0;i<${FIRE_STEPS.full};i++){
    if(i>=steps||trans<.015)break;
    float z=depth-(float(i)+jitter)*ds;
    vec3 v=vec3(p.x,y,z);
    // Stable ellipsoidal source of hot gas. It is part of the same ray-integrated
    // volume, not a separate disk, texture or glow sprite.
    float sourceGas=exp(-dot(vec3(v.x/.225,(v.y-.06)/.105,v.z/.18),
                             vec3(v.x/.225,(v.y-.06)/.105,v.z/.18)));
    // Advected low/high frequency turbulence, true depth variation, narrow rising eddies.
    vec3 f=vec3(v.x*10.5,v.y*6.6-flow*6.6,v.z*9.5)+vec3(phase,phase*.7,phase*1.5);
    float n0=fireNoise3(f);
    float n1=fireNoise3(f*2.35+vec3(7.1,-flow*2.5,11.6));
    float turbulent=.68*(n0-.5)+.32*(n1-.5);
    v.x+=(n0-.5)*(.062+.19*h)+(cloud-.5)*materialStrength*.065;
    v.z+=(n1-.5)*(.08+.14*h);
    // Connected broad root divides into tapered, curling tongues instead of three
    // separate round columns. Smooth union avoids artificial seams between lobes.
    float field=fireUnion(fireTongue(v,vec2(-.03,.01),h0,.278,b0),
      fireUnion(fireTongue(v,vec2(-.24,-.075),h1,.194,b1),
          fireTongue(v,vec2(.22,.09),h2,.188,b2),.24),.31);
    field+=turbulent*(.44+.85*h);
    field=fireUnion(field,(sourceGas-.22)*1.55,.17);
    // Gas density is different from temperature. Irregular, folded combustion shell around
    // partially dark fuel pockets; no flat yellow disk or uniform interior opacity.
    float gas=smoothstep(-.14,.31,field)*edge;
    if(gas<.001)continue;
    float pockets=mix(smoothstep(.13,.82,.58*n0+.42*n1),.79,sourceGas*.78);
    float reaction=smoothstep(-.12,.30,field)*(1.-.67*smoothstep(.48,.91,field));
    float heat=clamp(.97-.57*h+.40*(n1-.5)+.15*(cloud-.5)*materialStrength,0.,1.);
    float burning=gas*(.42+.58*pockets)*(.42+.58*reaction);
    float opacity=1.-exp(-gas*(.20+.80*pockets)*ds*5.0);
    float source=burning/max(.025,gas);
    float red=(.47+.62*(1.-heat))*(.55+.45*reaction);
    float warm=smoothstep(.26,.79,heat)*(.33+.67*pockets);
    float hot=smoothstep(.61,.95,heat)*smoothstep(.18,.53,field)*(.09+.91*smoothstep(.28,.76,n1));
    hot=max(hot,.91*smoothstep(.24,.91,sourceGas)*(.82+.18*n1));
    emission+=trans*opacity*source*vec3(red,warm,hot*1.2);
    trans*=1.-opacity;
  }
  return vec4(emission,1.-trans);
}
`
