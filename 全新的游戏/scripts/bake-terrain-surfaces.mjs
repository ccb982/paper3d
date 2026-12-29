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

const art = {
  // 夯土。大块压实区间杂被水流冲刷出的浅槽，砾石集中于槽边。
  dirt(){
    plate((x,y,u,v,a,b)=>{
      const s=wash(u,v,4,12,11), cr=wash(u,v,14,32,112);
      const z=y+4*sin(tau*u)+a*4+b*.55, wear=smooth(-.6,.64,s);
      const rut=band(dist(z,64)-9,4)*wear, cut=band(dist(z,64)-9,1.2)*wear;
      const bank=smooth(.05,.4,a+b*.27+s*.4);
      return [a*.2+b*.123+s*.18+cr*.082+bank*.21-rut*.32-cut*.27,bank*.72-.4-b*.17,bank*.28-rut*.52+b*.15];
    });
    scatter(58,6,4.1,1,.47,.36,2);
    for(let k=0;k<22;k++)fracture(random(k,4)*N,random(k,5)*N,signed(k,6)*2,13+20*random(k,7),.59,k+4,false,false);
  },
  // 砖面。错缝铺装，挤出的砂灰，倒角，边缘不规则剥落。
  brick(){
    plate((x,y,u,v,a,b)=>{
      const row=floor(y/16), px=x+(row%2)*16, k=wrap(floor(px/32),8)+row*8;
      const ex=dist(px,32),ey=dist(y,16), notch=smooth(.14,.94,wash(u,v,64,64,53));
      const m=min(ex,ey,(ex+ey-1.1)*.73)-notch*(.55+1.9*random(k,6));
      const joint=smooth(.3,1.25,m),lip=band(m-1.62,1.13);
      const body=.32*signed(k,2)+.12*a+.095*b+.055*wash(u,v,35,24,3);
      return [mix(-.73+.17*b,body,joint)+.16*lip,joint*(signed(k,3)*.45+.27)-.31*(1-joint),joint*.7+.13*lip+body*.22];
    });
    for(let i=0;i<12;i++){
      const row=floor(random(i,34)*16),x=floor(random(i,38)*8)*32-(row%2)*16;
      fracture(x,row*16+6,signed(i,21)*.5,13+18*random(i,36),.78,i+14,false);
    }
  },
  // 草皮。起伏草垫上有暗根、叶脉、成束亮叶和少量枯草。
  grass(){
    plate((x,y,u,v,a,b)=>{
      const sweep=wash(u,v,11,5,64), dry=smooth(.12,.72,a+.26*b);
      return [a*.27+b*.11+.18*sweep+.06*dry,dry*.82-.27+.17*b,.38*a+.17*b];
    });
    // 同一簇的叶片共用明暗和风向。缩小后仍有连贯的草丛轮廓。
    for(let i=0;i<320;i++){
      const x=random(i,10)*N,y=random(i,11)*N, angle=-1.05+.67*sin(tau*x/N)+signed(i,19)*.45;
      const dye=random(i,17)>.86?.91:-.19,tone=.32*signed(i,12),size=11+random(i,13)*13;
      stroke(x,y,x+cos(angle)*size,y+sin(angle)*size,8,tone-.16,dye,.16,.72,1.6,.46);
      for(let j=0;j<6;j++){
        const k=i*6+j,a=angle+(j-2.5)*.27+signed(k,18)*.14,l=size*(.48+.64*random(k,23));
        const px=x+cos(a)*l,py=y+sin(a)*l;
        stroke(x,y,px,py,2.8,tone-.39,dye,.06,.64,1);
        stroke(x,y-1.1,px,py-1.1,2.06,tone+.21+.21*signed(k,42),dye,.21,.91,1.33);
      }
    }
  },
  wood(){
    plate((x,y,u,v,a,b)=>{
      const row=floor(y/32), xx=x+random(row,7)*128, key=2*row+wrap(floor(xx/128),2);
      const ex=dist(xx,128),ey=dist(y,32), knot=128*(.25+.5*random(key,9));
      const dx=wrap(xx,128)-knot, dy=wrap(y,32)-10-11*random(key,8);
      const r=hypot(dx*.55,dy), bulge=exp(-r*r*.018)*(random(key,25)>.47?1:.03);
      const p=wrap(y,32)+dy*bulge*.97+sin(tau*u*2+row)*.76+a*1.5+b*.23;
      const vein=sin(p*2.8+.94*sin(p*1.4+key)),ring=band(r-4.6,.84)+.76*band(r-2.95,.54);
      const seam=smooth(.29,1.43,min(ex,ey)+b*.35),bolt=hypot(ex-4,ey-5);
      const l=.26*signed(key,0)+.13*a+.078*b+.14*vein-.17*band(vein+.86,.17)-bulge*(.68*band(r,3.6)+.57*ring-.11);
      const nail=1-smooth(.69,1.25,bolt);
      return [mix(-.92,l,seam)+.16*band(ey-1.72,.8)-.44*nail+.19*band(bolt-1.39,.5),.44*signed(key,1)+bulge*.49,seam*.71-.22*bulge+.058*vein-.46*nail];
    });
    for(let i=0;i<64;i++){
      const x=random(i,21)*N,y=random(i,22)*N;
      stroke(x,y,x+random(i,23)*28+6,y+.5,.48,-.52,.36,-.06,.56,.44);
    }
  },
  rock(){
    // 板岩。按纵深断续出露的层面，沿着两组不平行的节理崩断。
    plate((x,y,u,v,a,b)=>{
      const split=wash(u,v,8,4,67), chip=wash(u,v,34,27,106);
      const slip=smooth(-.09,.065,split+.051*b);
      const z=y+2.6*sin(tau*u)+7*a+1.66*b+.86*chip+slip*5;
      const tooth=wash(u,v,6,26,64);
      const p=z/32;
      const face=sin(floor(p)*tau*3/8+1.17);
      const lip=wrap(z,32);
      const cap=band(lip-3.7,4)*(.88+.4*b);
      const seam=band(dist(z,32),1.85+.77*a), chipEdge=band(lip-7.7,1.65)*smooth(-.12,.56,tooth);
      const shade=(1-smooth(0,1,lip/32))*.39-.15;
      const fault=band(split+.057*b,.082)*smooth(-.65,.5,b+.51*a);
      const mineral=band(dist(z*2+3*tooth,32)-7,1.32)*smooth(-.1,.78,a-b);
      const l=shade+.17*a+.19*tooth+.16*b+.12*chip+.12*face;
      return [l+.28*cap-.78*seam-.65*fault+.47*mineral-.29*chipEdge,
        .43*a+.7*mineral-.22*face+.2*b,l*.8+.14*cap-.72*seam-.56*fault-.28*chipEdge];
    });
    for(let i=0;i<19;i++){
      const x=random(i,49)*N,y=random(i,47)*N;
      fracture(x,y,1.15+signed(i,8)*.46,19+random(i,9)*57,1.32,i*32,false);
      for(let j=0;j<4;j++){
        const k=i*4+j,rx=x+signed(k,71)*6,ry=y+signed(k,74)*10;
        stroke(rx,ry,rx+5+random(k,72)*19,ry+signed(k,73)*3,1.52,.51,.61,.21,.65,.21);
      }
    }
    scatter(21,6,4.5,.69,.41,.05,52);
  },
  moss(){
    plate((x,y,u,v,a,b)=>{
      const drip=wash(u,v,22,4,7),cushion=wash(u,v,25,24,5),lichen=wash(u,v,11,13,61);
      const c=cells(x+a*8+b*1.56,y+a*8+b*3,4,5,35);
      const green=smooth(-.36,.24,a+b*.56+drip*.28+cushion*.27+lichen*.46);
      const stone=.14*signed(c.id,6)+b*.13-.34*band(c.edge,1.6);
      return [mix(stone-.18,.16+cushion*.24+b*.12+.18*lichen,green)+.21*band(green-.68,.24),
        .88-1.06*green+.11*drip+.24*lichen,.58*green+stone*.66+cushion*.19];
    });
    for(let i=0;i<320;i++){
      const x=random(i,49)*N,y=random(i,61)*N;
      for(let j=0;j<9;j++){
        const k=i*9+j,px=x+signed(k,9)*6,py=y+signed(k,18)*6;
        if(G[floor(wrap(px,N)*AA)+S*floor(wrap(py,N)*AA)]>.45)continue;
        shard(px,py,1.33+random(k,3)*1.74,1.31,signed(k,17)*2,.32+.46*signed(k,48),-.27,.31);
      }
    }
  },
  // 仅供材质表里的浅水材质。实际河道使用 pebble 河床，上方的 FFT 水面独立。
  water(){
    plate((x,y,u,v,a,b)=>{
      const p=tau*(8*v+u)+a*2.4+.62*b+.7*sin(tau*u*4);
      const l=cos(p)+.35*cos(2*p), glint=band(l-1.24,.24)*smooth(-.42,.53,a+b);
      return [.21*l+.55*glint+.11*a,.34*a+glint,.63*l+.34*a];
    });
  },
  ice(){
    plate((x,y,u,v,a,b)=>{
      const c=cells(x+1.14*b,y+1.3*a,4,4,67);
      const halo=band(c.edge,8), seam=band(c.edge,1.32);
      const frost=smooth(.04,.67,a+b*.37+.12*wash(u,v,31,32,101));
      return [.24*signed(c.id,16)+.29*frost+.12*b-.51*halo+.94*seam,
        .75*frost+.63*seam-.46*halo-.11,.11*a+.18*seam+.17*frost];
    });
    for(let i=0;i<14;i++)fracture(random(i,51)*N,random(i,50)*N,signed(i,20)*3,48+random(i,8)*92,2.13,51+i*9,true);
    for(let i=0;i<17;i++){
      const x=random(i,31)*N,y=random(i,2)*N;
      for(let j=0;j<6;j++){
        const k=i*6+j,r=.58+random(k,17)**2*1.7;
        shard(x+signed(k,35)*11,y+signed(k,42)*5,r,r*.86,0,.74,.9,-.04,1);
      }
    }
  },
  ash(){
    plate((x,y,u,v,a,b)=>{
      const plume=wash(u,v,4,22,36), drift=smooth(-.32,.41,a+plume*.4+.22*b);
      return [.12*a+.17*plume+.12*b+drift*.31-.23,.26-drift*.77,.31*drift+.12*b];
    });
    scatter(39,6,4.9,.86,.51,.24,65);
    for(let i=0;i<60;i++){
      const x=random(i,8)*N,y=random(i,19)*N;
      stroke(x,y,x+39,y-5,3.1,-.37,-.27,.17,.47,.8);
      shard(x,y,2+random(i,21)*4,1+random(i,2)*2,-.27,-.56,-.3,.26,.17);
      if(i%3===0)stroke(x-3,y,x+2,y-1,.91,.71,.99,.08,1,0,.45);
    }
  },
  mud(){
    plate((x,y,u,v,a,b)=>{
      const w=wash(u,v,7,9,34), fleck=wash(u,v,34,31,18);
      const c=cells(x+6*a+2*b+fleck*.76,y+4*a+2.6*b+fleck*.73,8,11,8);
      const contour=.48*a+.69*w+b*.21+.046*fleck;
      const clayMask=smooth(-.162,-.081,contour),rim=band(contour+.056,.098);
      const dry=smooth(-.29,.55,contour+.46*b);
      const split=band(c.edge,1.77)*dry;
      const clay=.14*signed(c.id,44)+.14*b-.88*split+.16*band(c.edge-1.97,1.42)*dry+.096*fleck;
      return [mix(-.31+.096*w+.18*band(contour+.235,.035),clay+.083,clayMask)+.41*rim,
        .93-1.22*clayMask+.09*a,mix(-.21,.23+.72*clay,clayMask)+.25*rim];
    });
    scatter(14,5,3.27,.81,.28,.6,6);
  },
  pit(){
    plate((x,y,u,v,a,b)=>{
      const dx=x-128,dy=y-128,d=hypot(dx,dy)+9*a+3*b;
      const c=cells(x+5*a+b,y+6*a+b,7,8,133);
      const lip=smooth(68,107,d),crack=band(c.edge,1.4),hot=band(d-85,43)*crack;
      const stone=.25*signed(c.id,29)+.15*b;
      return [stone+.41*lip-.31-.49*crack+.97*hot+.26*band(d-99,5),
        hot*1.4-.14+.17*lip,lip*.8+stone*.42-.38*crack];
    });
    for(let i=0;i<17;i++){
      const ang=tau*i/17,rad=49+random(i,11)*35;
      fracture(128+rad*cos(ang),128+rad*sin(ang),ang,41+random(i,22)*27,1.6,43+i*4,false);
    }
  },
  sand(){
    plate((x,y,u,v,a,b)=>{
      // 迎风面缓坡，背风面急落。局部脊线分叉并消失在较平的沙床。
      const w=wash(u,v,4,7,43),flat=smooth(-.65,.31,a+.4*w);
      const p=tau*(12*v+2*u)+1.7*sin(tau*u*2+sin(v*tau))+.97*w+.42*b;
      const ripple=sin(p)-.39*sin(2*p)+.145*sin(3*p)+.19*sin(p*2+4*w);
      const crest=band(ripple-.74,.22);
      return [(.28*ripple+.17*crest)*flat+.19*a+.137*w+.067*b,.47*a+.27*ripple*flat,.61*ripple*flat+a*.38];
    });
    scatter(12,4,2.25,.8,.19,.61,17);
  },
  cement(){
    plate((x,y,u,v,a,b)=>{
      const ex=dist(x,128),ey=dist(y,64),k=floor(x/128)+floor(y/64)*2;
      const chip=smooth(.3,.82,wash(u,v,40,46,48));
      const stain=wash(u,v,23,4,23), e=min(ex,ey)-chip*1.85;
      const groove=1-smooth(.24,1.48,e),pinhole=hypot(ex-8,ey-8);
      const hole=1-smooth(1.04,1.83,pinhole);
      const slab=.168*signed(k,9)+a*.19+b*.124+.13*stain;
      const ridge=band(ey-3.8,.86)*.19+band(ex-3.8,.91)*.17;
      return [slab-.74*groove+.24*band(e-1.85,1.4)-hole*.65+.21*band(pinhole-2.1,.62)-ridge,
        .48*stain+.21*a+chip*.21,.2*slab-.53*groove-.67*hole];
    });
    for(let i=0;i<5;i++)fracture((i%2)*128,i*64+.6,i*1.25+.4,46,1.01,17+i*11,false);
  },
  pebble(){
    // 河磨卵石按尺寸由大到小填充，留出被水冲开的砂砾间隙。
    plate((x,y,u,v,a,b)=>[-.47+.23*a+.18*b,-.45+.16*a,.11*b]);
    scatter(260,5,2.6,.92,.25,.87,86);
    const stones=[];
    for(let i=0;i<2600;i++){
      const x=random(i,32)*N,y=random(i,21)*N;
      const r=(i<175?10.8:i<530?6.2:3.39)*(.61+.66*random(i,37));
      if(stones.some(([px,py,pr])=>hypot(dist(px-x,N),dist(py-y,N))<(pr+r)*.92))continue;
      stones.push([x,y,r]);
      const tone=.39*signed(i,51),dye=.86*signed(i,4),vein=random(i,56)>.74;
      const a=signed(i,8)*1.4;
      stamp(x,y,r*1.26,r*(.74+.32*random(i,16)),a,(k,t,q)=>{
        const d=hypot(t+.14*q*q,q-.12*t*q)*1.12;
        const face=1-smooth(.84,1.03,d);
        const line=vein?band(q+.46*t+.28-.13*t*t,.11):0;
        const l=.38+tone-.56*d*d+.18*t+.31*line+.075*band(d-.69,.18);
        L[k]=mix(L[k]-.21*band(d-1,.22),l,face);
        G[k]=mix(G[k],dye,face);
        H[k]=mix(H[k],.33+r*.105*(1-d*d),face);
      });
    }
  },
  // 特写用的独立细节。无主图案与固定方向阴影，远离相机即可整体退出。
  chips(){
    plate((x,y,u,v,a,b)=>{
      const c=wash(u,v,35,33,99),pore=smooth(.47,.9,c+.23*b);
      return [b*.168+c*.21-pore*.39,.21*a,b*.14+c*.09-pore*.35];
    });
    scatter(77,5,3.2,.76,.32,.15,11);
    for(let i=0;i<28;i++)fracture(random(i,19)*N,random(i,8)*N,signed(i,14)*3,19,1.15,18+i,false,false);
  },
  fibre(){
    plate((x,y,u,v,a,b)=>{
      const trace=wash(u,v,7,58,92);
      return [.12*b+.21*trace,.18*a,.13*trace];
    });
    for(let i=0;i<440;i++){
      const x=random(i,17)*N,y=random(i,92)*N;
      stroke(x,y,x+9+random(i,31)*41,y+signed(i,72)*2,1.18,.72*signed(i,28),.2,.18,.75,signed(i,47)*1.4);
    }
  },
  silt(){
    plate((x,y,u,v,a,b)=>{
      const s=wash(u,v,42,39,84);
      return [.14*b+.26*s,.14*a,.11*b+.19*s];
    });
    scatter(181,5,1.96,.98,.27,.77,5);
  },
  frost(){
    plate((x,y,u,v,a,b)=>{
      const c=wash(u,v,15,25,134);
      return [.135*c+.11*b,.19*a,.08*c];
    });
    for(let i=0;i<25;i++){
      const x=random(i,8)*N,y=random(i,13)*N,a=signed(i,11)*3;
      for(let j=0;j<14;j++){
        const k=i*14+j,t=j*2,dir=a+(j%2?1:-1)*.73,l=3+random(k,4)*15;
        const px=x+t*cos(a),py=y+t*sin(a);
        stroke(px,py,px+l*cos(dir),py+l*sin(dir),1.24,.78,.97,.12,.74);
      }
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
// 每档从未增强的面积平均值出发，只补偿主图案在缩小时损失的对比度。
// 细节、湿度、色相和法线不锐化。最小几档回归均值，防止斜视时的闪烁。
function mipChain(base, name){
  const levels=[base], structural=SURFACE_LAYERS.indexOf(name)<SURFACE_LAYERS.indexOf('chips');
  let prev=base;
  for(let n=N/2;n>=1;n/=2){
    const avg=Buffer.alloc(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const i=(y*n+x)*4,j=(2*y*2*n+2*x)*4,k=j+8*n;
      for(let c=0;c<4;c++)avg[i+c]=Math.round((prev[j+c]+prev[j+4+c]+prev[k+c]+prev[k+4+c])*.25);
    }
    prev=avg;
    const out=Buffer.from(avg);
    if(structural && n>=8){
      const strength=smooth(4,24,n);
      const contrast=strength*min(.52,.19*Math.log2(N/n));
      const edgeGain=['ice','brick','cement','wood','rock','pit'].includes(name)?.57:
        ['grass','pebble'].includes(name)?.10:.32;
      const at=(x,y)=>avg[4*(wrap(y,n)*n+wrap(x,n))];
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const center=at(x,y), neighbors=(at(x-1,y)+at(x+1,y)+at(x,y-1)+at(x,y+1))*.25;
        const boost=(center-128)*contrast+(center-neighbors)*edgeGain*strength;
        out[4*(y*n+x)]=Math.round(max(0,min(255,center+max(-34,min(34,boost)))));
      }
    }
    levels.push(out);
  }
  return levels;
}
const chains=SURFACE_LAYERS.map(name=>mipChain(layer(name),name));
const raw=Buffer.concat(chains[0].flatMap((_,i)=>chains.map(chain=>chain[i])));
const packed=deflateSync(raw,{level:9});
if(process.argv.includes('--check')){
  const {inflateSync}=await import('node:zlib');
  if(!inflateSync(readFileSync(file)).equals(raw))throw Error('地块数据与生成器不符');
}else writeFileSync(file,packed);
console.log('terrain-surfaces.bin',SURFACE_LAYERS.length,'layers',chains[0].length,'mips',packed.byteLength,'bytes, GPU',raw.byteLength);
