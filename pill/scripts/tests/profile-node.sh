#!/usr/bin/env bash
# Tests of pill/scripts/profile-node/, offline and on any OS: a hand-made
# `sample` report, function-starts table and symbol cache stand in for a
# live node, and stub `otool`/`objdump` commands over a synthetic segment
# stand in for a stripped binary. Checks infn.py's inclusive shares and its
# refusal of offsets that are not function starts, symall.py's buckets with
# --src-root, paths.py, below.py (and its hint when nothing matches),
# leafstk.py (and that it shows an app Location over a dependency's),
# busy.py, bucket.py, that wait leaves are left out, that offsets missing
# from the cache are reported, that a file which is not a report fails, the
# Location decoder keeping every Location, the UUID that binds function
# starts and cache to one build, fat binaries being refused, and failures
# leaving no file behind. Needs python3.
#
#   bash pill/scripts/tests/profile-node.sh
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
dir="$here/profile-node"
# Fails closed before the trap is set: a failed mktemp would leave tmp empty,
# and every "$tmp/..." path below would be one under /.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-profile-node-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0

ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
says() { # <name> <text> <script> <args...>: passes when the output holds text
  local name="$1" want="$2" script="$3"; shift 3
  if (cd "$tmp" && python3 -I "$dir/$script" "$@") >"$tmp/out" 2>"$tmp/err"; then
    if grep -qF -- "$want" "$tmp/out"; then ok "$name"; else bad "$name: no '$want' in: $(tr '\n' '|' <"$tmp/out")"; fi
  else
    bad "$name: exit $? ($(tail -n 3 "$tmp/err" | tr '\n' ' '))"
  fi
}
fails() { # <name> <text> <script> <args...>: passes when it exits non-zero saying text
  local name="$1" want="$2" script="$3"; shift 3
  if (cd "$tmp" && python3 -I "$dir/$script" "$@") >"$tmp/out" 2>"$tmp/err"; then
    bad "$name: exited 0"
  elif grep -qF -- "$want" "$tmp/out" "$tmp/err"; then ok "$name"
  else bad "$name: no '$want' in: $(cat "$tmp/err" | tr '\n' '|')"; fi
}

# Two threads, 14 samples, 10 of them busy:
#   Thread_1: A(0x1004) > B(0x2010) 6 busy, A > __psynch_cvwait 4 waiting
#   Thread_2: C(0x3008) > realpath 3 busy, C > B(0x2020) 1 busy
# Functions start at 0x1000 (A), 0x2000 (B), 0x3000 (C).
L='load address 0x100314000'
cat >"$tmp/sample.txt" <<EOF
Analysis of sampling pill-node (pid 4242) every 1 millisecond
Process:         pill-node [4242]
Path:            /Users/USER/*/pill-node

Call graph:
    10 Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)
    + 10 start  (in dyld) + 6688  [0x199e03e80]
    +   10 ???  (in pill-node)  $L + 0x1004  [0x100315004]
    +     6 ???  (in pill-node)  $L + 0x2010  [0x100316010]
    +     4 __psynch_cvwait  (in libsystem_kernel.dylib) + 8  [0x19a19850c]
    4 Thread_2
    + 4 thread_start  (in libsystem_pthread.dylib) + 8  [0x19a1d5b80]
    +   4 ???  (in pill-node)  $L + 0x3008  [0x100317008]
    +     3 realpath\$DARWIN_EXTSN  (in libsystem_c.dylib) + 60  [0x19a0a1b2c]
    +     1 ???  (in pill-node)  $L + 0x2020  [0x100316020]

Total number in stack (recursive counted multiple times):
EOF
cat >"$tmp/fstarts.txt" <<'EOF'
/somewhere/pill-node:
0000000100001000
0000000100002000
0000000100003000
0000000100004000
EOF
cat >"$tmp/cache.json" <<'EOF'
{"0x1004": {"fn": "0x1000..0x2000", "locs": ["/build/src/crates/engine/src/a.rs:10"], "strs": []},
 "0x2010": {"fn": "0x2000..0x3000", "locs": ["/build/src/crates/engine/src/b.rs:20", "/cargo/registry/src/x/lib.rs:1"], "strs": ["'b says hi'"]},
 "0x2020": {"fn": "0x2000..0x3000", "locs": ["/build/src/crates/engine/src/b.rs:20", "/cargo/registry/src/x/lib.rs:1"], "strs": ["'b says hi'"]},
 "0x3008": {"fn": "0x3000..0x4000", "locs": ["/rustc/abc/library/std/src/fs.rs:5"], "strs": []}}
EOF
cache=(--cache "$tmp/cache.json" --src-root /build/src)

says "infn: a function's share counts each stack once" "B: 7 / 10 busy = 70.0%" infn.py sample.txt --fstarts fstarts.txt A=0x1000 B=0x2000
says "infn: wait leaves are not busy" "A: 6 / 10 busy = 60.0%" infn.py sample.txt --fstarts fstarts.txt A=0x1000
says "symall: busy leaves go to the innermost app frame" "     7  70.0%  crates/engine/src/b.rs:20" symall.py sample.txt "${cache[@]}"
says "symall: std-only stacks are None" "     3  30.0%  None" symall.py sample.txt "${cache[@]}"
says "symall: without --src-root the build path stays" "/build/src/crates/engine/src/b.rs:20" symall.py sample.txt --cache "$tmp/cache.json"
says "paths: app chain root to leaf, filtered" "6 a.rs:10 > b.rs:20  ||leaf ???" paths.py sample.txt "${cache[@]}" --filter a.rs
says "below: what runs under a location" "6 crates/engine/src/b.rs:20" below.py sample.txt crates/engine/src/a.rs "${cache[@]}"
says "leafstk: stacks ending in a leaf" "0x3008" leafstk.py sample.txt realpath "${cache[@]}" --frames 2
# A frame whose sorted Locations start with a dependency: leafstk shows the app's.
sed 's|"locs": \["/rustc/abc/library/std/src/fs.rs:5"\]|"locs": ["/cargo/registry/src/x/lib.rs:1", "/build/src/crates/engine/src/c.rs:30"]|' \
  "$tmp/cache.json" >"$tmp/cache-dep.json"
says "leafstk: shows the app Location, not a dependency's" "0x3008  crates/engine/src/c.rs:30" leafstk.py sample.txt realpath --cache "$tmp/cache-dep.json" --src-root /build/src --frames 2
if grep -qF "/cargo/registry" "$tmp/out"; then bad "leafstk: no dependency Location shown when an app one exists"; else ok "leafstk: no dependency Location shown when an app one exists"; fi
says "busy: threads by busy samples" "== Thread_1 busy 6" busy.py sample.txt
says "busy: the second thread" "== Thread_2 busy 4" busy.py sample.txt
says "bucket: keys after --skip" "4 0x3008" bucket.py sample.txt --skip 1 --frames 1
says "bucket: hottest leaves" "3 realpath\$DARWIN_EXTSN" bucket.py sample.txt --skip 1 --frames 1
says "a cache that lacks offsets says so" "# 4 offsets not in the cache and no --binary" symall.py sample.txt --cache "$tmp/none.json"
fails "--binary needs --fstarts" "--binary needs --fstarts" symall.py sample.txt --cache "$tmp/none.json" --binary /nonexistent
fails "a file that is not a report fails" "not a \`sample\` report" infn.py fstarts.txt --fstarts fstarts.txt A=0x1000
fails "missing function starts and no binary fail" "pass --binary to extract it" infn.py sample.txt --fstarts "$tmp/none.txt" A=0x1000

says "below: no match hints at --src-root" "# no frame matched crates/engine/src/a.rs (check --src-root)" below.py sample.txt crates/engine/src/a.rs --cache "$tmp/cache.json"
fails "infn: a mid-function offset is refused with its start" "0x1004 is not a function start (inside fn 0x1000..0x2000)" infn.py sample.txt --fstarts fstarts.txt A=0x1004

# A sample with no busy leaf at all.
cat >"$tmp/wait.txt" <<EOF
Process:         pill-node [4242]

Call graph:
    5 Thread_1
    + 5 start  (in dyld) + 6688  [0x199e03e80]
    +   5 ???  (in pill-node)  $L + 0x1004  [0x100315004]
    +     5 __psynch_cvwait  (in libsystem_kernel.dylib) + 8  [0x19a19850c]

Total number in stack (recursive counted multiple times):
EOF
says "infn: an all-wait sample exits 0" "A: 0 / 0 busy = n/a" infn.py wait.txt --fstarts fstarts.txt A=0x1000

# --- From a binary, with stub otool/objdump ---------------------------------
# Each fake binary is a file of segment bytes; <bin>.otool, <bin>.fstarts and
# <bin>.dis are what the stubs print for it, and <bin>.disfail makes
# `objdump -d` fail.
stub="$tmp/stub"; mkdir -p "$stub"
cat >"$stub/otool" <<'EOF'
#!/bin/sh
for a; do bin=$a; done
cat "$bin.otool"
EOF
cat >"$stub/objdump" <<'EOF'
#!/bin/sh
for a; do bin=$a; done
case "$1" in
  --macho) cat "$bin.fstarts" ;;
  -d) if [ -e "$bin.disfail" ]; then echo "objdump: cannot read $bin" >&2; exit 1; fi
      cat "$bin.dis" ;;
esac
EOF
chmod +x "$stub/otool" "$stub/objdump"
# One __TEXT segment holding 14 Location statics. Sorted, the 11 dependency
# Locations and the one absolute app path come before the app's 2 relative
# ones, so a cut to 12 before the app filter would name sessions.rs, not
# drive.rs (the file most of the function's app Locations are in).
cat >"$tmp/mkbin.py" <<'EOF'
import struct, sys
out, uuid = sys.argv[1], sys.argv[2]
base = 0x100000000
locs = [(f"/cargo/registry/src/dep/lib.rs", n) for n in range(1, 12)]
locs += [("/private/tmp/x-src/crates/engine/src/sessions.rs", 2137), ("src/drive.rs", 1414), ("src/drive.rs", 1500)]
data = bytearray(0x2000)
dis, s_at = [], 0x1000
for i, (path, line) in enumerate(locs):
    at = 0x100 + 24 * i
    data[s_at : s_at + len(path)] = path.encode()
    data[at : at + 24] = struct.pack("<QQII", base + s_at, len(path), line, 5)
    s_at += len(path)
    dis += [f"100001{i:03x}: adrp x8, 0x{base:x}", f"100001{i:03x}: add x8, x8, #0x{at:x}"]
open(out, "wb").write(data)
open(out + ".dis", "w").write("\n".join(dis) + "\n")
open(out + ".otool", "w").write(
    f"Load command 0\n      cmd LC_SEGMENT_64\n  segname __TEXT\n   vmaddr 0x{base:016x}\n"
    f"   vmsize 0x0000000000002000\n  fileoff 0\n filesize {len(data)}\n"
    f"Load command 1\n     cmd LC_UUID\n cmdsize 24\n    uuid {uuid}\n"
)
EOF
for n in 1 2 3 4; do
  mkdir -p "$tmp/fake$n"
  python3 -I "$tmp/mkbin.py" "$tmp/fake$n/pill-node" "$n$n$n$n$n$n$n$n-0000-0000-0000-000000000000"
  cp "$tmp/fstarts.txt" "$tmp/fake$n/pill-node.fstarts"
done
printf '/x/pill-node:\n' >"$tmp/fake3/pill-node.fstarts"   # objdump finds no starts
: >"$tmp/fake4/pill-node.disfail"                          # objdump -d fails
printf '\312\376\272\276\0\0\0\2' >"$tmp/fat"                # a fat (universal) Mach-O
absent() { if [ -e "$tmp/$2" ]; then bad "$1: $2 was written"; else ok "$1"; fi; }
U1=11111111-0000-0000-0000-000000000000

PATH="$stub:$PATH" says "symall: more than 12 dependency Locations don't crowd out the app's" "100.0%  src/drive.rs:1414,1500" symall.py sample.txt --cache fresh.json --binary fake1/pill-node --fstarts f1.txt
if python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); print(len(d["0x1004"]["locs"]), d["__meta__"]["uuid"])' "$tmp/fresh.json" 2>&1 | grep -qx "14 $U1"; then
  ok "the cache keeps every Location and the binary's UUID"
else bad "the cache keeps every Location and the binary's UUID: $(head -c 300 "$tmp/fresh.json")"; fi
if head -1 "$tmp/f1.txt" | grep -qx "# uuid $U1"; then ok "made function starts record the UUID"; else bad "made function starts record the UUID: $(head -1 "$tmp/f1.txt")"; fi
PATH="$stub:$PATH" says "sym: the app's Locations print first" "... 11 more Locations" sym.py --binary fake1/pill-node --fstarts f1.txt --max 3 0x1004
PATH="$stub:$PATH" says "sym: --max 3 shows all three app Locations, dependencies after" "loc src/drive.rs:1500" sym.py --binary fake1/pill-node --fstarts f1.txt --max 3 0x1004
PATH="$stub:$PATH" fails "a symbol cache from another build is refused" "A symbol cache belongs to one build" symall.py sample.txt --cache fresh.json --binary fake2/pill-node --fstarts f2.txt
PATH="$stub:$PATH" fails "function starts from another build are refused" "Function starts belong to one build" infn.py sample.txt --fstarts f1.txt --binary fake2/pill-node A=0x1000
PATH="$stub:$PATH" says "old function starts without a UUID still load" "A: 6 / 10 busy" infn.py sample.txt --fstarts fstarts.txt --binary fake2/pill-node A=0x1000
PATH="$stub:$PATH" says "an old cache without a UUID still loads" "70.0%  crates/engine/src/b.rs:20" symall.py sample.txt "${cache[@]}" --binary fake2/pill-node --fstarts fstarts.txt
fails "a fat binary is refused (infn)" "lipo -thin arm64" infn.py sample.txt --fstarts fat.txt --binary fat A=0x1000
fails "a fat binary is refused (sym)" "lipo -thin arm64" sym.py --binary fat --fstarts fstarts.txt 0x1004
absent "a fat binary writes no function starts" fat.txt
PATH="$stub:$PATH" fails "no function starts: refused" "found no function starts" infn.py sample.txt --fstarts f3.txt --binary fake3/pill-node A=0x1000
absent "no function starts: no file left to stick" f3.txt
PATH="$stub:$PATH" fails "a failed objdump -d is an error" "objdump -d failed" symall.py sample.txt --cache f4.json --binary fake4/pill-node --fstarts f4.txt
absent "a failed objdump -d caches nothing" f4.json
if ls -A "$tmp" | grep -q '\.tmp$'; then bad "no temp files left behind"; else ok "no temp files left behind"; fi

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
