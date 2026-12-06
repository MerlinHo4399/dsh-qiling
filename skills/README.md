# skills/ —— 派生 skill 目录

这里的 skill 是从三个开源生图 skill 的**方法论**派生、并按器灵的实际素材重写的工作流。

| skill | 用途 | 依赖 |
|---|---|---|
| [qiling-style](qiling-style/SKILL.md) | 器灵素材的画风锁：规格、提示词 lint、六维验收 | 仓库内的 `style/` 与 `scripts/style_*.py` |

## 来源与许可

派生自：

- [LunarXuan/image-prompt-reverse](https://github.com/LunarXuan/image-prompt-reverse)（GPL-3.0）：锚点提取、反推与"只改最影响结果的一两处"；
- [liangdabiao/image-prompt-studio](https://github.com/liangdabiao/image-prompt-studio)（未声明许可）：把风格写成结构化、可 diff 的 JSON 的思路；
- [smixs/visual-skills](https://github.com/smixs/visual-skills)（CC BY 4.0，作者 Serge Shima）：de-slop 纪律——禁 booster 词、偏差写两遍、一次只改一个变量。

**本目录与 `style/` 均为重写实现，未复制上述仓库的代码或文本。** 若以后要直接搬运它们的文件，
需按其各自许可处理（GPL-3.0 具传染性；CC BY 4.0 需署名）。
