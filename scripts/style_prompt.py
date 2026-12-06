#!/usr/bin/env python3
"""按画风规格生成提示词（生成端的唯一入口，禁止手写形容词绕过）。

用法：
    python scripts/style_prompt.py --action walk_side
    python scripts/style_prompt.py --action walk_side --model flux --reference assets/pet/idle/idle_001.webp
    python scripts/style_prompt.py --action wave --model json --out .build/wave-prompt.json
    python scripts/style_prompt.py --lint "4k masterpiece chibi girl, soft shading"

要点（来自 visual-skills 的 de-slop 纪律）：
* Flux 的 cfg 固定 1.0，负面词实际不生效 —— 所有约束必须写进正向句子；
* 禁用 booster 词（4K/masterpiece/ultra-detailed…），它们只会把模型推向默认「精美」先验；
* 带参考图时，参考图本身就是最强约束，提示词里要显式声明「与图 1 相同」。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from style.qiling_style import build_prompt, lint_prompt, load_spec  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--action", default="", help="规格里 slots 的动作名，如 walk_side / wave / idle")
    parser.add_argument("--spec", default=str(ROOT / "style" / "qiling-style.json"))
    parser.add_argument("--model", default="flux", choices=["flux", "sdxl", "nano-banana", "gpt-image", "json"])
    parser.add_argument("--reference", default="", help="参考图路径（会写进提示词的锁定句）")
    parser.add_argument("--extra", default="", help="追加要求（会被 lint 检查）")
    parser.add_argument("--out", default="", help="把结果写成 JSON 文件")
    parser.add_argument("--lint", default="", help="只检查一段现成提示词")
    parser.add_argument("--json", action="store_true", help="以 JSON 打印完整结果")
    args = parser.parse_args()

    if args.lint:
        result = lint_prompt(args.lint)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result["ok"] else 3

    if not args.action:
        print("--action is required (or use --lint)", file=sys.stderr)
        return 1

    spec = load_spec(args.spec)
    result = build_prompt(spec, args.action, args.model, args.reference or None, args.extra)

    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print("== positive ==")
        print(result["positive"])
        if args.model in ("sdxl", "json"):
            print("\n== negative ==")
            print(result["negative"])
        if "json" in result:
            print("\n== json prompt ==")
            print(json.dumps(result["json"], ensure_ascii=False, indent=2))

    lint = result["lint"]
    if not lint["ok"]:
        print(
            "\n[LINT FAILED] boosters=%s drift=%s missing=%s"
            % (lint["boosters"], lint["drift_words"], lint["missing_constraints"]),
            file=sys.stderr,
        )
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
