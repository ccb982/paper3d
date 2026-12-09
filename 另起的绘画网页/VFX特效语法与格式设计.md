# VFX 特效语法与格式设计（v0.8）

> 归属：`另起的绘画网页` / 目标消费方：`全新的游戏` 运行时
> 状态：草案（先跑通一个标杆爆炸，再补全）
> 更新：2026-12-09 · **v0.8**（新增：§28 发射与生命周期 / §29 力场与碰撞 / §30 对齐与排序 / §31 编辑器操作层；统一节点上限与 type 口径）

---

## 0.0 术语表（v0.3 新增）

| 术语 | 全称 / 出处 | 含义 | 在本项目里的角色 |
|---|---|---|---|
| **VFX** | Visual Effects | 视觉特效（泛称） | 本设计的领域 |
| **Elemental Sandbox** | 参考项目仓库名 `LinearAbiltyCastingThreeJS`（缩写 LAC = Linear Ability Casting） | Three.js + **手写 GLSL** 的技能施放特效沙盒：5 个技能、**938 个实时滑条**、**全程序化**（磁盘上没有贴图/精灵图，碎片由 CPU 断裂平面算出、闪电由顶点着色器摆出、裂纹与烧灼由 SDF 画出） | **观感对标对象**（§0.1 / §0.2 / §11.9） |
| **ability** | Elemental Sandbox 里的一个技能 | 一个完整技能的编排：蓄力 → 释放 → 持续 → 收尾 | 对应我们的 `seq`（§13） |
| **FTX** | 自研纹理格式（`ftx3.gz`） | `base`(HSL) + `residual` 双通道纹理集 | 我们的核心资产 |
| **uber-shader** | 固定大 shader + 数据分支 | 类型封闭 ⇒ **不做 per-effect shader** | 运行时形态 |
| **bake** | 离线烘焙 | 把程序化效果在**编辑期**算成纹理帧序列 | 观感上限的来源（§12） |
| **实例化 / instanced** | 一次 draw 画多个 quad | 粒子用 CPU 更新 + 一次 draw | 手机上的粒子实现方式 |

> ★ 文档里凡是写 "Elemental Sandbox" 的地方，指的都是**那个参考项目**；
> 写 "我们 / 本设计" 指的是本项目。缩写 LAC 只在本表出现一次，避免读者以为是通用术语。

## 0.1 目标定位（v0.3 新增）

**一句话**（成本拆账见 §22）：用 **参考项目 Elemental Sandbox 级别的观感**，做 **远低于它的运行开销**；
观感上限靠**离线烘焙**补，运行时只播**纹理 + 少量实例化几何**。

| 维度 | 参考项目 Elemental Sandbox | 本设计 |
|---|---|---|
| 观感来源 | 手写 GLSL / raymarch / SDF / GPU 粒子 / 程序化几何 | **FTX 纹理 + 曲线 + 少量 SDF 环 + instanced 粒子** |
| 运行时开销 | 高（多 pass、raymarch、GPU 粒子、compute） | **≤3 draw、≤6 层、overdraw ≤8**（§11） |
| 资产 | 无（全程序化） | FTX 双通道 + 图集 + 遮罩层 |
| 目标平台 | 桌面 WebGL | **微信小程序 / 移动 WebGL**（无 compute、无 transform feedback） |
| 批量生产 | 不可复用（一个 ability = 一堆手写 shader） | **preset/use/variant + FTX 变体** ⇒ 同模板出 30 个不同但都好看的特效 |

**为什么对标 Elemental Sandbox 而不是"更真实"**：Elemental Sandbox 的观感来自"程序化 + 实时参数"，
而程序化在移动端跑不起。**我们把程序化整体搬到编辑期（离线烘焙成 FTX）**，
运行时只负责"播" —— 于是**观感保住了、开销塌下来了**。

## 0.2 效果对标表（v0.3 新增）

| Elemental Sandbox 的手法 | 我们的等价物 | 代价 | 妥协？ |
|---|---|---|---|
| 冲击环（SDF 环 + noise 扭曲） | `type ring` + `warp{noise}` | 0 额外 draw（§4.2） | ❌ 不妥协 |
| 核心闪光（additive + 色带） | `type flash` + `color ramp` + `residualGain` | 0 | ❌ 不妥协 |
| 烟 / 火（raymarch 燃烧气体） | **离线烘焙**（Level Set 流体 → FTX 帧序列）→ `mode ftx` + `frameCurve` | 烘焙是离线成本；运行时 = 1 个贴片 | ⚠️ 换路径 |
| 地面烧灼 / 熔岩裂纹（SDF 生长） | `type decal` + FTX `frameCurve` 翻页（裂纹生长烘成帧） | 1 draw | ⚠️ 换路径 |
| 火星 / 碎片（GPU 粒子） | `type spark` / `debris`（**instanced quad**，CPU 更新） | instances ≤64 | ✅ 主动换实现（手机不需要 GPU 粒子） |
| 结晶刀刃 / 碎裂岩块（程序化几何） | **主动放弃**（贴片化 `debris` / `sheet`） | — | ✅ 主动放弃 |
| 双半径参数化 beam / ribbon 顶点动画 | `type ribbon`（路径带 + `atlas` 沿长度采样） | 1 draw | ⚠️ 简化 |
| 938 个实时滑条（暂停时雕形态） | `params` 受限表达式（§14）+ 曲线 | 编译期展开 | ⚠️ 简化 |
| 蓄力→释放→持续→收尾 四阶段 | **多阶段编排 `sequence`**（§13） | 0 | ❌ 补齐 |

## 0.3 本版四个硬要求

1. **旧特效格式全兼容**：现有 `hit-effect` / `.scene.zip` 资产不改、不迁移、不重导，旧路径零改动。
2. **纹理优先**：运行时以 shader + 自研 FTX 纹理为核心，语法必须能发挥 base/residual/atlas/通道 的优势。
3. **吸收成熟格式的优点**：MaterialX 的 `valuecurve`、Lottie 的关键帧/遮罩、USD 的 variant、Effekseer 的 renderer 类型、SPARK 的模块划分。
4. **程序化前移（v0.3 新增）**：**观感靠离线烘焙补上限，运行时不跑程序化**（§12 烘焙契约、§15 几何取舍）。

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
├── vfx.json                    ← ★ 新增可选成员（没有它 = 旧资产）
└── bake.json                   ← ★ 新增可选成员（离线烘焙清单；见 §12.3）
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
| `bake`（离线烘焙清单） | `v: 1` | 演进（见 §12.3） |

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

> ★ **v0.5 修正（以实测格式为准）**：上表是"逻辑含义"，不是存储格式。
> 现编辑器导出的 FTX v3 实际是：
>
> | 通道 | 存储 | 每像素 |
> |---|---|---|
> | `base` | **8bit 调色板 id**（0 保留，`id+1` 编码，上限 254） | **1 B** |
> | `residual` | **RGB565**（编辑期 2 B；导出时展开为 h/s/l 各 1 B） | **2 B 存 / 3 B 导出** |
>
> 关键区别：**base 存的是"这是第几号颜色"，不是颜色本身**。
> 颜色在运行时由调色板**解算**得到 ⇒ 换色 / 色相偏移 / variant 几乎零成本（见 §25.11）。
> 因此"FTX 双通道"的显存也远小于按 RGBA8 × 2 估算的值。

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
  seq <id> { at <s>  life <s>  node ... }   # ★ 多阶段编排（见 §13）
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
  matte         "<layerId>"              # 轨道遮罩：用另一层的 alpha/luma 裁切
  matteMode     alpha | luma              # 默认 alpha（§9.1）
  softness      <0..1>
  depth         on | off                 # on = 深度测试开、深度写关（§30）
  axis          (x, y, z)                # 仅 space axis 必填（§6.1）

  # 行为通道（全部可选；详见 §28–§30）
  play          { ... }                  # once|loop|pingpong / rate / startDelay / prewarm
  emit          { ... }                  # 发射率 / 距离 / 爆发 / maxAlive
  events        { on birth|death|collision spawn "<presetId>" }
  force         { ... }                  # 重力 / 风 / 涡旋 / 湍流
  collide       { ... }                  # 平面 / 球体碰撞
  align         view | world | local | facing | velocity
  sort          distance | oldest | newest
  bounds        { center (x,y,z)  radius <m> }
  modifiers     [ glow | blur | echo | displace ]   # 固定效果栈，见 §31.5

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
  - `space axis`：朝向由节点 `axis` 字段指定（§6 公共头）；位置走链。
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
> **权威清单**：以 §25.4 的 `NodeType` 联合类型 + §27.2 的节点模型为准；本表为能力说明。
> `shape` 仍是预留 type，**不进入** `NodeType` 联合类型（默认走烘焙，见下方预留说明）。

> ★ **预留 type（v0.3）**：`shape` —— **矢量轮廓 + 外扩/扭曲/自旋**（编辑器 `EffectShapeDef` 那套）。
> **默认不实现**：轮廓动画按 §12 **烘成 FTX 帧序列**，落在 `sheet` / `decal` 上（零额外 draw、零额外采样）。
> 仅当出现"**运行时改轮廓**"的真实需求时才实现它：轮廓烘成 **SDF 距离场** + VS 缩放/旋转/flow 位移。
> 理由：§3 纹理优先 + §15 不做真几何 + 编辑器已有区域检测 ⇒ 烘焙是默认解，type 是后手。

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
- `matteMode alpha | luma`（§6 公共头）：默认 `alpha`；`luma` 用被引用层的亮度当遮罩，适合"用火焰自身形状裁烟"。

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

> ★ **v0.4 修正**：`sparks` 是 instanced，不能和普通 quad 同 draw。
> 实际是 **3 draw**（`add` 平铺组 1 + instanced spark 1 + `normal` 组 1）。
> 合批规则：**普通 quad 按 blend 分组；instanced 类型（spark / debris）各自独立 draw**。详见 §25.8-3。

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
fillPx    = 最大覆盖像素（编辑期按 size × 标称相机距离估算；★ 不是编译期真值）
overdraw  = 同时可见层数
```

```jsonc
"budget": { "draws": 3, "instances": 64, "samples": 8, "fillPx": 400000, "overdraw": 8 }
```

任一超限 → 编辑器拒绝导出。

> ★ **v0.4 修正**：`draws / instances / samples / overdraw` 可按上述公式**编译期判定**并拒绝导出；
> 但 `fillPx` 依赖 spawn 时的相机距离，**编译期无法确定**。
> 处理方式：编辑器按**标称相机距离**估算，超限只给**警告**（不拒绝）；
> 运行时在 spawn 后按真实屏幕占比再做一次守卫（超限则关 `matte`/`flow` 或降层）。详见 §25.8-2。

### 11.8 本项目选择：不做 mipmap，用"重要性 LOD + 分档纹理"

> ★ **v0.4 修正（口径以本框为准）**："不做 mipmap"的真实含义是
> **L2（远处 + 无事件）的敌人直接不生成特效** —— 不 spawn、不 draw、0 采样、0 填充，
> **不是**"用 25% 分辨率的纹理继续播"。
>
> 因此：
> - 只剩 **L0 / L1** 两档，且两档**共用同一份纹理**（不预创建分档纹理）；
> - 降档只做"**关 `matte` / 关 `flow` / 减层**"的指令级节省；
> - 下表的分档纹理与 1.31× 显存/体积结论**作废**，仅保留备查。
> - 导出器只需给节点标 `importance`，由运行时决定"生成 / 不生成"。
> 详见 §25.8-4。
> `importance` 只有 `0 | 1`：`0` = L2（**不生成**），`1` = L0/L1（生成）。L0/L1 由运行时按"距离 + 是否受击"在生成后内部选择，**不写进文件**。

**为什么不用 mipmap**：mip 只按**距离**降采样，它不懂"远处那个敌人正在被我打，必须有反馈"。
特效又是短寿命、局部、一次性的，生成 mip 的 CPU/显存成本换不来同等收益。
所以改用**事件驱动的重要性 LOD**：远处的被击中 → 升 L1；远处没被打的 → 留 L2。

> ⚠️ **以下表格为 v0.3 旧口径，已作废，仅备查**（L2 不再播特效，见上方修正框）。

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

### 11.9 对标 Elemental Sandbox 的开销账（v0.3 新增，完整拆账见 §22）

Elemental Sandbox 一个 ability（Cinder Fall）的运行时账单大致是：

| 项 | Elemental Sandbox | 我们（烘焙版爆炸） |
|---|---|---|
| raymarch 尾焰 | 每次光线步进 N 步 × 近屏级像素 | **0**（烘成纹理） |
| GPU 粒子（火星/碎块） | compute pass + 粒子 buffer | **instanced quad ×12**（CPU 更新） |
| 断裂平面裂纹（CPU 切几何） | CPU 网格重建 | **0**（烘成 decal 帧序列） |
| draw / pass | 多 pass 叠加 | **2 draw**（add 组 + normal 组，见 §10） |
| 每像素采样 | SDF + 噪声 + 粒子多层 | **2~3 次**（base+residual / +mask） |
| 满屏时 GPU 时间 | 毫秒级（raymarch） | **1.5~2ms**（§11.3 满屏烟行） |

★ 结论：**观感等价不是靠"更强的运行时"，而是靠"把强运算挪到编辑期"**。
这条是本设计相对 Elemental Sandbox 的**唯一根本优势**，也是它能上微信小游戏的原因。

---

## 12. 离线烘焙契约（bake）（v0.3 新增）

### 12.1 为什么需要它

Elemental Sandbox 的观感天花板来自**程序化 + 实时 shader**，而这两样在移动端都跑不动（§2 硬约束）。
于是把计算**整体前移到编辑期**：编辑期算好 → 烘成纹理 → 运行时只播。

> **观感靠烘焙补上限，开销靠纹理塌下来。** 这是本设计相对 Elemental Sandbox 的核心机制。

### 12.2 烘什么

| 烘焙源 | 产出 | 已有能力 |
|---|---|---|
| Level Set 流体（烟/火/墨） | 逐帧 FTX（HSL base + 残差） | ✅ 编辑器已有流体求解器 |
| SDF / 噪声场（裂纹/烧灼/霜） | 逐帧 FTX（alpha = 形状生长） | 需新增（编辑期离线跑，成本不限） |
| 区域检测 / 色块提取 | FTX 调色板 + 区域 | ✅ 编辑器已有 |
| 程序化碎块 | atlas 子帧 | ✅ 已有 FTX 图集打包 |

### 12.3 产物格式（新增 zip 成员，不破坏旧格式）

```
xxx.scene.zip
├── ...（旧成员，一律不动）
├── textures/baked_frames.ftx3.gz   ← ★ 烘焙帧序列（新成员）
└── bake.json                      ← ★ 烘焙清单（新成员）
```

```jsonc
// bake.json
{
  "v": 1,
  "bake": [
    {
      "id": "flame",                             // 对应节点
      "frames": 24,
      "fps": 24,
      "tex": "textures/baked_frames.ftx3.gz",
      "atlas": [0.25, 0.25, 0.5, 0.5],          // 图集格子（归一化）
      "motion": "per_frame_data/frame_N.json"   // 可选：每帧位移/速度（运行时做拉伸与拖尾）
    }
  ]
}
```

### 12.4 运行时怎么用（零额外成本）

```
node flame {
  type sheet
  tex { mode ftx  base atlas(0.25,0.25,0.5,0.5)  frameCurve valuecurve(0:0, 1:23) }
  uv  { scroll valuecurve(...) }
}
```

- 烘焙帧 = **图集子帧**（`atlas` + `frameCurve`）→ **0 额外 draw、0 额外采样**（只换 UV 偏移）。
- 若 bake 带 `motion`（每帧速度/位移）→ 运行时用它做**速度拉伸**
  （把静态帧拉成运动模糊尾巴）—— 这正是 Elemental Sandbox"燃烧尾焰"在贴片化后的等价物，
  成本 = 1 次 UV 偏移 + 1 次拉伸矩阵。

### 12.5 烘焙的纪律

- 烘焙是**离线**成本：允许跑几分钟、允许慢算法、允许高分辨率（再由 §11.8 分档降级）。
- 烘焙必须**可复现**：固定 seed ⇒ 同一份源 ⇒ 同一份字节（沿用 v2 的"整文件 cp + diff"纪律）。
- 烘焙产物**只进新成员**；旧成员不动（§1 红线）。
- 烘焙帧数与时长要**在编译期**折算进 §11.7 的 `samples` / `fillPx` 预算。

---

## 13. 多阶段编排（sequence）（v0.3 新增）

Elemental Sandbox 的 ability = 蓄力 → 释放 → 持续 → 收尾，四个阶段协同。
v0.2 只有单段 `time start/life`，编多阶段要靠 group + 曲线硬凑，很难受。

### 13.1 语法

```
vfx 2 "lance_a" {
  duration 2.4
  seq charge {
    at 0.00  life 0.55
    node ...        # 蓄力：地面刻线 + 聚光
  }
  seq release {
    at 0.55  life 0.30
    node ...        # 释放：冲击环 + 火花
  }
  seq sustain {
    at 0.85  life 1.20
    node ...        # 持续：光柱 + 电弧 + 地面灼烧
  }
  seq fade {
    at 2.05  life 0.35
    node ...        # 收尾：余烬 + 熄灭
  }
}
```

### 13.2 规则

- `seq` 内部与 `group` 同构（节点树 + 局部坐标），**额外多一个 `at/life`（阶段时间窗）**。
- 阶段可重叠（`at` 自由）；总时长 = `duration`。
- 阶段内节点仍受 §6 公共头约束（曲线、色带、matte…）。
- 成本：**0 额外 draw**（阶段只是"同一批节点的时间窗"）；编译期按 blend 合并 draw。
- 阶段数 ≤ 8；每阶段节点数 ≤ 6；一个 effect 合计 ≤ 12 节点（与 §26.4 的 `MAX_NODES` 一致，编译期检查，超限拒绝导出）。

---

## 14. `params` 受限表达式（v0.3 新增）

Elemental Sandbox 的 938 个滑条 = 极大的参数空间。v0.2 的 `params` 是**枚举标量**，
美术只能选"密度 0.8"这种固定档位 → 做不出 Elemental Sandbox 那种"调形态"的活。

### 14.1 折中：受限表达式（不是脚本）

```
params {
  density  expr(0.8)
  rise     expr(@ring.scale * 1.4)              # 引用同 effect 内已声明节点
  swirl    expr(noise(freq 3, speed 2.2))       # 噪声（编译成 LUT + 1 次采样）
  flare    expr(ramp(0.0, 1.0, t))              # 复用色带
}
```

### 14.2 白名单（编译期展开成 GLSL 表达式，**不做运行时解释器**）

| 形式 | 语义 |
|---|---|
| 数字 | 常量 |
| `@<nodeId>.<field>` | 引用同 effect 内**已声明**节点的值（编译期查环） |
| `noise(freq, speed)` | 时间噪声（预烘 1D LUT，运行时 1 次采样） |
| `ramp(...)` | 色带采样 |
| `+ - * /`、括号 | 有限四则运算 |
| `min max abs smoothstep` | 白名单函数 |

**不抄**：任意脚本、任意表达式求值器（VFX Graph / Niagara 的自定义节点）。
理由：微信小程序 + 无 compute + 预算可算 ⇒ **编译期必须能静态算出成本**。

### 14.3 成本

- 表达式**编译期**展开为 uber-shader 分支里的常量/少量 uniform（每节点 ≤4 个表达式槽）。
- 表达式引入的采样（noise/ramp）计入 §11.7 的 `samples` 预算。

---

## 15. 程序化几何的取舍（v0.3 新增）

Elemental Sandbox 用了**真程序化几何**（断裂平面切出的碎岩、参数化双半径管束、晶体刀刃）。
本设计**主动放弃**这一类：真几何 = 真 draw + 真顶点 + 真碰撞，撞 §11 的硬账。

| Elemental Sandbox | 本设计 | 替代手段 |
|---|---|---|
| 碎裂岩块（CPU 断裂平面） | `debris`（atlas 子帧 + instanced + 自旋/重力） | 烘成子帧，形状走预设 |
| 结晶刀刃（程序化几何） | `sheet`（弯曲面片）+ FTX 贴图 | 烘成纹理 |
| 双半径 beam（参数化管束画三遍） | `ribbon`（路径带 + atlas 沿长度采样） | 1 draw 贴片带 |

★ 代价：Elemental Sandbox 的碎块"每块形状都不同"，我们是"同一批预设形状的随机组合"。
★ 取舍判断：**移动端先要"整体观感对"，再要"局部多样性"** —— 后者靠 atlas 子帧数量补。

---

## 16. `vfx.json` v2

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

## 17. 旧格式如何共存（loader 伪代码）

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

## 18. 编辑器 UI（v0.2 增补纹理面板）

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

## 19. 实现顺序（v0.3 调整）

| 阶段 | 内容 | 验收 |
|---|---|---|
| **P0** | 手写 `vfx.json` v2 + 运行时解释器（只做 `rgba` + 曲线 + 色带） | 游戏能播，与手写一致 |
| **P0.5** | **FTX 通道提前**（原 P1 前移）：`mode ftx`（base+residual 在 shader 内合成） | 同一特效用 FTX 播，颜色正确 |
| **P1** | `uv` 动画 + `atlas/frameCurve` + `matte` | 烟雾有流动、有形状裁切 |
| **P1.5** | **烘焙管道**（`bake.json` + 烘焙帧 FTX + 运行时零成本接入） | 流体烘出的烟能被 DSL 播 |
| **P2** | WebGL 编辑器预览（同 shader/exposure）+ 时间轴 scrub | 编辑器与游戏逐帧一致 |
| **P3** | `sequence` 多阶段 + `params` 受限表达式 | 能编"蓄力→释放→持续→收尾" |
| **P4** | `preset/use/variant` + 预算检查 + 预设库 | 复用与成本门生效 |
| **P5** | 重要性 LOD（§11.8）三档纹理 + 滞回 | 远处特效开销降 4~16× |

**P0 不开编辑器。**

★ **为什么 FTX 提前到 P0.5**：P0 只有 rgba + 曲线 + 色带 = 一个渐变方块，
根本"看起来不像特效"；而 FTX 双通道（底形 + 残差）是我们**唯一能承载厚度/细节/流场**的手段，
也是烘焙管道（P1.5）的产物格式。**FTX 是地基，不该排在 P1。**

★ **为什么烘焙排在 P1.5 而不是最后**：烘焙是"低成本拿高观感"的**唯一杠杆**，
越早接上，后面所有特效的观感天花板越高；而且它复用编辑器**已有的**流体求解器与 FTX 打包，
边际成本最低。

---

## 20. 参考对照（v0.3）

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
| `seq` 多阶段 | **参考项目 Elemental Sandbox** | ability 的蓄力/释放/持续/收尾编排 |
| **离线烘焙 → FTX** | **Elemental Sandbox** | 把它的实时程序化整体前移到编辑期（核心借鉴） |
| 受限表达式 `expr` | Elemental Sandbox 的实时滑条 / Unity 的参数 | 给美术自由度，但编译期可算成本 |

**不抄**：VFX Graph / Niagara 的"每图编译 shader + GPU compute"执行模型。
**不抄**：Elemental Sandbox 的 raymarch / 程序化几何（撞 §2 硬约束与 §11 成本账）。

---

## 21. 未决问题（v0.3 收敛）

| # | 问题 | 结论（v0.3） |
|---|---|---|
| 1 | `ribbon.path` 局部还是世界坐标？ | **局部**（走 §6.1 变换链；path 是节点局部坐标的一段折线） |
| 2 | `matte` 是否允许跨 `group` 引用？ | **不允许跨 group**；同 effect 内可用 `"<nodeId>"`；需要跨层时用编译期解析的 `"<groupId>.<nodeId>"` |
| 3 | LUT 精度：8bit 还是 half float？ | **8bit**（色带只做外观，HDR 交给 blend 累加；手机带宽优先） |
| 4 | `spark.count` 上限？ | **64/节点**（编译期拒绝；实例化 quad 的顶点量可忽略，**填充才是成本**） |
| 5 | FTX `base` 是否统一量化成 RGBA8？ | **改为 8bit 调色板 id**（v0.5 修正，原"RGBA8"作废）：颜色由调色板解算，细节由 `residual` 补；见 §25.11 |
| 6 | `variant` 是否允许嵌套？ | **不允许**（只允许一层 variant 覆盖 preset） |
| 7 | （新）烘焙帧的图集布局？ | 2×2 / 4×4 / 8×8 按帧数选；不够则拆多张 FTX |
| 8 | （新）`sequence` 阶段数上限？ | **8 阶段**，每阶段 ≤12 节点 |
| 9 | （新）烘焙产物是否要单独版本号？ | 是：`bake.json` 带 `v`，版本过新 → 该节点退回"无烘焙"（贴片基形），不崩 |

## 22. 参考项目的成本拆账 + 抄什么 / 放弃什么（v0.3 新增）

> 对象 = `Elemental Sandbox`（术语见 §0.0）。本节把它**实测**的成本结构拆开，
> 并给出"我们的等价物"。**结论先行：它 ~90% 的手段我们都能抄，
> 真正抄不了的只有两笔（72 步 raymarch、全屏后处理链）—— 而这两笔恰好是微信小程序必须放弃的。**

### 22.1 三笔账

**① 全局后处理链 —— 每帧固定付，与场上有没有特效无关**

```
RenderPass → DistortionPass(半分辨率 RT) → UnrealBloomPass → OutputPass → GradePass
```

| 项 | 实测 |
|---|---|
| draw | `UnrealBloomPass` = 5 级降采样 + 5 级上采样 ≈ **10 个 draw**；整链 **≈ 15 个 draw** |
| 显存/带宽 | 额外 **2 个半分辨率 RT**（depth / distortion），1080p 下半分辨率 ≈ 50 万像素 × 读+写 |
| 触发条件 | **无条件**，最小技能也照付 |

**② 体积火焰 raymarch —— 唯一真正不可移植的一项**

```
float steps = clamp(uSteps, 6.0, 72.0);     // 最多 72 步/像素
for (int i = 0; i < 72; i++) { ... 域扭曲 fbm ... }
```

每步 = 域扭曲 1 次 + 多倍频 fbm ⇒ **每像素最多 ~150~200 次噪声采样**；
300×300 的尾焰 ⇒ **每帧约 1500 万次噪声采样**。

**③ 单技能本体 —— 便宜，而且几乎全是 GPU**

| 项 | 实测 |
|---|---|
| 材质/pass | 8 个材质（Beam/FrostField/Glacier/Ice/Lightning/Meteor/Snare/VolumetricFire）；每个 ability 1~3 个 ⇒ **一个技能 2~4 个 draw** |
| 粒子 | `ParticleSystem`：**"pooled, GPU-simulated"** —— 运动（速度/重力/阻力/湍流/涡流）、尺寸曲线、颜色、alpha **全在 VS/FS 算**；**CPU 只写 spawn 数据**，主线程每帧不模拟；`InstancedBufferGeometry` + 环形缓冲 |
| 几何 | `MeteorAbility`：**"fracture cuts and craters displace real vertices"** —— 顶点位移在 **VS** 里按 `aSeed`/`aHeat` 算，**CPU 不重建网格** |
| 938 滑条 | **不是运行时成本**（编辑器 uniform）；但它暴露了"每个技能手工雕一套 shader + 一套参数"⇒ **不可批量生产** |

### 22.2 逐项对标：抄什么 / 换什么 / 放弃什么

| 参考项目的做法 | 我们的等价物 | 结论 |
|---|---|---|
| VS 里算粒子运动（CPU 零模拟） | **照抄**，见 §22.3 的规格 | ✅ 抄（移动端友好） |
| VS 里位移真实顶点（碎块/裂纹） | 照抄进 `debris`/`sheet` 的 VS 分支，或贴片化 | ✅ 抄 / ⚠️ 简化 |
| SDF 着色（裂纹/烧灼） | `warp{noise}` + `decal`；或**烘成查找图**（1~2 次采样） | ⚠️ 换路径 |
| raymarch 体积火焰（72 步） | **烘焙成 FTX 帧序列**（§12）⇒ 运行时 2 次采样 | ⚠️ 换路径（**唯一必须换的**） |
| 全屏后处理链（bloom / distortion / grade） | **纹理层替代**，见 §22.4 | ✅ 换（**必须换**） |
| 每个技能一套手写 shader | `type` 枚举 + uber-shader（§7）⇒ **一个 type 一套实现** | ✅ 抄思想（这是我们的优势） |
| 938 个实时滑条 | `params` 受限表达式（§14）+ 曲线 + preset/variant | ⚠️ 简化 |

### 22.3 规格：VS 解析轨迹（粒子）

**目标：CPU 每帧成本 ≈ 0（只更新一个 `uTime`）。**

```
// per-instance 属性（发射时写一次，之后不变）
aOrigin vec3   aVel0 vec3   aBirth float
aSeed  float   aLife  float  aSize0 float   aTint vec3

// 顶点着色器
float age = uTime - aBirth;
if (age < 0.0 || age > aLife) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }  // 过期 → 退化（不回收）
float t = age / aLife;
vec3 p = aOrigin + aVel0 * age + 0.5 * g * age * age;      // 重力闭式解
// 线性阻力也闭式：p = aOrigin + aVel0 * (1 - exp(-k*age)) / k
// 湍流/涡流：**不进闭式** ⇒ 烘成 1D LUT（按 aSeed 采样），仍 0 CPU
// 尺寸/颜色/alpha：t 经曲线 LUT 采样
gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
```

| 项 | 成本 |
|---|---|
| CPU | 每帧 **1 个 uniform**（`uTime`）；发射时写 N 个实例属性（一次性） |
| GPU | 覆盖像素 × 1 次采样 + VS 算术 |
| 回收 | **不回收**：过期粒子在 VS 里画成零面积 ⇒ CPU 完全不参与生命周期 |

**代价**：做不了粒子间碰撞 / 流体耦合 —— **特效不需要**。

### 22.4 规格：不用全屏 RT 的替代方案

| 参考项目用后处理做 | 我们的替代 | 代价 |
|---|---|---|
| UnrealBloom（发光溢出） | **纹理层光晕**：叠一层放大 + 低透明度的同色贴片（glow sprite），可被 LOD 降级（§11.8） | 覆盖像素更大，但只有 1~2 层 |
| Distortion（屏幕扭曲） | **局部扭曲**：受影响区域叠一层带 `flow` 的贴片做本层内形变 | 不能扭曲 UI 与后层 |
| Grade（全屏调色/暗角） | 调色靠节点 `color ramp` + `hue`；暗角靠贴地渐变贴片，或不做 | 无全屏统一调色 |
| Depth（读深度做软边） | 不需要 | — |

★ 原则（§2 硬约束的延伸）：**任何"必须全屏 RT 才能做"的特性，一律降级成"局部贴片"或"不做"。**

### 22.5 移动端真正的杀手（不是 raymarch）

| 风险 | 说明 | 我们的防线 |
|---|---|---|
| ★ **1080p 全屏覆盖 + 全屏后处理链** | 每帧固定 ~15 draw + 2 个半分辨率 RT 读写；手机 GPU 共享，可能吃掉大半帧预算 | 不做全屏 RT（§22.4）+ 全屏特效必须可被 LOD 降级（§11.8）+ **全屏特效数量设上限**（编译期检查） |
| raymarch 72 步 | 可控：能烘、能降级 | §12 烘焙 |
| 粒子 CPU 更新 | 可控 | §22.3 VS 解析轨迹 |
| 纹理缓存 | 短命特效复用同一批纹理 | §11.8 重要性 LOD + 全局噪声常驻 |

## 23. 编辑期 → vfx 的导出映射（v0.3 新增）

> 一个特效包 = **一个 effect、多个不同 type 的节点**（§10 标杆爆炸即 4 种 type）。
> DSL 侧已支持（§6 `type` / §7 清单 / §10）；**要补的是导出器**（`exportVfx()`）。

### 23.1 编辑器数据 → vfx type 映射表

| 编辑器里的数据 | → vfx type | 关键参数 / 备注 |
|---|---|---|
| 纯色块闪一下 | `flash` | `color ramp` + `params.intensity` |
| EffectShape（solid 填充） | `sheet` | **烘成 FTX 帧序列** + `frameCurve`（§7 预留说明） |
| EffectShape（ftx 填充） | `sheet` | `mode ftx`（base + residual 两通道） |
| 流体烘焙的烟/火 | `smoke` | `mode ftx` + `flow` + `uv scroll` + `matte` |
| 圆环注记 | `ring` | `params.width/softness/segments` + `warp{noise}` |
| 散点 / 碎片层 | `spark` / `debris` | `count` + `atlas` + `frameCurve` + `params` |
| 地面烧灼 / 霜 | `decal` | `params.groundAlign/fade` |
| 闪电折线 | `lightning` | `params.segments/jitter/branch/taper` |
| 飘带 | `ribbon` | `path[]` + `atlas` 沿长度采样 |

### 23.2 导出器必须做的四件事

1. **图层顺序重排**：draw 按 blend 合并（§10）⇒ 导出前把 `add` 的节点归一组、`normal` 归一组，
   否则同一特效的 draw 数会翻倍。
2. **顶层参数推导**：
   - `duration` = 所有节点的 `max(start + life)`
   - `size` = 全部节点在局部空间的包围盒（标称高度，§6.1）
   - `space` = 作者选定（`billboard` / `ground` / `axis`）
3. **预算核算**（§11.7）：`draws / instances / samples / fillPx / overdraw` 由导出器算，
   **超限直接拒绝导出**（不等到运行时报错）。
4. **纹理打包**：所有节点的帧纹理合并进**一份 VFX 专用 FTX**（节点用 `atlas` 指帧）⇒ 一个包一份 VFX 纹理。
   ★ **v0.4 修正**：这份 FTX 是**新成员** `textures/vfx.ftx3.gz`，
   **不能**并入已冻结的 `textures/frames.ftx3.gz`（并入会改旧成员语义，撞 §1.1 红线）。
   `vfx.json` 的 `texture` 字段指向新成员。详见 §25.7。
   ★ **v0.6 修正**：多特效包（`effects[]`）改为**按 effect 拆卷** `textures/vfx_<effectId>.ftx3.gz`（见 §26.3.4）。

### 23.3 与旧格式的关系（红线不变）

- 导出器**新增**一条产物线（`vfx.json` + FTX），**旧导出器（`mainCanvasPackage` / `hit-effect`）一个字节不动**。
- 新包按 §1.2 共存：运行时 `type` 分派，没有 `vfx.json` → 走旧路径。
- **不做"旧包 → type 节点"的自动转换**（§1.3 红线）：旧资产要转，由编辑器**重新导出**为新格式。

## 24. 变更摘要

### v0.3

| 章节 | 变更 |
|---|---|
| §0.1 / §0.2 | **新增**：目标定位（Elemental Sandbox 观感 / 低开销）+ 效果对标表 |
| §0.3 | 硬要求从 3 条 → 4 条（加"程序化前移"） |
| §11.9 | **新增**：对标 Elemental Sandbox 的开销账（raymarch/GPU 粒子/几何 → 烘焙/贴片） |
| §12 | **新增**：离线烘焙契约（bake.json 成员、motion 通道、可复现纪律） |
| §13 | **新增**：多阶段编排 `sequence`（蓄力/释放/持续/收尾） |
| §14 | **新增**：`params` 受限表达式（白名单 + 编译期展开） |
| §15 | **新增**：程序化几何的取舍（主动放弃清单） |
| §16~§18 | 原 §12~§14 顺延（vfx.json / loader / 编辑器 UI） |
| §19 | 实现顺序重排：FTX 提前到 **P0.5**，烘焙管道 **P1.5**，新增 P5 LOD |
| §20 | 参考对照补 Elemental Sandbox 来源与"不抄"清单 |
| §21 | 未决问题收敛 + 新增 3 条 |
| §22 | **新增**：参考项目的**实测成本拆账**（三笔账）+ 抄/换/放弃逐项对标 + **VS 解析轨迹规格** + **无全屏 RT 的替代方案** + 移动端真正的杀手 |
| §23 | **新增**：编辑期 → vfx 的**导出映射表** + 导出器必做的四件事（顺序重排 / 顶层参数推导 / 预算核算 / 纹理合并）+ 与旧格式红线的关系 |
| §7 | type 清单补 **`shape` 为预留 type**（默认走烘焙，运行时可调轮廓才实现） |

### v0.4

| 章节 | 变更 |
|---|---|
| §10 | 修正合批结论：instanced（spark/debris）不能与普通 quad 同 draw，标杆爆炸实际 **3 draw** |
| §11.7 | `fillPx` 改为"编辑期估算 + 运行时守卫"，不再声称编译期可判定 |
| §11.8 | 口径澄清：**L2 直接不生成特效**，分档纹理与 1.31× 结论作废 |
| §23.2 | 纹理打包改用**新成员** `textures/vfx.ftx3.gz`，不得并入旧 `frames.ftx3.gz` |
| §25 | **新增**：编辑器升级设计（模块结构 / 数据模型 / 5 type / shader 契约 / 导出产物 / 分步落地） |

### v0.5

| 章节 | 变更 |
|---|---|
| §4.1 | 修正 FTX 存储格式：`base` 是 **8bit 调色板 id**、`residual` 是 **RGB565**；颜色由调色板解算 |
| §25.11 | **新增**：FTX 预算模型（3 B/px、显存表、动态解算的四个免费项、四条真实约束） |

### v0.6

| 章节 | 变更 |
|---|---|
| §26 | **新增**：生产工作流（形状原子 / 类型预设 / 特效包三层）+ 数据契约 + 合并规则 + 开工计划（A1→C） |
| §23.2 | 多特效包的纹理改为**按 effect 拆卷**（`textures/vfx_<effectId>.ftx3.gz`），一份卷仍 ≤254 色 |

### v0.7

| 章节 | 变更 |
|---|---|
| §27 | **新增**：几何通道 + 纹理通道（参数型特效也能贴纹理；UV 映射表；采样预算；编辑器与运行时契约） |
| §26.1 / §26.6 | 修正"preset 无纹理"的口径：preset 可带**纹理槽**，但不携带独立帧，只引用共享纹理 / atom 槽 |

### v0.8

| 章节 | 变更 |
|---|---|
| §28 | **新增**：发射与生命周期（emit / play / events 子发射器 / shape 发射形状 / 继承速度） |
| §29 | **新增**：力场与碰撞（force / collide；平面、球体近似；湍流 LUT） |
| §30 | **新增**：渲染对齐与排序（align / stretch / sort / pivot / bounds） |
| §31 | **新增**：编辑器操作层（曲线编辑器 / 时间轴 / precomp / 遮罩 / 效果栈 / 预设库 / 成本仪表） |
| §6 / §6.1 / §7 / §9.1 | 统一公共头：`matteMode`、`axis`、`depth` 语义；type 权威清单指向 `NodeType` |
| §13.2 / §25.4 / §26.4 / §27.2 | 统一节点上限为 **effect ≤ 12、单阶段 ≤ 6**；§27 节点模型补 `flash`；`shape` 明确为预留 |

---

## 25. 编辑器升级设计（v0.4 定稿 · v0.5 补预算模型）

### 25.0 一句话

把 `另起的绘画网页` 里现在的「**一个图层 = 一个特效形状**」升级为「**一个 effect = 节点树 + 时间轴 + 纹理池**」，
新增一条产物线（`vfx.json` v2 + `textures/vfx.ftx3.gz`），**旧导出路径一个字节不动**。

### 25.1 现状与差距

| 维度 | 现状 | 升级后 |
|---|---|---|
| 单位 | 图层 → 一个 `EffectShapeDef` | effect → `VfxDoc` + `nodes[]` |
| 类型 | 只有一种（轮廓 + NV 扭曲 + 外扩） | `flash / ring / sheet / spark / decal` |
| 时间 | 一次性外扩动画 | 每节点 `start / life` + 曲线 |
| 纹理 | 被动绑定该图层的 FTX | **纹理池**，节点按帧 / 图集引用 |
| 产物 | `hit_effects.json` v1 | **新增** `vfx.json` v2 + `textures/vfx.ftx3.gz` |

涉及但**不改动**的现有文件：

- `src/effectShape/EffectShapePanel.tsx`（旧面板保留，作为 hit-effect 编辑器）
- `src/effectShape/export.ts`（`hit-effect` v1，冻结）
- `src/assetBundle/assetBundleExport.ts`（只新增可选成员，旧产物逐字节不变）

### 25.2 四个锁定选择

| 项 | 决定 | 理由 |
|---|---|---|
| VFX 纹理 | 新成员 `textures/vfx.ftx3.gz` | 并入旧 `frames.ftx3.gz` 会改冻结成员语义 |
| 首批 type | `flash / ring / sheet / spark / decal` | 覆盖现有能力 + 标杆爆炸 |
| 预览 | three WebGL，`shader.ts` + `player.ts` 与游戏共用 | 避免"编辑器好看、游戏发灰" |
| mipmap / LOD | 不做 mip；**L2 不生成特效**；只标 `importance` | 见 §11.8 修正 |

### 25.3 模块结构（全部新建，不动旧目录）

```
src/vfx/
├── model.ts            类型、默认值、校验（MAX_NODES、samples/overdraw 上限）
├── curves.ts           关键帧 ↔ 32 点采样；运行时求值
├── texturePool.ts      纹理槽（layerFtx / fluidBake / imported）+ atlas 排布
├── packVfxFtx.ts       槽 + atlas → textures/vfx.ftx3.gz（复用 multiFrameExport / zipStore）
├── fromEffectShape.ts  现有 EffectShapeDef → sheet 节点（迁移，不丢配置）
├── exportVfx.ts        VfxDoc → vfx.json v2（分组 / 顶层推导 / 预算门）
├── shader.ts           纯 GLSL 字符串（uber-shader，类型封闭）
├── runtime/player.ts   VfxDoc + t → 顶点属性缓冲 + uniforms
├── preview/PreviewRenderer.ts
└── VfxEditor.tsx + panels/{NodeTree,Inspector,Timeline}.tsx
```

★ 设计顺序：**纹理池 → 数据模型/导出器 → 预览解释器 → UI**。
预览器就是运行时的第一份实现，`shader.ts` / `player.ts` 原样搬进 `全新的游戏`（three 0.185 只吃字符串）。

### 25.4 数据模型

```ts
type NodeType = 'flash'|'ring'|'sheet'|'smoke'|'spark'|'debris'|'decal'|'lightning'|'ribbon';  // 9 种；'shape' 为预留，不进入联合类型

interface Keyframe { t: number; v: number; i?: [number, number]; o?: [number, number] }
interface Curve { keys: Keyframe[]; easing?: 'linear'|'easeIn'|'easeOut'|'expoOut' }

interface TexRef {
  slot: string;                        // 纹理池槽 id
  mode: 'ftx'|'rgba'|'sdf';
  base?: { frame?: number; atlas?: [number, number, number, number] };
  residual?: { frame?: number };
  mask?: { frame: number; channel: 'r'|'g'|'b'|'a' };
  flow?: { frame: number };
  frameCurve?: Curve;                  // flipbook 第几帧
  uv?: { scroll?: Curve; rot?: Curve; scale?: Curve };
}

interface VfxNode {
  id: string; type: NodeType;
  start: number; life: number;
  at: [number, number, number];
  blend: 'add'|'normal'|'screen'|'multiply';
  tex?: TexRef;
  scale?: Curve; scale2?: [Curve, Curve];
  alpha?: Curve; rot?: Curve; hue?: Curve; residualGain?: Curve;
  color?: [number, number, number, number][];   // ramp
  matte?: string;                               // 仅可引用"已声明且更早"的节点
  softness?: number; depth?: boolean;
  params?: Record<string, number>;
  importance?: 0 | 1;                           // 运行时决定是否生成（L2 不生成）
}

interface VfxDoc {
  v: 2; type: 'vfx'; name: string;
  size: number;                                 // 标称高度（米）
  space: 'billboard'|'ground'|'axis';
  nodes: VfxNode[];                             // 导出前按 blend 分组合批
  post: { shake: number; hitstop: number; flash: number };
  budget: { draws: 3; instances: 64; samples: 8; overdraw: 8 };
}
```

- 编辑器内部存**关键帧**（贝塞尔手柄），导出时按 §8.1 采成 `{valuerange, valuecurve}`，**固定 32 点**。
- `preset / variant / group / seq` 导出时全部展开，JSON 只有扁平 `nodes`（阶段时间窗并进 `start/life`）。

### 25.5 五种 type 的封闭参数

| type | params | 每像素采样 | 合批 |
|---|---|---|---|
| `flash` | `intensity` | rgba 1 / ftx 2 | 按 blend 组 |
| `ring` | `width softness segments innerFade` | **0**（纯 SDF） | 按 blend 组 |
| `sheet` | `bend` | rgba 1 / ftx 2 | 按 blend 组 |
| `spark` | `count speed spread gravity drag streak` | atlas 1 | **独立 draw（instanced，count ≤ 64）** |
| `decal` | `groundAlign fade` | ftx 2 | 按 blend 组（强制 `space: ground`） |

★ `sheet` 是现有 `EffectShapeDef` 的落点（§23.1）：solid 填充先按 §12 烘成帧序列，ftx 填充直接走 base+residual。

### 25.6 Uber-shader 契约

| 项 | 决定 |
|---|---|
| 节点上限 | `MAX_NODES` 在组装 shader 时**按实际节点数注入**（不恒为 12） |
| 静态量 | `at / scale / rot / atlasRect / nodeType / blend / frame` 挂**顶点属性**（每节点 4 顶点一份，不占 uniform） |
| 时变量 | `alpha / hue / residualGain / uvScroll / uvRot / uvScale` 走 uniform 数组（≈ 6 节点 × 8 标量 ≈ 12 vec4） |
| 曲线求值 | **CPU 侧求值**后写标量 uniform ⇒ 0 额外采样、不怕 uniform 超限 |
| 合批 | 非 instanced 节点按 blend 分组，每组 1 draw；`spark` / `debris` 每种独立 1 draw |

★ 曲线求值放 CPU 是对 §11.6-7（"LUT 一次上传、每帧只传 uTime"）的务实替代：
后者会 +1 采样，与 `samples ≤ 8` 冲突；CPU 每帧约 60 次插值，成本可忽略。LUT 方案保留为备选。

### 25.7 导出产物

```
xxx.scene.zip
├── manifest.json                     ← 旧成员，不动
├── textures/frames.ftx3.gz           ← 旧成员，一个字节不动
├── per_frame_data/frame_N.json       ← 旧成员，不动
├── annotations.json                  ← 旧成员，不动
├── hit_effects.json                  ← 旧成员，不动
├── textures/vfx.ftx3.gz              ← ★ 新成员（单特效包；多特效按 effect 拆卷，见 §26.3.4）
└── vfx.json                          ← ★ 新成员（type: "vfx", v: 2）
```

> v0.6：多特效包的纹理卷为 `textures/vfx_<effectId>.ftx3.gz`，每个 effect 一份、各自 ≤254 色。

```jsonc
{
  "v": 2, "type": "vfx", "name": "hit_fire",
  "duration": 0.9, "size": 1.6, "space": "billboard",
  "texture": "textures/vfx.ftx3.gz",
  "nodes": [
    { "id": "shock", "type": "ring", "start": 0, "life": 0.28, "blend": "add",
      "at": [0, 0, 0],
      "scale": { "valuerange": [0, 31], "valuecurve": [0.1, 0.6, "..."] },
      "alpha": { "valuerange": [0, 31], "valuecurve": [1, 0.6, "..."] },
      "params": { "width": 0.12, "softness": 0.4, "segments": 48, "innerFade": 0.6 },
      "importance": 1 },
    { "id": "body", "type": "sheet", "start": 0.02, "life": 0.6, "blend": "normal",
      "at": [0, 0.05, 0], "matte": "shock",
      "tex": {
        "mode": "ftx",
        "base": { "atlas": [0, 0, 0.5, 0.5] }, "residual": { "frame": 0 },
        "frameCurve": { "valuerange": [0, 31], "valuecurve": [0, 4, "..."] },
        "uv": { "scroll": { "valuerange": [0, 31], "valuecurve": [0, 0.004, "..."] } }
      },
      "color": [[1, 0.8, 0.4, 1], [0.3, 0.1, 0.05, 0]],
      "importance": 1 }
  ],
  "post": { "shake": 0.3, "hitstop": 0.02, "flash": 0.1 },
  "budget": { "draws": 2, "instances": 0, "samples": 3, "overdraw": 2 }
}
```

导出器仍做 §23.2 的四件事，其中第 4 件按本版修正：

1. **按 blend 分组重排**（instanced 单独成组）；
2. **顶层推导**：`duration = max(start + life)`；`size` 作者填、导出时用包围盒校验；
3. **预算核算**：`draws / instances / samples / overdraw` 超限**拒绝导出**；`fillPx` 只警告；
4. **纹理打包** → `textures/vfx.ftx3.gz`（新成员）。

### 25.8 对前文的四处修正（编号被正文引用）

| # | 位置 | 旧口径 | v0.4 口径 |
|---|---|---|---|
| 1 | §23.2-4 | 合并进"一份 FTX" | 合并进**新成员** `textures/vfx.ftx3.gz`，旧 FTX 不动 |
| 2 | §11.7 | `fillPx` 编译期判定 | 编辑期按标称相机距离**估算 + 警告**，运行时按真实占比守卫 |
| 3 | §10 | core+shock+sparks = 2 draw | spark 是 instanced ⇒ 实际 **3 draw**；instanced 各自独立 draw |
| 4 | §11.8 | 三档纹理 + 降采样 | **L2 直接不生成特效**；只剩 L0/L1，共用一份纹理，只关 `matte`/`flow`/减层 |

### 25.9 落地顺序与验收

| 步 | 内容 | 验收 |
|---|---|---|
| **S0** | `model / curves / shader / player` + 最小纹理池 + `exportVfx` + 预览 | ring+sheet+flash 三节点能播、能 scrub；**预览加载的是导出后的 vfx.json + vfx.ftx3.gz**，不读内存模型 |
| **S1** | `spark`（instanced）+ `decal` | 粒子数量进入预算；地面贴片正确贴 XZ |
| **S2** | 全屏编辑器 UI：节点树 / 检查器 / 时间轴 | 可视化编出 5 节点爆炸 |
| **S3** | `seq` 多阶段 + `preset/variant` + 预算实时灯 | 能编"蓄力→释放→持续→收尾" |
| **S4** | 烘焙管道（流体 → `baked_frames.ftx3.gz` + `bake.json`） | 流体烘出的烟由 `sheet` + `frameCurve` 播放 |

★ S0 的硬验收是"**预览吃导出产物**"：导出器有 bug 会立刻暴露，同时天然验证包能被运行时读取。

### 25.10 未决项

1. `spark` 的 `streak` 拉伸：S1 先用 instanced quad 拉长 UV，不做顶点轨迹。
2. `decal` 的 `groundAlign`：本质是固定朝向 uniform，不需要额外几何。
3. `size`：作者手填 + 包围盒校验（不一致给警告），不做自动覆盖。
4. `preset / variant` 的 UI 形态（内联展开 vs 独立库）留到 S3 再定。
5. 与游戏共享 `shader.ts / player.ts` 的方式：先**手动复制**，等稳定再考虑共享包。

### 25.11 FTX 预算模型（v0.5 修正，以实测格式为准）

> 本节替换掉"纹理是观感天花板、双通道按 RGBA8 计"的错误估算。
> **结论先行：纹理不进账；`base` 是调色板 id，颜色是解算出来的。**

#### 25.11.1 字节账

| 通道 | 存储 | GPU / px | 磁盘 / px |
|---|---|---|---|
| `base` | 8bit 调色板 id（0 保留，`id+1`，≤254） | 1 B | 1 B |
| `residual` | RGB565（导出展开 h/s/l 各 1 B） | 2 B | 3 B |
| **合计** | — | **3 B/px** | 3 B/px，再经**帧间预测 + 行差分 + gzip** |

- 帧间预测：与上一帧相同的像素记为 `1` ⇒ 动作平缓的序列大量归零；
- 行差分：`applyDelta8` 后相邻像素趋近 0；
- 所以磁盘常态是 3 B/px 的 **1/5 以下**，大动作帧才接近原始值。

#### 25.11.2 显存表（按 3 B/px）

| 布局 | GPU 占用 | 用途 |
|---|---|---|
| 8 帧 × 256² | **1.5 MB** | 标准命中 |
| 16 帧 × 256² | **3 MB** | 技能级循环 |
| 8 帧 × 512² | **6 MB** | 仅 L0 大招 |
| 32 帧 × 128² | **1.5 MB** | 粒子图集 |
| 一个角色 5 技能 | **≈ 7–8 MB** | 含调色板（254 × 12 B ≈ 3 KB） |

**纹理不是瓶颈。** §11.4 的"尺寸基本不进账"结论得到加强，而"双通道很贵"的印象作废。

#### 25.11.3 动态解算 ⇒ 四件事免费

| 能力 | 成本 |
|---|---|
| 同一形状出火 / 冰 / 毒三套配色 | **≈0**（换调色板，id 图不动） |
| `hue` 曲线随时间偏移 | **0**（解算时加偏） |
| 同 draw 内不同实例不同配色 | 1 个逐实例参数 |
| `variant`（变体） | 不新增纹理 |

★ 所以"更像参考项目"**不是靠烘更多彩色帧**，而是靠形状（id 图）+ 细节（residual）+ 曲线。
烘焙帧数建议 **8–16 帧**，动作变化交给 `uv / frameCurve / scale` 曲线，不靠堆帧。

#### 25.11.4 真正的约束（按风险排序）

| # | 约束 | 观感影响 | 缓解 |
|---|---|---|---|
| 1 | **id 图是硬边界**（一像素一区域色） | 连续渐变靠 residual 撑，底形偏"色块" | 提 residual 精度 + 软 alpha + 适当提分辨率 |
| 2 | **254 色/卷** | 多特效共享会抢色位 | `textures/vfx.ftx3.gz` 独立调色板，不跟场景抢（§25.7） |
| 3 | **residual 8bit + 块量化（0.25 / 0.5）** | 大面积平滑渐变会 banding | additive 叠层 + dither |
| 4 | **无 mip** | 风险不是近景放大，而是**远景缩小时的闪烁** | L2 直接不播，最远那档天然消失；L1 在中距离可控（§11.8） |

#### 25.11.5 结论

1. **纹理不进账**：3 B/px，一个技能几 MB；
2. **观感账**：颜色 / 变体免费，贵的是 **id 图分辨率 + residual 精度**；
3. **性能账**：仍然花在 **层数 × 采样 × 填充率**（§11.3），这三样才是要卡的；
4. 因此"性能优先"与"不偏离参考项目"不冲突 —— 只要 residual 与调色板设计到位，而不是堆帧数。同时，L2 不播的策略顺手消掉了"无 mip 远景闪烁"这个坑。

---

## 26. 生产工作流：零件工厂 → 装配车间（v0.6）

### 26.0 一句话

**基础页面**画形状、做基类预设，导出「小特效」（原子）；
**新页面**把原子摆到时间轴上组装，导出「包含多个特效的特效包」。

```
基础页面（已有绘制 / 区域 / FTX / 流体）
   ├─ 画形状 → 区域 → FTX 帧        ──► 导出「形状原子」atom
   └─ 环 / 条带尾气 / 火花 预设      ──► 导出「类型预设」preset
                 │
                 ▼
新页面（VfxEditor）
   时间轴摆原子 + 预设 → 曲线 / 色带 / 遮罩 → 预算核算
                 ▼
        vfx.json（多个 effect）+ textures/vfx_<effectId>.ftx3.gz
```

### 26.1 三层概念（必须先分清）

| 概念 | 在哪做 | 含什么 | 有纹理？ | 运行时是否保留 |
|---|---|---|---|---|
| **形状原子 atom** | 基础页面 | 轮廓 + FTX 帧 + 默认 scale/alpha/color | **有**（自己的帧） | ❌ 导出时展开成 `node` |
| **类型预设 preset** | 基础页面 | `type` + 参数模板（环宽、条带路径、尾气参数）+ **纹理槽** | **可选**：共享噪声条 / 图集 / atom 槽；不各带独立帧 | ❌ 只在编辑器内存在 |
| **特效 effect** | 新页面 | 节点序列 + `start/life` + 曲线 + `post` | 引用 atom / 共享纹理 | ✅ `vfx.json.effects[]` |

★ **"环状 / 条带尾气"是 preset，不是 atom**。它们是 `ring` / `ribbon` 的参数模板，
**不该各带一张独立帧**；否则摆 20 个环就多 20 份图。
但它们**可以共用一张可平铺纹理**（v0.7 修正，见 §27）——共享的是同一份纹理，不是每个实例一份。
对应 §8.4 的 `preset/use/variant`。

### 26.2 职责边界

| 页面 | 负责 | 明确不负责 |
|---|---|---|
| 基础页面 | 绘制、区域检测、FTX 打包、流体烘焙、**原子导出**、**预设库** | 时间轴、多节点组合、预算门、运行时格式 |
| 新页面 `VfxEditor` | 装配、时间轴、曲线 / 色带 / 遮罩、预算核算、**导出包**、预览 | 绘制、区域检测、纹理烘焙 |

这样 `App.tsx` 只需要加两个挂载点（一个全屏视图、一个导出按钮），不重写主界面。

### 26.3 数据契约

#### 26.3.1 `atom.json`（基础页面导出）

```jsonc
{
  "v": 1,
  "kind": "atom",
  "id": "fire_shock",
  "name": "火冲击",
  "size": 1.2,
  "space": "billboard",              // 默认落点；组合时可覆盖
  "blend": "add",                    // 默认混合
  "node": {                          // 单节点骨架
    "type": "sheet",
    "at": [0, 0, 0],
    "start": 0, "life": 0.35,
    "scale": { "valuerange": [0, 31], "valuecurve": [0.2, 0.7, "…"] },
    "alpha": { "valuerange": [0, 31], "valuecurve": [1, 0.5, "…"] },
    "color": [[1, 0.8, 0.4, 1], [0.3, 0.1, 0.05, 0]],
    "tex": { "mode": "ftx", "base": { "frame": 0 }, "residual": { "frame": 0 } },
    "params": {}
  },
  "tex": {
    "width": 256, "height": 256, "frames": 1,
    "palette": [{ "h": 0.08, "s": 0.9, "l": 0.6 }],
    "ftx": "atoms/fire_shock.ftx3.gz"   // 原子的独立纹理卷（≤254 色）
  }
}
```

- 原子只描述**一个** node 骨架 + 自己的帧；
- `node.tex.base.frame` 是**原子内部帧号**；合并进 effect 卷时由合并器重写为 `atlas`（见 §26.4）；
- 原子的 `palette` 独立，不与场景调色板混用。

#### 26.3.2 preset（编辑器内部，不导出）

```ts
interface VfxPreset {
  id: string; name: string;
  type: 'ring' | 'ribbon' | 'spark' | 'decal';
  thumb?: string;                       // 基础页面缩略图（可选）
  params: Record<string, number>;       // width / softness / segments / path…
  curves?: { scale?: Curve; alpha?: Curve; rot?: Curve };
  color?: [number, number, number, number][];
  texHint: 'none' | 'sharedAtlas' | 'atom';
}
```

内置三种（可扩展）：

| preset | type | 关键参数 | 纹理 |
|---|---|---|---|
| 环 | `ring` | `width / softness / segments / innerFade` | 无（纯 SDF） |
| 条带尾气 | `ribbon` | `path[] / widthCurve / taper / uvTiling` | 共享图集 |
| 火花 | `spark` | `count / speed / spread / gravity / drag / streak` | 共享图集 |

#### 26.3.3 `vfx.json`：多特效容器（兼容单特效）

```jsonc
{
  "v": 2, "type": "vfx", "name": "hero_fire",
  "effects": [
    { "id": "hit", "name": "普通命中",
      "duration": 0.6, "size": 1.2, "space": "billboard",
      "texture": "textures/vfx_hit.ftx3.gz",
      "nodes": [ /* 扁平节点，atom 已展开 */ ],
      "post": { "shake": 0.15, "hitstop": 0.02, "flash": 0.05 },
      "budget": { "draws": 2, "instances": 0, "samples": 4, "overdraw": 3 } },

    { "id": "skill_fire", "name": "烈焰技能",
      "duration": 2.4, "size": 2.0, "space": "billboard",
      "texture": "textures/vfx_skill_fire.ftx3.gz",
      "nodes": [ /* … */ ] }
  ]
}
```

- **单特效包**仍可写成 §16 的顶层形态（`duration/size/space/nodes`）；
- 运行时先读 `effects`，没有则把自身当作一个 effect ⇒ **v2 不升版**；
- atom / preset **不出现在 `vfx.json` 里**，导出时全部展开。

#### 26.3.4 纹理卷：按 effect 拆卷（修正 §23.2）

| 项 | 规则 |
|---|---|
| 卷数 | **每个 effect 一卷** `textures/vfx_<effectId>.ftx3.gz` |
| 每卷调色板 | 独立，**≤254 色**（8bit id 上限） |
| 为什么不共用 | 多 atom 合并时各自调色板会撞 254 上限；独立卷也让换色 / variant 互不干扰（§25.11） |
| 同 effect 内复用 | 同一个 atom 多次使用 → **只存一份帧**，节点共享 `atlas` |

### 26.4 合并规则（导出器必须做）

1. **帧布局**：按统一 cell（256² / 512²）排图集，2×2 / 4×4 / 8×8；
2. **重写引用**：`tex.base.frame` → `tex.base.atlas (u,v,w,h)`，`residual` / `flow` / `mask` 同理；
3. **调色板合并**：同 effect 内原子调色板求并集；**超 254 色 → 拒绝导出**并提示拆 effect；
4. **节点上限**：一个 effect ≤ 12 节点（`MAX_NODES`），单阶段 ≤ 6 节点（§13.2）；原子 + 预设合计超限 → 拒绝；
5. **时间换算**：时间轴上的放置位置 → `node.start`；原子自带 `life` 可拉伸；
6. **blend 分组**：同一 effect 内按 `blend` 归组（instanced 单独），产出 `budget.draws`。

### 26.5 开工计划

> 顺序原则：**先定契约（A），再装配（B），最后预览（C）**。
> 没有 atom 契约，新页面没东西可装；预览一上来就吃导出产物。

| 步 | 页面 | 产物 | 验收 | 明确不做 |
|---|---|---|---|---|
| **A1** | 基础页面 | `src/vfx/model.ts`（Atom/Preset/Node/Curve 类型 + 校验）<br>`src/vfx/curves.ts`（关键帧 ↔ 32 点）<br>`src/vfx/atomExport.ts`（`EffectShapeDef` + `FrameData` → `atom.json` + 原子 FTX） | 对一个带 FTX 的图层导出 atom，新页面列表能显示、缩略图正确 | 不做组合、不做预览、不动旧导出器 |
| **A2** | 基础页面 | `src/vfx/presets.ts`（内置 环 / 条带尾气 / 火花）<br>`src/vfx/PresetPanel.tsx`（卡片 + 参数 + 缩略）<br>存入现有 store 并持久化 | 改参数能保存，刷新后还在；点卡片生成可用的节点模板 | 不做自定义 preset 的导入导出 |
| **B1** | 新页面 | `src/vfx/VfxEditor.tsx`（全屏视图，`App.tsx` 加 `showVfxEditor`）<br>`src/vfx/store.ts`（atoms / presets / effects / timeline）<br>`panels/AtomLibrary.tsx`、`panels/Timeline.tsx` | 能把 2~3 个原子摆上时间轴、改 `start/life`、保存组合 | 不做检查器、不做预览 |
| **B2** | 新页面 | `src/vfx/exportVfx.ts`（合并 / 图集 / 调色板 / 预算 / `effects[]`）<br>`src/vfx/packVfxFtx.ts`（写 `textures/vfx_<effectId>.ftx3.gz`）<br>接入 `assetBundleExport` 的可选成员 | 导出合法的 `vfx.json` + 各 effect 纹理卷；超预算时拒绝并给出节点名 | 不做运行时、不改 `hit_effects.json` |
| **C** | 新页面 | `src/vfx/shader.ts`、`runtime/player.ts`、`preview/PreviewRenderer.ts` | 预览**加载导出产物**（不是内存模型）能播、能 scrub；shader 字符串与游戏共用 | 不做 spark/decal（S1） |

**Scope guard（每一步都适用）**

- 旧成员 `manifest.json` / `textures/frames.ftx3.gz` / `per_frame_data/*` / `annotations.json` / `hit_effects.json` **逐字节不变**；
- 新代码只落在 `src/vfx/`；`App.tsx` 只加视图挂载点，`assetBundleExport.ts` 只加可选成员；
- 单步没验收通过，不进入下一步。

### 26.6 已确认的决策

| # | 决策 | 原因 |
|---|---|---|
| 1 | **atom 不作为运行时概念**，导出时展开成扁平 `node` | 运行时零新增语义，不违反 §16；atom 只活在编辑器 |
| 2 | **纹理按 effect 拆卷**，不按包共用 | 254 色上限；也避免跨技能抢色位 |
| 3 | **环 / 条带尾气是 preset，不是 atom** | 它们不携带独立帧，但可绑定共享纹理槽（v0.7，§27） |
| 4 | **预览读导出产物** | 导出器有 bug 会立刻暴露，同时验证包能被运行时读取 |

### 26.7 验收基线（观感下限，性能优先）

每个导出的 effect 至少满足 5 条中的 4 条，才算"不偏离"（细节见 §25.11）：

1. **剪影对**：环在扩 / 烟在升 / 粒子朝重力掉；
2. **亮暗两层**：接近白的核心 + 暗烟 / 残影；
3. **时间有力度**：起爆 ≤0.08s，余韵 ≥0.4s；
4. **有接触痕迹**：地面 / 墙面留 `decal`；
5. **有屏幕反馈**：`shake / hitstop / flash` 至少一项非零。

### 26.8 风险

| 风险 | 说明 | 处理 |
|---|---|---|
| 原子尺寸不一 | 图集 cell 浪费或细节损失 | 统一 cell（256² 默认），超尺寸才升 512² |
| 254 色撞爆 | 单 effect 内多个高彩原子 | 合并器检测并拒绝；提示拆 effect |
| 多 effect 同屏 | 单个 budget 管不到全局 | 运行时另设"同时最多 N 个特效实例"，不写进 `vfx.json` |
| 曲线固定 32 点 | 短 life 也采 32 点 | 无害；后续可按 life 自适应，不改格式 |
| 预设与原子职责漂移 | 把"带纹理的东西"做成 preset | 代码评审用 §26.1 的表判定 |

---

## 27. 几何通道 + 纹理通道（v0.7）

### 27.0 一句话

**参数型与纹理型不是两类特效，而是同一节点的两个正交通道**：
`type` 决定几何与 UV，`tex` 决定外观；两者可以独立开关。

### 27.1 为什么要修正 v0.6

v0.6 把 preset 定义成"无纹理，走 type + 参数"，结果是环 / 火花 / 条带只能画纯色，观感简陋。
实测：环加一张可平铺噪声条，成本 **+1 采样、0 额外 draw、0 调色板占用**（rgba 不进 FTX 调色板）。
所以纹理不是"纹理型专属"，而是**每个节点的可选通道**。

| 错误口径（v0.6） | 修正（v0.7） |
|---|---|
| 参数型 = 无纹理 | 参数型 = 默认无纹理，但随时可贴 |
| 纹理型 / 参数型 二选一 | 同一节点：几何 + 纹理 两个通道 |
| preset 不带纹理 | preset 带**纹理槽**（可为 `none`），但不带独立帧 |

### 27.2 节点模型

```
node <id> {
  type  flash | ring | sheet | ribbon | spark | lightning | smoke | decal | debris

  # 几何通道：type 专属参数
  params { width / segments / path / count / ... }

  # 纹理通道：可选
  tex {
    mode  none | rgba | atlas | ftx      # none = 纯几何，0 采样
    uv    auto | polar | length | instance | planar
    slot  "<textureId>"                  # 共享纹理 / atom 纹理槽
    atlas (cols, rows)                   # mode = atlas
    tile  (u, v)                         # 平铺次数
    tint  #rrggbbaa
    scroll / rot / scale valuecurve(...) # 复用 §6 的 UV 动画
  }
}
```

- `mode: none`：纯 SDF / 几何，零采样（环可先这样，再逐步加纹理）；
- `mode: rgba | atlas`：**1 采样**，不进调色板；
- `mode: ftx`：**2 采样**，走 `base + residual` 解算（§4.1）；
- `type` 只决定"怎么长"，`tex` 决定"长什么样"，两者互不排斥。

### 27.3 UV 映射表（type 决定，纹理只负责内容）

| type | UV 生成 | 建议纹理 | 额外采样 | 额外 draw |
|---|---|---|---|---|
| `ring` | u = 角度，v = 径向 | 横向可平铺噪声条 / 裂纹条 | +1（rgba） | 0 |
| `ribbon` | u = 沿长度，v = 横向 | 可平铺拖尾条 | +1 | 0 |
| `lightning` | u = 沿折线，v = 横向 | 电弧亮带 | +1 | 0 |
| `spark` | 实例索引 → 图集格子 | 4×4 小图集 | +1 | 0 |
| `sheet` | u, v 平面 | FTX 原子 / 常规贴图 | +2（ftx） | 0 |
| `decal` | u, v = XZ 平面 | 地面 FTX | +2 | 0 |
| `smoke` | u, v 平面 + `flow` | FTX 帧序列 | +2~3 | 0 |

★ **一张噪声条可以同时给环、条带、闪电用**：1 份纹理、3 个节点、+3 采样、0 额外 draw。
这就是"参数型美化"最省的做法——共享纹理，而不是每个特效各烘一张。

### 27.4 采样预算（与 §11.3 / §11.4 对齐）

实测组合示例：

```
ring(1) + ribbon(1) + spark(1) + sheet(2) + decal(2) = 7 ≤ 8   ✅
```

规则：

1. **参数型默认 `rgba / atlas`**（1 采样）；只有需要颜色解算 / 换色时才用 `ftx`；
2. 一个 effect 内 **`ftx` 节点最多 3 个**（3×2 = 6，留 2 采样给参数型）；
3. `mode: none` 的节点不占采样，可以放心做纯几何底；
4. 超预算 → 导出器拒绝，并指出是哪个节点（§26.4）。

### 27.5 三层概念的修正

| 概念 | v0.6 | v0.7 |
|---|---|---|
| **atom** | 纹理卷 + 固定 `sheet` 节点 | 纹理卷 + **可选骨架**；纹理可被任意 `type` 绑定，`sheet` 只是默认 |
| **preset** | `type` + 参数，无纹理 | `type` + 参数 + **纹理槽**（`none / 共享 / atom 槽`），仍不携带独立帧 |
| **effect** | 节点序列 | 节点序列 + **绑定关系**（哪个节点用哪份纹理） |

纪律不变：**不各带独立帧**；共享的是同一张可平铺纹理 / 图集，不是每个实例一份。

### 27.6 编辑期数据（TS 草案）

```ts
export type TexMode = 'none' | 'rgba' | 'atlas' | 'ftx';
export type UvMode = 'auto' | 'polar' | 'length' | 'instance' | 'planar';

export interface NodeTexture {
  mode: TexMode;
  uv: UvMode;
  slot?: string;                       // 共享纹理 id / atom 槽
  atlas?: [number, number];            // cols, rows
  tile?: [number, number];
  tint?: [number, number, number, number];
}

export interface VfxPreset {
  id: string;
  name: string;
  type: NodeType;                      // 几何通道
  params: Record<string, number>;
  texture: NodeTexture;                // ★ 纹理通道（v0.7 新增）
  curves?: { scale?: Curve; alpha?: Curve; rot?: Curve };
}
```

type 切换时的默认 UV：

```ts
const DEFAULT_UV: Record<NodeType, UvMode> = {
  ring: 'polar', ribbon: 'length', lightning: 'length',
  spark: 'instance', debris: 'instance',
  sheet: 'planar', decal: 'planar', smoke: 'planar', flash: 'planar',
};
```

### 27.7 运行时契约（共享 uber-shader）

- **顶点阶段**：几何通道决定布局——环做极坐标展开、条带沿路径采样、火花读实例属性；
- **片元阶段**：
  ```
  if (mode == none)        { 纯几何/程序化 }
  else if (mode == rgba || mode == atlas) { 采样 1 次 }
  else                     { FTX_COMPOSITE_GLSL（base + residual，2 采样） }
  ```
- UV 由 `type` 生成后传给片元，**纹理层不关心几何**；
- 全部走固定分支，不新增 per-effect shader（§2）。

### 27.8 编辑器落地（最小增量）

| 步 | 文件 | 改动 |
|---|---|---|
| 1 | `src/vfx/model.ts` | 加 `TexMode / UvMode / NodeTexture / DEFAULT_UV`；`VfxPreset` 加 `texture` |
| 2 | `src/vfx/presets.ts` | 每个预设加 `texture` 默认：环/条带/闪电 → 共享噪声条 `rgba`；火花 → `atlas`；烟雾/灼烧 → `ftx` |
| 3 | `src/vfx/PresetPanel.tsx` | 预览按 UV 采样真实纹理；加「纹理」小节（mode / 来源 / 平铺 / 着色） |
| 4 | `src/vfx/atomExport.ts` | 原子纹理卷加 `tileable` 与 `uvHint`，供任意 type 绑定 |
| 5 | B1 检查器 | 形态 / 纹理**两段**，缺一不可 |

### 27.9 验收

1. 环、条带、闪电贴同一张噪声条后，视觉明显不再是纯色线；
2. 采样数 ≤ 8，draw 数不变；
3. `mode: none` 能退回纯几何，帧率一致；
4. 同一张共享纹理在不同 type 上 UV 正确：环首尾无缝、条带沿长度流动、火花按格子取帧。

### 27.10 共享 RGBA 纹理的打包（新增成员）

参数型贴的是 **RGBA 纹理**，不属于 FTX 调色板体系，需要单独的成员：

| 项 | 规则 |
|---|---|
| 文件 | `textures/vfx_rgba.png` —— 一张图集，包内所有 effect 共用 |
| 索引 | `textures/vfx_rgba.json`：`{ "<slotId>": { "rect": [x,y,w,h], "tileable": true } }` |
| 为什么不用 FTX | 参数型只要 1 采样、不需要调色板与换色；PNG 图集更直接，也不占 254 色 |
| 换色 | 用节点 `tex.tint` 乘色（火环 → 冰环），仍不新增纹理 |
| 红线 | **新成员**，不改旧 `frames.ftx3.gz`；运行时读不到就走旧路径 |
| 尺寸 | 单张 ≤1024²；噪声条 256×64 即可，一张图集能放几十条 |

加载顺序：`vfx_rgba.png` 只加载一次 → 绑定到 uber-shader 的 `uRgbaAtlas` → 每个节点用 `uv` 矩形采样。
`vfx.json` 的每个 effect 增加可选字段 `"texAtlas": "textures/vfx_rgba.png"`。

### 27.11 与 §26 的关系

- **修正** §26.1 的 preset 行与 §26.6 决策 3（见上）；
- **A2 升级**：从"无纹理预设"变为"带纹理槽的预设"，预览按 UV 采样；
- **B1 硬要求**：检查器必须同时暴露几何与纹理两段，否则等于没支持两种类型；
- **B2 增量**：导出时除 FTX 卷外，额外收集共享 RGBA 纹理并打成 `vfx_rgba.png` + 索引。

---

## 28. 发射与生命周期（v0.8）

### 28.0 一句话

节点可以只是一个"贴片在 `start/life` 内播曲线"，也可以是一个**发射器**：
按速率 / 距离 / 爆发持续生成粒子，支持循环、预热、生命周期事件；事件可再触发子特效。

### 28.1 现状与缺口

| 能力 | v0.7 现状 | 后果 |
|---|---|---|
| 持续发射 | 只有 `spark/debris` 的固定 `count` | 做不了火焰、雨、持续法阵 |
| 爆发 / 多段 | 只能靠 `seq` 时间窗 | 做不了"命中瞬间 12 颗火星" |
| 循环 / 预热 | 无 | 做不了开局就有的火焰、无缝循环 |
| 生命周期事件 | 无 | 做不了"爆炸 → 烟 + 余烬"的因果链 |
| 发射形状 / 方向 | 只有 `at` + `spread` | 做不了枪口、锥形喷发、地面环形爆发 |
| 继承速度 | 无 | 命中特效不会跟随攻击方向 |

### 28.2 发射器

```
node embers {
  type spark
  life rand(0.4, 0.8)
  emit {
    mode continuous            # burst | continuous | distance
    rate 40                    # continuous：个/秒
    distance 2                 # distance：个/米
    bursts [ (0, 12), (0.08, 6) ]   # burst：t 秒 + 数量
    loop on
    prewarm 0.5                # 仅 loop；生成时先跑 0.5s
    startDelay 0
    maxAlive 64
  }
  shape {
    kind cone                  # point | sphere | cone | box | line | mesh
    radius 0.15
    angle 25deg                # cone 半角
    direction (0, 1, 0)        # 发射主轴
  }
  inheritVelocity 0.5          # 0..1，继承 spawn 传入的速度
}
```

- `count` 保留：等价于 `mode burst + bursts[(0, count)]`，旧写法不破坏。
- `maxAlive` 必须写；超出后**先杀最老**，不新增 draw。
- `shape.mesh` 只允许引用包内预制小网格；没有网格时退化为 `sphere`。
- `life` 在发射器里允许 `rand(a, b)`（逐粒子随机），在普通贴片节点里仍是标量。

### 28.3 播放时间语义

```
play {
  mode once | loop | pingpong   # 默认 once
  rate 1                        # 时间缩放
  startDelay 0
  prewarm 0                     # 仅 loop
}
duration 0.9                    # once：总生命周期；loop：一轮时长
```

- `once`：`duration` 后销毁。
- `loop`：按 `duration` 循环，`prewarm` 让生成瞬间已在循环中段。
- `pingpong`：正放-倒放，适合呼吸 / 脉冲。
- 节点级 `life` 仍表示单个粒子 / 贴片的寿命；与 `duration / loop` 不冲突。

### 28.4 生命周期事件（子发射器）

```
events {
  on birth      spawn "muzzle_flash"
  on death      spawn "ember_puff"
  on collision  spawn "decal_scorch"
}
```

规则：

- `spawn` 只能引用 `preset` 或 `atom`；展开后仍是本 effect 内的扁平节点。
- 子发射器继承父实例的世界变换与 `inheritVelocity` 比例。
- **递归深度 ≤ 2**（爆炸 → 烟 → 余烬，不能再往下），编译期检查，防成本爆炸。
- 事件不新增 draw 类型；子发射器按自身 `blend` 组归并。
- `on collision` 只在 §29 开启 `collide` 时有效。

### 28.5 成本

```
maxAlive   = rate × life              # continuous
           = Σ bursts.count + count   # burst
instances  = Σ maxAlive（所有发射器）
overdraw   = 最大同时可见粒子覆盖面积 × 层数
```

- 粒子预算按 `maxAlive` 计，不按 `rate`；`rate` 高但 `life` 短不炸预算。
- 子发射器按**父 maxAlive × 子 maxAlive × 深度**估算，深度 ≤2 是硬门。
- 超限拒绝导出，并指出节点名（§26.4）。

### 28.6 对标

| AE / Unity | 我们的字段 |
|---|---|
| Unity Emission（rate / distance / bursts） | `emit.mode / rate / distance / bursts` |
| Unity Main（looping / prewarm / start delay / simulation speed） | `play.mode / prewarm / startDelay / rate` |
| Unity Sub Emitters（birth / death / collision / trigger） | `events.on ... spawn` |
| Unity Shape（sphere / cone / box / mesh / edge） | `shape.kind / radius / angle / direction` |
| Unity Inherit Velocity | `inheritVelocity` |
| Particular birth rate + burst + aux particles | `emit` + `events` |

---

## 29. 力场与碰撞（v0.8）

### 29.0 一句话

粒子运动 = **初速 + 力场 + 碰撞**。v0.7 只有重力和阻力标量，做不出风、涡旋、湍流和落地反弹。

### 29.1 力场

```
force {
  gravity (0, -9.81, 0)
  wind (1, 0, 0)
  drag 0.1
  vortex { axis (0,1,0) strength 2 radius 0.6 }
  attractor { at (0,1,0) strength 3 }
  turbulence { strength 1.5 freq 3 octaves 2 scroll (0.1,0.2) }
  limitSpeed 20
}
```

- `gravity / wind / drag` 是常量项，VS 闭式解，CPU 零模拟。
- `vortex / attractor / turbulence` 是空间相关项，不能闭式：
  - 粒子数 ≤ 32：CPU 每帧积分（仍便宜）；
  - 粒子数 > 32：预烘 3D 噪声 LUT（§29.5），VS 采样。
- `limitSpeed` 夹住速度，防止湍流把粒子吹飞。

### 29.2 碰撞

```
collide {
  mode plane | sphere | none      # 默认 none
  plane { normal (0,1,0) offset 0 }
  sphere { at (0,1,0) radius 1 }
  bounce 0.4
  dampen 0.2
  lifetimeLoss 0.1
  minKillSpeed 0.5
  spawnOnHit "decal_scorch"
}
```

- 只做**平面 / 球体**，不做 mesh / world 碰撞（移动端不引物理引擎）。
- `debris.bounce` 参数废弃，统一走 `collide.bounce`（§29.4）。
- `spawnOnHit` 复用 §28.4 的事件规则，递归深度同样 ≤2。

### 29.3 取舍

| 不做 | 原因 | 替代 |
|---|---|---|
| mesh / 世界碰撞 | 需要物理 / 加速结构，超预算 | 平面 + 球体近似 |
| 粒子间碰撞 | O(n²) 或 GPU compute | 不做 |
| 刚体联动 | 需要物理世界 | 只做视觉反弹 / 消散 |
| 软粒子（深度淡出） | 需要深度 RT | 不做（§22.4） |

### 29.4 兼容修正

- `debris.bounce` 保留为**只读别名**：导出时映射到 `collide.bounce`，新文件不再写这个字段。
- 未写 `collide` 的旧文件行为不变（无碰撞，仅重力）。

### 29.5 成本

| 项 | 成本 | 控制 |
|---|---|---|
| 常量力场 | VS 算术，0 采样 | 免费 |
| 湍流 LUT | +1 采样/粒子 | 只在 >32 粒子时开 |
| CPU 积分 | ≤32 粒子 × 常数 | 可忽略 |
| 碰撞 | 每粒子 1 次平面 / 球体判定 | 只对 `collide.mode != none` 的节点 |

### 29.6 对标

| AE / Unity | 我们的字段 |
|---|---|
| Unity Force over Lifetime | `force.gravity / wind` |
| Unity Noise | `force.turbulence` |
| Unity External Forces（风区） | `force.wind` |
| Particular Physics（gravity / wind / spherical / bounce） | `force` + `collide` |
| Unity Collision（plane / world / bounce / dampen） | `collide.mode = plane` |

---

## 30. 渲染对齐与排序（v0.8）

### 30.0 一句话

同一个粒子，**怎么朝向、按什么顺序画、剔除边界多大**，决定它是"火花"还是"方块"。

### 30.1 对齐

```
align view | world | local | facing | velocity
stretch valuecurve(...)     # 仅 align velocity：0=不拉长，1=按速度拉满
pivot (0.5, 0.5)            # 0..1，贴片旋转中心
```

| align | 行为 | 典型用途 |
|---|---|---|
| `view` | 面向相机（默认） | 烟雾、闪光 |
| `world` | 固定世界朝向 | 地面贴片、碎片 |
| `local` | 跟随节点旋转 | 挂点特效 |
| `facing` | 朝向速度方向但保持上方向 | 火焰、喷射 |
| `velocity` | 沿速度拉伸（stretched billboard） | 火花、雨、拖尾 |

### 30.2 排序与深度

```
sort distance | oldest | newest    # 默认 distance
sortingFudge 0                     # 越小越先画
depth on | off                     # on = 深度测试开、深度写关；off = 不测不写
```

- 透明对象**永远不写深度**；`depth` 只控制"是否做深度测试"。
- 同一发射器内按 `sort` 排序；跨节点按 `blend` 分组后再按 `sortingFudge`。
- 跨 effect 的全局排序不保证；需要严格前后关系时用 `renderQueue`（可选扩展）。

### 30.3 边界与剔除

```
bounds { center (0, 0.5, 0)  radius 1.2 }
```

- 有粒子的节点必须给 `bounds`；不给则导出器按 `emit` 的最大位移自动估算。
- 边界参与视锥剔除；粒子飞出边界会**提前消失**，所以宁大勿小。
- `bounds` 不计入 draw / 采样预算。

### 30.4 对标

| AE / Unity | 我们的字段 |
|---|---|
| Unity Renderer：Render Alignment | `align` |
| Unity Renderer：Stretched Billboard | `align velocity` + `stretch` |
| Unity Renderer：Sort Mode / Sorting Fudge | `sort` / `sortingFudge` |
| Unity Renderer：Pivot | `pivot` |
| Unity Renderer：Bounds | `bounds` |
| AE：Motion Blur / Frame Blending | `align velocity + stretch`（局部替代，不做全屏） |

---

## 31. 编辑器操作层（v0.8）

### 31.0 一句话

前面写的是"格式和运行时"；这一节写"编辑器怎么让人做得快"。
目标是 **AE 的操作手感、Unity 的模块化参数**，但只保留能进预算的部分。

### 31.1 曲线编辑器（Graph Editor）

- 关键帧手柄：`i/o` 贝塞尔（数据已在 §8.2）。
- 支持 `hold`（阶跃）、`linear`、`ease`；支持**分轴曲线**（位置 / 缩放 / 旋转 / 颜色各自独立）。
- 复制 / 粘贴曲线、曲线预设（先做 `expoOut`、`bounce`）。
- 曲线编辑器实时显示"当前时间 → 值"，并同步到预览。

### 31.2 时间轴

| 能力 | 说明 |
|---|---|
| loop 预览 | 整段循环播放，不等 `duration` 结束 |
| markers | 标记蓄力 / 释放 / 持续 / 收尾，可吸附 |
| snap | 节点起止、markers、播放头互相吸附 |
| onion skin | 前后帧半透明叠加，调节奏用 |
| region playback | 只播选中时间段 |
| time remap | 节点级时间重映射（曲线） |
| playback rate | 0.25x / 0.5x / 1x，调细节用 |

### 31.3 图层 / 节点操作

- solo / mute / lock，颜色标签。
- 多选、复制、批量改 `blend` / `importance`。
- **precomp（预合成）**：把一组节点封装成可复用的 `group` / `preset`，双击进入编辑；导出时展开。
- 对齐 / 分布（多选节点按包围盒对齐）。

### 31.4 遮罩

- `matteMode alpha | luma`（§9.1）。
- feather（软边）、expansion（扩张 / 收缩）。
- 遮罩来源必须是"已声明且更早"的节点；跨 group 用 `groupId.nodeId`（§21-2）。

### 31.5 每节点效果栈（固定 modifier）

```
modifiers [
  { kind glow   intensity 0.6  radius 0.08 }
  { kind blur   radius 0.02 }
  { kind echo   count 3  delay 0.03  alpha 0.4 }
  { kind displace { mode noise  amount 0.1 } }
]
```

- **封闭列表**：`glow / blur / echo / displace` 四种，不做自定义 shader。
- 每个 modifier 计入 §11.7 预算：`glow / echo` 各 +1 层（overdraw），`blur / displace` 各 +1 采样。
- 默认全关；不做全屏版本（§22.4）。

### 31.6 预设库

- 搜索、标签、收藏、缩略图。
- 导入 / 导出单个 `preset` / `atom`（JSON + 纹理卷）。
- 预设卡片直接显示采样 / draw 成本，超预算标红。

### 31.7 成本仪表

- 实时显示 `draws / instances / samples / overdraw`。
- 超限时高亮具体节点，并给"一键关闭 `matte` / `flow` / 减层"的建议。
- 预算门在导出前再算一次（§11.7 / §26.4）。

### 31.8 预览

- 背景：黑 / 棋盘 / 亮（已有）。
- 曝光 / ACES、相机距离、安全框、地面网格。
- **预览必须吃导出产物**（§25.9 S0 硬验收），不读内存模型。

### 31.9 工程能力

- 撤销 / 重做、自动保存、版本历史。
- 节点 / 预设 / effect 的复制、重命名、删除确认。
- 导入旧 `atom.json` 时做版本校验，过新则拒绝（§1.3）。

### 31.10 落地优先级

| 阶段 | 内容 | 验收 |
|---|---|---|
| **M0** | 曲线编辑器 + 时间轴 loop / markers / snap | 能改曲线、能循环预览 |
| **M1** | 图层操作 + precomp + 遮罩 alpha/luma | 能复用一组节点、能做 luma 裁切 |
| **M2** | 效果栈 + 预设库搜索 / 标签 | 能叠 glow/echo 且预算正确 |
| **M3** | 成本仪表 + 预览安全框 | 超限能定位到节点 |

### 31.11 验收

1. 改一条曲线能即时看到预览变化；
2. loop 预览不闪断；
3. precomp 展开后与直接摆节点结果一致；
4. luma matte 与 alpha matte 都能正确裁切；
5. 打开 glow/echo 后预算数字同步增加，超限拒绝导出；
6. 成本仪表能指出具体节点。




