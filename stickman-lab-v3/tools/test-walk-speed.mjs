// node tools/test-walk-speed.mjs [组数=100] [首个种子=1001] [每组步数=10]
// 整组只发一次持续行走命令。计时从首个抬脚到最后一次接重，不在中间重组或挑选路线。
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';
import { buildProbe } from './_bundle.mjs';

const [groups = 100, seed = 1001, steps = 10] = process.argv.slice(2).map(Number);
if (![groups, seed, steps, seed + groups].every(Number.isSafeInteger) || groups < 1 || steps < 1) {
  throw Error('需要正整数的组数和步数，种子为整数');
}
const probe = await buildProbe('_probe-walk-path.ts', 'test-walk-speed');
const run = promisify(execFile);
const reports = [];
let next = 0;
async function replay() {
  while (next < groups) {
    const id = seed + next++;
    const args = [probe, 'pace' + steps, String(id)];
    const child = await run(process.execPath, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
      .catch(error => error);
    let sample;
    try {
      const report = JSON.parse(child.stdout.trim().split('\n').at(-1));
      sample = report.results[0];
      if (report.seed !== id || sample.count !== steps || report.passed !== !sample.fault
        || (report.passed && (child instanceof Error || sample.closed !== steps || !(sample.seconds > 0 && sample.cadence > 0 && sample.stepLength > 0)))) {
        throw Error('回放结果不完整');
      }
    } catch (error) {
      console.error('种子', id, child.stderr || child.message || error.message);
      sample = { closed: 0, fault: 'error' };
    }
    reports.push(sample);
    if (sample.fault) {
      console.error('FAIL', id, sample.fault, '已闭合', sample.closed, sample.turns ?? '', sample.gate?.reasons ?? []);
    } else {
      console.log('PASS', id, sample.turns, sample.cadence.toFixed(1), '步/分', (100 * sample.stepLength).toFixed(1), 'cm/步');
    }
  }
}
await Promise.all(Array.from({ length: Math.min(6, groups, availableParallelism()) }, replay));
const good = reports.filter(s => !s.fault);
const sum = key => good.reduce((n, s) => n + s[key], 0);
const seconds = sum('seconds'), total = sum('closed'), travel = sum('travel');
const cadence = seconds > 0 ? 60 * total / seconds : 0;
const stepLength = total ? travel / total : 0;
const speed = seconds > 0 ? travel / seconds : 0;
const swing = total ? sum('swingSeconds') / total : 0;
const load = total ? seconds / total - swing : 0;
const falls = reports.filter(s => s.fault === 'fall').length;
const missed = groups - good.length;
const percent = n => (n * 100 / groups).toFixed(2) + '%';
const routes = new Set(reports.map(s => s.turns).filter(Boolean));
console.log(`种子 ${seed}–${seed + groups - 1}，每组 ${steps} 步，共 ${routes.size} 种转向序列`);
console.log(`完成 ${good.length}/${groups}，跌倒 ${falls} 组（${percent(falls)}），含卡住等未完成 ${missed} 组（${percent(missed)}）`);
console.log(`完成组共 ${total} 步，用时 ${seconds.toFixed(2)} s，步频 ${cadence.toFixed(2)} 步/分，净步距 ${(100 * stepLength).toFixed(2)} cm/步`);
console.log(`每步平均摆腿至触地确认 ${swing.toFixed(3)} s，接重 ${load.toFixed(3)} s`);
console.log(`净前进 ${travel.toFixed(2)} m，速度 ${speed.toFixed(4)} m/s，含准备平均 ${(sum('withPrep') / (good.length || 1)).toFixed(4)} m/s`);
// 严格小于 5%。计数、交接或力限幅出错始终算测试失败。
const broken = reports.some(s => s.fault && !['fall', 'stuck', 'incomplete'].includes(s.fault));
// 快步回归的工程目标。防止靠放大步距或原地踏步过关。
const rapid = cadence >= 90 && stepLength >= .08 && stepLength <= .16;
if (!rapid) console.error('未达到快步基线（至少 90 步/分，净步距 8–16 cm）');
if (broken || missed * 20 >= groups || !rapid) process.exitCode = 1;
