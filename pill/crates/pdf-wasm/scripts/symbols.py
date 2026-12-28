#!/usr/bin/env python3
"""The function names of the prebuilt PDF engine, kept beside its source
instead of in the module every browser downloads.

  python3 -I scripts/symbols.py split MODULE.wasm [MAP]
      Takes the `name` section out of MODULE, in place, and writes the function
      names to MAP (xz). Everything else in the module stays byte for byte, so
      a function keeps its number and its offset.
  python3 -I scripts/symbols.py trace [--map MAP] [FILE]
      Prints a stack trace (FILE, or standard input) with the engine's names in
      place of its `wasm-function[N]`. Without --map, by the map of the module
      in this same commit: check out the commit the app was built from first.
  python3 -I scripts/symbols.py same MAP MAP
      Fails unless both hold the same names (xz's own bytes may differ from one
      machine to the next).

MAP is text inside: `N name` a line, without the crates' hashes. Offline, no
build. See "Crash traces" in CONTRACT.md.
"""
import lzma
import pathlib
import re
import sys

MAP = pathlib.Path(__file__).resolve().parent.parent / "symbols" / "pill_pdf_wasm.symbols.txt.xz"
# reader_ops[ac70c6aec711de6c]::edit: a crate's hash says nothing to a reader.
CRATE_HASH = re.compile(r"\[[0-9a-f]{10,16}\](?=::|$|[>, )])")
FRAME = re.compile(r"wasm-function\[(\d+)\]")


def leb(buf, i):
    result = shift = 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            return result, i


def text(buf, i):
    n, i = leb(buf, i)
    return buf[i : i + n].decode(), i + n


def sections(data):
    """(id, name of a custom one, start, start of its contents, end) of each."""
    if data[:8] != b"\0asm\1\0\0\0":
        sys.exit("FAIL: not a wasm module")
    i = 8
    while i < len(data):
        start, kind = i, data[i]
        size, body = leb(data, i + 1)
        name, inner = text(data, body) if kind == 0 else (None, body)
        i = body + size
        yield kind, name, start, inner, i


def function_names(data, i, end):
    """The names in a `name` section's function subsection (number 1)."""
    names = {}
    while i < end:
        kind = data[i]
        size, i = leb(data, i + 1)
        if kind == 1:
            count, j = leb(data, i)
            for _ in range(count):
                number, j = leb(data, j)
                names[number], j = text(data, j)
        i += size
    return names


def split(module, out):
    data = module.read_bytes()
    kept, names = [data[:8]], {}
    for kind, name, start, inner, end in sections(data):
        if name == "name":
            names |= function_names(data, inner, end)
        else:
            kept.append(data[start:end])
    if not names:
        sys.exit(f"FAIL: {module} names no functions: the build has to keep them (strip = \"debuginfo\") for the map")
    module.write_bytes(b"".join(kept))
    if out:
        lines = "".join(f"{n} {CRATE_HASH.sub('', names[n])}\n" for n in sorted(names))
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(lzma.compress(lines.encode(), preset=9 | lzma.PRESET_EXTREME))
    print(f"names: {len(names)} functions' taken out, {len(data)} -> {module.stat().st_size} bytes")


def read(path):
    return lzma.decompress(path.read_bytes()).decode()


def trace(path, lines):
    names = dict(line.split(" ", 1) for line in read(path).splitlines())
    for line in lines:
        print(FRAME.sub(lambda m: names.get(m[1], m[0]), line), end="")


match sys.argv[1:]:
    case ["split", module, *out] if len(out) < 2:
        split(pathlib.Path(module), pathlib.Path(out[0]) if out else None)
    case ["trace", "--map", path, *file] if len(file) < 2:
        trace(pathlib.Path(path), open(file[0]) if file else sys.stdin)
    case ["trace", *file] if len(file) < 2:
        trace(MAP, open(file[0]) if file else sys.stdin)
    case ["same", a, b]:
        if read(pathlib.Path(a)) != read(pathlib.Path(b)):
            sys.exit(f"FAIL: {a} and {b} hold different names")
    case _:
        sys.exit("usage: symbols.py split MODULE.wasm [MAP] | trace [--map MAP] [FILE] | same MAP MAP")
