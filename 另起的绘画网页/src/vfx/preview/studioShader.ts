import { FTX_COMPOSITE_GLSL } from '../runtime/ftxGlsl'
import { UV_WARP_GLSL } from '../runtime/uvWarp'
import { STUDIO_WARP_GLSL } from './studioWarp'

/* 五组 vec4 共用一条轨道数据，粒子由实例号生成。 */
const common = /* glsl */ `
uniform int uKind;
uniform float uClock;
uniform float uAspect;
uniform int uParticles;
varying vec2 vUv;
varying vec4 vColor;
varying vec4 vStyle;
varying vec4 vPhase;
varying float vPower;
varying vec2 vPalette;
const float TAU = 6.283185307;
float sat(float x) { return clamp(x,0.,1.); }
float square(float x){return x*x;}
mat2 turn(float a) {float c=cos(a),s=sin(a);return mat2(c,s,-s,c);}
`

export const vertexShader = common + /* glsl */ `
attribute vec4 aPose;
attribute vec4 aColor;
attribute vec4 aStyle;
attribute vec4 aTime;
attribute vec4 aPowerWarp;
flat out int vWarpMode;
void main() {
  float t=sat((uClock-aTime.x)/(aTime.y-aTime.x));
  float k=1.-square(1.-t);
  float shape=aStyle.x, w=aStyle.y;
  float seed=aTime.w;
  vec2 p=uv*2.-1.;
  vec2 q=p;
  vUv=uv;
  vColor=aColor;
  vPower=aPowerWarp.x;
  vWarpMode=int(aPowerWarp.y);
  vPalette=aPowerWarp.zw;
  vStyle=aStyle;
  vPhase=vec4(t,t,seed,aTime.z);
  if(uKind==0){
    // 以窄条网格包住弧线，顶点沿法线偏移。前缘先抵达，尾端逐渐追上。
    float head=1.-pow(max(0.,1.-t*3.8),3.);
    float tail=square(sat((t-.25)/.75))*.9;
    float f=mix(tail,head,uv.x);
    float ang=(f-.5)*(1.2+shape*2.45);
    float bulge=.08+.68*shape;
    vec2 c=vec2(sin(ang)/sin(.6+shape*1.225),bulge*(cos(ang)-.48));
    vec2 n=normalize(vec2(bulge*sin(ang),cos(ang)/sin(.6+shape*1.225)));
    q=c+n*p.y*(.14+w*.29)*(.52+.48*sin(3.14159*uv.x));
  } else if(uKind==1){
    // 冲击环仅绘制环带，不覆盖无效中心。
    float a=uv.x*TAU;
    float radius=.12+.88*(1.-pow(1.-t,3.));
    q=vec2(cos(a),sin(a)*(.18+.82*shape))*(.53+.59*uv.y)*radius;
  } else if(uKind==2 || uKind==3) {
    float i=float(gl_InstanceID % uParticles);
    vec3 s=fract((i+seed*17.)*vec3(.618034,.754878,.438579)+vec3(.2,.4,.14));
    float a=sat((t-.15*s.y)/(.56+.28*s.z));
    vPhase.y=a;
    vPhase.z=s.z;
    float r=(s.x-.5)*TAU;
    if(uKind==2){
      r=r*shape+1.570796;
      vec2 dir=vec2(cos(r),sin(r));
      float d=(1.-pow(1.-a,3.))*(.32+s.y*.86);
      float hw=(.004+.017*w)*(.45+s.z);
      float len=(.024+w*.22)*(.32+s.y)*(.18+1.-a);
      bool star=(gl_InstanceID % uParticles)%7==0;
      vPhase.z=star ? -max(.0001,s.z) : s.z;
      vec2 offs=star ? turn(.32+a*.72)*p*hw*4.8 : turn(r)*vec2(p.x*len,p.y*hw);
      q=dir*d+offs-vec2(0.,a*a*.31);
    }else{
      float size=(.15+.27*a)*(.55+w)*(.69+.6*s.z);
      vec2 center=vec2(cos(r)*(.08+.55*a),.18*sin(r)+a*(.12+shape*.92)-.18);
      q=center+turn(r+a*(s.y-.5)*2.)*p*size;
    }
    if(a<=0.||a>=1.) q=vec2(0.);
  } else if(uKind==4){
    q*=vec2(1.,.24+.76*shape)*(.56+.44*(1.-pow(1.-t,5.)));
  } else {
    q*=vec2(min(1.,uAspect),min(1.,1./uAspect))*(.72+k*shape*.5);
  }
  q=mat2(aPose.z,aPose.w,-aPose.w,aPose.z)*q+aPose.xy;
  if(uClock<aTime.x || uClock>=aTime.y) q=aPose.xy;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(q,0.,1.);
}
`

export const fragmentShader = common + FTX_COMPOSITE_GLSL + UV_WARP_GLSL + STUDIO_WARP_GLSL + /* glsl */ `
flat in int vWarpMode;
uniform bool uFtx;
uniform bool uLiveFtx;
uniform sampler2D uImage;
uniform sampler2D uPalettes;
uniform vec4 uBox;
uniform sampler2D uCur;
uniform sampler2D uPrev;
uniform float uBlend;
uniform bool uCloud;
uniform bool uLite;
uniform bool uNoiseView;

float lineAt(float x,float width){
  return 1.-smoothstep(width,width+max(fwidth(x),.0008),abs(x));
}
float peak(float x,float k){return 1./(1.+k*x*x);}
float density(vec2 p){
  if(!uCloud) return .5;
  vec2 pos=fract(p);
  float d=texture2D(uCur,pos).a;
  if(!uLite) d=mix(texture2D(uPrev,pos).a,d,uBlend);
  return sat(d*1.65);
}
void main(){
  float t=vPhase.x, a=vPhase.y, seed=abs(vPhase.z);
  float shape=vStyle.x, w=vStyle.y;
  vec2 uv0=vUv;
  if(uNoiseView) {
    gl_FragColor=vec4(vec3(density(uv0)),1.);
    return;
  }
  if(vStyle.z>0.) uv0=warpStudioUv(uv0,t,vStyle.z,vWarpMode);
  vec2 p=uv0*2.-1.;
  vec2 cuv=uv0*vec2(.56,.37)+vec2(-t*.28,.035*t);
  if(uKind==1 && vStyle.w>0.) cuv=vec2(cos(uv0.x*TAU),sin(uv0.x*TAU))*(.34+.08*uv0.y)+t*.13;
  if(uKind==3) cuv=uv0*.27+vec2(.11*a,-.13*a);
  float n=vStyle.w>0. ? density(cuv+vec2(seed,seed*.47)) : .5;
  float noise=(n-.5)*vStyle.w;
  float alpha=smoothstep(0.,.08,t)*(1.-smoothstep(.49,1.,t));
  vec3 ink=vColor.rgb;
  float mask=1.;
  if(uFtx){
    vec2 tc=(vec2(uv0.x,1.-uv0.y)-uBox.xy)/uBox.zw;
    if(any(lessThan(tc,vec2(0.)))||any(greaterThan(tc,vec2(1.)))) discard;
    vec4 pixel=texture2D(uImage,tc);
    if(pixel.a<.002) discard;
    vec3 ftx=pixel.rgb;
    if(uLiveFtx){
      // RGB 是三通道残差，A 存帧内色号。按实例选择调色板，0 号为透明区。
      ivec2 slot=ivec2(pixel.a*255.+.5,vPalette.x+.5);
      vec4 base=texelFetch(uPalettes,slot,0);
      float gain=.5*vPalette.y;
      ftx=ftxCompositeRgb(base,pixel.rgb,gain,gain);
    }else{
      mask=pixel.a;
    }
    ink=mix(ftx,ink*(.25+1.1*dot(ftx,vec3(.299,.587,.114))),vPhase.w);
  }
  float body=0., hot=0.;
  if(uKind==0){
    float x=uv0.x;
    float taper=pow(max(sin(3.14159*x),0.),.68);
    float y=p.y+.06;
    float g=y+noise*.19*taper;
    float band=(.12+.36*w)*taper;
    float outer=y-band*.6;
    // 亮刃、两阶色块、暗槽、剥落的平行线与细外弧。
    float slab=smoothstep(-band-.02,-band+.006,g)*(1.-smoothstep(.0,.022,outer));
    float cut=lineAt(g+.19*taper,.024*taper);
    float arc=lineAt(outer-.18*taper,.012*taper);
    float inner=lineAt(g+.52*taper,.014*taper)*smoothstep(.25,.65,x);
    float drag=smoothstep(.51,.85,fract((g+taper*.9)*8.+x*1.5-t*1.6));
    float strands=drag*peak(g+.34*taper,35.)*smoothstep(.24,.84,n+.18);
    body=slab*(.67-.5*cut)+peak(outer,28.)*.76+arc*.86+inner+strands*.85;
    // 沿已有刃线移动的高光，色块与细丝共用这次采样。
    float glint=peak(x-(t*2.65-.19),100.);
    hot=lineAt(outer,.049*taper)*(.72+.75*glint)+.49*peak(outer,530.)+(.32+.61*glint)*arc;
    body*=1.+.34*glint;
    alpha*=smoothstep(.0,.14,taper)*(1.-smoothstep(.82,1.,abs(p.y)));
  }else if(uKind==1){
    float x=uv0.x;
    float y=p.y-.29;
    float broad=.04+w*.32;
    float v=y+noise*.25;
    float angle=x*TAU;
    float blade=fract(x*12.+t*.8);
    float broken=step(.14,blade)*smoothstep(.14,.93,blade);
    float spike=square(square(max(0.,cos(angle*28.+t*5.))));
    spike=spike*square(spike);
    float echo=lineAt(v+.48+.1*blade,.018)*broken;
    float dash=lineAt(y-.19,.022)*step(.3,fract(x*48.-2.*t));
    body=peak(y,32.)*.7+lineAt(v,broad)*(.3+.4*broken)+dash+echo;
    body+=spike*peak(v+.32,6.)*.94+broken*lineAt(v+.23*blade,.045);
    hot=lineAt(y,.026+broad*.11)+.52*echo+spike*.4*peak(y,4.);
    alpha*=1.-smoothstep(.79,1.,abs(p.y));
  }else if(uKind==2){
    vec2 z=abs(p);
    if(vPhase.z<0.){
      float rays=max(peak(p.x,970.)*peak(p.y,5.),peak(p.y,970.)*peak(p.x,5.));
      body=peak(length(z),15.)+rays;
      hot=rays+lineAt(z.x+z.y,.19);
    }else{
      float tip=1.-abs(p.x-.45)*.69;
      body=lineAt(z.y,.55*max(0.,tip))*.78+peak(p.y,11.);
      hot=lineAt(z.y,.19*max(0.,tip))*smoothstep(-.6,.55,p.x);
      body*=smoothstep(-1.,-.2,p.x);
    }
    alpha*=smoothstep(0.,.09,a)*(1.-smoothstep(.42,1.,a))*(1.-smoothstep(.73,1.,max(z.x,z.y)));
    alpha*=1.+noise*.9;
    hot*=1.32-.82*a;
  }else if(uKind==3){
    float d=length(p)+noise*.58;
    float edge=.73-a*.23;
    float light=.53*p.y+.26*p.x+noise*.33;
    float shade=.16+step(-.03,light)*.22+step(.24,light)*.27;
    body=shade+peak(d-edge+.14,240.)*.32;
    hot=smoothstep(.24,.55,light)*.34;
    alpha*=smoothstep(.0,.2,a)*(1.-smoothstep(.34,1.,a))*(1.-smoothstep(edge-.06,edge+.09,d));
    alpha*=1.-smoothstep(.85,1.,length(p));
  }else if(uKind==4){
    // 八重对称星轨，内外环反向转动。
    float r=length(p);
    float theta=atan(p.y,p.x)/TAU+.5;
    float tw=theta+t*.105;
    float c=abs(fract(tw*8.+.5)-.5);
    float f=abs(fract((theta-t*.065)*8.+.5)-.5);
    float lw=.002+.005*w;
    float glyph=lineAt(abs(r-.742)+c*.48-.078,lw)*step(c,.18);
    float ray=lineAt(c,.013)*smoothstep(.28,.67,r)*(1.-smoothstep(.72,.99,r));
    float ticks=lineAt(r-.835,.009+.022*step(.83,fract(tw*8.)))*step(.68,fract(tw*96.));
    float star=lineAt(r-(.27+.35*square(1.-2.*f)),lw*1.4);
    float inset=lineAt(r-(.18+.28*square(1.-2.*f)),lw*.72);
    float halo=lineAt(r-.87,lw)+lineAt(r-.64,lw)+lineAt(r-.61,lw*.5);
    body=(halo+star+inset+ray+glyph+ticks)*(.82+noise*.48)+peak(r-.73,230.)*.25+peak(r,25.)*.68;
    // 一次扫光依次点亮刻线，复用现有距离场。
    hot=(.38+.72*peak(r-(.12+1.65*t),110.))*(glyph+star+ticks)+peak(r,450.)+lineAt(c,.009)*peak(r-.86,60.);
    alpha=smoothstep(0.,.17,t)*(1.-smoothstep(.6,1.,t));
  }else{
    float fade=smoothstep(1.-max(.001,w*.65),1.,t);
    body=1.;
    alpha*=1.-smoothstep(.0,1.,fade*(1.+noise*1.8));
  }
  float coverage=sat(alpha*mask*vColor.a);
  vec3 col=ink*body+mix(ink,vec3(1.),.94)*hot;
  if(uKind==5) col=ink;
  gl_FragColor=vec4(col*vPower,coverage*sat(max(body,hot)*3.));
}
`
