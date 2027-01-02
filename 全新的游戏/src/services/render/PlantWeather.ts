// Shared instanced plant material. Deformation is world oriented, rooted at
// the petiole, and ceases as ice locks the branch into its wind-loaded pose.
export const PLANT_STRESS_VERTEX=/* glsl */`
  attribute vec2 aCondition;
  uniform vec4 uSquall;
  varying vec4 vStress;
  uniform vec4 uBlast;
  uniform float uBlastAge;
  vec3 stormBend(vec3 base,float size,float v,float nearWeight,float crown,float flex,inout vec2 sway){
    vec2 root=base.xz;
    float exposed=step(.002,aCondition.x);
    float ice=max(0.,(aCondition.x*255.-1.)/254.);
    float burn=aCondition.y;
    float seed=fract(dot(root,vec2(.419,.317)));
    vStress=vec4(ice,burn,exposed,seed);
    float t=uSquall.x;
    float load=uSquall.z*exposed;
    float stiffness=smoothstep(.28,.8,ice);
    float top=smoothstep(.1,1.,v)*crown;
    sway*=(1.-stiffness)*(1.-burn*.84);
    vec3 bend=vec3(sway.x,0.,sway.y);
    if((load>0.||ice>0.)&&nearWeight>0.){
      float wave=dot(root,vec2(.37,.16))-t*5.;
      float flutter=sin(wave)*.12+.05*sin(2.8*wave+seed*6.);
      float drag=flex*mix(load*(.83+flutter),.68*ice,stiffness);
      bend.xz+=vec2(.925,.38)*drag*size*top*nearWeight;
      bend.y-=size*top*(.57*drag*drag+.08*ice)*nearWeight;
    }
    if(uBlastAge>=0.&&nearWeight>0.){
      // Follow the dust front, then spring back as the pressure drops.
      vec3 delta=(base-uBlast.xyz)/uBlast.w;
      float r=length(delta.xz);
      float behind=.18+2.22*(1.-exp(-1.82*uBlastAge))-r;
      float impulse=smoothstep(-.16,.05,behind)*(1.-smoothstep(.08,.71,behind));
      float rebound=smoothstep(.28,.64,behind)*(1.-smoothstep(.64,1.08,behind));
      float force=(impulse-.26*rebound)*(1.-smoothstep(.18,1.65,uBlastAge))*min(1.,flex/.48);
      force*=(1.-smoothstep(.48,1.36,abs(delta.y)))*top*nearWeight*(1.-stiffness);
      bend.xz+=delta.xz/max(.01,r)*(.73*size*force);
      bend.y-=.4*size*force*force;
    }
    if(burn>0.){
      float collapse=smoothstep(.25,.98,burn);
      bend.xz+=vec2(cos(seed*6.28),sin(seed*6.28))*(.49*collapse*size*smoothstep(.1,1.,v));
      bend.y-=.52*collapse*size*v;
    }
    return bend;
  }
`;

export const PLANT_STRESS_FRAGMENT=/* glsl */`
  varying vec4 vStress;
  uniform vec4 uSquall;
  vec3 weatherPlant(vec3 rgb,vec2 st,vec3 winter,float irradiance){
    float ice=vStress.x,burn=vStress.y;
    float light=dot(rgb,vec3(.24,.64,.12));
    if(burn>0.){
      // Eroding carbon edge, red embers and a narrow hot seam beneath the flame.
      float rag=.08*sin(19.*st.x+vStress.w*30.)+.038*sin(55.*st.y+24.*st.x)+.15*(light-.4);
      float edge=st.y+rag-(1.24-1.42*burn);
      if(edge>.15)discard;
      vec3 coal=vec3(.082,.047,.041)*(.51+1.45*light);
      float black=smoothstep(-.86,-.14,edge);
      rgb=mix(rgb,coal,black);
      float heat=(1.-smoothstep(.02,.19,abs(edge)))*(.75+.25*sin(60.*st.x+28.*st.y));
      rgb+=vec3(1.32,.35,.012)*heat+vec3(.34,.048,.005)*black*(1.-burn);
    }else if(vStress.z>.5&&(winter.y>.001||ice>.001)){
      float vein=sin(st.x*61.+st.y*33.+vStress.w*20.)*.04;
      float cap=smoothstep(.35,.86,light*.82+st.y*.72+vein);
      vec3 rim=mix(vec3(.10,.32,.48),vec3(.70,.93,1.),clamp(light*1.4+vein,0.,1.));
      rgb=mix(rgb,rim*irradiance,ice*.93);
      rgb=mix(rgb,vec3(.81,.94,1.)*(.71+.34*light)*irradiance,winter.y*(.12+.84*cap));
      float glint=1.-smoothstep(.0,.055,abs(fract(.72*st.x+st.y+vStress.w-uSquall.x*.11)-.5));
      rgb+=vec3(.14,.20,.22)*ice*glint*irradiance*smoothstep(.38,.68,light);
    }
    return rgb;
  }
`;
