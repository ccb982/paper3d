import { regionalLayerIndex as layer } from './TerrainSurfaceCatalog';
import { regionNames,type RegionName } from './RegionStyle';
const region=(key:RegionName)=>regionNames.indexOf(key)+1;

// Edge distances are world metres, not a repeating border. For interior tiles
// the corresponding mask is zero. Rims disappear with the material LOD.
export const REGIONAL_SURFACE_GLSL=/* glsl */ `
  float edgeDistance(vec2 local,int flags) {
    vec4 d=vec4(local.y,4.-local.x,4.-local.y,local.x);
    if((flags&1)==0)d.x=8.;
    if((flags&2)==0)d.y=8.;
    if((flags&4)==0)d.z=8.;
    if((flags&8)==0)d.w=8.;
    return min(min(d.x,d.y),min(d.z,d.w));
  }
  // The substrate remains still. Only powder, heat and reflected light
  // change with simulation time. No additional image reads or noise fields.
  void finishRegion(inout SurfaceSample s, vec2 w, int id, int coat, vec2 a,
                    float foot,float fade,bool wall,vec3 context) {
    if(uRegion==0||id<10||id==18||fade<=.001)return;
    float k=fade*(1.-smoothstep(.13,.49,foot));
    vec2 local=mod(w,4.);
    int flags=int(context.y+.5);
    float strata=clamp(a.r*1.5+.64*a.g,-1.,1.);
    float lip=0.,shelter=0.;
    if(!wall&&flags!=0){
      float down=edgeDistance(local,flags);
      float up=edgeDistance(local,flags>>4);
      lip=1.-smoothstep(.04,.92+.35*strata,down);
      shelter=1.-smoothstep(.04,1.5+.65*strata,up);
    }
    float depth=wall&&context.x>.5?max(0.,context.x*.5-60.-w.y):12.;
    float rim=1.-smoothstep(.04,.31+.12*strata,depth);
    // Worn lips catch the light, material settles and darkens against rock.
    s.lch.x+=k*(.023*lip+.034*rim-.029*shelter);
    if(coat==${layer('clinker')}){
      float soot=wall?1.-smoothstep(.28,2.65,w.y+.75*strata):.15;
      s.lch.xy-=k*vec2(.054*soot+.015*max(0.,a.g),.013*soot);
      s.wet=k*.24*soot;
    }else if(uRegion==${region('rim')}){
      if(coat==${layer('orebank')}){
        // Exposed iron in the broken bank, not a collectible.
        s.lch.xy+=k*vec2(.027,.018)*max(0.,a.g);
        s.wet=k*.29*smoothstep(.11,.56,a.g);
        // Long, pinched seams exposed by the low benches of the open pit.
        // Follow absolute elevation so they continue across chunk cuts.
        if(wall&&w.y<-.5){
          float vein=sin(.53*w.y+.68*sin(.143*w.x+.17*w.y)+.54*strata+.23*a.g);
          float seam=smoothstep(.52,.98,vein)*smoothstep(-.25,.25,strata+.18*a.g);
          float ore=k*smoothstep(.5,8.,-w.y);
          s.lch.x+=ore*(.034*vein-.087*seam-.054*smoothstep(15.,43.,-w.y));
          s.lch.y+=ore*(.039*seam-.012*vein);
          s.wear=ore*seam*.62;
        }
      }else if(coat==${layer('litter')}&&!wall){
        float seeds=smoothstep(.36,.79,a.g)*k;
        s.lch.x+=.048*seeds;
        s.lch.z-=.063*seeds;
        float breeze=sin(dot(w,vec2(.72,.33))-uTime*1.76+strata);
        s.slope+=vec2(.048,.021)*seeds*breeze;
      }
    }else if(uRegion==${region('columbia')}&&coat==${layer('porcelain')}){
      // Ceramic tread on top, exposed graphite only below the real lip.
      float exposed=smoothstep(.26,.67,a.g);
      s.wear=k*(.21+.46*exposed+.26*lip);
      s.lch.x-=k*(.016*exposed+.022*shelter);
      if(wall){
        float recess=smoothstep(.14,.22,depth);
        s.lch.x-=k*(.165*recess+.09*(1.-smoothstep(.014,.062+foot,abs(depth-.19))));
        s.lch.y+=k*.014*recess;
      }
    }else if(uRegion==${region('siesta')}){
      if(coat==${layer('basalt')}||wall){
        float glass=smoothstep(.12,.45,-a.g);
        s.wet=k*(.07+.78*glass);
        s.lch.x-=k*(.046*glass+.13*float(wall&&coat==${layer('cinder')}));
        // Very sparse, dim residual seams. They never cross the grey road.
        float heat=coat==${layer('basalt')}?smoothstep(.19,.73,a.g):0.;
        float pulse=.77+.23*sin(dot(w,vec2(1.27,.86))-uTime*1.7);
        s.glow=vec3(.49,.059,.012)*heat*k*pulse;
      }
      if(!wall&&context.x>.5&&context.z>.5){
        float port=floor(context.z+.5);
        vec2 p=local-2.-(vec2(mod(port,16.),floor(port/16.))-7.5)*.099;
        // Torn, rotated fissure. The black ledge stays fixed while the
        // hot core swells behind it. The salt seed fixes the orientation.
        vec2 axis=normalize(vec2(1.,fract(port*.173)*3.36-1.68));
        if(mod(port,2.)<.5)axis=axis.yx;
        vec2 crossAxis=vec2(-axis.y,axis.x);
        vec2 f=vec2(dot(p,axis),dot(p,crossAxis));
        f.y+=.32*abs(f.x+.19)-.061+.106*strata;
        vec2 q=abs(f);
        float r=max(q.y*1.36,q.x*.41+q.y*.62)+.041*strata;
        float t=uTime*2.6+port;
        float lava=1.-smoothstep(.11,.158+foot,r+.023*sin(t));
        float bowl=1.-smoothstep(.18,.32+foot,r);
        float outer=1.-smoothstep(.26,.51+foot,r+.075*a.r);
        float salt=smoothstep(.18,.57,a.r+.23*a.g)*(outer-bowl);
        float swell=.69+.19*sin(t-4.*r)+.12*sin(1.7*t+r*9.);
        s.lch.x+=k*(.075*salt-.195*bowl-.075*outer);
        s.lch.y+=k*(.04*salt-.018*outer);
        s.glow+=k*(vec3(1.95,.28,.019)*lava*swell+vec3(.21,.023,.004)*bowl);
        s.slope+=k*(.74*crossAxis*sign(f.y)+.16*axis*sign(f.x))*(outer-1.27*bowl+.27*lava);
      }
    }else if(uRegion==${region('kjerag')}){
      if(coat==${layer('windpack')}||coat==${layer('glacier')}){
        float ice=coat==${layer('glacier')}?.34:.094;
        float pack=smoothstep(-.48,.16,a.g+.26*a.r+.32*shelter+.34*lip);
        if(wall){
          // A scalloped layer of snow follows the original top of the rock,
          // including on a 40 m face. The lower face is compact blue ice.
          float cap=1.-smoothstep(.19,.56+.24*pack,depth+.23*strata);
          float frozen=smoothstep(.72,2.6,depth+.65*strata);
          float band=1.-smoothstep(.012,.15+foot,abs(depth+.27*strata-.58));
          s.lch.x+=k*(.082*cap-(.09+.047*strata+.108*frozen)*(1.-cap)-.051*band);
          s.lch.y+=k*(.041-.061*cap);
          s.lch.z-=k*.031*(1.-cap);
          s.wet=k*(1.-cap)*(.63-.36*pack);
        }else{
          float scoured=ice*(1.-pack);
          s.wet=k*(.012+scoured);
          s.lch.x+=k*(.028*pack-.082*scoured+.016*shelter);
          s.lch.y+=k*(.022*scoured-.014*pack);
          s.lch.z-=k*.054*scoured;
          // Irregular ribbons of loose crystals on a fixed underlying bank.
          float gust=sin(dot(w,vec2(.57,.22))-uTime*2.25+2.3*a.g+1.5*a.r);
          float veil=smoothstep(.47,1.,gust)*smoothstep(.05,.54,a.g);
          s.lch.x+=.016*veil*k;
          s.slope+=k*vec2(-.022,.057)*(a.g+.22*veil);
        }
      }else if(wall){
        s.lch.x+=.08*k*rim;
      }
    }else if(uRegion==${region('leithanien')}&&coat==${layer('limestone')}){
      // Flecks of amethyst in the cliff pick up a sparse moving glint.
      // Keep the readable geometric lines inside the instrument's own court.
      float mica=smoothstep(.18,.62,a.g)*k;
      s.wear=.65*mica;
      s.lch.xyz+=vec3(.035,.059,-.028)*mica;
      if(wall){
        float facet=smoothstep(.16,.47,-a.g)*smoothstep(.18,.68,strata+.53);
        float glint=smoothstep(.38,1.,sin(w.x*.61+w.y*1.04+strata*1.7-uTime*.76));
        s.glow+=k*facet*glint*vec3(.107,.047,.178);
        s.wet+=.24*k*facet;
        if(id==19)s.lch.x-=.13*k;
      }
    }else if(uRegion==${region('iberia')}){
      float damp=wall?1.-smoothstep(-8.05,-6.48,w.y+.33*strata):
        max(lip*(.84+.14*strata),id==12?.54:.39*max(0.,a.g));
      float wash=sin(dot(w,vec2(.49,.78))+strata*3.2-uTime*1.44);
      s.lch.x-=k*damp*(.064+.009*wash);
      s.lch.y-=.021*k*damp;
      s.wet=max(s.wet,.83*k*damp);
      s.slope+=k*damp*vec2(.017,.027)*wash;
    }else if(uRegion==${region('aegir')}){
      float nacre=smoothstep(-.34,.43,a.g+.42*a.r);
      float tide=sin(dot(w,vec2(.69,.27))+3.7*a.g-uTime*.78);
      s.wear=k*(.24+.43*nacre);s.wet=max(s.wet,k*(.35*lip+.14*nacre));
      if(coat==${layer('nacre')}){
        s.lch.y+=k*.016*(1.-nacre);
        s.lch.z+=k*.016*tide*nacre;
        s.slope+=k*vec2(.018,.033)*nacre*tide;
        if(wall)s.lch.x-=.11*k*(1.-rim);
      }
    }else if(uRegion==${region('victoria')}&&coat==${layer('slate')}){
      float wet=k*smoothstep(.14,.64,a.g);
      s.lch.x-=wet*.036;s.wet=.56*wet;s.wear=.25*wet;
    }
  }
`;
