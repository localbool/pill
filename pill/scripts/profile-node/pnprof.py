"""Shared code for the stripped-binary pill-node profiling scripts.

Standard library only; the scripts beside this file run with `python3 -I`
(which leaves the script's folder off sys.path, so each appends it to find
this module).

A release pill-node is stripped: `sample` prints its frames as
`??? (in pill-node) load address 0x... + 0xOFFSET`. The offsets are turned
into source by:

1. function bounds from the Mach-O function-starts table
   (`objdump --macho --function-starts`);
2. disassembling the function each sampled frame falls in and decoding its
   `adrp`/`add` pairs: the targets that are Rust `core::panic::Location`
   statics give `file.rs:line` (every bounds check, unwrap and expect
   leaves one), the ones that are C strings give log messages.

Function starts and the symbol cache belong to one build: both record the
binary's LC_UUID when they are made, and a later run given a --binary with
another UUID is refused.
"""

import bisect
import json
import os
import re
import struct
import subprocess
import tempfile

# __TEXT's vmaddr in an arm64 macOS executable; offsets in `sample` and in
# the function-starts table are relative to it.
TEXT_BASE = 0x100000000

# Leaf frames that are a thread waiting, not working.
WAIT = (
    "__psynch_cvwait",
    "kevent",
    "__workq_kernreturn",
    "mach_msg2_trap",
    "__semwait",
    "__psynch_mutexwait",
    "swtch_pri",
    "__select",
    "__wait4",
    "__ulock_wait",
)

# The first 4 bytes of a fat (universal) Mach-O, either byte order, 32- and
# 64-bit fat headers.
FAT_MAGIC = {"cafebabe", "bebafeca", "cafebabf", "bfbafeca"}

_NODE = re.compile(r"^(\s*[+!:| ]*)(\d+)\s+(.*)$")
_OFFSET = re.compile(r"\+ (0x[0-9a-f]+)  \[")


class Sample:
    """One `sample <pid> <secs>` report: its call-graph tree, flattened."""

    def __init__(self, path, image=None):
        lines = open(path, encoding="utf-8", errors="replace").read().split("\n")
        self.image = image or _header(lines, "Process:") or "pill-node"
        try:
            start = next(i for i, l in enumerate(lines) if l.startswith("Call graph:"))
            end = next(i for i, l in enumerate(lines) if l.startswith("Total number in stack"))
        except StopIteration:
            raise SystemExit(f"{path}: not a `sample` report (no 'Call graph:' section)")
        # (depth, count, frame text) in tree order.
        self.nodes = []
        for line in lines[start + 1 : end]:
            m = _NODE.match(line)
            if m:
                self.nodes.append((len(m.group(1)), int(m.group(2)), m.group(3)))

    def offset(self, frame):
        """The image offset of a frame in the sampled binary, else None."""
        m = _OFFSET.search(frame)
        return m.group(1) if m and f"(in {self.image})" in frame else None

    def label(self, frame):
        """An offset for the binary's own frames, the symbol for any other."""
        return self.offset(frame) or frame.split("  (")[0].strip()

    def walk(self):
        """Yield (count, stack, leaf frame, thread) for every leaf."""
        stack = []
        thread = None
        for i, (depth, count, frame) in enumerate(self.nodes):
            if frame.startswith("Thread_") and depth <= 4:
                thread = frame.split()[0]
                stack = []
                continue
            while stack and stack[-1][0] >= depth:
                stack.pop()
            stack.append((depth, frame))
            leaf = i + 1 >= len(self.nodes) or self.nodes[i + 1][0] <= depth
            if leaf:
                yield count, [f for _, f in stack], frame, thread

    def busy(self, extra_wait=()):
        """[(count, stack, leaf symbol, thread)] for leaves that are not waits."""
        waits = WAIT + tuple(extra_wait)
        return [
            (c, st, leaf.split("  (")[0].strip(), t)
            for c, st, leaf, t in self.walk()
            if not any(w in leaf for w in waits)
        ]


def _header(lines, key):
    for line in lines[:40]:
        if line.startswith(key):
            # "Process:         pill-node [83498]"
            return line[len(key) :].strip().split(" [")[0].strip() or None
    return None


def is_app(loc):
    """A Location in the binary's own source, not a dependency or std."""
    return "/cargo/registry" not in loc and "/rustc/" not in loc


def check_thin(binary):
    """Refuse a fat (universal) Mach-O: otool and objdump disagree on it."""
    if not os.path.isfile(binary):
        raise SystemExit(f"{binary}: no such binary")
    with open(binary, "rb") as f:
        magic = f.read(4).hex()
    if magic in FAT_MAGIC:
        raise SystemExit(
            f"{binary}: a fat (universal) Mach-O. Take the arm64 slice first:\n"
            f"  lipo -thin arm64 {binary} -output pill-node.arm64\n"
            "and pass that as --binary."
        )


def binary_uuid(binary):
    """The binary's LC_UUID, from `otool -l`, else None."""
    check_thin(binary)
    r = subprocess.run(["otool", "-l", binary], capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit(f"otool -l {binary} failed: {r.stderr.strip()[-300:]}")
    in_uuid = False
    for l in r.stdout.split("\n"):
        l = l.strip()
        if l.startswith("cmd "):
            in_uuid = l == "cmd LC_UUID"
        elif in_uuid and l.startswith("uuid "):
            return l.split()[1].upper()
    return None


def write_atomic(path, text):
    """Write a file whole or not at all: a temp file beside it, then rename."""
    d = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(dir=d, prefix="." + os.path.basename(path) + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(text)
        umask = os.umask(0)
        os.umask(umask)
        os.chmod(tmp, 0o666 & ~umask)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _parse_starts(text):
    return sorted(
        int(l.strip(), 16)
        for l in text.split("\n")
        if re.match(r"^[0-9a-f]{16}$", l.strip())
    )


def _stored_uuid(text):
    for l in text.split("\n")[:5]:
        if l.startswith("# uuid "):
            return l.split()[2].upper()
    return None


def load_starts(fstarts, binary=None):
    """Sorted function-start addresses (with TEXT_BASE).

    `fstarts` is `objdump --macho --function-starts <binary>` output, with a
    `# uuid <UUID>` first line when this module made it. When the file does
    not exist and `binary` is given, it is made first. When both exist and
    the file records a UUID, it must be the binary's.
    """
    uuid = binary_uuid(binary) if binary else None
    if not os.path.exists(fstarts):
        if not binary:
            raise SystemExit(f"{fstarts}: missing; pass --binary to extract it")
        r = subprocess.run(
            ["objdump", "--macho", "--function-starts", binary],
            capture_output=True, text=True,
        )
        if r.returncode != 0:
            raise SystemExit(f"objdump --function-starts {binary} failed: {r.stderr.strip()[-300:]}")
        starts = _parse_starts(r.stdout)
        if not starts:
            raise SystemExit(f"{binary}: objdump found no function starts; {fstarts} not written")
        write_atomic(fstarts, (f"# uuid {uuid}\n" if uuid else "") + r.stdout)
        return starts
    text = open(fstarts).read()
    stored = _stored_uuid(text)
    if uuid and stored and stored != uuid:
        raise SystemExit(
            f"{fstarts} is for the binary with UUID {stored}, but {binary} is {uuid}. "
            "Function starts belong to one build: extract them again into a new file."
        )
    starts = _parse_starts(text)
    if not starts:
        raise SystemExit(f"{fstarts}: no function starts in it")
    return starts


def function_of(starts, offset):
    """(start, end) image offsets of the function an offset falls in."""
    a = TEXT_BASE + int(offset, 16)
    i = bisect.bisect_right(starts, a) - 1
    if i < 0:
        return None
    f0 = starts[i]
    f1 = starts[i + 1] if i + 1 < len(starts) else f0 + 0x1000
    return f0 - TEXT_BASE, f1 - TEXT_BASE


class Binary:
    """A stripped Mach-O, read for its Location statics and strings."""

    def __init__(self, path):
        check_thin(path)
        self.path = path
        self.data = open(path, "rb").read()
        self.segs = []
        out = subprocess.run(
            ["otool", "-l", path], capture_output=True, text=True, check=True
        ).stdout
        cur = {}
        for l in out.split("\n"):
            l = l.strip()
            if l.startswith("cmd LC_SEGMENT_64"):
                cur = {"seg": 1}
            elif cur.get("seg") and l.startswith("vmaddr"):
                cur["vm"] = int(l.split()[1], 16)
            elif cur.get("seg") and l.startswith("fileoff"):
                cur["fo"] = int(l.split()[1])
            elif cur.get("seg") and l.startswith("filesize"):
                cur["fs"] = int(l.split()[1])
                self.segs.append(cur)
                cur = {}

    def read(self, addr, n):
        for s in self.segs:
            if s["vm"] <= addr < s["vm"] + s["fs"]:
                o = s["fo"] + addr - s["vm"]
                return self.data[o : o + n]
        return None

    def pointer(self, addr):
        b = self.read(addr, 8)
        if not b:
            return None
        # Chained fixups: the low 36 bits hold the target.
        t = struct.unpack("<Q", b)[0] & ((1 << 36) - 1)
        return t + TEXT_BASE if t < TEXT_BASE else t

    def location(self, addr):
        """`file.rs:line` when addr is a core::panic::Location, else None."""
        p = self.pointer(addr)
        b = self.read(addr + 8, 16)
        if not p or not b:
            return None
        length, line, col = struct.unpack("<QII", b)
        if not (0 < length < 300 and 0 < line < 200000 and col < 1000):
            return None
        s = self.read(p, length)
        try:
            s = s.decode() if s else None
        except UnicodeDecodeError:
            return None
        return f"{s}:{line}" if s and s.endswith(".rs") else None

    def string(self, addr):
        b = self.read(addr, 80)
        if not b:
            return None
        try:
            s = b.split(b"\0")[0].decode()
        except UnicodeDecodeError:
            return None
        return s if len(s) >= 4 and s.isprintable() else None

    def function(self, f0, f1):
        """{'fn': 'start..end', 'locs': [...], 'strs': [...]} for one function."""
        r = subprocess.run(
            [
                "objdump", "-d", "--no-show-raw-insn",
                f"--start-address={hex(TEXT_BASE + f0)}",
                f"--stop-address={hex(TEXT_BASE + f1)}",
                self.path,
            ],
            capture_output=True, text=True,
        )
        if r.returncode != 0:
            # Not cached: an empty entry would stick for good.
            raise SystemExit(
                f"objdump -d failed on {self.path} at {hex(f0)}..{hex(f1)}: {r.stderr.strip()[-300:]}"
            )
        dis = r.stdout
        regs, locs, strs = {}, [], []
        for l in dis.split("\n"):
            m = re.search(r"adrp\s+(x\d+), (0x[0-9a-f]+)", l)
            if m:
                regs[m.group(1)] = int(m.group(2), 16)
                continue
            m = re.search(r"adrp\s+(x\d+), (\d+)", l)
            if m:
                regs[m.group(1)] = None
                continue
            m = re.search(r"add\s+(x\d+), (x\d+), #(0x[0-9a-f]+|\d+)", l)
            if m and regs.get(m.group(2)) is not None:
                t = regs[m.group(2)] + int(m.group(3), 0)
                loc = self.location(t)
                if loc:
                    locs.append(loc)
                else:
                    s = self.string(t)
                    if s:
                        strs.append(repr(s[:60]))
        return {
            "fn": f"{hex(f0)}..{hex(f1)}",
            # Every Location: the app filter in SymCache.app() runs later, and
            # absolute dependency paths sort before the app's relative ones.
            "locs": sorted(set(locs)),
            "strs": list(dict.fromkeys(strs))[:8],
        }


class SymCache:
    """offset -> {'fn', 'locs', 'strs'}, kept in a JSON file across runs.

    It belongs to one binary: re-extract the function starts and start a new
    cache for every new build. A cache made with --binary records the
    binary's UUID under "__meta__"; a later --binary with another UUID is
    refused. Caches without one (made before that) still load.
    """

    def __init__(self, path, binary=None, fstarts=None, src_root=None):
        self.path = path
        self.binary = binary
        self.fstarts = fstarts
        self.src_root = (src_root.rstrip("/") + "/") if src_root else None
        raw = json.load(open(path)) if path and os.path.exists(path) else {}
        meta = raw.get("__meta__") if isinstance(raw.get("__meta__"), dict) else {}
        self.entries = {
            k: v for k, v in raw.items() if k.startswith("0x") and isinstance(v, dict)
        }
        self.uuid = binary_uuid(binary) if binary else None
        stored = meta.get("uuid")
        if self.uuid and stored and stored.upper() != self.uuid:
            raise SystemExit(
                f"{path} is for the binary with UUID {stored}, but {binary} is {self.uuid}. "
                "A symbol cache belongs to one build: start a new one."
            )
        # Stamp a new cache, or keep a matching stamp. An old cache with no
        # stamp stays unstamped: nothing proves which build it came from.
        self.meta = dict(meta)
        if self.uuid and (stored or not self.entries):
            self.meta["uuid"] = self.uuid

    def fill(self, offsets):
        """Symbolize the offsets not in the cache yet (needs the binary)."""
        need = sorted({o for o in offsets if o and o not in self.entries})
        if not need or not self.binary:
            return len(need)
        starts = load_starts(self.fstarts, self.binary)
        binary = Binary(self.binary)
        by_fn = {}
        for o in need:
            bounds = function_of(starts, o)
            if bounds:
                by_fn.setdefault(bounds, []).append(o)
        for bounds, offs in by_fn.items():
            entry = binary.function(*bounds)
            for o in offs:
                self.entries[o] = entry
        if self.path:
            out = {"__meta__": self.meta, **self.entries} if self.meta else self.entries
            write_atomic(self.path, json.dumps(out))
        return 0

    def get(self, offset):
        return self.entries.get(offset, {})

    def norm(self, loc):
        if self.src_root and loc.startswith(self.src_root):
            return loc[len(self.src_root) :]
        return loc

    def app(self, offset):
        """`file.rs:l1,l2,...` of the binary's own source behind an offset.

        Dependencies (`/cargo/registry`) and std (`/rustc/`) are left out; of
        the rest, the file with the most Locations wins.
        """
        e = self.entries.get(offset)
        if not e:
            return None
        ls = [self.norm(l) for l in e.get("locs", []) if is_app(l)]
        if not ls:
            return None
        files = {}
        for l in ls:
            k = l.rsplit(":", 1)[0]
            files[k] = files.get(k, 0) + 1
        f = max(files, key=files.get)
        lines = [l.rsplit(":", 1)[1] for l in ls if l.rsplit(":", 1)[0] == f]
        return f + ":" + ",".join(lines[:4])

    def describe(self, offset):
        """app() if any, else the function, its first Location and string."""
        a = self.app(offset)
        if a:
            return a
        e = self.entries.get(offset)
        if not e:
            return offset
        loc = (e.get("locs") or [""])[0].split("/")[-1]
        s = (e.get("strs") or [""])[0][:30]
        return f"fn{e.get('fn', '?')} {loc} {s}".strip()


def add_sample_args(p):
    p.add_argument("sample", help="a `sample <pid> <secs> -file ...` report")
    p.add_argument("--image", help="the sampled binary's image name (default: the report's Process:)")


def add_cache_args(p):
    p.add_argument("--cache", required=True, help="symbol cache JSON (made when missing)")
    p.add_argument("--binary", help="the exact pill-node binary that was sampled; without it only cached offsets resolve")
    p.add_argument("--fstarts", help="function starts of --binary (made from it when missing)")
    p.add_argument("--src-root", help="build-tree prefix to strip from Locations, e.g. /build")


def open_cache(args, sample, stacks):
    if args.binary and not args.fstarts:
        raise SystemExit("--binary needs --fstarts (a path; it is made when missing)")
    cache = SymCache(args.cache, args.binary, args.fstarts, args.src_root)
    missing = cache.fill(sample.offset(f) for _, st, _, _ in stacks for f in st)
    if missing:
        print(f"# {missing} offsets not in the cache and no --binary to symbolize them")
    return cache
