#!/usr/bin/env python3
"""对候选图做画风校验（器灵画风锁的「验收」环节）。

用法（仓库根目录）：
    python scripts/style_check.py --candidate out.png
    python scripts/style_check.py --candidate .build/walk-concept/cycle3/*.png --sheet .build/style-check.png
    python scripts/style_check.py --candidate out.png --json

退出码：0 = pass，2 = marginal，3 = fail（便于接进生成流水线做自动重试）。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from style.qiling_style import extract_metrics, load_spec, normalize, score  # noqa: E402

EXIT = {"pass": 0, "marginal": 2, "fail": 3}


def build_sheet(results: list[tuple[Path, dict]], spec: dict, out: Path, reference: Path | None) -> None:
    from PIL import Image, ImageDraw

    tiles: list[Image.Image] = []
    if reference and reference.exists():
        ref = normalize(Image.open(reference).convert("RGBA"))
        tiles.append(ref)
    for path, result in results:
        image = normalize(Image.open(path).convert("RGBA"))
        tile = Image.new("RGBA", image.size, (255, 255, 255, 255))
        tile.alpha_composite(image)
        draw = ImageDraw.Draw(tile)
        color = (24, 140, 70) if result["verdict"] == "pass" else ((200, 140, 20) if result["verdict"] == "marginal" else (190, 40, 40))
        draw.rectangle([0, 0, tile.width - 1, tile.height - 1], outline=color, width=3)
        draw.text((6, 6), f"{result['total']:.0f} {result['verdict']}", fill=color)
        tiles.append(tile)

    if not tiles:
        return
    gap = 12
    width = sum(tile.width for tile in tiles) + gap * (len(tiles) + 1)
    height = max(tile.height for tile in tiles) + gap * 2 + 18
    sheet = Image.new("RGB", (width, height), (245, 245, 248))
    draw = ImageDraw.Draw(sheet)
    x = gap
    for index, tile in enumerate(tiles):
        sheet.paste(tile.convert("RGB"), (x, gap + 18), tile)
        if index == 0 and reference and reference.exists():
            draw.text((x, 4), "reference", fill=(60, 60, 70))
        elif index > 0 or not (reference and reference.exists()):
            label = results[index - 1][0].name if reference and reference.exists() else results[index][0].name
            draw.text((x, 4), label[:40], fill=(60, 60, 70))
        x += tile.width + gap
    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--candidate", nargs="+", required=True)
    parser.add_argument("--spec", default=str(ROOT / "style" / "qiling-style.json"))
    parser.add_argument("--reference", default="", help="对照图（做接触印相时用）")
    parser.add_argument("--sheet", default="", help="输出并排对比图路径")
    parser.add_argument("--json", action="store_true", help="输出 JSON 报告")
    args = parser.parse_args()

    spec = load_spec(args.spec)
    results: list[tuple[Path, dict]] = []
    worst = "pass"
    for pattern in args.candidate:
        for path in sorted(Path().glob(pattern)) if any(ch in pattern for ch in "*?[") else [Path(pattern)]:
            if not path.exists():
                print(f"missing: {path}", file=sys.stderr)
                continue
            metrics = extract_metrics(path)
            result = score(metrics, spec)
            result["metrics"] = metrics
            results.append((path, result))
            if EXIT[result["verdict"]] > EXIT[worst]:
                worst = result["verdict"]

    if not results:
        print("no candidate processed", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps([{"file": str(path), **result} for path, result in results], ensure_ascii=False, indent=2))
    else:
        for path, result in results:
            failed = [key for key, value in result["checks"].items() if not value["ok"]]
            print(f"{path}  {result['total']:>5.1f}  {result['verdict']:<8}  failed: {', '.join(failed) or '-'}")
            for key in failed:
                check = result["checks"][key]
                print(f"    {key}: value={check['value']} range={check['range']} — {check['note']}")

    if args.sheet:
        reference = Path(args.reference) if args.reference else None
        build_sheet(results, spec, Path(args.sheet), reference)
        print(f"sheet: {args.sheet}", file=sys.stderr)

    return EXIT[worst]


if __name__ == "__main__":
    raise SystemExit(main())
