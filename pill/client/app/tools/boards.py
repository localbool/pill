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
#
# The sheets have been trimmed and mended by hand since the last pull (test/css-diet.test.mjs), so a rule held to a
# screen is also kept in shape without the boards, from the sheets alone:
#
#   python3 -I tools/boards.py --rescope [sheet.css ...]   writes every `S:where(R, R *)` as `hold()` does
#   python3 -I tools/boards.py --check [sheet.css ...]     fails unless every held rule reads as `hold()` writes it
#
# To add a rule to a held sheet by hand, write `S:where(.s10e, .s10e *)` and run --rescope.
from __future__ import annotations

import re
import sys
from pathlib import Path

out = Path(__file__).resolve().parent.parent / "src" / "design"
out.mkdir(parents=True, exist_ok=True)


def read(name: str) -> str:
    return (Path(sys.argv[1]) / f"{name}.built.html").read_text(encoding="utf-8")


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
    """A selector list's selectors (commas inside brackets and strings stay)."""
    out_, depth, cur, quote = [], 0, "", ""
    for ch in sel:
        if quote:
            quote = "" if ch == quote else quote
        elif ch in "\"'":
            quote = ch
        elif ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
        if ch == "," and depth == 0 and not quote:
            out_.append(cur)
            cur = ""
        else:
            cur += ch
    return out_ + [cur]


# ---- A rule held to a root ----
#
# `S` held to a root `R` (`.s10e`, `.th .ask`) styles what `S` matches in `R`: `R` itself or anything under it. Said in
# one selector that is `S:where(R, R *)`, and it is slow: nothing in it tells the browser that `R` must be an ancestor,
# so every element of every thread with a class the boards also use (`.ic`, `.row`, `.l1`) is tried against the rules of
# screens that are not on the page. A plain ancestor, `:where(R) S`, is what both engines throw out early.
#
# So the places `R` can stand in `S`'s own chain are written out. For `.a .b`: above `.a`, on `.a`, between the two, on
# `.b`. Together they match what the one selector did, and `:where()` keeps each at `S`'s own weight. Three facts of the
# app leave places out (test/boards-scope.test.mjs holds the app to them):
#   - the frame (FRAME_CLASSES) stands outside every root, so `R` is only looked for below it;
#   - a root is a `<div>` or an `<article>` (ROOT_TAGS), so never a `li`, `button`, `svg`...;
#   - a diff's own box (INNER) is inside a card, never round one, so `R` is always above it.
FRAME_CLASSES = ("bd", "scr", "pd", "app", "r27", "phn", "gate")
ROOT_TAGS = ("div", "article")
INNER = (".pz-d",)
ROOT = r"\.s\d+[a-z]|\.th \.ask"
PSEUDO_ELEMENT = re.compile(r"(::?(?:before|after|placeholder|marker|selection|backdrop|-webkit-[a-z-]+|file-selector-button))$")


def chain(sel: str) -> tuple[list[str], list[str]]:
    """A selector's compounds, and the combinators between them."""
    parts, combs, cur, depth, quote, i = [], [], "", 0, "", 0
    while i < len(sel):
        ch = sel[i]
        if quote:
            quote = "" if ch == quote else quote
        elif ch in "\"'":
            quote = ch
        elif ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
        elif depth == 0 and ch in " \n\t>+~":
            j = i
            while j < len(sel) and sel[j] in " \n\t>+~":
                j += 1
            parts.append(cur)
            combs.append(sel[i:j].strip() or " ")
            cur, i = "", j
            continue
        cur += ch
        i += 1
    return parts + [cur], combs


def bare(part: str) -> str:
    """A compound without what stands in its brackets."""
    out_, depth = "", 0
    for ch in part:
        if ch in ")]":
            depth -= 1
        if depth == 0:
            out_ += ch
        if ch in "([":
            depth += 1
    return out_


def every(part: str, test) -> bool:
    """`test` of a compound, or of each alternative when it is one `:is()` or `:where()`."""
    m = re.fullmatch(r":(?:is|where)\((.*)\)", part, re.S)
    return all(every(x.strip(), test) for x in split(m.group(1))) if m and bare(part).count("(") == 1 else test(part)


def is_frame(part: str) -> bool:
    return every(part, lambda c: any(re.search(rf"\.{f}(?![\w-])", bare(c)) for f in FRAME_CLASSES))


def never_root(part: str) -> bool:
    def test(c: str) -> bool:
        tag = re.match(r"[a-z][\w-]*", c)
        return is_frame(c) or bool(tag and tag.group(0) not in ROOT_TAGS)

    return every(part, test)


def key(part: str) -> str:
    """What a browser files a compound under: its class, else its tag, else an attribute, else its alternatives."""
    top = re.match(r"(?:[a-z][\w-]*|\.[\w-]+|\[(?:\"[^\"]*\"|'[^']*'|[^\]\"'])*\])+", part)
    names = re.findall(r"\[(?:\"[^\"]*\"|'[^']*'|[^\]\"'])*\]|\.[\w-]+|[a-z][\w-]*", top.group(0)) if top else []
    if names:
        return f":where({min(names, key=lambda x: (x[0] != '.', x[0] == '['))})"
    m = re.match(r":(?:is|where)(\(.*)", part, re.S)
    return ":where" + m.group(1)[: closing(m.group(1)) + 1] if m else "*"


def closing(text: str) -> int:
    """Where the bracket `text` opens with closes."""
    depth = 0
    for i, ch in enumerate(text):
        depth += (ch == "(") - (ch == ")")
        if depth == 0:
            return i
    raise AssertionError(f"never closed: {text}")


def guard(sel: str) -> str:
    """`sel` with no `:has()` asked of an element before its parent is: `.x>div:has(.y)` is `.x>div:where(.x>*):has(.y)`.

    A browser reads a compound left to right and keeps note of each element it asked a `:has()` of, to restyle it when
    something under it changes. A `div:has()` first is asked of every div in the app, whatever stands before the `>`."""
    parts, combs = chain(sel)
    out_ = ""
    for i, part in enumerate(parts):
        done, k = "", 0
        while m := re.compile(r":(is|where|not|has)\(").search(part, k):
            end = m.end() - 1 + closing(part[m.end() - 1 :])
            inner = part[m.end() : end]
            done += part[k : m.start()]
            if ":has(" not in m.group(0) + inner:
                done += part[m.start() : end + 1]
            elif m.group(1) in ("is", "where"):
                done += f":{m.group(1)}({','.join(guard(x.strip()) for x in split(inner))})"
            else:
                if i and combs[i - 1] in " >" and not re.search(r"[.#\[]", done) and (up := key(parts[i - 1])) != "*":
                    done += f":where({up if ',' in up else up[7:-1]}{combs[i - 1]}*)"
                done += part[m.start() : end + 1]
            k = end + 1
        out_ += done + part[k:] + (combs[i] if i < len(combs) else "")
    return out_


def hold(sel: str, root: str, pseudo: str = "") -> list[str]:
    """`sel` (its pseudo-element apart) held to `root` and what is in it: the selectors that say so, each of its weight."""
    r = f":where({root})"
    parts, combs = chain(guard(sel))
    parts[-1] = parts[-1] or "*"
    n = len(parts)

    def join(a: int, b: int) -> str:
        return "".join(parts[k] + (combs[k] if k < b - 1 else "") for k in range(a, b))

    if parts[0] in INNER:
        return [f"{r} {join(0, n)}{pseudo}"]
    first = max((i + 1 for i, p in enumerate(parts[:-1]) if is_frame(p)), default=0)
    assert first == 0 or combs[first - 1] in " >", f"the frame has no siblings: {sel}"
    lead = join(0, first) + combs[first - 1] if first else ""
    under, on = [], []
    for i in range(first, n):
        before = join(0, i) + combs[i - 1] if i else ""
        if i == 0 or combs[i - 1] == " ":
            under.append(f"{before}{r} {join(i, n)}")
        if not never_root(parts[i]) and (i == n - 1 or combs[i] in " >"):
            itself = ("" if parts[i] == "*" else parts[i]) + r
            if i < n - 1:
                under.append(before + itself + combs[i] + join(i + 1, n))
            else:
                on.append(before + itself)
    # A long chain's places in one: the subject by its own key, the rest of the chain asked of it. The key again inside
    # keeps a change up the chain (a hover, `aria-expanded`) restyling the subjects alone, not all that is under it.
    # Never with a `:has()` in the chain: those are written out, as test/css-has-perf.test.mjs reads them.
    above = join(first, n - 1) + combs[n - 2] if first < n - 1 else ""
    # Nor when the subject is a bare tag's `:has()`, which would then be asked before the chain is (`guard`).
    named = re.search(r"[.#\[]", re.split(r":(?:where|not|has)\(", parts[-1])[0])
    plain = ":has(" not in above and (named or ":has(" not in parts[-1])
    if len(under) > 2 and plain and (first == 0 or combs[first - 1] == " "):
        subject = "" if parts[-1] == "*" else parts[-1]
        under = [f"{lead}{r} {subject}:is({above}{key(parts[-1])})"]
    return [one + pseudo for one in under + on]


def restyle(css: str, each) -> str:
    """`css` with every style rule's selectors as `each(selector, nested)` writes them; comments and bodies stay."""
    seen = re.sub(r"/\*.*?\*/", lambda m: " " * len(m.group(0)), css, flags=re.S)
    out_, done, start, i, open_ = [], 0, 0, 0, []
    while i < len(seen):
        ch = seen[i]
        if ch in "\"'":
            i = seen.index(ch, i + 1)
        elif ch == "{":
            text = seen[start:i]
            at = start + len(text) - len(text.lstrip())
            sels = text.strip()
            style = bool(sels) and not sels.startswith("@")
            if style:
                new = [x for one in split(sels) for x in each(one.strip(), "style" in open_)]
                if new != [one.strip() for one in split(sels)]:
                    assert css[at : at + len(sels)] == sels, f"a comment inside a selector list: {sels[:80]}"
                    out_ += [css[done:at], ",".join(new)]
                    done = at + len(sels)
            open_.append("style" if style else "at")
            start = i + 1
        elif ch == "}":
            open_.pop()
            start = i + 1
        elif ch == ";":
            start = i + 1
        i += 1
    return "".join(out_) + css[done:]


def nested_in_held(sel: str) -> str:
    """A rule nested in a held one is held already: what it styles is the outer rule's element or under it."""
    parts, combs = chain(sel)
    assert not ("&" in parts[0] and combs and combs[0] in "+~"), f"a sibling of the outer rule's element may stand outside the root: {sel}"
    return sel


def held(css: str, root: str) -> str:
    """Every style rule of a board's sheet held to `root` (before any pseudo-element)."""

    def each(sel: str, nested: bool) -> list[str]:
        if nested:
            return [nested_in_held(sel)]
        m = PSEUDO_ELEMENT.search(sel)
        return hold(sel[: m.start()], root, m.group(1)) if m else hold(sel, root)

    return restyle(re.sub(r"/\*.*?\*/", "", css, flags=re.S), each)


def rescope(css: str) -> str:
    """`S:where(R, R *)` as `hold()` writes it, wherever it still stands."""

    def each(sel: str, nested: bool) -> list[str]:
        m = re.fullmatch(rf"(.*?):where\(({ROOT}), \2 \*\)(::?[\w-]+)?", sel, re.S)
        if not m:
            return [sel]
        return [nested_in_held((m.group(1) or "&") + (m.group(3) or ""))] if nested else hold(m.group(1), m.group(2), m.group(3) or "")

    return restyle(css, each)


def unheld(sel: str) -> tuple[str, str, str] | None:
    """The `(selector, root, pseudo-element)` the first of `hold()`'s selectors was written from."""
    p = PSEUDO_ELEMENT.search(sel)
    body, pseudo = (sel[: p.start()], p.group(1)) if p else (sel, "")
    m = re.search(rf":where\(({ROOT})\)", body)
    if not m:
        return None
    before, after = body[: m.start()], body[m.end() :]
    if after.startswith(" ") and (not before or before[-1] in " >"):
        after = after[1:]
        # `K:is(A k)`, its last `:is(`: `A K`
        at = [m.start() for m in re.finditer(r":is\(", after)]
        for i in reversed(at):
            if i + 3 + closing(after[i + 3 :]) != len(after) - 1:
                continue
            subject, (parts, _) = after[:i] or "*", chain(after[i + 4 : -1])
            if len(parts) > 1 and parts[-1] == key(subject):
                after = after[i + 4 : -1 - len(parts[-1])] + subject
                break
    elif not before or before[-1] in " >":
        before += "*"
    return before + after, m.group(1), pseudo


def loose(css: str) -> list[str]:
    """The selectors of a held sheet that are not as `hold()` writes them."""
    bad: list[str] = []
    group: list[str] = []

    def each(sel: str, nested: bool) -> list[str]:
        if re.search(rf":where\((?:{ROOT}), ", sel) or (not nested and not re.search(rf":where\((?:{ROOT})\)|(?:^| )(?:{ROOT})$", sel)):
            bad.append(sel)
        elif not nested and group:
            if group.pop(0) != sel:
                bad.append(sel)
                group.clear()
        elif not nested and (was := unheld(sel)):
            want = hold(*was)
            if want[0] != sel:
                bad.append(sel)
            group.extend(want[1:])
        return [sel]

    restyle(css, each)
    return bad + group


if sys.argv[1] in ("--rescope", "--check"):
    failed = False
    for sheet in [Path(p) for p in sys.argv[2:]] or [out / "ask.css", out / "screens.css"]:
        was = sheet.read_text(encoding="utf-8")
        if sys.argv[1] == "--rescope":
            sheet.write_text(rescope(was), encoding="utf-8")
        for sel in loose(sheet.read_text(encoding="utf-8")):
            failed = True
            print(f"{sheet.name}: not as tools/boards.py holds a rule to its screen (run --rescope): {sel}", file=sys.stderr)
    sys.exit(1 if failed else 0)


def no_selection(css: str) -> str:
    """9c's and 9a's sheets without the boards' `.scr ::selection`: it gives every element in the app a selection style
    of its own to work out. The app's own sheets say that
    colour (waves/active #66581). The screens keep theirs, which reach only what is in them."""
    return re.sub(r"(?m)^\.scr ::selection\{[^}]*\}\n?", "", css)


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
(out / "board9c.css").write_text(head + root + "\n" + c_frames + f"\n@scope (.bd) to (.th, {SCREEN_ROOTS}) {{\n" + no_selection(c_rules) + "\n}\n", encoding="utf-8")
# 9a stops at the phone's sheets too (they are 9c's),
# and at an ask card.
(out / "board9a.css").write_text(head + a_frames + f"\n@scope (.bd) to (.sh, .rail, .col, .sft, .main, .sheet, .ask, {SCREEN_ROOTS}) {{\n" + no_selection(a_rules) + "\n}\n", encoding="utf-8")
# The ask card is one shared part (16a's, carried by 9c) wherever it is
# drawn, so in a thread it takes 9c's rules alone. 9a holds an older card,
# and its `.comp` is the thread's composer: mixed in, the field of an answer
# in words came out as the browser's bare textarea, then as a composer.
# Every 9c rule again, each selector held to a card in a thread and what is
# in it (`hold`). (Not a scope rooted at the card: a scoped selector's ancestors must
# sit below the root, and the card's rules ask for `.scr`, `.phn`, `.msgs`.)
(out / "ask.css").write_text(head + "@scope (.bd) {\n" + held(c_rules, ".th .ask") + "\n}\n", encoding="utf-8")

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
    screens.append(f"/* {board}, held to .{cls} */\n" + held(rules, f".{cls}"))
(out / "screens.css").write_text(head + "@scope (.bd) {\n" + "\n".join(screens) + "\n}\n", encoding="utf-8")

print(f"board9c.css board9a.css ask.css screens.css picker.css sprite.svg ({len(symbols)} symbols) -> {out}")
