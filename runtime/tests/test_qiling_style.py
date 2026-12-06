"""器灵画风锁（style/）的单元测试。

运行：node scripts/run-python.mjs -m unittest discover -s runtime/tests -t .
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from style.qiling_style import (  # noqa: E402
    build_prompt,
    default_spec,
    extract_metrics,
    lint_prompt,
    load_spec,
    merge_palette,
    normalize,
    save_spec,
    score,
)


def cel_sprite(size: int = 200) -> Image.Image:
    """合成一张「赛璐璐 + 深色描边 + 平涂高光」的透明底图。"""
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.ellipse([40, 40, size - 40, size - 40], fill=(75, 91, 142, 255), outline=(27, 27, 45, 255), width=3)
    draw.ellipse([70, 60, 100, 90], fill=(227, 216, 218, 255))
    draw.rectangle([80, 120, 120, 150], fill=(50, 52, 79, 255))
    return image


def white_bg_sprite() -> Image.Image:
    """同一张图放到不透明白底上（模拟 Flux 直出）。"""
    canvas = Image.new("RGB", (240, 240), (255, 255, 255))
    sprite = cel_sprite()
    canvas.paste(sprite, (20, 20), sprite)
    return canvas


class TempImages(unittest.TestCase):
    def setUp(self) -> None:
        self._dir = tempfile.TemporaryDirectory()
        self.dir = Path(self._dir.name)

    def tearDown(self) -> None:
        self._dir.cleanup()

    def save(self, image: Image.Image, name: str) -> Path:
        path = self.dir / name
        image.save(path)
        return path


class ExtractMetricsTest(TempImages):
    def test_cel_sprite_reports_outline_and_flatness(self) -> None:
        metrics = extract_metrics(self.save(cel_sprite(), "cel.png"))
        self.assertTrue(metrics["alpha"]["has_alpha"])
        self.assertGreater(metrics["alpha"]["transparent_fraction"], 0.15)
        self.assertGreater(metrics["outline"]["dark_band_fraction"], 0.2)
        self.assertGreater(metrics["flat"]["flat_fraction"], 0.3)
        self.assertAlmostEqual(metrics["geometry"]["bbox_aspect"], 1.0, delta=0.15)

    def test_white_background_is_detected_but_still_measurable(self) -> None:
        metrics = extract_metrics(self.save(white_bg_sprite(), "white.png"))
        self.assertFalse(metrics["alpha"]["has_alpha"])
        self.assertGreater(metrics["alpha"]["transparent_fraction"], 0.2)
        self.assertTrue(metrics["palette"])

    def test_normalize_scales_to_fixed_bbox_height(self) -> None:
        big = cel_sprite(400)
        normalized = normalize(big, target_bbox_height=120)
        self.assertEqual(normalized.height, 120)


class PaletteTest(unittest.TestCase):
    def test_near_duplicate_colours_merge(self) -> None:
        merged = merge_palette([("#4B5B8E", 0.5), ("#4C5C8F", 0.5), ("#E3D8DA", 0.2)])
        self.assertEqual(len(merged), 2)
        self.assertGreater(merged[0]["share"], 0.6)

    def test_distance_colours_stay_separate(self) -> None:
        merged = merge_palette([("#4B5B8E", 0.5), ("#E3D8DA", 0.5)])
        self.assertEqual(len(merged), 2)


class ScoreTest(TempImages):
    def test_reference_frame_passes_its_own_rubric(self) -> None:
        assets = ROOT / "assets" / "pet" / "idle" / "idle_001.webp"
        if not assets.exists():  # pragma: no cover - 素材缺失时跳过
            self.skipTest("asset frame not available")
        spec = default_spec()
        spec["metrics"] = {
            "alpha": {"transparent_fraction": [0.3, 0.33, 0.55]},
            "outline": {
                "ring_luma_ratio": [0.92, 0.96, 1.0],
                "dark_band_fraction": [0.18, 0.27, 0.34],
                "mean_gradient": [13.9, 14.8, 15.9],
                "edge_density": [0.09, 0.10, 0.11],
            },
            "flat": {"flat_fraction": [0.17, 0.20, 0.23]},
            "geometry": {
                "bbox_aspect": [0.76, 0.79, 1.29],
                "fill_ratio": [0.45, 0.67, 0.69],
                "width_profile": [0.43, 0.67, 0.77, 0.82, 0.99, 0.88, 0.94, 0.96, 0.91, 0.54],
                "profile_spread_p95": 0.08,
                "widest_band": [4, 4, 5],
            },
            "color": {"saturation": [0.15, 0.17, 0.18], "value": [0.42, 0.44, 0.47]},
            "palette": [
                {"hex": "#4B5B8E", "share": 0.33},
                {"hex": "#E3D8DA", "share": 0.16},
                {"hex": "#32344F", "share": 0.15},
                {"hex": "#667EAE", "share": 0.08},
                {"hex": "#1B1B2D", "share": 0.06},
            ],
        }
        from style.qiling_style import retune_thresholds

        spec = retune_thresholds(spec)
        metrics = extract_metrics(assets)
        result = score(metrics, spec)
        self.assertGreaterEqual(result["total"], 85, result)
        self.assertEqual(result["verdict"], "pass")

    def test_missing_alpha_cannot_pass(self) -> None:
        spec = default_spec()
        spec["metrics"] = {
            "alpha": {"transparent_fraction": [0.3, 0.33, 0.55]},
            "outline": {
                "ring_luma_ratio": [0.9, 0.96, 1.0],
                "dark_band_fraction": [0.18, 0.27, 0.34],
                "mean_gradient": [13.9, 14.8, 15.9],
                "edge_density": [0.09, 0.10, 0.11],
            },
            "flat": {"flat_fraction": [0.17, 0.20, 0.23]},
            "geometry": {
                "bbox_aspect": [0.76, 0.79, 1.29],
                "fill_ratio": [0.45, 0.67, 0.69],
                "width_profile": [0.5] * 10,
                "profile_spread_p95": 0.2,
                "widest_band": [4, 4, 5],
            },
            "color": {"saturation": [0.15, 0.17, 0.18], "value": [0.42, 0.44, 0.47]},
            "palette": [{"hex": "#4B5B8E", "share": 1.0}],
        }
        metrics = extract_metrics(self.save(white_bg_sprite(), "white.png"))
        result = score(metrics, spec)
        self.assertNotEqual(result["verdict"], "pass")
        self.assertFalse(result["checks"]["alpha"]["ok"])


class PromptTest(unittest.TestCase):
    def setUp(self) -> None:
        self.spec = default_spec()
        self.spec["anchors"] = {
            "character": "chibi maid with indigo hair",
            "lock_phrase": "Keep the character identical to Image 1.",
            "slots": {"walk_side": {"text": "LEFT PROFILE mid-stride", "constraints": ["feet on one baseline"]}},
            "material": ["flat fills"],
            "color": {"整体色调": "navy"},
        }
        self.spec["prompt"] = {
            "positive_core": "flat cel shading, closed outline, transparent background",
            "constraints": ["no gradient"],
            "negative": ["soft shading", "text"],
        }

    def test_prompt_contains_lock_and_anchors(self) -> None:
        result = build_prompt(self.spec, "walk_side", "flux", "ref.png")
        self.assertIn("Image 1", result["positive"])
        self.assertIn("indigo hair", result["positive"])
        self.assertIn("flat cel shading", result["positive"])
        self.assertTrue(result["lint"]["ok"], result["lint"])

    def test_json_route_has_schema_keys(self) -> None:
        result = build_prompt(self.spec, "walk_side", "json")
        payload = result["json"]
        for key in ("style", "character", "action", "materials", "colour", "constraints", "negative"):
            self.assertIn(key, payload)
        self.assertIn("LEFT PROFILE", payload["action"]["pose"])

    def test_lint_rejects_booster_and_drift_words(self) -> None:
        lint = lint_prompt("4k masterpiece chibi girl, thick soft shading, transparent background")
        self.assertFalse(lint["ok"])
        self.assertIn("4k", lint["boosters"])
        self.assertIn("thick soft shading", lint["drift_words"])

    def test_lint_accepts_clean_prompt(self) -> None:
        lint = lint_prompt("flat cel shading, closed outline, transparent background, mid-stride walk")
        self.assertTrue(lint["ok"], lint)


class SpecIOTest(TempImages):
    def test_roundtrip(self) -> None:
        spec = default_spec()
        spec["anchors"] = {"character": "x"}
        path = self.dir / "spec.json"
        save_spec(spec, path)
        loaded = load_spec(path)
        self.assertEqual(loaded["anchors"]["character"], "x")
        self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["schema"], "qiling-style/1")


if __name__ == "__main__":
    unittest.main()
