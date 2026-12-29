// 通用粒子系统原型：碎星只是第一种材质。发射、运动、寿命、拖尾与材质应可独立组合；
// 保持同一共享 shader、实例池与共享动态云场，不把未来粒子种类绑定到新的程序。
export const SPARK_VERTEX_GLSL = /* glsl */ `
uint sparkHash(uint n){
  n=(n^(n>>16u))*0x7feb352du;
  n=(n^(n>>15u))*0x846ca68bu;
  return n^(n>>16u);
}
float sparkRandom(uint key,uint salt){
  return float(sparkHash(key^salt)>>8u)*(1./16777216.);
}
`
export const SPARK_FRAGMENT_GLSL = /* glsl */ `
// Returns body, hot core, and separate translucent residue. The cloud density is shared.
vec3 sparkTrail(vec2 p,float seed,float life,vec3 variation,float cloud,float grain,float noise){
  float phase=TAU*seed;
  float rank=variation.z;
  float f=sat((.59-p.x)/1.56);
  float taper=pow(max(0.,1.-f),1.24);
  float tail=smoothstep(.0,.09,f)*(1.-smoothstep(.74,1.,f));
  // Unequal angular crystal chips, with a hot facet instead of a uniform white line.
  float face=p.y+.18*(p.x-.59)*sin(phase);
  float head=facet(1.-abs(p.x-.59)/(.12+.22*(1.-rank))-abs(face)/(.31+.26*variation.y));
  float facetLight=facet(.56-abs(p.x-.62)/.19-abs(face+.08)/.28)*head;
  // Ribbons open into a cloud-textured feather behind the head and taper to a point.
  float bend=(.23*sin(3.7*f+phase)+.10*tri(1.7*f+seed))*f*(1.-f)*3.0;
  float center=p.y-bend-noise*.09*f;
  float width=(.07+.54*taper)*(.65+.35*rank);
  float ribbon=falloff(center/max(.025,width))*tail*(.49+.51*grain);
  float crease=falloff((center+.075*taper)/max(.016,.115*taper))*tail;
  float breakage=mix(.35,1.,smoothstep(.025,.82,grain+.11*sin(9.*f+phase)));
  float wisps=falloff((center+.26*sin(3.1*f+phase)*f)/(.16+.67*taper))*tail*(.18+.82*cloud)*breakage;
  // The soft skirt is not a second sprite: its diminishing density keeps a continuous tail.
  float skirt=falloff(center/(.20+.70*taper))*tail*taper*(.45+.55*grain);
  float fork=lineAt(center-.25*sin(3.4*f+phase)*f,.012+.022*taper)
    *tail*taper*smoothstep(.48,.83,rank)*breakage;
  float ember=falloff(length(vec2((p.x-.58)*3.9,face*1.3)));
  return vec3(head*.74+ribbon*(.30+.67*rank)+.27*crease+.19*fork,
              facetLight*(.64+.36*rank)+.55*head+.47*crease*taper,
              .27*ember*rank+1.05*wisps+.31*ribbon*cloud+.44*skirt*rank);
}
`
