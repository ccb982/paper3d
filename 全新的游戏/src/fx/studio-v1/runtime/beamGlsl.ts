/**
 * 四个光束单体共用一套距离坐标。返回值依次为受光面、白芯、散射和异色刻线。
 * 每条引用只执行一个形态，叠放由特效组决定。所有分支固定编入工作台程序。
 */
export const BEAM_GLSL = /* glsl */ `
float beamBand(float y,float r) {
  float aa=max(.00015,.56*fwidth(y));
  return (1.-smoothstep(max(0.,r-aa),r+aa,abs(y)))*min(1.,r/aa);
}

// 两道倾斜的开口光圈向喷口对焦，点火时推出导向环。p 以端点半径为单位。
vec4 beamEmitter(vec2 p,float t,float kick,float on,float seed) {
  float charge=smoothstep(0.,.146,t);
  float lock=1.-smoothstep(.135,.205,t);
  float power=smoothstep(0.,.04,t)*(1.-smoothstep(.54,.81,t));
  float r=length(p);
  vec2 iris=turn(.23+1.28*charge+.9*t+seed*.26)*p;
  float corners=smoothstep(.028,.075,min(abs(iris.x),abs(iris.y)));
  float converge=lineAt(r-(.76-.61*charge),.009)*corners*lock;
  float angle=atan(iris.y,iris.x+.0001);
  float teeth=facet(.76-abs(tri(3.*angle/TAU)));
  float reticle=lineAt(r-.34-.09*lock,.009)*teeth*(.33+.32*lock);
  vec2 lens=vec2(p.x+.19*p.y,p.y);
  float collar=length(lens*vec2(2.54,1.));
  float shell=facet(.029-abs(collar-.34-.11*kick))*(.37+.63*teeth);
  float rim=lineAt(collar-.51-.12*kick,.006)*smoothstep(.12,.21,abs(p.y));
  float split=abs(p.y)+.34*abs(lens.x);
  float brace=facet(.022-abs(lens.x+.24-.5*abs(p.y)))*smoothstep(.11,.19,split)*(1.-smoothstep(.31,.37,split));
  float e=clamp((t-.141)*4.8,0.,1.);
  float wave=length(vec2((lens.x-.68*e)*3.6,p.y));
  float ring=lineAt(wave-.34-.36*e,.014)*smoothstep(.04,.17,e)*(1.-e)*smoothstep(.12,.29,abs(p.y));
  float diamond=abs(lens.x)+.79*abs(lens.y);
  float node=facet(.128+.034*kick-diamond);
  float claw=facet(.012-abs(diamond-.19))*smoothstep(.015,.098,-p.x);
  float flare=glint(turn(-1.33)*p/vec2(.44+.42*kick,.31))*(.57+.62*kick);
  float slit=glint(p/vec2(.64,.20))*(.72+kick);
  float sparks=debris(vec2(r*3.5,angle*3.18),-2.7*charge,seed)*lock*falloff(r);
  float body=converge+reticle+.84*shell+rim*.76+.57*node+flare+slit+sparks+.72*ring+claw;
  return vec4(body,charge*node*.28+flare+slit+.37*ring+.47*claw,
    (1.28+.95*kick)*peak(r,23.)+.33*peak(collar-.32,104.)*on,brace*1.4)*power*falloff(.94*r);
}

// 白芯、带色鞘层和透明外晕。s 是距喷口的局部距离，独立于总射程。
vec4 beamCore(float s,float y,float t,float kick,float seed) {
  float pulse=square(sat(1.-abs(fract(s*1.25-t*3.8+seed)-.5)*5.6));
  float width=(.0036+.0031*kick+.0014*pulse)*(1.-.76*smoothstep(.49,.82,t));
  float core=beamBand(y,width);
  float sheath=beamBand(y,width*2.25);
  float seam=beamBand(abs(y)-width*3.18,.0014);
  float inner=peak(y,3260.);
  return vec4(.65*sheath+.19*seam+.38*inner,core+.19*sheath,
    (.63+.36*kick+.36*pulse)*peak(y,620.)*falloff(y*12.),0.);
}

// 错位导轨、掠过的菱形脉冲和稀疏刻线。使用局部周期，近射与远射的移动速度相同。
vec4 beamFlow(float s,float y,float t,float seed,float kick) {
  float side=sign(y);
  float a=abs(y);
  float phase=s*1.25-t*3.8+seed+.26*side;
  float u=fract(phase)-.5;
  float taper=sat(1.-abs(u)*3.1);
  float bend=.028+.016*taper+.006*kick;
  float rail=beamBand(a-bend,.0011+.0017*taper)*smoothstep(.0,.22,taper);
  float needle=facet(1.-abs(u)/.118-abs(a-bend)/.0057);
  float v=fract(s*2.5-t*2.8-seed+.3*side)-.5;
  float wire=beamBand(a-.022,.0012)*smoothstep(.16,.31,abs(v));
  float tick=fract(s*2.5-t*1.64+.26*side+seed+.93*a)-.5;
  float ticks=(beamBand(tick,.007)+.67*beamBand(tick-.022,.005))*beamBand(a-.052,.007);
  float dust=debris(vec2(4.*s,y*48.),t*8.3,seed)*smoothstep(.027,.05,a);
  float skip=fract(1.5*s+.13*side-2.77*t+seed)-.5;
  float arrow=facet(1.-abs(skip+2.2*abs(a-.069))/.013-abs(a-.069)/.013);
  float after=smoothstep(.48,.75,t);
  float glimmer=sat(1.-2.*abs(v));
  float surge=peak(u,114.)*peak(a-bend,8500.);
  return vec4(rail*.72+needle+.48*wire+1.25*dust+.55*arrow,
    .48*needle+.46*rail*glimmer+.47*dust+.51*arrow,surge*.45,ticks*1.52*vEnergy.y)
    *falloff(a*8.4)*(1.+.21*after);
}

// 命中瞬间的偏轴棱形闪光、向前飞散的尖片、扩散后熄灭的分段刻环。
vec4 beamImpact(vec2 p,float t,float on,float seed) {
  float hit=smoothstep(.169,.191,t);
  float life=sat((t-.17)*1.39);
  float shock=1.-pow(1.-life,4.);
  float flash=peak(t-.202,332.);
  float r=length(p);
  vec2 cut=turn(-1.13)*p;
  float glintA=glint(cut/vec2(.45+.51*flash,.21+.29*flash));
  float glintB=glint(turn(.34)*p/vec2(.24+.48*flash,.13+.29*flash));
  float crystal=facet(.086+.044*flash-abs(p.x+.23*p.y)-.62*abs(p.y));
  float angle=atan(p.y,p.x+.0001);
  float a=angle/TAU;
  float thin=abs(tri(3.*a+.28-.19*shock));
  float radius=.19+.56*shock;
  float orbit=facet(.005+.009*thin-abs(r-radius))*smoothstep(.39,.64,thin)*(1.-shock);
  float scar=length(vec2((p.x+.23*p.y-.086*shock)*3.1,p.y));
  float slash=lineAt(scar-.31-.16*flash,.012)*smoothstep(.1,.29,abs(p.y));
  float sector=a*14.+seed;
  float id=fract(floor(sector)*.61803+seed);
  float wing=abs(fract(sector)-.5);
  float tip=(.3+.67*id)*(.42+.58*shock)*(.83+.17*cos(angle));
  float ray=facet(1.-wing*(3.7+4.2*id)-r/max(.02,tip));
  float burst=ray*smoothstep(.024,.14,r)*(1.-smoothstep(.16,.51,life));
  float fleck=facet(1.-abs(r-tip)/(.06+.23*id)-wing*(5.+id*3.));
  float eject=fleck*smoothstep(.035,.12,life)*(1.-smoothstep(.17,.68,life))*vEnergy.y;
  float chips=debris(vec2(3.6*r,angle*3.82),shock*3.7,seed+.71);
  chips*=smoothstep(.14,.25,r)*(1.-smoothstep(.52,.98,r))*smoothstep(.04,.22,life);
  float heat=(glintA+.78*glintB+.64*crystal)*on;
  float tail=1.-smoothstep(.39,1.,life);
  return vec4(heat+.88*burst+.7*slash*on+.77*orbit+chips*tail+eject,
    heat+.43*burst+.72*chips*tail+.53*eject,(2.3*on+1.1*flash)*peak(r,26.)*falloff(r*1.18)+.36*orbit,.94*orbit+.73*eject*id)
    *hit*(1.-smoothstep(.77,.99,r));
}

vec4 beamLayers(vec2 point,vec2 ends,int part,float height,float t,float seed,float width) {
  float kick=peak(t-.178,524.);
  float on=smoothstep(.133,.158,t)*(1.-smoothstep(.57,.81,t));
  float start=ends.x+point.x;
  vec2 local=vec2(start,point.y)/height;
  vec4 layer=vec4(0.);
  if(part==1)layer=beamEmitter(local,t,kick,on,seed);
  else if(part==4)layer=beamImpact(local,t,on,seed);
  else {
    float remaining=ends.y-point.x;
    float head=mix(-start,remaining,smoothstep(.134,.176,t));
    float edge=smoothstep(-.004,.006,start)*smoothstep(-.004,.006,head);
    float s=mod(ends.x,12.)+point.x;
    float y=point.y/(.68+.76*width);
    if(part==2)layer=beamCore(s,y,t,kick,seed)*on*edge;
    else if(part==3){
      float drift=smoothstep(.138,.21,t)*(1.-smoothstep(.54,.932,t));
      layer=beamFlow(s,y,t,seed,kick)*edge*drift;
    }
  }
  return layer;
}
`
