# The macOS disk image's window

What a person sees on opening `Pill-v<ver>-macos-universal.dmg`: Pill.app and a
link to Applications in two Paper 2 (`#E7E7E2`) drop zones on flat Paper
(`#F4F4F1`), the whole `pill.dev` wordmark above, one Signal (`#FF4019`) arrow
between and "Drag Pill to Applications" in Graphite (`#5A5C54`) under them.
Flat, as the brand asks: no gradient, glow, shadow or border.

| File | What it is |
| --- | --- |
| `background.tiff` | The picture: 660x440 at 1x and 1320x880 at 2x in one TIFF, so Retina displays draw it sharp. Committed; making an image never redraws it. |
| `render-background.swift` | Draws it with CoreGraphics and CoreText: the wordmark from the stroke geometry of `pill-dev-wordmark-on-light.svg` (whole, never cropped; 82x30 points), Instrument Sans (`pill/client/app/public/fonts`). |
| `generate-bg.sh` | Runs the renderer and joins the two PNGs with `tiffutil -cathidpicheck`. macOS only; the output is byte-for-byte the same on each run. |

`pill/scripts/make-macos-dmg.sh` stages `background.tiff` in the image's hidden
`.background` folder (`--background <picture>` for another, `--no-background`
for none) and `pill/scripts/dmg-ds-store.py` writes the window as the volume's
`.DS_Store`: icon view with no toolbar, status bar, sidebar or path bar, a
660x420 content area (a 660x452 frame with the title bar), 128-point icons with
Pill.app's centre at (180, 208) and Applications' at (480, 208), and the
background kept by an alias record. Finder is never driven over AppleScript, so
a headless CI runner makes the same window as a Mac with someone signed in.

The picture is 20 points taller than the 660x420 content area: Finder's
title bar is 32 points on current macOS (measured on 27), the 28-point title
bars of macOS 11 to 15 leave a 424-point content area in the same 660x452
frame, and the spare strip keeps Finder from showing a white band under the
picture there.

The picture is light in both appearances on purpose: Finder draws icon names
in dark text over a background picture in Light and Dark mode alike, so names
stay legible only over a light ground.

Changing the drawing: edit `render-background.swift`, run `generate-bg.sh`,
check the image (`bash pill/scripts/make-macos-dmg.sh <Pill.app> /tmp/p.dmg`,
then open it), and commit the new `background.tiff`. The icons' places in
`make-macos-dmg.sh` must stay on the drop zones' centres.
