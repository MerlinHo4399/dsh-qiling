"""Phase 0 native Qiling helper.

The DSH plugin owns this process and sends newline-delimited JSON over stdin.
Closing stdin is a lifecycle signal: the helper exits instead of becoming an
independent desktop application.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import sys
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Any, TextIO

try:
    from .animation_model import AnimationModel, crossfade_duration
    from .layout_store import default_layout_path, load_layout, save_layout
    from .asset_paths import bundle_root
    from .pet_geometry import bubble_top, position_window, snap_to_edges
    from . import wander
except ImportError:
    from animation_model import AnimationModel, crossfade_duration
    from layout_store import default_layout_path, load_layout, save_layout
    from asset_paths import bundle_root
    from pet_geometry import bubble_top, position_window, snap_to_edges
    import wander


PROTOCOL_VERSION = 1
STATES = {"IDLE", "THINKING", "WORKING", "WAITING", "SUCCESS", "ERROR", "DISCONNECTED"}

# Extras clips that the helper drives directly instead of leaving to the idle
# pools: balance moods are picked from the wallet value, sleep from idle time.
BALANCE_TIER_CLIPS = {
    "full": "balance_0101",
    "good": "balance_0100",
    "normal": "balance_0102",
    "tight": "balance_0103",
    "low": "balance_0098",
    "empty": "balance_0099",
}
SLEEP_START_CLIP = "sleep_0077"
SLEEP_LOOP_CLIP = "sleep_0079"
SLEEP_END_CLIP = "sleep_0078"
SLEEP_AFTER_IDLE_MS = 10 * 60 * 1000

# Locomotion. The shipped walk clips are four-frame placeholders generated from
# a side frame; extras carries a full 120-frame "hurried side run" that reads
# much better, so prefer it whenever the pack is installed. Every clip here is
# accepted as an active walk and cleared when the walk ends.
RUN_CLIP = "work_0005"
# Walk variants from extras: the side run, the sideways crab shuffle and the
# left-turn sprint. All are ambulatory poses, so any of them can carry a walk.
MOVE_RUN_CLIPS = ("work_0005", "work_0064", "work_0111")
MOVE_CLIPS = ("walk_left", "walk_right", RUN_CLIP) + MOVE_RUN_CLIPS
RUN_SPEED_PX_PER_S = 110
# Editing the files: "write code" and "quick note" both fit, so they alternate.
EDITING_CLIPS = ("work_0092", "work_0070")
# Long reasoning switches the thinking pose to the muttering one.
DEEP_THINK_CLIP = "work_0073"
DEEP_THINK_AFTER_MS = 60 * 1000
# Playing the "dizzy" reaction when a throw slams into a screen edge.
IMPACT_CLIP = "reaction_0065"
IMPACT_MIN_SPEED = 420.0

# "Eat plain rice", the one multi-step gag ported from dsh-pet: the pet trots to
# the bottom of the screen, waits for the food, then eats bowl and rice ball.
# Positions in BAIFAN_STEPS are played in order, each one to completion.
BAIFAN_STEPS = ("work_0058", "micro_0068", "food_0014", "food_0015")
BAIFAN_AFTER_IDLE_MS = 8 * 60 * 1000
BAIFAN_COOLDOWN_MS = 30 * 60 * 1000
BAIFAN_CHANCE = 0.06

# ---------------------------------------------------------------- todos
# The list lives next to the layout file and is owned by the helper: no host
# round-trip, no second message protocol. One record is
# {id, text, due, done, createdAt, alertAtMs}.
TODO_MAX_TEXT = 200
TODO_MAX_ITEMS = 500
TODO_ALERT_POLL_MS = 30 * 1000


def default_todos_path() -> Path:
    home = os.environ.get("DSH_HOME") or str(Path.home() / ".dsh")
    return Path(home) / "storages" / "dsh-qiling" / "todos.json"


def load_todos(path: Path) -> list[dict[str, Any]]:
    try:
        document = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return []
    rows = document.get("items") if isinstance(document, dict) else document
    if not isinstance(rows, list):
        return []
    items: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        text = str(row.get("text") or "").strip()
        if not text:
            continue
        items.append({
            "id": str(row.get("id") or uuid.uuid4().hex),
            "text": text[:TODO_MAX_TEXT],
            "due": int(row["due"]) if isinstance(row.get("due"), (int, float)) else None,
            "done": row.get("done") is True,
            "createdAt": int(row.get("createdAt") or 0),
            "alertAtMs": int(row.get("alertAtMs") or 0),
        })
    return sort_todos(items)[:TODO_MAX_ITEMS]


def save_todos(path: Path, items: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + f".{os.getpid()}.tmp")
    temporary.write_text(
        json.dumps({"version": 1, "items": items}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, path)


def sort_todos(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Undone first, then nearest due, undated last."""
    return sorted(
        items,
        key=lambda item: (
            1 if item.get("done") else 0,
            item["due"] if item.get("due") else float("inf"),
            item.get("createdAt") or 0,
        ),
    )


def todo_alert_interval_ms(remaining_ms: int) -> int | None:
    """How often an item should nag, by how close it is. None means stay quiet."""
    hour = 3600 * 1000
    day = 24 * hour
    if remaining_ms < 0:
        overdue = -remaining_ms
        if overdue <= day:
            return 30 * 60 * 1000
        if overdue <= 7 * day:
            return 6 * hour
        return None
    if remaining_ms > 7 * day:
        return None
    if remaining_ms > day:
        return 24 * hour
    if remaining_ms > 12 * hour:
        return 12 * hour
    if remaining_ms > 4 * hour:
        return 4 * hour
    if remaining_ms > hour:
        return hour
    if remaining_ms > 20 * 60 * 1000:
        return 20 * 60 * 1000
    if remaining_ms > 5 * 60 * 1000:
        return 5 * 60 * 1000
    return 60 * 1000


def todo_due_label(due_ms: int, now_ms: int) -> str:
    """Short human label: '3 小时后' / '已逾期 2 小时' / a date when far out."""
    remaining = due_ms - now_ms
    minute = 60 * 1000
    hour = 60 * minute
    day = 24 * hour
    if remaining < 0:
        overdue = -remaining
        if overdue < hour:
            return f"已逾期 {max(1, overdue // minute)} 分钟"
        if overdue < day:
            return f"已逾期 {overdue // hour} 小时"
        return f"已逾期 {overdue // day} 天"
    if remaining < hour:
        return f"{max(1, remaining // minute)} 分钟后"
    if remaining < day:
        return f"{remaining // hour} 小时后"
    if remaining < 7 * day:
        return f"{remaining // day} 天后"
    return time.strftime("%m-%d %H:%M", time.localtime(due_ms / 1000))


def parse_todo_due(value: str) -> int | None:
    """Accept 'MM-DD HH:MM', 'YYYY-MM-DD HH:MM', 'HH:MM' (today) or 'MM-DD'."""
    text = str(value or "").strip()
    if not text:
        return None
    now = time.localtime()
    patterns = (
        ("%Y-%m-%d %H:%M", None),
        ("%m-%d %H:%M", now.tm_year),
        ("%m-%d", now.tm_year),
        ("%H:%M", None),
    )
    for pattern, year in patterns:
        try:
            parsed = time.strptime(text, pattern)
        except ValueError:
            continue
        if pattern == "%H:%M":
            return time.mktime((now.tm_year, now.tm_mon, now.tm_mday, parsed.tm_hour, parsed.tm_min, 0, 0, 0, -1)) * 1000
        target_year = year if year is not None else parsed.tm_year
        return time.mktime((target_year, parsed.tm_mon, parsed.tm_mday, parsed.tm_hour, parsed.tm_min, 0, 0, 0, -1)) * 1000
    return None

# Click reactions added by the extras pack. Mixed into the shipped head/tail/poke
# poses so poking the pet does not always play the same three animations.
REACTION_CLIPS = ("reaction_0037", "reaction_0038", "reaction_0039")
REACTION_LINES = {
    "reaction_0037": "哼，别以为这样我就会高兴",
    "reaction_0038": "诶……别、别突然碰我",
    "reaction_0039": "嘿嘿，再碰一下也可以哦",
}
REACTION_CHANCE = 0.45
# normal: full frame rate. half: every other frame (24 → 12 fps, same duration).
# static: the current frame is held and the animation timer slows to a poll.
PERFORMANCE_MODES = {"normal", "half", "static"}
# A decoded 412x344 ARGB32 frame costs ~0.55 MB, so keeping every frame of a
# 24 fps set resident would need well over a gigabyte. Frames are read from disk
# once as compressed bytes and decoded through a bounded cache instead.
DECODED_FRAME_CACHE = 24


def configure_qt_platform() -> None:
    """Prefer XWayland when available so desktop-window controls keep working."""
    if sys.platform != "linux" or os.environ.get("QT_QPA_PLATFORM"):
        return
    platforms: list[str] = []
    if os.environ.get("DISPLAY"):
        platforms.append("xcb")
    if os.environ.get("WAYLAND_DISPLAY"):
        platforms.append("wayland")
    if platforms:
        os.environ["QT_QPA_PLATFORM"] = ";".join(platforms)


def configure_stdio() -> None:
    """Make the JSONL pipe UTF-8 regardless of the Windows console code page."""
    for stream, errors in ((sys.stdin, "strict"), (sys.stdout, "backslashreplace"), (sys.stderr, "backslashreplace")):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8", errors=errors)


def parse_message(line: str) -> dict[str, Any]:
    message = json.loads(line)
    if not isinstance(message, dict):
        raise ValueError("message must be an object")
    if message.get("protocolVersion") != PROTOCOL_VERSION:
        raise ValueError("unsupported protocol version")
    kind = message.get("kind")
    if kind in {"state", "pulse"} and message.get("state") not in STATES:
        raise ValueError("unsupported companion state")
    return message


def emit_reply(kind: str, **payload: Any) -> None:
    print(
        json.dumps(
            {"protocolVersion": PROTOCOL_VERSION, "kind": kind, "timestamp": int(time.time() * 1000), **payload},
            ensure_ascii=False,
        ),
        flush=True,
    )


# ---- Glove cursor (native Win32 .cur) ----
def _cursor_api() -> tuple[Any, Any, Any]:
    """Return configured (LoadCursorFromFileW, SetCursor, LoadCursorW) callables.

    Function signatures are declared explicitly so HCURSOR values are handled
    as pointer-sized handles: without argtypes/restype, ctypes treats the
    return value as a C int and truncates 64-bit HCURSORs. wintypes has no
    HCURSOR type, so ``wintypes.HANDLE`` (pointer-sized) is used.
    """
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32

    load_from_file = user32.LoadCursorFromFileW
    load_from_file.argtypes = [wintypes.LPCWSTR]
    load_from_file.restype = wintypes.HANDLE

    set_cursor = user32.SetCursor
    set_cursor.argtypes = [wintypes.HANDLE]
    set_cursor.restype = wintypes.HANDLE

    load_cursor = user32.LoadCursorW
    load_cursor.argtypes = [wintypes.HANDLE, wintypes.LPCWSTR]
    load_cursor.restype = wintypes.HANDLE

    return load_from_file, set_cursor, load_cursor


def load_native_cursor(path: Path) -> Any:
    """Load a .cur cursor with LoadCursorFromFileW (pointer-sized handles).

    Returns None outside Windows or on failure; callers then fall back to the
    Qt default cursor. The resource is loaded at its natural size: per the MSDN
    remarks, LoadCursorFromFileW does not participate in DPI virtualization, so
    the 32x32 .cur is NOT scaled up automatically; the OS renders the cursor
    bitmap on the same pipeline as system cursors.
    """
    if sys.platform != "win32":
        return None
    try:
        handle = _cursor_api()[0](str(path))
        return handle or None
    except Exception:
        return None


def set_native_cursor(handle: Any) -> None:
    """Set the current cursor immediately (bypasses Qt's cursor pipeline)."""
    try:
        _cursor_api()[1](handle)
    except Exception:
        pass


def reset_native_cursor() -> None:
    """Restore the default arrow cursor (IDC_ARROW)."""
    try:
        import ctypes

        # MAKEINTRESOURCE(32512): the identifier is passed as a pointer value.
        arrow = ctypes.cast(ctypes.c_void_p(32512), ctypes.c_wchar_p)
        _cursor_api()[2](None, arrow)
    except Exception:
        pass


class GloveCursorController:
    """Pure state machine for the glove cursor; no Qt or Win32 dependencies.

    ``open_h`` / ``closed_h`` may be None (non-Windows, or the .cur assets are
    missing): every query then returns None, so callers simply fall back to the
    default cursor. This keeps all cursor-state decisions testable.
    """

    WM_LBUTTONDOWN = 0x0201

    def __init__(self, open_h: Any, closed_h: Any) -> None:
        self.open_h = open_h
        self.closed_h = closed_h
        self.pressed = False

    def handle_for(self, closed: bool) -> Any:
        return self.closed_h if closed else self.open_h

    def on_enter(self) -> Any:
        """Pointer entered the pet window: show the open hand."""
        return self.open_h

    def on_leave(self) -> None:
        """Pointer left the pet window: clear the pressed flag, reset to arrow."""
        self.pressed = False
        return None

    def on_press(self) -> Any:
        """Left button pressed: show the closed fist."""
        self.pressed = True
        return self.closed_h

    def on_release(self, inside: bool) -> Any:
        """Left button released: open hand when still inside, otherwise None."""
        self.pressed = False
        return self.open_h if inside else None

    def on_wm_setcursor(self, mouse_msg: int) -> Any:
        """WM_SETCURSOR decision: closed on WM_LBUTTONDOWN (or while pressed)."""
        return self.handle_for(mouse_msg == self.WM_LBUTTONDOWN or self.pressed)


class EventRecorder:
    def __init__(self, path: Path | None) -> None:
        self.path = path
        self._stream: TextIO | None = None
        if path is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            self._stream = path.open("a", encoding="utf-8")

    def record(self, message: dict[str, Any]) -> None:
        if self._stream is None:
            return
        self._stream.write(json.dumps(message, ensure_ascii=False) + "\n")
        self._stream.flush()

    def close(self) -> None:
        if self._stream is not None:
            self._stream.close()


def run_headless(recorder: EventRecorder) -> int:
    try:
        emit_reply("ready")
        for line in sys.stdin:
            if not line.strip():
                continue
            try:
                message = parse_message(line)
            except (ValueError, json.JSONDecodeError) as error:
                print(json.dumps({"kind": "error", "message": str(error)}), flush=True)
                continue
            recorder.record(message)
            if message.get("kind") == "ping":
                emit_reply("pong")
                continue
            if message.get("kind") == "shutdown":
                break
    finally:
        recorder.close()
    return 0


def run_visual(recorder: EventRecorder, snapshot_path: Path | None = None) -> int:
    configure_qt_platform()
    try:
        from PySide6.QtCore import QAbstractNativeEventFilter, QObject, QPoint, QRectF, Qt, QTimer, QUrl, Signal
        from PySide6.QtGui import QColor, QDesktopServices, QFont, QFontMetrics, QKeyEvent, QMouseEvent, QPainter, QPen, QPixmap
        from PySide6.QtWidgets import QApplication, QInputDialog, QMenu, QWidget
    except ImportError as error:
        print(
            f"PySide6 is required for visual mode ({error}). Run with --headless for protocol tests.",
            file=sys.stderr,
        )
        recorder.close()
        return 2

    class Inbox(QObject):
        message = Signal(dict)
        closed = Signal()

    manifest_path = bundle_root() / "assets" / "pet-manifest.json"
    asset_root = manifest_path.parent / "pet"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        print(f"Unable to load Qiling asset manifest: {error}", file=sys.stderr)
        recorder.close()
        return 2

    # Optional extras pack: occasional clips that are not part of the runtime
    # state machine. Its frames live beside the pack, so each path is prefixed
    # with "extras/" and resolved against the assets directory.
    extras_manifest: dict[str, Any] | None = None
    extras_path = manifest_path.parent / "extras-manifest.json"
    if extras_path.exists():
        try:
            extras_manifest = json.loads(extras_path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as error:
            print(f"Unable to load Qiling extras manifest: {error}", file=sys.stderr)
            extras_manifest = None
        else:
            for clip in (extras_manifest.get("clips") or {}).values():
                clip["frames"] = [f"extras/{frame}" for frame in clip["frames"]]

    class GloveCursorFilter(QAbstractNativeEventFilter):
        """Owns WM_SETCURSOR while the pointer is over the pet window.

        The pet shows a glove hand cursor: an open hand on hover and a closed
        fist while the left button is held. Native .cur cursors are loaded with
        LoadCursorFromFileW and handed to the OS cursor pipeline directly (the
        same rendering path as system cursors; note the API loads the resource
        at its natural 32x32 size and does not participate in DPI
        virtualization). The message is consumed immediately instead of going
        through Qt's QCursor bitmaps, which are re-scaled by Qt and only take
        effect on the next cursor update cycle.
        """

        def __init__(self, widget: Any, open_h: Any, closed_h: Any) -> None:
            super().__init__()
            self.widget = widget
            self.open_h = open_h
            self.closed_h = closed_h

        def nativeEventFilter(self, event_type: bytes, message: Any):
            try:
                if event_type != b"windows_generic_MSG":
                    return False, 0
                import ctypes
                from ctypes import wintypes

                msg = wintypes.MSG.from_address(int(message))
                if msg.message != 0x0020:  # WM_SETCURSOR
                    return False, 0
                hwnd = int(msg.hWnd) if msg.hWnd else 0
                if hwnd and hwnd != int(self.widget.winId()):
                    # Leave popups (context menu, …) to Qt's default cursor.
                    return False, 0
                hit_test = msg.lParam & 0xFFFF
                if hit_test != 1:  # HTCLIENT
                    return False, 0
                mouse_msg = (msg.lParam >> 16) & 0xFFFF
                handle = self.widget.glove.on_wm_setcursor(mouse_msg)
                if handle:
                    set_native_cursor(handle)
                    return True, 0
            except Exception:
                pass
            return False, 0

    class CompanionWindow(QWidget):
        LABELS = {
            "IDLE": "休息中",
            "THINKING": "思考中",
            "WORKING": "干活中",
            "WAITING": "等你呢",
            "SUCCESS": "完成啦",
            "ERROR": "出问题了",
            "DISCONNECTED": "已断开",
        }

        def __init__(self) -> None:
            super().__init__()
            self.layout_path = default_layout_path()
            self.layout = load_layout(self.layout_path)
            self.flipped = self.layout.get("flipped") is True
            configured_scale = os.environ.get("DSH_QILING_SCALE")
            try:
                self.scale = min(1.4, max(0.55, float(configured_scale))) if configured_scale else self.layout["scale"]
            except ValueError:
                self.scale = self.layout["scale"]
            configured_bubble_scale = os.environ.get("DSH_QILING_BUBBLE_SCALE")
            try:
                self.bubble_scale = (
                    min(1.2, max(0.8, float(configured_bubble_scale)))
                    if configured_bubble_scale
                    else self.layout["bubbleScale"]
                )
            except ValueError:
                self.bubble_scale = self.layout["bubbleScale"]
            configured_reduced_motion = os.environ.get("DSH_QILING_REDUCED_MOTION")
            self.reduced_motion = (
                configured_reduced_motion == "1"
                if configured_reduced_motion is not None
                else self.layout["reducedMotion"]
            )
            configured_sound_enabled = os.environ.get("DSH_QILING_SOUND_ENABLED")
            self.sound_enabled = configured_sound_enabled != "0"
            configured_performance_mode = os.environ.get("DSH_QILING_PERFORMANCE_MODE")
            self.performance_mode = (
                configured_performance_mode
                if configured_performance_mode in PERFORMANCE_MODES
                else "normal"
            )
            configured_sound_states = os.environ.get("DSH_QILING_SOUND_STATES")
            self.sound_states = (
                {part.strip() for part in configured_sound_states.split(",") if part.strip()}
                if configured_sound_states is not None
                else {"SUCCESS", "ERROR"}
            )
            self.activity_level = os.environ.get("DSH_QILING_ACTIVITY_LEVEL", "normal")
            self.wander_enabled = os.environ.get("DSH_QILING_WANDER", "1") != "0"
            self.wander_plan: wander.WanderPlan | None = None
            self.wander_target_x: int | None = None
            self.last_wander_ms: int | None = None
            # Occasional extras pack (festival/perform/selfplay/food/...). The
            # idle-driven pools are picked by the model; the rest need data the
            # helper owns, so their scheduling lands here.
            self.extras_enabled = os.environ.get("DSH_QILING_EXTRAS", "1") != "0"
            self.last_busy_ms = self._now_ms()
            # Sleep: dozes off after a long quiet stretch, wakes on a click.
            self.asleep = False
            # Deep-think swap: remember when THINKING started and what the
            # original pose was, so a short think still uses the shipped clip.
            self.thinking_since_ms = 0
            self.base_thinking_clip = ""
            # "Eat plain rice" gag state: step index while it runs, last play for
            # the cooldown.
            self.baifan_stage: int | None = None
            self.last_baifan_ms = 0
            # To-do list: owned here, persisted beside the layout file.
            self.todos_path = default_todos_path()
            self.todos: list[dict[str, Any]] = load_todos(self.todos_path)
            self.todo_panel_open = os.environ.get("DSH_QILING_TODO_PANEL") == "1"
            self.todo_last_poll_ms = 0
            self.todo_hit_rows: list[tuple[float, float, float, float, str]] = []
            # Throw physics: velocity carried out of the last drag, in px/s.
            self.throw_vx = 0.0
            self.throw_vy = 0.0
            self.last_drag_ms = 0
            self.last_drag_x = 0.0
            self.last_drag_y = 0.0
            self.drag_vx = 0.0
            self.drag_vy = 0.0
            configured_bubble_mode = os.environ.get("DSH_QILING_BUBBLE_MODE")
            self.bubble_mode = (
                configured_bubble_mode
                if configured_bubble_mode in {"always", "hidden", "custom"}
                else self.layout.get("bubbleMode", "always")
            )
            configured_bubble_states = os.environ.get("DSH_QILING_BUBBLE_STATES")
            if configured_bubble_states is not None:
                self.bubble_states = [part.strip() for part in configured_bubble_states.split(",") if part.strip()]
            else:
                self.bubble_states = list(self.layout.get("bubbleStates", ["SUCCESS", "ERROR", "WAITING"]))
            self.model = AnimationModel(manifest, extras_manifest)
            self.model.set_frame_rate_divisor(self._frame_rate_divisor())
            self.base_thinking_clip = self.model.state_map.get("THINKING", "thinking")
            if extras_manifest:
                editing = [clip for clip in EDITING_CLIPS if clip in self.model.clips]
                if editing:
                    self.model.working_activity_map["editing"] = tuple(editing)
            self.assets_root = manifest_path.parent
            self.frame_sources: dict[str, bytes] = {}
            for clip in self.model.clips.values():
                for frame in clip.frames:
                    if frame in self.frame_sources or frame.startswith("extras/"):
                        # Extras frames are decoded on first use: 11931 of them
                        # would otherwise cost seconds of startup for clips that
                        # may never play in a session.
                        continue
                    try:
                        self.frame_sources[frame] = (asset_root / frame).read_bytes()
                    except OSError as error:
                        raise RuntimeError(f"Unable to load Qiling frame: {frame}") from error
            self.decoded_frames: OrderedDict[str, QPixmap] = OrderedDict()
            # Fail here, not on the first paint, when the assets are unreadable or
            # the bundled Qt has no WebP image plugin.
            for clip in self.model.clips.values():
                if clip.frames:
                    self._pixmap(clip.frames[0])
            self.decoded_frames.clear()

            self.display_state = "IDLE"
            self.status_state = "IDLE"
            self.status_message = "我在这儿等新任务哦"
            self.status_detail = "DSH · 等待下一次任务"
            self.status_deadline_ms: int | None = self._now_ms() + 4200
            # Glove cursor: native .cur handles (loaded at natural size).
            self.glove_open_h = load_native_cursor(asset_root.parent / "cursor_grab.cur")
            self.glove_closed_h = load_native_cursor(asset_root.parent / "cursor_grabbing.cur")
            self.glove = GloveCursorController(self.glove_open_h, self.glove_closed_h)
            self.overlay_state: str | None = None
            self.overlay_message = ""
            self.overlay_detail = ""
            self.overlay_deadline_ms: int | None = None
            self.task = ""
            self.tasks: list[dict[str, Any]] = []
            self.webui_url = os.environ.get("DSH_QILING_WEBUI_URL", "http://127.0.0.1:3080/")
            self.open_label = os.environ.get("DSH_QILING_OPEN_LABEL", "打开 DSH")
            self.balance_summary = ""
            self.drag_origin: QPoint | None = None
            self.pet_origin: QPoint | None = None
            self.pet_x = 0
            self.pet_y = 0
            self.dragging = False
            self.last_tick_ms = self._now_ms()
            self.fade_from_pixmap: QPixmap | None = None
            self.fade_started = 0.0
            self.fade_duration = 0.15
            self.animation_timer = QTimer(self)
            self.animation_timer.setTimerType(Qt.TimerType.PreciseTimer)
            self.animation_timer.timeout.connect(self._tick)
            self.animation_timer.start(self._animation_interval_ms())
            self.micro_timer = QTimer(self)
            self.micro_timer.setSingleShot(True)
            self.micro_timer.timeout.connect(self._play_idle_micro)
            self.wander_timer = QTimer(self)
            self.wander_timer.setSingleShot(True)
            self.wander_timer.timeout.connect(self._maybe_wander)
            if not self.reduced_motion:
                self._schedule_micro()
            self.snapshot_saved = False
            self.setWindowTitle("DSH 器灵")
            self.setWindowFlags(
                Qt.WindowType.FramelessWindowHint
                | Qt.WindowType.WindowStaysOnTopHint
                | Qt.WindowType.Tool
            )
            self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
            # Focus is needed for the D shortcut that toggles the to-do panel.
            self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
            self._apply_window_size()
            QTimer.singleShot(0, self._restore_visible_position)

        def apply_message(self, message: dict[str, Any]) -> None:
            recorder.record(message)
            kind = message.get("kind")
            if kind == "shutdown":
                QApplication.quit()
                return
            previous_frame = self.model.frame
            previous_clip = self.model.active_clip_name
            if kind == "task":
                self.task = str(message.get("task", ""))
                self._show_status(
                    str(message.get("message", self.task)),
                    str(message.get("detail", "")),
                    self.model.base_state,
                    None if self.model.base_state in {"THINKING", "WORKING", "WAITING", "ERROR"} else 6000,
                )
            elif kind == "tasks":
                raw_tasks = message.get("tasks")
                self.tasks = raw_tasks if isinstance(raw_tasks, list) else []
                self._sync_bubble_size()
            elif kind == "config":
                self._apply_config(message)
            elif kind == "extra":
                clip = str(message.get("clip", ""))
                if clip and self.extras_enabled:
                    now_ms = self._now_ms()
                    if self.model.force_extra(clip, now_ms, time.strftime("%Y-%m-%d")):
                        self.display_state = self.model.base_state
            elif kind == "balance":
                self.balance_summary = str(message.get("summary", ""))[:200]
                tier = message.get("tier")
                if (
                    isinstance(tier, str)
                    and self.extras_enabled
                    and not self.asleep
                    and self.model.base_state in {"IDLE", "DISCONNECTED"}
                ):
                    clip = BALANCE_TIER_CLIPS.get(tier)
                    if clip and self.model.force_extra(clip, self._now_ms(), time.strftime("%Y-%m-%d")):
                        self.display_state = self.model.base_state
                self._sync_bubble_size()
            elif kind == "alert":
                if message.get("alert") == "APPROVAL":
                    self._notify_alert("APPROVAL")
            elif kind in {"state", "pulse"}:
                previous_base_state = self.model.base_state
                state = str(message.get("state", "IDLE"))
                self.display_state = state
                if kind == "pulse":
                    ttl_ms = max(250, int(message.get("ttlMs", 1800)))
                    resume_state = str(message.get("resumeState", self.model.base_state))
                    self.model.apply_pulse(
                        state,
                        ttl_ms,
                        self._now_ms(),
                        resume_state,
                        message.get("resumeActivity"),
                        complete_clip=not self.reduced_motion,
                    )
                    ttl_ms = self.model.pulse_deadline_ms - self._now_ms()
                    self._show_status(
                        str(message.get("resumeMessage", self.LABELS.get(resume_state, resume_state))),
                        str(message.get("resumeDetail", "")),
                        resume_state,
                        None if resume_state in {"THINKING", "WORKING", "WAITING", "ERROR"} else ttl_ms + 2200,
                    )
                    self._show_overlay(
                        str(message.get("message", self.LABELS.get(state, state))),
                        str(message.get("detail", "")),
                        state,
                        ttl_ms,
                    )
                    if state in {"SUCCESS", "ERROR"}:
                        self._notify_alert(state)
                else:
                    activity = None if self.reduced_motion else message.get("activity")
                    was_thinking = self.model.base_state == "THINKING"
                    self.model.apply_state(state, activity)
                    if state != "IDLE":
                        self.last_busy_ms = self._now_ms()
                    if state == "THINKING":
                        if not was_thinking:
                            self.thinking_since_ms = self._now_ms()
                    else:
                        self.thinking_since_ms = 0
                        # Leave the long-think pose behind for the next short one.
                        if self.model.state_map.get("THINKING") == DEEP_THINK_CLIP:
                            self.model.state_map["THINKING"] = self.base_thinking_clip
                    self.display_state = self.model.pulse_state or state
                    if self.model.pulse_state is None:
                        self._clear_overlay()
                    persistent = state in {"THINKING", "WORKING", "WAITING", "ERROR"}
                    self._show_status(
                        str(message.get("message", self.LABELS.get(state, state))),
                        str(message.get("detail", "")),
                        state,
                        None if persistent else 4200,
                    )
                if previous_base_state != self.model.base_state and not self.reduced_motion:
                    self._schedule_micro()
            self._sync_frame_transition(previous_frame, previous_clip)
            self._sync_bubble_size()
            self.update()
            if snapshot_path is not None and not self.snapshot_saved:
                QTimer.singleShot(180, self._save_snapshot)

        def _set_reduced_motion(self, enabled: bool) -> None:
            self.reduced_motion = enabled
            self.animation_timer.setInterval(self._animation_interval_ms())
            if enabled:
                self.micro_timer.stop()
                if not self.dragging:
                    self.model.clear_overlay()
            else:
                self._schedule_micro()

        def _set_performance_mode(self, mode: str) -> None:
            """Apply a live performance mode without restarting the window."""
            if mode not in PERFORMANCE_MODES or mode == self.performance_mode:
                return
            self.performance_mode = mode
            self.model.set_frame_rate_divisor(self._frame_rate_divisor())
            self.animation_timer.setInterval(self._animation_interval_ms())
            if mode == "static":
                self.micro_timer.stop()
            else:
                self._schedule_micro()

        def _apply_config(self, message: dict[str, Any]) -> None:
            """Apply a live CONFIG message without restarting the window."""
            if isinstance(message.get("openUrl"), str):
                self.webui_url = message["openUrl"]
            if isinstance(message.get("openLabel"), str):
                self.open_label = message["openLabel"]
            scale = message.get("scale")
            if isinstance(scale, (int, float)) and not isinstance(scale, bool):
                self.scale = min(1.4, max(0.55, float(scale)))
            bubble_scale = message.get("bubbleScale")
            if isinstance(bubble_scale, (int, float)) and not isinstance(bubble_scale, bool):
                self.bubble_scale = min(1.2, max(0.8, float(bubble_scale)))
            reduced_motion = message.get("reducedMotion")
            if isinstance(reduced_motion, bool) and reduced_motion != self.reduced_motion:
                self._set_reduced_motion(reduced_motion)
            performance_mode = message.get("performanceMode")
            if isinstance(performance_mode, str):
                self._set_performance_mode(performance_mode)
            sound_enabled = message.get("soundEnabled")
            if isinstance(sound_enabled, bool):
                self.sound_enabled = sound_enabled
            sound_states = message.get("soundStates")
            if isinstance(sound_states, list):
                self.sound_states = {state for state in sound_states if isinstance(state, str)}
            activity_level = message.get("activityLevel")
            if activity_level in {"quiet", "normal", "lively"}:
                self.activity_level = activity_level
                if not self.reduced_motion:
                    self._schedule_micro()
            wander_flag = message.get("wander")
            if isinstance(wander_flag, bool) and wander_flag != self.wander_enabled:
                self.wander_enabled = wander_flag
                if not wander_flag and self.wander_plan is not None:
                    self._finish_wander(save=True)
            extras_flag = message.get("extras")
            if isinstance(extras_flag, bool) and extras_flag != self.extras_enabled:
                self.extras_enabled = extras_flag
            bubble_mode = message.get("bubbleMode")
            if bubble_mode in {"always", "hidden", "custom"}:
                self.bubble_mode = bubble_mode
            bubble_states = message.get("bubbleStates")
            if isinstance(bubble_states, list):
                self.bubble_states = [str(state) for state in bubble_states if isinstance(state, str)]
            self._sync_bubble_size()
            self._save_layout()

        def _apply_glove(self, closed: bool) -> None:
            """Closed fist while the button is held, open hand otherwise.

            Sets the cursor directly so feedback is immediate instead of
            waiting for the next WM_SETCURSOR pass.
            """
            self.glove.pressed = closed
            handle = self.glove.handle_for(closed)
            if handle:
                set_native_cursor(handle)

        def enterEvent(self, event: Any) -> None:
            self._apply_glove(False)
            super().enterEvent(event)

        def leaveEvent(self, event: Any) -> None:
            self.glove.pressed = False
            reset_native_cursor()
            super().leaveEvent(event)

        def _frame_rate_divisor(self) -> int:
            """Half rate renders every other frame; the clip length stays the same."""
            return 2 if self.performance_mode == "half" else 1

        def _animation_interval_ms(self) -> int:
            if self.performance_mode == "static":
                # Nothing animates; a slow poll still expires pulses and overlays.
                return 100
            if self.reduced_motion:
                return 40
            # Sub-frame poll: a once-per-frame timer turns one early delivery into a whole-frame hitch.
            return max(8, min(30, round(self.model.active_clip.frame_ms * self.model.frame_rate_divisor / 3)))

        def _rearm_animation_interval(self) -> None:
            wanted = self._animation_interval_ms()
            if self.animation_timer.interval() != wanted:
                self.animation_timer.setInterval(wanted)

        def _pixmap(self, frame: str) -> QPixmap:
            cached = self.decoded_frames.get(frame)
            if cached is not None:
                self.decoded_frames.move_to_end(frame)
                return cached
            source = self.frame_sources.get(frame)
            if source is None:
                base = self.assets_root / "pet" if not frame.startswith("extras/") else self.assets_root
                try:
                    source = (base / frame).read_bytes()
                except OSError as error:
                    raise RuntimeError(f"Unable to load Qiling frame: {frame}") from error
                self.frame_sources[frame] = source
            pixmap = QPixmap()
            if not pixmap.loadFromData(source, "WEBP"):
                raise RuntimeError(f"Unable to load Qiling frame: {frame}")
            self.decoded_frames[frame] = pixmap
            while len(self.decoded_frames) > DECODED_FRAME_CACHE:
                self.decoded_frames.popitem(last=False)
            return pixmap

        def _tick(self) -> None:
            now_ms = self._now_ms()
            elapsed_ms = max(0, now_ms - self.last_tick_ms)
            self.last_tick_ms = now_ms
            if not self.dragging:
                self._advance_throw(elapsed_ms)
            self._maybe_sleep(now_ms)
            self._maybe_deep_think(now_ms)
            self._maybe_baifan(now_ms)
            self._todo_poll(now_ms)
            had_pulse = self.model.pulse_state is not None
            previous_frame = self.model.frame
            previous_clip = self.model.active_clip_name
            model_elapsed = 0 if self.reduced_motion or self.performance_mode == "static" else elapsed_ms
            self.model.advance(model_elapsed, now_ms)
            self._sync_frame_transition(previous_frame, previous_clip)
            if had_pulse and self.model.pulse_state is None:
                self.display_state = self.model.base_state
            if self.overlay_deadline_ms is not None and now_ms >= self.overlay_deadline_ms:
                self._clear_overlay()
            self._advance_wander(now_ms, elapsed_ms)
            self._rearm_animation_interval()
            self.update()

        def _play_idle_micro(self) -> None:
            if self.reduced_motion or self.performance_mode == "static" or self.asleep:
                return
            previous_frame = self.model.frame
            previous_clip = self.model.active_clip_name
            if self._try_extras():
                self._sync_frame_transition(previous_frame, previous_clip)
                self.update()
                self._schedule_micro()
                return
            self.model.play_idle_micro(random.randrange(max(1, len(self.model.idle_micro_clips))))
            self._sync_frame_transition(previous_frame, previous_clip)
            self.update()
            self._schedule_micro()

        def _try_extras(self) -> bool:
            """Try the idle-triggered extras pools, largest idle threshold first.

            Returns True when a clip started playing, so the caller can skip the
            ordinary idle micro animation for this tick.
            """
            if not self.extras_enabled or not self.model.pools:
                return False
            # The rice gag owns the stage while it runs.
            if self.baifan_stage is not None:
                return False
            now_ms = self._now_ms()
            idle_ms = now_ms - self.last_busy_ms if self.last_busy_ms else 0
            today = time.strftime("%Y-%m-%d")
            # Every idle-triggered pool takes part, longest idle threshold first
            # so the "I have been alone for a while" animations get their turn
            # before the quick micro ones. dsh-pet does the same with weights.
            categories = sorted(
                (
                    name
                    for name, rule in self.model.triggers.items()
                    if rule.get("mode") == "idle" and name in self.model.pools
                ),
                key=lambda name: -int(self.model.triggers[name].get("idleSec", 0)),
            )
            for category in categories:
                key = self.model.pick_extra(category, now_ms, today, idle_ms)
                if key and self.model.play_extra(key, now_ms, today):
                    return True
            return False

        # ------------------------------------------------------------- sleep
        def _maybe_sleep(self, now_ms: int) -> None:
            """Doze off after a long quiet stretch; a click wakes it up."""
            if self.asleep:
                if self.model.overlay_clip_name is None:
                    self._set_sleep_clip(now_ms, SLEEP_LOOP_CLIP)
                return
            if not self.extras_enabled:
                return
            if self.model.base_state not in {"IDLE", "DISCONNECTED"}:
                return
            if self.last_busy_ms and now_ms - self.last_busy_ms < SLEEP_AFTER_IDLE_MS:
                return
            if self.model.overlay_clip_name is not None:
                return
            if SLEEP_START_CLIP not in self.model.clips:
                return
            self.asleep = True
            self.throw_vx = 0.0
            self.throw_vy = 0.0
            self._set_sleep_clip(now_ms, SLEEP_START_CLIP)

        def _set_sleep_clip(self, now_ms: int, clip: str) -> None:
            if clip not in self.model.clips:
                return
            self.model.force_extra(clip, now_ms, time.strftime("%Y-%m-%d"))
            self.display_state = self.model.base_state

        def _wake_up(self) -> None:
            if not self.asleep:
                return
            self.asleep = False
            now_ms = self._now_ms()
            self.last_busy_ms = now_ms
            if SLEEP_END_CLIP in self.model.clips:
                self._set_sleep_clip(now_ms, SLEEP_END_CLIP)
            self._schedule_micro()
            self.update()

        # --------------------------------------------------------- deep thinking
        def _maybe_deep_think(self, now_ms: int) -> None:
            """After a minute of reasoning, switch to the muttering pose."""
            if not self.extras_enabled or not self.thinking_since_ms:
                return
            if self.model.base_state != "THINKING":
                return
            if now_ms - self.thinking_since_ms < DEEP_THINK_AFTER_MS:
                return
            if DEEP_THINK_CLIP not in self.model.clips:
                return
            if self.model.state_map.get("THINKING") == DEEP_THINK_CLIP:
                return
            self.model.state_map["THINKING"] = DEEP_THINK_CLIP
            previous_frame = self.model.frame
            previous_clip = self.model.active_clip_name
            self.model.apply_state("THINKING", self.model.base_activity)
            self._sync_frame_transition(previous_frame, previous_clip)
            self.update()

        def _play_impact(self) -> None:
            """A hard throw that hits a screen edge plays the dizzy reaction."""
            if not self.extras_enabled or IMPACT_CLIP not in self.model.clips:
                return
            if self.model.overlay_clip_name is not None:
                return
            if self.model.force_extra(IMPACT_CLIP, self._now_ms(), time.strftime("%Y-%m-%d")):
                self.display_state = self.model.base_state
                self.update()

        # --------------------------------------------------------------- baifan
        def _maybe_baifan(self, now_ms: int) -> None:
            """Run the "eat plain rice" gag once in a while while idle."""
            if not self.extras_enabled or self.asleep:
                return
            if self.model.base_state != "IDLE":
                return
            if self.baifan_stage is not None:
                # Advance once the current step has played out completely.
                if self.model.overlay_clip_name is not None:
                    return
                self.baifan_stage += 1
                if self.baifan_stage >= len(BAIFAN_STEPS):
                    self.baifan_stage = None
                    self._schedule_micro()
                    return
                self._play_baifan_step(now_ms)
                return
            if self.model.overlay_clip_name is not None:
                return
            idle_ms = now_ms - self.last_busy_ms if self.last_busy_ms else 0
            if idle_ms < BAIFAN_AFTER_IDLE_MS:
                return
            if self.last_baifan_ms and now_ms - self.last_baifan_ms < BAIFAN_COOLDOWN_MS:
                return
            if random.random() >= BAIFAN_CHANCE:
                return
            self.baifan_stage = 0
            self.last_baifan_ms = now_ms
            self._play_baifan_step(now_ms)

        def _play_baifan_step(self, now_ms: int) -> None:
            step = self.baifan_stage or 0
            if step >= len(BAIFAN_STEPS):
                self.baifan_stage = None
                return
            clip = BAIFAN_STEPS[step]
            if clip not in self.model.clips:
                self.baifan_stage = None
                return
            if self.model.force_extra(clip, now_ms, time.strftime("%Y-%m-%d")):
                self.display_state = self.model.base_state
                self.update()
            else:
                self.baifan_stage = None

        # --------------------------------------------------------------- todos
        def _todo_save(self) -> None:
            self.todos = sort_todos(self.todos)[:TODO_MAX_ITEMS]
            try:
                save_todos(self.todos_path, self.todos)
            except OSError as error:
                print(f"Unable to save todos: {error}", file=sys.stderr)

        def _todo_add(self, text: str, due_ms: int | None) -> None:
            value = str(text or "").strip()[:TODO_MAX_TEXT]
            if not value:
                return
            self.todos.append({
                "id": uuid.uuid4().hex,
                "text": value,
                "due": due_ms,
                "done": False,
                "createdAt": self._now_ms(),
                "alertAtMs": 0,
            })
            self._todo_save()
            self._sync_bubble_size()
            self.update()

        def _todo_toggle(self, todo_id: str) -> None:
            for item in self.todos:
                if item.get("id") == todo_id:
                    item["done"] = not item.get("done")
                    item["alertAtMs"] = 0
                    break
            self._todo_save()
            self.update()

        def _todo_remove(self, todo_id: str) -> None:
            self.todos = [item for item in self.todos if item.get("id") != todo_id]
            self._todo_save()
            self._sync_bubble_size()
            self.update()

        def _todo_add_dialog(self) -> None:
            text, accepted = QInputDialog.getText(self, "添加待办", "要做什么？")
            if not accepted or not str(text).strip():
                return
            due_text, due_accepted = QInputDialog.getText(
                self, "到期时间（可留空）", "格式 MM-DD HH:MM，或 HH:MM 表示今天"
            )
            due_ms = parse_todo_due(str(due_text)) if due_accepted else None
            self._todo_add(str(text), due_ms)
            self.todo_panel_open = True
            self._sync_bubble_size()
            self.update()

        def _todo_poll(self, now_ms: int) -> None:
            """Nudge due items on a schedule that tightens as the deadline nears."""
            if now_ms - self.todo_last_poll_ms < TODO_ALERT_POLL_MS:
                return
            self.todo_last_poll_ms = now_ms
            if not self.todos:
                return
            ready = []
            changed = False
            for item in self.todos:
                if item.get("done") or not item.get("due"):
                    continue
                remaining = int(item["due"]) - now_ms
                interval = todo_alert_interval_ms(remaining)
                if interval is None:
                    continue
                last = int(item.get("alertAtMs") or 0)
                if last and now_ms - last < interval:
                    continue
                item["alertAtMs"] = now_ms
                changed = True
                ready.append(item)
            if changed:
                self._todo_save()
            if not ready:
                return
            first = ready[0]
            when = todo_due_label(int(first["due"]), now_ms)
            more = f"，另有 {len(ready) - 1} 条" if len(ready) > 1 else ""
            self._show_overlay(f"待办：{first['text']}", f"{when}{more}", "WAITING", 15000)
            self._sync_bubble_size()
            self.update()

        def _todo_panel_rect(self) -> tuple[int, int, int, int]:
            width = max(1, round(420 * self.bubble_scale))
            height = max(1, self._todo_panel_height())
            pet_width, _ = self._pet_size()
            pet_center_x = self._pet_offset_x(pet_width) + pet_width // 2
            margin = 14
            x = min(max(pet_center_x - width // 2, margin), max(margin, self.width() - width - margin))
            _, pet_y, _, pet_height = self._pet_rect()
            y = bubble_top(pet_y, pet_height, height, self.height())
            return x, y, width, height

        def _draw_todo_panel(self, painter: "QPainter") -> None:
            x, y, width, height = self._todo_panel_rect()
            s = self.bubble_scale
            self._draw_card_background(painter, x, y, width, height, round(30 * s), s)
            self.todo_hit_rows = []
            title_font = QFont("Microsoft YaHei UI")
            title_font.setPointSizeF(11.0 * max(1.0, s))
            title_font.setWeight(QFont.Weight.DemiBold)
            painter.setFont(title_font)
            painter.setPen(QColor("#25282D"))
            painter.drawText(
                x + round(22 * s), y + round(10 * s), width - round(44 * s), round(26 * s),
                Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, "待办事项",
            )
            body_font = QFont("Microsoft YaHei UI")
            body_font.setPointSizeF(9.5 * max(1.0, s))
            painter.setFont(body_font)
            row_height = round(30 * s)
            top = y + round(46 * s)
            now_ms = self._now_ms()
            if not self.todos:
                painter.setPen(QColor("#8A8F98"))
                painter.drawText(
                    x + round(22 * s), top + round(4 * s), width - round(44 * s), row_height,
                    Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter,
                    "还没有待办，右键「添加待办」",
                )
            for index, item in enumerate(self.todos[:5]):
                row_y = top + index * row_height
                box = round(14 * s)
                mark_x = x + round(22 * s)
                mark_y = row_y + max(0, (row_height - box) // 2)
                painter.setPen(QPen(QColor("#9AA1AB"), 1.4))
                painter.setBrush(QColor("#12B85A") if item.get("done") else Qt.BrushStyle.NoBrush)
                painter.drawEllipse(mark_x, mark_y, box, box)
                if item.get("done"):
                    painter.setPen(QColor("#9AA1AB"))
                    font = QFont(body_font)
                    font.setStrikeOut(True)
                    painter.setFont(font)
                else:
                    painter.setPen(QColor("#25282D"))
                    painter.setFont(body_font)
                text_w = max(20, width - (mark_x - x) - box - round(30 * s))
                label = item["text"]
                if item.get("due"):
                    label = f"{label}  ·  {todo_due_label(int(item['due']), now_ms)}"
                painter.drawText(
                    mark_x + box + round(10 * s), row_y, text_w, row_height,
                    Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter,
                    QFontMetrics(painter.font()).elidedText(label, Qt.TextElideMode.ElideRight, text_w),
                )
                self.todo_hit_rows.append(
                    (float(mark_x - round(6 * s)), float(row_y), float(width - round(30 * s)), float(row_height), item["id"])
                )
            painter.setFont(body_font)
            painter.setPen(QColor("#9AA1AB"))
            painter.drawText(
                x + round(22 * s), y + height - round(30 * s), width - round(44 * s), round(22 * s),
                Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter,
                "点一下勾选 · 双击条目删除 · D 关闭",
            )

        def _todo_hit_test(self, pos: Any) -> str | None:
            px, py = float(pos.x()), float(pos.y())
            for row_x, row_y, row_w, row_h, todo_id in self.todo_hit_rows:
                if row_x <= px <= row_x + row_w and row_y <= py <= row_y + row_h:
                    return todo_id
            return None

        # ------------------------------------------------------------- throw physics
        def _advance_throw(self, elapsed_ms: int) -> None:
            """Carry the pet out of a fast drag, then let gravity settle it."""
            if elapsed_ms <= 0:
                return
            if self.throw_vx == 0.0 and self.throw_vy == 0.0:
                return
            dt = elapsed_ms / 1000.0
            self.throw_vy += 2400.0 * dt
            self.throw_vx *= 0.995
            pet_width, pet_height = self._pet_size()
            next_x = self.pet_x + self.throw_vx * dt
            next_y = self.pet_y + self.throw_vy * dt
            geometry = self._screen_geometry_at(int(next_x), int(next_y))
            if geometry is not None:
                left, top = geometry.x(), geometry.y()
                right, bottom = left + geometry.width(), top + geometry.height()
                hit = False
                if next_x < left:
                    next_x = left
                    self.throw_vx = -self.throw_vx * 0.45
                    hit = True
                elif next_x + pet_width > right:
                    next_x = right - pet_width
                    self.throw_vx = -self.throw_vx * 0.45
                    hit = True
                if next_y + pet_height > bottom:
                    next_y = bottom - pet_height
                    self.throw_vy = -abs(self.throw_vy) * 0.35
                    self.throw_vx *= 0.6
                    hit = True
                elif next_y < top:
                    next_y = top
                    self.throw_vy = abs(self.throw_vy) * 0.3
                    hit = True
                if hit and abs(self.throw_vx) + abs(self.throw_vy) > IMPACT_MIN_SPEED:
                    self._play_impact()
            self._move_to_pet(int(next_x), int(next_y))
            if abs(self.throw_vx) < 12 and abs(self.throw_vy) < 12:
                self.throw_vx = 0.0
                self.throw_vy = 0.0
                self._save_layout()

        # ---------------------------------------------------------------- wander
        def _advance_wander(self, now_ms: int, elapsed_ms: int) -> None:
            """Walk the character while a plan is active; arm the next walk when idle."""
            if self.asleep:
                if self.wander_plan is not None:
                    self._finish_wander(save=True)
                return
            if self.wander_plan is not None:
                interrupted = (
                    self.dragging
                    or self.model.base_state != "IDLE"
                    or self.model.overlay_clip_name not in MOVE_CLIPS
                )
                if interrupted:
                    self._finish_wander(save=True)
                    return
                if self.wander_target_x is None:
                    self._finish_wander(save=False)
                    return
                if elapsed_ms > 0:
                    next_x = wander.step_towards(
                        self.pet_x, self.wander_target_x,
                        self.wander_plan.speed_px_per_s, elapsed_ms,
                    )
                    if next_x != self.pet_x:
                        self.pet_x = next_x
                        self._move_to_pet(self.pet_x, self.pet_y)
                if self.pet_x == self.wander_target_x:
                    self._finish_wander(save=True)
                return

            if not self.wander_enabled or self.reduced_motion or self.performance_mode == "static":
                return
            if snapshot_path is not None or self.dragging:
                return
            if self.model.base_state != "IDLE" or self.model.overlay_clip_name is not None:
                return
            if not self.wander_timer.isActive():
                self.wander_timer.start(wander.next_interval_ms(self.activity_level, random))

        def _maybe_wander(self) -> None:
            if not self.wander_enabled or self.reduced_motion or self.performance_mode == "static":
                return
            if snapshot_path is not None or self.dragging:
                return
            if self.model.base_state != "IDLE" or self.model.overlay_clip_name is not None:
                self.wander_timer.start(2000)
                return
            geometry = self._screen_geometry_at(self.pet_x, self.pet_y)
            if geometry is None:
                return
            pet_width, _ = self._pet_size()
            plan = wander.plan_wander(
                now_ms=self._now_ms(),
                last_wander_ms=None,  # the timer above owns the interval
                interval_ms=0,
                pet_x=self.pet_x,
                pet_width=pet_width,
                screen_width=geometry.width(),
                rng=random,
            )
            if plan is None:
                self.wander_timer.start(wander.next_interval_ms(self.activity_level, random))
                return
            # The shipped walk clips carry the facing direction themselves; the
            # side-run clip always faces left, so mirror it by hand when the walk
            # goes right. Either way the edge-snap mirror is dropped for the walk.
            move_clip = plan.clip_name
            variants = [
                clip for clip in MOVE_RUN_CLIPS if clip in self.model.clips
            ] if self.extras_enabled else []
            if variants:
                move_clip = random.choice(variants)
                plan = wander.WanderPlan(
                    direction=plan.direction,
                    distance_px=plan.distance_px,
                    speed_px_per_s=RUN_SPEED_PX_PER_S,
                )
                self.flipped = plan.direction > 0
            elif self.flipped:
                self.flipped = False
            self.update()
            if not self._play_model_overlay(move_clip, allow_fade=False):
                self.wander_timer.start(wander.next_interval_ms(self.activity_level, random))
                return
            self.wander_plan = plan
            self.wander_target_x = self.pet_x + plan.direction * plan.distance_px
            self.last_wander_ms = self._now_ms()
            self.last_tick_ms = self._now_ms()
            self.update()

        def _finish_wander(self, *, save: bool) -> None:
            if self.wander_plan is None:
                return
            self.wander_plan = None
            self.wander_target_x = None
            if self.model.overlay_clip_name in MOVE_CLIPS:
                previous_frame = self.model.frame
                previous_clip = self.model.active_clip_name
                self.model.clear_overlay()
                self._sync_frame_transition(previous_frame, previous_clip)
            if save:
                self._save_layout()
            self.update()
            self.wander_timer.start(wander.next_interval_ms(self.activity_level, random))

        def _sync_frame_transition(
            self,
            previous_frame: str,
            previous_clip: str,
            *,
            allow_fade: bool = True,
        ) -> None:
            current_frame = self.model.frame
            if current_frame == previous_frame:
                return
            # Preserve an in-progress clip fade while its new video advances.
            if allow_fade and previous_clip == self.model.active_clip_name:
                return
            duration = crossfade_duration(previous_clip, self.model.active_clip_name) if allow_fade else None
            if duration is None:
                self.fade_from_pixmap = None
                return
            self.fade_from_pixmap = (
                self._pixmap(previous_frame) if previous_frame in self.frame_sources else None
            )
            self.fade_started = time.monotonic()
            self.fade_duration = duration

        def _play_model_overlay(
            self,
            clip_name: str,
            *,
            allow_fade: bool = True,
            repaint: bool = True,
        ) -> bool:
            previous_frame = self.model.frame
            previous_clip = self.model.active_clip_name
            if not self.model.play_overlay(clip_name):
                return False
            self._sync_frame_transition(previous_frame, previous_clip, allow_fade=allow_fade)
            if repaint:
                self.update()
            return True

        def _begin_drag(self) -> None:
            if self.dragging:
                return
            self.dragging = True
            self.micro_timer.stop()
            played = self._play_model_overlay("dragging", allow_fade=False, repaint=False)
            if not played:
                self.animation_timer.stop()
                return
            clip = self.model.active_clip
            if self.reduced_motion or not clip.loop:
                self.animation_timer.stop()
            else:
                self.last_tick_ms = self._now_ms()
                self.animation_timer.start(self._animation_interval_ms())

        def _finish_drag(self) -> None:
            if not self.dragging:
                return
            now_ms = self._now_ms()
            previous_frame = self.model.frame
            previous_clip = self.model.active_clip_name
            # Expire an underlying pulse before revealing it after a long drag.
            self.model.advance(0, now_ms)
            if self.reduced_motion or not self.model.play_overlay("dragging_release"):
                self.model.clear_overlay()
            self._sync_frame_transition(previous_frame, previous_clip, allow_fade=False)
            self.dragging = False
            self.last_tick_ms = now_ms
            self.animation_timer.start(self._animation_interval_ms())
            if not self.reduced_motion:
                self._schedule_micro()

        def _schedule_micro(self) -> None:
            if self.reduced_motion or self.performance_mode == "static":
                self.micro_timer.stop()
                return
            lower, upper = self.model.idle_micro_interval(self.activity_level)
            self.micro_timer.start(self.model.overlay_remaining_ms + random.randint(lower, upper))

        def _bubble_visible(self) -> bool:
            if self.bubble_mode == "hidden":
                return False
            if self.bubble_mode == "always":
                return True
            if len(self.tasks) >= 2:
                return any(task.get("state") in self.bubble_states for task in self.tasks)
            state = self.overlay_state or self.status_state or self.model.base_state or "IDLE"
            return state in self.bubble_states

        def _sync_bubble_size(self) -> None:
            old_size = (self.width(), self.height())
            self._apply_window_size()
            if (self.width(), self.height()) != old_size:
                self._move_to_pet(self.pet_x, self.pet_y)

        def _todo_panel_height(self) -> int:
            rows = max(1, min(len(self.todos), 5))
            return round((54 + rows * 30 + 34) * self.bubble_scale)

        def _reserved_height(self) -> int:
            """Space the window keeps free above (or below) the character.

            The to-do panel is taller than the status card, so an open panel
            has to reserve its own height: sized for the card alone, the panel
            gets clamped onto the character and the pet paints over it.
            """
            if self.todo_panel_open:
                return self._todo_panel_height()
            return self._card_height() if self._bubble_visible() else 0

        def _apply_window_size(self) -> None:
            pet_width = round(int(manifest["maxFrameWidth"]) * self.scale)
            pet_height = round(int(manifest["maxFrameHeight"]) * self.scale)
            reserved = self._reserved_height()
            if reserved > 0:
                bubble_width = round(420 * self.bubble_scale)
                self.setFixedSize(max(pet_width + 50, bubble_width + 28), pet_height + reserved + 34)
            else:
                self.setFixedSize(pet_width + 50, pet_height + 26)

        def _screen_geometry_at(self, x: int, y: int):
            screen = QApplication.screenAt(QPoint(x, y)) or QApplication.primaryScreen()
            if screen is None:
                return None
            return screen.availableGeometry()

        def _pet_size(self) -> tuple[int, int]:
            return (
                round(int(manifest["maxFrameWidth"]) * self.scale),
                round(int(manifest["maxFrameHeight"]) * self.scale),
            )

        def _move_to_pet(self, pet_x: int, pet_y: int) -> None:
            """Resize or move the container around the character's anchor."""
            geometry = self._screen_geometry_at(pet_x, pet_y)
            screen = (geometry.x(), geometry.y(), geometry.width(), geometry.height()) if geometry is not None else None
            window_x, window_y, self.pet_x, self.pet_y = position_window(
                (pet_x, pet_y), self._pet_size(), (self.width(), self.height()), screen,
                self._reserved_height(),
            )
            self.move(window_x, window_y)
            self.update()

        def _pet_offset_x(self, pet_width: int) -> int:
            return min(max(self.pet_x - self.x(), 0), self.width() - pet_width)

        def _pet_rect(self) -> tuple[int, int, int, int]:
            pet_width, pet_height = self._pet_size()
            offset_y = min(max(self.pet_y - self.y(), 0), self.height() - pet_height)
            return self._pet_offset_x(pet_width), offset_y, pet_width, pet_height

        def _bubble_rect(self) -> tuple[int, int, int, int]:
            card_width = round(420 * self.bubble_scale)
            card_height = self._card_height()
            pet_width, _ = self._pet_size()
            pet_center_x = self._pet_offset_x(pet_width) + pet_width // 2
            margin = 14
            card_x = pet_center_x - card_width // 2
            min_x = margin
            max_x = self.width() - card_width - margin
            if max_x < min_x:
                max_x = min_x
            card_x = min(max(card_x, min_x), max_x)
            _, pet_y, _, pet_height = self._pet_rect()
            card_y = bubble_top(pet_y, pet_height, card_height, self.height())
            return card_x, card_y, card_width, card_height

        def _restore_visible_position(self) -> None:
            pet_width, pet_height = self._pet_size()
            top_offset = self.height() - pet_height - 8
            center_offset = (self.width() - pet_width) // 2
            saved_pet_x = self.layout.get("petX")
            saved_pet_y = self.layout.get("petY")
            if isinstance(saved_pet_x, int) and isinstance(saved_pet_y, int):
                pet_x, pet_y = saved_pet_x, saved_pet_y
            else:
                saved_x = self.layout.get("x")
                saved_y = self.layout.get("y")
                if isinstance(saved_x, int) and isinstance(saved_y, int):
                    # Legacy layouts stored the window position.  Recreate the
                    # pet position that the old centered layout would have had.
                    pet_x = saved_x + center_offset
                    pet_y = saved_y + top_offset
                else:
                    geometry = self._screen_geometry_at(self.x() + self.width() // 2, self.y() + self.height() // 2)
                    if geometry is None:
                        return
                    pet_x = geometry.right() - pet_width - 24
                    pet_y = geometry.bottom() - pet_height - 24
            self._move_to_pet(pet_x, pet_y)

        def _snap_to_edges(self) -> None:
            pet_width, pet_height = self._pet_size()
            center_x = self.pet_x + pet_width // 2
            center_y = self.pet_y + pet_height // 2
            geometry = self._screen_geometry_at(center_x, center_y)
            if geometry is None:
                return
            screen = (geometry.x(), geometry.y(), geometry.width(), geometry.height())
            pet_x, pet_y, flipped = snap_to_edges(
                (self.pet_x, self.pet_y),
                (pet_width, pet_height),
                screen,
                round(26 * self.scale),
            )
            self.flipped = flipped
            self._move_to_pet(pet_x, pet_y)

        def _save_layout(self) -> None:
            self.layout = {
                "version": 1,
                "x": self.x(),
                "y": self.y(),
                "petX": self.pet_x,
                "petY": self.pet_y,
                "scale": self.scale,
                "bubbleScale": self.bubble_scale,
                "reducedMotion": self.reduced_motion,
                "bubbleMode": self.bubble_mode,
                "bubbleStates": self.bubble_states,
                "flipped": self.flipped,
            }
            try:
                save_layout(self.layout_path, self.layout)
            except OSError as error:
                print(f"Unable to save Qiling layout: {error}", file=sys.stderr)

        def _save_snapshot(self) -> None:
            if snapshot_path is None or self.snapshot_saved:
                return
            snapshot_path.parent.mkdir(parents=True, exist_ok=True)
            self.snapshot_saved = self.grab().save(str(snapshot_path), "PNG")

        def _show_status(self, message: str, detail: str, state: str, ttl_ms: int | None) -> None:
            self.status_message = message
            self.status_detail = detail
            self.status_state = state
            self.status_deadline_ms = None if ttl_ms is None else self._now_ms() + ttl_ms

        def _show_overlay(self, message: str, detail: str, state: str, ttl_ms: int) -> None:
            self.overlay_message = message
            self.overlay_detail = detail or self.status_detail
            self.overlay_state = state
            self.overlay_deadline_ms = self._now_ms() + ttl_ms

        def _clear_overlay(self) -> None:
            self.overlay_message = ""
            self.overlay_detail = ""
            self.overlay_state = None
            self.overlay_deadline_ms = None

        @staticmethod
        def _now_ms() -> int:
            return int(time.monotonic() * 1000)

        def _current_card(self) -> tuple[str, str, str] | None:
            now_ms = self._now_ms()
            if self.overlay_message and (
                self.overlay_deadline_ms is None or now_ms < self.overlay_deadline_ms
            ):
                return self.overlay_message, self.overlay_detail, self.overlay_state or self.status_state
            if self.status_message and (
                self.status_deadline_ms is None or now_ms < self.status_deadline_ms
            ):
                return self.status_message, self.status_detail, self.status_state
            if self.balance_summary:
                return "器灵陪你待命", "DSH · 等待下一次任务", "IDLE"
            return None

        @staticmethod
        def _status_colors(state: str) -> tuple[QColor, QColor]:
            return {
                "SUCCESS": (QColor("#D9F7E4"), QColor("#12B85A")),
                "ERROR": (QColor("#FDE3E3"), QColor("#E5484D")),
                "WAITING": (QColor("#FFF0CE"), QColor("#D88A00")),
                "THINKING": (QColor("#E2ECFF"), QColor("#4C78E8")),
                "WORKING": (QColor("#DDEBFF"), QColor("#3478F6")),
                "DISCONNECTED": (QColor("#ECEEF1"), QColor("#7B818A")),
            }.get(state, (QColor("#ECEEF1"), QColor("#747A84")))

        def _draw_status_icon(self, painter: QPainter, state: str, center_x: int, center_y: int) -> None:
            background, foreground = self._status_colors(state)
            radius = 23
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(background)
            painter.drawEllipse(center_x - radius, center_y - radius, radius * 2, radius * 2)
            pen = QPen(foreground, 3)
            pen.setCapStyle(Qt.PenCapStyle.RoundCap)
            pen.setJoinStyle(Qt.PenJoinStyle.RoundJoin)
            painter.setPen(pen)
            painter.setBrush(Qt.BrushStyle.NoBrush)
            if state == "SUCCESS":
                painter.drawLine(center_x - 10, center_y, center_x - 3, center_y + 8)
                painter.drawLine(center_x - 3, center_y + 8, center_x + 12, center_y - 10)
            elif state == "ERROR":
                painter.drawLine(center_x - 8, center_y - 8, center_x + 8, center_y + 8)
                painter.drawLine(center_x + 8, center_y - 8, center_x - 8, center_y + 8)
            elif state == "WAITING":
                painter.drawLine(center_x, center_y - 10, center_x, center_y + 3)
                painter.setBrush(foreground)
                painter.drawEllipse(center_x - 2, center_y + 9, 4, 4)
            elif state in {"THINKING", "WORKING"}:
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(foreground)
                for offset in (-9, 0, 9):
                    painter.drawEllipse(center_x + offset - 3, center_y - 3, 6, 6)
            else:
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(foreground)
                painter.drawEllipse(center_x - 5, center_y - 5, 10, 10)

        def _card_height(self) -> int:
            footer = 28 if self.balance_summary else 0
            if len(self.tasks) >= 2:
                rows = min(len(self.tasks), 3)
                return round((58 + rows * 26 + footer) * self.bubble_scale)
            return round((84 + footer) * self.bubble_scale)

        def _draw_card_background(
            self,
            painter: QPainter,
            card_x: int,
            card_y: int,
            card_width: int,
            card_height: int,
            corner_radius: int,
            s: float,
        ) -> None:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(17, 24, 39, 13))
            painter.drawRoundedRect(
                card_x + 1, card_y + round(13 * s), card_width - 2, card_height,
                corner_radius, corner_radius,
            )
            painter.setBrush(QColor(17, 24, 39, 18))
            painter.drawRoundedRect(
                card_x, card_y + round(7 * s), card_width, card_height,
                corner_radius, corner_radius,
            )
            painter.setPen(QPen(QColor(218, 221, 226, 205), 1))
            painter.setBrush(QColor(252, 252, 253, 248))
            painter.drawRoundedRect(
                card_x, card_y, card_width, card_height,
                corner_radius, corner_radius,
            )

        def _draw_multi_task_card(
            self,
            painter: QPainter,
            card_x: int,
            card_y: int,
            card_width: int,
            card_height: int,
            s: float,
        ) -> None:
            title_font = QFont("Microsoft YaHei UI")
            title_font.setPointSizeF(11.0 * max(1.0, s))
            title_font.setWeight(QFont.Weight.DemiBold)
            detail_font = QFont("Microsoft YaHei UI")
            detail_font.setPointSizeF(9.0 * max(1.0, s))
            text_x = card_x + round(16 * s)
            text_width = max(40, card_width - round(32 * s))
            painter.setFont(title_font)
            painter.setPen(QColor("#25282D"))
            title = f"{len(self.tasks)} 个任务进行中"
            painter.drawText(
                text_x,
                card_y + round(10 * s),
                text_width,
                max(12, round(22 * s)),
                Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter,
                QFontMetrics(title_font).elidedText(title, Qt.TextElideMode.ElideRight, text_width),
            )
            painter.setFont(detail_font)
            for index, task in enumerate(self.tasks[:3]):
                row_y = card_y + round((36 + index * 24) * s)
                state = str(task.get("state", "IDLE"))
                state_label = self.LABELS.get(state, state)
                label = task.get("project") or task.get("task") or task.get("message") or state_label
                line = f"{state_label} · {label}"
                _, foreground = self._status_colors(state)
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(foreground)
                painter.drawEllipse(text_x, row_y + round(4 * s), round(8 * s), round(8 * s))
                painter.setPen(QColor("#747981"))
                painter.drawText(
                    text_x + round(14 * s),
                    row_y,
                    text_width - round(14 * s),
                    max(12, round(20 * s)),
                    Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter,
                    QFontMetrics(detail_font).elidedText(line, Qt.TextElideMode.ElideRight, text_width - round(14 * s)),
                )
            if len(self.tasks) > 3:
                more = f"还有 {len(self.tasks) - 3} 个任务…"
                painter.setPen(QColor("#9AA0A6"))
                painter.drawText(
                    text_x + round(14 * s),
                    card_y + round((36 + 3 * 24) * s),
                    text_width,
                    max(12, round(20 * s)),
                    Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter,
                    more,
                )

        SOUND_FILES = {"SUCCESS": "success.wav", "ERROR": "error.wav", "APPROVAL": "approval.wav"}

        def _notify_alert(self, state: str) -> None:
            if self.sound_enabled and state in self.sound_states:
                played = False
                if sys.platform == "win32":
                    try:
                        import winsound

                        sound_name = self.SOUND_FILES.get(state, "error.wav")
                        sound_path = bundle_root() / "assets" / "sounds" / sound_name
                        winsound.PlaySound(
                            str(sound_path),
                            winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_NODEFAULT,
                        )
                        played = True
                    except (ImportError, OSError, RuntimeError):
                        pass
                if not played:
                    try:
                        QApplication.beep()
                    except Exception:
                        pass

        def paintEvent(self, _event: Any) -> None:
            painter = QPainter(self)
            painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
            # 平滑缩放：放大/缩小时插值，避免锯齿和模糊
            painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
            card = self._current_card() if (self._bubble_visible() and not self.todo_panel_open) else None
            card_x, card_y, card_width, card_height = self._bubble_rect()
            s = self.bubble_scale
            corner_radius = round(30 * s)

            if len(self.tasks) >= 2 and self._bubble_visible() and not self.todo_panel_open:
                self._draw_card_background(painter, card_x, card_y, card_width, card_height, corner_radius, s)
                self._draw_multi_task_card(painter, card_x, card_y, card_width, card_height, s)
            elif card:
                title, detail, card_state = card
                self._draw_card_background(painter, card_x, card_y, card_width, card_height, corner_radius, s)
                icon_center_x = card_x + card_width - round(39 * s)
                icon_center_y = card_y + round(42 * s)
                painter.save()
                painter.translate(icon_center_x, icon_center_y)
                painter.scale(s, s)
                painter.translate(-icon_center_x, -icon_center_y)
                self._draw_status_icon(painter, card_state, icon_center_x, icon_center_y)
                painter.restore()

                text_x = card_x + round(24 * s)
                text_width = max(40, card_width - round(102 * s))
                title_font = QFont("Microsoft YaHei UI")
                title_font.setPointSizeF(11.0 * max(1.0, s))
                title_font.setWeight(QFont.Weight.DemiBold)
                detail_font = QFont("Microsoft YaHei UI")
                detail_font.setPointSizeF(9.0 * max(1.0, s))
                painter.setFont(title_font)
                painter.setPen(QColor("#25282D"))
                title_text = QFontMetrics(title_font).elidedText(
                    title,
                    Qt.TextElideMode.ElideRight,
                    text_width,
                )
                painter.drawText(
                    text_x,
                    card_y + round(15 * s),
                    text_width,
                    max(12, round(27 * s)),
                    Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter,
                    title_text,
                )
                painter.setFont(detail_font)
                painter.setPen(QColor("#747981"))
                detail_text = QFontMetrics(detail_font).elidedText(
                    detail,
                    Qt.TextElideMode.ElideRight,
                    text_width,
                )
                painter.drawText(
                    text_x,
                    card_y + round(43 * s),
                    text_width,
                    max(12, round(24 * s)),
                    Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter,
                    detail_text,
                )

            if self.balance_summary and self._bubble_visible() and not self.todo_panel_open:
                balance_font = QFont("Microsoft YaHei UI")
                balance_font.setPointSizeF(9.0 * max(1.0, s))
                painter.setFont(balance_font)
                painter.setPen(QColor("#53616F"))
                text_width = card_width - round(32 * s)
                text = QFontMetrics(balance_font).elidedText(self.balance_summary, Qt.TextElideMode.ElideRight, text_width)
                painter.drawText(card_x + round(16 * s), card_y + card_height - round(31 * s),
                                 text_width, round(23 * s), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, text)

            pixmap = self._pixmap(self.model.frame)

            fade_alpha = 1.0
            if self.fade_from_pixmap is not None and not self.fade_from_pixmap.isNull():
                fade_elapsed = time.monotonic() - self.fade_started
                if fade_elapsed < self.fade_duration:
                    fade_alpha = min(1.0, (fade_elapsed / self.fade_duration) ** 0.7)
                else:
                    self.fade_from_pixmap = None

            def draw_pet(pix: QPixmap, alpha: float) -> None:
                # Draw at the manifest canvas size, not the pixmap's own size:
                # extras clips are authored at 320 px, so scaling by their own
                # width would shrink the character whenever one plays.
                pet_width, pet_height = self._pet_size()
                pw = pet_width
                ph = pet_height
                x, y, _, _ = self._pet_rect()
                painter.save()
                painter.setOpacity(alpha)
                if self.flipped:
                    # Mirror the character around its own rectangle; the status
                    # card stays readable and unflipped.
                    painter.translate(2 * x + pw, 0)
                    painter.scale(-1, 1)
                painter.drawPixmap(QRectF(x, y, pw, ph), pix, QRectF(0, 0, pix.width(), pix.height()))
                painter.restore()

            if fade_alpha < 1.0 and self.fade_from_pixmap is not None:
                # Keep the old frame opaque underneath so the pet never flashes transparent.
                draw_pet(self.fade_from_pixmap, 1.0)
            draw_pet(pixmap, fade_alpha)

            # Last, so a clamped panel can never end up under the character.
            if self.todo_panel_open:
                self._draw_todo_panel(painter)

        def mousePressEvent(self, event: QMouseEvent) -> None:
            if event.button() == Qt.MouseButton.LeftButton:
                if self.todo_panel_open:
                    todo_id = self._todo_hit_test(event.position())
                    if todo_id:
                        self._todo_toggle(todo_id)
                        return
                if self.asleep:
                    self._wake_up()
                    return
                self._apply_glove(True)
                self.drag_origin = event.globalPosition().toPoint()
                self.pet_origin = QPoint(self.pet_x, self.pet_y)
                self.dragging = False
                self.throw_vx = 0.0
                self.throw_vy = 0.0
                self.drag_vx = 0.0
                self.drag_vy = 0.0
                self.last_drag_ms = 0
                self.last_drag_x = 0.0
                self.last_drag_y = 0.0

        def mouseMoveEvent(self, event: QMouseEvent) -> None:
            if self.drag_origin is not None and self.pet_origin is not None:
                if not self.dragging and (event.globalPosition().toPoint() - self.drag_origin).manhattanLength() > 5:
                    self._begin_drag()
                pos = event.globalPosition().toPoint()
                delta = pos - self.drag_origin
                self._move_to_pet(self.pet_origin.x() + delta.x(), self.pet_origin.y() + delta.y())
                now_ms = self._now_ms()
                if self.last_drag_ms:
                    dt = (now_ms - self.last_drag_ms) / 1000.0
                    if dt > 0.002:
                        self.drag_vx = (pos.x() - self.last_drag_x) / dt
                        self.drag_vy = (pos.y() - self.last_drag_y) / dt
                self.last_drag_ms = now_ms
                self.last_drag_x = pos.x()
                self.last_drag_y = pos.y()

        def mouseReleaseEvent(self, event: QMouseEvent) -> None:
            if event.button() == Qt.MouseButton.LeftButton:
                if self.dragging:
                    self._finish_drag()
                    speed = (self.drag_vx ** 2 + self.drag_vy ** 2) ** 0.5
                    if speed > 260:
                        # A flick keeps its momentum; edge snapping would eat it.
                        self.throw_vx = self.drag_vx
                        self.throw_vy = self.drag_vy
                    else:
                        self._snap_to_edges()
                    self._save_layout()
                else:
                    self._play_click_interaction(event.position().x(), event.position().y())
            self.drag_origin = None
            self.pet_origin = None
            self.dragging = False
            # The button state is authoritative: restore the open hand if the
            # pointer is still over the pet, or the default arrow otherwise.
            self.glove.pressed = False
            if self.rect().contains(event.position().toPoint()):
                self._apply_glove(False)
            else:
                reset_native_cursor()

        def _play_click_interaction(self, x: float, y: float) -> None:
            pet_x, pet_y, pet_width, pet_height = self._pet_rect()
            relative_x = max(0.0, x - pet_x)
            relative_y = max(0.0, y - pet_y)
            if self.flipped:
                relative_x = pet_width - relative_x
            pool = [clip for clip in REACTION_CLIPS if clip in self.model.clips]
            if self.extras_enabled and pool and random.random() < REACTION_CHANCE:
                clip = random.choice(pool)
                self._play_interaction(clip, REACTION_LINES.get(clip, "……"))
                return
            if relative_y < pet_height * 0.45:
                self._play_interaction("head_pat", "摸摸也不能让我少干活哦~")
            elif relative_x > pet_width * 0.72:
                self._play_interaction("tail", "尾巴不是进度条啦！")
            else:
                self._play_interaction("poke", "戳我干嘛，任务还在跑呢")

        def _play_interaction(self, clip_name: str, message: str) -> None:
            previous_frame, previous_clip = self.model.frame, self.model.active_clip_name
            if not self.reduced_motion and not self.model.play_interaction(clip_name, self._now_ms()):
                return
            self._sync_frame_transition(previous_frame, previous_clip)
            self._show_overlay(message, self.status_detail, self.status_state, 1800)
            self._schedule_micro()
            self.update()

        def mouseDoubleClickEvent(self, event: QMouseEvent) -> None:
            if event.button() == Qt.MouseButton.LeftButton:
                if self.todo_panel_open:
                    todo_id = self._todo_hit_test(event.position())
                    if todo_id:
                        self._todo_remove(todo_id)
                        return
                self._play_interaction("head_pat", "好啦好啦，知道你喜欢我~")

        def keyPressEvent(self, event: "QKeyEvent") -> None:
            if event.key() == Qt.Key.Key_D:
                self.todo_panel_open = not self.todo_panel_open
                self.todo_hit_rows = []
                self._sync_bubble_size()
                self.update()
                return
            super().keyPressEvent(event)

        def contextMenuEvent(self, event: Any) -> None:
            menu = QMenu(self)
            size_menu = menu.addMenu("大小")
            size_actions = {}
            for label, scale in (("迷你", 0.6), ("小", 0.8), ("标准", 1.0), ("大", 1.25)):
                action = size_menu.addAction(label)
                action.setCheckable(True)
                action.setChecked(abs(self.scale - scale) < 0.05)
                size_actions[action] = scale
            bubble_size_menu = menu.addMenu("气泡大小")
            bubble_size_actions = {}
            for label, bubble_scale in (("小", 0.8), ("标准", 1.0), ("大", 1.2)):
                action = bubble_size_menu.addAction(label)
                action.setCheckable(True)
                action.setChecked(abs(self.bubble_scale - bubble_scale) < 0.05)
                bubble_size_actions[action] = bubble_scale
            reduced_action = menu.addAction("减少动态")
            reduced_action.setCheckable(True)
            reduced_action.setChecked(self.reduced_motion)
            todo_action = menu.addAction("待办事项")
            todo_add_action = menu.addAction("添加待办")
            open_webui_action = menu.addAction(self.open_label)
            menu.addSeparator()
            hide_action = menu.addAction("本次隐藏")
            exit_action = menu.addAction("本次关闭")
            selected = menu.exec(event.globalPos())
            if selected in size_actions:
                self.scale = size_actions[selected]
                self._apply_window_size()
                self._move_to_pet(self.pet_x, self.pet_y)
                self._save_layout()
                emit_reply("settings", scale=self.scale)
            elif selected in bubble_size_actions:
                self.bubble_scale = bubble_size_actions[selected]
                self._apply_window_size()
                self._move_to_pet(self.pet_x, self.pet_y)
                self._save_layout()
                emit_reply("settings", bubbleScale=self.bubble_scale)
            elif selected == reduced_action:
                self._set_reduced_motion(reduced_action.isChecked())
                self._save_layout()
                emit_reply("settings", reducedMotion=self.reduced_motion)
                self.update()
            elif selected == todo_action:
                self.todo_panel_open = not self.todo_panel_open
                self.todo_hit_rows = []
                self._sync_bubble_size()
                self.update()
            elif selected == todo_add_action:
                self._todo_add_dialog()
            elif selected == open_webui_action:
                self._open_client()
            elif selected == hide_action:
                self.hide()
            elif selected == exit_action:
                self._save_layout()
                emit_reply("closed", reason="user")
                QApplication.quit()

        def _open_client(self) -> None:
            if not QDesktopServices.openUrl(QUrl(self.webui_url)):
                print("Unable to open the configured DSH client", file=sys.stderr)
                self._show_overlay("无法打开 DSH", "请确认 DSH 已安装、打开地址设置正确", "ERROR", 4000)
                self._sync_bubble_size()
                self.update()

    application = QApplication(sys.argv[:1])
    application.setQuitOnLastWindowClosed(False)
    inbox = Inbox()
    window = CompanionWindow()
    glove_filter = GloveCursorFilter(window, window.glove_open_h, window.glove_closed_h)
    application.installNativeEventFilter(glove_filter)
    inbox.message.connect(window.apply_message)
    inbox.closed.connect(application.quit)

    def read_stdin() -> None:
        for line in sys.stdin:
            if not line.strip():
                continue
            try:
                message = parse_message(line)
                if message.get("kind") == "ping":
                    emit_reply("pong")
                inbox.message.emit(message)
            except (ValueError, json.JSONDecodeError) as error:
                print(json.dumps({"kind": "error", "message": str(error)}), flush=True)
        inbox.closed.emit()

    reader = threading.Thread(target=read_stdin, name="dsh-qiling-stdin", daemon=True)
    reader.start()
    window.show()
    emit_reply("ready")
    code = application.exec()
    recorder.close()
    return code


def main() -> int:
    configure_stdio()
    parser = argparse.ArgumentParser(description="DSH Qiling native helper")
    parser.add_argument("--headless", action="store_true", help="validate the protocol without opening a window")
    parser.add_argument("--event-log", type=Path, help="append received protocol messages to a JSONL file")
    parser.add_argument("--snapshot", type=Path, help="save one diagnostic visual frame after the first message")
    args = parser.parse_args()
    recorder = EventRecorder(args.event_log)
    return run_headless(recorder) if args.headless else run_visual(recorder, args.snapshot)


if __name__ == "__main__":
    raise SystemExit(main())
