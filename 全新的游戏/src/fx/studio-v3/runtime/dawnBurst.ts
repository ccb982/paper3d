// Shared by the studio preview and the in-game billboard. Times are fractions
// of one track. The flash dies before the red pressure fronts become visible.
export const DAWN_BURST_GLSL = /* glsl */ `
float dawnRand(vec2 p) {
  vec3 q=fract(p.xyx*vec3(.1031,.1030,.0973));
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
float dawnNoise(vec2 p) {
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(dawnRand(i),dawnRand(i+vec2(1,0)),f.x),
             mix(dawnRand(i+vec2(0,1)),dawnRand(i+1.),f.x),f.y)-.5;
}
// Broken, off-centre silhouettes. The bevel on one side travels with the tip.
float dawnThorn(vec2 p,vec2 dir,float size,float width,float kink,float aa) {
  float x=dot(p,dir),y=dot(p,vec2(-dir.y,dir.x));
  float u=sat(x/size);
  float crease=max(0.,1.-abs(u-.58)*5.);
  float shoulder=max(0.,1.-abs(u-.35)*6.);
  y+=kink*(u*(1.-u)*3.-.56*crease+.45*shoulder+.21*sin(11.*u));
  float edge=width*(1.-u)*(1.-u*.56)*(1.-.68*crease*step(0.,y)+.19*shoulder);
  return 1.-smoothstep(-aa,aa,max(max(-x,x-size),abs(y)-edge));
}
// Premultiplied internally, converted back to the shared straight-alpha output.
void dawnOver(inout vec4 c,vec3 color,float opacity) {
  float a=sat(opacity);
  c=c*(1.-a)+vec4(color,1.)*a;
}
float dawnBand(float x,float w,float aa) {
  return 1.-smoothstep(0.,w+aa,abs(x));
}
// Bright drops detach from the white core and narrow to points as they depart.
float dawnDrop(vec2 p,vec2 dir,float d,float len,float w,float aa) {
  float u=dot(p,dir)-d;
  float side=abs(dot(p,vec2(-dir.y,dir.x)));
  float outline=max(abs(u)-len,side-w*(.89+.08*u/len-.8*square(u/len)));
  return 1.-smoothstep(-aa,aa,outline);
}
vec4 dawnBurst(vec2 p,float t,float width,float seed,vec3 ink,float alpha,float cloud) {
  float r=length(p);
  float aa=clamp(.52*length(fwidth(p)),.001,.032);
  if(r>1.||(t>.6&&r>.86))return vec4(0.);
  float glow=vEnergy.x,shards=vEnergy.y;
  float w=.52+.88*width;
  float a=atan(p.y,p.x+.00001);
  vec2 dir=p/max(r,.001);
  vec3 cold=ink.bgr;
  vec3 soot=ink*.031+cold*.065;
  vec3 white=mix(ink,vec3(1.),.88);
  vec4 c=vec4(0.);
  float hot=1.-smoothstep(.04,.18,t);
  float fire=1.-smoothstep(.047,.109,t);
  float push=1.-square(1.-sat(t/.22));
  float reach=(.62+.38*push+.055*t)*mix(.4,1.,smoothstep(.003,.052,t));
  float decay=1.-smoothstep(.34,.71,t);
  float bloom=1.-smoothstep(.364,.851,t);
  vec2 st=p/(.51+.83*push+.27*t);
  float f=dawnNoise(14.*st+seed*11.+t);
  float flecks=dawnNoise(43.*st-seed*7.);
  float fog=f+.5*flecks+.3*cloud;
  if(!uLite)fog+=.22*dawnNoise(101.*st+seed*29.);
  // Offset the two sides vertically like a pressure wave rolling on the ground.
  vec2 slope=vec2(p.x,p.y*1.14-p.x*.078);
  float rho=length(slope);
  float edge=rho+.012*sin(3.*a+2.*t)+.006*sin(7.*a)+.006*f;
  float rush=smoothstep(.051,.125,t)*(1.-smoothstep(.164,.396,t));
  float wave=.138+.46*(1.-square(1.-sat(t/.405)));
  float rim=edge-wave;
  float body=1.-smoothstep(.16,.49+.12*t,rho+.125*fog);
  dawnOver(c,ink*.63,(.46+.31*hot)*bloom*(1.-smoothstep(.12,.72,r+.063*fog)));
  dawnOver(c,soot,(.92+.19*fog)*smoothstep(.076,.225,t)*bloom*body);
  dawnOver(c,cold*.28,rush*.38*dawnBand(rim,.145*w,aa));

  // Three long forks above the impact, a broad barb to the left and torn
  // secondary tips. Keep their directions fixed across seeds and quality levels.
  vec2 q=p/reach;
  if(t<.71){
    float blur=.008+aa;
    float big=dawnThorn(q,vec2(-.985,-.173),.982,.151,-.022,blur);
    big=max(big,dawnThorn(q,vec2(-.996,-.088),.70,.119,-.034,blur));
    big=max(big,dawnThorn(q,vec2(-.039,.999),.89,.169,.027,blur));
    big=max(big,dawnThorn(q,vec2(.363,.932),.90,.159,-.022,blur));
    big=max(big,dawnThorn(q,vec2(.554,.833),.93,.179,.039,blur));
    big=max(big,dawnThorn(q,vec2(.452,.892),.719,.12,.017,aa));
    big=max(big,dawnThorn(q,vec2(-.808,.589),.68,.055,.038,aa));
    big=max(big,dawnThorn(q,vec2(.146,-.989),.59,.088,-.043,aa));
    big=max(big,dawnThorn(q,vec2(-.44,-.898),.57,.048,.009,aa));
    float barb=dawnThorn(q,vec2(.998,.063),.676,.111,.034,aa);
    barb=max(barb,dawnThorn(q,vec2(-.918,-.396),.799,.125,-.034,aa));
    barb=max(barb,dawnThorn(q,vec2(-.816,-.578),.411,.051,.024,aa));
    barb=max(barb,dawnThorn(q,vec2(.811,-.585),.49,.036,-.016,aa));
    float redLight=hot*(1.-smoothstep(.05,.69,r));
    dawnOver(c,soot+ink*(.92*redLight+.12+.26*f),big*(1.-smoothstep(.206,.514,t))*.97);
    dawnOver(c,soot+ink*(.062+.64*redLight+.11*f),barb*decay);
  }
  // Cold front and trailing folds recede independently of the inner blast.
  float fold=rim+.021+.031*sin(a*3.+t*8.);
  float sweep=sat(.59+.52*cos(a*2.+1.3-t*6.)+.22*sin(a*3.)+.16*fog);
  vec3 violet=mix(cold*.32,white,.32*hot+.21);
  dawnOver(c,cold*.26,rush*(.33+.60*sweep)*dawnBand(rim,.081*w,aa));
  dawnOver(c,violet,rush*(.19+.74*sweep)*dawnBand(rim,(.018+.022*sweep)*w,aa));
  dawnOver(c,violet,rush*(.42+.41*cos(a*3.))*dawnBand(fold,.014*w,aa));

  // Discontinuous radial facets and patches of backlight between shadow shards.
  // A smooth periodic outline would read as petals as the shock front passes.
  float lobes=dawnNoise(dir*3.5+seed*3.+r*2.9-t);
  float fracture=uLite?flecks:dawnNoise(dir*7.7+seed*5.-r*4.);
  float flare=.096+.124*push;
  float boundary=r-flare*(.76+.79*lobes+.39*fracture+.31*fog);
  float glint=smoothstep(.033,.103,t)*(1.-smoothstep(.163,.332,t));
  float embers=1.-smoothstep(.29,.675,t);
  float broken=sat(.26+lobes*1.36+.92*fog+.34*sin(a*5.+1.4));
  float backlight=dawnBand(r-flare,.149*w,aa);
  dawnOver(c,mix(cold*.22,white,.094),backlight*embers*(.49+.56*fog));
  dawnOver(c,mix(cold,white,.75),backlight*glint*broken);
  float flashRim=dawnBand(boundary,.047*w,aa)*sat(.26+fog+.4*cos(6.*a));
  dawnOver(c,white,glint*flashRim);
  float dark=(1.-smoothstep(-aa,.026+aa,boundary))*(1.-smoothstep(.31,.56,t));
  dawnOver(c,soot*.71+ink*(.057+.22*fog+.87*hot),dark);
  float debris=dawnThorn(q,vec2(.76,.65),.366,.073,-.062,aa);
  debris=max(debris,dawnThorn(q,vec2(-.73,.684),.392,.089,.047,aa));
  debris=max(debris,dawnThorn(q,vec2(.40,-.917),.325,.074,.016,aa));
  debris=max(debris,dawnThorn(q,vec2(-.997,.079),.305,.051,.033,aa));
  dawnOver(c,soot*.46+ink*(.06+.11*fog),debris*embers*(1.-hot)*.78);
  // Fractured chips are pushed sideways into the wake, opening small
  // windows of light through the core as the forward barbs pull apart.
  float sector=a*(13./TAU)+.5+seed*.37+.48*t;
  float h0=dawnRand(vec2(floor(sector),seed));
  float h1=dawnRand(vec2(seed+2.,floor(sector)));
  float chipX=fract(sector)-.32-.3*h1+(h0-.48)*(r-.22)*2.;
  float chipY=r-(.065+.118*push+(.08+.16*h0)*t+.061*h1);
  float plane=max(-chipY-.029+.045*chipX,
    abs(chipX)*.34+chipY*(.43+.48*h1)-(.012+.049*h0));
  float chip=(1.-smoothstep(-aa,aa,plane))*smoothstep(.06,.16,t)*embers;
  chip*=smoothstep(.14,.49,h0)*(1.-smoothstep(.29+.18*h1,.59,t));
  dawnOver(c,soot+ink*.06,chip*(.36+.44*h0));
  dawnOver(c,mix(cold*.24,white,.16),chip*sat(.18-chipX*2.+fog)*.51);
  // Two opposed, tapered red crescents. A wide black wake follows the short
  // edge of each arc, leaving gaps between them throughout the expansion.
  float u=sat((t-.222)/.572);
  float front=.255+.322*(1.-square(1.-u));
  float orient=.87-.53*u+.17*p.y;
  vec2 arcDir=vec2(cos(orient),sin(orient));
  float facing=dot(dir,arcDir);
  float arc=smoothstep(.306,.984,abs(facing));
  float red=smoothstep(.225,.329,t)*(1.-smoothstep(.394,.765+.041*facing,t));
  float drift=sin(2.*a-2.7*u);
  float offset=rho-front+.014*sin(3.*a+2.*u)+.004*f+.015*drift;
  float tail=offset-.069+.059*drift;
  float arcWidth=.004+.026*arc*(.88-.42*drift);
  dawnOver(c,soot,red*(.32+.55*arc)*dawnBand(tail,.089*w,aa));
  dawnOver(c,ink*.59,red*arc*.76*dawnBand(offset,.073*w,aa));
  dawnOver(c,mix(ink,white,.11),red*arc*(.84+.52*fog)*dawnBand(offset,arcWidth*w,aa));
  dawnOver(c,ink,red*arc*.61*dawnBand(tail-.043,(.008+.022*u)*w,aa));

  // A second set of much thinner red cuts grows through the fading dark barbs.
  if(t<.567){
    vec2 cut=p/(.51+.49*sat(t/.41));
    float slash=dawnThorn(cut,vec2(.893,.450),.922,.049,-.048,aa*2.);
    slash=max(slash,dawnThorn(cut,vec2(-.304,.953),.98,.055,.04,aa));
    slash=max(slash,dawnThorn(cut,vec2(-.995,.100),.691,.038,.017,aa));
    float streak=smoothstep(.105,.21,t)*(1.-smoothstep(.35,.512+.054*dir.y,t));
    float cutStart=.064+.65*smoothstep(.35,.54,t);
    dawnOver(c,ink*(.27+.51*smoothstep(.22,.48,t)+.23*fog),slash*streak*smoothstep(cutStart-.03,cutStart+.089,r));
  }

  // The initial white flash collapses rapidly, leaving a crimson after-image.
  if(t<.37){
    float star=pow(abs(cos(3.*a-1.18)),10.);
    float flash=r-.026*fog-.095*star-.032*lobes-.019;
    dawnOver(c,ink,hot*glow*1.08*(1.-smoothstep(.075,.54,r+.06*fog)));
    dawnOver(c,mix(ink,white,.51),hot*glow*.77*dawnBand(boundary,.029,aa));
    dawnOver(c,white,fire*(1.-smoothstep(.035,.102,flash)));
    float d=.104+2.12*t;
    float len=.082-.053*smoothstep(.12,.36,t);
    float thick=.016*(1.-smoothstep(.035,.365,t));
    float drops=dawnDrop(p,vec2(.922,.388),d*.96,len,thick,aa);
    drops=max(drops,dawnDrop(p,vec2(.997,.078),d*.84,len*.63,thick,aa));
    drops=max(drops,dawnDrop(p,vec2(.932,-.362),d*1.09,len*1.28,thick,aa));
    drops=max(drops,dawnDrop(p,vec2(.659,-.752),d*.82,len,thick,aa));
    drops=max(drops,dawnDrop(p,vec2(-.054,-.999),d*.95,len*.62,thick,aa));
    drops=max(drops,dawnDrop(p,vec2(-.308,.951),d*1.13,len*.72,thick,aa));
    drops=max(drops,dawnDrop(p,vec2(-.992,.126),d*1.29,len*.41,thick,aa));
    dawnOver(c,mix(ink,white,.22+.64*hot),drops*(1.-smoothstep(.19,.37,t))*shards*1.2);
    float contact=1.-smoothstep(.016,.047,t);
    float point=r-.16*star-.02*fog;
    vec3 strike=mix(cold,vec3(1.),.47+.53*(1.-smoothstep(.09,.15,point)));
    c=mix(c,vec4(0.),contact);
    dawnOver(c,strike,contact*(1.-smoothstep(.1,.364,point)));
  }

  // Advected ember cells. Each spark keeps its seed as it fans out and falls.
  float spread=.25+.78*t;
  vec2 grid=(p+vec2(.048*t,.28*t*t))/spread*39.+seed*93.;
  vec2 id=floor(grid);
  float h=dawnRand(id);
  vec2 z=fract(grid)-.18-.64*vec2(dawnRand(id+8.),dawnRand(id+4.));
  float radius=.068+.12*h*h+.169*step(.98,h);
  float spot=1.-smoothstep(radius*.32,radius+aa*20./spread,length(z));
  float cluster=sat(.45+.34*cos(2.*a+.96)+.42*fog);
  float sparks=spot*step(1.-.47*shards,h)*(1.-smoothstep(.26,.69,length(id-seed*93.)/39.));
  sparks*=smoothstep(.048,.16,t)*(1.-smoothstep(.27+.25*h*h,.69+.3*h*h,t));
  dawnOver(c,mix(ink,white,.14*step(.98,h)),sparks*(cluster*1.47+.58*step(.97,h)));
  float coverage=c.a*alpha*smoothstep(0.,.009,t)*(1.-smoothstep(.954,1.,r))*(1.-smoothstep(.85,1.,t));
  return vec4(max(vec3(0.),c.rgb)*vPower/max(.001,c.a),sat(coverage));
}
`
