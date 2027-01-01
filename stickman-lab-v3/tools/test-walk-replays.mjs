// node tools/test-walk-replays.mjs [--all]
// 每条路线用独立物理世界和随机序列。判据统一由 _probe-walk-path 执行。
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';
import { buildProbe } from './_bundle.mjs';

if (process.argv.slice(2).some(arg => arg !== '--all')) throw Error('用法 node tools/test-walk-replays.mjs [--all]');
const cases = [
  'random+random 440 none web', // 频繁换向，第 20 步反复打滑
  's4+-4+s4+4', '5,-5 3009', '-4+4 1 unloaded web', '2+invalid',
];
if (process.argv.includes('--all')) {
  cases.push(
    'random+random+random+random 42 none web',
    ...[3009, 1, 31].map(seed => `random+random+random ${seed} none web`),
    ...[42, 3009, 77, 2, 47, 15, 99].map(seed => `random+random ${seed} none web`),
    'random 196 none web', 'random 453 none web', // 连续左转、连续右转
    '-4+4+-4+4 1 none web', Array(8).fill('-1+1').join('+'), 's16',
    ...['immediate', 'prep', 'swing', 'double', '3'].map(at => `-4+4 1 ${at} web`),
    '4+-4 1 unloaded web', 's16 1 unloaded web', 'invalid', '-3+invalid',
    '-6,6', '6,-6', '-5,5', '-3,3', '-4,4', '4,-4',
  );
}

const probe = await buildProbe('_probe-walk-path.ts', 'test-walk-replays');
const run = promisify(execFile);
let next = 0, passed = 0;
async function replay() {
  while (next < cases.length) {
    const args = cases[next++].split(' ');
    const label = `种子 ${args[1] ?? 1}  ${args[0]} ${args[2] ?? ''}`.trim();
    const child = await run(process.execPath, [probe, ...args], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
      .catch(error => error);
    let report;
    try {
      report = JSON.parse(child.stdout.trim().split('\n').at(-1));
    } catch {
      console.error('FAIL', label, child.stderr || child.message || '缺少回放数据');
      continue;
    }
    const steps = report.results.map(r => r.closed).join(' → ');
    const last = report.results.at(-1);
    if (child instanceof Error || !report.passed) {
      console.error('FAIL', label, '闭合', steps, '步', last?.fault || child.message);
      console.error('复测', 'node tools/run.mjs _probe-walk-path', ...args);
    } else {
      passed++;
      const metrics = report.stop || report.results.length > 1 ? ''
        : last.result.status === 'failed' ? last.result.reason
        : `步频 ${last.cadence.toFixed(1)} 步/分  前进 ${last.speed.toFixed(4)} m/s  最小支撑余量 ${(last.minMargin * 1000).toFixed(1)} mm`;
      console.log('PASS', label, '闭合', steps, '步', metrics);
    }
  }
}
await Promise.all(Array.from({ length: Math.min(3, availableParallelism()) }, replay));
console.log(`回放通过 ${passed}/${cases.length}`);
if (passed !== cases.length) process.exitCode = 1;
