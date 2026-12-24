#!/usr/bin/env python3
"""Writes the apps' launcher icons from the web client's own (pill/client/app/public), so all three look the same.

  python3 scripts/gen-icons.py          # needs Pillow; the PNGs it writes are committed

iOS: one opaque 1024 px icon (Xcode makes every size from it). Android: the legacy square and round icons per
density, and the adaptive icon's foreground, the full-bleed maskable icon set inside the 72 dp the launcher's mask
always shows, on the same #121311 ground as the adaptive background, so no mask shape ever crops the mascot.

The web's icons are 512 px: the 1024 px iOS icon is scaled up from the maskable one. A 1024 px master should
replace it before a store submission.
"""

import json
from pathlib import Path

from PIL import Image, ImageDraw

MOBILE = Path(__file__).resolve().parent.parent
PUBLIC = MOBILE.parent / "client" / "app" / "public"
GROUND = (0x12, 0x13, 0x11)

ANDROID_RES = MOBILE / "android" / "app" / "src" / "main" / "res"
IOS_ICON = MOBILE / "ios" / "App" / "App" / "Assets.xcassets" / "AppIcon.appiconset"

# Launcher icon (48 dp) and adaptive foreground (108 dp) per density.
DENSITIES = {"mdpi": 1.0, "hdpi": 1.5, "xhdpi": 2.0, "xxhdpi": 3.0, "xxxhdpi": 4.0}


def opaque(img: Image.Image) -> Image.Image:
    """The image flattened onto the ground: iOS refuses an icon with alpha."""
    out = Image.new("RGB", img.size, GROUND)
    rgba = img.convert("RGBA")
    out.paste(rgba, mask=rgba.split()[3])
    return out


def circle(img: Image.Image) -> Image.Image:
    """The image cut to a circle (the legacy round launcher icon), antialiased by drawing the mask 4x."""
    size = img.size[0]
    big = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(big).ellipse((0, 0, size * 4 - 1, size * 4 - 1), fill=255)
    out = img.convert("RGBA")
    out.putalpha(big.resize((size, size), Image.LANCZOS))
    return out


def main() -> None:
    maskable = Image.open(PUBLIC / "icon-maskable-512.png").convert("RGB")
    rounded = Image.open(PUBLIC / "icon-512.png").convert("RGBA")

    # iOS
    IOS_ICON.mkdir(parents=True, exist_ok=True)
    for stale in IOS_ICON.glob("*.png"):
        stale.unlink()
    opaque(maskable).resize((1024, 1024), Image.LANCZOS).save(IOS_ICON / "AppIcon-1024.png", optimize=True)
    contents = {
        "images": [{"filename": "AppIcon-1024.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"}],
        "info": {"author": "xcode", "version": 1},
    }
    (IOS_ICON / "Contents.json").write_text(json.dumps(contents, indent=2) + "\n")

    # Android
    for name, scale in DENSITIES.items():
        folder = ANDROID_RES / f"mipmap-{name}"
        folder.mkdir(parents=True, exist_ok=True)
        launcher = round(48 * scale)
        rounded.resize((launcher, launcher), Image.LANCZOS).save(folder / "ic_launcher.png", optimize=True)
        circle(maskable.resize((launcher, launcher), Image.LANCZOS)).save(folder / "ic_launcher_round.png", optimize=True)
        full = round(108 * scale)
        inner = round(72 * scale)
        fg = Image.new("RGBA", (full, full), GROUND + (255,))
        fg.paste(maskable.resize((inner, inner), Image.LANCZOS), ((full - inner) // 2, (full - inner) // 2))
        fg.save(folder / "ic_launcher_foreground.png", optimize=True)

    anydpi = ANDROID_RES / "mipmap-anydpi-v26"
    anydpi.mkdir(parents=True, exist_ok=True)
    adaptive = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '    <background android:drawable="@color/ic_launcher_background" />\n'
        '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
        "</adaptive-icon>\n"
    )
    for name in ("ic_launcher.xml", "ic_launcher_round.xml"):
        (anydpi / name).write_text(adaptive)
    values = ANDROID_RES / "values"
    values.mkdir(parents=True, exist_ok=True)
    (values / "ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#121311</color>\n</resources>\n'
    )
    print(f"wrote {IOS_ICON.relative_to(MOBILE)} and {ANDROID_RES.relative_to(MOBILE)}/mipmap-*")


if __name__ == "__main__":
    main()
