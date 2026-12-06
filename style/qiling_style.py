#!/usr/bin/env python3
"""器灵（dsh-qiling）风格锁 —— 核心库。

设计来源（三份 skill 的取舍）：

* ``LunarXuan/image-prompt-reverse``：从参考图取 3—5 个视觉锚点，用可见特征
  解释抽象词；结果不达标时只改「最影响结果的一两处」，保留已奏效的句子。
* ``liangdabiao/image-prompt-studio``：把风格写成结构化 JSON（字段固定、可 diff），
  系列作品靠同一份 JSON 保持一致，而不是靠每次重写形容词。
* ``smixs/visual-skills``：身份锁定句式 + de-slop 纪律 —— 禁用 booster 词
  （4K/masterpiece/ultra-detailed…），同一处偏差要在「描述位」和「约束位」各写一遍，
  一次只改一个变量；结果不达标记为「变量欠定义」而不是「运气不好」。

本模块只做三件事，不碰 UI / 动画：

1. ``extract_metrics``：从素材帧量出可比较的画风指标（线稿、平涂、调色板、剪影）；
2. ``score``：把候选图与规格比对，给出分项判定与总分；
3. ``build_prompt`` / ``lint_prompt``：把规格变成生成用的提示词，并检查提示词卫生。
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

SCHEMA = "qiling-style/1"

# 参考帧统一缩放到这个高度再量指标，抵消分辨率差异（线宽、梯度都对分辨率敏感）。
NORMALIZED_BBOX_HEIGHT = 260

# 分项权重（合计 100）。线稿/平涂/调色板是「画风不一致」的三大来源，占 75 分。
WEIGHTS = {
    "outline": 22,
    "flat": 20,
    "palette": 20,
    "color": 13,
    "alpha": 10,
    "geometry": 15,
}

BOOSTER_WORDS = (
    "4k, 8k, ultra-detailed, hyper-detailed, ultra-realistic, photorealistic render, "
    "masterpiece, best quality, sharp focus, crisp, intricate detail, flawless, stunning, perfect"
).split(", ")

# 生成端必须避免的描述词：它们会把模型推向厚涂/柔光（walk-demo 画风漂移的主因）。
DRIFT_WORDS = (
    "thick soft shading, soft shading, painterly, thick painting, glow, glowing, bloom, "
    "gradient shading, airbrushed, volumetric lighting, rim light, cinematic lighting"
).split(", ")


# --------------------------------------------------------------------------- 基础工具


def _to_lab(rgb: np.ndarray) -> np.ndarray:
    """sRGB(0-255) -> CIE Lab，用于调色板距离（ΔE76）。"""
    rgb = rgb.astype(np.float64) / 255.0
    linear = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    matrix = np.array(
        [
            [0.4124564, 0.3575761, 0.1804375],
            [0.2126729, 0.7151522, 0.0721750],
            [0.0193339, 0.1191920, 0.9503041],
        ]
    )
    xyz = linear @ matrix.T
    white = np.array([0.95047, 1.0, 1.08883])
    t = xyz / white
    delta = 6.0 / 29.0
    f = np.where(t > delta**3, np.cbrt(t), t / (3 * delta**2) + 4.0 / 29.0)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def _box_mean(values: np.ndarray, radius: int) -> np.ndarray:
    """积分图实现的均值滤波（边界按裁剪后的有效区域处理）。"""
    pad = np.pad(values, radius, mode="edge")
    integral = pad.cumsum(0).cumsum(1)
    integral = np.pad(integral, ((1, 0), (1, 0)), mode="constant")
    size = 2 * radius + 1
    h, w = values.shape
    y0 = np.arange(h)
    x0 = np.arange(w)
    total = (
        integral[np.ix_(y0 + size, x0 + size)]
        - integral[np.ix_(y0, x0 + size)]
        - integral[np.ix_(y0 + size, x0)]
        + integral[np.ix_(y0, x0)]
    )
    return total / (size * size)


def _box_std(values: np.ndarray, radius: int) -> np.ndarray:
    mean = _box_mean(values, radius)
    mean_sq = _box_mean(values * values, radius)
    return np.sqrt(np.maximum(mean_sq - mean * mean, 0.0))


def _sobel(luma: np.ndarray) -> np.ndarray:
    a = luma
    gx = (a[:-2, 2:] + 2 * a[1:-1, 2:] + a[2:, 2:]) - (a[:-2, :-2] + 2 * a[1:-1, :-2] + a[2:, :-2])
    gy = (a[2:, :-2] + 2 * a[2:, 1:-1] + a[2:, 2:]) - (a[:-2, :-2] + 2 * a[:-2, 1:-1] + a[:-2, 2:])
    return np.hypot(gx, gy) / 8.0


def load_rgba(path: str | Path) -> Image.Image:
    image = Image.open(path)
    if image.mode == "P":
        image = image.convert("RGBA")
    elif image.mode not in ("RGBA", "RGB"):
        image = image.convert("RGBA")
    if image.mode == "RGB":
        image = image.convert("RGBA")
    return image


def _alpha_bbox(alpha: np.ndarray) -> tuple[int, int, int, int] | None:
    rows = np.where(alpha.any(axis=1))[0]
    cols = np.where(alpha.any(axis=0))[0]
    if rows.size == 0 or cols.size == 0:
        return None
    return int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1


def foreground_mask(rgb: np.ndarray, alpha: np.ndarray, has_alpha: bool) -> np.ndarray:
    """取前景 mask。

    有 alpha 就用 alpha；没有 alpha（生成模型常见的白底图）就用「与四边背景色
    的距离」推断，这样白底候选图仍能被打分——只是 ``alpha`` 分项会判不合格。
    """
    if has_alpha:
        return alpha > 0.5
    border = np.concatenate(
        [rgb[:2].reshape(-1, 3), rgb[-2:].reshape(-1, 3), rgb[:, :2].reshape(-1, 3), rgb[:, -2:].reshape(-1, 3)]
    )
    background = np.median(border, axis=0)
    distance = np.sqrt(((rgb - background) ** 2).sum(axis=2))
    return distance > 18.0


def normalize(image: Image.Image, target_bbox_height: int = NORMALIZED_BBOX_HEIGHT) -> Image.Image:
    """按不透明剪影高度缩放，使不同分辨率的候选图可比；返回裁到 bbox 的图。"""
    rgba = np.asarray(image).astype(np.float64)
    rgb, alpha = rgba[..., :3], rgba[..., 3] / 255.0
    has_alpha = bool(alpha.min() < 0.98 and alpha.max() > 0.02)
    mask = foreground_mask(rgb, alpha, has_alpha)
    box = _alpha_bbox(mask)
    if box is None:
        return image
    left, top, right, bottom = box
    crop = image.crop((left, top, right, bottom))
    height = bottom - top
    if height <= 0:
        return crop
    scale = target_bbox_height / float(height)
    size = (max(1, int(round(crop.width * scale))), target_bbox_height)
    return crop.resize(size, Image.LANCZOS)


# --------------------------------------------------------------------------- 指标


def _kmeans(samples: np.ndarray, k: int, iterations: int = 18) -> tuple[np.ndarray, np.ndarray]:
    order = np.linspace(0, len(samples) - 1, k).astype(int)
    centers = samples[order].copy()
    counts = np.zeros(k)
    for _ in range(iterations):
        distances = ((samples[:, None, :] - centers[None, :, :]) ** 2).sum(axis=2)
        labels = distances.argmin(axis=1)
        counts = np.bincount(labels, minlength=k).astype(np.float64)
        for index in range(k):
            members = samples[labels == index]
            if len(members):
                centers[index] = members.mean(axis=0)
    return centers, counts / max(1, counts.sum())


def extract_metrics(path: str | Path) -> dict:
    """量一张图（RGBA，透明底）的画风指标。"""
    image = normalize(load_rgba(path))
    rgba = np.asarray(image).astype(np.float64)
    rgb = rgba[..., :3]
    alpha = rgba[..., 3] / 255.0
    has_alpha = bool(alpha.min() < 0.98 and alpha.max() > 0.02)
    mask = foreground_mask(rgb, alpha, has_alpha)

    if not mask.any():
        raise ValueError(f"no opaque pixels in {path}")

    box = _alpha_bbox(mask)
    left, top, right, bottom = box
    bbox_w, bbox_h = right - left, bottom - top
    area = mask.sum()
    fill_ratio = float(area) / float(bbox_w * bbox_h)

    luma = rgb @ np.array([0.299, 0.587, 0.114])
    luma = np.where(mask, luma, 0.0)

    # 内区（离不透明边界 >= 3px）：排除描边，只量「上色方式」。
    eroded = Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(5))
    interior = np.asarray(eroded) > 127
    if interior.sum() < 64:
        interior = mask

    flat_fraction = float((_box_std(luma, 2)[interior] < 3.0).mean())
    gradient = _sobel(np.where(interior, luma, np.nan))
    gradient = gradient[np.isfinite(gradient)]
    edge_density = float((gradient > 40.0).mean()) if gradient.size else 0.0
    mean_gradient = float(np.mean(np.abs(gradient))) if gradient.size else 0.0

    # 描边：从 alpha 边界向内 3px 环带。环带里「明显比内区暗」的像素占比，
    # 比平均亮度更能扛住白色蕾丝/浅色裙摆贴边的情况。
    band_inner = Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(7))
    ring = mask & ~(np.asarray(band_inner) > 127)
    interior_median = float(np.median(luma[interior]))
    ring_luma = float(luma[ring].mean()) if ring.any() else interior_median
    outline_ratio = ring_luma / interior_median if interior_median > 1 else 1.0
    dark_band_fraction = float((luma[ring] < interior_median * 0.55).mean()) if ring.any() else 0.0

    # 调色板：取不透明像素做 k-means，记录色值与占比。
    pixels = rgb[mask]
    if len(pixels) > 12000:
        step = int(math.ceil(len(pixels) / 12000))
        pixels = pixels[::step]
    centers, shares = _kmeans(pixels, 10)
    order = np.argsort(-shares)
    palette = [
        {"hex": "#%02X%02X%02X" % tuple(int(round(c)) for c in centers[i]), "share": round(float(shares[i]), 4)}
        for i in order
        if shares[i] > 0.008
    ]

    # 剪影：10 个高度带的宽度 + 头身比代理（最宽带的位置）。
    bands = []
    for index in range(10):
        y0 = top + int(round(index * bbox_h / 10))
        y1 = top + int(round((index + 1) * bbox_h / 10))
        band = mask[y0:y1]
        width = 0
        if band.any():
            cols = np.where(band.any(axis=0))[0]
            width = int(cols[-1] - cols[0] + 1)
        bands.append(round(width / float(bbox_w), 3))
    width_profile = bands
    widest_band = int(np.argmax(bands))

    saturation = float((rgb[mask].max(axis=1) - rgb[mask].min(axis=1)).mean() / 255.0)

    return {
        "size": [int(image.width), int(image.height)],
        "alpha": {
            "has_alpha": has_alpha,
            "transparent_fraction": round(float(1.0 - mask.mean()), 4),
        },
        "outline": {
            "ring_luma_ratio": round(outline_ratio, 4),
            "dark_band_fraction": round(dark_band_fraction, 4),
            "mean_gradient": round(mean_gradient, 3),
            "edge_density": round(edge_density, 4),
        },
        "flat": {
            "flat_fraction": round(flat_fraction, 4),
            "tone_levels": int(len(palette)),
        },
        "palette": palette,
        "geometry": {
            "bbox_aspect": round(bbox_w / float(bbox_h), 4),
            "fill_ratio": round(fill_ratio, 4),
            "width_profile": width_profile,
            "widest_band": widest_band,
        },
        "color": {
            "saturation": round(saturation, 4),
            "value": round(float(luma[mask].mean() / 255.0), 4),
        },
    }


# --------------------------------------------------------------------------- 规格


def default_spec() -> dict:
    return {
        "schema": SCHEMA,
        "name": "器灵 · 画风锁",
        "version": "0.1.0",
        "anchors": {},
        "metrics": {},
        "thresholds": {
            "outline_dark_band": [0.45, 1.0],
            "outline_ring_ratio": [0.55, 0.99],
            "flat_fraction": [0.12, 1.0],
            "edge_density": [0.0, 0.9],
            "palette_delta": 10.0,
            "transparent_fraction": [0.4, 1.0],
            "width_profile_l1": 0.9,
            "bbox_aspect_range": [0.6, 1.5],
            "saturation_range": [0.13, 0.22],
            "value_range": [0.37, 0.55],
        },
        "prompt": {"positive_core": "", "constraints": [], "negative": []},
    }


def load_spec(path: str | Path) -> dict:
    spec = json.loads(Path(path).read_text(encoding="utf-8"))
    if spec.get("schema") != SCHEMA:
        raise ValueError(f"unsupported spec schema: {spec.get('schema')!r}")
    return spec


def save_spec(spec: dict, path: str | Path) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _hex_to_rgb(hex_: str) -> np.ndarray:
    return np.array([int(hex_[i : i + 2], 16) for i in (1, 3, 5)], dtype=np.float64)


def merge_palette(entries: list[tuple[str, float]], tolerance: float = 10.0, limit: int = 12) -> list[dict]:
    """把 ΔE 相近的颜色合并（参考帧之间的同类色不该各占一行）。"""
    clusters: list[dict] = []
    for hex_, share in entries:
        rgb = _hex_to_rgb(hex_)
        lab = _to_lab(rgb)
        for cluster in clusters:
            if float(np.linalg.norm(cluster["lab"] - lab)) < tolerance:
                cluster["weight"] += share
                cluster["rgb"] = (cluster["rgb"] * (cluster["weight"] - share) + rgb * share) / cluster["weight"]
                cluster["lab"] = _to_lab(cluster["rgb"])
                break
        else:
            clusters.append({"lab": lab, "rgb": rgb, "weight": float(share)})
    total = sum(cluster["weight"] for cluster in clusters) or 1.0
    clusters.sort(key=lambda cluster: -cluster["weight"])
    return [
        {
            "hex": "#%02X%02X%02X" % tuple(int(round(c)) for c in cluster["rgb"]),
            "share": round(cluster["weight"] / total, 4),
        }
        for cluster in clusters[:limit]
    ]


def summarize_reference(metrics_list: list[dict]) -> dict:
    """把多张参考帧的指标压成区间（p5/p50/p95）。"""
    def pick(getter):
        values = [getter(m) for m in metrics_list]
        return [round(float(np.percentile(values, 5)), 4), round(float(np.percentile(values, 50)), 4), round(float(np.percentile(values, 95)), 4)]

    entries = [(entry["hex"], float(entry["share"])) for metrics in metrics_list for entry in metrics["palette"]]
    palette = merge_palette(entries)

    profiles = np.array([m["geometry"]["width_profile"] for m in metrics_list])
    profile = np.median(profiles, axis=0)
    spread = np.abs(profiles - profile).mean(axis=1)
    profile_spread = float(np.percentile(spread, 95))

    return {
        "frames": len(metrics_list),
        "alpha": {"transparent_fraction": pick(lambda m: m["alpha"]["transparent_fraction"])},
        "outline": {
            "ring_luma_ratio": pick(lambda m: m["outline"]["ring_luma_ratio"]),
            "dark_band_fraction": pick(lambda m: m["outline"]["dark_band_fraction"]),
            "mean_gradient": pick(lambda m: m["outline"]["mean_gradient"]),
            "edge_density": pick(lambda m: m["outline"]["edge_density"]),
        },
        "flat": {"flat_fraction": pick(lambda m: m["flat"]["flat_fraction"])},
        "geometry": {
            "bbox_aspect": pick(lambda m: m["geometry"]["bbox_aspect"]),
            "fill_ratio": pick(lambda m: m["geometry"]["fill_ratio"]),
            "width_profile": [round(float(v), 3) for v in profile],
            "profile_spread_p95": round(profile_spread, 4),
            "widest_band": pick(lambda m: float(m["geometry"]["widest_band"])),
        },
        "color": {
            "saturation": pick(lambda m: m["color"]["saturation"]),
            "value": pick(lambda m: m["color"]["value"]),
        },
        "palette": palette,
    }


def retune_thresholds(spec: dict) -> dict:
    """按参考帧分布自动定阈值：参考帧自身必须通过，且留出合理余量。"""
    reference = spec["metrics"]
    thresholds = spec["thresholds"]

    dark_low = reference["outline"]["dark_band_fraction"][0]
    thresholds["outline_dark_band"] = [round(max(0.0, dark_low * 0.80), 4), 1.0]
    thresholds["outline_ring_ratio"] = [
        round(reference["outline"]["ring_luma_ratio"][0] * 0.90, 4),
        round(min(0.99, reference["outline"]["ring_luma_ratio"][2] * 1.10), 4),
    ]
    thresholds["flat_fraction"] = [round(max(0.0, reference["flat"]["flat_fraction"][0] * 0.88), 4), 1.0]
    thresholds["edge_density"] = [0.0, round(min(1.0, reference["outline"]["edge_density"][2] * 1.35 + 0.05), 4)]
    thresholds["transparent_fraction"] = [round(max(0.0, reference["alpha"]["transparent_fraction"][0] * 0.80), 4), 1.0]

    saturation = reference["color"]["saturation"]
    value = reference["color"]["value"]
    thresholds["saturation_range"] = [round(saturation[0] * 0.85, 4), round(saturation[2] * 1.20, 4)]
    thresholds["value_range"] = [round(value[0] * 0.89, 4), round(value[2] * 1.16, 4)]

    aspect_low, aspect_high = reference["geometry"]["bbox_aspect"][0], reference["geometry"]["bbox_aspect"][2]
    thresholds["bbox_aspect_range"] = [round(aspect_low * 0.85, 4), round(aspect_high * 1.15, 4)]
    thresholds["width_profile_l1"] = round(max(0.18, reference["geometry"]["profile_spread_p95"] * 1.6), 4)
    return spec


# --------------------------------------------------------------------------- 打分


def _palette_delta(candidate: list[dict], reference: list[dict]) -> float:
    """候选调色板每个颜色到参考调色板的最近距离，按候选占比加权。"""
    if not candidate or not reference:
        return 99.0
    cand_rgb = np.array([[int(entry["hex"][i : i + 2], 16) for i in (1, 3, 5)] for entry in candidate], dtype=np.float64)
    ref_rgb = np.array([[int(entry["hex"][i : i + 2], 16) for i in (1, 3, 5)] for entry in reference], dtype=np.float64)
    cand_lab = _to_lab(cand_rgb)
    ref_lab = _to_lab(ref_rgb)
    distance = np.sqrt(((cand_lab[:, None, :] - ref_lab[None, :, :]) ** 2).sum(axis=2)).min(axis=1)
    shares = np.array([float(entry["share"]) for entry in candidate], dtype=np.float64)
    shares = shares / max(1e-9, shares.sum())
    return float((distance * shares).sum())


def score(metrics: dict, spec: dict) -> dict:
    """按规格给候选图打分。返回分项结果、总分与判定。"""
    thresholds = spec["thresholds"]
    reference = spec["metrics"]
    checks: dict[str, dict] = {}

    dark_band = metrics["outline"]["dark_band_fraction"]
    dark_low = thresholds["outline_dark_band"][0]
    ratio_low, ratio_high = thresholds["outline_ring_ratio"]
    checks["outline"] = {
        "value": {"dark_band_fraction": dark_band, "ring_luma_ratio": metrics["outline"]["ring_luma_ratio"]},
        "range": {"dark_band_fraction": [dark_low, 1.0], "ring_luma_ratio": [ratio_low, ratio_high]},
        "ok": bool(dark_band >= dark_low),
        "note": "描边：剪影内缘「比内区暗 45%」的像素占比；过低=没线稿，过高/比值异常=描边过粗",
    }

    flat = metrics["flat"]["flat_fraction"]
    low_flat = thresholds["flat_fraction"][0]
    checks["flat"] = {
        "value": flat,
        "range": [low_flat, 1.0],
        "ok": flat >= low_flat,
        "note": f"平涂度（5x5 窗口方差<2 的占比，参考中位 {reference['flat']['flat_fraction'][1]}）",
    }

    delta = _palette_delta(metrics["palette"], reference["palette"])
    limit = float(thresholds["palette_delta"])
    checks["palette"] = {
        "value": round(delta, 2),
        "range": [0.0, limit],
        "ok": delta <= limit,
        "note": "调色板 ΔE76（候选主色到参考主色的加权最近距离）",
    }

    saturation = metrics["color"]["saturation"]
    value = metrics["color"]["value"]
    sat_range = thresholds["saturation_range"]
    val_range = thresholds["value_range"]
    checks["color"] = {
        "value": {"saturation": saturation, "value": value},
        "range": {"saturation": sat_range, "value": val_range},
        "ok": bool(sat_range[0] <= saturation <= sat_range[1] and val_range[0] <= value <= val_range[1]),
        "note": "色调：平均饱和度与明度。偏低=发灰/被柔光洗过，偏高=过艳",
    }

    transparent = metrics["alpha"]["transparent_fraction"]
    low_alpha = thresholds["transparent_fraction"][0]
    has_alpha = metrics["alpha"]["has_alpha"]
    checks["alpha"] = {
        "value": transparent,
        "range": [low_alpha, 1.0],
        "ok": transparent >= low_alpha and has_alpha,
        "note": "透明底占比；无 alpha 或满底说明背景没抠",
    }

    aspect = metrics["geometry"]["bbox_aspect"]
    aspect_low, aspect_high = thresholds["bbox_aspect_range"]
    aspect_ok = aspect_low <= aspect <= aspect_high
    profile = np.array(metrics["geometry"]["width_profile"])
    ref_profile = np.array(reference["geometry"]["width_profile"])
    profile_l1 = float(np.abs(profile - ref_profile).mean())
    profile_ok = profile_l1 <= float(thresholds["width_profile_l1"])
    checks["geometry"] = {
        "value": {"bbox_aspect": aspect, "profile_l1": round(profile_l1, 4)},
        "range": {"bbox_aspect": [aspect_low, aspect_high], "profile_l1": [0.0, float(thresholds["width_profile_l1"])]},
        "ok": bool(aspect_ok and profile_ok),
        "note": "剪影：外接框宽高比 + 10 段宽度剖面（抓头身比/体型漂移）",
    }

    total = 0.0
    for key, weight in WEIGHTS.items():
        if checks[key]["ok"]:
            total += weight
    verdict = "pass" if total >= 85 else ("marginal" if total >= 60 else "fail")
    # 没有 alpha 就永远不算通过：白底图进不了插件素材库。
    if not has_alpha and verdict == "pass":
        verdict = "marginal"
    return {
        "total": round(total, 1),
        "verdict": verdict,
        "checks": checks,
    }


# --------------------------------------------------------------------------- 提示词


def lint_prompt(text: str) -> dict:
    """提示词卫生检查：booster 词、厚涂/柔光词、缺失的硬约束。"""
    lowered = text.lower()
    boosters = [word for word in BOOSTER_WORDS if word in lowered]
    drift = [word for word in DRIFT_WORDS if word in lowered]
    required = ["cel", "outline", "flat", "transparent"]
    missing = [word for word in required if word not in lowered]
    return {
        "ok": not boosters and not drift and not missing,
        "boosters": boosters,
        "drift_words": drift,
        "missing_constraints": missing,
    }


def build_prompt(spec: dict, action: str, model: str = "flux", reference: str | None = None, extra: str = "") -> dict:
    """用规格 + 动作描述拼出生成提示词（text 与 json 两种形态）。"""
    anchors = spec.get("anchors", {})
    character = anchors.get("character", "")
    render = spec.get("prompt", {}).get("positive_core", "")
    constraints = list(spec.get("prompt", {}).get("constraints", []))
    negative = list(spec.get("prompt", {}).get("negative", []))

    lock = ""
    if reference:
        lock = f"Keep the character, palette and rendering identical to Image 1 ({reference}). "
    elif anchors.get("lock_phrase"):
        lock = anchors["lock_phrase"] + " "

    slots = anchors.get("slots", {})
    action_slot = slots.get(action, {})
    action_text = action_slot.get("text") or action
    action_constraints = list(action_slot.get("constraints", []))

    body = " ".join(
        part.strip()
        for part in (
            lock,
            character.strip().rstrip(",") + "," if character else "",
            action_text.strip().rstrip(",") + "," if action_text else "",
            render,
            " ".join(constraints + action_constraints),
            extra,
        )
        if part and part.strip()
    )

    positive = " ".join(body.split())
    result = {
        "model": model,
        "action": action,
        "positive": positive,
        "negative": ", ".join(negative),
        "lint": lint_prompt(positive),
    }
    if model in ("nano-banana", "gpt-image", "json"):
        result["json"] = {
            "style": anchors.get("style_mode", ""),
            "mood": anchors.get("mood", ""),
            "character": character,
            "outfit": {"main": anchors.get("outfit", ""), "detail": anchors.get("outfit_detail", ""), "accessory": anchors.get("accessory", "")},
            "action": {
                "pose": action_text,
                "emotion": action_slot.get("emotion", ""),
                "camera": action_slot.get("camera", "eye level"),
            },
            "materials": anchors.get("material", []),
            "colour": anchors.get("color", {}),
            "constraints": constraints + action_constraints,
            "negative": negative,
        }
    return result
