// Hand-authored finishes for the single RG8 terrain array. Each brush wraps on
// the torus. R is relief light/dark, G is a physical inclusion (never a light).
// Broad changes in weathering and colour live in the world bake, not this repeat.
const {abs,sin,cos,max,min,hypot,PI}=Math;
export function regionalArt(brush){
  const {plate,wash,cells,stamp,stroke,shard,scatter,pores,fracture,L,G,N,random,signed,band,dist,smooth,wrap}=brush;
  const tau=PI*2;
  // Separate occasional point features from the broad carrier. An unbroken
  // chain of cell edges would look like crazy paving, even at a cliff face.
  function facets(x,y,a,b,n,m,seed) {
    const c=cells(wrap(x+6*a+1.8*b,N),wrap(y+8*b+3*a,N),n,m,seed);
    const exposed=smooth(-.4,.55,.7*a+.24*b+signed(c.id,7)*.31);
    const lip=band(c.edge-1.35,1.55),cut=band(c.edge,1.65);
    return {face:signed(c.id,1),bevel:exposed*(lip*.19-cut*.4),id:c.id,edge:c.edge};
  }
  function chips(seed,count,amount){
    for(let i=0;i<count;i++){
      const x=N*random(i,seed),y=N*random(i,seed+1);
      for(let j=0;j<amount;j++){
        const k=seed*11+i*amount+j,r=.45+3*random(k,5)**3;
        shard(x+signed(k,6)*18,y+signed(k,7)*10,r,r*(.24+.5*random(k,8)),signed(k,9)*2,
          signed(k,14)*.38,-.46+.22*random(k,10),.14,.18);
      }
    }
  }
  return {
    orebank(){
      plate((x,y,u,v,a,b)=>{
        const bed=wash(u,v,3,19,431),grain=wash(u,v,39,41,433);
        const y1=wrap(y+12*a+3*b,N)/N;
        const fault=wash(u,y1,3,8,491)+.18*b+.07*grain;
        const seam=band(fault,.07)*smooth(-.17,.45,bed);
        return [.15*a+.12*bed+.07*b+.06*grain-.29*seam+.16*band(fault-.11,.08)*seam,
          .46*bed-.12*b+.6*seam];
      });
      for(let i=0;i<10;i++)fracture(N*random(i,450),N*random(i,451),1.5+signed(i,452)*.58,15+random(i,453)*37,.55,i+452,false);
      pores(220,461,1.7,.21);
    },
    loess(){
      // Packed earth: two interrupted bands of compacted dust and shallow
      // clustered grit, independent of the block grid and cliff mineral veins.
      plate((x,y,u,v,a,b)=>{
        const wind=wrap(y+19*a+6*b,N)/N;
        const drift=wash(u,wind,4,17,621),sand=wash(u,v,58,52,622);
        const dry=smooth(-.41,.34,a-.3*drift);
        const slope=wash(u,wind,3,7,624);
        const groove=band(slope-.26,.16)*smooth(-.31,.57,b);
        const lip=band(slope-.42,.084)*smooth(-.15,.57,b);
        return [.143*a+.058*b+.082*drift+.062*slope+.073*sand*(1.2-.65*dry)-.092*groove+.054*lip,
          .32*drift+.19*a+.23*groove];
      });
      chips(359,13,9);pores(239,628,1.52,.19);
    },
    litter(){
      plate((x,y,u,v,a,b)=>{
        const blade=wash(u,v,52,27,51),dry=smooth(-.35,.58,a-.3*b);
        return [.17*a+.086*b+blade*(.025+.12*dry),.43*dry+.21*b-.21];
      });
      for(let i=0;i<24;i++){
        const x=N*random(i,183),y=N*random(i,184);
        for(let j=0;j<9;j++){
          const k=i*13+j,len=1.4+5*random(k,11),a=signed(k,15)*2;
          stamp(x+signed(k,12)*15,y+signed(k,13)*9,len,len*(.16+.27*random(k,14)),a,(p,t,q)=>{
            const d=abs(t)*.95+q*q;
            if(d>1)return;
            L[p]+=(.16+.12*signed(k,4)-.24*q-.26*band(d-1,.17))*(1-d*d);
            G[p]=.38+.59*random(k,17);
          });
        }
      }
    },
    porcelain(){
      // Powder coat, rubbed areas and a few hairline tool marks. Panel joints
      // are tied to the actual slab dimensions in the material.
      plate((x,y,u,v,a,b)=>{
        const mill=wash(u,v,4,73,72),scuff=smooth(.18,.71,b+.38*a+mill*.19);
        const fleck=wash(u,v,46,51,84);
        return [.105*a+.055*b+.045*fleck-.072*scuff+(.035+.076*scuff)*mill,
          scuff*.7-.13+.2*a];
      });
      for(let i=0;i<25;i++){
        const x=N*random(i,99),y=N*random(i,100);
        stroke(x,y,x+7+random(i,101)*29,y+signed(i,102)*4,.61,-.29,.68,0,.75);
      }
      pores(54,72,1.4,.13);
    },
    basalt(){
      plate((x,y,u,v,a,b)=>{
        const f=facets(x,y,a,b,6,6,926),grain=wash(u,v,48,45,82);
        const skin=wash(u,v,11,22,29);
        const curl=band(skin+.24*b,.19)*smooth(.04,.59,a+.41*grain);
        const glass=smooth(.13,.62,skin+.28*b)*.42;
        // Only selected short sections expose the still-hot underside.
        const heat=band(f.edge,1.35)*smooth(.18,.58,b+.39*a+.26*f.face+.19*grain);
        return [.125*a+.094*b+.092*f.face+.74*f.bevel+.057*grain+.11*curl-.21*heat,
          .96*heat-glass-.11*grain];
      });
      chips(345,11,8);pores(174,330,2.3,.23);
    },
    cinder(){
      plate((x,y,u,v,a,b)=>{
        const ash=wash(u,v,7,27,538),grain=wash(u,v,69,69,539);
        const dust=smooth(-.44,.4,a+.3*ash);
        return [.14*a+.084*b+.08*ash+grain*(.12-.07*dust),.32*a+.18*ash];
      });
      chips(350,18,10);pores(193,340,2.1,.27);
    },
    windpack(){
      plate((x,y,u,v,a,b)=>{
        const w=wrap(y+11*a+3*b,N)/N;
        const drift=wash(u,w,3,13,502),powder=wash(u,w,7,42,504),grain=wash(u,v,78,80,503);
        const rim=band(drift+.13*b-.19,.19)*smooth(-.21,.48,a);
        return [.125*a+.062*b+.091*drift+.06*powder+.04*grain+.14*rim,
          .53*drift+.24*a+.16*powder];
      });
      pores(116,603,1.28,.13);
    },
    glacier(){
      plate((x,y,u,v,a,b)=>{
        const c=facets(x,y,a,b,7,3,256),haze=wash(u,v,16,7,480);
        const powder=wash(u,v,6,32,484);
        const cloud=smooth(-.3,.54,.65*a+.4*haze+.1*b+.12*powder);
        const crystal=band(c.edge,1.3)*smooth(-.12,.4,haze+.57*b);
        return [.118*a+.071*haze+.046*c.face+.23*c.bevel+.12*crystal+.061*powder+.054*b,
          .69*cloud-.23+.11*b+.31*crystal];
      });
      for(let i=0;i<5;i++)fracture(N*random(i,412),N*random(i,413),1.2+signed(i,414)*.64,20+random(i,415)*38,.49,i+417,true);
      // Frosted glass scatters light in the crack, mostly under powder.
      for(let i=0;i<L.length;i++){
        L[i]=Math.min(.23,L[i])+.063*Math.max(0,L[i]-.23);
        G[i]=Math.min(.58,G[i]);
      }
    },
    limestone(){
      plate((x,y,u,v,a,b)=>{
        const wash1=wash(u,v,4,8,93),grain=wash(u,v,34,36,94);
        const line=wash1+.22*b+.06*grain;
        const planes=facets(x,y,a,b,4,3,898);
        const hair=band(line,.045)*smooth(.02,.58,a-.2*grain);
        const vein=band(line-.12,.22)*smooth(-.18,.4,a);
        return [.12*a+.071*b+.045*grain+.09*wash1+.09*vein-.21*hair+.049*planes.face+.34*planes.bevel,
          .11*wash1+.82*hair+.17*vein];
      });
      pores(180,373,1.42,.18);
    },
    quay(){
      plate((x,y,u,v,a,b)=>{
        const grain=wash(u,v,46,39,238),scour=wash(u,v,6,13,225);
        const drape=a+.34*b+.16*grain+.16*scour;
        const salt=band(drape-.16,.095)*smooth(-.44,.6,b);
        return [.13*a+.102*b+.072*grain+.092*scour+.16*salt,
          smooth(-.1,.37,drape)-.29-.34*salt];
      });
      chips(287,10,5);pores(216,379,1.86,.26);
    },
    nacre(){
      plate((x,y,u,v,a,b)=>{
        const w=wrap(y+16*a+3*b,N)/N;
        const film=wash(u,w,4,26,80),veil=wash(u,w,3,10,79);
        const edge=band(veil-.23,.14)*smooth(-.21,.45,a);
        return [.094*a+.046*b+.056*film+.078*veil+.063*edge,.4*veil+.22*film+.14*b];
      });
      pores(91,219,1.17,.14);
    },
    slate(){
      plate((x,y,u,v,a,b)=>{
        const chip=wash(u,v,25,19,310),grain=wash(u,v,59,51,311);
        const peel=band(chip+.51*a,.17)*smooth(.04,.69,b);
        return [.13*a+.111*b+.072*grain+.082*chip-.127*peel,
          smooth(.02,.34,a+.21*b+.12*grain)-.22-.13*chip];
      });
      for(let i=0;i<6;i++)fracture(N*random(i,721),N*random(i,722),signed(i,723)*3,19+random(i,724)*23,.7,i+726,false);
      pores(218,456,2.11,.23);
    },
    clinker(){
      plate((x,y,u,v,a,b)=>{
        const soot=wash(u,v,17,5,931),kiln=wash(u,v,9,17,932),grain=wash(u,v,35,41,933);
        const frost=smooth(.26,.67,a*.5+kiln+.27*grain);
        return [.134*a+.096*b+.079*grain+.081*kiln-.075*soot+.08*frost,
          .53*soot-.31*frost+.12*kiln];
      });
      pores(248,426,2.45,.32);
    },
  };
}
