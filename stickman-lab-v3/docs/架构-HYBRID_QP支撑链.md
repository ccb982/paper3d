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

## 89. PoseRef 改用 IK 目标（2026-11-29）

删除：

```text
poseRad = anchor.hip0/knee0/hip2/knee2
```

改为：

```text
poseRad = target（IK/姿态目标）
```

回读：

```text
T=4s：firstLift≈1.33s
all writers 恢复 hip/knee angle
```

膝内收的随机目标问题：

```text
anchor 捕获值不再是膝0目标
```

## 90. 膝内收修复：drive servo（2026-11-29）

17:25 版本 drive 蹲姿仍只输出：

```text
bd.ff + bd.act + td
```

丢掉了：

```text
bd.servo = kp(target − angle)
```

修复：

```text
蹲姿 out = bd.ff + bd.act + bd.servo + td
```

实际 knee0：

```text
修复前：0.028 → 0.093 漂移
修复后：约 0.060，qRef≈0.040
```

回读：

```text
T=4s：无抬脚，minFz≈313N
T=6s：firstLift≈1.11s
```

膝内收根因：drive 没执行 angle servo，不是支撑力。

## 91. 重做 Stage2 检测层（2026-11-29）

新增：

```text
src/core/servo/stage2Detect.ts
```

只读：

```text
IK qRef
q/qd actual
qdd（qd差分+低通+死区）
CoM/XCoM
CoP x/z margin
ankle saturation
```

不写任何命令。

回读：

```text
t=0.22 trigger=ankle poseErrMax≈0.059 distN≈0.069 hipAErr≈11.5
t=0.44 trigger=ankle poseErrMax≈0.017 distN≈0.054 hipAErr≈−17.2
t=0.66 trigger=ankle poseErrMax≈0.074 distN≈0.059 hipAErr≈−43.6
```

T=1.1s：无抬脚，minFz≈587N。

Stage2 现在只有检测，没有执行。

## 92. Stage2 肌肉增益调度（2026-11-29）

新增：

```text
src/core/servo/stage2Gains.ts
```

只调：

```text
PoseRef kp/kd
```

不写：

```text
第二套 P/D torque
qRef
Stage1 W
```

规则：

```text
kp_eff = kp · (1 + 0.4·|e_q|/0.15)
kd_eff = kd · (1 + 0.3·|e_qd|/1.5)
上限 1.5
```

回读：

```text
T=4s：liftFrames=0，minFz≈286N
T=6s：firstLift≈2.34s
```

比默认增益调度的 1.86s 更稳，T6 仍会掉。

## 93. Stage2 authorityN（2026-11-29）

新增：

```text
src/core/servo/stage2Authority.ts
```

计算：

```text
fCorrN  = 剩余关节 tau 映射到脚底力
fCopN   = CoP reserve 对应的力
fFzN    = fz reserve 对应的力
authorityN = min(fCorrN, fCopN, fFzN)
```

回读：

```text
t=0.22  fCorr≈912N   fCop≈120N  fFz≈86N  authority≈65N
t=0.44  fCorr≈1352N  fCop≈78N   fFz≈63N  authority≈63N
t=0.65  fCorr≈697N   fCop≈79N   fFz≈62N  authority≈62N
t=0.87  fCorr≈2517N  fCop≈38N   fFz≈38N  authority≈38N
t=1.09  fCorr≈3065N  fCop≈35N   fFz≈99N  authority≈15N
```

结论：

```text
关节 tau 权限很大（fCorr 数百~数千 N）
真正瓶颈是 CoP/fz authority
早期约 65N，后段降到 15N
```

所以 Stage2 纠偏上限不是关节力矩，而是 CoP/fz 权限。

## 94. 论文式 Stage2 可变阻抗（2026-11-29）

PoseRef 增益调度改为：

```text
死区
低通
限速
单腿单关节优先
```

参数：

```text
DEAD_Q=0.03
DEAD_QD=0.3
K_TAU=0.25
D_TAU=0.15
K_SLEW=0.5
D_SLEW=0.8
K_MAX=1.5
```

不写第二套 PD，只调 PoseRef kp/kd。

回读：

```text
T=4s：liftFrames=0，minFz≈256N
T=6s：firstLift≈1.39s
```

T4 保持，T6 仍失稳。

## 95. Stage2 髋差动增益（2026-11-29）

新增：

```text
hip0/hip1/hip2 也接受 Stage2 增益
```

依据：

```text
左右 fz 差
IK hip 误差
hip 速度
```

规则：

```text
kp_eff/kd_eff 低通、限速
每腿优先
不写 Stage1 W
```

回读：

```text
T=4s：无抬脚，minFz=0（末段仍低）
T=6s：firstLift≈2.21s，maxFootY≈0.103，minFz≈73N
```

髋差动增益比之前 T6 1.39s 更好。

## 96. Stage2 HipPolicy + SupportBudget（2026-11-29）

新增：

```text
src/core/servo/supportBudget.ts
src/core/servo/stage2HipPolicy.ts
```

Stage1 只给预算：

```text
fzTotal
CoP box
load box
ankle/CoP reserve
```

HipPolicy：

```text
IK hip 误差
hip 速度
左右 fz 差
CoP reserve
→ hip kp/kd 目标
```

Stage2Gains 只做低通/限速，不直接写力矩。

回读：

```text
T=4s：无抬脚，minFz≈540N
T=6s：firstLift≈1.24s
```

T4 明显改善，T6 仍失稳。

## 97. 关节 PD 优先级（2026-11-29）

当前落地：

```text
Stage2 只管 hip / knee
foot/ankle 归 Stage1 / FootPosture
```

不是硬分家，但最终关节 PD 只有一个来源。

回读：

```text
T=4s：liftFrames=2，firstLift≈1.97s，maxFootY≈0.093
T=6s：firstLift≈1.90s
```

T4 接近稳定，T6 仍失稳。

## 98. Stage1/Stage2 全下盘计算，按优先级取用

```text
Stage1：计算全下盘支撑 tau
Stage2：计算全下盘 hip/knee/foot 增益
应用：
  hip/knee 取 Stage2
  foot/ankle 取 Stage1
```

Stage2 不再只计算 hip/knee；它仍然估算 foot，但应用层把 foot 优先级给 Stage1。

## 99. Stage2 HipPolicy 输出 hip2 偏置 + load/cop 预算（2026-11-29）

HipPolicy 新增：

```text
hip2Bias
loadBias
copBias
```

当前应用：

```text
hip2Bias → PoseRef hip2 目标偏置
loadBias/copBias → 只发布预算，不直接改 Stage1 W
```

回读：

```text
T=4s：无抬脚，minFz≈496N
T=6s：firstLift≈2.59s，maxFootY≈0.422
```

hip2 目标偏置把 T6 从 1.24~1.90s 提到 2.59s。

下一步：

```text
把 loadBias/copBias 接入 SupportBudget 分配
```

## 100. 髋稳定补充（2026-11-29）

已加：

```text
hip 角速度阻尼（通过 Stage2 kd）
骨盆角速度反馈（torso angvel）
hip 最小被动刚度
```

不直接写力矩。

参数：

```text
SQC_STAGE2_PELVIS_GAIN=0.25
SQC_STAGE2_PELVIS_SCALE=1
SQC_STAGE2_HIP_PASSIVE_MIN=1.15
```

回读：

```text
T=4s：无抬脚，minFz≈494N
T=6s：firstLift≈1.92s
```

上身反向角动量尚未接入。

## 101. Stage2 重构为单 Policy（2026-11-29）

新增：

```text
src/core/servo/stage2Policy.ts
```

统一输出：

```text
hipKp/hipKd
kneeKp/kneeKd
hip2Bias
```

依据：

```text
IK hip/knee 误差
hip/knee 速度
骨盆角速度
disturbanceNorm
SupportBudget Cop reserve
```

Stage2Gains 只做低通/限速；foot 不应用。

回读：

```text
T=4s：无抬脚，minFz≈435N
T=6s：firstLift≈1.29s
```

T4 保持，T6 仍失稳。

## 102. Stage3 最终门控（2026-11-29）

新增：

```text
src/core/servo/stage3Gate.ts
```

规则：

```text
poseErr > 0.10
或 disturbanceNorm > 0.08
或 ankleSat > 0.75
→ unstable
→ 停用 Stage2 姿态增益
```

门控只允许稳定后才开 Stage2 姿态修正；不实现回正力。

回读：

```text
t=0.36 stable=false reason=ok
t=0.72 stable=false reason=pose poseErr≈0.217
t=1.08 stable=false reason=pose poseErr≈0.553
t=1.44 stable=false reason=pose poseErr≈0.250
```

T=4s：firstLift≈1.17s。

结论：

```text
门控生效
但一直不稳定
Stage2 被关
```

下一步：

```text
先让初始静止段满足 stable
再讨论 Stage3 回正
```

## 103. Stage3 最终命令审计（2026-11-29）

门控不再关闭 Stage2，而是审计 FrameCommand：

```text
if unstable:
  对每个 lower joint：
    若 command qRef 偏离 PoseRef/IK > 0.08
    → 毙掉该 angle 命令
    → qRef=actual, kp=kd=0, hasAngle=false
```

支撑 ext 不受影响；不做回正。

回读：

```text
T=4s：无抬脚，minFz≈570N
T=6s：firstLift≈2.19s
maxFootY≈0.098
stage3Audit rejected frames=0
```

说明当前命令 qRef 都在 IK 门限内，门控未误杀。

## 104. 逐关节审计（2026-11-29）

新增：

```text
src/core/servo/jointAudit.ts
```

统计：

```text
tauPeak
tauRms
kpPeak/kdPeak
changes
rate
```

回读（约 2.23s）：

```text
knee_r/2: tauPeak=176.9  tauRms=21.8  kpPeak=45.8  changes=97  rate=92.2
hip_r/2 : tauPeak=149.7  tauRms=28.1  kpPeak=21.6  changes=231 rate=103.5
hip_l/2 : tauPeak=106.0  tauRms=15.6  kpPeak=22.1  changes=31  rate=53.5
knee_l/2: tauPeak=71.7   tauRms=19.2  kpPeak=47.9  changes=19  rate=44.8
foot_r/2: tauPeak=67.2   tauRms=5.3   kpPeak=950   changes=496 rate=134.4
foot_l/2: tauPeak=58.5   tauRms=2.9   kpPeak=950   changes=441 rate=132.2
```

结论：

```text
tau 幅度不一定超人体上限
但变化频率/变化率明显偏高
脚踝 kp=950 且变化最频繁
```

频率问题比峰值更严重。

## 105. 人体水平增益上限（2026-11-29）

新增：

```text
src/core/servo/humanLimits.ts
```

默认上限：

```text
ankle kp ≤ 600  kd ≤ 40
hip   kp ≤ 800  kd ≤ 50
knee  kp ≤ 400  kd ≤ 30
```

回读：

```text
T=4s：无抬脚，minFz≈559N
T=6s：firstLift≈2.18s
```

脚踝 kp 950 被压到 600，抖动下降，T4 保持。

## 106. Stage1/Stage2 人体限幅（2026-11-29）

Stage1：

```text
hip tau ≤ 150
knee tau ≤ 220
ankle tau ≤ 120
```

Stage2：

```text
ankle kp ≤ 600 kd ≤ 40
hip kp ≤ 800 kd ≤ 50
knee kp ≤ 400 kd ≤ 30
```

静态比例 A/B：

```text
0.8 → T4 1.24s
0.9 → T4 1.31s
1.0 → T4 无抬脚
```

结论：

```text
静态 Stage2 增益不能再低
保持 1.0；限幅主要靠人体增益/tau 上限
```

T=4s：无抬脚，minFz≈543N

## 107. Stage1 only：前 0.5s 逐帧审计（2026-11-29）

条件：

```text
SQC_STAGE2_KP_GAIN=0
SQC_STAGE2_KD_GAIN=0
SQC_STAGE2_PRIORITY=0
```

采样 240 帧（t≤0.5s）。

### 足底压力

```text
fzL: 279.2–508.1N  mean=353.3  std=30.7
fzR: 303.5–459.1N  mean=364.2  std=23.5
fzTotal: 597–830N
```

左右脚压力交替：

```text
0.5s 内 fzL/fzR 大小关系交换 45 次
```

这不是人体静蹲的压力分布；更像每帧重新分配。

### CoP

```text
copX: 0.000–0.004m
copZ: 0.109–0.120m
```

CoP 摆动约 11mm，不算大；问题主要是左右脚压力跳。

### 膝盖

```text
knee2a: -1.72 → -1.41 rad，0.5s 内屈曲约 0.30rad
knee2tau: 0 → 60N（t=0.004s 阶跃），随后 60 → 53N
```

### 髋

```text
hip2a: 1.67–1.76 rad
hip2tau: -45 → -40N
hipY: 0.537 → 0.621m
```

hipY 在 Stage1 only 下也持续上升，说明支撑目标/姿态仍在推髋。

### 结论

```text
1. Stage1 支撑求解确实在制造压力扰动
2. 左右脚压力交换 45 次/0.5s，不像人
3. 膝角前 0.5s 漂移 0.30rad，比 tau 更值得关注
4. tau 初帧从 0 阶跃到 60N，缺少激活过程
```

下一步不是调 Stage2，而是：

```text
支撑压力分配平滑
关节 tau 激活/低通
查 knee2a 前 0.5s 漂移来源
```

## 108. Stage1 状态化压力分配（2026-11-29）

新增：

```text
src/core/servo/stage1Pressure.ts
src/core/servo/stage1TauGovernor.ts
```

设计：

```text
总支撑力 = mg
全局 CoP = 实际 CoM/捕获点
左右负载由 CoP 解析分配
每帧只允许有限压力变化
tau 只限变化率
```

测试：

```text
限幅 40N/0.005m：T4 仍不稳
限幅 80N/0.01m：T4 仍不稳
无限幅：边缘抬脚
```

结论：

```text
压力分配模块已写入
但当前开启会削弱实际支撑
默认关闭：SQC_STAGE1_PRESSURE=0
```

不能为了“人体化”牺牲支撑有效性。

## 109. 压力分配安全规则（2026-11-29）

```text
小误差：限幅 + 死区
大误差：直接跟目标
fz 误差 > 30N
CoP 误差 > 0.01m
```

目的：限幅只削噪声，不削弱支撑。

测试：

```text
T4 run1：7 帧抬脚，maxFootY≈0.092
T4 run2：仍倒
```

结论：

```text
大误差回目标还不够
压力分配默认关闭
SQC_STAGE1_PRESSURE=0
```

开启后仍会削弱支撑，不能为了 COP 连续牺牲有效性。

## 110. 启用状态化压力分配（2026-11-29）

默认：

```text
SQC_STAGE1_PRESSURE=1
```

当前回读：

```text
T=4s：firstLift≈1.16s
maxFootY≈0.664
```

已启用。  
支撑有效性仍需继续修正。

## 111. Stage1 压力分配姿态扰动实测（2026-11-29）

条件：

```text
Stage2 kp/kd gain=0
priority=0
A: SQC_STAGE1_PRESSURE=0
B: SQC_STAGE1_PRESSURE=1
```

前 0.8s：

```text
hipY std      A 0.0310  B 0.0333
comY std      A 0.0087  B 0.0113
footRoll std  A 9.03°   B 1.05°
shankRoll std A 9.72°   B 0.32°
```

约 1.1–1.8s：

```text
hipY std      A 0.0249  B 0.0248
comY std      A 0.0084  B 0.0093
footRoll std  A 3.66°   B 4.39°
shankRoll std A 0.91°   B 4.27°
```

结论：

```text
早期：压力分配反而明显降低脚/小腿姿态扰动
后期：脚/小腿扰动略有增加
髋高和 CoM 没有明显额外姿态扰动
```

Stage1 压力分配主要影响脚踝/小腿，不是髋部姿态。

## 112. 髋/膝 IK 硬包络（2026-11-29）

观测：

```text
hip q: 1.613–1.763
hip qRef: 1.694–1.714
hip err: -0.049–0.081
knee err: -0.065–0.018
```

处理：

```text
hip2Bias 上限 0.12 → 0.04
qRef 相对 IK 最大偏差 0.04rad
```

新增：

```text
SQC_STAGE2_IK_MAX_DEV=0.04
```

结果：

```text
目标包络已限死
实际髋仍有跟踪漂移
```

所以下一步不是放宽目标，而是解决实际跟踪/支撑导致的实际角漂移。

## 113. Stage2 髋/膝策略分离（2026-11-29）

新增姿态量：

```text
trunkPitch / trunkRoll
```

策略：

```text
hipKp = 髋误差 + 骨盆速度 + 躯干倾角
hipKd = 髋速度 + 骨盆速度
kneeKp = 膝误差 + 膝速度（独立）
kneeKd = 膝速度（独立）
hip2Bias = 躯干倾角（默认 gain=0，先不猜符号）
```

不再：

```text
髋/膝共用 common gain
hip2Bias 由 hip.err 驱动
```

回读：

```text
T4：无抬脚，minFz≈456N
T6：firstLift≈1.30s
hip err rms≈0.060 max≈0.081
knee err rms≈0.043 max≈0.100
```

T4 稳定，T6 仍边缘。

## 114. 髋/膝软保持（2026-11-29）

不新增外部力，只在现有 PD 上加保持系数：

```text
hip2: kp×1.1 kd×1.1
knee2: kp×1.0 kd×1.25
```

A/B：

```text
hip hold 1.15/1.5 → T4 1.49s 抬脚
hip hold 1.1/1.1  → T4 无抬脚
```

结论：

```text
软保持只能小幅加强
大增益会重新制造扰动
```

默认：

```text
SQC_STAGE2_HIP_HOLD_KP=1.1
SQC_STAGE2_HIP_HOLD_KD=1.1
```

## 115. 软保持回退（2026-11-29）

继续实测：

```text
hip2 kp×1.1 kd×1.1：
  T4 多次 1.12–1.38s 抬脚
```

结论：

```text
加强髋 PD 会产生新的扰动
不能默认启用
```

处理：

```text
SQC_STAGE2_HIP_HOLD_KP=1.0
SQC_STAGE2_HIP_HOLD_KD=1.0
SQC_STAGE2_KNEE_HOLD_KD=1.0
```

T4 回到无抬脚，minFz≈601N。

## 116. tau / 支撑 / 接触与 qd 相关性（2026-11-29）

条件：默认 Stage1+Stage2，取 t>0.1s，488 帧。

### tau / support ext vs qd

```text
tauH vs qdH: raw +0.16  diff -0.11
tauK vs qdK: raw -0.43  diff -0.18
supH vs qdH: raw +0.16  diff -0.11
supK vs qdK: raw -0.43  diff -0.18
```

### 足底力 vs qd

```text
fzTotal vs qdH: raw +0.59  diff +0.46
fzTotal vs qdK: raw -0.34  diff -0.37

fzL-fzR vs qdH: raw -0.63 diff -0.78
fzL-fzR vs qdK: raw +0.55 diff +0.85
```

滞后：

```text
fzL-fzR 与 qd 最强相关在 +1 帧
即 qd 先动，足底力差随后响应
```

结论：

```text
tau/support ext 与 qd 相关性弱
足底压力差与 qd 强相关
但方向是 qd 领先，不是接触力先抖
```

所以当前不是“支撑力先把髋膝推抖”，而是髋/膝实际运动先出现，随后足底压力差跟随，再形成闭环。

下一步查：

```text
qRef 稳定、q 抖
→ 执行器/接触约束/脚底几何
```

不是继续加 tau。

## 117. 执行器/约束/脚底几何审计（2026-11-29）

新增回读：

```text
hip2ExecCmd
knee2ExecCmd
hip2Limit / knee2Limit
hip2Pair / knee2Pair
```

结果：

```text
hip2ExecCmd = hip2Applied
knee2ExecCmd = knee2Applied
hip2Limit = 0
knee2Limit = 0
hip2Pair = 0
knee2Pair = 0
```

```text
hip2Applied: mean -40.0  std 5.7  dmean 1.12
knee2Applied: mean 69.5  std 5.7  dmean 0.68
```

脚底几何：

```text
footX std 0.002m
footY std 0.001m
footPitch std 1.7°
footRoll std 4.1°
```

结论：

```text
执行器没有饱和/限位/PAIR 修正
PD 输出力矩变化不大
脚底几何没有逐帧大跳
```

所以 q 抖不是：

```text
关节限位修正
pairBank
脚底几何每帧跳
```

而是：

```text
接触力高频变化 + 腿链闭环
```

tau 与 q 变化相关性仍弱。

## 118. 抖动频率定位（2026-11-29）

零交叉频率（0.1–1.0s）：

```text
hip q:      0.56Hz
knee q:     1.11Hz
hip qd:    30.6Hz
knee qd:   31.7Hz
fzL:       30.0Hz
fzR:       38.9Hz
hip tau:   20.6Hz
knee tau:   6.1Hz
```

结论：

```text
qRef 稳定
q 本身是低频摆动（0.6–1.1Hz）
qd 上有 30Hz 高频
足底力也是 30–39Hz
tau 变化相对平滑
```

所以：

```text
不是髋/膝 q 高频乱抖
是 qd 被接触力高频噪声污染
低频姿态摆动叠加高频接触噪声
```

接触力是高频源。  
下一步应压接触力噪声，而不是继续加髋/膝 PD。

## 119. 0.5s 后髋/膝失守：支撑力矩压过 PD（2026-11-29）

0.50–0.52s 回读：

```text
hip:
  q≈1.66  qRef≈1.706  err≈0.04
  support tau≈-38N
  applied tau≈-32..-38N
  PD 净贡献≈+1..+6N

knee:
  q≈-1.58  qRef≈-1.58  err≈0.001
  support tau≈62N
  applied≈63..66N
  PD 净贡献≈+1..+3N
```

结论：

```text
不是 qRef 丢
不是高频噪声单独造成
是支撑力矩长期压过髋/膝姿态 PD
```

髋 0.04rad 误差时：

```text
PD 弹簧项只有约 0.5N
D 项只有几 N
支撑 tau 约 -38N
```

所以髋/膝会慢慢被支撑力矩推走。

下一步只有两条路：

```text
1. 增加髋/膝低频姿态 authority（不能只加高频 D）
2. 调整支撑力矩分配，减少对髋/膝姿态的持续压迫
```

继续加噪声滤波不能解决 0.5s 后的失守。

## 120. Stage2 收力职责与论文依据（2026-11-29）

### 新职责

Stage2 不再只做姿态增益，还负责：

```text
支撑多余力回收
髋/膝内部力最小化
把支撑冗余留给支撑预算
```

原则：

```text
姿态控制优先
支撑只发必要力
多余力不回正，直接收掉
```

### 测量：hip0/hip1

当前静蹲回读：

```text
hip0Applied = 0
hip1Applied = 0
hip0 support tau = 0
hip1 support tau = 0
hip1 angle = 0
hip1 vel = 0
```

结论：

```text
当前没有髋侧向支撑力矩
hip0/hip1 不是在“顶髋”的执行器
```

髋2：

```text
hip2Applied mean≈-26N
hip2Applied range≈-65..+17N
```

所以“支撑把髋顶侧偏”目前不是 hip0/hip1 支撑力矩造成的。  
需要先查髋2/膝关节支撑力矩和接触力，而不是假设侧向髋在发力。

### Stage2 收力设计

输入：

```text
支撑 fz/CoP
髋/膝支撑 tau
髋/膝姿态误差与速度
支撑预算
```

输出：

```text
tau_trim_hip
tau_trim_knee
```

规则：

```text
先保证 fz/CoP
在零空间里裁掉多余髋/膝 tau
不通过增加姿态 tau 去对抗
```

不是：

```text
等髋偏了再回正
```

### 论文依据

#### 人体平衡

```text
Winter et al. 1996
Unified theory regarding A/P and M/L balance in quiet stance
```

结论：

```text
A/P 主要踝策略
M/L 主要髋 load/unload
```

```text
Winter et al. 1998
Stiffness control of balance in quiet standing
```

结论：

```text
静站更像刚度控制，COP 与 COM 近似同相
```

#### 最小 effort

```text
Shiozawa et al. 2021 / 2024
Frequency-dependent force direction / Human foot force
```

结论：

```text
人体静站最符合“最小控制 effort”
踝优先，髋在高频/额状面参与
```

```text
Versteeg, Ting, Allen 2016
Hip and ankle responses ... effort and kinematic excursion
```

结论：

```text
踝/髋策略由 effort 与姿态偏差的权衡决定
```

#### 内部力/接触冗余

```text
Sentis, Park, Khatib 2010
Compliant Control of Multicontact and CoM Behaviors
```

结论：

```text
内部力可以在不改变 CoM/接触运动的情况下单独控制
```

```text
Lee et al. 2015
Balancing of humanoid robot using contact force/moment control
```

结论：

```text
双支撑接触力存在冗余
可在不产生额外运动的情况下重新分配
```

```text
Khatib et al. 2022
Constraint-consistent task-oriented whole-body formulation
```

结论：

```text
内部力/虚拟连杆模型适合处理多接触冗余
```

### 对本架构的结论

```text
Stage2 应该做“最小 effort 收力”
不是“最大回正力”
```

优先：

```text
1. 保留 fz/CoP
2. 删除多余髋/膝 tau
3. 姿态误差只在必要范围修正
```

## 121. hip2/膝支撑 tau 冗余实测（2026-11-29）

对比：

```text
Stage1 fullDynamics 支撑 tau
静态腿 ID（gravity + CoP 接触）
```

左腿：

```text
supHip    mean -48.8N  std 21.0
staticHip mean -48.6N  std 21.8
full-static hip: mean -0.18N  max 1.85N

supKnee    mean 63.3N  std 4.98
staticKnee mean 60.9N  std 7.39
full-static knee: mean +2.42N  max 21.0N
```

右腿：

```text
supHip    mean -47.4N  std 17.1
staticHip mean -44.8N  std 13.1
full-static hip: mean -2.60N  max 9.69N

supKnee    mean 42.4N  std 8.42
staticKnee mean 39.9N  std 8.90
full-static knee: mean +2.51N  max 4.18N
```

结论：

```text
hip2 支撑 tau 几乎没有动态冗余
膝只有约 2.4N 的平均冗余
```

所以：

```text
不能靠裁 hip2/膝支撑 tau 收力
裁掉的就是静态支撑需求
```

真正需要检查的是：

```text
足底左右力分配/内部力
而不是 hip2/膝关节支撑 tau 本身
```

Stage2 收力只能收“内部力冗余”，不能收静态支撑 tau。

## 122. 髋2多帧回读：低频大幅摆动（2026-11-29）

qRef 稳定，实际 hip2：

```text
t=0.50  q=1.657  qd=+0.19  hipY=0.609  fzL=244 fzR=440
t=0.65  q=1.769  qd=+1.04  hipY=0.558  fzL=305 fzR=393
t=0.75  q=1.896  qd=+0.40  hipY=0.519  fzL=407 fzR=200
t=0.88  q=1.799  qd=-1.95  hipY=0.531  fzL=453 fzR=181
t=1.00  q=1.979  qd=-5.94  hipY=0.611  fzL=355 fzR=141
t=1.20  q=1.997  qd=+3.77  hipY=0.697  fzL=277 fzR=0
```

结论：

```text
不是 30Hz 高频抖
是 hip2 低频大幅摆动
幅度 0.2–0.4rad
qd 峰值 -5.9rad/s
最后单脚卸载
```

这是闭环失稳，不是单纯噪声。

链路：

```text
足底左右压力差
→ hip2 摆
→ 压力差继续扩大
→ 单脚卸载
```

下一步必须查：

```text
支撑压力分配/CoP 闭环是否在放大 hip2 摆
```

而不是继续看高频滤波。

## 123. 手写 Stage2 髋/膝姿态分支（2026-11-29）

新增：

```text
src/core/servo/stage2HumanPosture.ts
```

结构：

```text
HOLD：误差在死区，偏置=0
HIP：躯干倾角超死区，髋给目标偏置
KNEE：膝误差分支（当前默认关闭偏置）
```

髋：

```text
hipBias = clamp(-Ktrunk * trunkPitch, ±0.03)
```

参数：

```text
SQC_STAGE2_HUMAN=1
SQC_HUMAN_HIP_TRUNK_GAIN=0.08
SQC_HUMAN_HIP_BIAS_CAP=0.03
SQC_HUMAN_KNEE_ERR_GAIN=0
```

A/B：

```text
HUMAN=0：T4 无抬脚
HUMAN=1：T4 无抬脚，minFz≈404N
HUMAN=1 T6：仍会抬脚
```

膝：

```text
原先 knee bias 方向会导致更不稳
默认先关闭膝 bias
膝继续由独立屈曲/阻尼增益控制
```

结论：

```text
手写髋分支已进入主链路
T4 可用
T6 仍不稳定
```

支撑不变，Stage1 未修改。

## 124. 膝回正接入（2026-11-29）

最早膝 bias 用 knee.err，方向/耦合不稳，关闭。

改为髋膝协同：

```text
kneeBias = clamp(-KtrunkKnee * trunkPitch, ±0.02)
```

默认：

```text
SQC_HUMAN_KNEE_TRUNK_GAIN=0.04
SQC_HUMAN_KNEE_BIAS_CAP=0.02
```

A/B：

```text
0.02：T4 1.19s 抬脚
0.04：T4 边缘/不稳定
0     ：T4 无抬脚
```

T6：

```text
0.04：firstLift≈2.36s
```

结论：

```text
膝回正已接入主链路
T6 有改善
T4 仍受支撑/髋耦合影响
```

## 125. Stage2 支撑前馈修正与强姿态控制（2026-11-29）

### 分层

```text
Stage1：支撑前馈力 tau_support_ff
Stage2：支撑前馈修正 + 髋/膝强姿态控制
Stage3：最终命令审计
```

Stage1 不再被视为“精确支撑求解”，而是：

```text
准的前馈 + 不精确的起点
```

### Stage2 支撑修正

不重新求解完整支撑，只修 Stage1 前馈误差：

```text
tau_support = tau_support_ff + tau_trim
```

```text
tau_trim = Kp_s * supportErr + Kd_s * supportErrRate
```

约束：

```text
fz 不丢
CoP 不越界
左右负载连续
trim 限幅
```

### Stage2 强姿态控制

髋/膝使用独立姿态 PD：

```text
tau_posture = Kp(qRef - q) + Kd(-qd)
```

特点：

```text
低频高刚度
高阻尼
高频不放大
硬限幅
```

### 权限仲裁

```text
|hip/knee err| 大：
  姿态优先
  support trim 让权

|hip/knee err| 小：
  support trim 修正
  姿态 PD 保持
```

### 关键边界

```text
不是 Stage2 重算一套支撑
不是外部力
不是 QP
```

而是：

```text
Stage1 前馈
Stage2 修正前馈
Stage2 压住髋/膝
姿态优先，支撑让权
```

### 待实现文件

```text
stage2SupportTrim.ts
stage2PostureAuthority.ts
stage2Arbitration.ts
```

## 126. Stage2 控制结构补齐 + 纯 IK 参考（2026-11-29）

新增：

```text
src/core/servo/stage2PostureControl.ts
```

结构：

```text
IK 误差
→ authority
→ hip/knee 增益调度
```

同时修复：

```text
Stage2 之前读到的 qRef = 上一帧加偏置后的命令
不是纯 IK
```

现在：

```text
poseLayer.recordIkRef 单独记录 IK
stage2Detect 优先读 getLastIkRefs
```

回读：

```text
hip qRef 范围 1.134–1.662
knee qRef 范围 -2.803–-1.444
```

说明之前“qRef 稳定”部分是命令参考被污染造成的假象。

当前结果：

```text
T4：仍不稳定
T6：仍不稳定
hip err RMS≈0.18 max≈0.80
knee err RMS≈0.018
```

结论：

```text
控制结构已补
IK 参考已修正
但 Stage2 authority 还不够
下一步要接支撑让权/trim
```

## 127. 支撑动态 trim 试验（2026-11-29）

尝试：

```text
hip/knee support tau 低通
保留静态支撑
削掉动态快变成分
```

A/B：

```text
TRIM=0：T4 无抬脚
TRIM=1：T4 1.11s 抬脚
```

结论：

```text
动态低通也会破坏支撑
默认关闭：SQC_SUPPORT_TRIM=0
```

不能把未验证的支撑 trim 留在主链路。

## 128. 支撑方向投影试验（2026-11-29）

目标：

```text
支撑 tau 只许顺着 IK 误差
不许反着顶
```

A/B：

```text
PROJECT=0：T4 早期仍不稳
PROJECT=1：T4 0.24s 抬脚
```

结论：

```text
直接把反向支撑归零会瞬间失去支撑
不能作为主策略
默认关闭：SQC_POSTURE_PROJECT=0
```

“强 IK”不能靠杀掉支撑来实现。

## 129. 连续支撑让权实装（2026-11-29）

实装：

```text
SQC_POSTURE_AUTHORITY=1
```

公式：

```text
err = |hip/knee IK err|
scale = 1 - gain * max(0, err - dead)
scale ∈ [min, 1]
support tau *= scale
```

默认：

```text
dead=0.03
gain=2
min=0.8
```

回读：

```text
__SQC_POSTURE_AUTHORITY
```

A/B：

```text
AUTH=0：T4 1.23s 抬脚
AUTH=1：T4 1.19s 抬脚
```

结论：

```text
连续让权没有解决 T4
支撑保留 80% 以上仍不够
```

已实装并默认开启，但没有达到稳定。

## 130. 激进锁 IK 模式（2026-11-29）

思路：

```text
髋/膝目标锁纯 IK
停掉手写偏置
停掉自适应增益
保留强 PD
支撑让权 min=0.5 gain=3
```

默认：

```text
SQC_POSTURE_LOCK=1
SQC_POSTURE_AUTHORITY=1
SQC_POSTURE_AUTHORITY_DEAD=0.03
SQC_POSTURE_AUTHORITY_GAIN=3
SQC_POSTURE_AUTHORITY_MIN=0.5
```

回读：

```text
T4 run1：无抬脚，minFz≈313N
T4 run2：无抬脚，minFz≈328N
T6：采样 1.14s 内无抬脚
```

说明：

```text
锁 IK 后短时稳定明显改善
但 T6 还需更长采样/完整验证
```

支撑仍保留至少 50%。

## 131. Stage2 扰动阻尼通道（2026-11-29）

目标：

```text
及时消散髋/膝来回摆能量
不通过支撑分配
```

新增：

```text
src/core/servo/stage2Damping.ts
```

规则：

```text
qd 低通 40ms
tau_damp = -Kd * qd_lp
限制 ±cap
直接进 driveTau
```

默认：

```text
SQC_STAGE2_DAMP=1
HIP=18  CAP=30
KNEE=10 CAP=25
```

回读：

```text
T4：无抬脚
T6：firstLift≈2.26s（之前更早）
```

阻尼加大到 30/15 或 40/20 没有更好。

结论：

```text
速度阻尼能延后失稳
但仍不能无限维持静蹲
```

## 132. 髋/膝逐帧回读（2026-11-29）

T4，每 0.04–0.05s 抽样：

```text
t     hipQ   hipRef  hipErr  hipQd  hipTau  kneeQ  kneeRef kneeErr kneeQd  kneeTau  dampH dampK hipY
0.50  1.643  1.698   0.055  -0.47  -39.5  -1.683 -1.682  0.001  +0.03   55.7     2.4   1.3  0.625
0.75  1.636  1.698   0.061  +0.77  -32.8  -1.783 -1.782  0.001  -0.98   56.2    -2.7   4.2  0.651
1.00  1.638  1.698   0.060  -0.43  -34.0  -1.865 -1.865  0.001  +0.38   53.2    -2.7   3.0  0.667
1.25  1.663  1.698   0.034  +0.68  -32.3  -1.956 -1.955  0.001  -0.38   31.1    -7.1   0.2  0.680
1.50  1.650  1.698   0.047  -0.64  -62.6  -2.031 -2.031  0.000  +0.85   30.0     2.5  -4.8  0.709
1.75  1.611  1.698   0.087  -0.06  -55.1  -1.970 -1.970  -0.001 +0.02   15.7     5.1  -3.6  0.720
2.00  1.583  1.698   0.115  -0.34  -42.8  -1.752 -1.756  -0.005 +0.40   14.2     0.0   2.5  0.673
```

结论：

```text
膝：qRef 跟着 q 走，跟踪误差≈0
髋：qRef 固定，实际 q 漂到 1.58，误差 0.115rad
```

所以现在不是“膝不知道偏哪”：

```text
膝在按 IK 屈曲
髋在丢跟踪
```

髋 Y：

```text
0.625 → 0.720 → 0.673
```

髋高度也在被推上去再掉下来。

当前主要问题：

```text
hip2 跟踪 IK 能力不足
支撑 tau 在 -30..-65N 之间变化
阻尼只有 ±7N，压不住
```

## 133. 多次逐帧回读：膝盖偏差其实是 IK qRef 跳变（2026-11-29）

4 局 T4：

```text
run1 hip max 0.170 @1.98
     knee max 0.263 @1.18
run2 hip max 0.518 @1.58
     knee max 0.061 @0.24
run3 hip max 0.593 @1.59
     knee max 0.059 @0.23
run4 hip max 0.107 @1.99
     knee max 0.065 @0.23
```

run1 knee 0.263 的根因：

```text
t=1.13  knee q=-1.843  qRef=-1.843
t=1.16  knee q=-1.843  qRef=-1.587  ← 单帧跳变 0.256
t=1.20  knee q=-1.834  qRef=-1.834
```

实际膝角没动，是 IK qRef 单帧伪跳变。

处理：

```text
recordIkRef 增加限速
|ΔqRef| > 0.03/frame 拒绝该帧
```

结果：

```text
knee maxerr 0.263 → 0.061
```

膝不再是主要问题。  
髋仍是真实跟踪失败。

## 134. Stage2 关节朝向姿态力矩（2026-11-29）

新增：

```text
src/core/servo/stage2JointDirection.ts
```

输出：

```text
hip2/knee2 带符号姿态 tau
axisWorld 回读
```

规则：

```text
err = qRef - q
tau = Kp*err - Kd*qd
按左右腿分别
限幅
```

默认：

```text
SQC_S2_JOINT_TORQUE=1
hip  Kp=80  Kd=20 cap=45
knee Kp=100 Kd=20 cap=45
```

A/B：

```text
TORQUE=0：T4 无抬脚，minFz≈233N
TORQUE=1：T4 无抬脚，minFz≈331N
```

误差：

```text
hip max err 0.048（之前 0.1–0.6）
knee max err 0.086
```

T6：

```text
run1 firstLift≈2.53s
run2 firstLift≈1.37s
```

结论：

```text
关节姿态力矩层有效
髋误差明显下降
T6 仍不够稳定
```

支撑未改。

## 135. 大腿/小腿旋转限制试验（2026-11-29）

### 硬限位

把 hip/knee 轴0/1 收紧：

```text
hip ±8°
knee ±5°
```

结果：

```text
T4 0.75s 抬脚
```

### Stage2 横向保持

髋/膝非矢状轴锁到初始角：

```text
kp=160–220
kd=24
cap=35N
```

A/B：

```text
LATERAL_HOLD=0：T4 无抬脚
LATERAL_HOLD=1：T4 1.57s 抬脚
```

结论：

```text
硬限位和横向锁都会破坏 T4
默认关闭
```

大腿/小腿旋转不能靠简单锁死解决。

## 136. 横向保持逐帧回读（2026-11-29）

启用 `SQC_S2_LATERAL_HOLD=1` 后：

```text
t     hipY  footY  fzL  fzR  hipTau kneeTau latH  latK
0.05  0.537 0.079  224  453  -31.4  50.6    35.0 -35.0
0.21  0.541 0.073   74  424  -40.6  55.9    35.0 -35.0
0.30  0.548 0.073  758  276  -38.4  55.0   -35.0  35.0
0.46  0.566 0.076    0  276  -37.8  56.4    24.6  35.0
0.75  0.579 0.075    0  528    0.0   0.0    35.0 -35.0
1.17  0.603 0.071  392  393  -68.3  69.6    35.0 -35.0
```

结论：

```text
latH / latK 在 ±35N 满幅来回翻
支撑 tau 也在 0～-68N 跳
fz 在 0～758N 跳
hipY 0.535 → 0.603
```

不是髋被稳定住，而是：

```text
横向保持力矩自身在饱和振荡
→ 大腿/小腿来回转
→ 足底力跳
```

当前默认的横向保持是新的扰动源，需要先降增益/加死区/加低通，不能继续满幅翻。

## 137. 膝轴向逐帧回读（2026-11-29）

```text
t     hip0  hip1  knee0 knee1 shankRoll footRoll
0.00  0.000 0.000 0.000 0.000   5.78    -11.97
0.25  0.000 0.000 0.000 0.000   3.61    -11.49
0.50  0.000 0.000 0.000 0.000   3.58    -12.51
0.75  0.000 0.000 0.000 0.000   3.49    -16.62
```

结论：

```text
hip0 = 0
hip1 = 0
knee0 = 0
knee1 = 0
```

膝没有轴向偏差，也没有横向保持力矩。

可见的“小腿轴向偏”来自：

```text
footRoll ≈ -12° → -18°
shankRoll ≈ 3.5°
```

不是膝轴0/1。  
继续给膝关节加轴向限位没有意义，应该查踝/脚 roll。

## 138. 踝 roll 主动伺服（2026-11-29）

发现 foot0/foot1 关节角都是 0，但脚的世界 roll 从 -12° 漂到 -18°。

新增：

```text
src/core/servo/stage2AnkleRoll.ts
```

规则：

```text
测量脚世界 roll
选择 axisWorld.x 最大的 foot 轴
tau = -Kp*roll - Kd*rollRate
限幅
```

默认：

```text
SQC_S2_ANKLE_ROLL=1
Kp=50 Kd=5 cap=60
```

回读：

```text
roll -11° → -4.5° → -15°
tau -8 → -25 → +22N
```

结论：

```text
踝 roll 伺服能短时压 roll
但之后仍漂
foot0/foot1 本身为0，说明不是简单关节角问题
```

## 139. 架构建错审计：脚 roll 不属于 Stage2（2026-11-29）

错误：

```text
Stage2 加踝 roll 回正伺服
```

脚 roll 是接触/抓地问题，不是髋膝姿态问题。

### 正确分层

```text
Stage0：实际状态 + 脚底接触/抓地
Stage1：支撑力/CoP
Stage2：髋/膝姿态
Stage3：最终命令门控
```

脚 roll 属于：

```text
Stage0 抓地
FootContact / FootGrip
```

不属于 Stage2。

### 当前审计

```text
foot0/foot1 关节角 = 0
footRoll 仍从 -12° 漂到 -18°
```

说明抓地层没有真正锁住脚的朝向。

### 处理

```text
SQC_S2_ANKLE_ROLL=0
```

Stage2 踝 roll 伺服已停用。  
下一步应在 Stage0/FootGrip 增加脚朝向约束，而不是继续在 Stage2 回正脚。

## 140. 脚 roll 抓地保持放入 Stage0（2026-11-29）

新增：

```text
src/core/servo/footGripRoll.ts
```

位置：

```text
Stage0 / FootGrip
```

规则：

```text
测脚世界 roll
选 axisWorld.x 最大的 foot 轴
tau = -Kp*roll - Kd*rollRate
```

默认：

```text
SQC_FOOT_GRIP_ROLL=1
Kp=50 Kd=5 cap=60
```

回读：

```text
roll: -11° → -4.3° → -10.7°
tau:  -4 → -18 → -1.5N
```

结论：

```text
抓地层能短时压住 roll
但之后仍漂
```

至少架构归位：

```text
脚 roll 不再归 Stage2
```

后续在 Stage0/FootGrip 内继续解，不再加 Stage2 踝伺服。

## 141. hipY 上顶与脚 roll 审计（2026-11-29）

T2：

```text
t     hipY  hipTau kneeTau fzTotal footRoll gripTau
0.00  0.538 -45.6  61.7    831     -12.7    -0.6
0.25  0.588 -53.7  47.8    669      -6.2    -7.2
0.50  0.643 -44.8  52.1    697      -5.7   -11.6
0.75  0.680 -27.3  44.5    679      -6.9   -10.0
1.00  0.694 -13.6  30.1    708      -9.5   +10.8
```

相关：

```text
hipY 速度 vs hip2 支撑 tau：-0.81
hipY 速度 vs knee2 支撑 tau：+0.73
hipY 速度 vs fzL：-0.01
hipY 速度 vs fzR：-0.11
```

结论：

```text
hipY 上顶不是脚底总力造成的
和 hip2/knee2 支撑力矩强相关
```

脚 roll：

```text
roll -12.7° → -5° → -11.2°
gripTau -6 → -12 → +14N
```

结论：

```text
FootGrip roll 力矩太小且方向会翻
压不住由腿链带来的脚 roll
```

当前两个问题：

```text
1. hipY 上顶：hip/knee 支撑力矩在把髋抬高
2. foot roll：grip 力矩不足且与腿链耦合
```

## 142. hipY 上顶根因：髋膝几何，不是支撑力（2026-11-29）

```text
t     hipY  qHip2  qdHip  tauHip  qKnee  qdKnee  tauKnee  fz
0.00  0.536 1.700  0.00   -45.6   -1.419  0.00    62.2     845
0.25  0.587 1.679 -0.04   -51.9   -1.590  0.16    47.9     685
0.50  0.642 1.659 -0.10   -42.2   -1.752 -0.11    51.5     700
0.75  0.677 1.648  0.53   -26.7   -1.879 -0.66    44.2     708
1.00  0.685 1.675  0.14   -25.8   -1.968  0.35    34.8     658
```

相关：

```text
hipYvel vs qdHip：-0.72
hipYvel vs qdKnee：+0.71
hipYvel vs tauHip：-0.73
hipYvel vs tauKnee：+0.64
hipYvel vs fz：-0.22
```

结论：

```text
hipY 上顶主要由 knee 屈曲、hip2 角度变化造成
支撑 tau 是跟随结果，不是主动顶
足底总力相关性低
```

所以：

```text
先锁 hip/knee 几何，hipY 才不会继续被抬
```

不是先改支撑 tau。

## 143. 几何锁与 FootGrip 目标朝向（2026-11-29）

### 几何锁

新增：

```text
stage2GeometryLock.ts
```

锁 hip2/knee2 到首帧几何。

结果：

```text
GEOMETRY_LOCK=0：T2 无抬脚
GEOMETRY_LOCK=1：T2 0.96s 抬脚
```

结论：

```text
直接锁死几何会阻止正常蹲姿
默认关闭：SQC_GEOMETRY_LOCK=0
```

### FootGrip 目标朝向

FootAnchor 现在保存抓地瞬间 foot q。

footGripRoll：

```text
targetRoll = anchor.q 的 roll
error = actualRoll - targetRoll
tau = -Kp*error - Kd*wx
```

A/B：

```text
GRIP_ROLL=0：T2 无抬脚
GRIP_ROLL=1：T2 无抬脚
```

FootGrip 已从“回正到 0”改为“保持抓地目标朝向”。

## 144. 髋侧偏多局确认：不是髋关节（2026-11-29）

3 局 T2：

```text
hip0A = 0
hip1A = 0
hipZ  = 0
```

COM 侧移：

```text
run1 comZ -0.054..0.022  std 0.027
run2 comZ -0.012..0.004  std 0.005
run3 comZ -0.031..0.000  std 0.009
```

run1 相关：

```text
comZ vs hip0A：0
comZ vs hip1A：0
comZ vs footRoll：+0.81
comZ vs shankRoll：+0.96
comZ vs fzL-fzR：+0.38
```

样本：

```text
t=0.50 comZ +0.020 footRoll -4.3 shankRoll +7.7
t=1.00 comZ -0.045 footRoll -9.8 shankRoll +0.5
t=1.17 comZ -0.045 footRoll -11.7 shankRoll -1.7
```

结论：

```text
髋关节没有侧偏
髋侧偏其实是 shankRoll / footRoll 带动 COM z
```

所以下一步不是查 hip0/1，而是：

```text
FootGrip 必须真正锁住脚/小腿 roll
```

## 145. Stage1 支撑平滑调度（2026-11-29）

新增：

```text
src/core/servo/stage1SupportSlew.ts
```

规则：

```text
target 每 50ms 更新一次
输出每帧向 target 逼近
变化率限制
```

默认：

```text
SQC_SUPPORT_SLEW=1
SQC_SUPPORT_UPDATE_DT=0.05
SQC_SUPPORT_SLEW_RATE=3000 N/s
```

作用范围：

```text
hip2/knee2 支撑 tau
```

A/B：

```text
SLEW=0：T2 无抬脚，minFz≈598N
SLEW=1：T2 无抬脚，minFz≈632N
```

T4：

```text
run1：2 帧抬脚
run2：仍不稳
```

结论：

```text
平滑调度改善 T2
T4 还没解决
```

## 146. Stage1 膝盖放松 + 非对称支撑调度（2026-11-29）

新增：

```text
src/core/servo/stage1KneeRelax.ts
```

膝盖稳定时降低主动支撑：

```text
activation 目标 0.35
下降快 4/s
恢复慢 0.8/s
```

支撑 slew 改为非对称：

```text
增加：600 N/s
减小：8000 N/s
```

回读：

```text
knee 支撑 tau：60.6N → 19.3N
hipY 基本不变
```

T4：

```text
两局无抬脚
minFz 284–403N
```

T6：

```text
firstLift≈2.69s
```

提交前：

```text
支撑增大幅被压慢
放松可以快速下降
```

这是目前最有效的一版。

## 179. IK 锁髋高/脚高（2026-11-30）

新增：

```text
SQC_IK_LOCK_HIP_Y=1
SQC_IK_LOCK_FOOT_Y=1
```

现在 IK 使用：

```text
captured hipY
captured foot target Y
```

不是实际 hipY / fz 修正后的 footY。

A/B：

```text
LOCK=0：T2 无抬脚
LOCK=1：T2 0.29s 抬脚
```

结论：

```text
IK 目标可以锁死
但当前支撑/姿态跟不上固定目标
```

下一步不是改 IK，而是修支撑/姿态让实际能贴住固定 IK。

## 180. 强制 IK 固定后（2026-11-30）

改动：

```text
worldIk = ikForVis
```

不再受 `postureOn` 影响，qRef 不会退回实际角。

结果：

```text
T2：0.26s 抬脚
```

结论：

```text
IK 目标已经固定
但实际 hip/knee 仍撑不住
```

下一步：

```text
修实际支撑/PD，让实际贴住固定 IK
```

不是再改 IK 目标。

## 181. 支撑力崩：target 在，Fz 掉到 0（2026-11-30）

```text
t      fzL fzR  tgtL tgtR  hipY
0.004  459 357  384  302   0.541
0.088  314 303  387  299   0.545
0.171  281 281  397  290   0.539
0.237  178 163  400  287   0.518
0.287    0  63  400  287   0.486
0.304    0   9    0  687   0.470
0.321    0   0    0  687   0.449
```

结论：

```text
Stage1 目标一直是 400/287N
实际 Fz 从 816 → 0
不是 target 降了
是 actual contact 没把力送达
```

`hip2Support/knee2Support` 回读为 0，也提示当前基线里这两个字段/支撑提案没有真正进入 applied。

真正的链路问题：

```text
Stage1 target
→ 支撑 proposal
→ applied
→ 接触 Fz
```

中间断了。

下一步：

```text
查 stage1Ext 的 support proposal 是否进 frame/executor
查左右脚接触为什么同时卸载
```

## 182. 支撑崩根因：左脚 contact/anchor 先掉（2026-11-30）

逐帧：

```text
t=0.281 L contact=true  anchor=true  fz 76
t=0.283 L contact=true  anchor=true  fz 68
t=0.285 L contact=false anchor=false fz 0
t=0.287 L contact=false anchor=false fz 0
       R contact=true  anchor=true  fz 59
       Stage1 target: fzL=0 fzR=687
```

结论：

```text
左脚不是被 Stage3 杀
不是磁铁杀
是 Stage0 接触状态先翻 false
```

接触一翻：

```text
Stage1 target fzL=0
左脚支撑提案消失
总支撑掉一半
右脚实际 Fz 也只有 59N
```

然后整体崩。

关键：

```text
脚没离地
但 fz 低于接触退出阈值
contact/anchor 被判定丢失
```

所以是：

```text
接触检测滞后/阈值问题
导致 Stage1 目标瞬断
```

不是 Stage3 闸门。

## 183. 脚抓地却丢支撑：contact 判定死循环（2026-11-30）

```text
支撑变弱
→ fz 下降
→ contact=false
→ Stage1 target fz=0
→ 支撑彻底消失
```

这是死循环，不是脚离地。

已尝试：

```text
footY < 0.09 仍视为可支撑
不再只依赖 contact
```

但 T0.7 仍抬脚，说明还有第二条链路清支撑/目标。

当前结论：

```text
不是 Stage3
不是磁铁
是 Stage0 contact → Stage1 target 的瞬断
```

## 184. 放宽接地门仍丢支撑（2026-11-30）

把接地阈值从 0.09 放到 0.15 后：

```text
T0.7 仍 0.32s 抬脚
```

结论：

```text
不是 footY 阈值
仍有别的链路把 Stage1 target/fz 清零
```

下一步必须直接查：

```text
stage1Pressure 输出的 fzL/fzR
stage1Ext 收到的 fzL/fzR
proposal 是否发出
```

## 185. IK 根本没发布：worldIk 为空（2026-11-30）

回读：

```text
__SQC_WORLD_IK = {}
```

逐帧：

```text
t=0.00 kref=-1.419 worldIk=null
t=0.30 kref=-1.444 worldIk=null
t=0.55 kref=-1.086 worldIk=null
```

结论：

```text
IK 没有运行
当前 kneeRef 不是 IK
是 pose/旧目标
```

所以：

```text
膝盖 qRef 会变
绘制看不到
支撑需求也不是 IK 支撑
```

根因在：

```text
worldGripOn / footTargetPose / ikForVis
```

任一为空，整个 IK 链都不发布。

下一步：

```text
先保证 footTargetPose 存在
再让 worldIk 发布
```

不是改膝关节/支撑。

## 186. 更正：footTargetPose 不是空（2026-11-30）

之前探针没有 `worldIk` 字段，导致误判。

实际：

```text
footTargetY ≈ 0.0686
footTargetPose 存在
```

但：

```text
__SQC_WORLD_IK 仍为空
```

说明不是脚目标缺，而是：

```text
squatFrame 没走到 worldIk 分支
或被前置 return 截断
```

下一步查 `squatFrame` 的早期 return/分支，不再怀疑 footTargetPose。

## 187. IK 已固定，qRef 在 0.52s 被别的写手覆盖（2026-11-30）

```text
t=0.431  worldIk kneeRef=-1.460  stage2 kneeRef=-1.458
t=0.500  worldIk kneeRef=-1.460  stage2 kneeRef=-1.460
t=0.521  worldIk kneeRef=-1.460  stage2 kneeRef=-1.114
```

H 在整个窗口固定：

```text
H = (-0.199, 0.536, 0.131)
```

结论：

```text
worldIk 现在已固定
qRef 前半段也跟 IK
0.521s 后 stage2 qRef 突跳
```

所以不是 IK 在变，是：

```text
另一个 pose/angle 写手覆盖了 Stage2 qRef
```

接下来查 0.52s 的最终 writer / `__PD_SPLIT`。

## 188. 0.52s qRef 跳变：不是 writer 覆盖，是 PoseRef 缺失（2026-11-30）

```text
t=0.510 final: hip_l/2=ext:stage1.tau knee_l/2=ext:stage1.tau
t=0.521 final: hip_l/2=ext:stage1.tau knee_l/2=ext:stage1.tau
```

所有提案：

```text
hip_l/2 : 只有 ext support stage1.tau
knee_l/2: 只有 ext support stage1.tau
```

结论：

```text
0.52s 没有 angle/pose 写手
qRef 不是被覆盖
是 PoseRef 缺失后回退到实际角
```

即：

```text
Stage2/PoseRef 在 0.52s 消失
qRef fallback = q
```

下一步：

```text
查为什么 pose/angle 写手在 0.52s 消失
```

不是 IK 目标。

## 189. PoseRef 消失 writer 审计（2026-11-30）

0.52s：

```text
final hip_l/2  = ext:stage1.tau
final knee_l/2 = ext:stage1.tau
```

所有提案：

```text
hip_l/2  : ['ext:support:stage1.tau@100']
knee_l/2 : ['ext:support:stage1.tau@100']
```

没有 angle/pose proposal。

结论：

```text
不是 writer 覆盖
是 PoseRef/angle writer 在 0.52s 不存在
qRef 回退当前角
```

下一步：

```text
查 pdg/setPoseRef 为什么在 0.52s 不运行
```

## 190. 0.52s pdg消失根因：fall 被判死（2026-11-30）

```text
t=0.460  fall=-1     footY=0.0779  hipY=0.473  fz=524
t=0.471  fall=-1     footY=0.0782  hipY=0.467  fz=503
t=0.510  fall=0.477  footY=0.0780  hipY=0.448  fz=568
t=0.521  fall=0.477  footY=0.0789  hipY=0.444  fz=854
```

`fall>=0` 后：

```text
squatFrame:
  if (st.fall >= 0) return;
```

所以：

```text
pdg 不再运行
PoseRef 不再写入
qRef 回退当前角
```

不是 IK，不是 Stage1 support，是 **法庭提前判死**。

下一步查：

```text
court fall 检测为什么在脚还接地时触发
```

## 191. 蹲姿判死改为姿态判死（2026-11-30）

移除：

```text
hipDrop > 8cm
comDrop > 8cm
bothLost > 0.15s
```

只保留：

```text
pitchΔ > 60°
rollΔ > 30°
```

结果：

```text
之前 0.51s 判死消失
PoseRef/pdg 不再在 0.52s 中断
T0.7 抬脚从 0.51s 延后到 0.58s
```

结论：

```text
承重/高度判死是误杀源
姿态判死后控制链保持运行
```

## 192. Stage1 支撑计算回读（2026-11-30）

```text
t=0.48 tgt 330  idH -35.7 static -35.6 full -35.7 appH -41.9 fz 274/260
t=0.52 tgt 326  idH -31.8 static -31.7 full -31.8 appH -31.8 fz 234/259
t=0.56 tgt 687  idH -83.6 static -83.0 full -83.6 appH   8.1 fz 114/187
t=0.57 tgt 319  idH -27.1 static -26.9 full -27.1 appH -13.4 fz   2/0
t=0.60 tgt 687  idH -72.2 static -73.1 full -72.2 appH -55.5 fz   0/0
```

结论：

```text
static/full ID 基本一致
applied 也基本跟 id
靶 fz 330/330 时，实际只有 250–280
```

所以：

```text
Stage1 计算不是完全乱
但实际 Fz 明显低于 target
```

另外 target 在 0.56s 跳到 687，再回 319，是另一个目标切换/回退问题。

下一步：

```text
1. 查 fz target 330 → 687 → 319 的切换
2. 查 idHip -35 时实际 Fz 为什么只有 260
```

## 193. target 330→687 切换来源（2026-11-30）

```text
t=0.560 fz 114/187  ext 687/0  pressure 687/0  legacy 687/0
t=0.571 fz 245/0    ext 687/0  pressure 687/0  legacy 687/0
t=0.610 fz 0/56     ext 0/0    pressure 0/0    legacy 0/0
```

结论：

```text
不是 Stage1 ID 突然算错
是 Stage1Pressure 先判定左脚 inactive
→ 左脚 fz=0
→ 全部负载给右脚
→ target 687/0
```

后面：右脚也 inactive，target 0/0，支撑全灭。

所以：

```text
target 切换 = 左右脚 active 状态切换
active 掉 = contact/anchor/footY 判定
```

实际 Fz 低于 target 也是同一条链：

```text
目标只在一只脚
实际接触/腿链送不到目标力
```

下一步：

```text
修 active/contact/anchor，不要修 Stage1 ID 公式
```

## 194. 单脚支撑回退（2026-11-30）

问题：Stage0 判左脚 contact/anchor false 时，Stage1Pressure 把 fzL 清零。

处理：

```text
footY < 0.15 且当前 fz=0
执行器沿用上一帧该脚 fz
```

结果：

```text
T0.7：无抬脚，maxFootY≈0.079
T2：仍 0.57s 抬脚
```

说明：

```text
单脚 fallback 能防瞬时断支
但不能单独解决后续失稳
```

## 195. Stage1 单链重构（2026-11-30）

Stage1 现在只走：

```text
hipY 目标/反馈
→ FzDes
→ CoPDes
→ 左右脚力分配
→ Stage1Ext ID
```

删除：

```text
Stage1Frame 的 pressure/legacy/fallback
Stage1Ext 的 contact/footY gate
```

Stage1 不再判断 contact/anchor，也不看 IK。

回读：

```text
T0.7：firstLift≈0.56s
```

结论：

```text
Stage1 链已收干净
稳定性仍未解决
```

## 196. Stage0/Stage1 职责收口（2026-11-30）

Stage0 新增：

```text
Stage0FootState.active
```

判定：

```text
contact
或 anchorActive
或 footY < 0.15
```

Stage1Demand 只用：

```text
l.active / r.active
```

不再自己判断 contact/footY。

删除：

```text
stage1Pressure.ts
stage1KneeRelax.ts
```

Stage1 当前单链：

```text
Stage0.active
→ hipY/Fz/CoP
→ 左右分配
→ Stage1Ext ID
```

## 197. 执行层两套 PD 收口（2026-11-30）

Stage2 不再直接写 driveTau：

```text
stage2Damping
stage2JointDirection
stage2LateralHold
```

执行层只保留：

```text
姿态 PD：hip/thigh/knee
支撑 PD：ankle/shin
```

Stage3 仍在最终命令审计之后，辅助磁铁默认关闭。

```text
Stage1：支撑力
Stage2：姿态目标/增益/authority
Stage3：门控 + 可选辅助
执行层：两套 PD
```

## 198. 两套 PD 逐帧审计（2026-11-30）

```text
t     hipQ  hipRef hipKp hipPD hipApp | kneeQ kneeRef kneeKp kneePD kneeApp fz
0.004 1.714 1.714  13.5   0.0  -41.8 | -1.421 -1.421 45.8   0.0   59.3 817
0.088 1.743 1.714  12.6  -1.3  -45.0 | -1.419 -1.424 42.9   1.6   61.9 688
0.171 1.775 1.711  12.6  -3.0  -43.2 | -1.425 -1.431 43.8   1.6   58.6 704
0.254 1.866 1.708  13.4  -7.7  -41.0 | -1.427 -1.441 42.7   2.4   60.0 688
0.337 2.005 1.706  15.3  -9.3  -34.9 | -1.424 -1.451 44.5   0.8   60.3 648
0.421 2.125 1.703  17.6 -11.4  -35.2 | -1.413 -1.458 44.2   0.4   60.6 674
0.504 2.228 1.702  19.5 -13.9  -36.5 | -1.388 -1.461 44.1   0.8   59.9 660
```

结论：

```text
T0.7 无抬脚
Fz 约 650–800N
```

髋：

```text
hipKp 只有 12–20
hip q 从 1.714 漂到 2.228
hip PD 只有 -1 到 -14N
```

膝：

```text
kneeKp 约 43–46
knee q 基本稳定
knee PD 约 0–2.4N
```

所以：

```text
膝姿态 PD 基本没事
髋姿态 PD 太弱，髋在慢慢漂
```

支撑：

```text
applied hip ≈ -35～-45N
applied knee ≈ 58～62N
```

不是 Stage2 drive；现在是执行层两套 PD 的真实输出。

## 200. Stage1 支撑力反馈（2026-11-30）

在 Stage1Ext 增加：

```text
fzErr = fzTarget - actualFz
fzUse = fzTarget * (1 + Kfb * clamp(fzErr/fzTarget, -0.5, 0.5))
```

默认：

```text
SQC_STAGE1_FZ_FEEDBACK=0.2
```

A/B：

```text
FB=0   ：T0.7 0.67s 抬脚
FB=0.2 ：T0.7 无抬脚，minFz≈541N
FB=0.4 ：T0.7 无抬脚，minFz≈503N
```

但：

```text
T2：0.66s 仍抬脚
T4：0.73s 仍抬脚
```

结论：

```text
Fz 反馈改善前 0.7s
不能解决后续失稳
```

## 201. IK 纯矢状面重构（2026-11-30）

`solveShankIKToFoot` 不再从当前 knee0/hip0 增量：

```text
hip0 = 0
knee0 = 0
foot0 = 0
```

只由固定 H、A、l1/l2 求 hip2/knee2。

回读：

```text
worldIk knee2 ≈ -1.447 固定
T0.7：无抬脚，minFz≈598N
T2：0.95s 抬脚
```

结论：

```text
IK 已纯矢状面
T0.7 稳
T2 仍会失稳
```

## 202. IK 固定 offset 重构（2026-11-30）

ShankLegRef 增加：

```text
hip2Offset
knee2Offset
```

只在捕获时计算一次。

IK：

```text
knee2 = -bend + knee2Offset
hip2  = hipGeo + hip2Offset
```

不再每帧使用：

```text
ref.qKnee2
ref.qHip2
ref.kneeBend
ref.hipGeo
```

结果：

```text
T0.7：0.60s 抬脚
```

结论：

```text
IK 已只依赖固定几何
但当前稳定时间没有改善
```

## 203. IK 绘制 targetKnee 改为固定矢状面（2026-11-30）

之前 targetKnee 用实际膝选弯曲方向：

```text
ka = actual knee
n = actual knee 去掉 H-A 分量
```

实际膝侧偏时，绘制目标膝也会转。

现在：

```text
n = normalize(cross(worldZ, H→A))
```

不再读实际膝。

结果：

```text
targetKnee 只由 H/A/l1/l2 决定
T0.7：0.61s 抬脚
```

## 204. Stage0/Stage1 审计（2026-11-30）

前 0.55s（未失稳）：

```text
Stage0 左脚：active 100%  contact 100%
Stage0 右脚：active 100%  contact 100%

左脚 foot x std 0.8mm, y 1.4mm, z 2.4mm
右脚 foot x std 0.7mm, y 0.8mm, z 1.6mm

左脚 CoP x std 1.3mm, z 2.9mm
右脚 CoP x std 1.3mm, z 1.9mm
```

结论：

```text
Stage0 抓地很牢
脚没有滑
CoP 摆动只有几 mm
```

Stage1：

```text
Fz target：633–725N
Fz actual：403–898N
hipY：0.508–0.544
```

结论：

```text
Stage1 target 稳定
actual Fz 大幅偏离 target
```

所以当前主问题不是 Stage0，而是：

```text
Stage1 支撑力没有稳定跟随 target
```

T2 首次抬脚：

```text
0.61s
```

## 205. Stage1 每腿 Fz 力闭环（2026-11-30）

在 Stage1Ext：

```text
forceErr = fzTarget - actualFz
forceScale = 1 + Kp * clamp(forceErr/fzTarget, ±0.5)
id.hip/knee/ankle *= forceScale
```

默认：

```text
SQC_STAGE1_FORCE_KP=0.4
scale ∈ [0.5, 1.5]
```

A/B：

```text
KP=0   ：T0.8 0.59s 抬脚
KP=0.4 ：T0.8 无抬脚
KP=0.8 ：T0.8 无抬脚，minFz≈577N
```

但：

```text
T2：0.61s 抬脚
T4：0.65s 抬脚
```

结论：

```text
每腿 Fz 闭环能稳住前 0.8s
不能解决后续失稳
```

## 206. Stage2 重构设计（2026-11-30）

### 边界

```text
Stage1：支撑力
Stage2：姿态，参考 IK
Stage3：门控通过后才允许辅助回正
执行层：两套 PD
```

Stage2 只输出：

```text
qRef
kp/kd
authority
```

不输出：

```text
支撑 tau
driveTau
磁铁
```

### 当前 Stage2 问题

```text
stage2Policy：统一误差增益
stage2HumanPosture：手写偏置
stage2PostureControl：IK authority
stage2Gains：乘 kp/kd
```

缺：

```text
明确的姿态状态机
髋/膝独立策略
人体肌肉刚度/阻尼表
韧带被动项
```

### 目标结构

```text
stage2PostureState.ts
  骨盆/躯干倾角
  髋/膝实际角
  IK 误差
  CoM/CoP
  状态：HOLD / HIP / KNEE / RECOVER

stage2HipStrategy.ts
  髋目标 = IK + 骨盆/躯干小修正
  髋刚度/阻尼
  限幅

stage2KneeStrategy.ts
  膝目标 = IK
  屈曲/防塌
  膝刚度/阻尼

stage2Impedance.ts
  人体刚度/阻尼范围
  韧带 passive 刚度
  共收缩
  速率限制

stage2Arbitration.ts
  髋/膝/踝策略优先级
  支撑不足时降权
  Stage3 不稳定时冻结
```

### 手写策略

```text
HOLD：
  误差在死区
  qRef = IK
  低修正

HIP：
  骨盆/躯干偏
  髋目标小幅修正

KNEE：
  膝屈曲不足/过度
  膝目标小幅修正

RECOVER：
  大扰动
  只保稳定
```

### 人体参数

```text
髋：
  kp 中高
  kd 高
  tau 上限人体范围

膝：
  kp 中
  kd 高
  屈曲范围限制

踝：
  kp/阻尼低
  主要调 CoP
```

膝盖韧带：

```text
接近伸直：被动刚度升高
正常屈曲：低被动刚度
过屈：阻尼增加
```

韧带项作为独立 passive，不塞进 kp。

### IK

```text
Stage2 唯一参考 = IK
qRef 始终围绕 IK
偏置限幅
不跟随实际膝/髋漂移
```

### 验收

```text
Stage2 不写支撑
Stage2 不写 driveTau
髋/膝目标围绕 IK
HOLD 状态无高频抖动
HIP/KNEE 状态平滑切换
Stage3 不稳定时 Stage2 不强行回正
```

## 207. Stage2 状态机重构第一版（2026-11-30）

新增：

```text
stage2PostureController.ts
```

状态：

```text
HOLD / HIP / KNEE / RECOVER
```

输出：

```text
hipBias / kneeBias
hipKpScale / hipKdScale
kneeKpScale / kneeKdScale
authority
state
```

`stage2Gains` 改为直接消费该控制器：

```text
不再使用 stage2Policy
不再使用 stage2HumanPosture
不再使用 stage2PostureControl
```

结果：

```text
T0.8：0.56s 抬脚
```

结论：

```text
结构已切换
参数/状态阈值还没调好
```

## 208. Stage2 五模块拆分（2026-11-30）

新增：

```text
stage2PostureState.ts
stage2HipStrategy.ts
stage2KneeStrategy.ts
stage2Impedance.ts
stage2Arbitration.ts
```

职责：

```text
State：HOLD/HIP/KNEE/RECOVER
HipStrategy：髋偏置
KneeStrategy：膝偏置
Impedance：髋/膝 kp/kd scale
Arbitration：组合输出
```

控制器只做组装。

结果：

```text
T0.8：无抬脚，minFz≈536N
T2：0.64s 抬脚
T4：0.58s 抬脚
```

结论：

```text
Stage2 模块边界清楚
稳定性仍未解决
```

## 209. Stage2 可行性审计（2026-11-30）

```text
IQ qRef：固定
hipRef ≈1.70  kneeRef≈-1.45
实际 hip q 漂到 2.34，err 0.64
disturbanceNorm≈0.29
poseErrMax≈0.65
ankleSat≈0
```

结论：

```text
IK 参考固定
扰动/加速度有读数
但进入 recover 后曾把 hip/knee bias 清零
Stage2 等于停止回正
```

已修：

```text
recover 不再清零 hip/knee bias
只在 hold 时停
```

结果：

```text
T0.8：0.76s 抬脚
T2：0.71s 抬脚
```

可行性：

```text
hip/knee tauMax 足够（800/450）
当前 PD 远未饱和
姿态回正在力矩上存在可行解
但状态机/策略还没利用好
```

## 210. Stage2 肌肉阻抗参数层（2026-11-30）

新增：

```text
stage2Muscle.ts
```

只输出 PD 增益 scale：

```text
hip kp/kd
knee kp/kd
```

人体基准：

```text
hip  kp1.15 kd1.35
knee kp1.00 kd1.40
```

叠加激活/共收缩：

```text
activation = |err|/0.10 + |qd|/1.5
scale 上限 1.8
```

不输出：

```text
tau
driveTau
支撑
```

回读：

```text
T0.8：8 帧抬脚，maxFootY≈0.096
```

结论：

```text
肌肉阻抗层已接入
参数/状态还需继续修
```

## 211. Stage2 学习策略接口（2026-11-30）

新增：

```text
stage2Policy.ts
tools/_train-stage2.ts
```

策略输出：

```text
hipBias L/R
kneeBias L/R
hipKpScale L/R
kneeKpScale L/R
```

输入：

```text
IK err L/R
hip/knee qd L/R
trunkPitch/roll
disturbanceNorm
reserve
```

约束：

```text
只输出 bias + kp/kd scale
不出 tau
不出支撑
仍由 PD 执行
```

训练入口：

```text
TRAIN_POP=12 TRAIN_GEN=8 TRAIN_T=1.2 node tools/run.mjs _train-stage2
```

当前：

```text
线性策略 + CEM 可运行
尚未训练出稳定策略
```

## 212. Stage2 在线可行性检查（2026-11-30）

新增：

```text
stage2Feasibility.ts
```

检查：

```text
IK：hip/knee err <= 0.35
tau：髋/膝/踝 util <= 0.90
CoP：margin >= 0.002
Fz：总支撑 >= 300N
```

输出：

```text
__SQC_STAGE2_FEAS
```

T0.8 回读：

```text
0.00–0.20：ok
0.30：IK 先失效（err≈0.44）
0.59：Fz 也失效
tau util 仍≈0
```

结论：

```text
可行性检查已在线
当前系统先丢 IK，再丢支撑
```

## 213. Stage2 理论力矩/扰动提前量（2026-11-30）

理论力矩：

```text
hip  kp=1200 kd=20
knee kp=170  kd=8
tauReq = kp*|err| + kd*|qd|
```

回读 T1：

```text
0.10  trig=ankle  IKerr=0.09  tauReq=138  util=0.17
0.19  trig=hip    IKerr=0.24  tauReq=330  util=0.41
0.28  IKerr=0.42  tauReq=541  util=0.68
0.46  IKerr=0.59  tauReq=731  util=0.91
0.74  Fz=0        tauReq=705  util=0.88
```

结论：

```text
扰动检测提前：0.10 ankle，0.19 hip
IK 误差 0.28 时，力矩只用了 68%
IK 误差 0.46 时，才接近 91%
失效前存在力矩可行窗口
```

当前失败原因：

```text
不是没有理论力矩
是实际 applied 没把理论力矩用出来
```

## 214. Stage2 出力链路（2026-11-30）

回读：

```text
stage3Gate：false，但 stage3Audit.rejected={}
hip2 applied≈-50N
knee2 applied≈+60N
```

结论：

```text
Stage3 没毙
命令进了 PD
但 hip2/knee2 基础 kp=50，cap=150
Stage2 scale 上限 1.8，输出仍只有几十牛
```

提高基础出力：

```text
HIP2_KP=300 CAP=600 SUPPORT_KP=150 CAP=350
T0.8 无抬脚，minFz≈425

HIP2_KP=600 CAP=800 SUPPORT_KP=300 CAP=450
T0.8 无抬脚，minFz≈303

T2 反而 0.54–0.55s 抬脚
```

判断：

```text
Stage2 出力不是门控问题
是 hip2/knee2 基础增益/上限太低
但单纯加大基础增益会破坏 T2 支撑时序
```

## 215. Stage1 支撑力是否被利用（2026-11-30）

回读：

```text
t=0.00  fzDes=743  fzAct=843  tauDes=-29 tauAct=39
t=0.25  fzDes=753  fzAct=673  tauDes=4   tauAct=4
t=0.42  fzDes=916  fzAct=530  tauDes=63  tauAct=1
t=0.59  fzDes=1105 fzAct=549  tauDes=67  tauAct=1
```

结论：

```text
Fz 目标持续升高
实际 Fz 持续下降
Stage1 tauDes 到 67N
Stage1 tauAct 只有约 1N
Stage2 hip/knee applied 只有 -50/+60N
```

判断：

```text
不是 Stage2 不愿发力
是 Stage1 支撑力没有真正发出来
Stage2 没有可利用的支撑基线
```

Fz 反馈还在把目标越推越高：

```text
fzDes 743 → 1105
fzAct 843 → 549
```

这是明显的执行链/支撑力失败，不是 Stage2 策略问题。

## 216. Stage1 支撑不再被 Stage2 误差缩放（2026-11-30）

发现：

```text
stage1Ext 中 SQC_POSTURE_AUTHORITY 默认 1
hip/knee 支撑 tau 会按 Stage2 姿态误差缩小
误差越大，支撑越小
```

这是 Stage2 抢 Stage1 支撑的直接冲突。

修改：

```text
SQC_POSTURE_AUTHORITY 默认 0
```

结果：

```text
T0.8：无抬脚，minFz≈159
T2：0.96s 抬脚（之前 0.65s）
```

判断：

```text
Stage1 支撑不再被 Stage2 误差削弱
T2 改善
但 Fz 仍然偏低
```

## 217. 进入伺服首帧加速度检查（2026-11-30）

新增可行性项：

```text
acc：max |hip/knee qdd| <= 80
```

回读：

```text
t=0.004 qdd=0    ok
t=0.006 qdd=66   ok
t=0.008 qdd=91   acc 失败
t=0.010 qdd=79   ok
```

结论：

```text
首帧本身是 0
但第二/第三帧 knee 加速度到 66–91
不能只看首帧
当前不能只依赖 Stage2
```

## 218. 伺服交接后首段加速度/权限（2026-11-30）

交接后前几帧：

```text
t=0.004 qdd=0   auth=72N tauReq=0
t=0.006 qdd=60  auth=73N tauReq=5
t=0.008 qdd=74  auth=73N tauReq=7
t=0.012 qdd=35  auth=71N tauReq=13
t=0.033 qdd=42  auth=74N tauReq=29
```

结论：

```text
交接首段加速度 <= 80
Stage2 authority≈72N
tauReq < authority
=> 交接时刻合格
```

但后面：

```text
tauReq 继续上升
authority 只有约 72N
```

所以：

```text
交接首段：可以依赖 Stage2
持续阶段：Stage2 权限还不够
```

## 219. IK 偏差与加速度准确性（2026-11-30）

IK：

```text
err = qRef - q
qRef 固定
IK err 与 qRef-q 完全一致
```

结论：

```text
IK 偏差准
```

加速度：

```text
qdd 是低通+死区后的值
qdd vs 原始 dqd/dt 差 2–10 倍
```

回读：

```text
t=0.006 qdd=12.5 raw=62.5
t=0.006 qddK=-62 rawK=-310
```

结论：

```text
qdd 不准
原始加速度噪声大
```

修改：

```text
JointDetect 增加 qddRaw
Stage2 policy 输入加入 hip/knee qddRaw
```

现在 Stage2 看：

```text
IK err
qd
qdd（滤波）
qddRaw（原始）
```

仍需：

```text
对 qddRaw 做更稳的估计/限幅
```

## 220. Stage2 训练观测/动作/奖励（2026-11-30）

观测归一化：

```text
IK err /0.30
qd /3.0
qddRaw /120
trunk /0.30
disturbance /0.50
```

动作限幅：

```text
hipBias ±0.08
kneeBias ±0.06
kp/kd scale 1.0–1.8
```

奖励：

```text
+ 存活时间
- IK 误差平方
- 加速度平方
```

终止：

```text
IK err > 0.8
fall
Fz < 50
```

训练入口：

```text
TRAIN_POP=12 TRAIN_GEN=8 TRAIN_T=1.2 node tools/run.mjs _train-stage2
```

结论：

```text
观测、动作、奖励、终止已接上
策略仍未训练稳定
```

## 221. 网页 Stage2 训练按钮（2026-11-30）

新增：

```text
index.html：Stage2训练按钮 + 日志面板
main.ts：POST /api/stage2-train，轮询状态
vite.config.ts：dev 中间件启动 tools/_train-stage2
```

保存：

```text
data/stage2/best.json       最新最优
data/stage2/results.json    历史
public/stage2-policy.json   网页可直接 fetch
```

使用：

```text
npm run dev
打开网页
点 Stage2训练
```

训练结束后面板显示日志和保存路径。
