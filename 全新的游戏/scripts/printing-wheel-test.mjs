// node scripts/printing-wheel-test.mjs
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const {outputFiles}=await build({entryPoints:['src/minigames/printing/PrintingWheel.ts'],
  platform:'node',format:'esm',bundle:true,write:false});
const {PrintingWheel,TAU}=await import('data:text/javascript;base64,'+
  Buffer.from(outputFiles[0].contents).toString('base64'));

function flick(w,velocity) {
  assert.ok(w.grab());
  for(let i=0;i<10;i++){w.step(.02);w.drag(velocity*.02,.02);}
  w.release();
}
function roll(speed,hz) {
  const w=new PrintingWheel();
  flick(w,speed);
  for(let frame=0;frame<hz*8 && w.active;frame++)w.step(1/hz);
  assert.ok(w.settled);
  assert.equal(w.velocity,0);
  return w;
}
for(const speed of [.2,1,2,4,6,8,10,12,15,20,25,30,38]) {
  const baseline=roll(speed,60);
  for(const hz of [30,120]) {
    const w=roll(speed,hz);
    assert.equal(w.sector(),baseline.sector());
    assert.ok(Math.abs(w.angle-baseline.angle)<1e-6);
  }
  assert.equal((baseline.sector()+roll(-speed,60).sector())%6,0);
}

// 点一下不能选中。静止确认中可以再次抓盘，长按刹车不应自动结算。
const w=new PrintingWheel();
for(let i=0;i<5;i++){w.grab();w.drag(.009,.005);w.release();w.step(1);}
assert.ok(!w.engaged && !w.active);
flick(w,5);
w.step(.18);
assert.ok(w.velocity>0);
flick(w,19);
assert.ok(w.velocity>12);
flick(w,-21);
assert.ok(w.velocity < -12);
w.grab();
const held=w.angle;
w.step(2);
assert.ok(w.velocity===0 && w.angle===held && !w.settled);
w.drag(TAU/6-w.angle,.2);
w.step(.6);
w.release();
w.step(.32);
assert.ok(w.restProgress>.8 && !w.settled);
w.grab();
assert.equal(w.restProgress,0);
w.drag(TAU/6,.3);
w.step(1);
w.release();
w.step(.37);
assert.ok(w.settled);
assert.equal(w.sector(),4);
w.prepare(6);
assert.ok(!w.active && !w.settled && w.sector()===4);

// 销钉刚推开拨片时松手会退回，越过拨片后则留在下一格。
function drop(angle) {
  const dial=new PrintingWheel();
  dial.grab();dial.drag(angle,.1);dial.step(.4);dial.release();dial.step(3);
  if(dial.engaged)assert.ok(dial.settled,'卡在角度 '+angle);
  return dial.sector();
}
assert.equal(drop(.56),0);
assert.equal(drop(.8),5);
for(let i=0;i<600;i++)drop(TAU*(i+.5)/600);

// 普通旋转不损坏转盘。报价锁定、材料不足时，继续高速施力才会过载。
w.turn(1);
w.step(8);
assert.ok(!w.broken && w.wear===0);
w.turn(0);w.step(6);
w.prepare(6,true);
w.turn(-1);
w.step(8);
assert.ok(w.broken && w.wear===100 && w.settled && !w.grab());
console.log('PASS 30/60/120 Hz, re-grab, reverse, brake, pin rebound, 600 releases and overload');
