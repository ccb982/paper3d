import * as THREE from 'three';
import type { FTXQuad } from '../render/FTXQuad';
import type { VisitorBodyLike } from '../render/VisitorBodyLike';

type Point = { x:number; y:number; z:number };
type Speaker = { position:Point; height:number; view:VisitorBodyLike | FTXQuad | null };
type Blocked = (x:number, y:number, z:number) => boolean;

/** 双人机位。借用本帧的角色渲染器，不复制模型，不改实体坐标或跟随相机的角度、缩放。 */
export class DialogueCamera {
  private host?: Speaker;
  private other?: Speaker;
  private time = 0;
  private focus = 0;
  private readonly normal = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly spread = new THREE.Vector3();
  private pitch = 0;
  private side = 1;
  private aspect = 0;
  private originalFlip = false;

  // 只在切入和屏幕旋转时选一次机位。先试两侧平视，再避开家具、船体、墙壁。
  private pick(camera:THREE.PerspectiveCamera, a:Speaker, b:Speaker|undefined,
    distance:number, blocked:Blocked, indoors:boolean) {
    const p=a.position, q=b?.position ?? p;
    const dx=q.x-p.x, dz=q.z-p.z;
    const baseline = Math.hypot(dx,dz)>.05 ? Math.atan2(-dz,dx) : 0;
    const from = indoors ? 0 : Math.atan2(camera.position.x-p.x,camera.position.z-p.z);
    let best=Infinity;
    for(const side of [1,-1]) for(const angle of [-.24,.12,-.57,.55,0]) {
      const yaw=baseline+(side===1?0:Math.PI)+angle*side;
      const nx=Math.sin(yaw), nz=Math.cos(yaw);
      for (const pitch of [.13,.38,.68]) {
        const x=this.center.x+nx*distance*Math.cos(pitch);
        const z=this.center.z+nz*distance*Math.cos(pitch);
        const y=this.center.y+distance*Math.sin(pitch);
        let score=1-Math.cos(from-yaw)+pitch*2+Math.abs(angle+.24)*1.6;
        if (indoors && nz<-.16) score+=4; // 剖切房间的前侧敞开
        if(score>=best) continue;
        const rx=nz*side,rz=-nx*side;
        const gap=b?Math.max(0,(2.6-dx*rx-dz*rz)*.5):0;
        for(const part of b?[a,b]:[a]) {
          const o=part.position;
          // 用最终画面上的脸部中心、两侧和上身试遮挡，避免只露出一只眼睛。
          const eye=o.y+part.height*(part===a ? .58 : .72);
          for(const edge of [0,-1,1]){
            const lateral=(part===a?-gap:gap)+edge*.77;
            const px=o.x+rx*lateral,pz=o.z+rz*lateral;
            for(let i=1;i<=17;i++){
              const t=i/16;
              if(blocked(px+(x-px)*t,eye+(y-eye)*t,pz+(z-pz)*t)) {
                score+=edge===0?12:5;
                break;
              }
            }
            if(score>=best)break;
          }
          if(score>=best)break;
        }
        if(score<best) {
          best=score;
          this.normal.set(nx,0,nz);
          this.side=side;
          this.pitch=pitch;
        }
      }
    }
    this.aspect=camera.aspect;
  }

  frame(camera:THREE.PerspectiveCamera, dt:number, host:Speaker, other:Speaker|undefined,
    heroSpeaking:boolean, blocked:Blocked, indoors=false) {
    const a=host.position, b=other?.position ?? a;
    const low=Math.min(a.y,b.y), high=Math.max(a.y+host.height,b.y+(other?.height??0));
    const height=high-low;
    const span=other?Math.max(2.65,Math.hypot(b.x-a.x,b.z-a.z)):0;
    const framing=Math.max(height/.71,(span+host.height+1.2)/camera.aspect);
    const distance=framing/(2*Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()/2)));
    this.center.set((a.x+b.x)*.5,low+height*.545,(a.z+b.z)*.5);
    const target=other?(heroSpeaking?-1:1):0;
    if(!this.host || this.aspect!==camera.aspect || !!this.other!==!!other) {
      if(!this.host) {
        this.originalFlip=host.view!=null && 'meshObject' in host.view && (host.view.meshObject?.scale.x??1)<0;
        this.focus=target;
      }
      this.pick(camera,host,other,distance,blocked,indoors);
    }
    this.host=host;
    this.other=other;
    this.time+=dt;
    this.focus+=(target-this.focus)*(1-Math.exp(-dt*10));
    const n=this.normal, rx=n.z*this.side, rz=-n.x*this.side;
    // 距离过近时仅在表现层分开半身，防止贴片遮脸。碰撞、站位与行走目标不动。
    const gap=other?Math.max(0,(2.6-(b.x-a.x)*rx-(b.z-a.z)*rz)*.5):0;
    this.spread.set(rx*gap,0,rz*gap);
    this.center.x+=rx*this.focus*.14;
    this.center.z+=rz*this.focus*.14;
    const d=distance*(1+.095*Math.exp(-this.time*7));
    camera.position.copy(this.center).addScaledVector(n,d*Math.cos(this.pitch));
    camera.position.y+=d*Math.sin(this.pitch);
    camera.lookAt(this.center);
    camera.updateMatrixWorld();
  }

  /** 在角色通常的坐标、贴片帧同步之后调用。 */
  pose(camera:THREE.PerspectiveCamera, frontFrame?:number) {
    const h=this.host, g=this.other;
    if(!h)return;
    const delta=this.spread;
    if(h.view && 'setBillboard' in h.view) {
      const v=h.view,p=h.position;
      v.setPosition(p.x-delta.x,p.y,p.z-delta.z);
      if(g)v.setFlip(this.side<0,false);
      v.setBillboard(camera);
      if(frontFrame!=null)v.render({frameIndex:frontFrame});
      v.setDialogueLight(1-.34*Math.max(0,this.focus));
    }
    if(g?.view) {
      const v=g.view,p=g.position;
      v.setPosition(p.x+delta.x,p.y,p.z+delta.z);
      if('setBillboard' in v)v.setBillboard(camera);
      else v.setYaw(Math.atan2(this.normal.x,this.normal.z)-this.side*(.54-.08*this.focus));
      v.setDialogueLight?.(1-.42*Math.max(0,-this.focus));
    }
  }

  end() {
    if(!this.host)return;
    for(const part of [this.host,this.other]) {
      if(!part?.view)continue;
      const p=part.position;
      part.view.setPosition(p.x,p.y,p.z);
      part.view.setDialogueLight?.();
    }
    const v=this.host?.view;
    if(v && 'setBillboard' in v)v.setFlip(this.originalFlip,false);
    this.host=this.other=undefined;
    this.time=0;
  }
}
