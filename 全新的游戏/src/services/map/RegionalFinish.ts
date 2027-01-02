import {hash2} from './TerrainNoise';
import type {Cell} from './WorldLandforms';
import type {RegionalSite} from './RegionalSites';
import type { RegionName } from './RegionStyle';
import type { REGIONAL_SURFACES } from './TerrainSurfaceCatalog';

// N, E, S, W. Low four bits face a drop or open water, high four face
// uphill. Plan on the complete landscape so 60 m cuts are never shorelines.
const offsets=[0,1,0,-1,0];
export function finishHint(cells:readonly Cell[],span:number,i:number,key:RegionName,
  seed:number,bx:number,bz:number,sites:ReadonlyMap<number,RegionalSite>){
  const c=cells[i],col=i%span;
  let edges=0;
  for(let j=0;j<4;j++){
    const x=offsets[j],z=-offsets[j+1];
    if(col+x<0||col+x>=span)continue;
    const n=cells[i+x+z*span];if(!n)continue;
    if(n.surface==='water'||n.height<c.height-.8)edges|=1<<j;
    if(n.height>c.height+.8)edges|=16<<j;
  }
  // Dormant steam holes hug volcanic rock, never the road down the abyss.
  // Reserve the entire timed hazard strip for the real breakable plug.
  if(key!=='siesta'||c.cap!==undefined||c.chest||c.stair||c.exterior)return edges;
  const rock=c.surface==='shale'||c.surface==='strata'||c.surface==='rock';
  const ash=c.surface==='gravel'&&edges>=16;
  if((!rock&&!ash)||hash2(bx,bz,seed+67400)>(ash?.23:edges?.13:.055))return edges;
  for(const t of sites.values()){
    const dx=col-t.index%span,dz=Math.floor(i/span)-Math.floor(t.index/span);
    if(Math.abs(dx*t.dz-dz*t.dx)<=1&&Math.abs(dx*t.dx+dz*t.dz-1)<=2)return edges;
  }
  return edges|((1+Math.floor(254*hash2(bx,bz,seed+67401)))<<8);
}
// The shader decodes exactly these two nibbles. Keep the whole vent inside
// its own 4 m tile, even on a switchback or at negative world coordinates.
export function ventOffset(nibble:number){return ((nibble&15)-7.5)*.099;}

type Finish=typeof REGIONAL_SURFACES[number];
// Physical response of the top coat. Units are repeats/m, normal frequency/m,
// lightness, relief, chroma drift, hue drift, roughness, specular and Fresnel.
export const finishStyle:Record<Finish,readonly [number,number,number,number,number,number,number,number,number]>={
  orebank:   [1/11,3.7,.175,.50, .021, .008, .83,.035,.048],
  loess:     [1/13,4.3,.180,.36, .012, .007, .91,.029,.039],
  litter:    [1/10,4.8,.155,.36,-.017,-.043, .87,.034,.048],
  porcelain: [1/8, 6.3,.139,.14,-.016,-.018, .52,.138,.130],
  basalt:    [1/12,3.2,.190,.55, .011, .009, .69,.092,.126],
  cinder:    [1/10,5.7,.165,.39, .018, .026, .92,.026,.037],
  windpack:  [1/13,4.9,.174,.20,-.022, .012, .86,.060,.113],
  glacier:   [1/12,2.6,.145,.17,-.026, .011, .56,.145,.178],
  limestone: [1/12,4.8,.163,.24, .024,-.026, .66,.081,.087],
  quay:      [1/12,5.2,.166,.38,-.013, .021, .77,.116,.092],
  nacre:     [1/12,4.1,.174,.15, .032, .036, .41,.145,.176],
  slate:     [1/12, 4.6,.163,.37, .009,-.016, .72,.109,.097],
  clinker:   [1/8, 5.1,.152,.46,-.035,-.013, .86,.038,.037],
};
export function regionalFinish(key:RegionName|undefined,id:number):Finish|undefined{
  // Keep structural wood, true water, lethal pits and legacy themes intact.
  if(!key||id<10||id>24||id===18)return;
  const bed=id===11||id===19, high=id===13||id===20, paved=id===16||id===21;
  if(id===24)return 'clinker';
  switch(key){
    case 'rim': return high||id===22||id===23?'orebank':bed?'loess':id===17||id===15?'litter':undefined;
    case 'columbia':return bed||id===12||id===15||id===17||paved?'porcelain':undefined;
    case 'siesta':return high?'basalt':bed?'cinder':undefined;
    case 'kjerag':return id===14?'glacier':bed||id===10||id===12||id===17?'windpack':undefined;
    case 'leithanien':return bed||paved||high?'limestone':undefined;
    case 'iberia':return id===11||id===12||paved||high?'quay':undefined;
    case 'aegir':return bed||id===12||id===17||paved||high?'nacre':undefined;
    case 'victoria':return id===16||id===11?'slate':undefined;
  }
}
