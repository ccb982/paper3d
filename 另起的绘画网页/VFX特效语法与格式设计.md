# VFX 特效语法与格式设计（v0.2）

> 归属：`另起的绘画网页` / 目标消费方：`全新的游戏` 运行时
> 状态：草案（先跑通一个标杆爆炸，再补全）
> 更新：2026-12-08 · v0.2

---

## 0. 本版三个硬要求

1. **旧特效格式全兼容**：现有 `hit-effect` / `.scene.zip` 资产不改、不迁移、不重导，旧路径零改动。
2. **纹理优先**：运行时以 shader + 自研 FTX 纹理为核心，语法必须能发挥 base/residual/atlas/通道 的优势。
3. **吸收成熟格式的优点**：MaterialX 的 `valuecurve`、Lottie 的关键帧/遮罩、USD 的 variant、Effekseer 的 renderer 类型、SPARK 的模块划分。

---

## 1. 兼容承诺（不可破坏）

### 1.1 三条红线

- **旧导出器不改**：`assetBundleExport.ts` 现有的 `mainCanvasPackage` / `hit-effect` 输出保持逐字节不变。
- **旧资产不迁**：已经导出的 `.scene.zip` / `.ftx3.gz` 原样能加载、能播。
- **旧格式不解析**：新解释器**只读新成员**；读不到就走旧路径，不做兼容层猜测。

### 1.2 共存方式

```
xxx.scene.zip
├── manifest.json
├── textures/frames.ftx3.gz     ← 旧成员，不动
├── per_frame_data/frame_N.json ← 旧成员，不动
├── annotations.json            ← 旧成员，不动
└── vfx.json                    ← ★ 新增可选成员（没有它 = 旧资产）
```

运行时按 `type` 分派：

```ts
const vfx = readVfxMember(zip);        // 没有 → null
if (vfx && vfx.type === 'vfx') playVfx(vfx);
else playLegacy();                      // 旧 hit-effect / 原 FTX 播放，一行不改
```

### 1.3 版本号

| 格式 | 版本 | 状态 |
|---|---|---|
| `hit-effect` | `version: 1` | **冻结** |
| `mainCanvasPackage` | `manifest.v…` | **冻结** |
| `vfx`（本设计） | `v: 2` | 演进 |

`vfx.json` 的 `v` 只增不减；旧解释器遇到更高 `v` → 拒绝并回退旧路径，不崩。

---

## 2. 硬约束（沿用 v0.1）

| 约束 | 后果 |
|---|---|
| 本机不支持 `KHR_parallel_shader_compile` | 禁止 per-effect shader；类型必须封闭 |
| 目标含微信小程序 | 无 compute / transform feedback；只走 CPU + instanced |
| 材质"直渲到屏幕"（自写 sRGB、`toneMapped:false`） | 不做全屏 RT 后处理；光晕靠纹理层 |
| 编辑器 three 0.170 / 游戏 0.185 | 共享 shader 只能是纯 GLSL 字符串 |
| 旧资产冻结 | 新格式只做**增量成员**，不改旧成员语义 |

---

## 3. 设计原则（v0.2 更新）

1. **一切皆节点**：`effect` 容器 → `node` 树；`group` 只做变换继承。
2. **类型封闭**：`type` 固定枚举，一个 type = uber-shader 的一个分支。
3. **曲线是数据**：`valuecurve`（MaterialX 式：帧范围 + 采样数组），导出即烘焙。
4. **纹理是主角**：所有"运动"优先用纹理/UV 表达（atlas、scroll、flow、matte），而不是加几何或加 pass。
5. **可复用**：`preset` / `variant` / `use` / `override`，不做继承树。
6. **成本编译期可算**：draws / instances / 采样数，超预算直接拒绝导出。

---

## 4. 纹理优先：FTX 能给你什么

### 4.1 FTX 的两个天然通道

| 通道 | 内容 | 精度 | 用途 |
|---|---|---|---|
| `base` | HSL（色相/饱和/亮度/alpha） | Float32 或 RGBA8 | 静态形状与颜色；**可做色相偏移**（RGB 纹理做不到干净换色） |
| `residual` | HSLA 残差 | RGBA8 | 细节/高光/边缘；可随时间单独增益 |

所以一个节点可以同时拿到"底形"和"细节"两层，**一次 draw、两次采样**。

### 4.2 纹理能力清单（语法直接暴露）

| 能力 | 语法 | 额外采样 | 额外 draw |
|---|---|---|---|
| FTX 双通道 | `tex { mode ftx  base frame(0)  residual frame(0) }` | +1 | 0 |
| 通道当遮罩 | `channel r|g|b|a` 或 `mask frame(2).a` | +1 | 0 |
| 图集子帧 | `atlas (u,v,w,h)` + `frameCurve curve(...)` | 0 | 0 |
| UV 动画 | `uv { scroll curve(...)  rot curve(...)  scale curve(...) }` | 0 | 0 |
| 流场扭曲 | `flow frame(3)` 或 `warp { mode flow }` | +1 | 0 |
| 轨道遮罩 | `matte "<layerId>"` | +1 | 0 |
| 色相偏移 | `hue curve(...)`（仅 `mode ftx`） | 0 | 0 |
| 残差增益 | `residualGain curve(...)` | 0 | 0 |
| 色带 | `color ramp(...)`（1D LUT） | 0 | 0 |

**结论：纹理类特性只花采样，不花 draw。** 这是"开销尽可能小"的核心。

---

## 5. 语法总览 v2

```
vfx 2 "<name>" {
  duration <s>
  size <m>
  space billboard | ground | axis
  # ★ 世界位置/朝向/缩放由运行时 spawn 传入；本文件只描述"局部空间"
  budget { draws <= n  instances <= n  samples <= n  fillPx <= n  overdraw <= n }
  post { shake <0..1>  hitstop <s>  flash <0..1> }

  preset "<id>" { ...node... }        # 可复用节点
  variant "<id>" { ...覆盖字段... }    # 变体（USD variant 思路）

  node <id> { ... }
  group <id> { at (...) rot (...) scale (...) node ... }
}
```

- 坐标米、旋转度、时间秒。
- `at` 相对特效原点；`group` 内相对父节点。
- 不允许任意表达式；只允许曲线/随机/预设/变体。

---

## 6. 节点公共头

```
node <id> {
  type   <Type>
  at     (x, y, z)
  time   start <s>  life <s>

  scale   valuecurve(...) [easing <name>]
  scale2  valuecurveX(...) valuecurveY(...)
  alpha   valuecurve(...)
  rot     valuecurve(...)

  tex {
    mode      ftx | rgba | sdf          # 默认 rgba
    base      frame(<n>) | atlas(<u>,<v>,<w>,<h>)
    residual  frame(<n>)                # 仅 mode ftx
    mask      frame(<n>).a              # 可选
    flow      frame(<n>)                # 可选（流场）
    channel   r | g | b | a             # 把纹理通道当参数
    uv        { scroll valuecurve(...)  rot valuecurve(...)  scale valuecurve(...) }
    frameCurve valuecurve(...)           # 图集子帧动画（0..frameCount-1）
  }

  hue           valuecurve(...)          # 仅 ftx：色相偏移
  residualGain  valuecurve(...)          # 仅 ftx：残差强度
  color         ramp(t:#rrggbbaa, ...)
  warp          { mode noise|flow|radial  amount valuecurve(...)  freq <n>  speed <n> }
  blend         add | normal | screen | multiply
  matte         "<layerId>"              # 轨道遮罩：用另一层的 alpha 裁切
  softness      <0..1>
  depth         on | off

  params { ... }
}
```

### 关键点

- `tex.mode: ftx` 时，shader 直接跑 FTX 合成（复用现有 `FTX_COMPOSITE_GLSL`），**不额外合成到 RT**。
- `matte` 只加一次采样，不增加 draw；被引用的层必须在本层之前声明。
- `frameCurve` 是"图集第几帧"的曲线，用于 flipbook；`atlas` 决定格子。

### 6.1 坐标与变换（世界锚点 + 局部坐标）

**一句话**：整个特效组只有**一个世界变换**（spawn 时给），组内所有坐标都是**局部坐标**。

#### 约定

- `spawn` 传入 `position`（必填）、`rotation`（可选，yaw/pitch/roll）、`scale`（可选，默认 1）。
- 文件里的一切坐标都在**局部空间**：原点 = 特效组原点，**单位米，+Y 向上**。
- 覆盖范围：`node.at`、`group` 的变换、`ribbon.path`、`decal` 的 XZ、`matte` 引用，全部局部。
- **禁止在节点里写世界坐标**——否则特效无法跟随挂点、无法复用、也无法整体旋转。

#### 变换链

```
world = M_spawn(position, rotation, scale)
      × M_group(嵌套 ≤ 2 层)
      × M_node(at, rot, scale)
```

- **位置**：完整走这条链。
- **朝向**（quad 的 facing）在位置之后决定：
  - `space billboard`：朝向替换为**面向相机**；位置仍走链。
  - `space ground`：朝向固定为 XZ 平面（+Y 法线）；位置走链。
  - `space axis`：朝向由 `params.axis` 指定；位置走链。
- `node.rot` 是**绕节点自身朝向轴**的旋转，在 billboard/ground 之后应用。
  （所以烟绕视线转、地面贴片绕 Y 转，不会因为 billboard 而变成绕世界轴。）

#### `size` 的语义（重要）

- `size` = **作者标称高度（米）**，只用于：编辑器取景、`fillPx` 估算、默认挂点参考。
- **不参与变换**。运行时想整体放大 → `spawn(scale)`，不要改 `size`。
- 这样同一份特效可以被不同体型的敌人复用，而不用改文件。

#### matte / preset 的坐标

- `matte` 引用的层必须在**同一个 effect 的同一局部空间**内，不跨 effect。
- `preset` 展开后仍是局部坐标；`use` 时用 `override.at` 定位。
- `group` 导出时烘焙成矩阵，但**仍然在局部空间**，不需要知道世界位置。

#### 编辑器预览

- 固定用 `spawn(position=(0,1,0), rotation=0, scale=1)` + 地面网格预览。
- 预览里拖拽的是 `node.at`（局部），不是世界坐标。
- 这样"编辑器所见 = 游戏里 spawn 后的样子"，不会因为世界坐标写死而偏移。

---

## 7. 类型清单（沿用 + 补充）

| type | 形态 | 专属 params | 纹理相关 |
|---|---|---|---|
| `flash` | 贴片 | `intensity` | 常用 `rgba` |
| `ring` | SDF 环 | `width` `softness` `segments` `innerFade` | 可无纹理，纯 SDF |
| `smoke` | billboard | `density` `rise` `dissipation` `drag` | `ftx` + `flow` |
| `ribbon` | 路径带 | `path[]` `widthCurve` `twist` `taper` `uvTiling` | `atlas` 沿长度采样 |
| `lightning` | 折线带 | `segments` `jitter` `branch` `taper` `width` | `rgba` 亮带 |
| `spark` | 粒子 | `count` `speed` `spread` `gravity` `drag` `streak` | `atlas` |
| `debris` | 小片 | `count` `gravity` `bounce` `spin` | `atlas` |
| `sheet` | 弯曲面片 | `width` `height` `bend` `segments` | `ftx` |
| `decal` | 地面贴片 | `groundAlign` `fade` | `ftx` |

> 新增 type = uber-shader 加固定分支 + 更新本表，**不允许自定义 shader**。

---

## 8. 字面量（吸收 MaterialX / Lottie）

### 8.1 曲线：`valuecurve`（MaterialX 式）

```
valuecurve(0:0.3, 0.2:1.4, 1:0.9) [easing expoOut]
```

编译为：

```jsonc
{ "valuerange": [0, 31], "valuecurve": [0.3, 0.42, ...] }   // 32 采样
```

- `valuerange` 明确"这段数组对应 0..31 帧"，以后改采样率不歧义。
- 插值：编辑器存贝塞尔（Lottie 的 `i/o` 手柄），导出时按 32 点采样；运行时**不解释贝塞尔**。

### 8.2 关键帧（编辑器内部，不导出）

```jsonc
// Lottie 风格：t 时间、v 值、i/o 手柄
{ "t": 0.0, "v": 0.3, "o": { "x": 0.42, "y": 0.0 } }
```

### 8.3 其他

```
ramp(0:#ffffff, 0.4:#ff8a3c, 1:#00000000)
rand(3, 7)          pick(#fff, #ffd9a0)          seed <int>
```

### 8.4 预设与变体（MaterialX inheritance / USD variant）

```
preset "smoke_base" {
  type smoke
  time start 0  life 0.8
  params { density 0.8  rise 0.6 }
}

node smoke_a {
  use "smoke_base"
  override { life 0.95  at (0, 0.2, 0) }
}

variant "heavy" {
  override { params.density 1.0  scale valuecurve(0:0.5, 1:1.5) }
}
```

- `use` 只允许引用 `preset`，**不允许循环引用**。
- `variant` 只覆盖字段，不新增字段。
- 编译后全部展开成扁平节点，运行时无继承。

---

## 9. 组合与遮罩

### 9.1 轨道遮罩（Lottie / AE 思路）

```
node smoke {
  type smoke
  tex { mode ftx  base frame(1)  residual frame(1) }
  matte "ring"                 # 用 ring 层的 alpha 当裁切
  blend add
}

node ring {
  type ring
  params { width 0.06 }
  blend normal
}
```

- 被引用层必须**先声明**；编译器按声明顺序建依赖，成环直接报错。
- 成本：+1 次采样，0 额外 draw。
- 用途：环形烟、能量罩、被形状约束的火焰。

### 9.2 分组

```
group "upper" {
  at (0, 0.6, 0)
  node ... 
}
```

- 导出时**烘焙成矩阵**，运行时不再遍历树。
- 矩阵仍在**局部空间**；世界变换只在 spawn 时乘一次（见 §6.1）。
- 嵌套深度 ≤ 2。

---

## 10. 完整示例（标杆爆炸，用满纹理能力）

```
vfx 2 "explosion_a" {
  duration 0.90
  size 2.4
  space billboard
  budget { draws <= 3  instances <= 64  samples <= 8  fillPx <= 400000  overdraw <= 8 }
  post { shake 0.35  hitstop 0.02 }

  node core {
    type flash
    time start 0  life 0.08
    scale valuecurve(0:0.3, 1:1.2) easing expoOut
    tex { mode ftx  base frame(0)  residual frame(0)  residualGain valuecurve(0:0, 0.2:1, 1:0) }
    hue valuecurve(0:0, 1:0.08)
    color ramp(0:#ffffff, 1:#ffd9a0)
    blend add
  }

  node shock {
    type ring
    time start 0  life 0.20
    scale valuecurve(0:0.25, 1:1.8) easing expoOut
    params { width 0.08  softness 0.15  segments 64 }
    warp { mode noise  amount valuecurve(0:0, 0.3:0.2)  freq 8  speed 2 }
    color ramp(0:#ffffff, 0.4:#ff8a3c, 1:#00000000)
    blend add
  }

  node smoke {
    type smoke
    at (0, 0.2, 0)
    time start 0.02  life 0.85
    scale valuecurve(0:0.4, 1:1.3)
    alpha valuecurve(0:0, 0.08:0.7, 1:0)
    tex {
      mode ftx  base frame(1)  residual frame(1)
      uv { scroll valuecurve(0:(0,0), 1:(0.12,0.06))  rot valuecurve(0:0, 1:12) }
      flow frame(3)
    }
    matte "ring"                 # 烟雾被冲击环裁一刀，边缘更"炸"
    params { density 0.8  rise 0.6  dissipation 0.4 }
    color ramp(0:#3a2a20, 1:#0a080600)
    blend normal
  }

  node sparks {
    type spark
    count 12
    at (0, 0.3, 0)
    time start 0  life 0.6
    tex { mode rgba  atlas (0,0,0.25,0.25)  frameCurve valuecurve(0:0, 1:3) }
    params { speed rand(3,7)  spread 360deg  gravity 9  drag 0.1  streak 0.06 }
    scale valuecurve(0:0.08, 1:0.01)
    color ramp(0:#fff2c0, 1:#ff6a00)
    blend add
  }
}
```

编译结果：`add` 组（core + shock + sparks）+ `normal` 组（smoke）= **2 draw**。

---

## 11. 性能开销模型（设计核心）

### 11.1 两本账，不能混算

| 账本 | 内容 | 量级 | 什么时候付 |
|---|---|---|---|
| **CPU** | draw call、uniform 更新、buffer 上传、spawn | 3~5μs / draw | 每帧，只要对象在渲染列表里 |
| **GPU** | 片元数 × 采样 × ALU、带宽、overdraw | 见 §11.3 | 只有**像素被光栅化**时 |

"纹理特性只花采样"指的是：**不增加 draw（CPU 账），只增加 TMU/带宽/少量 ALU（GPU 账）**。

### 11.2 什么时候付

| 状态 | CPU | GPU |
|---|---|---|
| 特效没生成 | 0 | 0 |
| 生成了但 `visible=false` | 0 | 0 |
| 在视锥外（正常 cull） | ~0 | 0 |
| 视锥外但 `frustumCulled=false` | 极小的顶点开销 | 0（无片元） |
| 在屏幕内 | 每 draw 3~5μs | **覆盖像素 × 层数 × 采样** |

### 11.3 公式（真正的乘法因子是"覆盖面积 × 层数"）

```
片元数     = Σ(每层屏幕覆盖像素)
采样次数   = 片元数 × 每像素采样数
带宽       ≈ 采样次数 × 每样本字节
GPU 时间   ≈ 带宽 / 显存带宽 + 片元数 × ALU指令数 / ALU吞吐
CPU 时间   ≈ draw 数 × 3~5μs + uniform 更新
```

粗算（假设 iGPU：带宽 25 GB/s、填充 1.5 GPix/s、RGBA8 = 4 B/样本）：

| 场景 | 覆盖像素 | 层数 | 采样/px | 片元数 | 带宽 | 粗算 GPU |
|---|---|---|---|---|---|---|
| 小命中 | 80×80 = 6.4k | 3 | 2 | 19k | 0.15 MB | **< 0.01ms** |
| 标杆爆炸 | 300×300 = 90k | 4 | 2 | 360k | 2.9 MB | **0.1~0.15ms** |
| 满屏烟 | 1920×1080 = 2.07M | 2 | 3 | 4.1M | 50 MB | **1.5~2ms** |

结论：**小特效的成本由 draw call 主导，大特效由填充率主导。** 中间没有"纹理多少"这一项。

### 11.4 纹理尺寸基本不进账（除了缓存）

- 2048² 纹理画在 100×100 像素上，和 256² 画在同样面积：**采样次数、带宽相同**。
- 尺寸只影响**缓存命中率**：
  - 缩小采样（烟从大变小）如果**没有 mipmap**，TMU 每次都在访存大图 → 带宽可能翻几倍；
- ★ 本项目的替代方案见 §11.8：**不做 mipmap**，用"重要性 LOD + 分档纹理"。
  - 纹理远大于实际显示尺寸 = 纯浪费缓存。
- 全局共享噪声（256²）常驻缓存，几乎免费；每个角色一张大 FTX 则不便宜。

### 11.5 overdraw 是隐藏的乘法因子

透明层每层都要着色 + 混合，即使很淡也照付：

```
6 层全屏 additive = 6 次全屏采样 + 6 次混合
```

所以"层数上限"不是美术偏好，是硬成本。`overdraw <= 8` 应写进预算。

### 11.6 从成本模型反推的设计规则

1. **quad 贴合形状**，不要用一张大 quad 画小效果。
2. **单特效 ≤ 3 draw、≤ 6 层、overdraw ≤ 8**。
3. **优先纹理动画**（`uv` / `atlas` / `flow`），不要靠叠几何做运动。
4. `matte` / `flow` / `mask` 各 +1 采样，只在真的需要时开。
5. **大纹理配 mipmap 或分档 LOD**（本项目选 §11.8）；至少把纹理限制在实际显示尺寸的 2 倍以内。
6. 粒子用 **instanced**（`count`），不要逐粒子 draw。
7. 曲线 LUT **一次上传**，运行时每帧只传 `uTime`。
8. 不 spawn = 0；不可见 = 0；**视锥外要能被 cull**（别全局 `frustumCulled=false`）。
9. **不做全屏 RT 后处理**（bloom/distortion）——这条约束反过来保护了填充率。
10. 预算在**编译期**拒绝，不要等运行时报错。

### 11.7 编译期预算

```
draws     = 去重(blend) 的数量
instances = Σ(count) + Σ(节点)
samples   = Σ(tex.base + tex.residual + mask + flow + matte)   # 每像素采样数
fillPx    = 最大覆盖像素（编辑期按 size × 屏幕占比估算）
overdraw  = 同时可见层数
```

```jsonc
"budget": { "draws": 3, "instances": 64, "samples": 8, "fillPx": 400000, "overdraw": 8 }
```

任一超限 → 编辑器拒绝导出。

### 11.8 本项目选择：不做 mipmap，用"重要性 LOD + 分档纹理"

**为什么不用 mipmap**：mip 只按**距离**降采样，它不懂"远处那个敌人正在被我打，必须有反馈"。
特效又是短寿命、局部、一次性的，生成 mip 的 CPU/显存成本换不来同等收益。
所以改用**事件驱动的重要性 LOD**：远处的被击中 → 升 L1；远处没被打的 → 留 L2。

| 档 | 触发条件 | 纹理边长 | 节点/层 | 每像素采样 | 预期占比 |
|---|---|---|---|---|---|
| **L0** | 近处，或玩家自己的特效 | 100% | 全 | 全 | ~5% |
| **L1** | 远处 + 被击中 / 锁定 / 蓄力 | 50% | 全，或 -1 层 | 全 | ~10% |
| **L2** | 远处 + 无事件 | 25% | 2~3 层 | 基础（关 `matte`/`flow`） | ~85% |

**切换规则**

- 距离阈值：屏幕高度 < 纹理高度 / 2 → 降一档（等价于"2× 步进的手动 mip"）；升档同理。
- **滞回 ±10%**，切换节流 0.2s，避免边界处每帧抖动。
- **升级立刻、降级延时**：被击中立即升 L1；1.5s 内无新命中才回落 L2。
  （连续受击时不来回跳，反馈也不丢。）
- 全局上限：同时 **L1 ≤ 8、L0 ≤ 4**；超出按"距离近 + 最近受击"排序，其余拒绝升级。
- 切换只换 material / texture 引用，**不新增 draw、不重新上传**。

**纹理设置（关键）**

```
generateMipmaps = false
minFilter = LinearFilter        // 不要 LinearMipmapLinear，否则纹理不完整/告警
magFilter = LinearFilter
```

三档纹理在**加载期全部预创建**；运行时只切引用。

**成本**

| 项 | 变化 |
|---|---|
| 显存 | L0 + L1(1/4) + L2(1/16) ≈ **1.31× L0** |
| 远处采样/填充 | 降 **4~16×** |
| L2 关 `matte`/`flow` | 再省 1~2 次采样 |
| 资产体积 | ≈ 1.31× L0 |

**最低成本落地版**：先只做"**节点开关 LOD**"——L2 关 `matte`/`flow`、减层，纹理仍共用。
这省的是填充和采样指令，不省纹理缓存；等真的卡了再拆纹理档。

---

## 12. `vfx.json` v2

```jsonc
{
  "v": 2,
  "type": "vfx",
  "name": "explosion_a",
  "duration": 0.9,
  "size": 2.4,
  "space": "billboard",
  "texture": "textures/frames.ftx3.gz",
  "nodes": [
    {
      "id": "smoke", "type": "smoke",
      "start": 0.02, "life": 0.85,
      "blend": "normal",
      "at": [0, 0.2, 0],
      "matte": "ring",
      "tex": {
        "mode": "ftx",
        "base": { "frame": 1 },
        "residual": { "frame": 1 },
        "flow": { "frame": 3 },
        "uv": {
          "scroll": { "valuerange": [0, 31], "valuecurve": [0,0.004, ...] },
          "rot":    { "valuerange": [0, 31], "valuecurve": [0, 0.4, ...] }
        }
      },
      "scale": { "valuerange": [0, 31], "valuecurve": [0.4, 0.5, ...] },
      "alpha": { "valuerange": [0, 31], "valuecurve": [0, 0.3, 0.7, ...] },
      "color": [[0.23,0.16,0.13,1], [0.04,0.03,0.02,0]],
      "params": { "density": 0.8, "rise": 0.6, "dissipation": 0.4 }
    }
  ],
  "post": { "shake": 0.35, "hitstop": 0.02, "flash": 0 }
}
```

- `preset` / `variant` / `group` 在导出时**全部展开**，JSON 里只有扁平 `nodes`。
- `matte` 保留字符串引用，运行时按 id 顺序绑定。
- 数组一律 `valuerange + valuecurve`，不出现裸数组。

---

## 13. 旧格式如何共存（loader 伪代码）

```ts
function playAsset(zip) {
  const vfx = zip.member('vfx.json') ? JSON.parse(zip.member('vfx.json')) : null;
  if (vfx && vfx.type === 'vfx' && vfx.v <= SUPPORTED) {
    return new VfxPlayer(vfx, zip);        // 新路径
  }
  if (vfx && vfx.v > SUPPORTED) {
    console.warn('[vfx] 版本过新，回退旧路径');
  }
  return playLegacy(zip);                  // 旧 hit-effect / 原 FTX，零改动
}
```

**旧导出器、旧 JSON、旧资产一个字节都不动。**

---

## 14. 编辑器 UI（v0.2 增补纹理面板）

```
┌────────────────────────────────────────────────────┐
│ ▶ ⏸ loop 0.35x  t=0.120s / 0.90s        [导出]     │
├──────────┬─────────────────────────┬───────────────┤
│ 节点树    │      WebGL 预览          │ 检查器         │
│ ● core   │  （同 ACES / exposure）  │ type / blend  │
│ ● shock  │  背景：黑/棋盘/亮         │ tex（FTX）     │
│ ● smoke  │                         │ uv / matte    │
│ ● sparks │                         │ 曲线 / 色带    │
│          │                         │ params        │
├──────────┴─────────────────────────┴───────────────┤
│ 时间轴 core ▓░ shock ▓▓░ smoke ▓▓▓▓ sparks ▓▓      │
└────────────────────────────────────────────────────┘
```

新增面板：

- **tex 面板**：mode 切换（ftx/rgba/sdf）、base/residual/mask/flow 选择、通道选择。
- **UV 面板**：scroll/rot/scale 三条曲线 + 预览方向。
- **matte 下拉**：只能选"已声明且在本层之前"的节点。

---

## 15. 实现顺序

| 阶段 | 内容 | 验收 |
|---|---|---|
| **P0** | 手写 `vfx.json` v2 + 运行时解释器（只做 `rgba` + 曲线 + 色带） | 游戏能播，与手写一致 |
| **P1** | `mode: ftx`（base+residual 在 shader 内合成） | 同一特效用 FTX 播，颜色正确 |
| **P2** | `uv` 动画 + `atlas/frameCurve` + `matte` | 烟雾有流动、有形状裁切 |
| **P3** | WebGL 编辑器预览（同 shader/exposure）+ 时间轴 scrub | 编辑器与游戏逐帧一致 |
| **P4** | `preset/use/variant`、预算检查、预设库 | 复用与成本门生效 |

**P0 不开编辑器。**

---

## 16. 参考对照（v0.2）

| 我们的设计 | 来源 | 抄了什么 |
|---|---|---|
| `type` 枚举 | Effekseer renderer | sprite/ribbon/ring/model/track 的分类 |
| `params` 模块 | Unity ParticleSystem / SPARK | Emission/Shape/Velocity/Noise 的字段划分 |
| `valuecurve` + `valuerange` | **MaterialX** | 曲线烘焙成"范围 + 数组" |
| 关键帧手柄 | **Lottie** | `t / v / i / o` 贝塞尔 |
| `matte` 轨道遮罩 | Lottie / After Effects | 用另一层 alpha 裁切 |
| `preset/use/variant` | **USD variant / MaterialX inheritance** | 只覆盖、不新增 |
| `atlas/frameCurve` | Effekseer / Lottie | 子帧 UV 动画 |
| `channel` 通道当参数 | 纹理打包通用实践 | 1 次采样拿 4 个控制量 |
| 固定 shader + 数据 | PopcornFX / Effekseer | 不做 per-effect shader |

**不抄**：VFX Graph / Niagara 的"每图编译 shader + GPU compute"执行模型。

---

## 17. 未决问题

1. `ribbon.path` 局部坐标还是世界坐标？
2. `matte` 是否允许跨 `group` 引用？（建议：只允许同层）
3. LUT 精度：8bit 还是 half float（色带是否需要 HDR）？
4. `spark.count` 上限（建议 64/节点）。
5. FTX `base` 是否统一量化成 RGBA8（省显存）还是保留 Float32（保色相精度）？
6. `variant` 是否允许嵌套（建议：不允许）。
