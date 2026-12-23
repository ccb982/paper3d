import { initRapierWasm } from './core/rapierWasm';
import { World, DEFAULT_WORLD_OPTIONS } from './core/world';
import { ControlModule } from './core/control';
import { WEB_DEFAULTS } from './core/webDefaults';
import { Viewer } from './render/viewer';
import { supportClean } from './core/servo/supportClean';
import { worldAngles } from './core/singleLegServo/singleLegFootPath';

type Side = 'l' | 'r';
type AnyRecord = Record<string, any>;

const params = new URLSearchParams(location.search);
const env: Record<string, string> = { ...WEB_DEFAULTS };
const probeKeys = new Set(['side', 'seed', 'entry', 'limit', 'target', 'maxSteps', 'stage2', 'autorun', 'speed']);
for (const [k, v] of params) if (!probeKeys.has(k)) env[k] = v;
if (env.V3_AR_MODE === undefined) env.V3_AR_MODE = 'assist';
(globalThis as unknown as { __ENV: Record<string, string> }).__ENV = env;
(globalThis as unknown as { process?: { env: Record<string, string> } }).process ??= { env };
(globalThis as any).__PRED_OFF_RT = true;

const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error('missing #' + id);
  return e as T;
};
const sideEl = $<HTMLSelectElement>('side');
const seedEl = $<HTMLInputElement>('seed');
const entryEl = $<HTMLInputElement>('entry');
const limitEl = $<HTMLInputElement>('limit');
const targetEl = $<HTMLInputElement>('target');
const maxStepsEl = $<HTMLInputElement>('maxSteps');
const stage2El = $<HTMLInputElement>('stage2');
const speedEl = $<HTMLSelectElement>('speed');
const autorunEl = $<HTMLInputElement>('autorun');
const startBtn = $<HTMLButtonElement>('start');
const reloadBtn = $<HTMLButtonElement>('reload');
const downloadBtn = $<HTMLButtonElement>('download');
const copyBtn = $<HTMLButtonElement>('copy');
const copyAllBtn = $<HTMLButtonElement>('copyAll');
const summaryEl = $<HTMLPreElement>('summary-text');
const eventsEl = $<HTMLDivElement>('events');
const statusEl = $<HTMLDivElement>('status');

const readCfg = () => {
  const side: Side = (params.get('side') ?? sideEl.value) === 'l' ? 'l' : 'r';
  const seed = Math.trunc(Number(params.get('seed') ?? seedEl.value ?? 3009) || 3009);
  const entry = Math.max(0, Number(params.get('entry') ?? entryEl.value ?? 1.0) || 0);
  const limit = Math.max(entry + 1, Number(params.get('limit') ?? limitEl.value ?? 30) || 30);
  const targetSpeed = Math.max(0, Number(params.get('target') ?? targetEl.value ?? 0.20) || 0.20);
  const maxSteps = Math.max(0, Math.trunc(Number(params.get('maxSteps') ?? maxStepsEl.value ?? 20) || 0));
  const stage2 = params.get('stage2') !== null ? params.get('stage2') === '1' : stage2El.checked;
  const speed = Math.max(0.25, Math.min(8, Number(params.get('speed') ?? speedEl.value ?? 2) || 1));
  const autorun = params.get('autorun') !== null ? params.get('autorun') !== '0' : autorunEl.checked;
  return { side, seed, entry, limit, targetSpeed, maxSteps, stage2, speed, autorun };
};
const cfg = readCfg();
sideEl.value = cfg.side; seedEl.value = String(cfg.seed); entryEl.value = String(cfg.entry);
limitEl.value = String(cfg.limit); targetEl.value = String(cfg.targetSpeed);
maxStepsEl.value = String(cfg.maxSteps); stage2El.checked = cfg.stage2;
speedEl.value = String(cfg.speed); autorunEl.checked = cfg.autorun;

let rng = (cfg.seed * 100 + 1) >>> 0;
Math.random = () => {
  rng = (rng + 0x6d2b79f5) >>> 0;
  let t = Math.imul(rng ^ (rng >>> 15), 1 | rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const round = (v: unknown, d = 4): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? +n.toFixed(d) : null;
};
const deg = (rad: unknown, d = 2): number | null => round((Number(rad) || 0) * 180 / Math.PI, d);

let sim: World;
let control: ControlModule;
let viewer: Viewer;
let started = false;
let done = false;
let armed = cfg.autorun;
let walkStartT: number | null = null;
let firstHoldT: number | null = null;
let takeoverT: number | null = null;
let fallT: number | null = null;
let fallen = false;
let maxCompleted = 0;
let prevHold = false;
let prevStand = false;
let physicsStep = 0;
let startedAtReal = 0;
let lastStatusPaint = 0;
let fullData: AnyRecord | null = null;
const frames: AnyRecord[] = [];
const events: AnyRecord[] = [];
const confirmTimes: Record<number, number> = {};

const pushEvent = (type: string, extra: AnyRecord = {}): void => {
  events.push({ type, t: round(sim?.clock ?? 0, 3), ...extra });
};

const footFrame = (f: AnyRecord | undefined, weight: number): AnyRecord | null => {
  if (!f) return null;
  const sensor = f.sensor ?? {};
  const parts = sensor.parts ?? null;
  return {
    contact: !!f.contact,
    state: f.state ?? null,
    fz: round(f.fz, 2),
    fzBW: round(Number(f.fz || 0) / weight, 3),
    x: round(f.footX, 4), y: round(f.footY, 4), z: round(f.footZ, 4),
    tiltDeg: deg(f.footTilt, 2),
    slip: round(f.slipSpeed, 3),
    grip: f.gripLevel ?? null,
    gripReason: f.gripReason ?? null,
    copValid: !!f.copValid,
    copX: round(f.copX, 4), copZ: round(f.copZ, 4),
    copMarginNorm: round(f.copMarginNorm, 3),
    supportMinX: round(f.supportMinX, 4), supportMaxX: round(f.supportMaxX, 4),
    supportMinZ: round(f.supportMinZ, 4), supportMaxZ: round(f.supportMaxZ, 4),
    supportArea: round(f.supportPolygonArea, 5),
    supportPolygon: (f.supportPolygon ?? []).map((p: AnyRecord) => [round(p.x, 4), round(p.z, 4)]),
    contactArea: round(f.contactArea, 4),
    contactCount: sensor.contactCount ?? null,
    contactPatch: (f.contactPatch ?? []).slice(0, 16).map((p: AnyRecord) => [round(p.x, 4), round(p.y, 4), round(p.z, 4), round(p.fn, 2)]),
    soleNormal: Array.isArray(f.soleNormalWorld) ? f.soleNormalWorld.map((v: number) => round(v, 3)) : null,
    worldRollDeg: deg(f.footWorldRoll, 2), worldPitchDeg: deg(f.footWorldPitch, 2),
    footRollErrorDeg: deg(f.footRollError, 2), footPitchErrorDeg: deg(f.footPitchError, 2),
    relRollDeg: deg(f.footRelRoll, 2), relPitchDeg: deg(f.footRelPitch, 2),
    footAngVel: Array.isArray(f.footAngularVelocity) ? f.footAngularVelocity.map((v: number) => round(v, 2)) : null,
    partFz: parts ? { foot: round(parts.foot, 2), arch: round(parts.arch, 2), mfoot: round(parts.mfoot, 2) } : null,
  };
};

const jointAxis = (name: string, ax: number): AnyRecord | null => {
  const b = sim.body;
  const di = b.dofByName(name, ax);
  if (di < 0) return null;
  const d = b.dofs[di]!;
  const led = (sim.executor.ledger[di] ?? {}) as { applied?: number; cmd?: number };
  return { q: round(d.angle, 4), qd: round(d.vel, 3), tau: round(led.applied, 2), cmd: round(led.cmd, 2) };
};
const legFrames = (side: Side): AnyRecord => ({
  hip: [0, 1, 2].map((ax) => jointAxis('hip_' + side, ax)),
  knee: [0, 1, 2].map((ax) => jointAxis('knee_' + side, ax)),
  foot: [0, 1, 2].map((ax) => jointAxis('foot_' + side, ax)),
});

const sampleFrame = (): AnyRecord => {
  const g = globalThis as any;
  const st0 = g.__SQC_STAGE0 ?? null;
  const sls = g.__SQC_SLS_STATE ?? null;
  const fw = g.__SQC_FAST_WALK ?? null;
  const stand = g.__SQC_STAND_V2 ?? null;
  const weight = sim.sk.massTotal * 9.81;
  const com = control.sensors.com;
  const comV = control.sensors.comVel;
  const body = sim.body;
  const pi = body.indexByKey.get('torso') ?? 0;
  const pelvis = body.bodies[pi]!;
  const p = pelvis.translation();
  const ang = worldAngles(pelvis.rotation());
  const pw = pelvis.angvel();
  const lowerId = String((control as unknown as { lowerCommand?: { id?: string } }).lowerCommand?.id ?? '');
  const feetRaw = st0?.feet ?? [];
  return {
    t: round(sim.clock, 4),
    n: physicsStep,
    cmd: lowerId,
    walkActive: !!control.walkActive,
    singleActive: !!control.singleLegActive,
    phase: sls?.phase ?? null,
    mode: fw?.mode ?? null,
    swingU: round(fw?.swingU, 3),
    completed: Math.max(Number(sls?.completedSteps ?? 0), Number(fw?.completed ?? 0)),
    stance: fw?.stance ?? sls?.stanceSide ?? null,
    swing: fw?.swing ?? sls?.swingSide ?? null,
    support: sls?.support ?? null,
    result: sls?.result ?? null,
    legal: sls?.legal ?? null,
    com: [round(com[0], 4), round(com[1], 4), round(com[2], 4)],
    comV: [round(comV[0], 4), round(comV[1], 4), round(comV[2], 4)],
    torsoAngDeg: [deg(ang[0]), deg(ang[1]), deg(ang[2])],
    torsoAngVel: [round(pw.x, 2), round(pw.y, 2), round(pw.z, 2)],
    torsoPos: [round(p.x, 4), round(p.y, 4), round(p.z, 4)],
    torsoTilt: [round(control.sensors.torsoTilt[0], 4), round(control.sensors.torsoTilt[1], 4)],
    feet: { l: footFrame(feetRaw[0], weight), r: footFrame(feetRaw[1], weight) },
    legs: { l: legFrames('l'), r: legFrames('r') },
    sls: sls ? {
      phase: sls.phase ?? null, active: sls.active ?? null, completedSteps: sls.completedSteps ?? null,
      stanceSide: sls.stanceSide ?? null, swingSide: sls.swingSide ?? null,
      support: sls.support ?? null, result: sls.result ?? null, swingContact: sls.swingContact ?? null,
      swingY: round(sls.swingY, 4), swingTilt: deg(sls.swingTilt), stanceLoad: round(sls.stanceLoad, 3),
      swingLoad: round(sls.swingLoad, 3), singleBlend: round(sls.singleBlend, 3),
      swingSupportShare: round(sls.swingSupportShare, 3),
      target: sls.target ?? null, swingTarget: sls.swingTarget ?? null,
      landingError: round(sls.landingError, 3), copRequested: sls.copRequested ?? null,
      stepWidth: round(sls.stepWidth, 4), frontFootSide: sls.frontFootSide ?? null,
    } : null,
    fast: fw ? {
      mode: fw.mode ?? null, phase: fw.phase ?? null, stance: fw.stance ?? null, swing: fw.swing ?? null,
      completed: fw.completed ?? null, frontSide: fw.frontSide ?? null,
      pDes: fw.pDes ?? null, cop: fw.cop ?? null, swingTarget: fw.swingTarget ?? null,
      landingError: fw.landingError ?? null, stanceReach: fw.stanceReach ?? null, swingReach: fw.swingReach ?? null,
      swingU: round(fw.swingU, 3), latDes: fw.latDes ?? null, gate: fw.gate ?? null,
      height: fw.height ?? null, stage2: fw.stage2 ?? null,
      stepMarker: fw.stepMarker ?? null,
    } : null,
    stepMarker: (fw as AnyRecord | null)?.stepMarker ?? (g.__SQC_WALK_STEP_MARKERS ?? null),
    standV2: stand ? { t: stand.t ?? null, support: stand.support ?? null, elapsed: stand.elapsed ?? null, legs: stand.legs ?? null } : null,
    handoff: g.__SQC_STAND_HANDOFF_SNAPSHOT ?? null,
  };
};

const finishRun = (why: string): void => {
  if (done) return;
  done = true;
  fullData = buildExport(why);
  (globalThis as any).__WALK_PROBE_LAST = fullData;
  renderResult();
};

const buildExport = (why: string): AnyRecord => {
  const finalCount = maxCompleted;
  const lastIds: number[] = [];
  for (let k = Math.max(1, finalCount - 4); k <= finalCount; k++) lastIds.push(k);
  const firstId = lastIds[0] ?? 1;
  const prevId = firstId - 1;
  const startAnchor = prevId >= 1 && confirmTimes[prevId] !== undefined
    ? confirmTimes[prevId]! : (confirmTimes[firstId] ?? cfg.entry);
  const startT = Math.max(0, startAnchor - 0.05);
  const selected = frames.filter((f) => Number(f.t) >= startT - 1e-9);
  const takeoverFrames = takeoverT !== null ? selected.filter((f) => Number(f.t) >= takeoverT! - 1e-9) : [];
  const base = takeoverFrames[0] ?? null;
  let standDrift = 0;
  let minComYStand = Infinity;
  for (const f of takeoverFrames) {
    const c = f.com as number[]; const b = base?.com as number[] | null;
    if (c && b) standDrift = Math.max(standDrift, Math.hypot(c[0] - b[0], c[2] - b[2]));
    if (c) minComYStand = Math.min(minComYStand, c[1]!);
  }
  const last = selected[selected.length - 1] ?? null;
  const lastGripLost = takeoverT !== null ? selected.find((f) => Number(f.t) >= takeoverT! && (f.feet?.l?.grip === 'lost' || f.feet?.r?.grip === 'lost')) ?? null : null;
  const lastContactLost = takeoverT !== null ? selected.find((f) => Number(f.t) >= takeoverT! && (!f.feet?.l?.contact || !f.feet?.r?.contact)) ?? null : null;
  const firstAnkleRoll = takeoverT !== null ? selected.find((f) => Number(f.t) >= takeoverT! && (
    Math.abs(Number(f.feet?.l?.footRollErrorDeg ?? 0)) > 8 ||
    Math.abs(Number(f.feet?.r?.footRollErrorDeg ?? 0)) > 8 ||
    Math.abs(Number(f.feet?.l?.tiltDeg ?? 0)) > 10 ||
    Math.abs(Number(f.feet?.r?.tiltDeg ?? 0)) > 10
  )) ?? null : null;
  return {
    format: 'walk-probe-v1',
    generatedAt: new Date().toISOString(),
    finishReason: why,
    config: {
      side: cfg.side, seed: cfg.seed, entry: cfg.entry, limit: cfg.limit,
      targetSpeed: cfg.targetSpeed, maxSteps: cfg.maxSteps, stage2: cfg.stage2,
      physicsHz: round(1 / sim.dt, 3),
      durationRecordedS: selected.length ? round(Number(last?.t ?? 0) - Number(selected[0]?.t ?? 0), 3) : 0,
    },
    summary: {
      finalCompletedSteps: finalCount,
      lastFiveSteps: lastIds,
      confirmTimes: Object.fromEntries(lastIds.filter((k) => confirmTimes[k] !== undefined).map((k) => [k, round(confirmTimes[k], 3)])),
      walkStartT: round(walkStartT, 3), holdStartT: round(firstHoldT, 3), standTakeoverT: round(takeoverT, 3),
      fallen, fallT: round(fallT, 3),
      standDriftM: round(standDrift, 4),
      minComYAfterTakeover: Number.isFinite(minComYStand) ? round(minComYStand, 4) : null,
      finalCom: last?.com ?? null, finalCommand: last?.cmd ?? null, finalMode: last?.mode ?? null, finalPhase: last?.phase ?? null,
      firstGripLostAfterTakeoverT: lastGripLost ? round(lastGripLost.t, 3) : null,
      firstContactLostAfterTakeoverT: lastContactLost ? round(lastContactLost.t, 3) : null,
      firstAnkleRollAfterTakeoverT: firstAnkleRoll ? round(firstAnkleRoll.t, 3) : null,
      notes: {
        frames: '每物理步 1 帧（480Hz），截取最后5步起点前50ms至结束/跌倒后0.9s',
        keys: 'feet.l/r=Stage0足底观测；legs=hip/knee/foot三轴 q/qd/applied/cmd；fast/sls=行走命令与Stage2；standV2=站立接管后',
        sign: '角度字段为度；其余为国际单位或原始执行器单位',
      },
    },
    events,
    frames: selected,
  };
};

const renderResult = (): void => {
  if (!fullData) return;
  const s = fullData.summary;
  summaryEl.textContent = [
    `结果: ${fullData.finishReason}`,
    `起步=${fullData.config.side}  种子=${fullData.config.seed}  步数=${s.finalCompletedSteps}/${fullData.config.maxSteps}`,
    `最后5步=${s.lastFiveSteps.join(',') || '-'}  确认=${JSON.stringify(s.confirmTimes)}`,
    `hold=${s.holdStartT ?? '-'}s  站立接管=${s.standTakeoverT ?? '-'}s`,
    `跌倒=${s.fallen ? '是 @ ' + s.fallT + 's' : '否'}  接管后最小COM-Y=${s.minComYAfterTakeover ?? '-'}`,
    `接管后漂移=${s.standDriftM ?? '-'}m  末态cmd=${s.finalCommand ?? '-'} phase=${s.finalPhase ?? '-'}`,
    `首次失抓=${s.firstGripLostAfterTakeoverT ?? '-'}s  首次脱接触=${s.firstContactLostAfterTakeoverT ?? '-'}s  首次踝歪=${s.firstAnkleRollAfterTakeoverT ?? '-'}s`,
    `输出帧=${fullData.frames.length}（480Hz）`,
  ].join('\n');
  eventsEl.textContent = events.slice(-24).map((e) => `${e.t}s ${e.type}${e.step ? ' step=' + e.step : ''}${e.why ? ' ' + e.why : ''}`).join('\n');
  downloadBtn.disabled = false; copyBtn.disabled = false; copyAllBtn.disabled = false;
};

const stepPhysics = (): void => {
  const g = globalThis as any;
  const stepCtx = { sensors: control.sensors, bal: control.warner, body: sim.body, world: sim };
  if (g.__SQC_STAND_V2_ACTIVE !== 1) {
    supportClean(stepCtx, 'r');
    supportClean(stepCtx, 'l');
  }
  sim.advance(1);
  physicsStep++;

  const sls = g.__SQC_SLS_STATE ?? null;
  const fw = g.__SQC_FAST_WALK ?? null;
  const lowerId = String((control as unknown as { lowerCommand?: { id?: string } }).lowerCommand?.id ?? '');
  const now = sim.clock;

  if (armed && !started && now >= cfg.entry) {
    control.actions.abort();
    control.actions.idleEnabled = false;
    const ok = control.startWalk(cfg.side, true, {
      targetSpeed: cfg.targetSpeed, stage2: cfg.stage2, app: true, maxSteps: cfg.maxSteps,
    });
    if (!ok) {
      statusEl.textContent = 'startWalk 被拒绝：检查控制器状态后重载。';
      armed = false; done = true;
      return;
    }
    armed = false; started = true; walkStartT = now; startedAtReal = performance.now();
    pushEvent('walk-start', { side: cfg.side, targetSpeed: cfg.targetSpeed, maxSteps: cfg.maxSteps, stage2: cfg.stage2 });
  }
  if (!started || done) return;

  const fr = sampleFrame();
  frames.push(fr);
  if (frames.length > 60000) frames.shift();

  const completedNow = Number(fr.completed) || 0;
  if (completedNow > maxCompleted) {
    maxCompleted = completedNow;
    confirmTimes[maxCompleted] = now;
    pushEvent('step-confirm', {
      step: maxCompleted, mode: fr.mode, stance: fr.stance, swing: fr.swing, com: fr.com,
      feet: {
        l: fr.feet.l ? { contact: fr.feet.l.contact, fzBW: fr.feet.l.fzBW, x: fr.feet.l.x, z: fr.feet.l.z, tilt: fr.feet.l.tiltDeg, slip: fr.feet.l.slip } : null,
        r: fr.feet.r ? { contact: fr.feet.r.contact, fzBW: fr.feet.r.fzBW, x: fr.feet.r.x, z: fr.feet.r.z, tilt: fr.feet.r.tiltDeg, slip: fr.feet.r.slip } : null,
      },
    });
  }

  const isHold = sls?.phase === 'hold' || fw?.mode === 'hold';
  if (isHold && !prevHold) { firstHoldT = now; pushEvent('hold-start', { completed: maxCompleted, com: fr.com }); }
  prevHold = isHold;

  const isStand = lowerId === 'stand';
  if (isStand && !prevStand) {
    if (maxCompleted > 0) {
      takeoverT = now;
      pushEvent('stand-takeover', { completed: maxCompleted, com: fr.com, snapshot: g.__SQC_STAND_HANDOFF_SNAPSHOT ?? null });
    }
  }
  prevStand = isStand;

  const comY = Number(fr.com?.[1] ?? 1);
  const bothContact = !!fr.feet.l?.contact && !!fr.feet.r?.contact;
  if (!fallen && started && takeoverT !== null && now > takeoverT + 0.2) {
    if (comY < 0.62 || (!bothContact && comY < 0.85)) {
      fallen = true; fallT = now;
      pushEvent('fall', {
        com: fr.com, comY: round(comY, 3), command: lowerId, completed: maxCompleted,
        why: comY < 0.62 ? 'comY<0.62' : 'both-feet-no-contact-and-comY<0.85',
        feet: { l: fr.feet.l, r: fr.feet.r },
      });
    }
  }
  if (!fallen && started && now > cfg.entry + 0.5 && comY < 0.52) {
    fallen = true; fallT = now;
    pushEvent('fall-before-stand', { com: fr.com, comY: round(comY, 3), completed: maxCompleted, mode: fr.mode });
  }

  const stopByLimit = now >= cfg.limit;
  const stopByFall = fallT !== null && now >= fallT + 0.9;
  if (stopByLimit || stopByFall) finishRun(stopByFall ? 'fall-recorded' : 'limit-reached');
};

const download = (): void => {
  if (!fullData) return;
  const blob = new Blob([JSON.stringify(fullData)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `walk-probe-${fullData.config.side}-seed${fullData.config.seed}-t${Date.now()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
};

const copyText = async (text: string, label: string): Promise<void> => {
  try {
    await navigator.clipboard.writeText(text);
    statusEl.textContent = `已复制${label}（${text.length} 字符）`;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove();
    statusEl.textContent = ok ? `已复制${label}` : '复制失败，请用下载 JSON';
  }
};

const paintStatus = (now: number): void => {
  if (now - lastStatusPaint < 90) return;
  lastStatusPaint = now;
  const g = globalThis as any;
  const fw = g.__SQC_FAST_WALK ?? null;
  const sls = g.__SQC_SLS_STATE ?? null;
  const lower = String((control as unknown as { lowerCommand?: { id?: string } }).lowerCommand?.id ?? '');
  const realElapsed = started && startedAtReal ? ((performance.now() - startedAtReal) / 1000) : 0;
  statusEl.textContent = [
    `sim=${sim.clock.toFixed(2)}s  wall=${realElapsed.toFixed(1)}s  speed=${speedEl.value}×  frames=${frames.length}`,
    `state: ${!started ? (armed ? '等待 entry=' + cfg.entry + 's' : '待开始') : done ? '录制完成' : '录制中'}  command=${lower}  walkActive=${control.walkActive}`,
    `walk: mode=${fw?.mode ?? '-'} phase=${sls?.phase ?? '-'} steps=${maxCompleted}/${cfg.maxSteps} stance=${fw?.stance ?? '-'} swing=${fw?.swing ?? '-'}`,
    `events: ${events.slice(-3).map((e) => e.type + (e.step ? '#' + e.step : '')).join(' | ') || '-'}`,
  ].join('\n');
};

const run = async (): Promise<void> => {
  statusEl.textContent = '加载 Rapier wasm…';
  await initRapierWasm();
  statusEl.textContent = '构建 World / Control / Viewer…';
  sim = new World({ ...DEFAULT_WORLD_OPTIONS });
  control = new ControlModule(sim, { postureTone: 8 });
  control.actions.idleEnabled = true;
  sim.controller = control;
  sim.reset();
  const canvas = $<HTMLCanvasElement>('view');
  viewer = new Viewer(canvas, sim.sk, 1, { assetBase: '' });
  viewer.followShowcase = true;

  startBtn.addEventListener('click', () => {
    if (done) return;
    armed = true;
    statusEl.textContent = '已触发；等到 entry 时刻开始行走…';
  });
  reloadBtn.addEventListener('click', () => {
    const p = new URLSearchParams();
    p.set('side', sideEl.value); p.set('seed', seedEl.value); p.set('entry', entryEl.value);
    p.set('limit', limitEl.value); p.set('target', targetEl.value); p.set('maxSteps', maxStepsEl.value);
    p.set('stage2', stage2El.checked ? '1' : '0'); p.set('speed', speedEl.value); p.set('autorun', '1');
    location.href = `${location.pathname}?${p.toString()}`;
  });
  downloadBtn.addEventListener('click', download);
  copyBtn.addEventListener('click', () => {
    if (!fullData) return;
    void copyText(JSON.stringify({ format: fullData.format, config: fullData.config, summary: fullData.summary, events: fullData.events }), '摘要');
  });
  copyAllBtn.addEventListener('click', () => { if (fullData) void copyText(JSON.stringify(fullData), '完整JSON'); });

  let last = performance.now();
  let acc = 0;
  let simSpeed = cfg.speed;
  let renderDt = 1 / 60;
  speedEl.addEventListener('change', () => { simSpeed = Math.max(0.25, Math.min(8, Number(speedEl.value) || 1)); });
  const tick = (): void => {
    const now = performance.now();
    const dtReal = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    renderDt = Math.min(0.1, dtReal * (done ? 1 : simSpeed));
    if (done) return;
    acc += dtReal * simSpeed;
    let n = 0;
    const maxN = 360;
    while (acc >= sim.dt && n < maxN) { acc -= sim.dt; n++; stepPhysics(); if (done) break; }
    if (n >= maxN) acc = 0;
  };
  setInterval(tick, 8);
  const frame = (now: number): void => {
    viewer.syncShowcase(sim, renderDt || 1 / 60);
    viewer.render();
    paintStatus(now);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  (globalThis as any).__WALK_PROBE_STATE = () => ({
    t: sim.clock, started, done, armed, maxCompleted, frames: frames.length,
    status: statusEl.textContent,
  });
};

void run().catch((err) => {
  console.error(err);
  statusEl.textContent = '启动失败: ' + (err instanceof Error ? err.stack ?? err.message : String(err));
});
