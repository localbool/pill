#!/usr/bin/env python3
"""Every crate pill-pdf-wasm links, with its license: fails on any crate
whose license has no permissive choice (GPL, AGPL, LGPL, SSPL and the like
only) or names no license at all.

  cargo metadata --format-version 1 --locked [--filter-platform T] | license_check.py LABEL
"""
import json
import re
import sys

PERMISSIVE = {
    "MIT", "MIT-0", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Zlib",
    "Unicode-3.0", "Unicode-DFS-2016", "BSL-1.0", "CC0-1.0", "0BSD", "Unlicense",
    "OFL-1.1", "bzip2-1.0.6", "CDLA-Permissive-2.0",
    # The Independent JPEG Group's: permissive, with an acknowledgement.
    "IJG",
    # File-level weak copyleft: fine to link unmodified, listed in the table.
    "MPL-2.0",
}
COPYLEFT = re.compile(r"\b(A?GPL|LGPL|SSPL|EUPL|OSL|CDDL)", re.I)


def ok(expr: str) -> bool:
    """Whether an SPDX expression leaves a permissive choice: OR takes either
    side, AND needs both, parentheses group, `a/b` is the old OR."""
    toks = re.findall(r"\(|\)|[^\s()]+", expr.replace("/", " OR "))
    pos = 0

    def peek():
        return toks[pos] if pos < len(toks) else None

    def take():
        nonlocal pos
        pos += 1
        return toks[pos - 1]

    def factor():
        if peek() == "(":
            take()
            v = alt()
            if peek() == ")":
                take()
            return v
        name = take()
        if peek() == "WITH":
            take()
            take()
        return name.rstrip("+") in PERMISSIVE

    def both():
        v = factor()
        while peek() == "AND":
            take()
            v = factor() and v
        return v

    def alt():
        v = both()
        while peek() == "OR":
            take()
            v = both() or v
        return v

    try:
        return bool(toks) and alt() and pos == len(toks)
    except IndexError:
        return False


def main() -> int:
    label = sys.argv[1] if len(sys.argv) > 1 else "host"
    meta = json.load(sys.stdin)
    pkgs = {p["id"]: p for p in meta["packages"]}
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
    root = next(p["id"] for p in meta["packages"] if p["name"] == "pill-pdf-wasm")
    # What ships: normal dependencies from the root, transitively (build
    # scripts and proc macros counted too: they run at build time).
    seen, todo = set(), [root]
    while todo:
        cur = todo.pop()
        if cur in seen:
            continue
        seen.add(cur)
        for d in nodes[cur]["deps"]:
            kinds = {k["kind"] for k in d["dep_kinds"]}
            if cur == root and kinds == {"dev"}:
                continue
            if kinds - {"dev"}:
                todo.append(d["pkg"])
    seen.discard(root)
    rows, bad, licenses = [], [], {}
    for pid in sorted(seen, key=lambda i: (pkgs[i]["name"], pkgs[i]["version"])):
        p = pkgs[pid]
        lic = p.get("license") or ("file:" + p["license_file"] if p.get("license_file") else "")
        src = "darkline" if "darkline" in (p.get("source") or "") else ("crates.io" if p.get("source") else "path")
        rows.append((p["name"], p["version"], lic, src))
        licenses[lic] = licenses.get(lic, 0) + 1
        if not lic or not ok(lic) or (COPYLEFT.search(lic) and not ok(lic)):
            bad.append((p["name"], p["version"], lic))
    w = max(len(r[0]) for r in rows)
    print(f"== {label}: {len(rows)} crates")
    for r in rows:
        print(f"  {r[0]:<{w}}  {r[1]:<10}  {r[3]:<9}  {r[2]}")
    print(f"== {label}: license expressions")
    for lic, n in sorted(licenses.items(), key=lambda x: -x[1]):
        print(f"  {n:>4}  {lic}")
    if bad:
        print(f"FAIL {label}: crates without a permissive license:")
        for b in bad:
            print(f"  {b[0]} {b[1]}: {b[2] or '(none)'}")
        return 1
    print(f"OK {label}: every crate has a permissive license (no GPL/AGPL/LGPL/SSPL-only)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
