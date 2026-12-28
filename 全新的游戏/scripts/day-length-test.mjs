import {build} from 'esbuild';
const code = String.raw`
import assert from 'node:assert/strict';
import { SunCycle } from './src/services/render/SunCycle';
import { CYCLE_SECONDS, daylightSeconds } from './src/core/DayLength';
import { dayT01FromHour } from './src/systems/swarm/PostureFn';
import { clock12 } from './src/services/ui/DayClockHud';

assert.equal(CYCLE_SECONDS,2700);
assert.equal(daylightSeconds(-1),1800);
assert.equal(daylightSeconds(NaN),1800);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b);
for (const pulls of [0,1,10,25,49,50,51,100,9999]) {
  const light=1800-Math.min(pulls,50)*12, dark=2700-light;
  const s=new SunCycle();
  s.reset(undefined,pulls,7);
  assert.equal(s.dayCount,6);
  assert.equal(s.current.hour,6);
  assert.equal(s.secondsToChange,light);
  s.update(light/2);
  near(s.current.hour,12);
  assert.equal(clock12(s.current.hour).meridiem,'下午');
  near(s.expeditionProgress,.5);
  s.update(light/2-1);
  near(s.secondsToChange,1);
  s.update(1);
  near(s.current.hour,18);
  near(s.current.daylight,0);
  assert.equal(s.expeditionProgress,1);
  near(s.secondsToChange,dark);
  s.update(dark/2);
  near(s.current.hour,0);
  assert.equal(s.dayCount,7);
  assert.equal(s.expeditionProgress,1);
  assert.equal(dayT01FromHour(s.current.hour),1);
  s.update(dark/2);
  near(s.current.hour,6);
  assert.equal(s.dayCount,7);
  near(s.secondsToChange,light);
  s.update(3*CYCLE_SECONDS+light+1);
  assert.equal(s.dayCount,10);
  near(s.current.hour,18+12/dark);
  s.reset(12);
  near(s.secondsToChange,light/2);
  s.reset(undefined,pulls,1);
  for(let i=0;i<light*60;i++)s.update(1/60);
  near(s.current.hour,18);
  near(s.secondsToChange,dark);
  s.update(dark);
  near(s.current.hour,6);
  near(s.secondsToChange,light);
}
console.log('PASS daylight 0–50 draws / fixed 45 min / midnight / multi-day / 60 Hz');
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))}
catch(e){console.error(e.message);process.exitCode=1;}
