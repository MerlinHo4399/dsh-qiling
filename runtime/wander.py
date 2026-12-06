"""空闲漫游（wander）的纯逻辑：不需要 Qt，方便单测。

规则（可调常量集中在文件顶部）：

* 空闲超过 ``interval_ms`` 才考虑走一次；
* 单次距离 60—120 px，速度 55 px/s（约 1—2 秒走完）；
* 只朝有空间的一侧走，且目标位置离屏幕边缘至少 ``EDGE_MARGIN_PX``；
* 两侧都没有足够空间就放弃这次（不让角色贴着屏幕边原地蹭）。

helper 只负责「按计划移动窗口 + 播放对应方向的 walk 片段」，判断逻辑都在这里。
"""
from __future__ import annotations

import random
from dataclasses import dataclass

MIN_DISTANCE_PX = 60
MAX_DISTANCE_PX = 120
SPEED_PX_PER_S = 55
EDGE_MARGIN_PX = 8
MIN_ROOM_PX = 24


@dataclass(frozen=True)
class WanderPlan:
    direction: int  # +1 向右，-1 向左
    distance_px: int
    speed_px_per_s: int = SPEED_PX_PER_S

    @property
    def duration_ms(self) -> int:
        return int(round(self.distance_px / self.speed_px_per_s * 1000))

    @property
    def clip_name(self) -> str:
        return "walk_right" if self.direction > 0 else "walk_left"


def available_room(pet_x: int, pet_width: int, screen_width: int, direction: int, margin: int = EDGE_MARGIN_PX) -> int:
    """朝某个方向还能走多远（保持 margin 不越界）。"""
    if direction > 0:
        limit = screen_width - margin - pet_width
        return max(0, limit - pet_x)
    return max(0, pet_x - margin)


def choose_direction(pet_x: int, pet_width: int, screen_width: int, rng: random.Random) -> int | None:
    """优先选空间大的一侧；两侧都够就随机。空间不足返回 None。"""
    right = available_room(pet_x, pet_width, screen_width, +1)
    left = available_room(pet_x, pet_width, screen_width, -1)
    usable = [d for d, room in ((+1, right), (-1, left)) if room >= MIN_ROOM_PX]
    if not usable:
        return None
    if len(usable) == 1:
        return usable[0]
    if abs(right - left) > max(80, pet_width):
        return +1 if right > left else -1
    return usable[rng.randrange(len(usable))]


def plan_wander(
    *,
    now_ms: int,
    last_wander_ms: int | None,
    interval_ms: int,
    pet_x: int,
    pet_width: int,
    screen_width: int,
    rng: random.Random,
) -> WanderPlan | None:
    """到点且走得动时返回计划，否则 None。"""
    if last_wander_ms is not None and now_ms - last_wander_ms < interval_ms:
        return None
    direction = choose_direction(pet_x, pet_width, screen_width, rng)
    if direction is None:
        return None
    room = available_room(pet_x, pet_width, screen_width, direction)
    distance = rng.randint(MIN_DISTANCE_PX, MAX_DISTANCE_PX)
    distance = min(distance, room)
    if distance < MIN_ROOM_PX:
        return None
    return WanderPlan(direction=direction, distance_px=int(distance))


def step_towards(pet_x: int, target_x: int, speed_px_per_s: int, elapsed_ms: int) -> int:
    """按速度朝目标推进，不越过目标。"""
    if elapsed_ms <= 0 or pet_x == target_x:
        return target_x if abs(target_x - pet_x) <= 0 else pet_x
    delta = speed_px_per_s * elapsed_ms / 1000.0
    if pet_x < target_x:
        return int(min(target_x, pet_x + delta))
    return int(max(target_x, pet_x - delta))


def next_interval_ms(activity_level: str, rng: random.Random) -> int:
    """不同活跃度的间隔；比 idle micro 略长，避免走路太频繁。"""
    ranges = {
        "quiet": (60000, 120000),
        "normal": (25000, 45000),
        "lively": (12000, 25000),
    }
    lower, upper = ranges.get(activity_level, ranges["normal"])
    return rng.randint(lower, upper)
