// Shared by the authoring preview and the released renderer. The geometry, material
// and motion below depend on form, authored data and seed only. No item IDs or textures.
export const FORM_VERTEX_GLSL = /* glsl */ `
vec2 formVertex(vec2 p, float t, float s, float w, float seed, float index){
  if(uKind==12) return p*vec2(.66,.64)+vec2(0.,.5);
  if(uKind==13) return p*vec2(.56,.64)+vec2(0.,.5);
  if(uKind==14 || uKind==17) return p;
  if(uKind==15) return p*vec2(1.,.8)+vec2(0.,.32);
  if(uKind==16) return p*vec2(.78,.89);
  if(uKind==18) return p*vec2(1.,.28+.4*s);

  // Local particle index survives changes to adjacent rows and batch compaction.
  uint key=sparkHash(uint(seed*16777216.)^sparkHash(uint(index)+1u));
  vec3 r=vec3(sparkRandom(key,7u),sparkRandom(key,19u),sparkRandom(key,41u));
  vec3 h=vec3(sparkRandom(key,67u),sparkRandom(key,79u),sparkRandom(key,107u));
  float a=sat((t-.17*h.x)/(.66+.16*h.y));
  float phase=TAU*h.z;
  float size=.65+.35*r.y;
  float side=2.*r.x-1.;
  vPhase.y=a;
  vPhase.z=h.z;
  vBase=r.xy;
  if(uKind==19){
    // Two ballistic arcs meet at the floor. A small rebound loses speed and spin.
    float flight=.56+.21*r.z;
    float u=min(1.,a/flight);
    float bounce=sat((a-flight)/(1.-flight));
    float height=(.25+.66*r.z)*(1.-.33*abs(side));
    vec2 center=vec2(side*(.21+.91*s)*(.81*sqrt(u)+.19*bounce),
      height*4.*(u*(1.-u)+.174*bounce*(1.-bounce))-.11*a);
    float turnAngle=phase+(h.y>.5?1.:-1.)*(u+.28*bounce)*(2.+5.*r.y);
    vOutline=vec2(cos(turnAngle),sin(turnAngle));
    vec2 local=p*vec2(.56+.44*abs(cos(phase+5.*a)),.57+.43*h.x);
    return center+turn(turnAngle)*local*(.055+.107*w)*size*(1.-.7*smoothstep(.77,1.,a));
  }
  if(uKind==20){
    // A curved lamina carried by a horizontal eddy. Projected width and the
    // visible side both follow the same rotation about the central vein.
    float roll=cos(phase+(3.+4.*r.z)*a);
    float breeze=sin(phase+4.3*a);
    float rise=1.-square(1.-min(1.,a*1.54));
    vec2 center=vec2((.23+.63*s)*side*sqrt(rise)+.19*s*breeze+.18*s*a,
      -.39+(.57+.69*r.y)*rise-(.45+.49*h.y)*a*a+.12*cos(phase+5.*a));
    float tilt=side*1.16+.67*breeze+1.74*a*side;
    vOutline=vec2(roll,tilt);
    return center+turn(tilt)*(p*vec2(.18+.82*abs(roll),1.))*(.073+.12*w)*size;
  }
  // Entrained liquid accelerates upward. The film expands and pops at the apex.
  float pop=smoothstep(.76,.96,a);
  float pulse=sin(phase+9.*a);
  vec2 center=vec2((.22+.57*s)*side+.14*s*sin(phase+5.*a),
    -.66+.61*r.z+(.79+.62*h.y)*(.66*a+.34*a*a));
  float radius=(.054+.122*w)*size*(.89+.11*pop)*(.52+.48*smoothstep(0.,.18,a));
  return center+p*radius*vec2(.94+.052*pulse,.94-.052*pulse);
}
`

export const FORM_FRAGMENT_GLSL = /* glsl */ `
// Unpremultiplied pigment for opaque surfaces. Energy uses a separate falloff
// so that weak coloured fringes stay saturated on bright ground.
vec4 litForm(vec3 ink,float surface,float shine,float glow){
  float energy=max(0.,surface+shine+glow);
  vec3 light=(ink*surface+mix(ink,vec3(1.),.88)*shine+ink*ink*glow)/max(.0001,energy);
  return vec4(light,min(1.,sqrt(energy))*smoothstep(0.,.048,energy));
}
float formRand(float x){return fract(52.982*fract(x*.06711056+.00583715));}
float jag(float u,float seed){
  return mix(formRand(floor(u)+seed),formRand(floor(u)+1.+seed),fract(u))-.5;
}

vec4 chipFacet(vec2 p,float a,float seed,vec3 ink,float noise){
  // A beveled irregular polyhedron. Plane normals rotate with the shard.
  vec2 q=p+vec2(.13*vBase.x,-.12*seed);
  float left=dot(q,vec2(-.85,.54))+.09*vBase.y;
  float right=dot(q,vec2(.74,.67))+.16*seed;
  float bottom=dot(q,vec2(.10,-.99));
  float d=max(max(left,right),bottom);
  float bound=max(max(d-.61,abs(q.x-.12*q.y)-.73),abs(q.y+.15*q.x)-.76);
  float alpha=facet(-bound);
  vec2 normal=d==left?vec2(-.85,.54):d==right?vec2(.74,.67):vec2(.10,-.99);
  float sun=dot(normal,turn(-.62)*vOutline);
  float shine=smoothstep(.75,1.,sun);
  vec3 tone=mix(ink*ink*.47,ink,.48+.45*sun+noise*.24);
  tone=mix(tone,vec3(1.),.61*shine);
  float edge=lineAt(bound+.031,.036)*(.48+.43*sun);
  float seam=lineAt(min(min(abs(d-left)+abs(d-right),abs(d-left)+abs(d-bottom)),abs(d-right)+abs(d-bottom)),.022);
  return vec4(mix(tone,vec3(1.),sat(edge+seam*.28)),alpha*(1.-smoothstep(.78,1.,a)));
}

vec4 petalFace(vec2 p,float a,float seed,vec3 ink,float noise){
  float u=sat(.52+.57*p.y);
  float x=p.x-.19*vOutline.x*(1.-p.y*p.y);
  float folded=abs(x+.05*sin(3.2*p.y+seed));
  float width=.58*(.38+.75*u)*sqrt(sat(1.-square((p.y-.015)*1.14)));
  float notch=.14*exp(-108.*x*x);
  float d=max(folded-width,max(p.y-.84+notch,-p.y-.858));
  float midrib=lineAt(x,.017)*(1.-u*u);
  float branch=lineAt(fract((p.y-.56*folded)*3.1+seed)-.5,.022)*sat(1.-2.*folded);
  float face=sat(.5+.36*vOutline.x+.23*sign(x)+.16*noise);
  vec3 silk=mix(ink*ink*.55,mix(ink,vec3(1.),.35),sat(.43*u+.61*face));
  float edge=lineAt(d+.024,.018)*(.22+.55*u);
  float gleam=peak(x+.23-.23*a,105.)*u*.57;
  return vec4(mix(silk,vec3(1.),sat(edge+.45*midrib+.28*branch+gleam)),facet(-d));
}

vec4 bubbleFilm(vec2 p,float a,float seed,vec3 ink,float noise){
  float r=length(p),theta=atan(p.y,p.x+.0001);
  float pop=smoothstep(.765,.94,a);
  float radius=.715+.112*pop+.026*sin(3.*theta+seed*TAU+6.*a)+.018*noise;
  float inside=facet(radius-r);
  float rim=lineAt(r-radius+.065,.058);
  float caustic=peak(r-radius+.17,160.)*smoothstep(.02,.62,p.x*.57-p.y);
  float reflection=facet(.165-length((turn(.73)*(p-vec2(-.28,.39)))*vec2(1.5,.72)));
  float spot=facet(.072-length(p-vec2(.02,.51)));
  float breakup=smoothstep(.03,.38,1.-pop*(1.+.54*sin(7.*theta+seed*TAU)));
  float film=inside*(.21+.32*r*r+.29*max(0.,-p.y))*(1.-pop);
  float energy=film+rim*.91+caustic*.84;
  vec3 tint=mix(ink,mix(ink.brg,vec3(1.),.55),caustic);
  float hot=reflection+spot+rim*sat(.17+.76*(p.y-p.x));
  return vec4(mix(tint,vec3(1.),sat(hot)),sat(energy+hot)*breakup);
}

float leader(float y,float seed,float bend){
  float delta=jag(5.*y,seed)+.36*jag(11.*y,seed+19.)+.13*jag(24.*y,seed+93.);
  return (.14+.53*bend)*delta*sat(1.22*sin(y*3.14159));
}
vec4 discharge(vec2 p,float t,float s,float w,float seed,vec3 ink){
  vec2 q=vec2(.66*p.x,.64*p.y+.5);
  // The leader reaches the far end before the much brighter return current.
  float head=sat(t*4.7),back=sat((t-.22)*3.3);
  float key=floor(seed*700.)+29.*floor(3.4*t);
  float y=sat(q.y),x=leader(y,key,s);
  float core=length(vec2(q.x-x,q.y-clamp(q.y,0.,head)));
  float charge=peak(y-1.+back,95.)*smoothstep(.19,.28,t);
  float radius=(.006+.021*w)*(1.21-.52*y+.7*charge);
  float body=lineAt(core,radius),hot=lineAt(core,radius*.43);
  float glow=peak(core,350.)*(.24+charge)*smoothstep(-.04,.08,q.y);
  for(int j=0;j<4;j++){
    float i=float(j),side=mod(i,2.)*2.-1.;
    float base=.11+i*.165+.068*formRand(key+i);
    float u=sat((q.y-base)/.32);
    float offset=leader(base,key,s)+side*(u*(.16+.13*s)+.13*jag(u*5.,key+i)*sin(u*3.14159));
    float dist=abs(q.x-offset);
    float gate=smoothstep(.0,.08,u)*(1.-smoothstep(.64,1.,u))*sat((head-q.y)*14.);
    body+=gate*lineAt(dist,radius*.64);
    glow+=gate*.31*peak(dist,900.);
  }
  float root=length(q*vec2(1.,.83));
  return litForm(ink,body+.3*glint(q*vec2(4.,9.)),hot*(1.2+charge)+peak(root,418.),glow+.48*peak(root,159.));
}

vec4 jetPlume(vec2 p,float t,float s,float w,float seed,vec3 ink,float noise){
  float reach=(.45+.61*s)*(.34+.66*(1.-square(1.-sat(t*4.))))*(1.-.57*smoothstep(.34,.94,t));
  vec2 q=vec2(p.x*.56,p.y*.64+.5);
  float u=sat(q.y/reach);
  float v=abs(q.x+.026*noise+.016*sin(14.*u-7.*t+seed*TAU)*u);
  float mouth=.19+.23*w;
  float shear=sin(u*18.-t*7.+seed*TAU);
  float lobe=abs(fract(3.15*u-.36*t)-.5)*2.;
  float bore=mouth*(.06+.24*(1.-lobe)+.055*noise)*(1.-.56*u);
  float wave=mouth*(.16+.57*sin(3.14159*pow(u,.53))+.065*shear+.15*noise);
  float flame=sat(1.-v/max(.002,wave))*(1.-smoothstep(.24,1.,u));
  float diamond=facet(bore-v-.019*lobe)*(1.-smoothstep(.59,1.,u));
  float rim=lineAt(v-wave*.67,.009+.007*w)*smoothstep(.0,.13,u)*(1.-smoothstep(.23,.72,u));
  float fin=facet(.026*(1.-u)-abs(abs(q.x)-(.033+q.y*.67)))*(1.-smoothstep(.15,.49,u));
  float gate=smoothstep(-.044,.017,q.y)*(1.-smoothstep(.80,1.,q.y/reach));
  float shock=peak(length(q*vec2(.74,1.)),170.);
  float skirt=glint(q*vec2(2.15,8.8))*(1.-smoothstep(.11,.61,t));
  float axis=lineAt(v,.012+.021*(1.-u))*sat(1.32-u);
  return litForm(ink,(flame*.95+rim*.9+fin)*gate,gate*(diamond*2.7+axis+.25*square(flame))+1.58*shock+skirt,
    .49*peak(v,54.)*gate*(1.-u)*sat(1.-abs(p.x))+.22*shock);
}

vec4 crystalFrost(vec2 p,float t,float s,float w,float seed,vec3 ink,float noise){
  // Fold around the six primary axes. Each daughter grows from a particular node.
  float r=length(p),theta=atan(p.y,p.x+.0001)+.52+.22*t+.35*seed;
  float angle=abs(mod(theta+.523599,1.047198)-.523599);
  vec2 q=vec2(cos(angle),sin(angle))*r;
  float front=.91*(1.-pow(1.-sat(1.9*t),3.));
  float thaw=smoothstep(.49,1.,t);
  float trunk=(.03+.063*w)*(1.-.8*q.x);
  float edge=max(q.y-trunk,max(q.x-front,q.x-.88+q.y*2.));
  float vein=lineAt(q.y,.007+.008*w)*facet(front-q.x);
  float diamond=abs(q.x-.68)+1.54*q.y-.165;
  edge=min(edge,max(diamond,q.x-front));
  for(int j=0;j<4;j++){
    float i=float(j),node=.138+i*.151;
    vec2 branch=turn(-1.047198)*(q-vec2(node,0.));
    float reach=min((.08+.18*s)*(1.-.12*i),max(0.,front-node)*.73);
    float d=max(abs(branch.y)-trunk*(.63+.22*s),max(-branch.x,branch.x-reach+1.7*abs(branch.y)));
    edge=min(edge,d);
    vein+=lineAt(branch.y,.007)*facet(min(branch.x,reach-branch.x));
  }
  float lit=peak(q.x-front+.055,84.);
  float intact=smoothstep(-.041,.032,r+.09*noise+.045*sin(theta*12.)-1.1*thaw+.07);
  float frost=facet(-edge)*intact;
  float light=lineAt(edge,.009)+.44*vein+.6*lit;
  float flare=glint(turn(theta-angle)*p*4.)*(1.-thaw);
  return litForm(ink,frost*(.73+.18*noise),frost*light+flare,peak(edge,430.)*.38*intact*(1.-smoothstep(.89,.99,r)));
}

vec4 waterCrown(vec2 p,float t,float s,float w,float seed,vec3 ink,float noise){
  // A low, folding sheet and asymmetric jets share one spreading surface.
  vec2 q=vec2(p.x,.8*p.y+.32);
  float spread=(.55+.42*w)*(.40+.60*(1.-square(1.-t)));
  float rise=(.27+.52*s)*4.*t*(1.-t);
  float phase=seed*TAU;
  float x=q.x/spread;
  float ripple=sin(6.2*x+phase-3.1*t);
  float crest=rise*(.14+.25*abs(x)+.10*ripple+.045*sin(14.*x+phase)+.1*noise);
  float root=-.034-.084*sqrt(sat(1.-x*x))+.021*ripple;
  float dx=abs(x-.045*ripple)-.89;
  float shell=dx-.41*q.y;
  float d=max(max(q.y-crest,root-q.y),shell+.15);
  float plate=facet(-d);
  float edge=lineAt(q.y-crest,.015)*facet(.03-shell-.15);
  float streak=0.,beads=0.,dots=0.;
  for(int j=0;j<7;j++){
    float i=float(j);
    float id=formRand(i*13.4+seed*57.);
    float dir=(i-3.)*.244+.13*(id-.5);
    float scale=.38+.47*id+.15*abs(dir);
    float age=sat((t-.035*id)/(.83+.15*id));
    float height=(.32+.65*s)*scale*4.*age*(1.-age);
    float u=sat((q.y+.06)/max(.02,height+.06));
    float tip=dir*spread*(.89+.56*age);
    float curl=mix(.52,1.,u*u)*tip+.055*sin(3.*u+phase+i)*u;
    float radius=(.16-.105*abs(dir))*square(1.-u)+.013;
    float dist=abs(q.x-curl);
    float neck=(1.-smoothstep(.19,.73,t))*(.46+.5*id);
    float gate=smoothstep(root,root+.07,q.y)*(1.-smoothstep(neck-.07,neck+.055,u));
    float jet=facet(radius-dist)*gate;
    streak+=jet*peak(dist-.64*radius,950.)*(.62+.32*u);
    plate=max(plate,jet);
    vec2 drop=vec2(tip+.055*sin(3.+phase+i),height);
    vec2 v=turn(.65*dir)*(q-drop);
    float size=(.021+.03*id)*(1.-.57*age);
    beads+=facet(size-length(v*vec2(1.17,.73)));
    beads+=facet(size*.42-length(v-vec2(.063*dir,.078+.035*id)));
    dots+=facet(.43*size-length(v+vec2(.22,-.24)*size));
  }
  float fold=lineAt(q.y-root-.028,.009)*facet(-dx);
  float foam=lineAt(q.y-crest+.052,.007)*plate;
  float shine=sat(.84*edge+.68*streak+.73*fold+.56*foam+dots);
  vec3 tint=mix(ink*ink,ink,sat(.36+.76*q.y+.21*ripple+noise));
  float alpha=plate*(.61+.16*ripple+.14*noise)+shine*.91+beads*.95;
  return vec4(mix(tint,vec3(1.),shine),sat(alpha));
}

vec4 spiralWind(vec2 p,float t,float s,float w,float seed,vec3 ink,float noise){
  float u=.5+.5*p.y;
  float bottom=square(t)*.81;
  float head=1.-pow(1.-sat(t*2.12),3.);
  float along=sat((u-bottom)/max(.01,head-bottom));
  float taper=sin(along*3.14159);
  float radius=(.23+.58*u)*(.65+.35*sin(3.14159*t));
  float body=0.,hot=0.,glow=0.;
  for(int i=0;i<2;i++){
    float fi=float(i);
    float a=(u+.19*u*(1.-u))*TAU*(.58+1.08*s)-t*7.82+fi*2.49+seed*TAU;
    float z=.5+.5*cos(a);
    float dx=p.x-radius*(1.-.38*fi)*sin(a)-.098*sin(6.*u-t*3.)+.061*noise;
    float thick=(.059+.109*w)*(.35+.65*z)*(.16+.84*taper);
    float d=abs(dx)-thick;
    float face=(.23+.77*z)*(1.-.35*fi);
    float streak=lineAt(dx-.47*thick,.013+.011*w);
    float hair=lineAt(dx+thick+.046,.008)*smoothstep(.04,.32,taper);
    float filament=lineAt(dx-1.5*thick-.055,.012)*smoothstep(.14,.64,taper);
    float race=peak(along-.5-.35*sin(5.*t+2.*fi),106.);
    body+=face*(facet(-d)*(.59+.44*noise)+hair*.67+filament*race);
    hot+=face*(streak+.36*lineAt(d,.008));
    glow+=peak(dx,61.)*face*.36;
  }
  float gate=smoothstep(.0,.32,taper)*(1.-smoothstep(.91,1.,abs(p.x)));
  return litForm(ink,body*gate,hot*gate,glow*gate);
}

vec4 shieldCells(vec2 p,float t,float s,float w,float seed,vec3 ink,float noise){
  float r=length(p);
  vec2 q=p*(1.+.37*r*r)*(2.2+3.8*s);
  vec2 tile=vec2(1.,1.732051);
  vec2 a=mod(q+.5*tile,tile)-.5*tile;
  vec2 b=mod(q,tile)-.5*tile;
  vec2 local=dot(a,a)<dot(b,b)?a:b;
  vec2 cell=q-local;
  float id=formRand(dot(cell,vec2(1.37,17.))+seed*47.);
  float radial=length(cell)/(2.2+3.8*s);
  float front=1.57*(1.-square(1.-sat(2.*t)));
  float life=smoothstep(-.12,.13,front-radial-.14*id)*(1.-smoothstep(.58+.22*id,.99,t));
  float cellEdge=max(abs(local.x),dot(abs(local),vec2(.5,.866025)));
  float rim=.485-cellEdge;
  float trace=lineAt(rim-.032,.012+.041*w);
  float shoulder=facet(rim-.04)*smoothstep(.30,.49,cellEdge);
  float sweep=peak(p.y-.37*p.x+3.1*t-1.45,112.);
  float response=peak(radial-front+.24,57.);
  float spec=sat(sweep+.33*response+.16*(id+noise));
  float energy=trace*(.63+.27*id)+.42*spec+shoulder*.28+.25*r*r+.072;
  vec3 tint=mix(ink*ink,ink,sat(.28+.73*r+.48*trace+spec));
  float alpha=energy*life*(1.-smoothstep(.78,.956,r));
  return vec4(mix(tint,vec3(1.),sat(spec*(trace+.23)+.48*response)),sat(alpha));
}

vec4 groundFault(vec2 p,float t,float w,float seed,vec3 ink,float noise){
  // Split rock at irregular radial seams. The two banks have opposite shading.
  float r=length(p);
  float front=1.-pow(1.-sat(2.7*t),3.);
  float shear=jag(8.*r,seed*300.)*.26+.16*jag(19.*r,29.+seed*300.);
  float ray=(atan(p.y,p.x+.0001)/TAU+.5)*10.+seed*10.+shear;
  float branch=floor(ray);
  float id=formRand(branch+41.*seed);
  float reach=.47+.46*id;
  float across=(fract(ray)-.5)*r;
  float cut=across+.092*jag(11.*r,branch*12.)*r;
  float fork=min(1.,max(0.,r-.21-.14*id));
  float gap=(.013+.047*w)*(1.-smoothstep(.12,reach,r));
  float edge=min(abs(cut)-gap,abs(cut-fork*.55)-gap*.41);
  float tail=front*reach-r;
  float rock=facet(-edge)*facet(tail);
  float bank=lineAt(edge-.006,.008)*facet(tail)*step(.0,cut);
  float remnant=smoothstep(.41,.94,t);
  float heat=sat(.8-.74*remnant+.32*noise+.39*peak(tail-.08,55.));
  float core=facet(-edge-.011)*facet(tail)*(.86-.67*remnant);
  vec3 hue=mix(ink*ink*.09,ink,heat*core);
  float shatter=facet(.132+.094*id+.04*noise-r)*facet(front*.42-r);
  vec3 face=mix(hue,mix(ink,vec3(1.),.52),sat(bank*heat+.7*core*heat));
  return vec4(mix(face,ink*ink*.21,shatter*(1.-core)),sat(rock+bank+shatter));
}

vec4 formPixel(vec2 p,float t,float a,float s,float w,float seed,vec3 ink,float noise){
  vec4 col;
  if(uKind==12) col=discharge(p,t,s,w,seed,ink);
  else if(uKind==13) col=jetPlume(p,t,s,w,seed,ink,noise);
  else if(uKind==14) col=crystalFrost(p,t,s,w,seed,ink,noise);
  else if(uKind==15) col=waterCrown(p,t,s,w,seed,ink,noise);
  else if(uKind==16) col=spiralWind(p,t,s,w,seed,ink,noise);
  else if(uKind==17) col=shieldCells(p,t,s,w,seed,ink,noise);
  else if(uKind==18) col=groundFault(p,t,w,seed,ink,noise);
  else if(uKind==19) col=chipFacet(p,a,seed,ink,noise);
  else if(uKind==20) col=petalFace(p,a,seed,ink,noise);
  else col=bubbleFilm(p,a,seed,ink,noise);
  float age=uKind>=19?a:t;
  float fade=smoothstep(0.,.065,age)*(1.-smoothstep(uKind>=19?.79:.59,1.,age));
  // Decay residual light before it reaches the carrier quad, including on white backgrounds.
  float trim=(1.-smoothstep(.84,1.,abs(p.x)))*(1.-smoothstep(.85,1.,abs(p.y)));
  col.a*=fade*vColor.a*trim;
  col.rgb*=vPower;
  return col;
}
`
