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
