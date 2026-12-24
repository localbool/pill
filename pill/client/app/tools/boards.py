# Pulls the design from the boards into the app: their stylesheets and the
# icon sprite, written as they are drawn. The boards are the design; this
# keeps the app on them after each round.
#
#   python3 -I tools/boards.py <newapp-design/publish>
#
# board9c: the shell (sidebar, rail, foot), Needs you, the ask card, the
#   picker. Applied everywhere but inside a thread.
# board9a: the thread (header, turns, cards, queued strip, composer).
#   Kept out of the sidebar and the main pane, and 9c out of the thread, so
#   the two boards' class names never meet.
# board10j: the phone frames, inside `.phn` only.
import re
import sys
from pathlib import Path

src = Path(sys.argv[1])
out = Path(__file__).resolve().parent.parent / "src" / "design"
out.mkdir(parents=True, exist_ok=True)


def read(name: str) -> str:
    return (src / f"{name}.built.html").read_text(encoding="utf-8")


def styles(html: str) -> str:
    css = "\n".join(re.findall(r"<style[^>]*>(.*?)</style>", html, re.S))
    # the fonts are the app's own files (src/design/fonts.css)
    css = re.sub(r"@font-face\{[^}]*\}\s*", "", css)
    # the boards draw ui-sdk's web components (`ui-listbox-item`); the app's
    # Solid parts are the same parts, named by `data-slot`
    css = re.sub(r"(?<![\w-])ui-(?!sans-serif|serif|monospace|rounded)([a-z]+(?:-[a-z]+)*)(?![\w-])", r':is(ui-\1,[data-slot="\1"])', css)
    # A board's trigger is an element around its button, drawn as if it
    # were not there; the app's trigger is the button itself, which keeps
    # its box (the health mark's own line, the picker's chip).
    css = re.sub(
        r"(?<=[,}\n])([^{}]*)\{display:contents\}",
        lambda m: m.group(1).replace('[data-slot="popover-trigger"]', '[data-slot="popover-trigger"]:not(button)').replace('[data-slot="menu-trigger"]', '[data-slot="menu-trigger"]:not(button)') + "{display:contents}",
        css,
    )
    return css


def sprite(html: str) -> str:
    body = re.sub(r"<style.*?</style>|<script.*?</script>", "", html, flags=re.S)
    # a board may keep its icons in more than one sprite (14a adds its own, without defs, beside the shared one)
    return "".join(re.findall(r'<svg width="0" height="0"[^>]*>(.*?)</svg>', body, re.S))


def keyframes(css: str) -> tuple[str, str]:
    """Takes the @keyframes blocks out (they cannot sit inside @scope)."""
    kept, out_ = [], []
    i = 0
    while True:
        j = css.find("@keyframes", i)
        if j < 0:
            kept.append(css[i:])
            break
        kept.append(css[i:j])
        depth, k = 0, css.index("{", j)
        while True:
            if css[k] == "{":
                depth += 1
            elif css[k] == "}":
                depth -= 1
                if depth == 0:
                    break
            k += 1
        out_.append(css[j : k + 1])
        i = k + 1
    return "".join(kept), "\n".join(out_)


def split(sel: str) -> list[str]:
    """A selector list's selectors (commas inside brackets stay)."""
    out_, depth, cur = [], 0, ""
    for ch in sel:
        if ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
        if ch == "," and depth == 0:
            out_.append(cur)
            cur = ""
        else:
            cur += ch
    return out_ + [cur]


def held(css: str, within: str) -> str:
    """Every style rule's selectors made to match only `within` (before any pseudo-element)."""
    css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)  # a comment may hold `;`, `{` or a comma
    out_, i, start = [], 0, 0
    while True:
        j = css.find("{", i)
        if j < 0:
            out_.append(css[start:])
            break
        k = max(css.rfind("}", 0, j), css.rfind(";", 0, j), css.rfind("{", 0, j)) + 1
        prelude = css[k:j]
        lead = prelude[: len(prelude) - len(prelude.lstrip())]
        body = prelude.strip()
        out_.append(css[start:k])
        # comments before the selector stay as they are
        note = ""
        while body.startswith("/*") and "*/" in body:
            e = body.index("*/") + 2
            note, body = note + body[:e] + "\n", body[e:].strip()
        if body.startswith("@") or not body:
            out_.append(prelude)
        else:
            sels = []
            for one in split(body):
                one = one.strip()
                m = re.search(r"(::?(?:before|after|placeholder|marker|selection|backdrop|-webkit-[a-z-]+|file-selector-button))$", one)
                sels.append(one[: m.start()] + within + m.group(1) if m else one + within)
            out_.append(lead + note + ",".join(sels))
        out_.append("{")
        start = i = j + 1
    return "".join(out_)


b9c, b9a = read("board9c"), read("board9a")
head = "/* Pulled from the boards by tools/boards.py. Do not edit: change the board, then pull again. */\n"
# 9c everywhere but inside a thread; 9a inside a thread alone. The two
# boards share class names that mean different things (`.qb` is the queue
# line on 9c and a queued message's button on 9a): neither reaches the other's.
# A board carries a copy of each shared part it uses (`/* @part name ... @end */`);
# 16a holds the parts themselves and is redrawn first. These parts are taken
# from 16a over the boards' copies (the sidebar row: owner note 83).
b16a = styles(read("board16a"))
# Every part 16a holds: the boards' copies lag it (9c's srow missed r41's phone rows).
FROM_16A = sorted(set(re.findall(r"/\* @part ([a-z0-9-]+)", b16a)))


def part(css: str, name: str) -> re.Pattern:
    """A part's copy: from its `@part` to its `@end`, never across the start
    of another part. A copy with no `@end` of its own (9b's srow) is left as
    the board drew it: read on to the next `@end`, it took 9b's page-head
    with it."""
    n = re.escape(name)
    return re.compile(r"/\* @part " + n + r"\b(?:(?!/\* @part (?!" + n + r"\b)).)*?/\* @end \*/", re.S)


def take_parts(css: str) -> str:
    for name in FROM_16A:
        new = part(b16a, name).search(b16a)
        if new and part(css, name).search(css):
            css = part(css, name).sub(lambda _: new.group(0), css, count=1)
    return css


c_rules, c_frames = keyframes(take_parts(styles(b9c)))
a_rules, a_frames = keyframes(take_parts(styles(b9a)))
# A rule inside @scope matches below its root only (`:where(.bd) <selector>`),
# so the root is the page's own `.bd` and the boards' `.scr .x` still match.
# The colour tokens on :root are the same on both boards and stay global.
root = re.search(r":root\{[^}]*\}", c_rules).group(0)
c_rules, a_rules = c_rules.replace(root, ""), re.sub(r":root\{[^}]*\}", "", a_rules, count=1)
# Inside the scope every selector already stands under `.bd`.
c_rules, a_rules = (re.sub(r"(^|[,{};]\s*)\.bd\s+(?=[.:\[*a-z])", r"\1", x, flags=re.M) for x in (c_rules, a_rules))
# The frame itself (`.scr.app`) is 9c's: 9a's own grid for its sidebar goes.
a_rules = re.sub(r"(?m)^(\.app|\.scr|\.scr\[data-mode=paper\])\{[^}]*\}\n?", "", a_rules)
# 9c stops at a thread and at a screen drawn by its own board (SCREENS below),
# so none of 9c's names (`.rw` is a search result on 10h and a row on 9c)
# reaches into another board's screen.
SCREEN_ROOTS = ".s10h, .s9b, .s10e, .s10f, .s10g"
(out / "board9c.css").write_text(head + root + "\n" + c_frames + f"\n@scope (.bd) to (.th, {SCREEN_ROOTS}) {{\n" + c_rules + "\n}\n", encoding="utf-8")
# 9a stops at the phone's sheets too (they are 9c's),
# and at an ask card.
(out / "board9a.css").write_text(head + a_frames + f"\n@scope (.bd) to (.sh, .rail, .col, .sft, .main, .sheet, .ask, {SCREEN_ROOTS}) {{\n" + a_rules + "\n}\n", encoding="utf-8")
# The ask card is one shared part (16a's, carried by 9c) wherever it is
# drawn, so in a thread it takes 9c's rules alone. 9a holds an older card,
# and its `.comp` is the thread's composer: mixed in, the field of an answer
# in words came out as the browser's bare textarea, then as a composer.
# Every 9c rule again, each selector held to a card in a thread and what is
# in it. (Not a scope rooted at the card: a scoped selector's ancestors must
# sit below the root, and the card's rules ask for `.scr`, `.phn`, `.msgs`.)
(out / "ask.css").write_text(head + "@scope (.bd) {\n" + held(c_rules, ":where(.th .ask, .th .ask *)") + "\n}\n", encoding="utf-8")

# The picker opens from composers, which sit inside a thread: its rules
# (9c's round 21 section) apply on both sides of the scope line.
c_all = take_parts(styles(b9c))
a, b = c_all.index("/* ================= round 21 (brief-r21-picker.md)"), c_all.index("/* round 27 on board 9c")
(out / "picker.css").write_text(head + c_all[a:b], encoding="utf-8")

symbols: dict[str, str] = {}
for html in (b9c, b9a, read("board16a"), read("board10f"), read("board14a"), read("board10e"), read("board10g"), read("board10h"), read("board9b")):
    for m in re.finditer(r'(<symbol id="([^"]+)".*?</symbol>)', sprite(html), re.S):
        symbols.setdefault(m.group(2), m.group(1))
(out / "sprite.svg").write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>'
    + "".join(symbols.values())
    + "</defs></svg>\n",
    encoding="utf-8",
)
# Screens drawn on other boards (board -> the class on the screen's root):
# the board's whole stylesheet again, held to that screen, so the screen is
# drawn by its own board's rules and nothing else's (10h: What changed,
# search, queue, new thread; 9b: Runs by itself; 10e: an outcome, a part,
# a task, project settings; 10f: Files; 10g: places and integrations in
# the system window).
SCREENS = {"board10h": "s10h", "board9b": "s9b", "board10e": "s10e", "board10f": "s10f", "board10g": "s10g"}
assert SCREEN_ROOTS == ", ".join(f".{c}" for c in SCREENS.values()), "9c and 9a stop at every screen root"
# A board sets its spacing and surface tokens (`--tap`, `--pad`, `--ctl`...)
# on its frame, `.scr`, and again for a phone frame and for Paper. In the app
# the frame is the page's own, outside every screen root, so the held rules
# never reach it: the tokens go on the screen root instead, the phone's when
# the page is a phone's, Paper's in Paper.
FRAME = {".scr": "{root}", ".scr[data-mode=paper]": "[data-mode=paper] {root}", ".scr:is(.phn,.sht)": ".phn {root}"}


def frame_tokens(css: str, root: str) -> str:
    out = []
    for m in re.finditer(r"(?:^|[}\n])\s*(\.scr(?::is\([^)]*\)|\[[^\]]*\])*)\s*\{([^}]*)\}", css):
        decls = [d.strip() for d in m.group(2).split(";") if d.strip().startswith("--")]
        if m.group(1) in FRAME and decls:
            out.append(FRAME[m.group(1)].format(root=root) + "{" + ";".join(decls) + "}")
    return "\n".join(out)


screens = []
for board, cls in SCREENS.items():
    screens.append(f"/* {board}'s frame tokens, on .{cls} */\n" + frame_tokens(re.sub(r"/\*.*?\*/", "", styles(read(board)), flags=re.S), f".{cls}"))
    rules, _ = keyframes(take_parts(styles(read(board))))
    rules = re.sub(r":root\{[^}]*\}", "", rules)
    rules = re.sub(r"(^|[,{};]\s*)\.bd\s+(?=[.:\[*a-z])", r"\1", rules, flags=re.M)
    screens.append(f"/* {board}, held to .{cls} */\n" + held(rules, f":where(.{cls}, .{cls} *)"))
(out / "screens.css").write_text(head + "@scope (.bd) {\n" + "\n".join(screens) + "\n}\n", encoding="utf-8")

print(f"board9c.css board9a.css ask.css screens.css picker.css sprite.svg ({len(symbols)} symbols) -> {out}")
