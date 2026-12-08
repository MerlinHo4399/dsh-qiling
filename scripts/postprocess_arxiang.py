#!/usr/bin/env python3
"""阿响素材后处理：白底键出 + 412x344 画布 + 电磁光环 + 绿眼环 (+ 可选鬓发绿珠)。

生成阶段负责“像不像”（白发、发梢墨黑、呆毛、黑裙），这一层负责“是不是它”：
光环、绿眼环、绿珠都是按几何规则绘制的，逐帧一致，不依赖模型抽卡。

光环用 V2「呆毛穿环」几何：环画在头后，呆毛从环前穿过。
  idle   ：#96948E 极淡灰细环（静止时几乎不可见）
  active ：#7CE38B 虚线 + 3 节点（thinking / working / waiting 时亮起）

用法：
    python scripts/postprocess_arxiang.py --source .build/arxiang/anchor3/ah_6206_00001_.png \\
        --out .build/arxiang/final --state both --halo-scale 0.82
"""
from __future__ import annotations

import argparse
import math
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from style_postprocess import place

INK = (27, 26, 23, 255)        # #1B1A17
GREEN = (124, 227, 139, 255)   # #7CE38B
GREY = (150, 148, 142, 255)    # #96948E
HALO_SCALE = 0.82
HALO_FLATNESS = 0.42
MIN_EYE_PIXELS = 24


def silhouette(image: Image.Image) -> np.ndarray:
    return np.asarray(image.getchannel("A")) > 8


def geometry(sil: np.ndarray) -> tuple[int, int, float, float]:
    """返回 (top, bottom, cx, half_head_width)。头部按画布上方 22% 带估算。"""
    ys, xs = np.where(sil)
    top, bottom = int(ys.min()), int(ys.max())
    char_h = bottom - top + 1
    band = sil[top:top + max(2, int(char_h * 0.22))]
    bys, bxs = np.where(band)
    return top, bottom, float(bxs.mean()), float((bxs.max() - bxs.min()) / 2)


def largest_blob(mask: np.ndarray) -> np.ndarray:
    """取最大连通块（4 邻域），不依赖 scipy。"""
    seen = np.zeros_like(mask, dtype=bool)
    best: list[tuple[int, int]] = []
    h, w = mask.shape
    for y0, x0 in zip(*np.where(mask)):
        if seen[y0, x0]:
            continue
        q = deque([(y0, x0)])
        seen[y0, x0] = True
        blob = []
        while q:
            y, x = q.popleft()
            blob.append((y, x))
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                ny, nx = y + dy, x + dx
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    q.append((ny, nx))
        if len(blob) > len(best):
            best = blob
    out = np.zeros_like(mask, dtype=bool)
    for y, x in best:
        out[y, x] = True
    return out


def eye_rings(image: Image.Image, sil: np.ndarray) -> Image.Image:
    """在检测到的绿色虹膜上叠同心圆环 + 墨色瞳点。"""
    top, bottom, cx, half = geometry(sil)
    char_h = bottom - top + 1
    y0 = top + int(char_h * 0.22)
    y1 = top + int(char_h * 0.52)
    x0 = max(0, int(cx - half * 0.75))
    x1 = min(image.width, int(cx + half * 0.75))

    hsv = np.asarray(image.convert("HSV")).astype(np.int16)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    green = (h > 60) & (h < 140) & (s > 60) & (v > 70)
    roi = np.zeros_like(green)
    roi[y0:y1, x0:x1] = green[y0:y1, x0:x1]

    layer = Image.new("RGBA", image.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for side in (0, 1):
        half_mask = roi.copy()
        if side == 0:
            half_mask[:, int(cx):] = False
        else:
            half_mask[:, :int(cx)] = False
        if half_mask.sum() < MIN_EYE_PIXELS:
            continue
        blob = largest_blob(half_mask)
        ys, xs = np.where(blob)
        if len(xs) < MIN_EYE_PIXELS:
            continue
        ex, ey = float(xs.mean()), float(ys.mean())
        r = max(2.5, min(float(xs.max() - xs.min() + 1), float(ys.max() - ys.min() + 1)) / 2.0)
        d.ellipse((ex - r * 0.82, ey - r * 0.82, ex + r * 0.82, ey + r * 0.82),
                  outline=GREEN, width=max(1, round(r * 0.22)))
        d.ellipse((ex - r * 0.45, ey - r * 0.45, ex + r * 0.45, ey + r * 0.45),
                  outline=GREEN, width=max(1, round(r * 0.14)))
        pr = max(1.0, r * 0.20)
        d.ellipse((ex - pr, ey - pr, ex + pr, ey + pr), fill=INK)
    return layer


def beads_layer(image: Image.Image, sil: np.ndarray) -> Image.Image:
    """两缕及胸鬓发末端各一颗绿珠：取两侧鬓发带里最低的头发像素作为珠位。"""
    top, bottom, cx, half = geometry(sil)
    char_h = bottom - top + 1
    layer = Image.new("RGBA", image.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    y_lo, y_hi = top + int(char_h * 0.30), top + int(char_h * 0.80)
    for side in (-1, 1):
        x_lo = int(cx + side * half * 0.10)
        x_hi = int(cx + side * half * 0.75)
        x0, x1 = min(x_lo, x_hi), max(x_lo, x_hi)
        band = sil[y_lo:y_hi, x0:x1]
        if not band.any():
            continue
        rows = np.where(band.any(axis=1))[0]
        y = y_lo + int(rows.max())
        cols = np.where(band[rows.max()])[0]
        x = x0 + int(cols.mean())
        d.ellipse((x - 3, y - 3, x + 3, y + 3), fill=GREEN, outline=INK, width=1)
    return layer


def compose(canvas: Image.Image, state: str, beads: bool, halo_scale: float) -> Image.Image:
    sil = silhouette(canvas)
    top, bottom, cx, half = geometry(sil)
    char_h = bottom - top + 1
    rx = half * halo_scale
    ry = rx * HALO_FLATNESS
    cy = top + char_h * 0.015

    out = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    out.alpha_composite(ring_layer(canvas.size, cx, cy, rx, ry, state))   # behind head
    out.alpha_composite(canvas)
    out.alpha_composite(eye_rings(canvas, sil))
    if beads:
        out.alpha_composite(beads_layer(canvas, sil))
    return out


def ring_layer(size, cx, cy, rx, ry, style: str) -> Image.Image:
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    box = (cx - rx, cy - ry, cx + rx, cy + ry)
    if style == "idle":
        d.ellipse(box, outline=GREY, width=1)
        return layer
    d.ellipse(box, outline=GREEN, width=2)
    for k in range(3):
        a = math.radians(-90 + k * 120)
        x, y = cx + rx * math.cos(a), cy + ry * math.sin(a)
        d.ellipse((x - 3, y - 3, x + 3, y + 3), fill=GREEN, outline=INK, width=1)
    return layer


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", nargs="+", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--state", choices=("idle", "active", "both"), default="both")
    parser.add_argument("--beads", action="store_true")
    parser.add_argument("--halo-scale", type=float, default=HALO_SCALE)
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    sources: list[Path] = []
    for pattern in args.source:
        matches = sorted(Path().glob(pattern)) if any(c in pattern for c in "*?[") else [Path(pattern)]
        sources.extend(matches)
    if not sources:
        print("no source matched")
        return 1

    states = ("idle", "active") if args.state == "both" else (args.state,)
    for path in sources:
        canvas = place(Image.open(path))
        for state in states:
            frame = compose(canvas, state, args.beads, args.halo_scale)
            target = out_dir / f"{path.stem}_{state}.png"
            frame.save(target)
            print(target)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
