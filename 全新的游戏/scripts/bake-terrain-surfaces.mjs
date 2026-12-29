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

// 明日方舟式环境视觉层级：大量留白，结构集中在接缝、少数破损和局部自然形态。
// 不把“粗糙”做成遍布全图的随机明暗，细节在几何光照下才读得出来。
const art = {
  dirt(){
    plate((x,y,u,v,a,b)=>[a*.19+b*.018, a*.08, a*.16]);
    scatter(6,3,5.5,.9,.30,.44,2);
    fracture(46,185,.32,32,.72,74,false,false);
  },
  brick(){
    // 大块错缝石板，不再铺小砖马赛克。中心安静，边缘有砂浆凹槽和倒角。
    plate((x,y,u,v,a,b)=>{
      const row=floor(y/64),px=x+(row%2)*64,k=wrap(floor(px/128),2)+row*2;
      const e=min(dist(px,128),dist(y,64));
      const joint=smooth(.35,1.55,e),lip=band(e-2.1,1.45);
      const body=.095*signed(k,2)+.035*a;
      return [mix(-.74,body,joint)+.20*lip, .09*signed(k,3), joint*.64+.10*lip];
    });
    fracture(86,130,.96,48,.92,14,false);
  },
  grass(){
    // 自然草色为底，仅局部几簇叶轮廓；实际地面植被由现有实体系统显示。
    plate((x,y,u,v,a,b)=>{const dry=smooth(.10,.74,a);return [.21*a+.03*b,.32*dry-.12,.19*a];});
    for(let i=0;i<9;i++){
      const x=random(i,10)*N,y=random(i,11)*N,angle=-1.05+signed(i,19)*.38;
      const size=8+random(i,13)*9;
      for(let j=0;j<3;j++){
        const k=i*3+j,d=angle+(j-1)*.34,l=size*(.55+.45*random(k,23));
        stroke(x,y,x+cos(d)*l,y+sin(d)*l,2.6,.24+.13*signed(k,42),-.1,.15,.55,1.1);
      }
    }
  },
  wood(){
    // 木板保留拼缝、少量端部钉帽与自然长向色泽，去除满幅密集纹路。
    plate((x,y,u,v,a,b)=>{
      const row=floor(y/64),xx=x+(row%2)*128,k=wrap(floor(xx/128),2)+row*2;
      const ex=dist(xx,128),ey=dist(y,64),e=min(ex,ey);
      const seam=smooth(.33,1.65,e),bolt=hypot(ex-6,ey-6),nail=1-smooth(.9,1.65,bolt);
      const grain=wash(u,v,2,9,19)*.085;
      const tone=.12*signed(k,0)+.04*a+grain;
      return [mix(-.74,tone,seam)+.18*band(e-2.1,1.2)-.36*nail,.13*signed(k,1),seam*.60-.25*nail];
    });
    for(let i=0;i<5;i++)stroke(random(i,21)*N,random(i,22)*N,random(i,21)*N+30,random(i,22)*N+.8,.8,-.24,.17,-.09,.55,.6);
  },
  rock(){
    // 大岩面仅保留极少的断续节理。断面靠法线与真实地貌明暗，而非条纹。
    plate((x,y,u,v,a,b)=>{
      const c=cells(x+3*a,y+2*b,2,2,67), seam=band(c.edge,1.35)*smooth(-.5,.45,a);
      return [.16*a+.075*signed(c.id,6)-.38*seam, .12*a, .19*a-.24*seam];
    });
    fracture(42,35,1.15,57,1.25,32,false,true);
    fracture(193,156,.52,40,.75,33,false,false);
    scatter(3,3,5.8,.75,.32,.13,52);
  },
  moss(){
    // 苔藓在岩面上形成低对比大色块，不用数千个小斑。
    plate((x,y,u,v,a,b)=>{
      const green=smooth(-.3,.4,a+.15*b);
      return [.12*a+.14*green-.10,.37-.54*green,.18*green];
    });
    scatter(5,3,4.5,.9,.25,.7,12);
  },
  water(){
    // 浅水的局部材质，实际水体 FFT 保持独立。
    plate((x,y,u,v,a,b)=>{const l=cos(tau*(3*v+u)+a*1.1);return [.15*l+.04*a,.14*a,.34*l];});
  },
  ice(){
    plate((x,y,u,v,a,b)=>{
      const frost=smooth(.10,.75,a);
      return [.13*a+.09*frost,.18+.55*frost,.10*a];
    });
    fracture(48,22,1.22,118,1.40,51,true);
    fracture(214,192,-.36,62,.92,68,true,false);
  },
  ash(){
    plate((x,y,u,v,a,b)=>[.18*a+.05*wash(u,v,3,7,36),.11*a,.17*a]);
    scatter(7,3,6.0,.7,.34,.24,65);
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
      const bank=smooth(.16,.68,a);
      const p=tau*(4*v+u)+.68*sin(tau*u)+.6*a;
      const ripple=sin(p)-.24*sin(2*p);
      return [.16*a+.085*ripple*bank,.14*a,.23*ripple*bank+.11*a];
    });
    scatter(3,2,4.1,.85,.17,.63,17);
  },
  cement(){
    // 大块哑光浇筑板，缝、倒角和少量拉杆孔提供工业感。
    // 纹理8米周期，每个大板4m，接缝跟随原4m地块边界。
    plate((x,y,u,v,a,b)=>{
      const ex=dist(x,128),ey=dist(y,128),k=floor(x/128)+floor(y/128)*2;
      const e=min(ex,ey),groove=1-smooth(.4,1.3,e),holeD=hypot(ex-7,ey-7);
      const hole=1-smooth(.8,1.6,holeD);
      const slab=.072*signed(k,9)+a*.032;
      return [slab-.61*groove+.15*band(e-1.9,1.1)-.46*hole,.035*a,.12*slab-.48*groove-.36*hole];
    });
    fracture(153,146,.63,50,1.03,17,false);
  },
  pebble(){
    // 安静河床，明暗集中在零散水磨石群，而非密铺碎石。
    plate((x,y,u,v,a,b)=>[.15*a+.018*b,.09*a,.12*a]);
    scatter(16,4,10.1,.95,.38,.89,86);
  },
  // 特写层只供表面识别：微弱擦痕和少许粒质，不与底色竞争。
  chips(){
    plate((x,y,u,v,a,b)=>[.10*a+.025*b,0,.06*a]);
    scatter(7,2,3.2,.76,.12,.22,11);
  },
  fibre(){
    plate((x,y,u,v,a,b)=>{const trace=wash(u,v,3,12,92);return [.08*trace,0,.06*trace];});
    for(let i=0;i<7;i++)stroke(random(i,17)*N,random(i,92)*N,random(i,17)*N+22,random(i,92)*N+1,1.18,.13*signed(i,28),0,.09,.55);
  },
  silt(){
    plate((x,y,u,v,a,b)=>[.06*a+.06*b,0,.035*a]);
    scatter(5,2,2.45,.98,.09,.77,5);
  },
  frost(){
    plate((x,y,u,v,a,b)=>[.07*a+.03*b,0,.03*a]);
    for(let i=0;i<4;i++){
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
  // 小幅量化利于离线压缩，0 坡度准确编码为 128。
  for(let i=0;i<pixels.length;i++)pixels[i]=min(252,4*Math.round(pixels[i]/4));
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
