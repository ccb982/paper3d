import { FTX_COMPOSITE_GLSL } from '../runtime/ftxGlsl'
import { UV_WARP_GLSL } from '../runtime/uvWarp'
import { STUDIO_WARP_GLSL } from './studioWarp'
import { BEAM_GLSL } from '../runtime/beamGlsl'
import { SMOKE_GLSL } from '../runtime/smokeGlsl'
import { CLOUD_MATERIAL_GLSL } from '../runtime/cloudMaterialGlsl'
import { SPARK_VERTEX_GLSL, SPARK_FRAGMENT_GLSL } from '../runtime/sparkGlsl'
import { VOLUME_FIRE_GLSL } from '../runtime/volumeFire'
import { DAWN_BURST_GLSL } from '../runtime/dawnBurst'
import { ECLIPSE_GLSL } from '../runtime/eclipse'
import { FORM_VERTEX_GLSL, FORM_FRAGMENT_GLSL } from '../runtime/formsGlsl'
import { CLOUD_GRAIN_COORDS_GLSL } from '../runtime/fractal'

/* ============================================================
 * 特效单体 Shader 契约（所有单体共用这一份源码，只编译一次）
 * ============================================================
 * 1. 单体 = 数据，不是 shader：
 *    所有特效（弧光刀锋 / 环形冲击 / 碎星迸射 / 流云烟尘 / 星轨刻印 /
 *    手绘贴片 / 轮廓击中 / 火焰 / 激光 / 魔法子弹）都走这一对 vertexShader + fragmentShader。
 *    禁止按单体、轨道或实例拼接 GLSL、注入 #define、替换源码或新建第二套
 *    着色器。固定上下文和渲染状态下复用同一特效程序，云求解和模板有独立的绘制流程。
 *
 * 2. 颜色与形态只由属性/uniform 数据驱动：
 *    颜色：aColor.rgb + aColor.a（透明度）+ aPowerWarp.x（亮度）
 *    形态：uKind 只是同一程序内的形态族分支（uniform，不产生编译变体），
 *          同族内的颜色、大小、粗细、数量、弧度、消散等形态差异全部来自
 *          aStyle（shape, width, warp, cloud）、aPose（位置/旋转/缩放）、
 *          aTime（起止时间/着色/随机种子）、aPowerWarp（亮度/扭曲样式/调色板）
 *          以及由当前形态族解释的 aRig / aRig2 参数。
 *    新增同类特效只改单体 JSON 数据，不改 shader；新增随机差异用种子驱动，
 *    不得写死颜色常量或依赖 gl_InstanceID 以外的全局随机。
 *
 * 3. 每个单体的着色器要求（详见顶点/片元分支内注释）：
 *    uKind=0 ribbon：基础斩击 / 剑气单体，未来多数斩击技能共享此轨迹渲染原语；
 *                    近身挥砍、远程剑气、横扫均由轨迹、曲率、宽度、颜色及时间参数组合，
 *                    不为技能新建单体/着色器。轨迹与材质保持分离，允许复用同一条带实例。
 *    uKind=1 ring  ：环形带扩散，shape 控透视椭圆、width 控环宽；
 *    uKind=2 spark ：通用粒子系统的原型，碎星仅为第一种粒子材质，不是最终独立系统；
 *                    后续拆分发射器、种子化生成、运动/寿命、拖尾及材质，支持不同粒子形态、
 *                    任意颜色与合理范围随机，保持实例池、批处理和共享云纹理；
 *                    shape 控散角、width 控拖尾。禁止为每种粒子效果重新编译 shader。
 *    uKind=3 smoke ：错层烟团，shape 控上升、width 控蓬松；
 *    uKind=4 decal ：八重对称星轨刻印，shape 控透视、width 控刻线；
 *    uKind=5 sheet ：手绘贴片，仅做等比适配、缩放与消散遮罩；
 *    uKind=6 outline：任意轮廓几何的击中扩张，形态来自剖分后的轮廓顶点，
 *                     aRig/aRig2 提供时长/缓动/旋转/双向外扩/半径范围。
 *    uKind=7 flame：纵向翻卷的火焰，shape 控高度、width 控宽度；
 *    uKind=8：每个实例只画喷口、束芯、流线、命中四者之一，射程与宽度独立；
 *    uKind=9 magic：按 aRig.w 选择独立弹芯或尾迹，同一射程和时间曲线，width 分别控制晶核大小/尾长。
 *    uKind=10 volume-flame：实时三维密度积分、温度分层和云纹扰动；烟/余烬独立复用。
 *    uKind=11 dawn-burst：闪爆、黑棘、气浪、双弧与余烬在同一次绘制内合成。
 *    uKind=12..18：电弧、喷流、冰晶、水冠、风道、蜂巢和地裂。19..21 复用粒子池，分别生成崩片、花瓣和液珠。
 *    uKind=22 eclipse：按真实秒数推进日冕和碎片，归一化时序仅控制显隐。
 *    所有分支必须：颜色可替换、alpha 随起止时间淡入淡出、除手绘贴片外无外部贴图也能成立、
 *    多实例通过 gl_InstanceID + 种子错开，且不读其他单体专属的常量。
 *
 * 4. UV 与采样层不属于单体：
 *    uv 只是标准 0..1 采样坐标；FTX 贴图采样框 uBox、调色板 fetch、残差合成、
 *    UV 扭曲（warpStudioUv / 各种 warpMode）、云场密度 uCloud、模板裁剪 stencil
 *    都是渲染绑定与采样问题，不是特效单体本体。更换贴图、调色板、UV 采样或
 *    遮罩规则时不需要、也不应该修改任何单体的形态 shader。
 * ============================================================ */
/* 七组 vec4 按活跃轨道填入实例缓冲，粒子由实例号生成。 */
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
varying vec2 vBase;
varying vec2 vOutline;
varying vec3 vEnergy;
const float TAU = 6.283185307;
float sat(float x) { return clamp(x,0.,1.); }
float square(float x){return x*x;}
mat2 turn(float a) {float c=cos(a),s=sin(a);return mat2(c,s,-s,c);}
`

export const vertexShader = common + SPARK_VERTEX_GLSL + FORM_VERTEX_GLSL + /* glsl */ `
uniform bool uFtx;
attribute vec4 aPose;
attribute vec4 aColor;
attribute vec4 aStyle;
attribute vec4 aTime;
attribute vec4 aPowerWarp;
// 轮廓单体参数：aRig = (扩张时长, 缓动标记, 持续旋转速度, X 外扩倍率)
//             aRig2 = (Y 外扩倍率, 径向半径范围, 保留, 保留)
// 火焰、激光、魔法子弹复用 aRig.xyz 存辉光、碎片密度、加色标记。
// 光束用 aRig.w 选择单体，aRig2 存裁剪中心到两端的距离、可见半长和半高。
// 程序粒子使用 aRig2.z 保存混合模式，w 选择发射模式；aRig.w 仍为粒子索引。
attribute vec4 aRig;
attribute vec4 aRig2;
flat out int vWarpMode;
void main() {
  float t=sat((uClock-aTime.x)/(aTime.y-aTime.x));
  float k=1.-square(1.-t);
  float shape=aStyle.x, w=aStyle.y;
  float seed=aTime.w;
  vec2 p=uv*2.-1.;
  vec2 q=p;
  float fieldLift=0.;
  vUv=uv;
  vBase=vec2(0.);
  vOutline=vec2(0.);
  vEnergy=aRig.xyz;
  vColor=aColor;
  vPower=aPowerWarp.x;
  vWarpMode=int(aPowerWarp.y);
  vPalette=aPowerWarp.zw;
  vStyle=aStyle;
  vPhase=vec4(t,t,seed,aTime.z);
  // ---- 单体形态族：全部在同一个 shader 程序内按 uKind 分支 ----
  if(uKind==0){
    // ribbon：颜色/粗细/弧度都从实例属性读取；width 宽、shape 弧度。禁止写死颜色或尺寸。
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
    // ring：冲击环仅绘制环带，不覆盖无效中心；shape 控透视、width 控环宽。
    float a=uv.x*TAU;
    float radius=.12+.88*(1.-pow(1.-t,3.));
    if(!uFtx&&aRig2.w>.5){
      // Fixed outer radius 1: this is a soft area of energy, not a drawn line.
      float inner=1.-(.12+.12*w);
      bool volume=aRig2.w>1.5;
      float ringV=volume?min(1.,uv.y*2.):uv.y;
      q=vec2(cos(a),sin(a)*(.18+.82*shape))*mix(inner,1.,ringV);
      // Joined geometry: first half is the annulus, second half rises along
      // the local surface normal at the same outer radius. No extra pass.
      if(volume)fieldLift=max(0.,uv.y*2.-1.)*aRig2.x*(.86+.14*sin(a*5.+seed*TAU));
      vOutline.x=volume?2.:1.;
      vOutline.y=float(aPowerWarp.z>=1.);
    }else q=vec2(cos(a),sin(a)*(.18+.82*shape))*(.53+.59*uv.y)*radius;
  } else if(uKind==2 || uKind==3) {
    // spark / smoke：同一实例模板按种子展开成多个粒子；count 决定实例数量，
    // shape/width 分别改变散角/上升与拖尾/蓬松，颜色与透明度由 aColor 决定。
    float i=!uFtx?aRig.w:float(gl_InstanceID % uParticles);
    vec3 s=fract((i+seed*17.)*vec3(.618034,.754878,.438579)+vec3(.2,.4,.14));
    float a=sat((t-.15*s.y)/(.56+.28*s.z));
    vPhase.y=a;
    vPhase.z=s.z;
    float r=(s.x-.5)*TAU;
    if(uKind==2){
      if(uFtx){
        r=r*shape+1.570796;
        vec2 dir=vec2(cos(r),sin(r));
        float d=(1.-pow(1.-a,3.))*(.32+s.y*.86);
        float hw=(.004+.017*w)*(.45+s.z);
        float len=(.024+w*.22)*(.32+s.y)*(.18+1.-a);
        bool star=(gl_InstanceID % uParticles)%7==0;
        vPhase.z=star ? -max(.0001,s.z) : s.z;
        vec2 offs=star ? turn(.32+a*.72)*p*hw*4.8 : turn(r)*vec2(p.x*len,p.y*hw);
        q=dir*d+offs-vec2(0.,a*a*.31);
      }else if(aRig2.w>.5){
        // The same particle pool serves a continuous ember emitter, rather than a burst.
        uint key=sparkHash(uint(seed*16777216.)^sparkHash(uint(i)+1u));
        vec3 sr=vec3(sparkRandom(key,11u),sparkRandom(key,29u),sparkRandom(key,71u));
        vec3 ex=vec3(sparkRandom(key,131u),sparkRandom(key,197u),sparkRandom(key,257u));
        float birth=.025+.66*sr.x;
        float life=min(1.-birth,.31+.38*ex.y);
        a=sat((t-birth)/life);
        vPhase.y=a;
        vPhase.z=max(.0001,ex.z);
        float spread=.16+.42*shape;
        float originX=(sr.y-.5)*spread;
        float originY=.30+.66*ex.x;
        float rise=.74+.58*sr.z;
        float drift=(ex.z-.5)*(.28+.70*shape);
        float phase=ex.x*TAU;
        float older=max(0.,a-.075);
        vec2 center=vec2(originX+drift*a+.075*sin(phase+5.3*a)*a,originY+rise*a-.18*a*a);
        vec2 prev=vec2(originX+drift*older+.075*sin(phase+5.3*older)*older,originY+rise*older-.18*older*older);
        vec2 heading=normalize(center-prev+vec2(0.,.0001));
        float hw=(.005+.013*w)*(.62+.75*sr.z)*(1.-.24*a);
        float tail=(.018+.050*w)*(.65+.68*ex.y)*(1.-.42*a);
        q=center+heading*(p.x-.38)*tail+vec2(-heading.y,heading.x)*p.y*hw;
        vEnergy=vec3(.52+.48*sr.z,ex.y,sr.z);
        vOutline=vec2(aRig2.z,1.);
      }else{
        // Independent pseudo-random draws instead of a shifted low-discrepancy lattice.
        uint key=sparkHash(uint(seed*16777216.)^sparkHash(uint(i)+1u));
        vec3 sr=vec3(sparkRandom(key,11u),sparkRandom(key,29u),sparkRandom(key,71u));
        vec3 extra=vec3(sparkRandom(key,131u),sparkRandom(key,197u),sparkRandom(key,257u));
        a=sat((t-.16*extra.x)/(.54+.32*extra.y));
        vPhase.y=a;
        float angle=(sr.x-.5)*TAU*shape+1.570796;
        vec2 dir=vec2(cos(angle),sin(angle));
        float distance=.32+sr.y*.86;
        float d=(1.-pow(1.-a,3.))*distance;
        // A continuous distribution: a few long luminous comets, many tiny fragments.
        // Main comet slots use a seed-shifted permutation; each still has independent shape.
        bool hero=mod(i+floor(seed*4.),4.)<.5;
        float rank=hero?(.76+.24*extra.z):(.12+.49*smoothstep(.15,.9,extra.z));
        float hw=(.004+.017*w)*(.72+.73*sr.z);
        float maxLen=(.024+w*.22)*(.32+sr.y)*(.18+1.-a)*(hero?2.1:1.05);
        float age=max(0.,a-(.10+.40*rank));
        vec2 center=dir*d-vec2(0.,a*a*.31);
        vec2 past=dir*((1.-pow(1.-age,3.))*distance)-vec2(0.,age*age*.31);
        vec2 chord=center-past;
        float span=length(chord);
        vec2 heading=span>.00001?chord/span:dir;
        // At most ceil(count/7) glints; other particles carry individual tail lengths.
        bool star=mod(i+floor(seed*7.),7.)<.5;
        vPhase.z=star?-max(.0001,extra.z):max(.0001,extra.z);
        float prominence=.27+.73*rank;
        vEnergy=vec3(.28+.72*prominence,extra.y,rank);
        vOutline.x=aRig2.z; // 程序粒子：选择与透明画布相符的光能分配。
        float lengthScale=min(maxLen,max(hw*2.0,span*.94))*(hero?1.:(.42+.58*rank));
        float widthScale=hw*(hero?(2.05+.75*extra.z):(.65+.35*extra.z));
        // The trailing quad follows the chord from actual earlier motion, not an arbitrary rotation.
        vec2 normal=vec2(-heading.y,heading.x);
        vec2 offs=star?turn((extra.z-.5)*TAU+a*.9)*p*hw*(2.1+2.7*rank):
          heading*(p.x-.59)*lengthScale+normal*p.y*widthScale;
        q=center+offs;
      }
    }else{
      // Smoke: seeded overlapping density volumes; no fixed ribbon silhouette.
      vOutline=vec2(aRig2.y,aRig2.w); // anchored plume flag and optical density
      a=uFtx?sat((t-.16*s.y)/(.79+.19*s.z)):
        sat((t-.23*(i+.35*s.y)/max(1.,float(uParticles)))/(.74+.23*s.z));
      vPhase.y=a;
      float expansion=(1.-exp(-3.8*a))/(1.-exp(-3.8));
      float size=.42*(.55+w)*(.69+.6*s.z)*(.37+.63*expansion);
      float drift=(s.y-.5)*(.11+.27*a);
      vec2 center=vec2(cos(r)*(.045+.28*expansion)+drift,
                       .095*sin(r)+a*(.24+shape*.73)-.24);
      if(uFtx){
        q=center+turn(.24*sin(r)+a*(s.y-.5)*.88)*p*size;
      }else{
        // Clustered, unequal density billboards drift together as one plume.
        // The base size is still the full-budget upper bound, and area never increases.
        float aspect=.83+.49*s.x;
        float angle=(s.z-.5)*1.8+a*(s.y-.5)*.8;
        // Quasi-continuous ascending plume: older parcels expand and spread, younger
        // ones remain near the origin. Seed controls the gentle sideways drift.
        float spread=.19+.38*expansion;
        float rise=a*(.28+shape*.71);
        vec2 clustered=vec2((s.x-.5)*spread*1.3+.075*sin(3.4*a+r),rise-.23+(s.y-.5)*.16);
        if(aRig2.y>.5){
          // Continuous parcels originate at the local combustion source; hot gas rises
          // and expands, and the plume only drifts sideways after leaving its root.
          float travel=aRig2.x*(.6*a+.4*sqrt(a));
          float spreadUp=mix(.10,.58,expansion);
          clustered=vec2((s.x-.5)*spreadUp+.10*a*sin(4.6*a+r),travel);
          size*=mix(.64,1.,expansion);
        }
        q=clustered+turn(angle)*(p*vec2(aspect,.94/aspect))*size;
      }
    }
    if(a<=0.||a>=1.) q=vec2(0.);
  } else if(uKind==4){
    // decal：星轨刻印；shape 改变纵向透视，width 在片元里改变刻线粗细。
    q*=vec2(1.,.24+.76*shape)*(.56+.44*(1.-pow(1.-t,5.)));
  } else if(uKind==5){
    // sheet：手绘贴片只做画布比例适配与缩放；颜色完全来自 FTX 或 aColor，不含程序花纹。
    q*=vec2(min(1.,uAspect),min(1.,1./uAspect))*(.72+k*shape*.5);
  } else if(uKind==6){
    // outline：基础几何已经是归一化、三角剖分后的轮廓变体；这里只读取实例参数做
    // 持续旋转、X/Y 独立外扩和缓动，多边形形状本身作为几何数据传入，不编译专属 shader。
    vec2 op=position.xy;
    float elapsed=max(0.,uClock-aTime.x);
    float life=max(1e-4,aTime.y-aTime.x);
    float dur=aRig.x;
    float d=dur>0.?clamp(elapsed/dur,0.,1.):1.;
    float e=aRig.y>.5?1.-pow(1.-d,3.):d;
    float spin=aRig.z*elapsed;
    float c=cos(spin), s=sin(spin);
    op=vec2(c*op.x-s*op.y,s*op.x+c*op.y);
    op*=vec2(mix(1.,aRig.w,e),mix(1.,max(.01,aRig2.x),e));
    q=op;
    vBase=position.xy;
    vOutline=vec2(clamp(elapsed/life,0.,1.),aRig2.y);
  } else if(uKind==7){
    // flame：保留点火和熄灭时飞离主体的焰片空间，根部在局部 y=-.78。
    q=vec2(p.x*(.39+.47*w),(p.y+.78)*(.67+.48*shape)-.78);
  } else if(uKind==8){
    q=p*aRig2.zw;
    vBase=q;
    vOutline=aRig2.xy;
    vPhase.y=aRig.w;
    // 纹理按完整画布取样。程序细节在局部距离上生成，不随屏幕裁剪伸缩。
    float padding=aRig.w==2. || aRig.w==3. ? 0. : aRig2.w;
    vUv.x=(aRig2.x+q.x+padding)/max(.00001,aRig2.x+aRig2.y+2.*padding);
  } else if(uKind==9){
    // Core and trail are independent billboards but share the same local flight position.
    float flight=sat((t-.09)/.85);
    float trail=1.13*w*smoothstep(.08,.52,t);
    bool trailPart=aRig.w>1.5;
    if(trailPart){
      q=vec2(mix(-.37-trail,.03,uv.x),p.y*.37);
      vBase=q/.37;
      vOutline.y=(.40+trail)/.37;
    }else{
      q=p*(.29+.10*w);
      vBase=p;
      vOutline.y=2.;
    }
    vOutline.x=aRig.w;
    q.x+=(2.*flight-1.)*.84*shape;
    vPhase.y=trail/.37;
  }else if(uKind==10){
    // Ground-anchored local view of a real-time 3-D fire volume; shape and width independent.
    q=vec2(p.x*(.46+.36*w),(p.y+1.)*(.49+.45*shape)-.78);
    vPhase.y=max(0.,uClock-aTime.x);
  }else if(uKind==11){
    // The outer envelope is static. The front and debris move inside it.
    q=p*(.6+.65*shape);
  }else if(uKind==22){
    vPhase.y=max(0.,uClock-aTime.x);
  }else if(uKind>=12){
    q=formVertex(p,t,shape,w,seed,uFtx?float(gl_InstanceID % uParticles):aRig.w);
  }
  q=mat2(aPose.z,aPose.w,-aPose.w,aPose.z)*q+aPose.xy;
  q.y+=fieldLift*length(aPose.zw); // in the editor project the normal into the preview plane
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
uniform float uMaterialSeed;

float lineAt(float x,float width){
  return 1.-smoothstep(width,width+max(fwidth(x),.0008),abs(x));
}
float peak(float x,float k){return 1./(1.+k*x*x);}
// 有符号边距的抗锯齿切面。破片和扫线在局部坐标中生成，不额外读取纹理。
float facet(float d){
  float aa=max(.0008,.58*fwidth(d));
  return smoothstep(-aa,aa,d);
}
float tri(float t){return 1.-4.*abs(fract(t)-.5);}
float falloff(float r){return square(sat(1.-r*r));}
float glint(vec2 p){
  vec2 q=abs(p);
  return facet(1.-q.x-q.y-26.*q.x*q.y);
}
// 每条流线独立推进；晶片在格内收尖，速度与观察尺寸无关。
float debris(vec2 uv,float travel,float seed){
  float lane=floor(uv.y);
  float scroll=travel*(.65+.7*fract(.618*lane+seed));
  uv.x+=lane*.7549-scroll+seed;
  vec3 id=fract(floor(uv.x)*vec3(.439,.583,.713)+lane*vec3(.718,.398,.615)+seed);
  vec2 d=fract(uv)-.5;
  d.y+=.48*(id.y-.5)+.46*d.x*(id.z-.5);
  float h=.042+.11*id.y;
  float span=.065+.26*square(id.z);
  float cut=1.-abs(d.x)/span-abs(d.y)/h;
  return smoothstep(-.45,.24,cut)*smoothstep(id.x,id.x+.08,.67*vEnergy.y)*(.54+.46*id.z);
}
// 瞬发星芒保留明显的主轴和不等长尖角。
float flashRays(vec2 p,float phase){
  float angle=atan(p.y,p.x+.00001);
  float ray=abs(tri(angle*1.432394+phase));
  float span=.19+.37*square(sin(5.*angle+phase))+.3*square(cos(3.*angle));
  return facet(.1+span*square(square(square(ray)))-length(p));
}
${BEAM_GLSL}
${SMOKE_GLSL}
${CLOUD_MATERIAL_GLSL}
${SPARK_FRAGMENT_GLSL}
${VOLUME_FIRE_GLSL}
${DAWN_BURST_GLSL}
${ECLIPSE_GLSL}
${FORM_FRAGMENT_GLSL}
${CLOUD_GRAIN_COORDS_GLSL}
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
  // ---- 采样层（UV / 贴图 / 云场 / 模板）：属于绑定与采样，不属于单体本体 ----
  if(vStyle.z>0.) uv0=warpStudioUv(uv0,t,vStyle.z,vWarpMode);
  vec2 p=uv0*2.-1.;
  // Coordinate transforms reuse one shared texture: stretch along each effect's local motion.
  vec2 cuv=uv0*vec2(.82,.43)+vec2(-t*.28,.035*t);
  if(uKind==1 && vStyle.w>0.) {
    float bandY=vOutline.x>1.5?min(1.,uv0.y*2.):uv0.y;
    vec2 around=vec2(cos(uv0.x*TAU),sin(uv0.x*TAU));
    cuv=around*(.34+.16*bandY)+t*.13;
    if(vOutline.x>1.5&&uv0.y>.5){
      // The shared live cloud becomes long rising filaments. Mirror-period
      // sampling below makes a full two-unit scroll seamless at loop wrap.
      float h=uv0.y*2.-1.;
      cuv=around*.68+vec2(.18*sin(TAU*t),h*.56-2.*t);
    }
  }
  if(uKind==2) cuv=uv0*vec2(.34,.20)+vec2(-t*.22,.05*t);
  if(uKind==4) cuv=turn(.26*t)*(uv0-.5)*.74+.5;
  if(uKind==5) cuv=uv0*.73+vec2(-.09*t,.035*t);
  if(uKind==6) cuv=vBase*.84+.5+vec2(-.12*t,.08*t);
  if(uKind==8){
    // Beam core/flow sample local longitudinal distance, NOT normalized total length.
    // A long beam keeps the same grain scale as a short one.
    int part=int(a+.5);
    if(part==2 || part==3) cuv=vec2((mod(vOutline.x,12.)+vBase.x)*.70-.85*t,vBase.y*4.6+.04*t);
    else cuv=(vBase+vec2(vOutline.x,0.))*1.65+vec2(-.18*t,.26*t);
  }
  if(uKind==9) cuv=uv0*vec2(.90,.36)+vec2(-t*.68,.07*t);
  if(uKind==3) {
    // Advect the shared cloud through a rolling local flow (no new texture).
    float spin=seed*TAU;
    vec2 z=turn(.35*sin(spin))*(uv0-.5);
    z=turn((.65+1.1*a)*exp(-3.4*dot(z,z))+.17*sin(7.*z.y+spin))*z;
    z+=vec2(.045*sin(8.*z.y+spin+2.*a),.036*sin(9.*z.x-spin+1.7*a));
    cuv=z*vec2(.30,.40)+.5+vec2(.055*a,-.092*a);
  }
  if(uKind==7 || uKind==10) cuv=uv0*vec2(.32,.54)-vec2(0.,.8*t);
  // Grain is another view of the existing dynamic cloud, not a second noise field.
  // Reuse the original sample for both deformation and pigment. Scale changes
  // coordinates only; every instance still binds the same two cloud buffers.
  bool cloudGrainEnabled=!uFtx && uKind!=11 && vPhase.w>0.;
  if(cloudGrainEnabled){
    vec2 pos=grainCoordinates(uv0,p,t,a);
    cuv=pos*(.42*exp2(1.7-2.4*vPalette.y))+.5;
  }
  cuv+=vec2(seed,seed*.47);
  // Stable per-release material variation; smoke already carries its independent instance seed.
  float ghostPhase=TAU*fract(uMaterialSeed+seed*.618034);
  if(uKind!=3)cuv+=vec2(fract(uMaterialSeed*1.618034),fract(uMaterialSeed*2.414214));
  // 云场两端不连续，长距离平移的采样坐标在边缘镜像折回。
  cuv=.999-abs(fract(.5*cuv)*2.-1.)*.998;
  float n=(vStyle.w>0. || cloudGrainEnabled) ? density(cuv) : .5;
  float noise=(n-.5)*vStyle.w;
  // Signed pigment and ridge come from the very same density sample.
  // No cloud available = neutral material, never a procedural-noise fallback.
  vec2 grain=vec2(0.);
  if(cloudGrainEnabled && uCloud){
    float signedDensity=2.*n-1.;
    grain=vec2(signedDensity,.56-abs(signedDensity))*vPhase.w;
    noise+=grain.x*.58;
  }
  // One shared density sample, continuous material response. No extra texture read or pass.
  float material=cloudGrain(n);
  float materialVein=cloudVein(n);
  float materialStrength=sat(vStyle.w)*float(uCloud);
  float ghostDensity=cloudFill(material,materialStrength)*(.84+.24*sin(ghostPhase));
  float alpha=smoothstep(0.,.08,t)*(1.-smoothstep(.49,1.,t));
  vec3 ink=vColor.rgb;
  if(cloudGrainEnabled && uCloud){
    ink=mix(ink*ink,ink,sat(1.+grain.x*1.16));
    ink=mix(ink,vec3(1.),sat(.51*grain.x+.17*grain.y));
    ink*=max(.35,1.+.61*grain.x);
  }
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
  if(uKind==1 && vOutline.x>.5){
    // Soft flowing cloud band, no line, glyph, or extra noise generator. The
    // transparent outer edge is precisely the authored unit radius.
    bool curtain=vOutline.x>1.5&&uv0.y>.5;
    float radial=vOutline.x>1.5?min(1.,uv0.y*2.):uv0.y;
    float edge=smoothstep(0.,.40,radial)*(1.-smoothstep(.78,1.,radial));
    float pattern=mix(.72,.40+1.05*smoothstep(.18,.82,n),materialStrength);
    float swell=.82+.18*sin(TAU*(uv0.x*5.-t)+ghostPhase);
    float visibility=vOutline.y>.5?1.:smoothstep(0.,.07,t)*(1.-smoothstep(.92,1.,t));
    float alphaField=edge*pattern*swell*visibility*vColor.a;
    if(curtain){
      float h=uv0.y*2.-1.;
      float plume=smoothstep(.17,.88,n);
      float fade=smoothstep(0.,.15,h)*(1.-smoothstep(.15,1.,h));
      // Soft, irregular mist rather than a solid glowing fence.
      float filaments=mix(.24,.14+.86*plume,materialStrength);
      alphaField=fade*filaments*swell*visibility*vColor.a*.78;
    }
    vec3 tint=mix(ink,vec3(1.),.14+.25*material);
    gl_FragColor=vec4(tint*vPower,clamp(alphaField,0.,1.));
    return;
  }
  if(uKind==22){
    gl_FragColor=eclipse(p,t,a,shape,w,fract(seed+uMaterialSeed),ink,noise,mask*vColor.a);
    return;
  }
  if(uKind>=12){
    vec2 local=p;
    if(uKind==12 || uKind==13 || uKind==15 || uKind==16) local+=grain*vec2(.056,.045);
    gl_FragColor=formPixel(local,t,a,shape,w,fract(seed+uMaterialSeed),ink,noise);
    gl_FragColor.rgb*=max(.33,1.+grain.x*.50+grain.y*.24);
    gl_FragColor.a*=mask*sat(1.+grain.x*.61+grain.y*.25);
    return;
  }
  if(uKind==11){
    gl_FragColor=dawnBurst(uv0*2.-1.,t,w,fract(seed+uMaterialSeed),ink,mask*vColor.a,noise);
    return;
  }
  if(uKind==10){
    // Live emission/absorption integration through turbulent 3-D combustion gas.
    vec4 volume=fireVolume(uv0,a,fract(seed+uMaterialSeed),n,materialStrength);
    float optical=volume.a;
    vec3 base=pow(max(ink,vec3(0.)),vec3(1.45));
    vec3 warm=pow(max(ink,vec3(0.)),vec3(.62));
    vec3 hotTint=mix(warm,vec3(1.),.60);
    // Optical emission is integrated in the live volume. Tone-map intensity separately
    // from chromaticity; per-channel clipping washes the entire fire into pale yellow.
    vec3 light=base*volume.r*.8+warm*volume.g*1.5+hotTint*volume.b*2.2;
    light*=mix(1.,.78+.44*material,materialStrength*.65);
    float value=max(light.r,max(light.g,light.b));
    float brightness=1.-exp(-value*vPower*2.9);
    float ignition=smoothstep(0.,.10,t)*(1.-smoothstep(.74,1.,t));
    float energy=ignition*mask*vColor.a*brightness*smoothstep(.006,.065,optical);
    float opacity=pow(energy,mix(.53,.40,vEnergy.z));
    gl_FragColor=vec4(light/max(.0001,value),opacity);
    return;
  }
  // ---- 单体形态层：只负责把“这一瞬的形态”变成 body/hot 明暗与遮罩 ----
  // 所有颜色都从 ink（aColor 或 FTX 采样结果）推导，禁止在分支内写死颜色常量。
  float body=0., hot=0.;
  float halo=0., accent=0.;
  float auxiliary=0.;
  if(uKind==0){
    // ribbon：shape 改弯曲幅度，width 改刃宽；颜色替换只影响 ink。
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
    // Wispy residual fill behind the cutting edge, bounded by the original ribbon mesh.
    float wakeCenter=g+(.46+.10*sin(ghostPhase))*taper;
    float wake=falloff(wakeCenter/max(.06,.36*taper))*(1.-smoothstep(-.11,.02,g));
    float echoBlade=peak(g+.62*taper,245.)+.65*peak(g+.79*taper,135.);
    float tail=smoothstep(.02,.13,x)*(1.-smoothstep(.70,.99,x))*taper;
    auxiliary=ghostDensity*tail*(1.47*wake+.74*echoBlade)*(1.-.23*t);
    // 沿已有刃线移动的高光，色块与细丝共用这次采样。
    float glint=peak(x-(t*2.65-.19),100.);
    hot=lineAt(outer,.049*taper)*(.72+.75*glint)+.49*peak(outer,530.)+(.32+.61*glint)*arc;
    body*=1.+.34*glint;
    alpha*=smoothstep(.0,.14,taper)*(1.-smoothstep(.82,1.,abs(p.y)));
  }else if(uKind==1){
    // ring：shape 改椭圆透视，width 改环带宽度与断口密度。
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
    float echoFog=peak(v+.38+.07*sin(ghostPhase),12.)*smoothstep(-.99,-.78,v)*(1.-smoothstep(-.06,.10,v));
    float echoTrace=peak(v+.58+.065*cos(ghostPhase),250.);
    auxiliary=ghostDensity*(1.12*echoFog+.78*echoTrace)*(1.-.30*t);
    hot=lineAt(y,.026+broad*.11)+.52*echo+spike*.4*peak(y,4.);
    alpha*=1.-smoothstep(.79,1.,abs(p.y));
  }else if(uKind==2){
    // spark：vPhase.z<0 画星芒轮廓，否则画菱形碎片；形状由顶点阶段参数决定。
    vec2 z=abs(p);
    if(uFtx){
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
      alpha*=1.+noise*.9;
    }else if(vOutline.y>.5){
      // Tiny irregular glowing coal with a short, tapered incandescent wake, no star flare.
      float head=falloff(length(vec2((p.x-.38)*3.2,p.y*1.65)));
      float tail=smoothstep(-.96,-.55,p.x)*(1.-smoothstep(.26,.48,p.x));
      float taper=mix(.12,.60,smoothstep(-.92,.34,p.x));
      float filament=falloff(p.y/max(.06,taper))*tail;
      body=.88*head+.37*filament;
      hot=head*(1.-.63*a)+.20*filament;
      auxiliary=.13*falloff(length(vec2((p.x-.36)*1.42,p.y*.86)))*(1.-a);
    }else if(vPhase.z<0.){
      // Small irregular four-point star with off-axis glint and a granular outer glow.
      vec2 g=turn(.37*sin(seed*TAU))*p;
      float rays=max(peak(g.x,1080.)*peak(g.y,5.),.63*peak(g.y,1150.)*peak(g.x,9.));
      float diagonal=glint(turn(.65)*g/vec2(.57,.28));
      body=.25*falloff(length(z))+.65*rays+.10*diagonal;
      hot=.68*rays+facet(.16-z.x-z.y)+.19*diagonal;
      auxiliary=ghostDensity*.29*falloff(length(g)*1.20);
      alpha*=vEnergy.x;
    }else{
      vec3 trail=sparkTrail(p,seed,a,vEnergy,ghostDensity,material,noise);
      body=trail.x;hot=trail.y;auxiliary=trail.z;
      alpha*=vEnergy.x;
    }
    float particleLife=smoothstep(0.,.09,a)*(1.-smoothstep(uFtx?.42:.46,1.,a));
    if(!uFtx) alpha=vEnergy.x*particleLife*(1.-smoothstep(.84,1.,t));
    else alpha*=particleLife;
    alpha*=1.-smoothstep(.81,1.,max(z.x,z.y));
    hot*=1.24-.64*a;
  }else if(uKind==3){
    // smoke：由实例种子决定每团上升位置，shape/width 改体积与受光边缘。
    float light=.52*p.y+.26*p.x+noise*.40;
    // The old FTX envelope is unchanged; untextured smoke synthesizes density.
    float phase=seed*TAU;
    float mass=0.;
    if(uFtx){
      vec2 z=p;
      z.x+=.095*sin(5.*z.y+phase+2.4*a);
      z.y+=.075*sin(5.5*z.x-phase+1.4*a);
      vec2 lobe=turn(.45*sin(phase)+.32*a)*z;
      float m0=falloff(length((lobe-vec2(-.20,-.13))*vec2(1.42,1.35)));
      float m1=falloff(length((lobe-vec2(.25,.05))*vec2(1.65,1.34)));
      float m2=falloff(length((lobe-vec2(-.05,.36))*vec2(1.74,1.78)));
      mass=mix(falloff(length(lobe*vec2(1.06,1.12))),1.-(1.-m0)*(1.-.86*m1)*(1.-.77*m2),.79);
    }
    float detail=n;
    if(!uFtx && materialStrength>0.) {
      vec2 detailUv=turn(.53)*(cuv-.5)*1.8+vec2(.31,-.17)+vec2(-.045,.04)*a;
      detailUv=.999-abs(fract(.5*detailUv)*2.-1.)*.998;
      detail=density(detailUv);
    }
    float cloudPattern=mix(.56,n*.73+detail*.27,materialStrength);
    if(!uFtx) mass=smokeMass(p,seed,a,w,cloudPattern);
    // The density texture participates in extinction instead of merely coloring a round mask.
    float rho;
    if(uFtx){
      float erosion=.035+.15*a+.10*(1.-cloudPattern)*(1.-.52*mass);
      rho=smoothstep(0.,.86,max(0.,mass*(.61+.50*cloudPattern)-erosion));
    }else{
      // Density decreases smoothly with parcel expansion. Texture only adds small-scale
      // extinction variation; the underlying cloud volume retains coherent soft edges.
      rho=mass*mix(.76,1.18,cloudPattern)*mix(1.,.48,a);
    }
    // Beer-Lambert extinction with deliberately modest optical depth.
    float opacity=1.-exp(-(uFtx?3.0:.52*vOutline.y)*rho);
    float life=smoothstep(0.,.105,a)*(1.-smoothstep(vOutline.x>.5?.66:.52,1.,a));
    float outer=1.-smoothstep(.76,1.,max(abs(p.x),abs(p.y)));
    if(!uFtx){
      // Approximate self-shadowing and a bright cloud-facing side from the density slope.
      // Derivatives use the current sample (no extra light-ray texture fetches).
      // Shade the smooth body, never the sharp cloud texture gradient (which resembles metal folds).
      float gradX=dFdx(mass)/max(length(dFdx(p)),.0001);
      float gradY=dFdy(mass)/max(length(dFdy(p)),.0001);
      float slope=.67*gradY+.38*gradX;
      float diffuse=sat(.54-.09*slope/(1.+abs(slope))+.12*p.y-.055*p.x);
      float luma=dot(ink,vec3(.299,.587,.114));
      vec3 neutral=mix(ink,vec3(luma),.48);
      vec3 dark=neutral*vec3(.53,.56,.59);
      vec3 lit=mix(neutral,vec3(.98),.12);
      vec3 smokeColor=mix(dark,lit,smoothstep(.06,.93,diffuse));
      smokeColor*=mix(.9,1.09,cloudPattern)*mix(.97,1.03,detail);
      gl_FragColor=vec4(smokeColor*vPower,sat(opacity*life*outer*vColor.a));
      return;
    }
    body=.52+.32*smoothstep(-.34,.54,light);
    hot=.11*smoothstep(.10,.65,light);
    alpha*=opacity*life*outer;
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
    // A single restrained, partial echo in the outer ring; leave the original seal untouched.
    float echoAngle=abs(fract((theta-.035-.017*sin(ghostPhase)-t*.08)*8.+.5)-.5);
    float echoRadius=.82+.026*sin(ghostPhase+TAU*theta);
    float echoBand=peak(r-echoRadius,170.)*smoothstep(.70,.78,r)*(1.-smoothstep(.88,.96,r));
    float brokenEcho=smoothstep(.25,.46,echoAngle)*smoothstep(.1,.66,material);
    auxiliary=ghostDensity*echoBand*brokenEcho*.39
      *smoothstep(.20,.40,t)*(1.-smoothstep(.65,.95,t));
    // 一次扫光依次点亮刻线，复用现有距离场。
    hot=(.38+.72*peak(r-(.12+1.65*t),110.))*(glyph+star+ticks)+peak(r,450.)+lineAt(c,.009)*peak(r-.86,60.);
    alpha=smoothstep(0.,.17,t)*(1.-smoothstep(.6,1.,t));
  }else if(uKind==5){
    // sheet：形态遮罩只负责时间淡出和 Ftx 噪声消散，外形由贴图 alpha 决定。
    float fade=smoothstep(1.-max(.001,w*.65),1.,t);
    body=1.;
    alpha*=1.-smoothstep(.0,1.,fade*(1.+noise*1.8));
  }else if(uKind==6){
    // outline：真实多边形确定形态，云材质仅施加在内部，不修改轮廓。
    float r=clamp(length(vBase)/max(1e-4,vOutline.y),0.,1.);
    body=mix(1.35,.55,smoothstep(0.,1.,r));
    hot=0.;
    alpha=smoothstep(0.,.05,vOutline.x)*(1.-smoothstep(.78,1.,vOutline.x));
  }else if(uKind==7){
    // flame：接地爆燃、主焰上卷、余焰脱落。以反向切口把亮面剖成不等长的焰片。
    float h=uv0.y-.11, x=p.x;
    float ignite=smoothstep(.0,.14,t);
    float end=smoothstep(.61,1.,t);
    float kick=peak(t-.14,350.);
    float phase=seed*TAU;
    float height=.17+ignite*(.55+.073*kick-.31*end);
    float y=(h-.34*end)/height;
    float advect=h*1.28-1.82*t;
    float curl=sin(advect*8.+phase);
    float twist=sin(advect*15.-.75*phase+.8*curl);
    float fold=tri(advect*2.9+.38*x+.24*seed);
    float rise=sat(y);
    float bend=(.29*curl+.12*twist-.16)*rise;
    float u=x-bend-.1*noise-.024*fold;
    float blade=u+.096*twist+.041*fold;
    float spread=1.+.27*kick-.36*end;
    float side=.23*sin(advect*11.+phase);
    // 主焰和两道卷边速度不同，顶端切碎后沿原方向继续上升。
    float spine=.55*spread*(.98-y)-abs(u);
    float left=.29*spread*(.8-y)-abs(u+.41-.23*y+side*(.32+y));
    float right=.26*spread*(.64-y)-abs(u-.49+.21*y+.115*twist);
    float field=max(spine,max(left,right));
    float splitBase=.078*end*(1.+sin(19.*x+phase+9.*t));
    field=min(field,2.8*(y-splitBase)-.72*x*x+.055+.043*twist);
    float ridges=sin(12.*blade+6.*advect+1.15*twist+phase);
    float veins=tri(3.4*u-1.9*advect+side+.5*noise);
    float tear=(.062*ridges+.025*veins+.088*noise)*(.47+rise);
    field+=tear-.22*end;
    field=min(field,1.07-y-.068*ridges);
    float slot=abs(blade+.17+.19*y)-.156*smoothstep(.06,.65,y);
    float slot2=abs(u-.36+.10*twist)-.145*smoothstep(.18,.62,y);
    field=min(field,min(slot,slot2)+.044-.021*ridges);
    float inner=field+.022*veins-.046*curl-.058*rise;
    float core=inner-.15*abs(blade)-.079*rise;
    float flame=facet(field);
    float sliver=facet(.014-abs(field+.058)) * smoothstep(.19,.41,y) * smoothstep(.17,.81,ridges);
    body=.5*flame+.43*facet(inner-.053)*flame+.24*facet(.008-abs(field-.028));
    hot=(.32*facet(inner-.098)+.31*facet(core-.14)+.35*facet(core-.23))*flame;
    // 贴地亮缝和扩散的扁环在主焰消失前先退场。
    float ground=length(vec2(x,9.*h));
    float base=peak(h,4600.)*falloff(x*1.45)*(1.-smoothstep(.54,.74,t));
    float ring=lineAt(ground-.26-.63*ignite,.012)*(.5+.5*tri(2.*x))*(1.-smoothstep(.13,.33,t));
    float drift=x-.58*h*x+.071*sin(10.*h-8.*t+phase);
    float embers=debris(vec2(h*5.,drift*5.4),t*4.4,seed);
    float sparks=debris(vec2(h*8.,(x+.07*curl-.42*x*h)*8.),t*7.,seed+.39);
    float plume=length(vec2(x,(h-.38)*1.84));
    float chips=(embers+.64*sparks)*smoothstep(.0,.12,h)*(1.-smoothstep(.58,.96,plume));
    chips*=(1.-smoothstep(.0,.15,h-t*2.9))*smoothstep(.05,.23,h-.39*end);
    float flash=glint(vec2((x+.11*curl)/.81,h/.075))*kick;
    body+=base+ring+chips+flash+sliver*.79;
    hot+=.95*base+.55*chips+.26*sliver+flash;
    halo=(.54*falloff(u)*falloff((y-.32)*1.22)+.46*peak(field,116.)*smoothstep(-.02,.06,y))*(1.-end);
    halo+=.84*falloff(ground)*(1.-smoothstep(.58,.78,t))+.36*kick*falloff(h*2.);
    halo*=falloff(.85*x)*(1.-smoothstep(.71,1.17,y))*(1.-smoothstep(.63,.99,plume));
    alpha=smoothstep(0.,.037,t)*(1.-smoothstep(.84,1.,t))*(1.-smoothstep(.67,.89,h));
  }else if(uKind==8){
    int part=int(a+.5);
    float height=part==2 || part==3 ? .082+.084*w : .30+.16*w;
    vec2 point=vBase+(uv0-vUv)*vec2(.43,2.*height);
    point.y+=noise*.025;
    vec4 beam=beamLayers(point,vOutline,part,height,t,seed,w);
    body=beam.x; hot=beam.y; halo=beam.z; accent=beam.w;
    alpha=smoothstep(0.,.028,t)*(1.-smoothstep(.89,1.,t));
  }else if(uKind==9){
    // Same shader, independent geometry/material branches. A trail never renders the crystal head.
    vec2 z=vBase+(uv0-vUv)*vec2(vOutline.y,2.);
    bool trailPart=vOutline.x>1.5;
    float charge=smoothstep(0.,.105,t);
    float surge=peak(t-.16,340.);
    float phase=TAU*seed-13.*t;
    float x=z.x,y=z.y;
    float r=length(z);
    if(trailPart){
    float f=sat(-x/(a+.48));
    float tailOn=smoothstep(0.,.3,a);
    float plume=(1.-f)*smoothstep(.02,.48,-x)*tailOn;
    float wave=sin(7.*f+phase);
    float offset=.122*wave+.045*tri(1.5*f-1.8*t+seed)+.085*noise;
    float center=y-offset*(1.-f);
    float gap=tri(-.87*x-.48*y-3.4*t+seed);
    float ribbon=facet(.19*plume+.036*gap-abs(center+.046*gap));
    float upper=center-(.36-.61*f+.14*wave);
    float lower=center+.37-.39*f-.14*tri(1.7*f-3.*t);
    float wings=facet(plume*.115-abs(upper))*smoothstep(-.94,-.28,gap);
    wings+=facet(.082*plume-abs(lower))*smoothstep(.03,.52,1.-f);
    float filament=lineAt(upper-.09,.009)+lineAt(lower+.056,.008);
    float chips=debris(vec2(-.95*x,5.7*y+.75*x),4.9*t,seed);
    float dust=debris(vec2(-1.75*x,7.3*y-.61*x),6.8*t,seed+.4);
    float sparks=(chips+.66*dust)*smoothstep(.0,.3,-x)*tailOn*(1.-smoothstep(.58,1.,f));
    sparks*=falloff(y)*1.65;
    float streak=facet(.051*plume-abs(center-.013*gap));
    body=(ribbon+.86*wings)*plume+filament*plume*.73+sparks;
    // Cloud-filled wakes remain bounded to the tail, never the crystal head.
    float cloudTail=plume*ghostDensity*falloff((center-.10*sin(ghostPhase+f*6.)*plume)/(.30+(.44+.08*cos(ghostPhase))*plume))*(1.-smoothstep(.82,1.,f));
    float trailEcho=peak(upper+.05,110.)+peak(lower-.05,110.);
    auxiliary=1.52*cloudTail+.49*ghostDensity*plume*trailEcho;
    hot=plume*(.51*wings+1.16*streak)+.61*sparks;
    accent=.94*plume*filament;
    halo=.89*plume*peak(center,11.)*falloff(1.45*center)*falloff(f);
    }else{
    // 菱形晶核的亮暗切面、带缺口的前弧、侧向破空刃。
    vec2 v=z/(.61+.39*charge+.08*surge);
    float diamond=abs(v.x-.036)+1.96*abs(v.y);
    float inside=facet(.59-diamond);
    float face=facet(.35-diamond-.34*v.y-.15*v.x);
    float glyph=lineAt(diamond-.68,.012)*smoothstep(-.52,.25,v.x);
    float ring=length(vec2(.9*v.x,v.y));
    vec2 rotated=turn(.47*phase)*v;
    float orbit=lineAt(ring-.44,.018)*smoothstep(.03,.19,min(abs(rotated.x),abs(rotated.y)));
    float bow=v.x+2.28*v.y*v.y-.72;
    float cut=1.-smoothstep(.36,.74,abs(v.y));
    float tip=facet(.063*cut-abs(bow))*cut;
    float edge=lineAt(bow-.192,.009)*cut;
    float shard=facet(.058-abs(abs(v.y)+.21*v.x-.418))*(1.-smoothstep(.12,.65,abs(v.x)));
    float sun=glint(turn(-1.18)*v/vec2(.88,.51));
    body+=.52*inside+.29*glyph+.75*orbit+.94*tip+.66*edge+.17*shard+sun;
    hot+=.71*face+.38*facet(.18-diamond)+.76*sun+.26*tip+.06*orbit;
    accent=.72*glyph+.82*shard;
    halo=(1.21*peak(r,8.)+.51*peak(bow,38.)*cut+surge*peak(r-.66,55.))*falloff(r);
    }
    alpha=charge*(1.-smoothstep(.86,1.,t));
  }
  // Shared material modulates pigment, body and scattered light, never geometry.
  // Keep FTX palette/alpha and crisp luminous cores: only a subtle material wash there.
  float paintedWeight=materialStrength*(uFtx?.34:(uKind==6?.72:1.));
  if(uKind==3)paintedWeight=0.; // procedural smoke has its own density/lighting response.
  float shapeCoverage=sat(max(body,hot)*3.);
  vec3 paintedInk=ink;
  if(paintedWeight>0.)paintedInk=cloudPigment(ink,material,materialVein,paintedWeight);
  if(paintedWeight>0. && uKind!=3 && uKind!=5){
    float core=smoothstep(.40,1.05,hot);
    float bodyWeight=paintedWeight*(1.-.76*core);
    body*=mix(1.,mix(.60,1.16,material),bodyWeight*.82);
    halo*=mix(1.,mix(.38,1.20,material),paintedWeight*.78);
    accent*=mix(1.,mix(.74,1.08,material),paintedWeight*.55);
    // Leave the narrow white core/edge legible rather than dissolving it into noise.
    hot*=mix(1.,mix(.91,1.03,material),paintedWeight*(1.-core)*.48);
  }
  float coverage=sat(alpha*mask*vColor.a);
  // Auxiliary light is a distinct density/opacity layer, not a second draw.
  vec3 auxiliaryTint=mix(ink,vec3(1.),.27+.19*materialVein);
  if(uKind>=7){
    // 深色外沿、饱和受光面、极窄高光都从当前主色求出。辉光使用解析衰减，无模糊通道。
    vec3 tint=clamp(paintedInk,0.,1.);
    vec3 wheel=tint.brg-tint.gbr;
    vec3 deep=max(vec3(0.),tint+wheel*(uKind==7?-.42:.37));
    deep=mix(deep*deep,deep*.77,paintedWeight*.56);
    vec3 lit=clamp(tint+wheel*(uKind==7?.47:-.18),0.,1.);
    vec3 color=mix(deep,tint,smoothstep(.22,.86,body))*sat(1.14*body);
    color=mix(color,lit,smoothstep(0.,mix(.45,.72,paintedWeight),hot));
    color=mix(color,vec3(1.),smoothstep(mix(.39,.54,paintedWeight),mix(.98,1.15,paintedWeight),hot));
    color+=accent*(uKind==8?tint.bgr:clamp(tint-.82*wheel,0.,1.));
    color+=max(0.,halo)*vEnergy.x*mix(deep,tint,.37)*(1.-.64*sat(body));
    color+=auxiliaryTint*sat(auxiliary)*(1.-.80*smoothstep(.42,1.05,hot));
    vec2 margin=min(vUv,1.-vUv);
    if(uKind!=8)coverage*=smoothstep(0.,.068,margin.x)*smoothstep(0.,.085,margin.y);
    color=clamp(color*vPower,0.,1.);
    // 非预乘画布再与页面合成。加色将 a² 写入画布，普通透明写 a；
    // 两种模式都将亮度均分给 RGB 和画布 alpha，避免弱辉光叠成一片白。
    float value=max(color.r,max(color.g,color.b));
    if(uKind==8){
      // 让窄高光保留明度，压低透明区在浅底上的暗边。与其他能量单体共用同一混合状态。
      float luminous=mix(coverage,coverage*(2.-coverage),smoothstep(.52,1.,hot));
      float strength=luminous*value*smoothstep(0.,.14,value);
      float opacity=pow(strength,mix(.5,1./3.,vEnergy.z));
      gl_FragColor=vec4(color/max(.001,value),opacity);
      return;
    }
    // 在浅色背景上收掉接近黑色的边缘，避免极弱的远光变成灰色底板。
    float opacity=sqrt(coverage*value)*smoothstep(0.,.115,value);
    float gain=mix(1.,sqrt(opacity),vEnergy.z);
    gl_FragColor=vec4(color/max(.001,value)*gain,mix(opacity,gain,vEnergy.z));
    return;
  }
  if(uKind==2 && !uFtx){
    // Particle radiance: the generic body/alpha path multiplies weak scattered light
    // several times (body, source alpha, and unpremultiplied transparent canvas).
    // Keep pigment and emitted energy independent. The same cloud sample controls
    // the trailing envelope; the crystal core maintains a sharp pale highlight.
    vec3 baseTint=mix(ink,paintedInk,.62);
    vec3 coreTint=mix(ink,vec3(1.),.38+.49*smoothstep(.35,1.,hot));
    vec3 veilTint=mix(baseTint,baseTint*baseTint,.42);
    vec3 radiance=baseTint*(.78*body)+coreTint*(.96*hot)+veilTint*(.52*auxiliary);
    vec3 light=vec3(1.)-exp(-max(vec3(0.),radiance)*vPower);
    float value=max(light.r,max(light.g,light.b));
    float energy=coverage*value*smoothstep(.002,.05,value);
    // For this straight-alpha renderer, additive blends write alpha squared.
    // Split emitted energy between source alpha and page composition exactly once.
    float opacity=pow(energy,mix(.5,1./3.,vOutline.x));
    gl_FragColor=vec4(light/max(.0001,value),opacity);
    return;
  }
  vec3 hotInk=mix(mix(ink,vec3(1.),.94),mix(paintedInk,vec3(1.),.44+.50*smoothstep(.36,.95,hot)),paintedWeight);
  vec3 col=paintedInk*body+hotInk*hot;
  if(uKind==5) col=paintedInk;
  float mainAlpha=coverage*shapeCoverage;
  if(auxiliary>0.){
    float auxAlpha=coverage*sat(auxiliary);
    gl_FragColor=cloudComposite(col*vPower,mainAlpha,auxiliaryTint*vPower,auxAlpha);
  }else gl_FragColor=vec4(col*vPower,mainAlpha);
}
`
