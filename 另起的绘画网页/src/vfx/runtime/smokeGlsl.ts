// Procedural projected density inspired by particle smoke and multiscale turbulence.
// This is a low-cost 2D approximation, not a full Navier-Stokes simulation.
// No texture fetches here: the shared cloud field supplies the erosion and small-scale motion.
export const SMOKE_GLSL = /* glsl */ `
float smokeRand(float key,float salt){
  return fract(sin(key*127.1+salt*311.7)*43758.5453);
}
float smokeLobe(vec2 p,vec2 c,vec2 invR,float tilt){
  vec2 q=turn(tilt)*(p-c)*invR;
  return exp(-1.43*dot(q,q));
}
float smokeMass(vec2 p,float seed,float age,float width,float cloud){
  float phase=TAU*seed;
  float r0=smokeRand(seed,1.7),r1=smokeRand(seed,5.3);
  float r2=smokeRand(seed,9.1),r3=smokeRand(seed,13.9);
  // Coherent deformation of the density transport, not an outlined ring or ribbon.
  vec2 z=turn((r0-.5)*1.15)*p;
  z+=vec2(.10*sin(4.7*p.y+phase+1.6*age),
          .09*sin(4.3*p.x-phase-1.2*age));
  // The shared texture gently erodes density, rather than cutting solid shapes into strips.
  z+=vec2(.036*sin(8.*p.y+phase),.029*sin(8.5*p.x-phase))*(.7+.3*cloud);
  // A broad main body with three unequal overlapping lobes and a faint detached edge.
  // Their shared density adds before extinction, so boundaries merge into an amorphous volume.
  float wide=.92+.18*width;
  float c0=smokeLobe(z,vec2(-.12,.015),vec2(1.57,1.72)/wide,(r1-.5)*.7);
  float c1=smokeLobe(z,vec2(.18+.15*r2,.09+.19*r1),vec2(2.05,2.25)/wide,.35+r3*.6);
  float c2=smokeLobe(z,vec2(-.26-.14*r3,-.13+.18*r0),vec2(2.03,2.32)/wide,-.4+r1*.7);
  float c3=smokeLobe(z,vec2(.06-.18*r0,-.25-.18*r2),vec2(2.43,2.60)/wide,(r2-.5)*1.2);
  float c4=smokeLobe(z,vec2(.31+.13*r1,-.08-.21*r3),vec2(2.85,3.2)/wide,.3);
  float sum=c0*(.62+.17*r0)+c1*(.38+.23*r1)+c2*(.34+.24*r2)+c3*(.16+.24*r3)+c4*.16;
  // Continuous density falloff: no binary threshold, no hollow ring.
  // The weak optical response of the outer lobes makes soft overlapping wisps.
  return 1.-exp(-1.36*sum);
}
`
