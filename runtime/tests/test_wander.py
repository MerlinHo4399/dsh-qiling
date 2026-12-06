"""wander 纯逻辑测试（不需要 Qt / 显示器）。"""
from __future__ import annotations

import random
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from runtime import wander  # noqa: E402


class PlanTest(unittest.TestCase):
    def plan(self, **overrides):
        defaults = dict(
            now_ms=100_000,
            last_wander_ms=0,
            interval_ms=25_000,
            pet_x=800,
            pet_width=412,
            screen_width=2560,
            rng=random.Random(7),
        )
        defaults.update(overrides)
        return wander.plan_wander(**defaults)

    def test_no_plan_before_interval(self):
        self.assertIsNone(self.plan(now_ms=10_000, last_wander_ms=0))

    def test_plan_after_interval(self):
        plan = self.plan(now_ms=30_000, last_wander_ms=0)
        self.assertIsNotNone(plan)
        self.assertIn(plan.direction, (-1, 1))
        self.assertGreaterEqual(plan.distance_px, wander.MIN_ROOM_PX)
        self.assertLessEqual(plan.distance_px, wander.MAX_DISTANCE_PX)

    def test_first_wander_allowed(self):
        self.assertIsNotNone(self.plan(last_wander_ms=None))

    def test_goes_right_when_pinned_left(self):
        plan = self.plan(pet_x=10)
        self.assertEqual(plan.direction, 1)

    def test_goes_left_when_pinned_right(self):
        plan = self.plan(pet_x=2560 - 412 - 4)
        self.assertEqual(plan.direction, -1)

    def test_no_plan_when_boxed_in(self):
        # 屏幕刚好放下角色 + 两侧边距：左右都没有可用空间
        self.assertIsNone(self.plan(pet_x=wander.EDGE_MARGIN_PX, screen_width=412 + 2 * wander.EDGE_MARGIN_PX))

    def test_distance_fits_available_room(self):
        # 靠右只剩 40 px：要么改向左，要么向右不超过可用空间
        pet_x = 2560 - 412 - 40
        plan = self.plan(pet_x=pet_x)
        room = wander.available_room(pet_x, 412, 2560, plan.direction)
        self.assertLessEqual(plan.distance_px, max(room, wander.MAX_DISTANCE_PX))

    def test_margin_is_respected(self):
        self.assertEqual(wander.available_room(100, 412, 1000, -1), 100 - wander.EDGE_MARGIN_PX)
        self.assertEqual(wander.available_room(100, 412, 1000, +1), 1000 - wander.EDGE_MARGIN_PX - 412 - 100)


class StepTest(unittest.TestCase):
    def test_moves_at_speed(self):
        # 55 px/s，1 秒走 55 px 左右
        self.assertIn(wander.step_towards(100, 400, 55, 1000), (154, 155))

    def test_does_not_overshoot(self):
        self.assertEqual(wander.step_towards(100, 110, 55, 1000), 110)
        self.assertEqual(wander.step_towards(110, 100, 55, 1000), 100)

    def test_zero_elapsed_is_noop(self):
        self.assertEqual(wander.step_towards(100, 400, 55, 0), 100)


class ClipAndTimingTest(unittest.TestCase):
    def test_clip_matches_direction(self):
        self.assertEqual(wander.WanderPlan(1, 80).clip_name, "walk_right")
        self.assertEqual(wander.WanderPlan(-1, 80).clip_name, "walk_left")

    def test_duration_scales_with_distance(self):
        self.assertEqual(wander.WanderPlan(1, 55).duration_ms, 1000)
        self.assertEqual(wander.WanderPlan(1, 110).duration_ms, 2000)

    def test_intervals_follow_activity(self):
        rng = random.Random(3)
        quiet = [wander.next_interval_ms("quiet", rng) for _ in range(20)]
        lively = [wander.next_interval_ms("lively", rng) for _ in range(20)]
        self.assertTrue(all(60_000 <= value <= 120_000 for value in quiet))
        self.assertTrue(all(12_000 <= value <= 25_000 for value in lively))

    def test_unknown_activity_falls_back_to_normal(self):
        value = wander.next_interval_ms("unknown", random.Random(1))
        self.assertTrue(25_000 <= value <= 45_000)


if __name__ == "__main__":
    unittest.main()
