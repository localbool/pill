#!/usr/bin/env python3
"""Writes a small PE file with real import tables and no code, for the tests of
what reads them (check-windows-crt.py).

    fake-pe.py <out> [--says <key>=<value>]... [--delay <dll>]... <dll>...

--says gives it a version resource that says so (CompanyName=...); an empty
--says one that says nothing.
"""

import struct
import sys

out, names = sys.argv[1], sys.argv[2:]
load, delay, says = [], [], None
while names:
    if names[0] == "--says":
        says = (says or []) + [names[1].split("=", 1)] * bool(names[1])
        names = names[2:]
    elif names[0] == "--delay":
        delay.append(names[1])
        names = names[2:]
    else:
        load.append(names.pop(0))

RVA, RAW = 0x1000, 0x400
body, text = b"", b""
tables = 20 * (len(load) + 1) + 32 * (len(delay) + 1)
# Import lookup and address tables of nothing: one empty entry for all.
empty, at = RVA + tables, tables + 16


def name(dll):
    global text
    rva = RVA + at + len(text)
    text += dll.encode() + b"\0"
    return rva


for dll in load:
    body += struct.pack("<IIIII", empty, 0, 0, name(dll), empty)
body += bytes(20)
delay_rva = RVA + len(body)
for dll in delay:
    body += struct.pack("<IIIIIIII", 1, name(dll), empty, empty, empty, 0, 0, 0)
body += bytes(32) + bytes(16) + text
directories = [(0, 0)] * 16


def pad4(b):
    return b + bytes(-len(b) % 4)


def block(key, text, value, inner=()):
    out = pad4(bytes(6) + (key + "\0").encode("utf-16-le")) + value
    for b in inner:
        out = pad4(out) + b
    return struct.pack("<HHH", len(out), len(value) // 2 if text else len(value), text) + out[6:]


if says is not None:
    body = pad4(body)
    strings = [block(key, 1, (value + "\0").encode("utf-16-le")) for key, value in says]
    info = block("VS_VERSION_INFO", 0, struct.pack("<13I", 0xFEEF04BD, 0x10000, *[0] * 11), [
        block("VarFileInfo", 1, b"", [block("Translation", 0, struct.pack("<HH", 0x409, 0x4B0))]),
        block("StringFileInfo", 1, b"", [block("040904B0", 1, b"", strings)]),
    ])
    # An icon beside it, and the version: by type, then name and language.
    tree = struct.pack("<IIHHHH", 0, 0, 0, 0, 0, 2) + struct.pack("<IIII", 3, 0x80000000 | 32, 16, 0x80000000 | 32)
    tree += struct.pack("<IIHHHHII", 0, 0, 0, 0, 0, 1, 1, 0x80000000 | 56)
    tree += struct.pack("<IIHHHHII", 0, 0, 0, 0, 0, 1, 0x409, 80)
    directories[2] = (RVA + len(body), len(tree) + 16 + len(info))
    tree += struct.pack("<IIII", RVA + len(body) + 96, len(info), 0, 0)
    body += tree + info
body += bytes(-len(body) % 512)

directories[1] = (RVA, 20 * (len(load) + 1)) if load else (0, 0)
directories[13] = (delay_rva, 32 * (len(delay) + 1)) if delay else (0, 0)
optional = struct.pack("<HBBIIIII", 0x20B, 14, 0, 0, len(body), 0, 0, RVA)
optional += struct.pack("<QIIHHHHHHIIIIHHQQQQII", 0x140000000, 0x1000, 0x200, 6, 0, 0, 0, 6, 0, 0, RVA + 0x1000 * (1 + len(body) // 0x1000), RAW, 0, 3, 0, 0x100000, 0x1000, 0x100000, 0x1000, 0, 16)
optional += b"".join(struct.pack("<II", *d) for d in directories)
header = b"MZ" + bytes(58) + struct.pack("<I", 64)
header += b"PE\0\0" + struct.pack("<HHIIIHH", 0x8664, 1, 0, 0, 0, len(optional), 0x22) + optional
header += struct.pack("<8sIIIIIIHHI", b".rdata", len(body), RVA, len(body), RAW, 0, 0, 0, 0, 0x40000040)
with open(out, "wb") as f:
    f.write(header + bytes(RAW - len(header)) + body)
