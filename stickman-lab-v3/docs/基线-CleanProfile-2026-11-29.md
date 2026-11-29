# 基线：Clean Profile（2026-11-29）

## 定位

以当前版本为基线，不回到旧支撑，不改架构方向。

```text
Stage 0 实际状态
→ PoseRef
→ Stage1 静态支撑
→ FrameCommand
→ PD
```

## 默认 profile

```text
SQC_STAGE1_EXT=1
SQC_STAGE1_ONLY=1
SQC_POSEREF=1
SQC_PD_SPLIT=1
SQC_SUPPORT_QP=0
SQC_FLOATING_ID=0
SQC_CONTACT_FULL_SHADOW=0
SQC_SUPPORT_ONLY_QP=0
SQC_SUPPORT_ONLY_CHAIN=0
SQC_PURE_QP=0
```

## 当前行为

```text
Stage1 目标支撑：mg + comZ/footZ 分配 + XCoM CoP
Stage1 校验：ΣW、CoP
Stage1 ext：静态 ID，qdd=0
PoseRef：anchor IK
```

## 已知

```text
支撑与接触长时保持仍不稳
当前不是稳定性能基线
```

## 真实回读

```text
T=3s：无抬脚
minFz≈6N
```

## 下一步

```text
代码结构重构，不改变本基线行为
```

顺序：

```text
Stage0 模块
PoseRef 模块
Stage1 模块
FrameCommand 组装
旧链退出
```

## 重构记录

### Stage0 单一入口

```text
src/core/servo/stage0Frame.ts
  updateStage0 / getStage0
```

```text
squatClean 不再重复 buildStage0
SquatCommand 通过 getStage0 复用同一份实际状态
```

行为未改，仍是当前 Clean Profile 基线。

## Stage1 隔离

Clean Profile 下：

```text
SQC_STAGE1_ONLY=1
→ 停用旧 V2 W/fZ 覆盖
→ 停用旧 supportQp/floating
```

写手回读：

```text
hip/knee:
  angle squat.hip2/knee2
  ext stage1.tau @100

foot:
  angle squat.footPosture
  ext stage1.tau @100
```

旧 support ext 已不再出现。

回读：

```text
T=3s：无抬脚，minFz≈366N
T=4s：firstLift≈1.00s
T=6s：firstLift≈1.05s
```

结构干净，长时稳定仍未解决。

## Stage1 单一入口

新增：

```text
src/core/servo/stage1Frame.ts
  stage1Frame(w, Stage0State, mass)
    → buildSupportTarget
    → applyStage1Ext
```

SquatCommand 只调用一次，不再分别调用目标与 ext。

## PoseRef 单一入口

新增：

```text
src/core/servo/poseFrame.ts
  poseFrame(w)
    → publishPoseRefs
```

SquatCommand 不再直接调用 publishPoseRefs。

## FrameCommand 收口 / 旧支撑退出

FrameCommand 仍由唯一出口组装：

```text
proposalBus 仲裁
→ createFrameCommand
→ patchJoint
→ PD / executor
```

Clean Profile 下：

```text
SQC_SUPPORT_QP=0
SQC_FLOATING_ID=0
SQC_STAGE1_ONLY=1
```

因此旧支撑链已退出：

```text
旧 supportQp：不写
旧 floating：不写
旧 hip2/knee2 support ff：清零
lowerCommand.ankleSupport：关闭
```

仍然保留的旧底座：

```text
姿态 PD / IK qRef
静态 ID
FootPosture
PD 执行
```

这些是姿态/执行底座，不是旧支撑链。

当前写手：

```text
angle: PoseRef / FootPosture
ext support: stage1.tau
```

FrameCommand 组装没有第二出口。

## 2026-11-29 基线更新：Full Lower ID

默认：

```text
SQC_STAGE1_FULL_ID=1
SQC_STAGE1_FULL_SIGN=-1
```

Stage1：

```text
τ_l = h_l − J_c,lᵀW + M_ll q̈_plan
q̈_plan = 0
```

回读：

```text
T=4s：firstLift≈1.38s
maxFootY≈0.103
minFzTotal≈78N
```

这是当前效果基线，不是稳定完成版。

## 删除清单

无引用旧模块已删除：

```text
baselineTone
bilateralInverseDynamics
rightingScheduler
shankLateral
supportController
```
