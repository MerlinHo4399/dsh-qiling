# 提示词纪律

## 为什么禁 booster 词

`4K / 8K / ultra-detailed / hyper-detailed / masterpiece / best quality / sharp focus / crisp /
intricate detail / flawless / stunning / perfect` —— 这些词不增加保真度，只把模型往它自己的
"默认精美先验"推。对器灵这种**平涂 + 线稿**的素材，默认先验恰恰是反方向的：柔光、渐变头发、
体积光、贴纸白边。

`style_prompt.py` 的 lint 会拦下它们，并同时检查厚涂类词：
`thick soft shading / painterly / gradient shading / airbrushed / volumetric lighting / rim light`。

## 带参考图时

参考图是最强的约束，提示词里必须显式声明：

```text
Keep the character, palette and rendering identical to Image 1 (<path>).
```

然后才是角色锚点、动作、渲染规则、约束。**分析完参考图就把它丢掉**是实测过的 bug——
画风还原度会明显下降。

## Flux 的特殊性

- `cfg` 固定 1.0，**负面词不生效**（工作流里仍有 CLIPTextEncode，但采不到）。
  所以所有约束都要写成正向可见结果：
  - ✗ `no gradient`（单独当负面词没用）
  - ✓ `flat color fills, hard-edged shadow shapes, no gradient`（写进正向句）
- `denoise` 是 img2img 的命门：0.45–0.55 保风格，> 0.65 开始重画。

## 一次只改一个变量

不达标时，按这个顺序定位，每次只动一处：

1. 先看 `style_check.py` 的失败项是哪一维；
2. 只改该维对应的句子（例：`color` 失败 → 加"same brightness and saturation as the reference"）；
3. 换 seed 不算改变量——同提示词换 seed 只是重抽先验，不会解决定义缺失；
4. 同一提示词连续两次失败，说明是**定义**问题，不是运气。

## 提示词结构（`build_prompt` 生成的顺序）

```text
[参考锁定句] + [角色锚点] + [动作] + [渲染规则] + [约束列表] + [动作专属约束]
```

- 角色锚点写**看得见**的特征：头身比、发色与高光形状、饰品、尾巴、鞋。
- 动作写肢体分工与朝向，不写"活泼""可爱"这类形容词。
- 渲染规则固定包含：`flat cel shading`、`closed outline`、`flat color fills`、
  `hard-edged shadow shapes`、`transparent background`。

## 「不要某个特征」必须用构图锁，不能靠文字

Flux 的先验极强：写 `no eyes`、`faceless` 也照样会长出眼睛——因为否定词在 cfg=1.0 下不生效，
而"吉祥物"这个类别先验会自动补一张脸。

实测（2026-12-06，阿响概念）：
- 纯文字 `chibi mascot, NO eyes` → 三张全带大眼睛和腮红；
- 改用 `faceless creature, no facial features whatsoever` → 仍然长出两个点眼，甚至多出细腿；
- 自己画一张平涂底稿（无脸、无腿、锁定轮廓）再 img2img **denoise 0.42** → 特征 100% 保留。

结论：**要"没有某样东西"，就把那样东西从底稿里拿掉**，别在提示词里求它别出现。

## 常见误区

| 误区 | 后果 |
|---|---|
| 把"赛璐璐"翻译成 `anime shading` | 模型会给出柔和渐变，不是平涂 |
| 用 `2.5 heads` 之类的记忆数字 | 器灵实际是 1:3.2，比例会飘 |
| 生成后直接缩放到 412×344 | 白底变灰边，`alpha` 必挂；必须先 `style_postprocess.py` |
| 只看单帧不看并排图 | 指标过了但神态崩了，交付后才发现 |
