// npm run build && node tools/_probe-web-chase.mjs [range walk sword pursuit advance transfer hop routeHop wall bomb low dash farDash dodge jump reset stuck random flash]
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';

const chrome = process.env.WEB_CHROME || [
  join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(p => existsSync(p));
if (!chrome) throw Error('请设置 WEB_CHROME');
const server = process.env.WEB_URL ? null : await preview({ preview: { host: '127.0.0.1', port: 5390, open: false }, logLevel: 'error' });
const targets = { range: [100, 0], walk: [-14, 0], sword: [14, 4], pursuit: null, advance: null, transfer: null,
  hop: [2.3, 0], routeHop: [14, 0], wall: [14, 0], bomb: [14, 0], low: [14, 0], dash: [5, 0],
  dodge: [5, 0], farDash: [22, 0], jump: [55, 0], flash: [55, 0], reset: [-6, 0], stuck: [14, 0], random: null };
let browser;
try {
  const url = new URL(process.env.WEB_URL ?? server.resolvedUrls.local[0]);
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600000,
    defaultViewport: { width: 800, height: 600 },
    args: ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding', '--enable-unsafe-swiftshader'] });
  for (const kind of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(targets)) {
    if (!(kind in targets)) throw Error(kind);
    const [seed, terrain] = kind === 'advance' ? [53001, 827628348] : kind === 'transfer' ? [78019, 89787]
      : [kind === 'pursuit' ? 1 : process.env.CHASE_SEED ?? 3009, 3009];
    url.searchParams.set('terrainSeed', String(terrain));
    url.searchParams.set('seed', String(seed));
    const errors = [];
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {
      if (m.type() === 'error' || m.text().includes('Texture marked for update')) errors.push(m.text());
    });
    try {
      await page.evaluateOnNewDocument((kind, target) => {
        const original = window.requestAnimationFrame.bind(window);
        const before = fn => original(now => {
          if (window.__CHASE_API && window.requestAnimationFrame === before) {
            window.requestAnimationFrame = original;
            // 另外保留旧版玩家出生在四格外的实战回放，覆盖撞击重组、肘击和反向起步。
            if (kind === 'pursuit' || kind === 'random' || kind === 'transfer') window.__ROAM_API.teleport(window.__TERRAIN_API.map.cell * 4, 0);
            if (target) {
              const terrain = window.__TERRAIN_API.map;
              for (let i = -16; i < 170; i++) for (let j = -4; j <= 4; j++) {
                const tile = terrain.tileAt((i + 0.5) * terrain.cell, (j + 0.5) * terrain.cell);
                tile.chunk.heights[tile.index] = i < 1 ? 0 : kind === 'hop' ? 0.61 : kind === 'low' ? 0.6
                  : kind === 'routeHop' && i === 2 ? 0.8
                  : (kind === 'wall' && i === 2 || kind === 'bomb' && i === 6) ? 2 : 0;
              }
              window.__ROAM_API.enable(false);
              window.__ROAM_API.teleport(...target);
              // 远冲从背后掠过，近冲从侧面飞越。其余测试面朝海猫。
              if (kind === 'farDash') window.__ROAM_API.lookAt(50, 0);
              else if (kind !== 'dash') window.__ROAM_API.lookAt(0, 0);
            }
          }
          fn(now);
        });
        window.requestAnimationFrame = before;
      }, kind, targets[kind]);
      if (kind === 'flash') url.searchParams.set('SQC_BROWSER_PROBE', '1');
      else url.searchParams.delete('SQC_BROWSER_PROBE');
      await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForFunction(() => globalThis.__SQC_TERRAIN?.character && globalThis.__CHASE_API?.state().decision,
        { timeout: 30000 });
      const report = await page.evaluate(async kind => {
        const g = globalThis;
        const state = () => g.__CHASE_API.state(), clock = () => state().clock;
        const pos = () => g.__SQC_TERRAIN.character;
        const check = (ok, message) => { if (!ok) throw Error(kind + ' ' + message + ' t=' + clock().toFixed(3)); };
        const raf = () => new Promise(resolve => requestAnimationFrame(resolve));
        const until = async (test, seconds) => {
          const t = clock(), real = performance.now();
          while (!test()) {
            if (clock() - t >= seconds || performance.now() - real >= 300000) {
              check(false, '超时 ' + String(test) + ' ' + JSON.stringify([re()?.phase,state().decision?.type,state().pilot.mode,state().watchdog, pos().clearance]));
            }
            await raf();
          }
        };
        const hp = () => state().playerHp;
        const dash = () => g.__SQC_DASH_STATE;
        const re = () => g.__SQC_REASSEMBLE_STATE;
        const click = selector => document.querySelector(selector).click();
        const initial = state().decision;
        check(state().enabled && initial.committed, '默认追击未取招');
        check(state().config.playerRange < state().attackRange && state().target.speedFactor === 0.5, '射程或限速');
        if (kind === 'flash') {
          // 先离开出生点 31m，再调头取剑。逐帧看真正送到画面上的各块护甲，物理重心无法检测渲染错位。
          await until(() => g.__SQC_JUMP_STATE?.phase === 'air', 3);
          g.__ROAM_API.teleport(16, 0);
          await until(() => pos().x > 30 && state().decision?.type !== 'jump', 5);
          const { actor, plates, camera } = g.__SQC_PROBE.viewer;
          const sample = () => plates.map(({mesh,skin}) => {
            const point = mesh.position.clone();
            if (skin) point.fromArray(skin.segT);
            return actor.localToWorld(point);
          }).concat(camera.position.clone());
          let last = sample(), phase = null, changes = 0, peak = 0, edge = 0;
          const start = clock();
          while (clock()-start < 20 && changes < 2) {
            await raf();
            const next = sample();
            const delta = Math.max(...next.map((p,i) => p.distanceTo(last[i])));
            const current = state().summonPhase;
            if (!!phase !== !!current) {
              edge = Math.max(edge, delta);
              changes++;
            }
            if (current || phase) peak = Math.max(peak, delta);
            phase = current;
            last = next;
          }
          check(changes === 2 && state().weapon === 'knife' && Math.cos(pos().yaw)<-0.8, '远处转身取剑没有完成');
          check(edge < 0.18 && peak < 0.55, '取物闪移 '+JSON.stringify({peak,edge,changes}));
          return { peak, edge, changes };
        }
        if (kind === 'stuck') {
          await until(() => state().decision?.type === 'walk' && state().watchdog.action === '行走', 7);
          const old = g.__SQC_RISE_WORLD, start = clock() - state().watchdog.seconds;
          old.advance = () => { old.clock += old.dt; old.steps++; };
          await until(() => state().watchdog.seconds > 1.2, 2);
          click('#pb-pause');
          const frozen = state();
          await new Promise(r => setTimeout(r, 420));
          check(clock() === frozen.clock && state().watchdog.seconds === frozen.watchdog.seconds, '暂停仍计时');
          click('#pb-norm');
          await until(() => re()?.cause === 'stuck', 5);
          const elapsed = clock() - start - re().t;
          check(Math.abs(elapsed - 5) < 0.01, '卡死检测应在 5s 触发');
          check(old !== g.__SQC_RISE_WORLD && !state().snapshot.pending.length && !state().snapshot.committed
            && !state().attack && state().weapon === 'none', '未清理动作和持物');
          await until(() => state().decision?.committed, 4);
          check(state().decision.type === 'equip' && re()?.phase !== 'scatter' && re()?.phase !== 'converge',
            '没有恢复取物 ' + JSON.stringify([state().decision.type, re()?.phase, pos(), state().pilot]));
          return { elapsed, hp: hp(), resumed: true };
        }
        if (kind === 'walk') {
          check(initial.type === 'walk' && Math.abs(initial.action.stepYaw)===0.25, '背对目标应采用弧线步');
          let lateral = 0;
          await until(()=>{
            check(!g.__SQC_JUMP_STATE && !state().cooldowns.hop && !state().cooldowns.jump, '掉头不应离地');
            lateral = Math.max(lateral, Math.abs(pos().z));
            return state().summonPhase==='crouch';
          }, 15);
          const facing = pos().yaw, steps = state().pilot.walks;
          check(Math.cos(facing) < -0.8 && lateral>0.5 && steps>=9 && state().pilot.turnSteps>=9, '未走出弧线掉头');
          const h = state().torsoHp;
          check(g.__ROAM_API.fire() && state().torsoHp === h-10, '玩家射程内不能攻击');
          await until(() => state().pilot.walks >= steps+8 && pos().x < -0.35, 14);
          check(state().torsoHp === h-10 && !re() && Math.cos(pos().yaw)<-0.9, '取剑重置了朝向、站位或血量');
          return { steps: state().pilot.walks, turnSteps: state().pilot.turnSteps, lateral, facing, torsoHp: h-10 };
        }
        if (kind === 'transfer') {
          // 旧出生点，空手投出后从宽站迈步，转身收脚接取剑。曾分别卡在首步接重和停步回中。
          let thrown = null, bare = 0, armed = 0, last = 0, centered = false, force = 0, moved = 0;
          await until(() => {
            const s = state();
            check(!s.snapshot.failures && (!re() || re().finished || re().cause === 'impact'),
              '重心交接失败 ' + JSON.stringify([s.pilot, s.walkPhase, s.watchdog]));
            if (!thrown && s.attack === 'bombThrow' && s.released) {
              check(s.weapon === 'none', '投出后仍在持弹');
              thrown = { t: clock(), x: pos().x, z: pos().z };
            }
            if (thrown && s.pilot.walks > last) {
              if (s.weapon === 'knife') armed += s.pilot.walks - last;
              else {
                bare += s.pilot.walks - last;
                moved = Math.hypot(pos().x - thrown.x, pos().z - thrown.z);
              }
            }
            last = s.pilot.walks;
            const stage = g.__SQC_WALK_STAGE1;
            if (bare && s.walkPhase === 'hold' && stage?.mode === 'hold') {
              for (const foot of stage.perFoot) force = Math.max(force, Math.hypot(foot.fx, foot.fzLat));
            }
            if (bare && s.taking === 'knife') centered = true;
            return centered && armed >= 4 && s.wavesWithSword > 0;
          }, 44);
          check(bare >= 4 && moved > .25 && force > 1 && clock() - thrown.t < 19,
            '投弹后未完成主动回中和再起步 ' + JSON.stringify({ bare, moved, force, thrown }));
          return { bare, armed, moved, force, resume: clock() - thrown.t };
        }
        if (kind === 'advance') {
          // 使用页面的实际出生点和巡游路线。这里曾在第 14 步投弹后卡在双支撑准备。
          check(initial.type === 'walk' && initial.action.stepYaw, '开场应走弧线接敌');
          let bare = 0, armed = 0, total = 0, first = null, release = null, lastStep = 0;
          const track = () => {
            const s = state();
            check(s.snapshot.failures === 0 && !re(), '动作失败或意外重组 ' + s.pilot.detail);
            if (s.pilot.walks > total) {
              const n = s.pilot.walks - total;
              if (s.weapon === 'knife') armed += n; else bare += n;
              first ??= clock();
              total += n;
              lastStep = clock();
            }
            if (s.decision.type !== 'walk') lastStep = clock();
            check(clock() - lastStep < 3.3, '本步未完成换重 ' + JSON.stringify([s.pilot, s.watchdog]));
            if (s.weapon === 'bomb') check(s.attack === 'bombThrow', '取弹结束后仍未起手');
            if (!release && g.__SQC_COMBAT?.projectiles.some(p => p.kind === 'bomb')) {
              check(s.weapon === 'none', '投出后仍在持弹');
              release = { t: clock(), x: pos().x, z: pos().z, steps: total };
            }
            return release && total >= release.steps + 4;
          };
          await until(track, 32);
          const d = Math.hypot(pos().x - release.x, pos().z - release.z);
          check(first < 3 && armed >= 4 && bare >= 6 && d > 0.25 && clock() - release.t < 5.5,
            '持剑或投弹后没有连续走步 ' + JSON.stringify({first, bare, armed, d, release}));
          return {first, bare, armed, d, afterThrow: clock() - release.t};
        }
        if (kind === 'sword' || kind === 'pursuit') {
          // 斜向起步与实战大转弯后重新拔剑。检查真实闭步和位移，不能只看队列里的 walk。
          await until(()=>state().attack==='swordWave',kind==='sword'?6:26);
          const start = pos(), startTime = clock(), initialSteps = state().pilot.walks;
          const shots = [];
          let firstStep = null;
          const advancing = () => {
            const s = state();
            check(s.weapon==='knife' && s.decision.type==='walk' && s.snapshot.failures===0
              && (!re() || re().finished && re().cause==='impact'),
              '持剑行走中断 '+JSON.stringify([s.pilot, s.watchdog, s.snapshot.failures, re()?.cause]));
            if (firstStep===null && s.pilot.walks>initialSteps) firstStep=clock()-startTime;
          };
          for (let i=0;i<(kind==='sword'?3:1);i++) {
            await until(()=>{ advancing(); return state().attack==='swordWave'; }, 3);
            const before = state().pilot.walks;
            await until(()=>{ advancing(); return !state().attack; }, 4);
            const end = state().pilot.walks;
            check(end-before>=2, '挥剑期间没有连续走步');
            const from = pos(), t = clock();
            await until(()=>{ advancing(); return state().pilot.walks>=end+2; }, 1.8);
            const advance = Math.hypot(pos().x-from.x,pos().z-from.z);
            check(advance>=0.10 && !state().attack,'收招后没有继续往前走 '+advance);
            shots.push({ during:end-before, after:state().pilot.walks-end, time:clock()-t, advance });
          }
          if (kind==='pursuit') {
            // 移动玩家走到高台后需要允许小跳。起跳前和落地后仍要持剑走，目标不可丢失。
            await until(()=>{
              check(state().playerVisible && state().snapshot.target && state().snapshot.predicted
                && state().snapshot.failures===0 && (re()?.finished || !re()) && state().weapon==='knife',
                '移动目标追击失效 '+JSON.stringify([re()?.cause,state().snapshot.failures,state().weapon]));
              return state().pilot.walks-initialSteps>=19 && state().pilot.mode==='walk' && state().playerHp<100;
            },20);
          }
          const steps=state().pilot.walks-initialSteps, travel=Math.hypot(pos().x-start.x,pos().z-start.z);
          check(firstStep!==null && firstStep<2.6 && steps>=19 && travel>1.5, '首步或净位移不足 '+JSON.stringify({firstStep,steps,travel}));
          return {firstStep,steps,travel,shots};
        }
        if (kind === 'bomb') {
          check(initial.type==='equip' && initial.action.weapon==='bomb','远墙未先取弹');
          await until(()=>state().summonPhase==='grab',4);
          g.__ROAM_API.teleport(-14,0);
          await until(()=>state().weapon==='bomb',3);
          const t=clock();
          await until(()=>state().attack==='bombThrow',0.15);
          check(state().decision.action.to.x< -13 && state().pilot.walks===0,'没有按取弹后的玩家位置起手');
          await until(()=>g.__SQC_COMBAT?.projectiles.some(p=>p.kind==='bomb'),1);
          const release=clock()-t;
          check(release>0.54 && release<0.73 && state().weapon==='none' && !g.__SQC_HELD_PROP && !state().discarded,
            '没有把手中炸弹交给弹道层 '+release);
          await until(()=>g.__SQC_COMBAT.projectiles.some(p=>p.kind==='bomb' && p.x< -6),1);
          await until(()=>hp()===52,1.5);
          check(!re() && !g.__SQC_COMBAT.projectiles.some(p=>p.kind==='bomb'), '炸弹未引爆或重组');
          const from=pos();
          await until(()=>state().pilot.walks>=3, 5);
          const travel=Math.hypot(pos().x-from.x,pos().z-from.z);
          check(travel>0.15 && !re() && state().snapshot.failures===0, '投出后没有空手走步');
          return { release, hp:hp(), aimX:-14, steps: state().pilot.walks, travel };
        }
        if (kind === 'wall') {
          check(initial.type==='walk' && state().snapshot.pending.some(o=>o.action.kind==='hop'), '高墙前必须预排走近和跨障');
          await until(()=>state().decision?.type==='hop',15);
          const steps=state().pilot.walks, {to}=state().decision.action;
          check(steps>=5 && to.x>g.__TERRAIN_API.map.cell*3 && to.y===0, '未跨过挡剑气的高墙');
          await until(()=>state().attack==='swordWave' && state().pilot.walks>=steps+2,12);
          check(!re() && pos().x>to.x,'落地没有继续持剑进攻');
          return { steps, to, resumed:state().pilot.walks };
        }
        if (kind === 'routeHop') {
          const cell = g.__TERRAIN_API.map.cell;
          const path = state().snapshot.pending.map(o=>o.action.kind).reverse();
          const k = path.indexOf('hop');
          check(initial.type==='equip' && k>1 && path[k-1]==='walk' && path[k+1]==='walk', '缺少预排的小跳 '+path);
          await until(()=>state().attack==='swordWave' && state().decision.type==='walk', 7);
          const lines = state().pathSegments;
          check(lines>=48 && state().cooldowns.hop===0, '未显示越障路径或提前消耗冷却');
          await until(()=>state().decision?.type==='hop',24);
          const {action,actionId}=state().decision, steps=state().pilot.walks;
          check(steps>=5 && action.from.x<cell*2 && action.from.x>cell*2-1.8
            && action.to.x>cell*3+0.27 && action.distance<=5 && action.to.y===0, '跨障位置 '+JSON.stringify(action));
          check(state().cooldowns.hop>4.8 && state().weapon==='knife','起跳冷却或持剑错误');
          await until(()=>g.__SQC_JUMP_STATE?.phase==='air',2);
          check(state().decision.actionId===actionId && g.__SQC_HELD_PROP?.visible,'空中丢剑或改招');
          await until(()=>state().pilot.walks>=steps+3 && state().attack==='swordWave',10);
          check(state().weapon==='knife' && !state().discarded && !re() && state().snapshot.failures===0
            && pos().x>cell*3+0.3 && pos().supportY===0, '落地未持剑续走');
          return {steps, from:action.from, to:action.to, lines, resumed:state().pilot.walks};
        }
        if (kind === 'jump' || kind === 'hop') {
          check(initial.type === kind, '跳跃种类错误');
          const cd = state().cooldowns[kind] + clock();
          check(Math.abs(cd - (kind === 'hop' ? 5 : 60)) < 0.06, '冷却起点错误');
          await until(() => g.__SQC_JUMP_STATE?.phase === 'air', 3);
          const windup = g.__SQC_JUMP_STATE.windup;
          await until(() => state().decision?.type === (kind === 'jump' ? 'dash' : 'attack'), 6);
          const c = pos();
          check(kind === 'hop' ? Math.abs(c.supportY - 0.61) < 0.01 && c.x < 5
            : Math.abs(55 - c.x - 24) < 0.15, '实际跳跃落点错误');
          return { cd, windup, y: c.supportY, x: c.x, next: state().decision.type };
        }
        if (kind === 'range' || kind === 'low' || kind === 'random') {
          let firstDash = null;
          if (kind === 'range') {
            check(initial.type === 'jump' && !state().canPlayerFire && !g.__ROAM_API.fire(), '百米开场或玩家射程错误');
            // 先真实消耗移动技能，进入冲撞锁向后横移躲开，随后保持在海猫百米射程内。
            const jumpStart = clock() + state().cooldowns.jump - 60;
            check(Math.abs(jumpStart)<0.05, '大跳起手时未设置冷却');
            await until(() => dash()?.phase === 'crouch', 8);
            firstDash = clock() - dash().t;
            await until(() => dash()?.phase === 'aim', 10);
            g.__ROAM_API.teleport(100, 3);
            await until(() => dash()?.phase === 'brake', 2);
            g.__ROAM_API.teleport(dash().x + 99.95, 0);
            check(hp() === 100 && Math.abs(clock()+state().cooldowns.dash-firstDash-30)<0.01
              && Math.abs(clock()+state().cooldowns.jump-jumpStart-60)<0.01, '长距离冲刺与大跳没有独立计时');
          }
          const equips = [], attacks = [], stages = [], health = [hp()];
          const uses = { dash: [], jump: [], hop: [] };
          // 百米场景在首轮冲刺刹车时开始采样，冷却从起手算。
          let lastId = kind === 'range' ? state().decision.actionId : -1, prev = null, throws = 0, discarded = false, lines = 0, carry = false;
          let lastWalks = 0, closed = 0, waves = 0, firedInMotion = 0, liftAt = null;
          let damage = 0, ranged = 0, lastRe = null, liftStarted = null;
          let zero = null, trackedSteps = 0, trackedDistance = 0;
          const errors = [];
          const startedAt = performance.now(), startClock = clock();
          while (true) {
            const s = state(), order = s.decision, a = g.__SQC_COMBAT?.active;
            check(performance.now()-startedAt < 360000, '仿真没有推进');
            if (re() && !re().finished && lastRe !== re().cause) {
              lastRe = re().cause;
              if (lastRe !== 'impact') errors.push(lastRe+'@'+s.clock.toFixed(2));
            }
            if (re()?.finished) lastRe = null;
            lines = Math.max(lines,s.pathSegments);
            if (s.pilot.walks > lastWalks) closed += s.pilot.walks - lastWalks;
            lastWalks = s.pilot.walks;
            if (s.discarded) discarded = true;
            if (order?.committed && order.actionId !== lastId) {
              lastId = order.actionId;
              if (uses[order.type]) {
                const times = uses[order.type];
                const cd = { dash:30, jump:60, hop:5 }[order.type];
                if (times.length) check(s.clock-times.at(-1) >= cd-0.1,'重复释放过早 '+JSON.stringify(uses));
                times.push(+s.clock.toFixed(2));
              }
              if (order.type === 'equip') {
                equips.push(order.action.weapon);
                stages.push([]);
              }
            }
            if (s.summonPhase) {
              check(!a && s.weapon === 'none', '未取完就攻击或声明已持物');
              const seq = stages.at(-1);
              if (seq.at(-1) !== s.summonPhase) seq.push(s.summonPhase);
              if (['brace','crouch'].includes(s.summonPhase)) check(!g.__SQC_HELD_PROP?.visible,'蹲下前武器已显形');
            }
            if (!a && s.weapon === 'knife' && order?.type === 'walk') carry = true;
            if (a && prev !== a.kind) {
              attacks.push(a.kind);
              if (a.kind === 'swordWave' || a.kind === 'bombThrow') {
                const prop = a.kind === 'swordWave' ? 'knife' : 'bomb';
                check(s.weapon === prop && g.__SQC_HELD_PROP?.visible && g.__SQC_HELD_PROP?.load > 0, '出招前未持物');
                check(g.__SQC_SUMMON_STATE?.finished && g.__SQC_SUMMON_STATE.kind === prop,'未实际取物');
                if (a.kind === 'swordWave') {
                  waves++;
                  if (order?.type === 'walk') firedInMotion++;
                } else throws++;
              }
            }
            prev = a?.kind;
            if (a?.kind === 'bombThrow' && a.released) check(s.weapon === 'none' && !g.__SQC_HELD_PROP,'投出后仍持有炸弹');
            if (s.playerHp === 0) {
              check(s.playerVisible && (re() && !re().finished || s.snapshot.target && s.snapshot.predicted),
                '血量归零导致玩家或目标位置消失');
              if (!zero && s.weapon==='knife' && order?.type==='walk') zero={x:s.target.x,z:s.target.z,closed};
              if (zero) {
                trackedSteps=Math.max(trackedSteps,closed-zero.closed);
                trackedDistance=Math.max(trackedDistance, Math.hypot(s.target.x-zero.x,s.target.z-zero.z));
              }
            } else zero=null;
            if (s.playerHp !== health.at(-1)) {
              const loss = health.at(-1)-s.playerHp;
              if (loss > 0) {
                damage += loss;
                if (['剑气','炸弹'].some(k => g.__SQC_COMBAT.lastHit.includes(k))) ranged += loss;
              }
              health.push(s.playerHp);
            }
            if (kind === 'low' && pos().supportY > 0 && liftAt === null) {
              const c = pos(), edge = g.__TERRAIN_API.map.cell;
              check(c.supportY <= 0.6 && c.x > edge,'台阶抬升错误');
              liftStarted ??= s.clock;
              if (Math.abs(c.supportY-0.6)<0.001) {
                check(s.clock - liftStarted > 0.1, '台阶在一帧内瞬移');
                liftAt = c.x;
              }
            }
            if (kind === 'range' && health.includes(0) && equips.length >= 3) break;
            if (kind === 'low' && liftAt !== null) break;
            if (s.clock - startClock >= (kind === 'random' ? 65 : 42)) break;
            await raf();
          }
          check(!errors.length, '非预期重组 '+errors);
          check(lines > 2 && closed >= 5 && firedInMotion && carry,'未画出路线或未持剑走步');
          if (kind === 'random') {
            check(closed >= 40 && firedInMotion >= 4, '实战连续走步不足 '+JSON.stringify({closed, firedInMotion, attacks, uses}));
            check(trackedSteps>0 && trackedDistance>0.25, '玩家受击期间没有继续移动和闭步');
            check(waves >= 2 && throws > 0 && ranged > damage/2,'主要伤害来源异常 '+ranged+'/'+damage);
          } else if (kind === 'low') {
            check(!uses.jump.length && !uses.hop.length && !uses.dash.length, '低台阶滥用技能');
          }
          if (kind === 'low') check(liftAt !== null,'未走上台阶');
          if (kind === 'range') {
            check(!uses.jump.length && !uses.hop.length && uses.dash.every(t => t-firstDash >= 30-0.1),
              '百米追击过早重复释放 '+JSON.stringify({firstDash,uses,attacks,health,equips}));
            check(equips.slice(0,3).join() === 'knife,bomb,knife' && discarded,'持剑或换武器顺序错误');
            check(attacks.slice(0,4).join() === 'swordWave,swordWave,bombThrow,swordWave','攻击顺序错误 '+attacks);
            check(stages.slice(0,3).every(seq => seq.filter(x => x !== 'brace').join() === 'crouch,conjure,grab,rise,settle'), '取物阶段缺失 '+JSON.stringify(stages));
            check(health.slice(0,5).join() === '100,78,56,8,0','百米伤害未生效 '+health);
          }
          return { equips, attacks, health, closed, lines, firedInMotion, uses, liftAt, ranged, damage, trackedSteps, trackedDistance };
        }
        check(initial.type === 'dash' && !('to' in initial.action), '冲刺仍有规划落点');
        if (kind === 'reset') {
          await until(() => dash()?.t > 1, 2);
          g.__SQC_START_REASSEMBLE();
          await until(() => re()?.cause === 'manual' && !!g.__SQC_COMBAT, 1);
          check(!dash() && state().cooldowns.dash > 28 && hp() === 100, '手动重组残留或重置冷却');
          check(re().phase==='scatter', '未先飞散');
          const startYaw = re().yaw;
          g.__ROAM_API.teleport(0,-14);
          await until(()=>re().phase==='converge', 1);
          const turn = re().turn, yaw = re().yaw;
          check(Math.abs(turn)>1 && Math.abs(startYaw+turn-yaw)<1e-6 && Math.sin(yaw)>0.99, '汇聚没有按最新位置转身');
          await until(()=>state().decision?.committed, 2);
          check(state().decision.type==='equip' && !g.__SQC_JUMP_STATE && Math.sin(pos().yaw)>0.98
            && Math.abs(clock()+state().cooldowns.dash-30)<0.05, '重组后朝向或技能计时错误');
          return { remaining: state().cooldowns.dash, startYaw, turn, yaw };
        }
        await until(() => dash()?.t >= 0.35, 1);
        const t0 = dash().t, real = performance.now();
        await until(() => dash()?.phase === 'charge', 2);
        check(state().decision.actionId === initial.actionId && state().snapshot.replanCount >= 2, '刷新覆盖了当前冲刺');
        await until(() => dash()?.phase === 'approach', 1);
        const wall = (performance.now() - real) / 1000 + t0;
        check(wall >= 1.9 && Math.abs(dash().t - 2) < 0.09, '前摇快进');
        const windup = dash().t;
        const xPlayer = kind === 'farDash' ? 22 : 5;
        let overhead = Infinity, peak = 0, bank = 0, showStart = null;
        await until(() => {
          const m = dash();
          check(!!m && !m.attacking && hp()===100 && !re(), '飞越阶段提前撞击');
          const d = Math.hypot(m.x-xPlayer,m.z);
          if (d<overhead) {
            overhead = d;
            if (d<0.25) check(m.hover>3.9 && pos().clearance>4, '没有实际从头顶飞过');
          }
          peak=Math.max(peak,m.hover);
          bank=Math.max(bank, Math.abs(m.roll));
          if (m.stage==='show') showStart??=clock();
          return m.phase==='aim';
        }, 6);
        const offsetX=dash().x-xPlayer, offsetZ=dash().z;
        const stop = Math.hypot(offsetX,offsetZ);
        const facing = state().target.facing;
        check(overhead<0.26 && peak>4 && bank>0.02, '未飞越头顶或缺少弧度 '+JSON.stringify({overhead,peak,bank}));
        check(Math.abs(stop-4)<0.07 && (offsetX*Math.sin(facing)+offsetZ*Math.cos(facing))/stop>0.99, '未停在玩家视野正前方');
        check(dash().visibleTime>=0.349 && showStart!==null && clock()-showStart>=0.27 && dash().warning.locked, '未给足可视预警');
        const lockTime = clock()-dash().phaseT;
        if (kind === 'dodge') {
          g.__ROAM_API.teleport(5, 3);
          await until(() => state().decision?.type !== 'dash', 3);
          check(hp() === 100 && !re() && Math.abs(pos().z) < 0.15, '锁定后仍追踪或误命中');
          return { stop, wall, windup, hp: hp() };
        }
        await until(()=>dash()?.phase==='strike', 1);
        check(clock()-lockTime >= 0.645 && hp()===100 && !re(), '锁定后没有足够反应时间');
        await until(() => re()?.cause === 'impact', 1);
        const x = re().targetX;
        const impact = Math.hypot(xPlayer-x,re().targetZ);
        check(impact<0.7 && impact>0.4 && hp()===68, '撞击位置或伤害错误');
        g.__ROAM_API.teleport(x+14, 0);
        await until(() => state().decision?.type === 'equip', 3);
        check(Math.abs(clock()+state().cooldowns.dash-30)<0.05 && hp() === 68, '重组重置血量或冷却');
        return { stop, wall, windup, overhead, peak, bank, offsetX, offsetZ, impact, hp: hp(), cooldowns: state().cooldowns };
      }, kind);
      if (errors.length) throw Error(errors.join('\n'));
      console.log('PASS', kind, JSON.stringify(report));
    } catch (e) {
      console.error('FAIL', kind, e.message, errors.join('\n'));
      process.exitCode = 1;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  server?.httpServer.close();
}
