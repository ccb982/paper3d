// 离线绘制地表数据层。node scripts/bake-terrain-surfaces.mjs（Node 22.18+）
// 坐标单位为 1/256 个周期。环绕绘制，2x2 覆盖采样，线性数据，不使用图片载入或颜色管理。
import { deflateSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { hash2, vnoise } from '../src/services/map/TerrainNoise.ts';
import { SURFACE_LAYERS, SURFACE_SIZE } from '../src/services/map/TerrainSurfaceCatalog.ts';

const N = SURFACE_SIZE, AA = 2, S = N*AA, tau = Math.PI*2;
const { floor, abs, min, max, sin, cos, hypot, sqrt, exp } = Math;
const clamp = t => max(0, min(1, t));
const mix = (a,b,t) => a+(b-a)*t;
const smooth = (a,b,x) => { const t=clamp((x-a)/(b-a)); return t*t*(3-2*t); };
const wrap = (x,n) => x-n*floor(x/n);
const band = (x,w) => 1-smooth(0,w,abs(x));
const dist = (x,n) => abs(wrap(x+n/2,n)-n/2);
const random = (i,k) => hash2(i,k,1779);
const signed = (i,k) => random(i,k)*2-1;
const file = new URL('../src/services/map/terrain-surfaces.bin',import.meta.url);

// 直接使用地图的 TerrainNoise；仅在周期末端附近交叉淡化，以便平铺。
function wash(u,v,n,m,seed) {
  const x=u*n,y=v*m,a=smooth(.68,1,u),b=smooth(.68,1,v);
  const row = t => a===0?vnoise(x,t,seed):mix(vnoise(x,t,seed),vnoise(x-n,t,seed),a);
  return (b===0?row(y):mix(row(y),row(y-m),b))*2-1;
}

// 变形后的石块分区。缝宽从到最近两块石心的等距线估计，避免裂缝随块径突变。
function cells(x,y,n,m,seed) {
  x=x*n/N; y=y*m/N;
  let r=100, next=100, dx=0,dy=0,id=0;
  for(let j=floor(y)-1;j<=floor(y)+1;j++) for(let i=floor(x)-1;i<=floor(x)+1;i++){
    const k=wrap(i,n)+wrap(j,m)*n+seed;
    const a=x-i-.5-.41*signed(k,0), b=y-j-.5-.41*signed(k,1),d=a*a+b*b;
    if(d<r){next=r;r=d;id=k;dx=a;dy=b;}
    else if(d<next)next=d;
  }
  return {id,dx,dy,edge:(sqrt(next)-sqrt(r))*.5*N/sqrt(n*m)};
}

// 三个画布分别记录相对明度、材质专用第二色/湿度遮罩和起伏高度。
const L=new Float32Array(S*S), G=L.slice(), H=L.slice();
function plate(draw){
  for(let j=0;j<S;j++) for(let i=0;i<S;i++){
    const x=(i+.5)/AA,y=(j+.5)/AA,u=x/N,v=y/N,k=i+j*S;
    const [tone,dye,h]=draw(x,y,u,v,wash(u,v,5,5,7),wash(u,v,18,18,31));
    L[k]=tone; G[k]=dye; H[k]=h;
  }
}
// 带旋转的轮廓画笔，可跨越四边。负高度压出棱角/缺口，正高度堆积石子和叶片。
function stamp(x,y,len,r,angle,ink) {
  const c=cos(angle),s=sin(angle),w=abs(len*c)+abs(r*s),h=abs(len*s)+abs(r*c);
  for(let j=floor((y-h)*AA);j<(y+h)*AA;j++) for(let i=floor((x-w)*AA);i<(x+w)*AA;i++){
    const a=(i+.5)/AA-x,b=(j+.5)/AA-y;
    const t=(a*c+b*s)/len,q=(b*c-a*s)/r;
    if(abs(t)<=1&&abs(q)<=1)ink(wrap(i,S)+wrap(j,S)*S,t,q);
  }
}
function stroke(x,y,x2,y2,width,tone,dye,h,opacity=1,bow=0,end=.14) {
  stamp((x+x2)/2,(y+y2)/2,hypot(x2-x,y2-y)/2,width+abs(bow),Math.atan2(y2-y,x2-x),(k,t,q)=>{
    const side=(q*(width+abs(bow))-bow*(1-t*t))/(width*mix(1,end,(t+1)/2));
    const a=opacity*(1-smooth(.38,1,abs(side)));
    L[k]=mix(L[k],tone+.085*side,a); G[k]=mix(G[k],dye,a); H[k]+=h*a;
  });
}
function shard(x,y,len,r,angle,tone,dye,relief,round=.75) {
  stamp(x,y,len*1.35,r*1.35,angle,(k,t,q)=>{
    const d=mix(max(abs(t),abs(q),abs(t*.62+q*.7)),hypot(t,q),round)*1.35;
    const shadow=band(d-1,.33),a=1-smooth(.8,1.02,d);
    L[k]=mix(L[k]-.24*shadow, tone-.19*d+.14*band(d-.72,.17)+.08*t,a);
    G[k]=mix(G[k],dye,a); H[k]+=relief*a*(1-.52*d*d);
  });
}
function scatter(groups,count,size,aspect,relief,round,seed) {
  for(let i=0;i<groups;i++){
    const x=random(i,seed)*N,y=random(i,seed+1)*N;
    for(let j=0;j<count;j++){
      const k=i*count+j+seed*117,l=size*(.21+random(k,6)**2);
      shard(x+signed(k,7)*size*3,y+signed(k,8)*size*2,l,l*(.38+.56*random(k,9))*aspect,
          signed(k,10)*2,.13+signed(k,11)*.41,signed(k,12)*.84,relief*(.5+l/size),round);
    }
  }
}
function fracture(x,y,angle,len,width,seed,light,branch=true){
  let a=angle;
  for(let j=0;j<8;j++){
    a=mix(a,angle,.58)+signed(seed,j)*.47;
    const nx=x+cos(a)*len/8,ny=y+sin(a)*len/8,w=width*(1-j*.10);
    stroke(x,y,nx,ny,w*2.9,light?-.55:.46,.25,.12,.5,0,.9);
    stroke(x,y,nx,ny,w,light?.99:-.94,light?.96:-.34,light?.14:-.56,1,0,.85);
    if(branch&&(j===2||j===5))fracture(x,y,a+signed(seed,j+91)*1.15,len*.42,width*.62,seed+j*67,light,false);
    x=nx;y=ny;
  }
}

// 8 m 周期，32 texel/m。两种铺装共用实际断面：底部填缝、斜肩、积尘带、面层。
// 崩口只能从板边向内扩，跟着灰缝走。大裂纹另由世界坐标的印章规划，不随底图复印。
function paving(x,y,u,v,a,b,cast) {
  const rowH=cast?128:64, row=floor(y/rowH);
  const px=x+(!cast && row%2 ? 64 : 0);
  const ix=wrap(floor(px/128),2),k=ix+row*2+(cast?20:0);
  const ex=dist(px,128),ey=dist(y,rowH),corner=hypot(ex,ey);
  const rough=wash(u,v,53,53,49);
  const wear=smooth(.46,.93,.41*b+.72*rough+.12*a);
  const chip=wear*(cast?1.72:2.9)+(1-smooth(0,5,corner))*(.94+.88*signed(k,9));
  const e=min(ex,ey)-chip;
  const joint=1-smooth(.26,cast?1.13:1.42,e);
  const shoulder=smooth(.32,cast?1.92:2.24,e);
  const dust=(1-smooth(.5,6.5+2.2*b,e))*(.68+.32*a);
  // 同批次的板材共享色相，浇筑抹压与切石的纹路尺度不同。
  const finish=cast?wash(u,v,4,34,18):wash(u,v,12,21,11);
  const tone=signed(k,2)*(cast?.045:.068)+.115*a+.075*b+.054*finish+.038*rough;
  const tie=cast?hypot(ex-7,ey-7):12;
  const socket=1-smooth(.83,1.65,tie),collar=band(tie-2,.8);
  const broken=wear*(1-smooth(0,3.5,e));
  // 边缘 G 通道低于 -.25 的区间记录实际剥落宽度，供近处的倒角沿缺口转折。
  const dye=.11*a+.065*signed(k,3)-.26*dust-.22*socket;
  const erosion=mix(-.25-.24*chip,dye,smooth(.45,2.6,e));
  return [tone-.24*joint-.09*dust+.09*band(e-1.95,1.1)-.12*broken-.49*socket+.19*collar,
          erosion,
          .039*b+.02*finish-.75*(1-shoulder)-.19*broken-.33*socket+.04*collar];
}

// 压实土里石子大多埋在地里。细小凹坑只修改高度和局部遮蔽，不加白色亮边。
function pores(count,seed,radius,depth) {
  for(let i=0;i<count;i++){
    const r=radius*(.35+.65*random(i,seed+2)**2);
    stamp(N*random(i,seed),N*random(i,seed+1),r,r*.76,random(i,seed+3)*tau,(k,t,q)=>{
      const d=depth*(1-smooth(.24,1,t*t+q*q));
      L[k]-=d*.84; H[k]-=d;
    });
  }
}

const art = {
  dirt(){
    plate((x,y,u,v,a,b)=>{
      const pack=wash(u,v,4,16,61), dry=smooth(-.16,.48,a+.36*b);
      const compressed=smooth(.14,.7,pack+.13*b);
      return [.18*a+.088*b-.105*compressed+.06*dry,.14*a-.13*compressed,.18*a+.09*b-.16*compressed];
    });
    scatter(13,5,4.6,.83,.18,.44,2);
    pores(140,381,1.85,.23);
  },
  brick(){
    plate((x,y,u,v,a,b)=>paving(x,y,u,v,a,b,false));
    pores(93,340,1.85,.22);
  },
  grass(){
    // 自然草色为底，仅局部几簇叶轮廓；实际地面植被由现有实体系统显示。
    plate((x,y,u,v,a,b)=>{
      const dry=smooth(.04,.62,a+.36*b);
      const tips=wash(u,v,36,26,83)*smooth(-.60,.22,b);
      return [.18*a+.094*b+.088*tips,.48*dry-.16,.16*a+.085*b+.095*tips];
    });
    for(let i=0;i<34;i++){
      const x=random(i,10)*N,y=random(i,11)*N,angle=-1.05+signed(i,19)*.38;
      const size=4+random(i,13)*7;
      for(let j=0;j<5;j++){
        const k=i*5+j,d=angle+(j-2)*.34,l=size*(.55+.45*random(k,23));
        stroke(x,y,x+cos(d)*l,y+sin(d)*l,1.36,.06+.34*signed(k,42),-.1,.18,.72,.8);
      }
    }
  },
  wood(){
    // 16 排对应表里的实际板宽，板端错开。木纹围绕节疤弯曲并在端缝处断开。
    plate((x,y,u,v,a,b)=>{
      const row=floor(y/16),xx=x+row*46+12*signed(row,61),k=wrap(floor(xx/128),2)+row*2;
      const ex=dist(xx,128),ey=dist(y,16),e=min(ex,ey),along=wrap(xx,128);
      const seam=1-smooth(.10,.84,e),nail=1-smooth(.48,1.04,hypot(ex-3,ey-3));
      const dx=(along-64-37*signed(k,62))*.33,dy=wrap(y,16)-8-3*signed(k,41);
      const knot=random(k,36)>.55?1-smooth(0,6,hypot(dx,dy)):0;
      const ring=dy*(1-.57*knot)+.65*a+.19*b+signed(k,66)*3;
      const grain=sin(3.6*ring)*.083+wash(u,v,3,70,19)*.091;
      const tone=.15*signed(k,0)+.052*a+grain-.25*knot-.11*band(ex,8);
      return [tone-(ey<ex?.38:.62)*seam-.62*nail,.18*signed(k,1)-.28*knot,.68*grain-.50*seam-.23*nail-.088*knot];
    });
  },
  rock(){
    // 大块断面之间的节理和沿层面剥落的薄片。侧投影时走向自然转为水平。
    plate((x,y,u,v,a,b)=>{
      const grain=wash(u,v,32,42,56);
      const bed=wash(u,v,3,14,86)+.25*a+.12*b;
      const flake=smooth(.19,.32,bed),lip=band(bed-.21,.12)*smooth(-.5,.45,a);
      const c=cells(x+5*a+1.5*b+grain,y+3*b+grain,3,4,67);
      const seam=band(c.edge,1.58)*smooth(.01,.56,a+.31*b);
      const face=signed(c.id,6)*.084;
      return [.148*a+.114*b+.062*grain+face+.13*flake-.14*lip-.44*seam,
        .13*a+.16*bed-.24*seam,.15*a+.104*b+.059*grain+face+.22*flake-.12*lip-.38*seam];
    });
    scatter(6,4,4.7,.67,.20,.08,52);
  },
  moss(){
    // 苔藓在岩面上形成低对比大色块，不用数千个小斑。
    plate((x,y,u,v,a,b)=>{
      const strands=wash(u,v,26,32,131),green=smooth(-.24,.32,a+.35*b+.14*strands);
      return [.134*a+.094*b+.092*green+.075*strands,.43-.63*green,.22*green+.09*b+.05*strands];
    });
    scatter(5,3,4.5,.9,.25,.7,12);
  },
  water(){
    // 浅水的局部材质，实际水体 FFT 保持独立。
    plate((x,y,u,v,a,b)=>{const l=cos(tau*(3*v+u)+a*1.1);return [.15*l+.04*a,.14*a,.34*l];});
  },
  ice(){
    plate((x,y,u,v,a,b)=>{
      const frost=smooth(.05,.68,a+.38*b),wind=wash(u,v,6,31,62);
      return [.116*a+.139*frost+.054*b+.062*wind*frost,.14+.62*frost+.07*b,.064*a+(.079*wind+.10*b)*frost];
    });
    // 冰内气泡聚在霜层下方，改变散射和光泽，冰面没有石子状的凸包。
    for(let i=0;i<32;i++)for(let j=0;j<5;j++){
      const k=i*5+j,r=.6+random(k,51)**3*1.55;
      stamp(random(i,71)*N+signed(k,72)*7,random(i,73)*N+signed(k,74)*7,r,r*.85,0,(k,t,q)=>{
        const air=.38*(1-smooth(.3,1,t*t+q*q));
        L[k]+=air;G[k]+=air*.86;
      });
    }
    fracture(48,22,1.22,118,.97,51,true);
    fracture(214,192,-.36,62,.76,68,true,false);
  },
  ash(){
    plate((x,y,u,v,a,b)=>{
      const ash=wash(u,v,4,20,36),deposit=smooth(-.3,.55,ash+.4*a);
      return [.15*a+.079*b+.128*deposit,.18*a+.2*ash,.16*a+.08*b+.15*deposit];
    });
    scatter(11,5,4.3,.7,.23,.24,65);
  },
  mud(){
    // 水泥/泥地差别由粗糙度和少数宽积水面决定；不生成密集龟裂网。
    plate((x,y,u,v,a,b)=>{
      const w=wash(u,v,4,4,34), contour=.48*a+.70*w;
      const clay=smooth(-.14,.01,contour),rim=band(contour+.05,.08);
      return [mix(-.24+.025*w,.085+.08*a,clay)+.11*rim,.89-1.07*clay,.28*clay+.12*rim];
    });
    fracture(197,190,.68,20,.64,31,false,false);
  },
  pit(){
    // 危险深坑仍有明确的热裂隙，但只在少量断裂处发亮。
    plate((x,y,u,v,a,b)=>{
      const d=hypot(x-128,y-128)+5*a,lip=smooth(68,110,d), c=cells(x+3*a,y+2*b,3,3,133);
      const hot=band(c.edge,1.4)*band(d-86,39)*smooth(-.4,.45,a+.25);
      return [.25*lip-.16+.06*a+.66*hot,hot*1.18-.14,.44*lip-.24*hot];
    });
    for(let i=0;i<3;i++){
      const ang=tau*i/3+.27,rad=66;
      fracture(128+rad*cos(ang),128+rad*sin(ang),ang,47,1.3,43+i*4,false,false);
    }
  },
  sand(){
    // 沙土主色温和。只在一小片迎风面出现断续的低矮风脊。
    plate((x,y,u,v,a,b)=>{
      const bank=smooth(-.12,.62,a+.25*b);
      const p=tau*(12*v+2*u)+1.9*sin(tau*u)+1.35*a+.27*b;
      const ripple=sin(p)-.24*sin(2*p);
      return [.178*a+.078*b+.095*ripple*bank,.14*a+.083*b,.28*ripple*bank+.11*a+.066*b];
    });
    scatter(8,5,3,.85,.14,.63,17);
  },
  cement(){
    plate((x,y,u,v,a,b)=>paving(x,y,u,v,a,b,true));
    pores(165,317,1.40,.23);
  },
  pebble(){
    // 安静河床，明暗集中在零散水磨石群，而非密铺碎石。
    plate((x,y,u,v,a,b)=>[.15*a+.018*b,.09*a,.12*a]);
    scatter(16,4,10.1,.95,.38,.89,86);
  },
  // 约 5 mm/texel 的近景层。小孔、木纤维、砂砾和霜粒主要表现为微法线。
  chips(){
    plate((x,y,u,v,a,b)=>[.056*a+.038*b,0,.16*b]);
    pores(400,921,2.5,.27);
    scatter(14,3,3.4,.76,.21,.22,11);
  },
  fibre(){
      plate((x,y,u,v,a,b)=>{
        const trace=wash(u,v,3,45,92),ridge=wash(u,v,7,108,94);
        return [.074*trace+.048*ridge,0,.088*trace+.055*ridge];
      });
    for(let i=0;i<66;i++)stroke(random(i,17)*N,random(i,92)*N,random(i,17)*N+28,random(i,92)*N+1,1.48,.18*signed(i,28),0,.16,.62,.7);
  },
  silt(){
    plate((x,y,u,v,a,b)=>[.038*a+.044*b,0,.13*b]);
    scatter(60,5,2.6,.86,.19,.64,5);
  },
  frost(){
    plate((x,y,u,v,a,b)=>[.06*a+.06*b,0,.10*b]);
    for(let i=0;i<38;i++){
      const x=random(i,8)*N,y=random(i,13)*N,a=signed(i,11)*3;
      stroke(x,y,x+cos(a)*14,y+sin(a)*14,1.24,.32,.1,.08,.52);
    }
  },
};

function layer(name){
  art[name]();
  const pixels=Buffer.alloc(N*N*4),height=new Float32Array(N*N);
  let mean=0;
  for(let i=0;i<L.length;i++)mean+=L[i]/L.length;
  const byte=x=>Math.round(clamp(.5+x*.5)*255);
  for(let y=0;y<N;y++)for(let x=0;x<N;x++){
    const i=y*N+x,k=(y*S+x)*2;
    const avg=f=>(f[k]+f[k+1]+f[k+S]+f[k+S+1])*.25;
    pixels[4*i]=byte(avg(L)-mean);
    pixels[4*i+1]=byte(avg(G));
    height[i]=avg(H);
  }
  // 预计算可线性过滤的切平面坡度，禁止在材质交界对屏幕采样值做差分。
  for(let y=0;y<N;y++)for(let x=0;x<N;x++){
    const i=y*N+x;
    pixels[4*i+2]=byte((height[y*N+wrap(x-1,N)]-height[y*N+wrap(x+1,N)])*1.05);
    pixels[4*i+3]=byte((height[wrap(y-1,N)*N+x]-height[wrap(y+1,N)*N+x])*1.05);
  }
  // 先量化再预滤。非功能性色偏的步长更大，保留水洼、霜层、热缝的遮罩精度。
  const dyeStep=['ice','mud','pit'].includes(name)?4:['brick','cement'].includes(name)?8:16;
  const steps=[8,dyeStep,8,8];
  for(let i=0;i<pixels.length;i++){
    const d=steps[i%4];
    pixels[i]=min(255,d*Math.round(pixels[i]/d));
  }
  return pixels;
}
// 真实面积平均，不在低分辨率把消失的图案锐化回来。颜色、遮罩与法线共同收敛。
function mipChain(base){
  const levels=[base];
  let prev=base;
  for(let n=N/2;n>=1;n/=2){
    const avg=Buffer.alloc(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const i=(y*n+x)*4,j=(2*y*2*n+2*x)*4,k=j+8*n;
      for(let c=0;c<4;c++)avg[i+c]=Math.round((prev[j+c]+prev[j+4+c]+prev[k+c]+prev[k+4+c])*.25);
    }
    levels.push(avg);
    prev=avg;
  }
  return levels;
}
const chains=SURFACE_LAYERS.map(name=>mipChain(layer(name)));
const raw=Buffer.concat(chains[0].flatMap((_,i)=>chains.map(chain=>chain[i])));
const packed=deflateSync(raw,{level:9});
if(process.argv.includes('--check')){
  const {inflateSync}=await import('node:zlib');
  if(!inflateSync(readFileSync(file)).equals(raw))throw Error('地块数据与生成器不符');
}else writeFileSync(file,packed);
console.log('terrain-surfaces.bin',SURFACE_LAYERS.length,'layers',chains[0].length,'mips',packed.byteLength,'bytes, GPU',raw.byteLength);
