export interface Stage1BackwardGuardInput {
  hipAngle: number;
  hipVel: number;
  comVX: number;
  contact: boolean;
}

export interface Stage1BackwardGuardOutput {
  risk: boolean;
  reason: string;
  hipAngle: number;
  hipVel: number;
  comVX: number;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function stage1BackwardGuard(i: Stage1BackwardGuardInput): Stage1BackwardGuardOutput {
  const deep = Math.abs(num('SQC_STAGE1_NO_BACK_DEEP', 1.65));
  const ext = -Math.abs(num('SQC_STAGE1_NO_BACK_HIP_VEL', 0.12));
  const back = -Math.abs(num('SQC_STAGE1_NO_BACK_COM_VEL', 0.04));
  const a = Math.abs(i.hipAngle);
  const reason = !i.contact ? 'no-contact' : a >= deep && i.hipVel <= ext ? 'hip-extension' : i.comVX <= back ? 'com-backward' : 'ok';
  return { risk: reason !== 'ok' && reason !== 'no-contact', reason, hipAngle: a, hipVel: i.hipVel, comVX: i.comVX };
}
