#!/usr/bin/env bash
# Tests of pill/scripts/check-windows-crt.py, offline, on small PE files made
# here (fake-pe.py): a C runtime DLL in either import table fails, in a file, a
# folder or a tarball, whatever its case; so does what cannot be read, what
# names no DLL, a path with no program in it, and another reading by
# llvm-readobj (stood in for; the real one where LLVM_READOBJ names it).
#
#   bash pill/scripts/tests/check-windows-crt.sh
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-windows-crt-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
pe() { python3 -I "$here/tests/fake-pe.py" "$@"; }
exits() { # name code args...
  local name="$1" want="$2" got=0
  shift 2
  python3 -I "$here/check-windows-crt.py" "$@" >"$tmp/out" 2>&1 || got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got, not $want: $(cat "$tmp/out")"; fi
}
says() { if grep -qF -- "$2" "$tmp/out"; then ok "$1"; else bad "$1: '$2' not in: $(cat "$tmp/out")"; fi; }

pe "$tmp/good.exe" KERNEL32.dll api-ms-win-core-synch-l1-2-0.dll --delay krun.dll
exits "system DLLs alone" 0 "$tmp/good.exe"
pe "$tmp/old.exe" KERNEL32.dll msvcrt.dll
exits "Windows' own msvcrt.dll" 0 "$tmp/old.exe"
for dll in msvcr120.dll VCRUNTIME140.dll vcruntime140_1.dll MSVCP140.dll ucrtbase.dll api-ms-win-crt-runtime-l1-1-0.dll CONCRT140.dll vcomp140.dll; do
  pe "$tmp/bad.exe" KERNEL32.dll "$dll"
  exits "$dll at load" 1 "$tmp/bad.exe"
  says "  ... named" "bad.exe: needs the C runtime's DLLs ($dll)"
  pe "$tmp/bad.exe" KERNEL32.dll --delay "$dll"
  exits "$dll delay-loaded" 1 "$tmp/bad.exe"
done
mkdir -p "$tmp/dir/cua" "$tmp/none"
cp "$tmp/good.exe" "$tmp/dir/a.exe"
echo text >"$tmp/dir/README.md"; echo text >"$tmp/none/README.md"
exits "a folder" 0 "$tmp/dir"
says "  ... its programs counted" "none of 1 programs"
cp "$tmp/bad.exe" "$tmp/dir/cua/deep"
exits "a program with another name, deep in it" 1 "$tmp/dir"
says "  ... named" "cua/deep: needs"
tar -czf "$tmp/t.tar.gz" -C "$tmp" dir
exits "the same in a tarball" 1 "$tmp/t.tar.gz"
says "  ... named" "dir/cua/deep: needs"
for name in claude.exe codex.exe codex-x86_64.exe bwrap libgstreamer-1.0-0.dll gst-launch-1.0.exe; do
  rm -rf "$tmp/never"; mkdir -p "$tmp/never"; cp "$tmp/good.exe" "$tmp/never/$name"
  exits "$name is never shipped" 1 "$tmp/never"
  says "  ... said" "$name: is a program Pill never ships"
done
rm -rf "$tmp/never"; mkdir -p "$tmp/never"; cp "$tmp/good.exe" "$tmp/never/pill.exe"
printf '<svg/>' >"$tmp/never/claude.svg"
exits "an icon named for one is no program" 0 "$tmp/never"
printf '\177ELF\002\001' >"$tmp/never/tool"
exits "nor is a Linux program" 1 "$tmp/never"
says "  ... said" "tool: is a Linux program"
exits "a folder with no program" 1 "$tmp/none"
exits "a path that is not there" 1 "$tmp/gone"
printf '#!/bin/sh\nexit 1\n' >"$tmp/placeholder.exe"
exits "a placeholder" 1 "$tmp/placeholder.exe"
says "  ... said" "not a PE file"
head -c 700 "$tmp/good.exe" >"$tmp/short.exe"
exits "a file cut short" 1 "$tmp/short.exe"
pe "$tmp/nothing.exe"
exits "one that names no DLL" 1 "$tmp/nothing.exe"
exits "no path" 1
cat >"$tmp/readobj" <<'SH'
#!/bin/sh
printf 'Import {\n  Name: KERNEL32.dll\n}\nImport {\n  Name: %s\n}\nDelayImport {\n  Name: krun.dll\n}\n' "${SAYS:-api-ms-win-core-synch-l1-2-0.dll}"
SH
chmod +x "$tmp/readobj"
exits "llvm-readobj reads the same" 0 --readobj "$tmp/readobj" "$tmp/good.exe"
SAYS=other.dll exits "llvm-readobj reads another table" 1 --readobj "$tmp/readobj" "$tmp/good.exe"
if [ -n "${LLVM_READOBJ:-}" ]; then exits "the real llvm-readobj" 0 --readobj "$LLVM_READOBJ" "$tmp/good.exe"; fi
echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
