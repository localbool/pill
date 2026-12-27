#!/usr/bin/env python3
"""Writes a small PE file with real import tables and no code, for the tests of
what reads them (check-windows-crt.py).

    fake-pe.py <out> [--delay <dll>]... <dll>...
"""

import struct
import sys

out, names = sys.argv[1], sys.argv[2:]
load, delay = [], []
while names:
    if names[0] == "--delay":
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
body += bytes(-len(body) % 512)

directories = [(0, 0)] * 16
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
