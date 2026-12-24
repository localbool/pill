#!/usr/bin/env bash
# Checks that every 64-bit native library in an Android build is aligned for 16 KB memory pages, which Google Play
# requires of apps targeting Android 15+ (and which 16 KB-page devices need to load the library at all).
#
#   scripts/check-elf-alignment.sh path/to/Pill.aab
#   scripts/check-elf-alignment.sh path/to/Pill.apk
#
# Each `lib/<abi>/*.so` (`base/lib/<abi>/*.so` in an App Bundle) for arm64-v8a and x86_64 must have every PT_LOAD
# segment aligned to at least 16384 bytes; 32-bit ABIs (armeabi-v7a, x86) are listed but exempt, as Play exempts them.
# CameraX's `libimage_processing_util_jni.so` is named in the report on its own, since it is the one native library
# Pill's own dependencies bring. For an APK, the zip alignment of uncompressed libraries is checked too, with
# `zipalign -c -P 16` when the Android SDK's build tools are found.
#
# Needs unzip and one of llvm-readelf, readelf or objdump (the NDK's llvm-readelf and zipalign are found under
# ANDROID_HOME, ANDROID_SDK_ROOT or android/local.properties' sdk.dir). Exits 0 when every library is aligned (or the
# archive lists none), 1 when any is not (or is not ELF), 2 on a usage or tool error or when a listed library could not
# be extracted.
set -euo pipefail

PAGE=16384
CAMERAX_LIB="libimage_processing_util_jni.so"

fail() {
  echo "check-elf-alignment: $*" >&2
  exit 2
}

[[ $# -eq 1 ]] || fail "usage: $0 <file.aab|file.apk>"
ARCHIVE="$1"
[[ -f "$ARCHIVE" ]] || fail "no such file: $ARCHIVE"
command -v unzip >/dev/null || fail "unzip not found"

# The Android SDK: ANDROID_HOME, ANDROID_SDK_ROOT, else the `sdk.dir` Gradle reads from android/local.properties.
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
LOCAL_PROPERTIES="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/android/local.properties"
if [[ -z "$SDK" && -f "$LOCAL_PROPERTIES" ]]; then
  # Properties escape ':' and '\' (a Windows path); a Unix path comes through as it is.
  SDK="$(sed -n 's/^[[:space:]]*sdk\.dir[[:space:]]*=[[:space:]]*//p' "$LOCAL_PROPERTIES" | tail -n 1 | sed 's/\\:/:/g; s/\\\\/\\/g')"
fi

# The tool that lists program headers, and how to read the alignment from it.
READER=""
for candidate in llvm-readelf readelf; do
  if command -v "$candidate" >/dev/null; then READER="$(command -v "$candidate")"; break; fi
done
if [[ -z "$READER" && -n "$SDK" ]]; then
  READER="$(ls -1 "$SDK"/ndk/*/toolchains/llvm/prebuilt/*/bin/llvm-readelf 2>/dev/null | sort -V | tail -n 1 || true)"
fi
if [[ -z "$READER" ]] && command -v objdump >/dev/null; then READER="$(command -v objdump)"; fi
[[ -n "$READER" ]] || fail "no llvm-readelf, readelf or objdump found (install binutils, or the NDK under ANDROID_HOME)"

# The smallest PT_LOAD alignment of one ELF file, in bytes; empty when it has no LOAD segment or is not ELF at all (the
# caller reads the reader's failure as empty, never as a reason to stop before the summary).
min_load_align() {
  local so="$1"
  if [[ "$(basename "$READER")" == objdump ]]; then
    # "    LOAD off    0x... vaddr 0x... paddr 0x... align 2**14"
    "$READER" -p "$so" | awk '$1 == "LOAD" { for (i = 1; i <= NF; i++) if ($i == "align") { split($(i + 1), p, "\\*\\*"); print 2 ^ p[2] } }' |
      sort -n | head -n 1
  else
    # "  LOAD  0x000000 0x... 0x... 0x... 0x... R E 0x4000": the last field is Align.
    local hex
    "$READER" -lW "$so" | awk '$1 == "LOAD" { print $NF }' | while read -r hex; do printf '%d\n' "$hex"; done | sort -n | head -n 1
  fi
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# unzip is given a link with a plain name, not the archive's own: it takes [ ] * ? in an archive's name as a pattern, and
# tries NAME.zip when NAME is not a zip, so it could read another file beside this one. Escaping stops only the first.
[[ "$ARCHIVE" == /* ]] && TARGET="$ARCHIVE" || TARGET="$PWD/$ARCHIVE"
CHECKED="$WORK/checked.apk"
ln -s "$TARGET" "$CHECKED" || fail "could not link to $ARCHIVE"
unzip -Z1 "$CHECKED" >/dev/null 2>&1 || fail "not a zip archive: $ARCHIVE"
# Exits 11 when one of the two patterns matches nothing (an APK has no base/, an App Bundle no top-level lib/).
unzip -q -o "$CHECKED" 'lib/*.so' 'base/lib/*.so' -d "$WORK" 2>/dev/null || true

# Listed first, outside the loop: a failure here stops the script (set -e) instead of passing with no libraries read.
LIBS="$(find "$WORK" -type f -name '*.so' | sort)"
# Every library the archive lists must have been extracted: an extraction error never passes as "0 libraries".
expected="$(unzip -Z1 "$CHECKED" | grep -cE '^(base/)?lib/.+\.so$' || true)"
extracted="$(printf '%s' "$LIBS" | grep -c . || true)"
[[ "$expected" == "$extracted" ]] || fail "extracted $extracted of the $expected native libraries listed in $ARCHIVE"

checked=0
bad=0
camerax=""
while IFS= read -r so; do
  [[ -n "$so" ]] || continue
  rel="${so#"$WORK"/}"
  abi="$(basename "$(dirname "$so")")"
  name="$(basename "$so")"
  align="$(min_load_align "$so" 2>/dev/null || true)"
  if [[ -z "$align" ]]; then
    echo "FAIL  $rel: no PT_LOAD segment read (not an ELF file?)"
    bad=$((bad + 1))
    continue
  fi
  case "$abi" in
    arm64-v8a | x86_64)
      checked=$((checked + 1))
      if ((align >= PAGE)); then status="ok  "; else status="FAIL"; bad=$((bad + 1)); fi
      ;;
    *) status="skip" ;; # 32-bit: exempt
  esac
  echo "$status  $rel: LOAD align $align"
  if [[ "$name" == "$CAMERAX_LIB" ]]; then camerax+="$status $abi ($align); "; fi
done <<<"$LIBS"

if [[ -n "$camerax" ]]; then
  echo "==> $CAMERAX_LIB: ${camerax%; }"
else
  echo "==> $CAMERAX_LIB: not bundled"
fi

# An APK's uncompressed libraries must also start on a 16 KB boundary inside the zip.
if [[ "$ARCHIVE" == *.apk ]]; then
  ZIPALIGN="$(command -v zipalign || true)"
  if [[ -z "$ZIPALIGN" && -n "$SDK" ]]; then
    ZIPALIGN="$(ls -1 "$SDK"/build-tools/*/zipalign 2>/dev/null | sort -V | tail -n 1 || true)"
  fi
  if [[ -n "$ZIPALIGN" ]]; then
    if "$ZIPALIGN" -c -P 16 4 "$ARCHIVE" >/dev/null 2>&1; then
      echo "ok    zip alignment: uncompressed libraries on 16 KB boundaries"
    else
      echo "FAIL  zip alignment: $ZIPALIGN -c -P 16 4 refused $ARCHIVE"
      bad=$((bad + 1))
    fi
  else
    echo "skip  zip alignment: zipalign not found (set ANDROID_HOME, or sdk.dir in android/local.properties)"
  fi
fi

if ((bad > 0)); then
  echo "==> $bad native librar$( ((bad == 1)) && echo y || echo ies) not aligned for 16 KB pages in $ARCHIVE" >&2
  exit 1
fi
echo "==> 16 KB page alignment: $checked 64-bit librar$( ((checked == 1)) && echo y || echo ies) aligned in $ARCHIVE"
