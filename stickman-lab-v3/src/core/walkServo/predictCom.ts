/**
 * 行走命令层 · 单一 COM/XCoM 预测契约（纯函数）
 *
 * 约定：世界系 x=前、y=上、z=侧；headingYaw 为身体/路径朝向（world yaw，CCW 为负）。
 * 所有模式（walk / arc / in-place）都从这里取 XCoM、DCM 前视与 capture point，
 * 不再在各调用点重算 `com + v / omega`。
 */

export interface PlanarState {
  x: number;
  z: number;
  vx?: number;
  vz?: number;
}

export interface PredictComInput {
  com: PlanarState;
  comY: number;
  /** 前视时间（s），缺省 0 表示只算当前 XCoM/capture point。 */
  horizon?: number;
  /** 数值前视步长（s）；仅用于诊断输出，解析式预测不依赖它。 */
  dt?: number;
  /** 恒定 CoP 假设（世界系）；缺省使用当前 COM 投影（无 CoP 推动的自由 LIPM）。 */
  cop?: { x: number; z: number };
  /** 身体/路径朝向；提供时输出 heading frame 下的 COM/XCoM。 */
  headingYaw?: number;
}

export interface PredictComResult {
  omega: number;
  /** 当前 capture point / DCM：com + v / omega。 */
  xcom: { x: number; z: number };
  /** 当前 XCoM 相对当前 COM 的偏移（m）。 */
  dcmOffset: { x: number; z: number };
  /** 恒定 CoP 下 horizon 后的 LIPM COM/速度解析预测。 */
  predicted: { x: number; z: number; vx: number; vz: number };
  /** 从当前状态到恒定 CoP 的 capture point（即 DCM 初始误差）。 */
  capturePoint: { x: number; z: number };
  /** heading frame：forward 沿朝向、lateral 沿左侧（与引擎 lx=sin(yaw), lz=cos(yaw) 一致）。 */
  heading: {
    yaw: number;
    comForward: number;
    comLateral: number;
    vForward: number;
    vLateral: number;
    xcomForward: number;
    xcomLateral: number;
  };
}

const clampComY = (v: number): number => (Number.isFinite(v) && v > 0.3 ? v : 0.3);
const finiteOr = (v: number | undefined, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function lipmOmega(comY: number, g = 9.81): number {
  return Math.sqrt(g / clampComY(comY));
}

/** 当前 XCoM / capture point（世界系）。 */
export function xcomPoint(com: PlanarState, comY: number): { x: number; z: number } {
  const w = lipmOmega(comY);
  return {
    x: finiteOr(com.x) + finiteOr(com.vx) / w,
    z: finiteOr(com.z) + finiteOr(com.vz) / w,
  };
}

/** 从当前 COM/XCoM 到目标 CoP 的 capture point（DCM 跟踪目标）。 */
export function capturePoint(com: PlanarState, comY: number, cop: { x: number; z: number }): { x: number; z: number } {
  const xi = xcomPoint(com, comY);
  return { x: 2 * cop.x - xi.x, z: 2 * cop.z - xi.z };
}

/**
 * 解析 LIPM 前视：com(t) = p + (com0-p)cosh(wt) + (v0/w)sinh(wt)
 * 恒定 CoP=p；缺省 p=com 当前投影（自由 LIPM）。
 */
export function predictCom(inp: PredictComInput): PredictComResult {
  const w = lipmOmega(inp.comY);
  const com = {
    x: finiteOr(inp.com.x), z: finiteOr(inp.com.z),
    vx: finiteOr(inp.com.vx), vz: finiteOr(inp.com.vz),
  };
  const xi = xcomPoint(com, inp.comY);
  const cop = inp.cop && Number.isFinite(inp.cop.x) && Number.isFinite(inp.cop.z)
    ? inp.cop
    : { x: com.x, z: com.z };
  const horizon = Math.max(0, finiteOr(inp.horizon));
  const wt = w * horizon;
  const ch = Math.cosh(wt), sh = Math.sinh(wt);
  const predicted = {
    x: cop.x + (com.x - cop.x) * ch + (com.vx / w) * sh,
    z: cop.z + (com.z - cop.z) * ch + (com.vz / w) * sh,
    vx: w * (com.x - cop.x) * sh + com.vx * ch,
    vz: w * (com.z - cop.z) * sh + com.vz * ch,
  };
  const yaw = finiteOr(inp.headingYaw);
  const fx = Math.cos(yaw), fz = -Math.sin(yaw);
  const lx = Math.sin(yaw), lz = Math.cos(yaw);
  const project = (p: { x: number; z: number }) => ({
    forward: p.x * fx + p.z * fz,
    lateral: p.x * lx + p.z * lz,
  });
  const comH = project(com);
  const velH = project({ x: com.vx, z: com.vz });
  const xiH = project(xi);
  return {
    omega: w,
    xcom: xi,
    dcmOffset: { x: xi.x - com.x, z: xi.z - com.z },
    predicted,
    capturePoint: capturePoint(com, inp.comY, cop),
    heading: {
      yaw,
      comForward: comH.forward,
      comLateral: comH.lateral,
      vForward: velH.forward,
      vLateral: velH.lateral,
      xcomForward: xiH.forward,
      xcomLateral: xiH.lateral,
    },
  };
}
