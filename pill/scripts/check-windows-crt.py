#!/usr/bin/env python3
"""Checks the programs and libraries shipped for Windows: none needs a C runtime
DLL, and none is one Pill never ships.

    python3 -I pill/scripts/check-windows-crt.py [--readobj <llvm-readobj>] <path>...

A clean Windows has no Visual C++ Redistributable: a program that imports
VCRUNTIME140.dll does not start there (0xC0000135). So everything shipped for
Windows links the C runtime in (+crt-static), and this reads each PE file's
import tables, load-time and delay-loaded, and fails on a CRT DLL in either.

The same for MinGW's runtime DLLs, which Windows has none of, and the C++
libraries that come with Visual Studio (MFC, ATL, OpenMP, ConcRT, C++/CX).

Nor may there be a Linux program, or one of those Pill leaves to the person or to
upstream to give (an agent's CLI, claude or codex; bwrap; GStreamer): the licence
notices shipped beside the rest say nothing of them.

<path> is a file, a folder (every PE file under it) or a .tar.gz (every PE file
in it, read without unpacking). A path that holds no PE file fails, and so does
a file whose tables name no DLL at all, or go on past its end: a check that read
nothing passes nothing. In a folder or a .tar.gz a link fails too: Windows gets
plain files and folders alone, and what a link leads to would not be read.

Reads the files itself, so it runs wherever Python does. --readobj also has
`llvm-readobj --coff-imports` read each one, and fails where the two disagree
(pill/scripts/build-release.sh, where LLVM is).
"""

import os
import re
import struct
import subprocess
import sys
import tarfile
import tempfile

# msvcrt.dll, with no number, is Windows' own, on every one; msvcrtd.dll is not.
CRT = re.compile(
    r"^(vcruntime|vccorlib|vcamp|vcomp|msvcp|msvcr[0-9]|msvcrtd|ucrtbase|concrt|mfcm?[0-9]|atl[0-9]|(api|ext)-ms-win-crt-"
    r"|libgcc_s|libstdc\+\+|libwinpthread|libgomp|libssp|libc\+\+|libunwind)",
    re.I,
)
NEVER = re.compile(r"^(claude|codex|bwrap|bubblewrap|(lib)?gst(reamer)?)([-_.0-9]|$)", re.I)
PROGRAM = (".exe", ".dll")


class NotRead(Exception):
    pass


def u16(b, at):
    return struct.unpack_from("<H", b, at)[0]


def u32(b, at):
    return struct.unpack_from("<I", b, at)[0]


def imports(b):
    """The DLL names of a PE file's (load-time, delay) import tables."""
    try:
        if b[:2] != b"MZ":
            raise NotRead("not a PE file")
        pe = u32(b, 0x3C)
        if b[pe : pe + 4] != b"PE\0\0":
            raise NotRead("not a PE file")
        sections, opt_size = u16(b, pe + 6), u16(b, pe + 20)
        opt = pe + 24
        magic = u16(b, opt)
        if magic == 0x20B:
            base, count_at = struct.unpack_from("<Q", b, opt + 24)[0], opt + 108
        elif magic == 0x10B:
            base, count_at = u32(b, opt + 28), opt + 92
        else:
            raise NotRead(f"an optional header of an unknown kind ({magic:#x})")
        count = u32(b, count_at)
        table = [struct.unpack_from("<IIII", b, opt + opt_size + 40 * i + 8) for i in range(sections)]

        def offset(rva):
            for vsize, vaddr, rsize, raw in table:
                if vaddr <= rva < vaddr + max(vsize, rsize):
                    if rva - vaddr >= rsize:
                        break
                    return raw + rva - vaddr
            raise NotRead(f"no bytes at {rva:#x}")

        def directory(i):
            return u32(b, count_at + 4 + 8 * i) if i < count else 0

        def name(rva):
            at = offset(rva)
            return b[at : b.index(b"\0", at)].decode("ascii")

        def entries(i, size):
            """Directory i's entries, to the empty one that ends it."""
            if not directory(i):
                return
            at = offset(directory(i))
            while True:
                # A slice past the end is empty, and would pass for that one.
                if at + size > len(b):
                    raise NotRead("an import table with no end")
                if not any(b[at : at + size]):
                    return
                yield at
                at += size

        load = {name(u32(b, at + 12)) for at in entries(1, 20)}
        # An old linker's table holds addresses, not offsets from the base.
        delay = {name(u32(b, at + 4) if u32(b, at) & 1 else u32(b, at + 4) - base) for at in entries(13, 32)}
        return load, delay
    except (struct.error, IndexError, ValueError) as err:
        raise NotRead(f"its import tables cannot be read ({err})") from err


def said_by_readobj(readobj, path):
    out = subprocess.run([readobj, "--coff-imports", path], check=True, capture_output=True, text=True).stdout
    tables, now = {"Import {": set(), "DelayImport {": set()}, None
    for line in out.splitlines():
        if line in tables:
            now = tables[line]
        elif now is not None and line.startswith("  Name: "):
            now.add(line[len("  Name: ") :].strip())
    return tables["Import {"], tables["DelayImport {"]


def programs(path):
    """(name, bytes) of every PE file at `path`; bytes None for what is no plain file or folder."""
    if os.path.isdir(path):
        for top, dirs, files in os.walk(path):
            dirs.sort()
            for file in sorted(dirs + files):
                at = os.path.join(top, file)
                if os.path.islink(at) or not (os.path.isdir(at) or os.path.isfile(at)):
                    yield os.path.relpath(at, path), None
                    continue
                if os.path.isdir(at):
                    continue
                with open(at, "rb") as f:
                    if file.lower().endswith(PROGRAM) or f.read(4).startswith((b"MZ", b"\x7fELF")):
                        f.seek(0)
                        yield os.path.relpath(at, path), f.read()
    elif path.endswith(".tar.gz"):
        with tarfile.open(path, "r:gz") as tar:
            for member in tar:
                if member.isdir():
                    continue
                if not member.isreg():
                    yield member.name, None
                    continue
                data = tar.extractfile(member).read()
                if member.name.lower().endswith(PROGRAM) or data.startswith((b"MZ", b"\x7fELF")):
                    yield member.name, data
    else:
        with open(path, "rb") as f:
            yield os.path.basename(path), f.read()


def main(args):
    readobj = None
    if args[:1] == ["--readobj"]:
        if len(args) < 2:
            sys.exit("check-windows-crt.py: --readobj needs a program")
        readobj, args = args[1], args[2:]
    if not args or args[0].startswith("-"):
        sys.exit("usage: check-windows-crt.py [--readobj <llvm-readobj>] <file, folder or .tar.gz>...")
    bad = 0

    def wrong(name, why):
        nonlocal bad
        bad += 1
        print(f"check-windows-crt.py: {name}: {why}", file=sys.stderr)

    total = 0
    for path in args:
        found = 0
        try:
            for name, data in programs(path):
                if data is None:
                    wrong(name, "is a link, or no plain file")
                    continue
                found += 1
                if NEVER.match(os.path.basename(name)):
                    wrong(name, "is a program Pill never ships")
                if data.startswith(b"\x7fELF"):
                    wrong(name, "is a Linux program")
                    continue
                try:
                    load, delay = imports(data)
                except NotRead as err:
                    wrong(name, err)
                    continue
                if not load:
                    wrong(name, "names no DLL it loads: its import table was not read")
                crt = sorted(d for d in load | delay if CRT.match(d))
                if crt:
                    wrong(name, f"needs the C runtime's DLLs ({', '.join(crt)}): it must link it in (+crt-static)")
                if readobj:
                    with tempfile.NamedTemporaryFile(suffix=".bin") as copy:
                        copy.write(data)
                        copy.flush()
                        said = said_by_readobj(readobj, copy.name)
                    if said != (load, delay):
                        wrong(name, f"llvm-readobj reads {sorted(said[0])} and {sorted(said[1])}, not {sorted(load)} and {sorted(delay)}")
        except (OSError, EOFError, tarfile.TarError, subprocess.CalledProcessError) as err:
            wrong(path, err)
        if not found:
            wrong(path, "holds no Windows program or library")
        total += found
    if bad:
        sys.exit(1)
    print(f"check-windows-crt.py: none of {total} programs and libraries needs a C runtime DLL, or is one never shipped" + (", as llvm-readobj reads them too" if readobj else ""))


main(sys.argv[1:])
