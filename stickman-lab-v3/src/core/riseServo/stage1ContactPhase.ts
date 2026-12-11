import type { Stage0State } from './pipelineTypes';

export interface ContactPhase {
  phase: 'double' | 'single-l' | 'single-r' | 'air';
  l: boolean;
  r: boolean;
  fzL: number;
  fzR: number;
  footYL: number;
  footYR: number;
}

export function classifyContactPhase(st: Stage0State): ContactPhase {
  const l = !!st.feet[0].contact;
  const r = !!st.feet[1].contact;
  return {
    phase: l && r ? 'double' : l ? 'single-l' : r ? 'single-r' : 'air',
    l, r,
    fzL: st.feet[0].fz,
    fzR: st.feet[1].fz,
    footYL: st.feet[0].footY,
    footYR: st.feet[1].footY,
  };
}
