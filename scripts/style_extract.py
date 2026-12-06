#!/usr/bin/env python3
"""从器灵现有素材提取画风规格。

用法（仓库根目录）：
    python scripts/style_extract.py
    python scripts/style_extract.py --clips idle,working,head_pat --per-clip 6

只更新 ``style/qiling-style.json`` 里的 ``metrics`` 与 ``thresholds``；
``anchors`` / ``prompt`` 是人工维护的文字锚点，不会被脚本覆盖。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from style.qiling_style import (  # noqa: E402
    default_spec,
    extract_metrics,
    load_spec,
    retune_thresholds,
    save_spec,
    summarize_reference,
)

DEFAULT_CLIPS = "idle,working,thinking,waiting,success,head_pat,poke,tail,eat_token"


def pick_frames(clip_dir: Path, count: int) -> list[Path]:
    frames = sorted(clip_dir.glob("*.webp")) or sorted(clip_dir.glob("*.png"))
    if not frames:
        return []
    if len(frames) <= count:
        return frames
    step = len(frames) / float(count)
    return [frames[min(len(frames) - 1, int(round(index * step)))] for index in range(count)]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--assets", default=str(ROOT / "assets" / "pet"))
    parser.add_argument("--clips", default=DEFAULT_CLIPS, help="逗号分隔的动作目录名")
    parser.add_argument("--per-clip", type=int, default=5)
    parser.add_argument("--spec", default=str(ROOT / "style" / "qiling-style.json"))
    parser.add_argument("--dry-run", action="store_true", help="只打印统计，不写文件")
    args = parser.parse_args()

    spec_path = Path(args.spec)
    spec = load_spec(spec_path) if spec_path.exists() else default_spec()

    assets = Path(args.assets)
    collected: list[dict] = []
    sources: list[str] = []
    for clip in [name.strip() for name in args.clips.split(",") if name.strip()]:
        clip_dir = assets / clip
        if not clip_dir.is_dir():
            print(f"skip missing clip: {clip}", file=sys.stderr)
            continue
        for frame in pick_frames(clip_dir, args.per_clip):
            try:
                metrics = extract_metrics(frame)
            except Exception as error:  # noqa: BLE001 - 采集阶段跳过坏帧
                print(f"skip {frame.name}: {error}", file=sys.stderr)
                continue
            collected.append(metrics)
            sources.append(f"{clip}/{frame.name}")

    if len(collected) < 4:
        print("not enough reference frames", file=sys.stderr)
        return 1

    spec["metrics"] = summarize_reference(collected)
    spec["metrics"]["sources"] = sources
    spec = retune_thresholds(spec)

    print(json.dumps({
        "frames": spec["metrics"]["frames"],
        "alpha": spec["metrics"]["alpha"],
        "outline": spec["metrics"]["outline"],
        "flat": spec["metrics"]["flat"],
        "geometry": {k: spec["metrics"]["geometry"][k] for k in ("bbox_aspect", "fill_ratio", "width_profile")},
        "color": spec["metrics"]["color"],
        "thresholds": spec["thresholds"],
        "palette": spec["metrics"]["palette"][:8],
    }, ensure_ascii=False, indent=2))

    if not args.dry_run:
        save_spec(spec, spec_path)
        print(f"\nwritten: {spec_path}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
