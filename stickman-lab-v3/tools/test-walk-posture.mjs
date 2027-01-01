// node tools/test-walk-posture.mjs
// 与文档共用四条路线和相同的稳态窗口。下限/上限只用于识别肉眼可见的动作退化。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildProbe } from './_bundle.mjs';

const probe = await buildProbe('_probe-walk-path.ts', 'test-walk-posture');
const run = promisify(execFile);
const cases = ['s24 1 none web', '-24 1 none web', '24 1 none web', 'pace22 42'];
const reports = [];
for (const args of cases) {
  const { stdout } = await run(process.execPath, [probe, ...args.split(' ')], {
    windowsHide: true, env: { ...process.env, WALK_POSTURE: '1' }, maxBuffer: 8 * 1024 * 1024,
  });
  const result = JSON.parse(stdout.trim().split('\n').at(-1));
  const p = result.results[0].posture;
  const checks = {
    '闭合与姿势采样': result.passed && p?.steps === 20 && p.motionSteps === 20 && p.comPushAccel > 0 && p.comBrakeAccel > 0,
    '小步快走': p?.cadence >= 90 && p.netCm >= 8 && p.netCm <= 16 && p.flightPct === 0,
    '触地前收力': p?.preContactDropPct > 70 && p.peakToContactMs >= 70 && p.approachSpeed < .35,
    '制动与回抽': p?.brakeAccel < 26 && p.pullbackCm < 1 && p.reverseSpeed < .25,
    '承重屈膝': p?.kneeLoaded > 7 && p.kneeLoaded < 21 && p.kneeLoaded > p.kneeAtTouch,
    '对侧摆臂': p?.armRangeCm > 8 && p.armLeadCm > 0,
  };
  const failed = Object.keys(checks).filter(k => !checks[k]);
  if (failed.length) process.exitCode = 1;
  console.log(failed.length ? 'FAIL' : 'PASS', args, failed.join('、'));
  reports.push({ route: args.split(' ')[0], ...p });
}
console.table(reports, ['route', 'cadence', 'netCm', 'speed', 'kneeAtTouch', 'kneeLoaded', 'armRangeCm', 'armLeadCm', 'doublePct']);
console.table(reports, ['route', 'ankleStepCm', 'strideCm', 'widthCm', 'hipRange', 'kneeRange', 'rollRange', 'pitchRange', 'turnRadiusM', 'leanDeg']);
console.table(reports, ['route', 'approachSpeed', 'preContactDropPct', 'peakToContactMs', 'pullbackCm', 'reverseSpeed']);
console.table(reports, ['route', 'swingPeak', 'pushAccel', 'brakeAccel', 'comPushAccel', 'comBrakeAccel']);
