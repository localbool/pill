#!/usr/bin/env python3
"""The signs a View types where an icon would stand (▾ ⋯ → …), for its frame alone, as one more face of Instrument Sans.

A View is written by an agent or ships with Pill, and types these in its own words: `button("Decide ▾")`, `button("⋯")`,
"W12 → W14". The Latin file the app ships has none of them, so each was drawn in whatever face the machine had, and as an
empty box where it had none. They come from two places, neither a new drawing:

  ▾ ▴ ▸ ◂ ⋯ ⋮   Pill's own icons (`chevron-*`, `more`), read from src/sidebar-pages/icons.ts: the line and the dots a
                `<pill-icon>` has, at the size the kit gives them beside 13px words, on the same middle line.
  → ← ↔ ↗       Instrument Sans's own, which its Latin file leaves out though it keeps ↑ and ↓. 400 to 700, as the words.

  pip install fonttools==4.60.1 brotli==1.1.0 skia-pathops==0.9.2
  python3 instrument-view-signs.py <InstrumentSans[wdth,wght].ttf> <out.woff2>    build it, then check it
  python3 instrument-view-signs.py --check [<woff2>]                              check the one the app ships
  python3 instrument-view-signs.py --range                                        print its `unicode-range`

The input is `ofl/instrumentsans/InstrumentSans[wdth,wght].ttf` of github.com/google/fonts, held to its SHA-256. The same
input gives the same bytes. Instrument Sans's license (SIL OFL 1.1) reserves no font name.
"""

import hashlib
import re
import sys
from pathlib import Path

import pathops
from fontTools import subset
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

SOURCE_SHA256 = "b24f1812584816958afcf22e22d08e44318c5e51651e25d2438efdde389b33b1"  # Instrument Sans 1.000
APP = Path(__file__).resolve().parents[2]
FONTS = APP / "public" / "fonts"
LATIN = FONTS / "InstrumentSans-latin.woff2"
SIGNS_FILE = FONTS / "InstrumentSans-view-signs.woff2"
ICONS = APP / "src" / "sidebar-pages" / "icons.ts"

FAMILY = "Pill View Signs"
ARROWS = "→←↔↗"
MIDDLE = 0.36  # the middle of Instrument Sans's line, (0.97 - 0.25) / 2: where a flex row centres an icon beside words
CHEVRON, DOTS = 14 / 13, 16 / 13  # the icon's 24 grid in em: 14px and 16px beside 13px words, as the kit draws them
# sign: icon, its grid in em, the room before and after its ink in em (None: the grid's own), and whether it is turned
# upright ("turn") or drawn from the right ("flip")
DRAWN = {
    "▾": ("chevron-down", CHEVRON, (0.22, 0.08), ""),  # after a label and a space: "State ▾"
    "▴": ("chevron-up", CHEVRON, (0.22, 0.08), ""),
    "▸": ("chevron-right", CHEVRON, (0.12, 0.12), ""),
    "◂": ("chevron-right", CHEVRON, (0.12, 0.12), "flip"),  # `chevron-left` is drawn larger: typed, the two are a pair
    "⋯": ("more", DOTS, None, ""),  # alone in a pill: as wide as the icon, so the pill is too
    "⋮": ("more", DOTS, None, "turn"),
}
SIGNS = "".join(DRAWN) + ARROWS
MOST_BYTES = 3 * 1024
NAMES = (0, 1, 2, 3, 4, 5, 6, 13, 14)


def icon(name: str) -> tuple:
    """An icon's one path and its line's width, as `<pill-icon>` draws it."""
    body = re.search(rf"""^  "?{re.escape(name)}"?: '<path d="([^"]+)"(?: stroke-width="([\d.]+)")?/>',$""", ICONS.read_text("utf8"), re.M)
    if not body:
        sys.exit(f"{ICONS.name}: {name} is not one path now: say here how it is drawn")
    return body[1], float(body[2] or 2)


def draw(sign: str, em: int):
    """The icon's line as an outline in font units, and the sign's advance."""
    name, grid, room, way = DRAWN[sign]
    d, width = icon(name)
    line = pathops.Path()
    parse_path(d, line.getPen(glyphSet=None))
    line.stroke(width, pathops.LineCap.ROUND_CAP, pathops.LineJoin.ROUND_JOIN, 4)
    line.convertConicsToQuads(0.01)
    line.simplify(fix_winding=True, keep_starting_points=False)
    k = grid * em / 24
    # The grid's middle on the line's middle, y up. Turned: a quarter, about that middle.
    up = MIDDLE * em + 12 * k
    line = line.transform(*{"": (k, 0, 0, -k, 0, up), "flip": (-k, 0, 0, -k, 24 * k, up), "turn": (0, -k, -k, 0, 24 * k, up)}[way])
    left, _, right, _ = line.bounds
    before, after = (r * em for r in room) if room else ((min(left, 24 * k - right),) * 2)
    line = line.transform(1, 0, 0, 1, before - left, 0)
    pen = TTGlyphPen(None)
    line.draw(pen)
    return pen.glyph(), round(before + right - left + after)


def build(source: str, out: str) -> None:
    found = hashlib.sha256(Path(source).read_bytes()).hexdigest()
    if found != SOURCE_SHA256:
        sys.exit(f"{source} is not Instrument Sans 1.000 as google/fonts has it: its SHA-256 is {found}")
    font = TTFont(source, recalcTimestamp=False)
    options = subset.Options(layout_features=[], hinting=False, notdef_outline=True, name_IDs=list(NAMES), glyph_names=False, recalc_timestamp=False)
    options.drop_tables += ["GDEF", "GPOS", "GSUB", "STAT", "MVAR", "HVAR", "meta", "DSIG"]
    cut = subset.Subsetter(options)
    cut.populate(unicodes=[ord(c) for c in ARROWS])
    cut.subset(font)
    font = instancer.instantiateVariableFont(font, {"wdth": 100}, optimize=False)

    em, glyf = font["head"].unitsPerEm, font["glyf"]
    for sign in DRAWN:
        glyph, width = draw(sign, em)
        name = f"uni{ord(sign):04X}"
        font.setGlyphOrder([*font.getGlyphOrder(), name])
        glyf[name] = glyph
        glyph.recalcBounds(glyf)
        font["hmtx"][name] = (width, glyph.xMin)
        for table in font["cmap"].tables:
            table.cmap[ord(sign)] = name
        font["gvar"].variations[name] = []  # an icon's line is one width at every weight, as beside any words

    axis = font["fvar"].axes[0]
    font["fvar"].instances = []
    font["name"].names = [r for r in font["name"].names if r.nameID in {*NAMES, axis.axisNameID}]
    postscript = FAMILY.replace(" ", "")
    for r in font["name"].names:
        said = {1: FAMILY, 2: "Regular", 3: f"1.000;{postscript}", 4: FAMILY, 6: postscript}.get(r.nameID)
        if said:
            r.string = said
    font.flavor = "woff2"
    font.save(out)


def box(font: TTFont, char: str, weight: int) -> tuple:
    glyphs = font.getGlyphSet(location={"wght": weight})
    glyph, pen = glyphs[font.getBestCmap()[ord(char)]], BoundsPen(glyphs)
    glyph.draw(pen)
    em = font["head"].unitsPerEm
    return (*(v / em for v in pen.bounds), glyph.width / em)


def check(path: str) -> None:
    """Everything the file must be, measured on the file."""
    data = Path(path).read_bytes()
    font, latin = TTFont(path), TTFont(LATIN)
    wrong = []

    def say(ok: bool, words: str) -> None:
        print(f"{'ok  ' if ok else 'FAIL'} {words}")
        if not ok:
            wrong.append(words)

    cps = set(font.getBestCmap())
    say(data[:4] == b"wOF2" and len(data) <= MOST_BYTES, f"a WOFF2 file of {len(data)} bytes, at most {MOST_BYTES}")
    say(cps == {ord(c) for c in SIGNS}, f"{len(cps)} signs: {SIGNS}")
    say(not cps & set(latin.getBestCmap()), f"none of them in {LATIN.name}")
    say({font["name"].getDebugName(1), font["name"].getDebugName(4)} == {FAMILY}, f"named {font['name'].getDebugName(1)}")
    say([(a.axisTag, a.minValue, a.maxValue) for a in font["fvar"].axes] == [("wght", 400, 700)], "one axis, wght 400 to 700")
    a, b = font["hhea"], latin["hhea"]
    say((a.ascent, a.descent, a.lineGap, font["head"].unitsPerEm) == (b.ascent, b.descent, b.lineGap, latin["head"].unitsPerEm), f"{LATIN.name}'s own line")
    for sign, (name, grid, _, way) in DRAWN.items():
        x0, y0, x1, y1, width = box(font, sign, 400)
        say(all(abs(p - q) < 1e-9 for p, q in zip(box(font, sign, 700), (x0, y0, x1, y1, width))), f"{sign}: {x1 - x0:.3f} by {y1 - y0:.3f} em, {x0:.3f} before and {width - x1:.3f} after, one line at every weight")
        d, line = icon(name)
        want = pathops.Path()
        parse_path(d, want.getPen(glyphSet=None))
        want.stroke(line, pathops.LineCap.ROUND_CAP, pathops.LineJoin.ROUND_JOIN, 4)
        l, t, r, u = want.bounds
        across, up = ((u - t), (r - l)) if way == "turn" else ((r - l), (u - t))
        middle = 12 if way == "turn" else (t + u) / 2
        say(max(abs(x1 - x0 - across * grid / 24), abs(y1 - y0 - up * grid / 24), abs((y0 + y1) / 2 - MIDDLE - (12 - middle) * grid / 24)) <= 0.003, f"{sign}: `{name}` as the kit draws it")
    for w in (400, 500, 600, 700):
        up, right = box(latin, "↑", w), box(font, "→", w)
        say(abs((up[3] - up[1]) - (right[2] - right[0])) <= 0.03, f"{w}: → is {right[2] - right[0]:.3f} em long, {LATIN.name}'s ↑ {up[3] - up[1]:.3f}")
    if wrong:
        sys.exit(f"{path}: {len(wrong)} wrong")
    print(f"{hashlib.sha256(data).hexdigest()}  {Path(path).name}")


def unicode_range() -> str:
    runs = []
    for cp in sorted(map(ord, SIGNS)):
        if runs and runs[-1][1] == cp - 1:
            runs[-1][1] = cp
        else:
            runs.append([cp, cp])
    return ",".join(f"U+{a:X}" + (f"-{b:X}" if b > a else "") for a, b in runs)


if __name__ == "__main__":
    args = sys.argv[1:]
    if args == ["--range"]:
        print(unicode_range())
    elif args[:1] == ["--check"] and len(args) <= 2:
        check(args[1] if len(args) == 2 else str(SIGNS_FILE))
    elif len(args) == 2 and not args[0].startswith("-"):
        build(*args)
        check(args[1])
    else:
        sys.exit(__doc__)
