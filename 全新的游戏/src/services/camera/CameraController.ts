// ============================================================
// CameraController —— 相机控制（服务层，独立模块）
// ============================================================
// 主流第三人称做法：
//   - 鼠标控制"目标角度"（targetYaw/targetPitch），相机阻尼插值过去
//     （跟手但不瞬跳）
//   - 提供相机坐标系（forward/right 水平投影）——角色移动/朝向用它
//   - 跟随目标（角色位置 + 地形高度）+ 注视点前移（角色在画面下方）
// 解耦：只消费抽象 lookAxis 与目标位置，不碰设备。

import * as THREE from 'three';

export interface CameraTarget {
  x: number;
  y: number; // 目标脚底世界坐标（玩法 x/z 平面）
  z: number;
  height: number; // 目标所处地面高度（地形 y）
  /** 跳跃高度偏移（单独传入，按人称应用增益） */
  jump?: number;
}

/** 相机水平坐标系（供角色移动/朝向判定） */
export interface CameraFrame {
  forward: { x: number; z: number }; // 画面深处方向（W 方向）
  right: { x: number; z: number };   // 画面右侧方向（D 方向）
}

// ★ 2026-09-06 用户定：相机整体抬升量（米）——加在最终相机高度上
const CAM_RAISE = 1.0;

export class CameraController {
  /** 目标角度（鼠标控制） */
  private targetYaw = 0;
  private targetPitch = 0.12;
  /** 实际角度（阻尼插值） */
  private yaw = 0;
  private pitch = 0.12;
  /** ★ 第一人称跳跃增益（跳跃时相机上抬更明显；第三人称 = 1 正常跟随） */
  jumpGainFirstPerson = 2.5;
  /** ★ 平滑聚焦点（标准 TPS：相机围绕 target 旋转 + 视线过 target；
   *      target 用 lerp 跟随角色 → 跳跃跟随 / 抖动过滤） */
  private smoothedTarget = new THREE.Vector3();
  /** target 平滑系数（越大越跟手；跳跃要跟、高频抖动要滤） */
  targetDamp = 12;
  /** ★ 第一人称脚步晃动（head bob，移动时）——行业标准（CS/COD 类）：
   *   步频 3~4Hz，振幅 ~0.04（走路），水平 = 垂直 2 倍频（8 字形步态）；
   *   幅度每步平滑过渡（随机但不跳变） */
  footstepShake = {
    enabled: true,
    /** 基础振幅（世界单位，走路标准） */
    baseAmplitude: 0.04,
    /** 垂直 bob 频率（Hz；步频） */
    bobFrequency: 5.5,
    /** 随机节拍区间（秒）：每步重新随机 */
    beatMin: 0.12,
    beatMax: 0.18,
  };
  /** ★ 静止呼吸（第一人称，不移动时）：低频微幅上下起伏（换气感） */
  breathing = {
    enabled: true,
    /** 幅度（世界单位，轻微） */
    amplitude: 0.08,
    /** 呼吸频率（Hz；正常呼吸 12~20 次/分钟 → 0.2~0.33） */
    frequency: 0.45,
  };
  private shakeTimer = 0;
  private bobTime = 0;
  private shakeAmpX = 0;
  private shakeAmpY = 0;
  private shakeTargetAmp = 0;
  private breathTime = 0;
  /** ★ 战斗冲击（CombatDirector 注入）：指数衰减的视线偏移冲量 */
  private kickAmp = 0;
  /** ★ 取证：视角输入累计（px / 度 / 帧 / 秒；每秒打印后清零） */
  private _lkPx = 0;
  private _lkDeg = 0;
  private _lkFrames = 0;
  private _lkT = 0;
  /** ★ 未消费的鼠标增量（update 可能某帧不跑，如镜头过渡/超长帧——先攒着，
   *  下次 update 一次应用，绝不丢弃 ⇒ 视野不会"卡一下跳一下"） */
  private pendingLookX = 0;
  private pendingLookY = 0;

  /** ★ 输入侧直接投递鼠标增量（WorldMode 消费后立刻调用，不等 update） */
  addLook(dx: number, dy: number, continuous = false): void {
    if(!Number.isFinite(dx)||!Number.isFinite(dy))return;
    // Absolute touch-position differences are genuine accumulated travel, not pointer-lock spikes.
    // A slow GPU frame must not swallow a long swipe. Desktop retains the existing spike guard.
    this.pendingLookX = continuous?this.pendingLookX+dx:Math.max(-600, Math.min(600, this.pendingLookX + dx));
    this.pendingLookY = continuous?this.pendingLookY+dy:Math.max(-600, Math.min(600, this.pendingLookY + dy));
  }
  /** 相机到目标距离（滚轮缩放，clamp；最小 = 贴脸第一人称） */
  distance = 4.2;
  distanceMin = 0.2;
  distanceMax = 12;
  /** 进入第一人称的距离阈值 */
  firstPersonDistance = 0.6;
  /** 缩放灵敏度（距离单位/滚轮增量） */
  zoomSensitivity = 0.012;
  /** 注视点前移量（前方视野） */
  lookAhead = 1.5;
  /** ★ 角色贴片高度（标准第三人称：lookAt 在头顶之上，角色落画面下方，不挡准星） */
  characterHeight = 1.5;
  /** 灵敏度（弧度/像素） */
  sensitivity = 0.003;
  /** Device preference; applied after raw input spike clamping. */
  lookSensitivityMultiplier = 1;

  constructor(private camera: THREE.PerspectiveCamera) {}

  /** 每帧驱动：lookAxis（视角）/ zoom（滚轮缩放）/ target（跟随）/ moving（脚步抖动） */
  update(dt: number, look: { x: number; y: number }, zoom: number, target: CameraTarget, moving = false): void {
    // ---- 滚轮缩放（标准第三人称：滚轮 = 相机距离，视觉上高低/远近变化） ----
    this.distance = Math.max(this.distanceMin, Math.min(this.distanceMax, this.distance + zoom * this.zoomSensitivity));

    // ---- 目标角度（鼠标控制；★ 上下 ±88°：准星视线可覆盖天空到地面） ----
    // ★ 单帧增量上限（2026-11-15「高速移动下莫名看天」）：
    //   pointer-lock 在失焦/重锁/高 DPI 下偶发一次几千 px 的 movement 尖峰，
    //   一帧就能把 pitch 顶到 ±88°（表现为"突然看天/看地"）。
    //   正常甩视角远小于该值（30FPS 下 220px ≈ 6600px/s），只削异常尖峰。
    const MAX_LOOK_PER_FRAME = 220;
    // ★ 单帧事件削峰 + **攒批增量全量应用**（超长帧后不得丢输入）
    const clampEvt = (v: number) => Math.max(-MAX_LOOK_PER_FRAME, Math.min(MAX_LOOK_PER_FRAME, v));
    const lx = clampEvt(look.x) + this.pendingLookX;
    const ly = clampEvt(look.y) + this.pendingLookY;
    this.pendingLookX = 0;
    this.pendingLookY = 0;
    // ★ 水平：鼠标右移 → yaw 减小 → 相机绕玩家左转 → 画面右转（标准 TPS/FPS）
    const _prevYaw = this.targetYaw;
    const sensitivity = this.sensitivity * this.lookSensitivityMultiplier;
    this.targetYaw -= lx * sensitivity;
    const pitchMin = -1.55;
    const pitchMax = 1.55;
    // ★ 垂直：鼠标上移（look.y<0）→ pitch 减小 → 抬头（标准 FPS；此前 -= 导致上下反）
    this.targetPitch = Math.max(pitchMin, Math.min(pitchMax, this.targetPitch + ly * sensitivity));

    // ---- 视角**直接跟手**（2026-11-15 用户定调「鼠标无论什么时候都要灵敏」）----
    //   鼠标增量本身是硬件离散采样，不需要二次平滑；原 damp 插值在 30FPS 下
    //   带来 ~0.2s 迟滞，高速移动时像"鼠标被拖着走"。取消插值 ⇒ 零延迟。
    this.yaw = this.targetYaw;
    this.pitch = this.targetPitch;

    // ★ 取证（2026-11-15「高速移动屏幕转动慢」）：每秒打印一次
    //   输入像素 / 实际转角。px/s 大而 deg/s 小 ⇒ 转角被缩水（灵敏度或上限）；
    //   px/s 本身就小 ⇒ 鼠标输入在丢失（pointer-lock 掉了）。
    this._lkPx += Math.abs(lx) + Math.abs(ly);
    this._lkDeg += Math.abs(this.targetYaw - _prevYaw) * 57.2958;
    this._lkFrames++;
    this._lkT += dt;
    if (this._lkT >= 1) {
      console.info('[look]', {
        pxPerSec: Math.round(this._lkPx / this._lkT),
        degPerSec: Math.round(this._lkDeg / this._lkT),
        fps: Math.round(this._lkFrames / this._lkT),
        sensitivity,
      });
      this._lkPx = 0; this._lkDeg = 0; this._lkFrames = 0; this._lkT = 0;
    }

    // ---- ★ 聚焦点平滑跟随（标准 TPS）：
    //      期望聚焦点 = 角色位置 + 肩部高度 + 跳跃偏移（按人称增益）
    //      smoothedTarget lerp → 跳跃跟随 / 抖动过滤 ----
    const isFirstPerson = this.distance <= this.firstPersonDistance;
    const desiredTarget = new THREE.Vector3(
      target.x,
      target.height + this.characterHeight * 0.8 + (target.jump ?? 0) * (isFirstPerson ? this.jumpGainFirstPerson : 1),
      target.z,
    );
    // ★ 人称差异化阻尼：第三人称 5（~0.2s 滞后）——上/下高台时相机滞后于
    //   角色升降 → 画面中角色先动、相机跟上 → 高度变化有明确反馈（否则
    //   角色与相机同步升降 = 相对位置不变，体感"什么都没发生"）；
    //   第一人称 12（眼睛必须贴角色，滞后会晕）
    // ★★ 水平/纵向分开阻尼（2026-11-15「移动中控制延迟特别大」）：
    //   原实现 xyz 一起用 5 ⇒ 30FPS 下每帧只追 16%，水平也要 ~0.5s 才跟上角色，
    //   跑动时相机一直拖在身后 ⇒ 控制手感发飘。纵向保留 5（高台升降反馈），
    //   水平提到 15（每帧追 50%，跟手）。
    const followXZ = isFirstPerson ? 12 : 15;
    const followY = isFirstPerson ? 12 : 5;
    const kXZ = Math.min(1, dt * followXZ);
    const kY = Math.min(1, dt * followY);
    this.smoothedTarget.x += (desiredTarget.x - this.smoothedTarget.x) * kXZ;
    this.smoothedTarget.z += (desiredTarget.z - this.smoothedTarget.z) * kXZ;
    this.smoothedTarget.y += (desiredTarget.y - this.smoothedTarget.y) * kY;

    // ---- 球坐标定位（相机围绕聚焦点；俯仰负（仰视）时相机不低于半高） ----
    const cp = this.distance * Math.cos(this.pitch);
    const sx = Math.sin(this.yaw);
    const cz = Math.cos(this.yaw);
    const t = this.smoothedTarget;
    // 第一人称：相机在眼睛高度（0.9×身高）；第三人称：聚焦点上抬（越过角色头顶，准星不被头挡）
    const camY = t.y - this.characterHeight * 0.8 + this.characterHeight * (isFirstPerson ? 0.9 : 1.2)
      + (isFirstPerson ? 0 : Math.max(0, this.distance * Math.sin(this.pitch)))
      + CAM_RAISE;
    this.camera.position.set(
      t.x + sx * cp,
      camY,
      t.z + cz * cp,
    );

    // ---- ★ 视线 = 相机位置 + 方向（由 pitch 决定）——准星从脚下到天空全覆盖；
    //      第一人称移动 → head bob 作用于视线目标（画面摆动，sin 对称复原） ----
    const f = this.getFrame();
    const dir = new THREE.Vector3(
      f.forward.x * Math.cos(this.pitch),
      -Math.sin(this.pitch),
      f.forward.z * Math.cos(this.pitch),
    );
    let lookX = this.camera.position.x + dir.x * this.lookAhead;
    let lookY = this.camera.position.y + dir.y * this.lookAhead;
    let lookZ = this.camera.position.z + dir.z * this.lookAhead;

    if (this.footstepShake.enabled && isFirstPerson && moving) {
      // 每步随机节拍 → 步长节奏不规则；幅度目标平滑过渡（不跳变）
      this.shakeTimer -= dt;
      if (this.shakeTimer <= 0) {
        this.shakeTimer = this.footstepShake.beatMin + Math.random() * (this.footstepShake.beatMax - this.footstepShake.beatMin);
        this.shakeTargetAmp = this.footstepShake.baseAmplitude * (0.7 + Math.random() * 0.6);
      }
      // 幅度平滑过渡（避免跳变）；相位完全连续（一个周期：起→落→复原）
      this.shakeAmpY += (this.shakeTargetAmp - this.shakeAmpY) * Math.min(1, dt * 3);
      this.shakeAmpX = this.shakeAmpY * 0.5;
      // bob 相位连续推进（无随机相位）
      this.bobTime += dt * this.footstepShake.bobFrequency;
      // 8 字形步态：垂直 sin(t)（一个完整周期复原）、水平 cos(2t)
      lookY += Math.sin(this.bobTime) * this.shakeAmpY;
      lookX += Math.cos(this.bobTime * 2) * this.shakeAmpX * f.right.x;
      lookZ += Math.cos(this.bobTime * 2) * this.shakeAmpX * f.right.z;
    } else if (this.breathing.enabled && isFirstPerson && !moving) {
      // ★ 静止呼吸（换气感）：低频微幅上下起伏，相位连续
      this.breathTime += dt * this.breathing.frequency;
      lookY += Math.sin(this.breathTime) * this.breathing.amplitude;
    }

    // ---- ★ 战斗冲击（命中/受击/击杀）：偏上顶一下 + 随机水平抖，指数衰减。
    //      dt 为缩放时间 → hitstop 冻结期冲击蓄着，解冻瞬间释放 = 更"炸" ----
    if (this.kickAmp > 0.001) {
      const kx = (Math.random() - 0.5) * 2 * this.kickAmp;
      lookX += kx * f.right.x;
      lookZ += kx * f.right.z;
      lookY += (Math.random() * 0.7 + 0.3) * this.kickAmp;
      this.kickAmp *= Math.exp(-dt * 10);
    } else {
      this.kickAmp = 0;
    }
    this.camera.lookAt(lookX, lookY, lookZ);
  }

  /** ★ 注入战斗冲击（CombatDirector 调用；强度≈视线偏移世界单位，叠加有上限） */
  addKick(strength: number): void {
    this.kickAmp = Math.min(0.5, this.kickAmp + strength);
  }

  /** ★ 当前是否第一人称（角色贴片应隐藏） */
  get isFirstPerson(): boolean {
    return this.distance <= this.firstPersonDistance;
  }

  /** ★ 相机水平坐标系（角色移动/朝向用） */
  getFrame(): CameraFrame {
    const sx = Math.sin(this.yaw);
    const cz = Math.cos(this.yaw);
    // forward：画面深处 = 相机水平朝向的反方向（相机在角色后上方）
    return {
      forward: { x: -sx, z: -cz },
      right: { x: cz, z: -sx },
    };
  }

  /** ★ 相机世界朝向角（atan2(dx,dz)，+z=0；小地图箭头等用） */
  get worldYaw(): number {
    return this.yaw + Math.PI;
  }

  /** 巨型角色首次出现时取景一次，之后不跟踪、不干涉玩家转向和缩放。 */
  frameSubject(player:THREE.Vector3Like,subject:THREE.Vector3Like,height:number):()=>void {
    const oldPitch=this.targetPitch,oldDistance=this.distance;
    const distance=this.isFirstPerson?oldDistance:Math.max(oldDistance,Math.min(this.distanceMax,height*.64));
    const cameraY=player.y+this.characterHeight*(this.isFirstPerson ? .9 : 1.2)+CAM_RAISE;
    const pitch=-Math.atan2(subject.y+height*.62-cameraY,
      Math.max(1,Math.hypot(subject.x-player.x,subject.z-player.z)+distance));
    this.distance=distance;
    this.pitch=this.targetPitch=pitch;
    return ()=>{
      if(this.distance===distance)this.distance=oldDistance;
      if(this.targetPitch===pitch)this.pitch=this.targetPitch=oldPitch;
    };
  }

  /** Current controller angles for isolated scene handoff and replay/preview. */
  get angles(){return {yaw:this.yaw,pitch:this.pitch};}

  /** 重置视角（模式切换/新场景时调用） */
  reset(yaw = 0, pitch = 0.12): void {
    this.pendingLookX=0;this.pendingLookY=0;
    this.targetYaw = yaw;
    this.targetPitch = pitch;
    this.yaw = yaw;
    this.pitch = pitch;
  }

  /** ★ 瞬移跟随（传送/场景切换：聚焦点立即落到目标，无飞线过渡） */
  snapTo(x: number, groundY: number, z: number): void {
    this.smoothedTarget.set(x, groundY + this.characterHeight * 0.8, z);
  }
}
