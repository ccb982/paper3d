// One transparent quad. The shared cloud deforms the plasma only, leaving the
// occulting disc and its luminous limb sharp. All hues derive from the unit ink.
export const ECLIPSE_GLSL = /* glsl */ `
vec4 eclipse(vec2 p,float t,float seconds,float shape,float width,float seed,vec3 ink,float noise,float opacity){
  float r=length(p);
  float rad=.23+.31*shape;
  float d=r-rad;
  float a=atan(p.y,p.x+.00001);
  float spin=seconds*.23+seed*TAU;
  float breathing=.5+.5*sin(seconds*2.2+seed*TAU);
  float flare=dot(p,vec2(.85,.527))/max(.001,r);
  float light=.5+.5*flare;
  float side=square(light);
  float rim=facet(-d);
  float hotWidth=.004+.009*side+.002*breathing;
  float edge=lineAt(d,hotWidth);
  float bloom=peak(d,720.)*(.58+.42*side);
  // Shear the outer flames. Short high-frequency filaments sweep opposite
  // the slow prominences, using the same density sample as the inner face.
  float x=max(0.,d);
  float flow=a+.62*x+.12*noise;
  float tongue=sin(9.*flow-spin*3.)+.58*sin(17.*flow+spin*5.);
  float threads=square(.5+.5*sin(71.*flow-1.5*tongue+spin*4.));
  float sweep=.5+.5*sin(4.*flow+spin*2.);
  float h=(.06+.26*width)*(.48+.27*sweep+.1*tongue+.15*threads+.32*noise);
  float plasma=1.-smoothstep(.0,max(.012,h),x);
  float lip=peak(x-.49*h,8200.)*(.24+.76*threads);
  float skirt=(plasma*(.72+.36*threads)+lip*.34)*(.74+.42*noise);
  float veil=peak(d,46.)*(.48+.38*side+.18*noise);

  // Two thin, offset orbits break into flecks. Their phases meet at +/- pi.
  float band=d-.058-.018*sin(a*2.-spin);
  float cut=smoothstep(-.07,.16,sin(a*5.+spin*1.5)+.31*sin(13.*a-spin));
  float wire=lineAt(band,.0014)*cut+lineAt(band-.032,.0009)*sweep*cut;
  float lane=fract((a+.41*spin)/TAU)*43.;
  float id=floor(lane);
  float size=fract(id*.618034+seed);
  float spread=.065+.22*size+.023*sin(seconds*1.6+id);
  float chip=abs(fract(lane)-.5-.53*(d-spread));
  float vane=chip*(.26+.25*size)+abs(d-spread);
  float gate=smoothstep(.0,.12,vEnergy.y-fract(id*.372+seed));
  // Pixel width comes from the continuous disc, never across a sector seam.
  float aa=max(.001,fwidth(r));
  float plane=vane-.015-.064*square(size);
  float shard=gate*(1.-smoothstep(-aa,aa,plane));
  float bevel=shard*(1.-smoothstep(.003,.003+aa,abs(plane+.004)))*step(fract(lane),.5);
  vec2 fleck=abs(vec2((fract(lane)-.27)*11.,(d-.155-spread)*53.));
  float sparks=gate*(1.-smoothstep(.6,1.+aa*46.,fleck.x+fleck.y+21.*fleck.x*fleck.y));
  // A grazing, asymmetric solar glint with thin anamorphic streaks.
  vec2 star=p-rad*vec2(.85,.527);
  float glimmer=(glint(star/vec2(.49,.16))+peak(length(star),540.)+
    .52*peak(star.y,58000.)*falloff(star.x*1.67))*(.61+.39*breathing);
  float glow=vEnergy.x;
  float corona=(.7*skirt+glow*veil+wire*.85)*(1.-rim);
  float inside=peak(d,115.)*(.08+.45*side+.19*noise)+.045*(1.+noise);
  vec3 coal=ink*ink;
  vec3 warm=clamp(ink+.57*ink.rgb*(1.-ink)+.28*ink.brg,0.,1.);
  vec3 base=mix(ink*(.29+.61*plasma)+coal*.24,ink*inside+vec3(.024),rim);
  base=mix(base,coal*.045,shard);
  vec3 lit=mix(ink,warm,light)*bloom*(.81+glow*.93)+warm*wire*.68;
  float white=edge*(.38+.6*side)+.94*glimmer*glow+bevel*.93+sparks;
  vec3 color=base+lit+mix(warm,vec3(1.),sat(white))*white;
  float alpha=sat(max(rim,corona+edge+bloom*.8)+shard+sparks+glimmer*glow);
  float fade=smoothstep(.0,.085,t)*(1.-smoothstep(.74,1.,t));
  return vec4(min(vec3(1.),color*vPower),opacity*alpha*fade*(1.-smoothstep(.82,.99,r)));
}
`
