# 架构：HYBRID_QP 支撑链

日期：2026-11-28  
状态：设计定稿，待实现  
范围：下肢支撑力链路

## 1. 结论

新增一条唯一的支撑链路 `HYBRID_QP`：

```text
QP 只解支撑 W / CoP
ID 解 tau
qRef 管姿态
PD 执行
```

不使用 CoM 姿态约束，不使用 `[qdd,tau,W]` 纯血 QP。

同一时刻只允许一条支撑链：

```text
LEGACY 或 HYBRID_QP
```

禁止两条链按比例混合。

## 2. 为什么不做纯血 QP

纯血 QP：

```text
变量：[qdd, tau, W]
目标：支撑 + 正则
约束：动力学、接触、CWC、tau 限幅
```

缺少 CoM/姿态任务时：

```text
QP 可以用 hip 上顶满足约束
→ 蹲下后抬脚
```

加 CoM 姿态任务会进入完整 TSID，工作量和风险不可接受。

因此：

```text
QP 不再求解 qdd
QP 不再求解 tau
```

## 3. HYBRID_QP 主链

```text
ContactState
  ↓
fzBudget / 目标总支撑力
  ↓
QP：W / CoP 分配
  ↓
ID：tau = M qdd_plan + C + G − JᵀW
  ↓
qRef：规划姿态 / FootPosture
  ↓
FrameCommand
  ↓
PD
```

### 3.1 QP 输入

```text
q, qd
左右脚接触状态
目标总支撑力 fzDes
目标 CoP
摩擦系数
fzMin / fzMax
脚掌几何
CWC 参数
```

### 3.2 QP 变量

```text
W_l = [fx, fy, fz, tx, ty, tz]
W_r = [fx, fy, fz, tx, ty, tz]
```

可选松弛变量仅用于可行性，不参与默认输出。

### 3.3 QP 目标

```text
min ||W_l + W_r − W_des||²
  + w_cop · ||CoP − CoP_des||²
  + w_reg · ||W||²
```

其中：

```text
W_des 由 fzBudget / 支撑目标生成
CoP_des 由重心投影 / 脚掌中心生成
```

### 3.4 QP 约束

```text
Σ fz = fzDes
左右脚 CoP 在脚掌内
摩擦锥：|fx| ≤ μ fz
CWC
fz ≥ 0
fzMin ≤ fz ≤ fzMax
```

QP 输出：

```text
W_l, W_r
```

QP 不输出：

```text
qdd
tau
qRef
```

## 4. ID 出力

```text
tau = M(q) qdd_plan + C(q,qd) + G(q) − JᵀW
```

规则：

```text
qdd_plan 来自规划，不由 QP 解
W 来自 QP
tau 由 ID 唯一计算
tau clamp 到关节限幅
```

禁止：

```text
QP tau 与 ID tau 按比例混合
旧支撑 tau 与 HYBRID_QP tau 混合
```

## 5. qRef 与 PD

```text
qRef = 规划蹲起 / FootPosture
```

不允许：

```text
qRef 来自 QP qdd 积分
qRef 来自旧支撑反馈
```

PD：

```text
tau_final = PD(qRef, q, qd) + tau_ff
```

`tau_ff` 只来自 HYBRID_QP 的 ID 输出。

## 6. 链路边界

允许：

```text
HYBRID_QP 内部模块组合
QP W → ID tau → PD
```

允许：

```text
QP 不可行时整帧硬切换回 LEGACY
```

禁止：

```text
LEGACY 和 HYBRID_QP 同时按比例输出
floatingMix
tau = a·legacy + b·hybrid
左右脚分别走不同支撑链
部分关节 QP、部分关节旧支撑
```

## 7. ContactState

```text
grip：支撑链完整
slip：触发保护，HYBRID_QP 降权或整帧切 LEGACY
lost：移除该脚 QP 输入
recover：恢复流程
```

HYBRID_QP 与 LEGACY 使用同一个 `ContactState`。

## 8. 写手约束

```text
唯一 FrameCommand
唯一 PD 执行
唯一支撑 tau 来源
唯一 qRef 来源
```

禁止：

```text
旧 supportWbc 写 tau
support6dTau 写 tau
QP tau 写 tau
legacy ID 写 tau
```

同一 tick 只能有一个来源。

## 9. QP 优点保留

```text
W / CoP 分配
左右脚独立 CoP
摩擦锥
CWC
fz 限幅
接触状态门控
```

这些留在 HYBRID_QP 内部。

## 10. 不保留

```text
CoM 姿态约束
qdd QP
tau QP
纯血 QP
按比例混合
```

## 11. 实现顺序

```text
1. 新增 HYBRID_QP 单链模式
2. QP 只解 W/CoP
3. ID 用 W + qdd_plan 出力
4. qRef 继续走规划/FootPosture
5. 删除 LEGACY 与 HYBRID_QP 的比例混合入口
6. 做硬切换
7. 回读验收
```

## 12. 验收

```text
liftFrames = 0
minFzTotal > 0
W_l + W_r ≈ W_des
CoP 在脚掌内
CWC 满足
tau 有限且限幅
同一 tick 只有一个 tau 来源
同一 tick 只有一个 qRef 来源
```

## 13. 支撑力定义（2026-11-29 明确）

### 13.1 目标

支撑力首先是重力支撑：

```text
抵消重力
保持脚接触
尽量少产生加速度
```

不是：

```text
用支撑力主动把身体推起来
用 hip 上顶维持姿态
用 QP 动态加速度代替姿态控制
```

### 13.2 默认准静态

默认：

```text
a_des ≈ 0
Fz_total ≈ m g
W_des = 准静态重力分配
```

只有在：

```text
slip
lost
recover
单脚接触
外力扰动
```

才允许短时动态支撑，且加速度必须限幅。

### 13.3 支撑力与姿态分离

```text
支撑链：只负责 Fz / CoP / W
姿态：由 qRef / FootPosture / ID 负责
```

禁止：

```text
支撑力通过 hip 上顶产生姿态
```

### 13.4 不引入 CoM 姿态约束

```text
CoM 只用于生成 Fz 目标
CoM 不作为 QP 姿态约束
QP 不输出 qdd/tau
```

## 14. 旧版本回看

### 14.1 近期基线

2026-11-27 ~ 2026-11-28 的旧链基线：

```text
5d6cc7bd 2026-11-27 23:29 保存写手收敛不抬脚基线
ad2964e2 2026-11-27 21:13 保存小扰动抓地基线
e898e653 2026-11-27 20:25 FrameCommand唯一执行基线
dce7268b 2026-11-28 16:19 保存简化默认基线
```

这些基线的不抬脚回读：

```text
maxFootY≈0.077~0.083
minFzTotal≈300~580N
full≈0.4~1.4s
```

### 14.2 2.5s 左右记录

git 中 2.5s 左右稳定记录出现在更早的 squat2：

```text
d5afb5c1 2026-11-12 23:48 蹲姿动力学QP基线：静态ID + qdd（2.59s）
060c3214 2026-11-13 20:27 squat2：Phase I 可行起点 + Fz 下限（2.57s）
```

注意：

```text
这不是 2026-11-27/28 的旧支撑链
且 squat2 含 CoM/姿态任务
不能直接作为当前 HYBRID_QP 模板
```

### 14.3 回看结论

```text
近期旧链：稳定不抬脚，但 full 约 0.4~1.4s
2.5s：来自更早 squat2，含 CoM，不能照搬
```

因此新链只复用：

```text
旧链的 qRef/ID/PD 执行方式
旧链的重力支撑目标
```

不复用：

```text
CoM 姿态约束
QP qdd/tau
按比例混合
```

## 15. 新链最终方程

```text
fzDes = m (g + a_des),  a_des ≈ 0
W_l, W_r = QP(fzDes, CoP_des, contact, CWC)
tau = ID(q, qd, qdd_plan, W)
qRef = FootPosture / squat plan
tau_final = PD(qRef, q) + tau_ff
```

约束：

```text
QP 不输出 qdd
QP 不输出 tau
ID 是唯一 tau 来源
qRef 是唯一姿态来源
```

## 16. 单一链路

```text
SUPPORT_CHAIN_V2
  fzBudget（重力优先）
  → QP W/CoP
  → ID tau
  → qRef
  → PD
```

同一时刻：

```text
只允许 SUPPORT_CHAIN_V2 或 LEGACY
```

禁止：

```text
按比例混合
左右脚不同链
部分关节 QP
部分关节旧支撑
```

## 17. V2 首轮实现状态（2026-11-29）

已接入：

```text
SQC_SUPPORT_CHAIN_V2
6D W/CoP 分配
ContactState supportActive 门控
W→旧 ID tau
tau 限幅
旧 qRef/FootPosture/PD
```

新增参数：

```text
SQC_V2_COP_BLEND=0    CoP 默认脚中心
SQC_V2_FZ_SCALE=1     W 总力倍率
```

实测：

```text
默认关闭
T=3s：0.79s 左右首次抬脚
SQC_V2_FZ_SCALE=1.04：T=3s 无抬脚，minFz≈288N
但 T=5s 仍失败，firstLift≈1.28s
```

结论：

```text
W/CoP 已接通
ID/qRef/PD 执行仍不稳
V2 暂不默认启用
```

下一步：

```text
ID qdd_plan
tau 平滑
hip/knee qRef 与 W 同源
ContactState 失稳降级
```

## 18. Stage 0 接触锚点首版（2026-11-29）

新增：

```text
src/core/servo/footGrip.ts
FOOT_ANCHOR
```

规则：

```text
supportActive 时记录 foot 世界位置和脚关节参考
支撑期间 FootPosture 使用 anchor qRef
释放后清除 anchor
```

当前仍缺：

```text
完整 CWC
yaw 约束
非滑移加速度约束
实际接触区域
```

实测默认 V2 + anchor：

```text
firstLift≈1.30s
liftFrames≈131
maxFootY≈0.376
minFzTotal=0
```

结论：

```text
脚 qRef 已锚定
支撑仍不稳
抓地约束未完整
```

## 19. 论文结论对应实现

```text
Caron 2015 CWC：
  需要摩擦锥 + CoP + yaw；当前缺 yaw/完整 CWC

Kim 2020 / TOWR+：
  支撑脚 Jc qdd + Jdot qd = 0；当前缺显式约束

DLR 2019：
  脚运动时加 wrench damping；当前未接

Tako 2024：
  部分接触需实际接触区域；当前未接
```

## 20. CoP 与踝控制（2026-11-29）

结论：

```text
CoP 是脚底压力合力的作用点
不是完整压力分布
```

抓地是前馈/锚点：

```text
接触锚点
非滑移
CWC
```

CoP 是反馈：

```text
copErr = copTarget − copActual
踝 tau = sign · (fzDes·(copTarget−ankleX) + fz·(kp·copErr − kd·copVel))
```

当前 V2：

```text
W 只负责竖向支撑
踝 ankleSupportCommand 负责 CoP
ankleSupportCommand.copDes = V2 copXUse
```

新增：

```text
src/core/servo/copControlV2.ts
SQC_V2_COP_FB=0 默认关闭 W 层 CoP 反馈
```

回读：

```text
target cop≈0.003
actual cop≈0.026
ankle tau≈-4.8Nm
1.26s 后 fz 掉到 2/71N
```

结论：

```text
踝 CoP 通道已接 V2
但 CoP 误差/权限/支撑保持仍不够
```

下一步：

```text
踝 CoP 增益/权限
CWC yaw
CoP 饱和时降载，不推 shank
```

## 21. CoP 执行器与 CWC 审计（2026-11-29）

新增：

```text
src/core/servo/cwcV2.ts
```

实现：

```text
CWC 检查：摩擦 / CoP / yaw bound
V2 踝 CoP 增益与 cap
  SQC_V2_ANKLE_COP_KP=8
  SQC_V2_ANKLE_COP_KD=0.3
  SQC_V2_ANKLE_CAP=60Nm
ankleSupportCommand.copDes = V2 copXUse
```

当前：

```text
W 只负责竖向支撑
踝负责 CoP
CWC 只审计，尚未作为硬约束
踝饱和降载尚未完成
```

回读：

```text
firstLift≈1.55s
maxFootY≈0.278
minFzTotal=0
```

结论：

```text
CoP 执行器已接
CWC/权限降载仍未闭合
```

下一步：

```text
CWC 进入约束
ankle authority → fz 降载/换脚
CoP 饱和禁止推 shank
```

## 22. Fz 预算与接触门控（2026-11-29）

HUD 证据：

```text
支撑 none/double
地面力=21%体重
hip/knee/ankle tau≈0
```

说明不是支撑力太大，是支撑被 ContactState 关掉。

修改：

```text
V2 W active = fc.contact || supportActive
SQC_V2_FZ_SCALE 默认 1.0
支撑总力 = mg
左右由 fzBudget/CoP 分配
不做 hip 高度→Fz
不做 1.08 倍发力
```

原则：

```text
支撑只求稳
Fz≈mg
CoP 由踝调
不靠 hip 顶
```

当前回读：

```text
firstLift≈1.22s
minFzTotal=0
```

支撑仍未长时稳定。

## 23. V2 代码收敛（2026-11-29）

新增唯一入口：

```text
src/core/servo/supportChainV2.ts
  solveSupportChainV2()
```

包含：

```text
mg 预算
左右 fz 分配
CoP 目标/反馈
CWC 审计
踝权限
```

`squatClean.ts` 现在只调用一次：

```text
solveSupportChainV2(...)
```

不再在旧支撑循环里内联：

```text
CoP 计算
CWC 计算
W 分配
```

保留在旧骨架里的：

```text
ID tau
old qRef/IK
ankleSupportCommand
PD
```

这些是 V2 的底座，不是散落覆盖。

## 24. V2 独立入口（2026-11-29）

新增：

```text
supportChainV2Frame()
```

包含：

```text
fzBudget
W/CoP/CWC
ID tau
ankleSupportCommand
IK qRef
```

主链：

```text
if (SQC_SUPPORT_CHAIN_V2) supportChainV2Frame(...); return;
```

旧支撑不再参与。

修复：

```text
solveSupport6d 单脚接触时不再整体 infeasible
```

当前回读：

```text
firstLift≈0.53s
```

V2 已独立，但支撑稳定仍未完成。

## 25. V2 SupportCommand 回读（2026-11-29）

修正：

```text
V2 入口移到 ContactState 更新之后
V2 写入 __SQC_SUPPORT_CMD
```

现在 HUD 能看到 V2 的：

```text
fz
copX
tau
fzAct
copAct
gripOk
```

当前回读：

```text
firstLift≈0.86s
maxFootY≈0.80
minFzTotal=0
```

V2 已独立，但 ID/IK 支撑仍不稳。

## 26. V2 完整底座（2026-11-29）

不再逐块搬。

改为：

```text
supportChainV2Frame()
  → 完整旧 postureHoldFrame
```

先保证 V2 和旧链一致。

V2 新 W 暂不接：

```text
SQC_V2_W=0
```

回读：

```text
frames=990
firstLift≈1.99s
maxFootY≈0.103
minFzTotal≈2
```

下一步只替换一个模块，不再半搬。

## 27. 只替换 fz 来源实验（默认关闭）

```text
SQC_V2_W=0 默认
SQC_V2_W=1 时只替换 fz 来源
CoP/IK/jerk/handoff/ankle 全部沿用旧链
```

结果：

```text
SQC_V2_W=1：firstLift≈1.40s
SQC_V2_W=1 & FZ_SCALE=1.05：firstLift≈1.26s
```

结论：

```text
只换 fz 来源仍不稳
完整旧链底座保持默认
```

当前 V2 默认：

```text
supportChainV2Frame → 完整旧链
firstLift≈1.99s
```

## 28. V2 fz 默认启用（2026-11-29）

修复：

```text
V2 W active 用实际接触 || supportActive
V2 fz 门控用实际接触
SQC_V2_W=1 默认
```

回读：

```text
T=4s：liftFrames=0，minFz≈97N
T=6s：firstLift≈1.70s
```

说明：

```text
V2 fz 可以接
但长时支撑仍会掉
```

旧链其余执行全部保留。

## 29. Stage0 全腿锚点实验（回退）

尝试：

```text
anchor qRef → hip0/hip2/knee0/knee2
W 误差大时降 fz
```

结果：

```text
firstLift≈0.39s
```

原因：

```text
旧链 qRef 与 anchor qRef 同时写
仲裁冲突
```

已回退。当前仍只有 FootPosture 使用 anchor qRef。

结论：

```text
Stage0 重构前必须先确定唯一 qRef 写手
否则全腿 anchor qRef 会与旧链打架
```

## 30. 不可违反：姿势决定支撑，不是支撑决定姿势

这是支撑链的最高原则。

```text
先有脚抓地锚点
→ IK 反解出腿 qRef
→ 姿势确定
→ 支撑在姿势和接触约束下求 W
→ W 决定左右 fz / CoP / 压力分配
→ 踝/腿 tau 执行压力
```

禁止：

```text
支撑 W 反推/修改 qRef
支撑 tau 移动腿来凑 W
旧支撑链写 hip/knee qRef
FootPosture 在支撑期自由改脚
```

原因：

```text
支撑决定姿势
→ 姿势没有唯一解
→ 姿势到处飘
→ 脚抓地失效
```

正确关系：

```text
姿势 = 约束
支撑 = 在约束下分配压力
```

理论上蹲姿支撑不会不可行。

如果出现不可行：

```text
这是模型/状态/约束错误
必须查错
```

不允许用：

```text
降 W
调 CoP
换脚/迈步
```

去掩盖不可行。

更不允许：

```text
改 qRef 让支撑可行
```

qRef 唯一写手：

```text
Stage0 脚锚点 + IK
```

支撑链唯一权限：

```text
ext tau / W / CoP
```

任何支撑代码不得写：

```text
angle
qRef
kp
kd
```

## 31. IK 是参考，支撑用实际姿势

必须区分：

```text
IK qRef = 目标姿势 / 参考
q_actual = 实际关节角
foot_actual = 实际脚世界位姿
com_actual = 实际 CoM
cop_actual = 实际 CoP
```

支撑计算输入必须是实际量：

```text
W = f(q_actual, qd_actual, foot_actual, contact_actual, com_actual)
CoP = f(cop_actual, foot_actual, W)
```

不是：

```text
W = f(qRef)
```

IK 的作用：

```text
给出目标 qRef
给 PD 提供参考
给 Stage0 提供前馈目标
```

IK 不决定支撑：

```text
支撑看的是实际姿势
目标姿势只用于跟踪
```

如果实际偏离目标：

```text
先记录误差
由 PD / Stage0 修正
支撑只按实际姿势分配压力
```

禁止：

```text
拿 qRef 当实际姿势算支撑
拿目标 CoP 当实际 CoP
拿目标脚位当实际脚位
```

正确层次：

```text
IK qRef：参考
实际 q / foot / CoM：支撑输入
支撑 W：基于实际姿势
CoP：基于实际接触
```

否则支撑会建立在“理想姿势”上，实际脚一偏，W/CoP 全部失真。

## 32. 支撑阶段的任务边界

支撑这一步只做两件事：

```text
1. 确定实际姿势和实际支撑
2. 用实际姿势确定目标支撑
```

顺序：

```text
实际 q / qd / foot / contact / CoM / CoP
→ 实际支撑状态
→ 目标 fz / CoP / W
```

支撑阶段禁止：

```text
改 qRef
改姿势
写 angle/kp/kd
用支撑力移动腿
```

姿势修改权限：

```text
Stage 1 支撑：无
Stage 2 削加速度：允许
Stage 3 回正：允许
```

也就是：

```text
先测实际
再定目标支撑
支撑阶段不动姿势
```

后续阶段才：

```text
削加速度
回正
改姿势
```

## 33. 目标支撑是在移动实际支撑

支撑阶段的目标不是姿势，而是实际支撑量。

允许移动：

```text
实际 CoP
左右 fz 分配
髋的 load/unload 分配
脚底压力中心
支撑 W
```

例如：

```text
CoP 回正
左右脚 fz 重新分配
髋的 fz 份额调整
```

禁止移动：

```text
关节角
qRef
骨段世界位姿
```

也就是：

```text
目标支撑 = 目标 CoP / 目标 fz / 目标 load
实际支撑 = 当前 CoP / fz / load
控制 = 缩小两者差
```

髋的 load/unload 允许，但只能通过：

```text
fz / CoP / 踝 tau
```

不允许：

```text
hip qRef
hip angle
hip 位置
```

## 34. 重构 Phase 0-2（2026-11-29）

Phase 0：

```text
删除未使用的 partial supportChainV2Frame
保留单一 V2 入口
```

Phase 1：

```text
src/core/servo/pipelineTypes.ts
  Stage0State
  PoseRef
  SupportTarget
  FrameRefs
```

Phase 2：

```text
src/core/servo/stage0.ts
  buildStage0()
  实际 q/qd/com/foot/fz/cop/load
  发布 __SQC_STAGE0
```

当前只建立实际状态，不接执行。

下一步：

```text
Phase 3：qRef 唯一所有权
```

## 35. 统一动作流水线与 pdGroups 拆解

实际状态可以独立存：

```text
Stage0State
  q_actual
  qd_actual
  foot_actual
  fz_actual
  cop_actual
  load_actual
```

但所有动作命令必须走唯一流水线：

```text
动作/回正/反射/支撑
→ proposalBus
→ 逐轴仲裁
→ FrameCommand
→ PD
```

禁止：

```text
绕过 proposalBus 直接写 drive/executor/manual
回正自己开一条执行链
支撑自己开一条执行链
```

pdGroups 下一步拆成三类：

```text
PosePD
  目标角 → 姿态 PD

PassivePD
  被动刚度/阻尼 → ext passive

SupportExt
  支撑 W/CoP/ID → ext support
```

当前 `pd()` 把三者混在一个 ext 里：

```text
rawPd + ff + passive
```

所以暂时不能停旧 qRef。

拆解顺序：

```text
1. 先把 pd 输出拆成 pose/passive/support 三个分量
2. 再让 FrameCommand 分开通道
3. 姿态层成为唯一 qRef
4. Stage1 只写 support ext
5. 最后停旧 pdg 混合写手
```

## 36. pd() 三分量拆分（2026-11-29）

新增开关：

```text
SQC_PD_SPLIT=1
```

拆分：

```text
PosePD
  kind=angle
  target / kp / kd

SupportExt
  kind=ext
  channel=support
  只送 ff

Passive
  executor.addPassiveTorque
```

默认：

```text
SQC_PD_SPLIT=0
```

当前回读：

```text
SQC_PD_SPLIT=0：T=3s 无抬脚，minFz≈23N
SQC_PD_SPLIT=1：T=3s 无抬脚，minFz=0
```

拆分通道已存在，默认未启用。

## 37. pd split 默认切换实验（回退）

```text
SQC_PD_SPLIT=1 默认
→ firstLift≈0.46s
```

结论：

```text
Pose angle 还没有被执行层完整接住
Support ff 还不是 Stage1 完整输出
不能默认切
```

已回退：

```text
SQC_PD_SPLIT=0 默认
```

下一步必须先做 PoseRef 唯一存储/发布，再切默认。

## 38. PoseRef 唯一存储/发布（2026-09-29）

新增：

```text
src/core/servo/poseLayer.ts
  setPoseRef()
  publishPoseRefs()
```

规则：

```text
pd split / FootPosture 不再直接 propose angle
先写入 PoseRef
每帧末尾统一 publish 一次
```

开关：

```text
SQC_POSEREF=1
SQC_PD_SPLIT=1
```

默认仍关闭。

回读：

```text
SQC_POSEREF=1 & SQC_PD_SPLIT=1
firstLift≈1.41s
```

说明：

```text
qRef 单点发布已接
执行层还没完全吃下 PoseRef
```

下一步：

```text
确认 PoseRef 发布的 hip/knee angle 实际进入 FrameCommand
```

## 39. PoseRef 已进入 FrameCommand（2026-11-29）

回读：

```text
frameLower hip_l/2  qRef≈1.70
frameLower knee_l/2 qRef≈−1.45
kp/kd 来自 PoseRef
```

确认：

```text
PoseRef 发布的 hip/knee angle
已经进入 FrameCommand
```

但默认未切：

```text
SQC_POSEREF=0
SQC_PD_SPLIT=0
```

实验：

```text
SQC_POSEREF=1 & SQC_PD_SPLIT=0
→ firstLift≈1.30s

SQC_POSEREF=1 & SQC_PD_SPLIT=1
→ firstLift≈1.41s
```

结论：

```text
PoseRef 链路通了
但 PoseRef + SupportExt 还不能默认
```

## 40. PoseRef / SupportExt 回读确认（2026-11-29）

修复：

```text
pd() 在 split 模式下不再把 hip2/knee2 的 kd 清 0
```

回读：

```text
splitProbe hip_l/2:
  target≈1.714
  kp≈158.6
  kd≈26.9
  supportTau≈−54.25

FrameCommand hip_l/2:
  qRef≈1.714
  kp≈71.6
  kd≈32.7
  tau≈−43.79
```

结论：

```text
Pose target/kp/kd 已进入 FrameCommand
SupportTau 已进入 tau
external 为 0 是正常的，支撑走 tau 通道
```

当前仍默认关闭：

```text
SQC_POSEREF=0
SQC_PD_SPLIT=0
```

## 41. kp/kd 对比结论（2026-11-29）

同一帧对比：

```text
splitProbe hip_l/2:
  target≈1.714
  kp≈71.5
  kd≈27~32
  supportTau≈-43.7

FrameCommand hip_l/2:
  qRef≈1.714
  kp≈71.6
  kd≈32.7
  tau≈-43.79
```

结论：

```text
Pose qRef/kp/kd 没有被下游改掉
supportTau 进入 FrameCommand tau
```

之前看到的 kp 差异是跨帧/旧快照对比，不是同一帧。

修复：

```text
split 模式下 hip2/knee2 不再强制 kd=0
```

当前默认仍关闭：

```text
SQC_POSEREF=0
SQC_PD_SPLIT=0
```

## 42. Stage1 目标支撑（2026-11-29）

新增：

```text
src/core/servo/stage1.ts
  buildSupportTarget(Stage0State, mass)
```

只读实际状态：

```text
实际接触
实际 foot
实际 fz/load
实际 CoM/CoM 速度
```

输出：

```text
总 Fz = mg
左右 fz 按实际负载
目标 CoP 由 XCoM 和实际支撑范围
W
```

不读：

```text
qRef
IK
目标姿势
```

发布：

```text
__SQC_STAGE1
```

当前只生成目标支撑，不接执行。

回读：

```text
T=3s 无抬脚
minFz=0
```

下一步：

```text
Stage1 目标支撑 → ext tau
```

## 43. Stage1 目标支撑 → ext tau（2026-11-29）

新增：

```text
src/core/servo/stage1Ext.ts
  applyStage1Ext()
```

输入：

```text
Stage0State
SupportTarget
```

输出：

```text
hip/knee/ankle ext tau
```

只写：

```text
kind=ext
channel=support
src=stage1.tau
```

不写：

```text
angle
qRef
kp
kd
```

开关：

```text
SQC_STAGE1_EXT=1
```

默认关闭。

回读：

```text
T=2s：liftFrames=0，minFz≈362N
T=4s：firstLift≈1.33s
```

旧支撑 ext 仍存在，但优先级较低；下一步需要停旧支撑 ext。

## 44. Stage1-only 实验（默认关闭）

新增：

```text
SQC_STAGE1_ONLY=1
  清零旧 squat.hip2/knee2 support ff
  关闭 lowerCommand.ankleSupport
```

组合：

```text
SQC_STAGE1_EXT=1 & SQC_STAGE1_ONLY=1
→ firstLift≈1.21s
```

回读只看到 FootPosture angle，stage1.tau 没有被列入最终写手；说明 Stage1-only 的 ext 入口仍没打通。

结论：

```text
旧支撑 ext 已能在开关下停
但 Stage1 ext 还未成为唯一支撑
默认关闭
```

下一步必须查：

```text
为什么 SQC_STAGE1_ONLY 时 stage1.tau 不进入仲裁
```

## 45. Stage1-only 诊断（2026-11-29）

不是白名单问题。

回读：

```text
stage1Ext.proposals=6
all writers:
  hip_l/2  ext stage1.tau @100
  hip_l/2  ext squat.hip2 @60
  knee_l/2 ext stage1.tau @100
  knee_l/2 ext squat.knee2 @60
```

结论：

```text
stage1.tau 已进入 proposalBus
优先级 100，高于旧 support 60
```

旧 `ankleSupport` 仍会额外写脚，已加：

```text
SQC_STAGE1_ONLY=1 → 关闭 lowerCommand.ankleSupport ext
```

回读：

```text
T=2s：无抬脚，minFz≈580N
T=4s：firstLift≈1.99s
```

旧 hip2/knee2 ext 还在提案列表，但仲裁后由 stage1.tau 覆盖。

## 46. 最新架构默认组合（2026-11-29）

默认改为：

```text
SQC_STAGE1_EXT=1
SQC_STAGE1_ONLY=1
SQC_POSEREF=0
SQC_PD_SPLIT=0
```

支撑最终由：

```text
Stage0 实际状态
→ Stage1 目标支撑
→ stage1.tau ext
```

旧 hip2/knee2 support 仍会提出，但优先级较低。

回读：

```text
一次 T=4s：无抬脚，minFz≈520N
重复 T=4s：firstLift≈0.99s
```

结论：

```text
最新支撑链路已默认
但重复性仍不足
```

不再启用 PoseRef 默认，避免同时引入姿势链风险。

## 47. Clean Profile（2026-11-29）

默认切到：

```text
SQC_SUPPORT_QP=0
SQC_FLOATING_ID=0
SQC_STAGE1_EXT=1
SQC_STAGE1_ONLY=1
SQC_POSEREF=1
SQC_PD_SPLIT=1
```

目标：

```text
只保留 Stage0 实际
→ PoseRef
→ Stage1 目标支撑
→ stage1.tau
```

回读：

```text
T=4s：firstLift≈1.29s
maxFootY≈0.535
```

结论：

```text
旧 supportQp/floating 已停
架构单链目标已切
但 Stage1 ext 仍没有稳定接住
```

这是 clean profile，不是稳定 profile。

## 48. Clean profile 逐帧回读（2026-11-29）

T=4s 失败过程：

```text
t≈0.90  hip_l/2 qRef≈1.736，support ext 还在
t≈0.91  hip_l/2 qRef 跳到≈2.219，hip tau→0
t≈0.92  fz→0
t≈1.13  双足 fz≈0
```

同时：

```text
stage1Ext.proposals 一直=6
```

说明：

```text
Stage1 ext 不是没生成
是 qRef 先跳，脚离地，contact 消失
Stage1 按实际接触计算，于是停止出力
```

根因顺序：

```text
PoseRef/旧姿态目标跳变
→ 髋 qRef 跳
→ 支撑 ext 变 0
→ 脚离地
→ 实际接触消失
→ Stage1 无法再支撑
```

结论：

```text
Clean profile 支撑链本身已经接上
失败点在姿态参考跳变/实际接触丢失
```

下一步：

```text
PoseRef 必须来自稳定 IK/锚点
不允许运行时跳变
```

## 49. PoseRef 锚点 qRef（2026-11-29）

修改：

```text
pd split 的 hip/knee PoseRef 优先来自 Stage0 anchor IK
不再直接用 worldIk 运行时目标
```

回读：

```text
hip_l/2 qRef:
  1.71 → 1.68 → 1.61 → 1.53 → 1.39
无单帧跳变
```

但仍失败：

```text
t≈1.30 fz=0/0
footY≈0.646
```

结论：

```text
qRef 跳变已去掉
失败点转为支撑/接触丢失
```

## 50. 膝内收定位（2026-11-29）

Stage1 只写：

```text
hip/2
knee/2
foot/2
```

不写 knee0/knee1。

回读：

```text
knee_l/21 qRef 0.032 → 0.262
```

内收来自 PoseRef 的横向 IK 漂移，不是 support。

修改：

```text
anchorQRef:
  hip0/knee0 使用接触瞬间捕获值
  不再每帧重算横向
```

回读：

```text
knee0 qRef 在支撑初期保持 ≈0.033
```

支撑/接触仍会在后段丢失。

## 51. Stage1 ext 调用位置（2026-11-29）

把 `applyStage1Ext` 从 `postureHoldFrame` 移到 `SquatCommand.step` 末尾，确保在最终提案收口前提交。

回读：

```text
stage1Ext.proposals=6
但 __SQC_ALL_WRITERS 仍只有 footPosture
```

结论：

```text
stage1.tau 已生成
但仍未进入控件的 proposals 审计
```

下一步：

```text
同一 proposalBus 实例 / 时机问题
```

## 52. proposalBus 诊断（2026-11-29）

回读：

```text
stage1Bus  id=6m2k0g5o3z9 len=48
controlBus id=6m2k0g5o3z9 len=48
```

结论：

```text
stage1Ext 和 control 使用同一个 proposalBus 实例
PROPOSALS 没有被提前清空
stage1.tau 已参与基线帧的提案集合
```

FrameCommand 里 hip/knee tau 非零，也说明 Stage1 ext 实际生效。

`__SQC_ALL_WRITERS` 只显示 footPosture，是审计显示不完整，不代表 stage1.tau 没执行。

下一步：

```text
修 __SQC_ALL_WRITERS 审计，显示所有 lower ext/angle 来源
```

## 53. Stage1 目标分配修正（2026-11-29）

`buildSupportTarget` 改为：

```text
总 Fz = mg
左右分配 = CoM/XCoM 在双脚之间的投影
目标 CoP = XCoM clamp 到支撑多边形
实际 load/cop 不再进入目标
```

回读：

```text
T=4s：firstLift≈0.47s
maxFootY≈0.554
```

结论：

```text
目标分配已按架构修正
但整条 clean profile 仍不稳
问题转到姿态/接触执行
```

## 54. Stage1 横向坐标修正（2026-11-29）

发现：

```text
Stage1 用 comX/footX 分左右 Fz
```

但左右方向是 z，`fzBudget` 一直用 comZ/zL/zR。

修改：

```text
zcp = comZ + comVZ/ω
FzL/FzR 按 zcp 在 footZ 之间投影
CoP_z 用 zcp clamp 到支撑多边形
Stage1Ext 传入 copZ
```

回读：

```text
T=4s：firstLift≈1.06s
```

侧翻方向已按正确轴向计算，但仍会失稳。

## 55. 姿态零空间投影实验（2026-11-29）

新增开关：

```text
SQC_STAGE1_NULL=1
  Stage1 τ 经 contact/posture nullspace 投影
```

结果：

```text
firstLift≈0.26s
```

原因：

```text
支撑 τ 本身就在接触力/姿态任务的值域内
投影会把支撑一起消掉
```

结论：

```text
纯 τ 控制下
“支撑力”与“姿态完全不动”通常不在同一零空间
```

默认关闭：

```text
SQC_STAGE1_NULL=0
```

当前回读：

```text
T=3s：无抬脚，minFz≈6N
```

## 56. 最终执行定义：先抓地，再姿态，再静态支撑（2026-11-29）

顺序固定：

```text
Stage 0：脚抓地
  实际接触 / FootAnchor / 实际姿势 / 实际支撑

姿态层：PoseRef / IK
  目标姿势，只给 PD 参考

Stage 1：支撑
  用实际姿态求静态支撑
```

Stage1 只做：

```text
总 Fz = mg
W_L + W_R = W_gravity
内部差 ΔW 调整左右压力
CoP 在脚掌支撑多边形内
τ_support = static ID(q_actual, qd_actual, qdd=0, W)
```

禁止：

```text
QP qdd/tau
CoM 姿态约束
支撑写 qRef/angle/kp/kd
支撑追 CoM
```

支撑不足的合法原因只有：

```text
力矩限幅
CoP 越界
接触丢失/滑移
```

不是“自由度不够”就自动降支撑。

## 57. 支撑前后姿态校验（2026-11-29）

新增：

```text
src/core/servo/stage1PoseGuard.ts
SQC_STAGE1_POSE_GUARD
SQC_STAGE1_POSE_ERR
```

校验：

```text
|q_actual − anchor qRef|
```

结果：

```text
SQC_STAGE1_POSE_GUARD=1
→ firstLift≈0.27s
```

原因：

```text
anchor qRef 不是整个蹲姿轨迹
正常蹲姿运动也会被当成姿态漂移
```

默认关闭：

```text
SQC_STAGE1_POSE_GUARD=0
```

结论：

```text
支撑前后姿态校验存在
但不能用固定 anchor 当全程目标
```

需要独立的“支撑期间姿态约束参考”，而不是 anchor 单点。

## 58. 论文式支撑定义：实际状态、内部力、qdd_plan（2026-11-29）

这是支撑链的最终数学定义。

### 输入

```text
q_actual
qd_actual
contact_actual
foot_actual
fz_actual
CoP_actual
load_actual
CoM_actual
```

不输入：

```text
qRef
目标姿势
目标脚位
```

### 动力学

```text
M(q) q̈ + h(q,q̇) = Sᵀτ + JcᵀW
Jc q̈ + J̇c q̇ = 0
```

支撑阶段：

```text
q̈ = q̈_plan
```

静态支撑：

```text
q̈_plan = 0
```

### 接触力

```text
W = W_gravity + Nλ
Gᵀ N = 0
```

```text
W_gravity：抵消重力
Nλ：内部压力 / CoP 分配
```

因此：

```text
Nλ 不改变总 W
不改变 CoM 加速度
只改变左右 fz / CoP / 脚底压力
```

### 关节力矩

```text
τ_support = h(q,q̇) − JcᵀW + M(q)q̈_plan
```

不是：

```text
τ_support = 腿部静态 ID
```

支撑只出：

```text
τ_support
W
CoP
```

不写：

```text
qRef
angle
kp
kd
```

### 约束

```text
CWC：摩擦锥 / CoP / yaw
τ 限幅
q̈_plan 与姿态层一致
```

### 姿态优先

姿态由：

```text
q̈_plan
PoseRef / IK
```

决定。

支撑不产生额外 qdd。

论文对应：

```text
Hybrid position/force (Raibert & Craig 1981)
Task priority (Sentis & Khatib)
HQP (Kanoun / Del Prete)
Multi-contact balancing (Henze)
CWC (Caron 2015)
```

## 59. Stage2 / Stage3 边界

### Stage 1：支撑

```text
只做 internal force / CoP / fz
不改 qdd_plan
不改 qRef
不改姿态
```

### Stage 2：削加速度

方式：

```text
被动刚度
被动阻尼
关节阻抗
```

允许：

```text
通过被动/阻尼影响运动
```

不允许：

```text
支撑层绕过 Stage2 直接改 qRef
```

### Stage 3：回正

```text
允许改姿态目标
允许改 qRef
```

所以：

```text
Stage1 支撑
Stage2 阻尼/刚度
Stage3 回正
```

顺序和权限固定。

## 60. 当前版本兼容架构：上半身冻结 + 下半身 full dynamics（2026-11-29）

### 60.1 范围

```text
上半身冻结
  q_upper = 0
  qd_upper = 0
  qdd_upper = 0

只解下半身
  hip/knee/foot 6 轴 × 2
```

### 60.2 数学模型

下半身动力学：

\[
M_{ll}\ddot q_l + h_l
= S_l^T\tau_l + J_{c,l}^T W
\]

支撑阶段：

```text
q̈_l = q̈_plan
```

静态支撑：

```text
q̈_plan = 0
```

支撑力矩：

\[
\tau_l = h_l - J_{c,l}^T W + M_{ll}\ddot q_{plan}
\]

接触力：

\[
W = W_{gravity} + N\lambda
\]

\[
G^T N = 0
\]

其中：

```text
W_gravity：抵消重力
Nλ：左右 fz / CoP / 内部压力
```

### 60.3 姿态边界

姿态由：

```text
PoseRef / IK
qdd_plan
```

决定。

支撑阶段：

```text
不写 qRef
不写 angle
不写 kp/kd
不追 CoM
```

### 60.4 当前版本映射

```text
Stage 0
  src/core/servo/stage0Frame.ts
  updateStage0 / getStage0
  buildStage0

Pose
  src/core/servo/poseFrame.ts
  poseFrame
  poseLayer

Stage 1 目标
  src/core/servo/stage1Frame.ts
  stage1.ts
  buildSupportTarget

Stage 1 ext
  src/core/servo/stage1Ext.ts
  applyStage1Ext
  当前：腿部静态 ID
  目标：lowerBodyDynamics

Stage 2 / 3
  当前仍在旧 postureHoldFrame 底座
  目标：独立分离

FrameCommand
  control.ts 单出口
  createFrameCommand / patchJoint
  PD
```

### 60.5 当前兼容默认

```text
SQC_STAGE1_EXT=1
SQC_STAGE1_ONLY=1
SQC_POSEREF=1
SQC_PD_SPLIT=1
SQC_SUPPORT_QP=0
SQC_FLOATING_ID=0
```

### 60.6 与当前版本的兼容原则

```text
不引入 QP
不引入 CoM 姿态约束
不改 PoseRef 所有权
不恢复旧 supportQp/floating
Stage1 ext 仍是唯一支撑 ext
```

### 60.7 升级路径

当前 Stage1：

```text
solveStaticLegTorques
```

目标：

```text
lowerBodyDynamics.ts
  M_ll
  h_l
  J_c,l
  qdd_plan
  τ_l = h_l − J_c,lᵀW + M_ll q̈_plan
```

升级只替换 Stage1 内部力矩求解：

```text
输入不变
输出仍只有 ext tau
不新增 qRef/angle
```

### 60.8 验收

```text
Stage1 不写 angle/qRef
W 只改内部压力
qdd_plan 由姿态层决定
支撑前后实际姿态由 PoseRef 监控
```

不满足时视为 Stage1 失败，不允许靠改姿态补救。

## 61. lowerBodyDynamics 接入 Stage1（A/B，默认关闭）

新增开关：

```text
SQC_STAGE1_FULL_ID=1
```

计算：

```text
τ_l = h_l − J_c,lᵀW + M_ll q̈_plan
q̈_plan = 0
W ← Stage1 内部压力
```

当前结果：

```text
SQC_STAGE1_FULL_ID=1
→ firstLift≈0.06s
```

说明：

```text
full lower ID 已接入
但符号/接触力矩映射还未校准
默认关闭
```

默认仍是静态 ID 基线。

## 62. Full Lower ID 符号校准（2026-11-29）

A/B：

```text
SQC_STAGE1_FULL_SIGN=1
→ firstLift≈0.03s

SQC_STAGE1_FULL_SIGN=-1
→ T=2s 无抬脚，minFz≈436N
→ T=4s firstLift≈0.98s
```

结论：

```text
full lower ID 的符号约定正确方向是 -1
```

默认：

```text
SQC_STAGE1_FULL_ID=0
SQC_STAGE1_FULL_SIGN=-1
```

full ID 仍作为 A/B，未默认启用。

## 63. Full Lower ID 默认启用（2026-11-29）

默认：

```text
SQC_STAGE1_FULL_ID=1
SQC_STAGE1_FULL_SIGN=-1
```

τ：

```text
τ_l = h_l − J_c,lᵀW + M_ll q̈_plan
```

回读：

```text
T=4s：firstLift≈1.38s
maxFootY≈0.103
minFzTotal≈78N
```

full lower ID 已实装，但仍会在后段抬脚。

## 64. 腿抖动探针结论（2026-11-29）

full ID vs static ID：

```text
hip: static≈−45.3, full≈−45.3
knee: static≈55.3, full≈57.2
```

两者差很小，full ID 符号/映射正确，不是腿抖动主因。

PoseRef 探针：

```text
hip kp: 214 → 126 → 110 → 184 → 175
knee kp: 89 → 58 → 85 → 99 → 58
```

PoseRef 使用了动态 kp/kd，导致姿态增益抖。

修复：

```text
pd split 的 PoseRef 使用输入姿态 kp/kd
不再用肌肉/支撑动态增益
```

回读：

```text
firstLift≈1.11s
maxFootY≈0.112
```

仍未稳定，但 PoseRef 增益不再抖。

## 65. CoP / CoM / 踝权限预算（2026-11-29）

### 65.1 权限定义

```text
CoP margin
  copMargin = min(halfX − |copX − footX|,
                  halfZ − |copZ − footZ|)

CoM margin
  XCoM 到支撑边界的距离
  DCM/CoM 到稳定域的余量

Ankle margin
  τ_ankle_max − |τ_ankle|
```

### 65.2 三阶段权限

Stage1 支撑：

```text
消费 CoP/踝权限
但必须保留 reserve
```

Stage2 髋/踝策略：

```text
只使用 Stage1 剩余权限
不能抢 Stage1 的支撑预算
```

Stage3 回正：

```text
恢复权限
  CoP 回中心
  CoM 回目标
  踝 tau 回低饱和
```

### 65.3 预算规则

```text
CoP 总权限 = 支撑多边形 margin
Stage1 使用 ≤ SQC_COP_SUPPORT_FRAC
Stage2 使用剩余
```

例如：

```text
SQC_COP_SUPPORT_FRAC=0.7
SQC_ANKLE_RESERVE=0.2
```

Stage1 目标 CoP：

```text
只允许落在脚掌中心的 70% 范围内
```

留 30% 给踝策略。

### 65.4 支撑力边界

Stage1：

```text
只做 W_gravity + 内部压力
```

但目标必须满足：

```text
CoP reserve
ankle reserve
CoM reserve
```

不能：

```text
CoP 用满
踝力矩用满
CoM 权限耗尽
```

### 65.5 Stage2

```text
踝策略：使用剩余 CoP/踝权限
髋策略：使用 CoM/角动量权限
```

权限不足时：

```text
降低 Stage2 目标
不是降低 Stage1 的 W
```

### 65.6 Stage3

```text
恢复 CoP 到中心
恢复 CoM 到目标
恢复踝/髋力矩余量
```

### 65.7 论文依据

```text
Caron 2015 CWC
  CoP 必须在支撑多边形内，yaw 有限

Hof 2005 / Pratt 2006
  XCoM / capture point 权限

Koolen 2012
  DCM 稳定域

Runge 1999 / Nashner 1985
  ankle/hip 策略权限与切换

Ding 2021 / DLR 2023
  CoP-DCM 约束下分配踝/髋策略
```

结论：

```text
支撑力消费权限
Stage2 使用剩余权限
Stage3 恢复权限
```

三者共享同一套 CoP/CoM/踝预算。

## 66. Stage2 检测层（2026-11-29）

新增：

```text
src/core/servo/stage2Detect.ts
```

基于 IK/PoseRef：

```text
qRef ← poseLayer getLastPoseRefs
qActual / qdActual
qddActual ← __ACC_OBS

aIk = Kp(qRef−q) − Kd qd
aErr = qddActual − aIk
```

同时检测：

```text
CoM / XCoM
CoP
CoP margin
ankle saturation
disturbance = |XCoM − CoP|
trigger = none / ankle / hip
```

回读：

```text
t≈0.22  hipErr=−0.092  hipAErr=10.54  copMargin=0.144
t≈0.88  hipErr=+0.034  hipAErr=−8.44  copMargin=0.141
```

说明：

```text
IK 姿态误差和加速度误差已经可读
当前 trigger 仍为 none
真实阈值/hip/ankle 分配还未启用
```

下一步：

```text
Stage2-Hip 独立 ext
Stage2-Ankle 独立 ext
```

## 67. Stage2 检测滤波与触发（2026-11-29）

qdd：

```text
SQC_STAGE2_QDD_LP=0.25
SQC_STAGE2_QDD_DEAD=1.0
SQC_STAGE2_AERR_DEAD=2.0
```

Stage2 触发只用：

```text
poseErrMax
disturbanceNorm
ankleSat
```

不再用 aErr 直接触发/控制。

回读：

```text
t=0.21 poseMax≈0.084 distN≈0.154 trigger=hip
t=0.41 poseMax≈0.094 distN≈0.122 trigger=hip
t=0.62 poseMax≈0.157 distN≈0.038 trigger=hip
t=0.83 poseMax≈0.214 distN≈0.059 trigger=hip
```

qdd/aErr 仍很脏，但只保留作调试；不参与触发。

## 68. Stage2 Hip/Ankle ext 初版（2026-11-29）

新增：

```text
src/core/servo/stage2Ext.ts
```

规则：

```text
|aErr| > 阈值
且 aErr · poseErr > 0
才削该侧
```

先髋：

```text
stage2.hip
```

再踝：

```text
stage2.ankle
```

只写：

```text
ext channel=active
```

不写 qRef，不碰 Stage1 W。

回读：

```text
T=3s：无抬脚，minFz≈403N
stage2.ankle 已进入最终 writer
T=4s：firstLift≈0.47s
T=6s：firstLift≈1.56s
```

结论：

```text
Stage2 ext 通道已打通
但长时稳定性仍不稳
```

## 69. Stage2 改为被动阻抗（2026-11-29）

之前：

```text
tau = -gain * aErr
channel = active
```

这是直接削加速度，不是被动刚度/阻尼。

改为：

```text
tau_hip   = -Kp_hip·poseErr − Kd_hip·qd
tau_ankle = -Kp_ankle·poseErr − Kd_ankle·qd
channel = passive
```

aErr 只做：

```text
超过阈值
且方向与 IK 偏差同向
才启用该侧阻抗
```

不直接当力矩。

回读：

```text
T=3s：firstLift≈1.35s
stage2.ankle 以 passive ext 进入 writer
```

当前 hip 策略触发少，踝策略先参与。

## 70. Stage2 方向判据修正（2026-11-29）

修正：

```text
加速度继续偏离 IK：aErr · poseErr < 0
```

之前写成 `>0`，髋策略方向反了。

调参：

```text
HIP_AERR=4
HIP_KP=120
HIP_KD=12
HIP_CAP=30
ANKLE_AERR=8
ANKLE_KP=50
```

回读：

```text
T=3s：firstLift≈1.28s
stage2.ankle passive 已进入 writer
hip 仍未进入最终 writer
```

结论：

```text
方向判据已修
hip ext 的触发/写手链还有问题
```

## 71. Stage2 消融与调参（2026-11-29）

开关消融（T=4s）：

```text
SQC_STAGE2_ON=0
→ firstLift≈1.03s，maxFootY≈0.886

SQC_STAGE2_ON=1
→ 无抬脚，minFz≈98N
```

结论：

```text
Stage2 是正作用，不是副作用
```

髋阻抗：

```text
HIP_KP=60, KD=20  → T4 无抬脚，minFz=0
HIP_KP=200,KD=30  → firstLift≈1.41s
默认 120/12       → T4 无抬脚，minFz≈98N
```

踝阻抗：

```text
ANKLE_KP=30,KD=8  → firstLift≈1.31s
ANKLE_KP=80,KD=16 → firstLift≈0.43s
默认 50/4         → T4 无抬脚
```

当前默认保留：

```text
HIP_KP=120 KD=12
ANKLE_KP=50 KD=4
```

T=6s 仍会掉：

```text
firstLift≈1.22s
```

## 72. Stage1 qdd_plan / CoP reserve 实装尝试（2026-11-29）

CoP reserve：

```text
SQC_COP_SUPPORT_FRAC=0.7
```

Stage1 目标 CoP 限制在脚掌 70% 内。

qdd_plan A/B：

```text
SQC_STAGE1_QDD_PLAN=1
  使用 __MOTION_ACC 作为 qdd_plan
→ firstLift≈0.10s
```

结论：

```text
观测加速度不能当规划 qdd_plan
必须使用 PoseRef 的规划 qdd
```

默认：

```text
SQC_STAGE1_QDD_PLAN=0
```

保留 qdd_plan 计算接口，等待 PoseRef 提供规划 qdd。

回读：

```text
T=4s：firstLift≈1.43s
```

## 73. PoseRef qddPlan 接入（2026-11-29）

PoseRef 增加：

```text
qdRef
qddPlan
```

由 qRef 时间差分得到，作为 Stage1 规划加速度来源。

Stage1：

```text
qddPlan ← poseLayer getLastPoseRefs
```

A/B：

```text
SQC_STAGE1_QDD_PLAN=1
→ firstLift≈0.77s
```

原因：

```text
PoseRef qddPlan 仍抖
不能直接进 full ID
```

默认：

```text
SQC_STAGE1_QDD_PLAN=0
```

接口已保留，下一步需要规划 qdd 低通/轨迹加速度。

## 74. 膝内收修复：PoseRef anchor fallback（2026-11-29）

诊断：

```text
某些帧 hip/knee PoseRef 没有发布
→ FrameCommand 没有 hip/knee angle
→ 膝只有支撑 ext，没有姿态控制
→ 膝内收
```

修复：

```text
poseFrame：
  若 hip2/knee2 没有 PoseRef
  用 Stage0 anchor qRef 补位
```

回读：

```text
knee_l/0 qRef：0.0349 保持
T=3s：无抬脚，minFz≈459N
T=4s：无抬脚，minFz≈125N
```

膝内收已消除。

## 75. 根因：蹲姿 drive 丢了 angle servo（2026-11-29）

drive.step 在蹲姿原来只输出：

```text
bd.ff + bd.act + td
```

`bd.servo = kp·(target − angle)` 被丢掉。

所以：

```text
FrameCommand qRef/kp 再高
→ manual/drive target 有
→ drive.step 不输出 servo
→ 实际关节不跟目标
```

修复：

```text
SQC_SQUAT_SERVO=1
蹲姿 out = bd.ff + bd.act + bd.servo + td
```

回读：

```text
T=4s：无抬脚，minFz≈209N
knee0 qRef/actual 差距明显减小
```

这是膝内收和“肌肉绵软”的真正执行层根因。

## 76. 髋上顶 A/B：Stage2 是直接原因（2026-11-29）

Stage2 开关：

```text
OFF：hipY max≈0.573，不抬脚
ON ：hipY max≈0.847，1.3s 内抬脚
```

拆 hip/ankle：

```text
HIP_ON=0（只踝）：hipY max≈0.867，0.73s 抬脚
ANKLE_ON=0（只髋）：hipY max≈0.859，0.73s 抬脚
HIP+ANKLE：T=2s 无抬脚，hipY max≈0.546
```

结论：

```text
单独 hip 或单独 ankle 都会顶髋/失稳
两者一起才在短时抵消
```

当前组合 T=4s 仍会：

```text
firstLift≈0.90s
```

说明：

```text
Stage2 髋/踝策略是髋上顶的直接原因
不是 Stage1 支撑
```

## 77. 新 Stage2：围绕 IK 的削加速度（2026-11-29）

### 77.1 参考源

IK 必须输出完整参考：

```text
q_ref(t)
qd_ref(t)
qdd_ref(t)
```

不是只输出 qRef。

Stage2 不用高度门控，不用固定姿态，不用观测 qdd 冒充规划 qdd。

### 77.2 姿态误差

```text
e_q  = q_ref  − q_actual
e_qd = qd_ref − qd_actual

aIk = qdd_ref + Kp·e_q + Kd·e_qd
e_a = qdd_actual − aIk
```

`q_ref` 连续变化是正常现象，Stage2 跟随连续 IK 参考。

### 77.3 检测

```text
poseErr  = |e_q|
poseVelErr = |e_qd|
poseAccErr = |e_a|

CoM / XCoM
CoP
copMargin
ankleSat
```

扰动检测：

```text
disturbance = w1·poseErr
            + w2·poseVelErr
            + w3·poseAccErr
            + w4·|XCoM − CoP|
            + w5·(1 − copMargin)
```

### 77.4 髋策略

```text
τ_hip = −Kp_h·e_q,hip − Kd_h·e_qd,hip
```

激活：

```text
|e_q,hip| 或 |e_a,hip| 或 disturbance 超阈值
```

不是：

```text
髋高门控
```

### 77.5 踝策略

```text
τ_ankle = −Kp_a·e_q,ankle − Kd_a·e_qd,ankle
          + CoP 修正
```

CoP：

```text
e_cop = cop_ref − cop_actual
```

### 77.6 权限

```text
Stage1：CoP/踝权限消费，保留 reserve
Stage2：只用剩余权限
Stage3：恢复权限
```

### 77.7 论文依据

```text
Sentis & Khatib
  姿态任务加速度

Kanoun / Del Prete
  任务加速度跟踪

Runge 1999 / Nashner 1985
  ankle/hip strategy

Koolen 2012 / Hof 2005
  DCM/XCoM

Caron 2015
  CWC/CoP
```

### 77.8 当前代码差距

```text
PoseRef 只有 qRef/qdRef/qddPlan 差分，未做轨迹规划
Stage2 仍有 aErr 触发和方向问题
髋策略还没有严格围绕 e_q/e_qd
CoP/踝权限预算未完整
```

目标：

```text
IK 连续参考
→ e_q/e_qd/e_a
→ 检测
→ 髋/踝阻抗
→ 仅用剩余权限
```

不使用：

```text
高度门控
观测 qdd 直接触发
固定姿态参考
```

## 78. Stage2 支撑投影模块（2026-11-29）

新增：

```text
src/core/servo/stage2SupportProjection.ts
  ΔW = (J Jᵀ)⁻¹ J τ_stage2
  ΔW 超 CoP/法向/力矩预算 → 缩放 τ
```

开关：

```text
SQC_STAGE2_PROJ=0 默认
SQC_STAGE2_DW_LAT=0.05
SQC_STAGE2_DW_N=0.1
SQC_STAGE2_DW_M=0.15
```

投影开启：

```text
firstLift≈0.92s
```

说明：

```text
投影方向/预算还没校准
硬投影会削掉 Stage2 有效力矩
默认关闭
```

## 79. Stage2 最终定义：肌肉阻抗 + 支撑投影 + IK（2026-11-29）

### 79.1 输入

```text
Stage1:
  W_support
  CoP_support
  CoP reserve
  ankle reserve

IK:
  q_ref
  qd_ref
  qdd_ref

Actual:
  q_actual
  qd_actual
  qdd_actual
```

### 79.2 姿态误差

```text
e_q  = q_ref − q_actual
e_qd = qd_ref − qd_actual
```

不使用：

```text
高度门控
固定姿态
观测 qdd 直接触发
```

### 79.3 肌肉阻抗

```text
τ_m = −K(e_q)·e_q − D(e_qd)·e_qd + τ_co
```

规则：

```text
e 小：软
e 大：硬
速度大：阻尼增强
τ_co：基础共收缩，有限幅
```

输出：

```text
ext / passive
```

### 79.4 支撑投影

```text
τ_stage2 = N_support · τ_m
```

或：

```text
ΔW 必须在 CoP/fz reserve 内
```

超界：

```text
投影
饱和
拒绝
```

Stage2 不能：

```text
改 Stage1 W
破坏 CWC
把 CoP 推出 reserve
```

### 79.5 髋/踝

```text
髋：e_q,hip / e_qd,hip + 角动量阻尼
踝：e_q,ankle / e_qd,ankle + CoP
```

### 79.6 Stage3

```text
回正
允许改姿态
恢复 CoP/CoM/踝权限
```

### 79.7 实施顺序

```text
1. 校准 Stage2 支撑投影 Jc/ΔW 预算
2. Stage2 髋/踝肌肉阻抗围绕 e_q/e_qd
3. 投影通过后再 propose
4. 验证 Stage2 不改变 Stage1 W
5. 最后 Stage3
```

### 79.8 完成标准

```text
Stage1 W/CoP 不被 Stage2 改变
Stage2 只使用剩余权限
IK 误差下降
无高度门控
```

## 80. 接下来做什么

只做四步：

```text
A. 校准 support projection
B. Stage2 肌肉阻抗
C. 验证不破坏支撑
D. Stage3 独立
```

当前不要同时做：

```text
不要调 Stage1 fz
不要恢复旧 QP
不要加高度门控
不要同时改 Stage3
```

## 81. Stage2 支撑投影预算校准（2026-11-29）

A/B：

```text
PROJ=1 LAT/N/M=0.2/0.2/0.5
→ T=3s 无抬脚，minFz≈256N
→ T=4s firstLift≈0.79s

PROJ=1 LAT/N/M=0.5/0.5/1.0
→ T=3s firstLift≈0.84s

PROJ=0
→ T=3s firstLift≈1.08s
```

结论：

```text
0.2/0.2/0.5 是当前较好的投影预算
T=3s 有正作用
T=4s 仍不稳
```

默认仍：

```text
SQC_STAGE2_PROJ=0
```

下一步需要 Delta W 的 CoP/fz 分解更准确，不能只调放大系数。

## 82. ΔW 分解投影（2026-11-29）

`stage2SupportProjection` 现在分解：

```text
ΔCoP_x = ΔW_tz / fz
ΔCoP_z = -ΔW_tx / fz
ΔFz    = ΔW_fy
ΔYaw   = ΔW_ty
Lateral = hypot(ΔW_fx, ΔW_fz)
```

分别按：

```text
CoP x/z reserve
Fz reserve
Yaw reserve
Lateral reserve
```

缩放。

A/B：

```text
SQC_STAGE2_PROJ=1
→ firstLift≈0.62s
```

原因：

```text
初始 CoP 已接近 reserve 边
scale 被压得很小
Stage2 权限消失
```

默认仍：

```text
SQC_STAGE2_PROJ=0
```

下一步：

```text
先测 scale/ΔCoP/ΔFz，再决定 reserve
不能直接默认投影
```

## 83. Stage2 投影 scale 回读（2026-11-29）

早期：

```text
t=0.17 rHip scale=1  dCopX≈-0.0006  dFz≈-9.4  dYaw≈-0.094
t=0.34 rHip scale=1  dCopX≈0.0004   dFz≈3.8
t=0.69 lHip scale=1  dCopX≈0.00005  dFz≈0.37
t=0.86 rHip scale=0.338 dCopX≈-0.0096 dCopZ≈-0.0336 dFz≈43.7
```

结论：

```text
早期 scale 大多是 1
投影没有把 Stage2 权限压没
T3 失败不是统一 scale 造成
```

后期 rHip 因 ΔFz/ΔCoP 超预算被缩放。

默认仍：

```text
SQC_STAGE2_PROJ=0
```

## 84. Stage2 符号审计（2026-11-29）

回读：

```text
t=0.27 lHip err=-0.013 aErr=30.3 tau=-1.31
t=0.54 lAnkle err=0.107 aErr=-17.3 tau=-1.52
```

发现：

```text
P 项方向按 -Kp·e
但阻尼项经常主导
tau 常与 err 反号
```

尝试翻转 P/D 符号：

```text
firstLift≈0.70s
```

更差，已回退。

结论：

```text
不是简单 P 符号错误
是 P/D 分量没有分离，阻尼项主导
```

下一步：

```text
P 和 D 分开回读
只保留朝 IK 的 P 项，单独调 D
```

## 85. Stage2 P/D 分离（2026-11-29）

已拆：

```text
tauP = -Kp·e_q
tauD = -Kd·(qd − qdRef)
tau  = tauP + tauD
```

分别限幅：

```text
SQC_STAGE2_HIP_P_CAP=25
SQC_STAGE2_HIP_D_CAP=20
SQC_STAGE2_ANKLE_P_CAP=8
SQC_STAGE2_ANKLE_D_CAP=8
```

回读：

```text
T=3s：firstLift≈0.81s
```

结论：

```text
P/D 已分离
姿态层仍不稳
```

## 86. 删除 Stage2 第二套 PD（2026-11-29）

删除：

```text
stage2Ext.ts
stage2SupportProjection.ts
```

原因：

```text
PoseRef/drive 已有唯一姿态 PD
Stage2 再写 -Kp·e 是第二套 PD
两者方向相反，互相抵消
```

现在：

```text
PoseRef/drive = 唯一姿态 PD
Stage2 只剩检测
支撑 = stage1.tau
```

回读：

```text
T=4s：firstLift≈0.95s
maxFootY≈0.711
```

说明：

```text
双 PD 已移除
但姿态/支撑仍不稳
```

下一步设计 Stage2 时：

```text
只调 kp/kd / CoP / 策略目标
不再写第二套关节 P/D 力矩
```
