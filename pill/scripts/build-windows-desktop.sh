#!/usr/bin/env bash
# Builds the desktop app's Windows installer (NSIS, for one user, no
# administrator) on Linux, around a release's own Windows programs:
# <out-dir>/pill-desktop-v<version>-windows-x86_64.exe, what Tauri names
# Pill_<version>_x64-setup.exe. It installs Pill the first time, and is what an
# installed Pill updates itself with (pill/desktop/src/win_swap.rs).
#
#   pill/scripts/build-windows-desktop.sh <version> <bin-dir> <app-dist> <out-dir>
#
#   <bin-dir>  build-release.sh's bin/x86_64 for windows: every program, the
#              Isolated VM's (pill-vm-krun.exe, krun.dll, libkrunfw.dll,
#              pill-vm-net.exe) with their notices, and cua/cua-driver.exe
#
# Called by build-release.sh, which has put the tools in place (cargo-xwin and
# its CRT and SDK pins, Clang, the Tauri CLI, makensis, 7z) and set the
# target's rustflags (+crt-static). Every program in <bin-dir> is required:
# an installer never holds a placeholder. Once built it is unpacked, and what
# is in it must be those files, byte for byte, and nothing else but the
# installer's own (its uninstaller and plugins): so it holds the notices/ its
# configuration names, and no program they say nothing of.
#
# PILL_DESKTOP_RELEASES_BASE, for a test of the updater alone, builds an app
# that looks for its updates there and not at https://releases.pill.dev: an
# https address, or http on this machine (http://127.0.0.1:<port>). Its
# updates are signed by the same keys all the same. Never set for a release.
set -euo pipefail
export LC_ALL=C

[ "$#" -eq 4 ] || { echo "usage: build-windows-desktop.sh <version> <bin-dir> <app-dist> <out-dir>" >&2; exit 2; }
version="${1#v}"
bin="$(cd "$2" && pwd)"
app_dist="$(cd "$3" && pwd)"
mkdir -p "$4"
out="$(cd "$4" && pwd)"
here="$(cd "$(dirname "$0")" && pwd)"
pill="$(cd "$here/.." && pwd)"
repo="$(cd "$pill/.." && pwd)"
desktop="$pill/desktop"
target=x86_64-pc-windows-msvc
conf="$desktop/tauri.windows.conf.json"
fail() { echo "build-windows-desktop.sh: $*" >&2; exit 1; }

case "${PILL_DESKTOP_RELEASES_BASE:-}" in
  '') unset PILL_DESKTOP_RELEASES_BASE ;;
  https://?* | http://127.0.0.1:[0-9]* | http://localhost:[0-9]*) echo "build-windows-desktop.sh: warning: this app looks for its updates at $PILL_DESKTOP_RELEASES_BASE: for a test, never a release" >&2 ;;
  *) fail "PILL_DESKTOP_RELEASES_BASE is an https address, or http on 127.0.0.1, not $PILL_DESKTOP_RELEASES_BASE" ;;
esac
for tool in jq makensis 7z cargo-tauri cargo-xwin; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is needed"
done
[ -f "$app_dist/index.html" ] || fail "$app_dist has no index.html"

# --- What the bundle's configuration names, put where it looks. ---
# Each one fresh: nothing left from an earlier build or placeholders.sh.
rm -rf "$desktop/resources"
mkdir -p "$desktop/binaries" "$desktop/lib" "$desktop/resources/plugins"
sidecars=()
while IFS= read -r name; do
  name="${name#binaries/}"
  from="$bin/$name.exe"
  [ "$name" != cua-driver ] || from="$bin/cua/cua-driver.exe"
  [ -f "$from" ] || fail "$name.exe is not built (${from#"$bin"/}): the installer carries every program"
  install -m 0755 "$from" "$desktop/binaries/$name-$target.exe"
  sidecars+=("$name")
done < <(jq -r '.bundle.externalBin[]' "$conf")
for f in krun.dll libkrunfw.dll lib/LICENSE-libkrun lib/NOTICE-libkrun LICENSES-pill-vm-net.txt; do
  [ -s "$bin/$f" ] || fail "$f is not built: the installer carries the Isolated VM's libraries and notices"
  install -m 0644 "$bin/$f" "$desktop/lib/${f##*/}"
done
cp -R "$app_dist" "$desktop/resources/app"
for plugin in sendblue linq photon whatsapp telegram; do
  [ -f "$pill/plugins/$plugin/pill-plugin.json" ] || fail "pill/plugins/$plugin has no pill-plugin.json"
  cp -R "$pill/plugins/$plugin" "$desktop/resources/plugins/$plugin"
  rm -rf "$desktop/resources/plugins/$plugin/tests"
done

# --- Built. ---
# --no-binary-patching: Tauri would write the bundle's kind into the Pill.exe it
# packs and then put the first one back, so what is installed would not be what
# was built. On Windows only Tauri's own updater reads it, and Pill has its own.
bundle="$desktop/target/$target/release/bundle/nsis"
rm -rf "$bundle"
(cd "$desktop" && PILL_DESKTOP_VERSION="$version" cargo tauri build --runner cargo-xwin --target "$target" --bundles nsis --no-binary-patching --config "{\"version\":\"$version\"}" -- --locked)
setup="$bundle/Pill_${version}_x64-setup.exe"
[ -f "$setup" ] || fail "Tauri made no ${setup##*/} in $bundle: $(ls "$bundle" 2>/dev/null | tr '\n' ' ')"
shell="$desktop/target/$target/release/Pill.exe"
[ -f "$shell" ] || fail "Tauri made no Pill.exe"

# --- What is in it. ---
work="$(mktemp -d "${TMPDIR:-/tmp}/pill-windows-desktop.XXXXXX")"
trap 'rm -rf "$work"' EXIT
7z x -y -bd -o"$work/in" "$setup" >/dev/null || fail "7z cannot unpack ${setup##*/}"
wrong=() # every one is said, not the first alone: a build takes long
same() { # what-was-put-in  its-place-in-the-app
  echo "$2" >>"$work/known"
  if [ ! -f "$work/in/$2" ]; then wrong+=("no $2")
  elif ! cmp -s "$1" "$work/in/$2"; then wrong+=("another $2 than the one built"); fi
}
same "$shell" Pill.exe
for name in "${sidecars[@]}"; do same "$desktop/binaries/$name-$target.exe" "$name.exe"; done
while IFS=$'\t' read -r from to; do
  case "$from" in
    */)
      n=0
      while IFS= read -r f; do
        same "$desktop/$from$f" "$to$f"
        n=$((n + 1))
      done < <(cd "$desktop/$from" && find . -type f | sed 's|^\./||')
      [ "$n" -gt 0 ] || fail "$from is empty"
      ;;
    *) same "$desktop/$from" "$to" ;;
  esac
done < <(jq -r '.bundle.resources | to_entries[] | "\(.key)\t\(.value)"' "$conf")
(cd "$work/in" && find . -type f | sed 's|^\./||' | grep -vE '^(\$PLUGINSDIR/|uninstall\.exe$|\[NSIS\])' || true) | sort >"$work/held"
sort -u -o "$work/known" "$work/known"
more="$(comm -23 "$work/held" "$work/known")"
while IFS= read -r f; do [ -z "$f" ] || wrong+=("$f, which nothing here put in it"); done <<<"$more"
if [ "${#wrong[@]}" -gt 0 ]; then
  printf '  holds %s\n' "${wrong[@]:0:40}" >&2
  fail "${setup##*/} is not what was built: ${#wrong[@]} wrong in it (above)"
fi
python3 -I "$here/check-windows-crt.py" ${PILL_READOBJ:+--readobj "$PILL_READOBJ"} "$setup" "$work/in" || fail "a program in the desktop app cannot ship (above)"
echo "build-windows-desktop.sh: notices in it: $(grep '^notices/' "$work/known" | paste -sd' ' -)" >&2

name="pill-desktop-v$version-windows-x86_64.exe"
install -m 0755 "$setup" "$out/$name"
echo "build-windows-desktop.sh: $name (${setup##*/}): Pill.exe, ${#sidecars[@]} programs and every notice in it as built" >&2
