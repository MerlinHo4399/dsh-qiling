---
name: qiling-style
description: Use when generating or regenerating 器灵 (dsh-qiling) pet art — action frames, sprites, expression sheets, new clip stills — and the result must match the shipped art style. Provides the style spec, the prompt builder with a ban-list lint, the six-axis acceptance rubric, and the generate → postprocess → check loop. Also use when a generated frame "looks off" and the deviation must be named objectively instead of by taste.
---

# 器灵画风锁（qiling-style）

把"画风要一致"落成**一份可 diff 的规格 + 一套可打分的验收**。适用于 `dsh-qiling` 仓库
（器灵桌宠）的任何新素材生成：新动作、新表情、补帧、换装。

## 何时用

- 要给器灵生成新素材（行走、招手、待机变体、表情差分）。
- 生成结果"看着不对"但说不清哪里不对。
- 改动了 `assets/pet/`，需要重新标定风格区间。
- 把生成图并进 `assets/pet/` 之前——**没通过验收的帧不许入库**。

不适用：纯 UI/图标/文档配图；不需要与现有角色一致的插画。

## 核心认识

画风漂移几乎从不是"模型不行"，而是**提示词欠定义**。仓库里真实的翻车记录：

| 旧提示词 | 实际后果 |
|---|---|
| `thick soft shading` | 素材是赛璐璐平涂，这句把它推向厚涂 |
| `~2.5 heads` | 实测头身比是 1:3.2 |
| 只用 txt2img、没有参考图锁定 | 模型默认"精美"先验接管 |

## 流水线（五步，顺序不能换）

```powershell
# 0) 素材变了才跑：从现有帧重量指标与阈值（不会覆盖人工锚点）
python scripts/style_extract.py --per-clip 4

# 1) 改了画风设定才跑：写入 anchors / prompt 素材
python scripts/style_anchors.py

# 2) 出提示词：唯一入口，别手写形容词
python scripts/style_prompt.py --action walk_side --model flux `
  --reference assets/pet/idle/idle_001.webp --out .build/style-lock/prompt.json

# 3) 生成（ComfyUI 127.0.0.1:8188，Flux img2img；init 必须是同角色图）
python .build/walk-concept/comfy_gen.py --flux --prompt <上一步的 positive> `
  --seed 701 --width 1024 --height 1024 --steps 24 `
  --init .build/walk-concept/init-side.png --denoise 0.55 `
  --out .build/style-lock/gen --prefix slock_701

# 4) 落画布（白底键出 + 412x344）—— 验收前必经
python scripts/style_postprocess.py --source .build/style-lock/gen/*.png --out .build/style-lock/out --png

# 5) 验收：退出码 0=pass / 2=marginal / 3=fail
python scripts/style_check.py --candidate .build/style-lock/out/*.png `
  --sheet .build/style-lock/compare.png --reference assets/pet/idle/idle_001.webp
```

`npm run style:extract|anchors|prompt|check|postprocess` 是等价封装。

## 验收 rubric（满分 100）

| 分项 | 权重 | 指标 | 通过线 |
|---|---|---|---|
| 线稿 outline | 22 | 剪影内缘"比内区暗 45%"的像素占比 | ≥ 0.147 |
| 平涂 flat | 20 | 5×5 局部方差 < 3 的占比 | ≥ 0.154 |
| 调色板 palette | 20 | 主色到参考主色的加权 ΔE76 | ≤ 10 |
| 色调 color | 13 | 平均饱和度 / 明度 | 0.132–0.220 / 0.373–0.541 |
| 透明 alpha | 10 | 有 alpha 且透明占比 | ≥ 0.254 |
| 剪影 geometry | 15 | 外接框宽高比 + 10 段宽度剖面 L1 | 0.651–1.493 / ≤ 0.364 |

`≥85 pass`、`60–85 marginal`、`<60 fail`；**没有 alpha 最高只能 marginal**。

阈值由参考帧 p5/p95 自动推导（`retune_thresholds`），参考帧自身必须 100 分通过——
有单测守着，别手改 `style/qiling-style.json` 里的 thresholds。

细节与失败含义见 [references/acceptance.md](references/acceptance.md)。

## 生成纪律（照做，否则会反复漂）

1. **一次只改一个变量**；改两个就无法归因。
2. 不达标 = 变量欠定义，不是运气。重跑同一个提示词只会得到同一个先验。
3. 偏差要在**描述位**和**约束位**各写一遍（`hair highlights are hard-edged bands` + `no gradient`）。
4. **禁 booster 词**：`4K / masterpiece / ultra-detailed / sharp focus / crisp / stunning`。
5. **Flux 的 cfg=1.0 → 负面词不生效**，约束必须写成正向可见结果。
6. 生成端没有 alpha，`style_postprocess.py` 不是可选步骤。

完整清单与常见误区见 [references/prompting.md](references/prompting.md)。

## 交付前自检

- [ ] 用了 `style_prompt.py` 出词，lint 无 booster/drift 词；
- [ ] 带参考图，且提示词里有 "identical to Image 1" 锁定句；
- [ ] 过了 `style_postprocess.py`（透明底、412×344、脚底线一致）；
- [ ] `style_check.py` 判定 pass；marginal 要写明差在哪一维、为什么可接受；
- [ ] 并排对比图（`--sheet`）已保存，供人眼复核神态/五官这类指标量不到的部分；
- [ ] 新帧入库后，抽 5% 复跑校验，确认批量处理没有意外偏移。
