// Runtime adapter only; keep the editor package ABI and checksum unchanged.
import {vertexShader} from '../../studio-v7/preview/studioShader';
// aPowerWarp.z is unused by procedural groups (FTX palette slot otherwise).
// 0 = authored one-shot, 1..2 = continuous fire with independently fading intensity.
export const runtimeVertexShader=vertexShader
  .replace('float k=1.-square(1.-t);',`bool sustained=!uFtx&&aPowerWarp.z>=1.;
    // Hold the open part of the authored envelope. The live cloud, solar
    // prominences and particle cycles continue on the shared scene clock.
    if(sustained&&(uKind==10||uKind==16||uKind==22))t=.5;
    if(sustained&&uKind==0)t=.3;
    if(sustained&&uKind==9)t=.56;
    if(sustained&&uKind==1&&aRig2.w>.5)t=fract(max(0.,uClock-aTime.x)/max(.001,aTime.y-aTime.x));
    float k=1.-square(1.-t);`)
  .replace('vColor=aColor;',`vColor=aColor;
    if(sustained){float intensity=clamp(aPowerWarp.z-1.,0.,1.);vColor.a*=uKind==3?sqrt(intensity):intensity*intensity;}`)
  .replace('float i=!uFtx?aRig.w:float(gl_InstanceID % uParticles);',`float i=!uFtx?aRig.w:float(gl_InstanceID % uParticles);
    // Stagger each particle's own cycle. Its authored fade reaches zero at wrap.
    if(sustained){t=fract(max(0.,uClock-aTime.x)/max(.001,aTime.y-aTime.x)+fract(i*.618034+aTime.w));vPhase.x=t;}`)
  .replace('q=mat2(aPose.z,aPose.w,-aPose.w,aPose.z)*q+aPose.xy;',`if(sustained&&uKind==10){float heat=clamp(aPowerWarp.z-1.,0.,1.);q.x*=mix(.35,1.,heat);q.y=(q.y+.78)*mix(.12,1.,heat)-.78;}\n    q=mat2(aPose.z,aPose.w,-aPose.w,aPose.z)*q+aPose.xy;`)
  .replace('q.y+=fieldLift*length(aPose.zw);','')
  .replace('gl_Position=projectionMatrix*modelViewMatrix*vec4(q,0.,1.);','gl_Position=projectionMatrix*modelViewMatrix*vec4(q,position.z+fieldLift*length(aPose.zw),1.);')
  .replace('if(uClock<aTime.x || uClock>=aTime.y) q=aPose.xy;',`if(!sustained&&(uClock<aTime.x || uClock>=aTime.y)) q=aPose.xy;`);
