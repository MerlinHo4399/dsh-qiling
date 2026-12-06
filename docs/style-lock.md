# 器灵 · 画风锁（style lock）

把「生成的画风要和插件现有画风一致」这件事，从**口头要求**变成**可执行的规格 + 可量化的验收**。

## 1. 为什么会有画风漂移

`.build/walk-concept` 里的行走实验暴露了三个具体原因，不是「模型不行」：

| 现象 | 原因 |
|---|---|
| 头发变成柔光渐变、整体像厚涂 | 旧提示词写了 `thick soft shading`。原素材是**赛璐璐平涂 + 硬边高光**，这句恰好把模型推向反面 |
| 头身比不对 | 旧提示词写 `~2.5 heads`，实测素材约 **1:3.2** |
| 白底、贴纸白边、饱和度变灰 | 全程 txt2img 无参考图？不，有参考帧但提示词没锁；渲染端只输出白底 RGBA=255，且 FLUX 默认先验会把图「美化」一档 |
| 验收靠肉眼 | 没有判据，改一版看一版，好/坏无法复现 |

对应到三份 skill：

| skill | 借来的东西 | 在这里落在哪 |
|---|---|---|
| [image-prompt-reverse](https://github.com/LunarXuan/image-prompt-reverse) | 「3—5 个**可见**锚点」「用看得见的特征解释抽象词」「不达标只改最影响结果的一两处」 | `style/qiling-style.json` 的 `anchors` |
| [image-prompt-studio](https://github.com/liangdabiao/image-prompt-studio) | 「风格写成结构化 JSON，可 diff、可复用、系列一致」 | `style/qiling-style.json` 整体 + `build_prompt` 的 JSON 输出 |
| [smixs/visual-skills](https://github.com/smixs/visual-skills) | de-slop 纪律：禁 booster 词、偏差写两遍、一次只改一个变量、结果不达标记为「变量欠定义」 | `lint_prompt` + 本文 §4 迭代规则 |

> 只借鉴方法论与字段化思路，**没有复制任何代码或文本**。三个仓库的许可证不同（GPL-3.0 / 未声明 / CC BY 4.0），如果以后要直接搬运其文件，需要单独确认许可。

## 2. 三层结构

```
锚（anchors）     看得见的特征：线宽、色值、头身比、高光形状
   ↓
规（style spec）  机器可读的阈值 + 调色板 + 剪影剖面
   ↓
验（rubric）      分项打分 → pass / marginal / fail，可接进流水线
```

`style/qiling-style.json` 里：

- `metrics`：36 张现有帧量出来的区间（p5/p50/p95），由 `scripts/style_extract.py` 生成；
- `thresholds`：按 `metrics` 自动定的容差（参考帧自身必须全过）；
- `anchors` / `prompt`：人工维护的锚点与提示词素材，**脚本不会覆盖**（`scripts/style_anchors.py` 负责写入）。

## 3. 验收 rubric

单帧满分 100，`≥85 pass`、`60—85 marginal`、`<60 fail`。没有 alpha 的图最高只能 `marginal`（白底进不了素材库）。

| 分项 | 权重 | 指标 | 参考区间 / 阈值 | 失败意味着 |
|---|---|---|---|---|
| 线稿 outline | 22 | `dark_band_fraction`（剪影内缘比内区暗 45% 的像素占比） | ≥ 0.147 | 没线稿，或描边被柔光糊掉 |
| 平涂 flat | 20 | `flat_fraction`（5×5 局部方差 < 3 的占比） | ≥ 0.154 | 厚涂/喷枪渐变 |
| 调色板 palette | 20 | 主色到参考主色的加权 ΔE76 | ≤ 10 | 换了一套配色 |
| 色调 color | 13 | 平均饱和度 / 明度 | 0.132—0.220 / 0.373—0.541 | 发灰（被柔光洗过）或过艳 |
| 背景 alpha | 10 | `has_alpha` + 透明占比 | 有 alpha 且 ≥ 0.254 | 白底没抠 |
| 剪影 geometry | 15 | 外接框宽高比 + 10 段宽度剖面 L1 | 0.651—1.493 / ≤ 0.364 | 头身比、体型漂了 |

阈值不是拍脑袋：`retune_thresholds()` 用参考帧的 p5/p95 反推，参考帧必须 100 分通过（有单测守着）。

## 4. 用法

```powershell
# 0) 只在素材更新后跑：重新量指标（不会动 anchors）
python scripts/style_extract.py --per-clip 4

# 1) 备好锚点（改了画风设定时手动跑）
python scripts/style_anchors.py

# 2) 出提示词（唯一入口，别手写形容词）
python scripts/style_prompt.py --action walk_side --model flux --reference assets/pet/idle/idle_001.webp --out .build/style-lock/prompt.json

# 3) 生成（ComfyUI 在 127.0.0.1:8188，Flux img2img）
python .build/walk-concept/comfy_gen.py --flux --prompt (Get-Content .build/style-lock/prompt.json -Raw | ConvertFrom-Json).positive `
  --seed 701 --width 1024 --height 1024 --steps 24 --init .build/walk-concept/init-side.png --denoise 0.55 `
  --out .build/style-lock/gen --prefix slock_701

# 4) 落到运行时画布（白底键出 + 412x344）
python scripts/style_postprocess.py --source .build/style-lock/gen/*.png --out .build/style-lock/out --png

# 5) 验收（退出码 0/2/3，可直接串流水线）
python scripts/style_check.py --candidate .build/style-lock/out/*.png --sheet .build/style-lock/compare.png --reference assets/pet/idle/idle_001.webp
```

`npm run style:*` 是上面几条的等价封装。

### 实测（2026-12-06）

| 对象 | 分数 | 判定 | 失败项 |
|---|---|---|---|
| 现有素材 4 帧（对照组） | 100 / 100 / 100 / 100 | pass | — |
| `walk-concept/concept/qiling_walk_101`（贴纸白边、柔光、偏色） | 20 | fail | outline / flat / color / alpha / geometry |
| `walk-concept/cycle3`（白底、偏暗） | 77 | marginal | color / alpha |
| 画风锁后重生成（seed 701 / 702） | 100 / 100 | pass | — |

对比图：`.build/style-lock/compare.png`（左：参考帧；右：两张新图）。

## 5. 迭代规则（照 de-slop 的纪律）

1. **一次只改一个变量**；改两个就无法归因。
2. **不达标 = 变量欠定义**，不是「运气不好」。重跑同一个提示词只会得到同一个先验。
3. 偏差要在**描述位**和**约束位**各写一遍（例：`hair highlights are hard-edged bands` + `no gradient`）。
4. **禁用 booster 词**：`4K / masterpiece / ultra-detailed / sharp focus / crisp / stunning …`。它们只会把模型推回默认的「精美」先验，`lint_prompt` 会拦。
5. FLUX 的 `cfg=1.0`：**负面词实际不生效**，所有约束都必须写成正向可见结果。
6. 生成端不产出 alpha，`style_postprocess.py` 是验收前的必经一步；不要把键图当可选。

## 6. 已知局限

- 这些指标量的是**可测量的部分**（线稿、平涂、配色、剪影、透明度），量不到「神态对不对」「眼睛结构像不像」。后者仍要靠人眼 / 多模态模型与参考帧并排看，`--sheet` 生成的就是这张并排图。
- `geometry` 对**姿态**敏感：侧视行走与正面站立的外接框宽高比天然不同，所以阈值给的是素材全集的 p5—p95，不是单一姿态。跨姿态复用时放宽或按 clip 另存规格。
- `color` 同样有姿态偏置：参考帧全是正面，侧视帧的藏青裙/深发占比更高，平均明度会被拉低，分数会掉到 87 左右（仍属 pass）。**不同姿态之间的分数不可直接比较**，只适合同姿态候选之间排序。
- 生成模型常在脚下画一圈淡阴影，键白后会留成半透明灰块。`style_postprocess.py` 会清掉「底部 12% 高度带 + 亮 + 低饱和」的像素；鞋子是深色，不会被误伤。
- 参考帧只有 412×344，放大到 1024 生成的图，线宽会按比例变粗；校验前统一按剪影高度归一化，但极细的线仍可能被判粗。
