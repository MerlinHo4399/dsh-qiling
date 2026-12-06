#!/usr/bin/env python3
"""把人工锚点写进 style/qiling-style.json（由 style_extract 保留，不会被覆盖）。

锚点来自 image-prompt-reverse 的「3—5 个视觉锚点」做法：只写看得见的特征，
不写「可爱」「精致」这类空词；写的是线宽、颜色、比例、高光形状。
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from style.qiling_style import load_spec, save_spec  # noqa: E402

ANCHORS = {
    "character": (
        "chibi anime maid girl, about 1:3.2 head-to-body ratio, long deep indigo-blue wavy hair "
        "with pale violet hard-edged highlight bands, white lace frilled headdress, small pale-blue "
        "ribbon bow on the right side of the head, dark navy maid dress with white apron and frills, "
        "a pale blue whale tail that stays clearly visible behind her and sweeps out past the "
        "silhouette, brown mary-jane shoes"
    ),
    "lock_phrase": (
        "Keep the character design, outfit, palette and rendering style identical to Image 1, "
        "but change the body pose, leg positions and arm positions exactly as described below."
    ),
    "style_mode": "日系Q版游戏立绘，赛璐璐平涂（cel shading），闭合深色线稿，无厚涂无渐变光晕",
    "mood": "安静、软萌、清爽",
    "outfit": "藏青女仆裙（#32344F）+ 白色围裙与蕾丝边（#E3D8DA）+ 浅蓝蝴蝶结（#667EAE）",
    "outfit_detail": "布料边缘清晰，褶皱用线表达而不是用渐变；围裙上有鲸鱼刺绣",
    "accessory": "白色蕾丝头饰、浅蓝蝴蝶结、蓝色鲸尾、棕色小皮鞋",
    "material": [
        "皮肤：平涂肤色 + 两颊硬边腮红，无柔光",
        "头发：底色块 + 2—3 条硬边高光带，禁止柔光渐变",
        "布料：清晰边缘 + 线稿褶皱，禁止体积光与辉光",
    ],
    "color": {
        "整体色调": "藏青 #32344F、靛蓝 #4B5B8E、白 #E3D8DA 为主，浅蓝 #667EAE 点缀",
        "对比度": "中低对比、平涂、无 HDR、无辉光",
        "特殊效果": "无。禁止光晕、粒子、镜头光斑、贴纸白边",
    },
    "slots": {
        "idle": {
            "text": "standing front view, neutral idle pose, arms slightly out at her sides",
            "emotion": "calm",
            "camera": "eye-level front view",
            "constraints": ["both feet visible and on the same baseline"],
        },
        "walk_side": {
            "text": "standing in LEFT PROFILE, mid-stride walk pose, one leg forward one leg back, arms swinging opposite to the legs",
            "emotion": "focused, calm",
            "camera": "eye-level side view, full body",
            "constraints": [
                "feet stay on the same ground line",
                "tail trails behind the body",
                "profile face keeps the same eye shape as the reference",
            ],
        },
        # 标准走路循环四相位（左向母版），姿势结构参照通用 walk cycle 构成
        "walk_contact": {
            "text": "standing in LEFT PROFILE facing left, walk cycle contact pose: front leg straight and planted heel first, back leg fully extended behind with the toe still on the ground, near arm swinging clearly forward and far arm swinging clearly back, both hands visible",
            "emotion": "calm, focused",
            "camera": "eye-level side view, full body",
            "constraints": [
                "both feet touch the same ground line",
                "front foot flat on the ground, back toe just leaving",
                "body upright, no lean, no crouch",
                "the pale blue whale tail is clearly visible behind the hips, sweeping out past the skirt",
                "nothing is drawn beneath the feet: empty background, no shadow, no ground",
            ],
        },
        "walk_passing": {
            "text": "standing in LEFT PROFILE facing left, walk cycle passing pose: front leg straight and supporting the body, back leg passing under the body with the knee raised and the foot off the ground, arms near the body but visibly apart, both hands visible",
            "emotion": "calm, focused",
            "camera": "eye-level side view, full body",
            "constraints": [
                "supporting foot flat on the ground line",
                "lifted foot fully off the ground, no toe contact",
                "the pale blue whale tail is clearly visible behind the hips",
                "nothing is drawn beneath the feet: empty background, no shadow, no ground",
            ],
        },
        "walk_opposite_contact": {
            "text": "standing in LEFT PROFILE facing left, walk cycle opposite contact pose: the OTHER leg now straight and planted forward, the previous front leg fully extended behind with the toe on the ground, near arm swinging clearly back and far arm swinging clearly forward, both hands visible",
            "emotion": "calm, focused",
            "camera": "eye-level side view, full body",
            "constraints": [
                "both feet touch the same ground line",
                "mirror of the first contact pose but with the legs swapped",
                "body upright, no lean, no crouch",
                "the pale blue whale tail is clearly visible behind the hips, sweeping out past the skirt",
                "nothing is drawn beneath the feet: empty background, no shadow, no ground",
            ],
        },
        "walk_lift": {
            "text": "standing in LEFT PROFILE facing left, walk cycle lift pose: rear leg lifting off the ground with the knee bending forward, supporting leg straight, one arm swinging forward and the other back, both hands visible",
            "emotion": "calm, focused",
            "camera": "eye-level side view, full body",
            "constraints": [
                "supporting foot flat on the ground line",
                "lifting foot just above the ground, toes pointed down",
                "the pale blue whale tail is clearly visible behind the hips",
                "nothing is drawn beneath the feet: empty background, no shadow, no ground",
            ],
        },
        "wave": {
            "text": "front view, raising her right hand to wave hello, other hand at her side",
            "emotion": "friendly",
            "camera": "eye-level front view",
            "constraints": ["hand fully visible, five fingers, no extra limbs"],
        },
        "head_pat": {
            "text": "front view, closing her eyes happily while being patted on the head, both hands down",
            "emotion": "happy, relaxed",
            "camera": "eye-level front view",
            "constraints": ["eyes closed as curved lines, mouth small"],
        },
    },
}

PROMPT = {
    "positive_core": (
        "flat cel shading, closed dark-navy outline of uniform 2px width, flat color fills, "
        "hard-edged shadow shapes, clean edges, no gradient, no soft airbrush"
    ),
    "constraints": [
        "same palette as the reference image: navy #32344F, indigo #4B5B8E, white #E3D8DA, pale blue #667EAE",
        "same brightness and saturation as the reference image",
        "hair highlights are hard-edged bands, not smooth gradients",
        "outline color #1B1B2D and uniform width",
        "fully transparent background, character only",
        "empty space beneath the feet, nothing drawn under them",
        "no text, no watermark, no sticker border, no drop shadow",
    ],
    "negative": [
        "soft shading",
        "painterly",
        "airbrushed",
        "gradient hair",
        "glow",
        "bloom",
        "volumetric light",
        "3D render",
        "realistic",
        "text",
        "watermark",
        "sticker outline",
        "drop shadow",
        "grid background",
        "white background",
    ],
}


def main() -> int:
    spec_path = ROOT / "style" / "qiling-style.json"
    spec = load_spec(spec_path)
    spec["anchors"] = ANCHORS
    spec["prompt"] = PROMPT
    save_spec(spec, spec_path)
    print(f"anchors written: {spec_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
