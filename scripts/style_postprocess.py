#!/usr/bin/env python3
"""把生成图处理成运行时可直接用的素材帧（白底键出 + 412x344 画布 + WebP）。

生成模型不会给 alpha（Flux 出白底），所以「验收」前必须先过这一步；否则
style_check 的 alpha 分项永远不过，而人工抠图又容易把描边抠花。

用法：
    python scripts/style_postprocess.py --source .build/style-lock/gen/f_x.png --out .build/style-lock/out/f_x.webp

参数默认值与原 normalise.py 保持一致（TARGET_HEIGHT 266 / BASELINE 329 / 居中 219）。
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
from PIL import Image

CANVAS = (412, 344)
TARGET_HEIGHT = 266
BASELINE_Y = 329
CENTER_X = 219
WEBP_QUALITY = 68


def key_white(image: Image.Image) -> Image.Image:
    """把近白背景转成 alpha；暗色像素（头发/描边）保持不透明。

    生成模型经常在脚下画一圈淡阴影（灰/粉、低饱和、偏亮）。它会被键白保留成半透明
    灰块，叠在桌面上显脏。这里按“底部 12% 高度带 + 亮 + 低饱和”清掉，鞋子和裙摆
    是深色/高饱和，不会被误伤。
    """
    array = np.array(image.convert("RGBA")).astype(np.float32)
    rgb = array[:, :, :3]
    peak = rgb.min(axis=2)
    alpha = np.clip((246.0 - peak) / 18.0, 0.0, 1.0) * 255.0
    dark = rgb.max(axis=2) < 200
    alpha[dark] = 255.0

    rows = np.where(alpha.max(axis=1) > 10)[0]
    if rows.size:
        top, bottom = int(rows.min()), int(rows.max())
        band_start = bottom - max(1, int(round((bottom - top + 1) * 0.12)))
        band = slice(band_start, bottom + 1)
        value = rgb[band].max(axis=2) / 255.0
        saturation = (rgb[band].max(axis=2) - rgb[band].min(axis=2)) / 255.0
        shadow = (value > 0.70) & (saturation < 0.13)
        alpha[band][shadow] = 0.0

    array[:, :, 3] = alpha
    return Image.fromarray(array.astype(np.uint8), mode="RGBA")


def place(image: Image.Image, size: tuple[int, int] = CANVAS) -> Image.Image:
    keyed = key_white(image)
    bbox = keyed.getbbox()
    if bbox is None:
        raise SystemExit("empty frame after keying")
    trimmed = keyed.crop(bbox)
    scale = TARGET_HEIGHT / trimmed.height
    resized = trimmed.resize((max(1, round(trimmed.width * scale)), TARGET_HEIGHT), Image.LANCZOS)
    canvas = Image.new("RGBA", size, (0, 0, 0, 0))
    canvas.alpha_composite(resized, (CENTER_X - resized.width // 2, BASELINE_Y - resized.height))
    return canvas


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", nargs="+", required=True)
    parser.add_argument("--out", required=True, help="输出目录")
    parser.add_argument("--png", action="store_true", help="输出 PNG 而不是 WebP")
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    sources: list[Path] = []
    for pattern in args.source:
        matches = sorted(Path().glob(pattern)) if any(ch in pattern for ch in "*?[") else [Path(pattern)]
        if not matches:
            print(f"no match: {pattern}", file=sys.stderr)
        sources.extend(matches)
    for path in sources:
        canvas = place(Image.open(path))
        suffix = ".png" if args.png else ".webp"
        target = out_dir / f"{path.stem}{suffix}"
        if args.png:
            canvas.save(target)
        else:
            canvas.save(target, format="WEBP", quality=WEBP_QUALITY, method=6)
        print(target)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
