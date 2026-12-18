export class WalkPoseWriter {
  private readonly ownerQ = new Map<number, string>();
  private readonly ownerKp = new Map<number, string>();
  private readonly ownerKd = new Map<number, string>();

  constructor(
    private readonly qRef: Float64Array,
    private readonly kp: Float64Array,
    private readonly kd: Float64Array,
  ) {}

  begin(): void {
    this.ownerQ.clear();
    this.ownerKp.clear();
    this.ownerKd.clear();
  }

  private claim(map: Map<number, string>, dof: number, owner: string): void {
    const prev = map.get(dof);
    if (prev !== undefined && prev !== owner) {
      throw new Error(`[walk-pose] duplicate writer for dof ${dof}: ${prev} vs ${owner}`);
    }
    map.set(dof, owner);
  }

  writeAbs(dof: number, value: number, owner: string, kp?: number, kd?: number): void {
    if (dof < 0) return;
    this.claim(this.ownerQ, dof, owner);
    this.qRef[dof] = value;
    if (kp !== undefined) {
      this.claim(this.ownerKp, dof, owner);
      this.kp[dof] = kp;
    }
    if (kd !== undefined) {
      this.claim(this.ownerKd, dof, owner);
      this.kd[dof] = kd;
    }
  }

  addAngle(dof: number, delta: number, owner: string, kp?: number, kd?: number): void {
    if (dof < 0) return;
    this.claim(this.ownerQ, dof, owner);
    this.qRef[dof] = (this.qRef[dof] ?? 0) + delta;
    if (kp !== undefined) {
      this.claim(this.ownerKp, dof, owner);
      this.kp[dof] = kp;
    }
    if (kd !== undefined) {
      this.claim(this.ownerKd, dof, owner);
      this.kd[dof] = kd;
    }
  }

  owners(): Record<string, string[]> {
    const out: Record<string, string[]> = { qRef: [], kp: [], kd: [] };
    for (const v of this.ownerQ.values()) if (!out.qRef.includes(v)) out.qRef.push(v);
    for (const v of this.ownerKp.values()) if (!out.kp.includes(v)) out.kp.push(v);
    for (const v of this.ownerKd.values()) if (!out.kd.includes(v)) out.kd.push(v);
    return out;
  }
}
