#!/usr/bin/env bash
# Makes the macOS disk image a person opens to install the desktop app:
# Pill.app beside a link to /Applications in a 660x420 Finder window of
# 128-point icons over Pill's background picture, the app on the left and
# Applications on the right, with no toolbar, status bar or sidebar, and
# the app's icon as the volume's.
#
#   pill/scripts/make-macos-dmg.sh <Pill.app> <out.dmg> [--icon <icon.icns>] [--volname <name>]
#       [--background <picture> | --no-background]
#   pill/scripts/make-macos-dmg.sh <Pill.app> <out.dmg> --stage-only <dir>
#
# The release workflow runs it around the signed, notarized and stapled app
# (.github/workflows/release.yml), then signs, notarizes and staples the
# image it makes. --stage-only lays out the image's folder in <dir> and
# stops: what the tests check on any system (pill/scripts/tests).
#
# The background is pill/desktop/dmg/background.tiff (a 1x and 2x TIFF, made
# by pill/desktop/dmg/generate-bg.sh) unless --background names another or
# --no-background leaves it out. It goes in the image's hidden .background
# folder.
#
# The window's layout is written as the volume's .DS_Store by
# dmg-ds-store.py, on the image attached out of Finder's sight: Finder is
# never asked over AppleScript (a headless CI runner, with no one signed in
# and no Automation grant, refuses or never answers), so every machine
# makes the same window.
#
# Exits 2 on a bad argument, 1 when the image cannot be made.
set -euo pipefail
export LC_ALL=C

usage() { echo "usage: make-macos-dmg.sh <Pill.app> <out.dmg> [--icon <icon.icns>] [--volname <name>] [--background <picture> | --no-background] [--stage-only <dir>]" >&2; exit 2; }
say() { echo "make-macos-dmg: $*" >&2; }

[ "$#" -ge 2 ] || usage
app="${1%/}" out="$2"
shift 2
here="$(cd "$(dirname "$0")" && pwd)"
icon="" volname="Pill" stage_only=""
default_background="$here/../desktop/dmg/background.tiff"
background="$default_background"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --icon) [ "$#" -ge 2 ] || usage; icon="$2"; shift 2 ;;
    --volname) [ "$#" -ge 2 ] || usage; volname="$2"; shift 2 ;;
    --stage-only) [ "$#" -ge 2 ] || usage; stage_only="$2"; shift 2 ;;
    --background) [ "$#" -ge 2 ] || usage; background="$2"; [ -f "$background" ] || { say "$background is not a file"; exit 2; }; shift 2 ;;
    --no-background) background=""; shift ;;
    *) say "unknown argument $1"; usage ;;
  esac
done
if [ "$background" = "$default_background" ] && [ ! -f "$background" ]; then
  say "warning: $default_background is missing; the window has no background picture (pill/desktop/dmg/generate-bg.sh makes it)"
  background=""
fi

case "$app" in *.app) ;; *) say "$app is not an app bundle (*.app)"; exit 2 ;; esac
[ -d "$app" ] || { say "$app is not a folder"; exit 2; }
[ -f "$app/Contents/Info.plist" ] || { say "$app has no Contents/Info.plist"; exit 2; }
case "$out" in *.dmg) ;; *) say "$out does not end in .dmg"; exit 2 ;; esac
[ -d "$(dirname "$out")" ] || { say "$(dirname "$out") is not a folder"; exit 2; }
[ -z "$icon" ] || [ -f "$icon" ] || { say "$icon is not a file"; exit 2; }
case "$volname" in "" | */* | *\"*) say "the volume name $volname cannot be used"; exit 2 ;; esac
name="$(basename "$app")"
bgname=""
if [ -n "$background" ]; then
  bgname="$(basename "$background")"
  case "$bgname" in *.tiff | *.tif | *.png) ;; *) say "the background $bgname is not a .tiff or .png"; exit 2 ;; esac
fi

# The image's folder: the app, a link to /Applications, the volume's icon
# and the window's background picture.
stage_into() {
  local dir="$1"
  mkdir -p "$dir"
  if command -v ditto >/dev/null 2>&1; then
    ditto "$app" "$dir/$name" # keeps signatures, extended attributes and links
  else
    cp -RP "$app" "$dir/$name"
  fi
  ln -s /Applications "$dir/Applications"
  [ -z "$icon" ] || cp "$icon" "$dir/.VolumeIcon.icns"
  if [ -n "$bgname" ]; then
    mkdir -p "$dir/.background"
    cp "$background" "$dir/.background/$bgname"
  fi
}

if [ -n "$stage_only" ]; then
  [ ! -e "$stage_only" ] || [ -z "$(ls -A "$stage_only")" ] || { say "$stage_only is not empty"; exit 2; }
  stage_into "$stage_only"
  echo "$stage_only"
  exit 0
fi

[ "$(uname -s)" = Darwin ] || { say "a disk image is made on macOS (hdiutil); --stage-only works anywhere"; exit 2; }

work="$(mktemp -d "${TMPDIR:-/tmp}/pill-dmg.XXXXXX")"
device=""
cleanup() {
  if [ -n "$device" ]; then hdiutil detach "$device" -force >/dev/null 2>&1 || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

stage="$work/stage"
stage_into "$stage"

# Room for the app and the background, and some over for the file system.
mb="$(du -sm "$stage" | awk '{print $1}')"
size=$((mb + mb / 5 + 20))
rw="$work/rw.dmg"
# hdiutil fails now and then on a busy runner ("Resource busy"): each step
# that makes an image is tried up to 5 times, its half-made file removed.
retry() { # <file it makes> <command...>
  local made="$1" attempt
  shift
  for attempt in 1 2 3 4 5; do
    rm -f "$made"
    if "$@"; then return 0; fi
    [ "$attempt" = 5 ] && break
    say "$1 $2 failed (attempt $attempt of 5); trying again"
    sleep $((attempt * 2))
  done
  return 1
}
retry "$rw" hdiutil create -quiet -srcfolder "$stage" -volname "$volname" -fs HFS+ -fsargs "-c c=64,a=16,e=16" \
  -format UDRW -size "${size}m" "$rw"

# Attached out of Finder's sight (-nobrowse), at a mount point of its own so
# a Pill volume already open on this Mac is no matter: nothing but this
# script writes to it.
mount="$work/mnt"
mkdir -p "$mount"
attached="$(hdiutil attach -readwrite -noverify -noautoopen -nobrowse -mountpoint "$mount" "$rw")"
# A here-string: awk stops at the first device, and a pipe it closes early
# would end the script under pipefail with the image still attached.
device="$(awk '/^\/dev\// {print $1; exit}' <<<"$attached")"
[ -n "$device" ] && [ -d "$mount/$name" ] || { say "the image did not attach: $attached"; exit 1; }

# The volume's icon: the custom-icon bit on the volume's root.
if [ -n "$icon" ]; then
  if command -v SetFile >/dev/null 2>&1; then
    SetFile -a C "$mount" || say "SetFile could not mark the volume's icon"
  else
    # FinderInfo with kHasCustomIcon (0x0400) set in its flags.
    xattr -wx com.apple.FinderInfo "0000000000000000040000000000000000000000000000000000000000000000" "$mount" \
      || say "the volume's icon could not be marked"
  fi
fi

# The window: icon view, the icons' places and the background, as Finder
# would keep them. Its frame is the 660x420 content and Finder's title bar.
# (--name=value: a name starting with - is not taken for an option.)
layout=("$mount" "--volname=$volname" "--app=$name" --window 660x452 --origin 200,300
  --icon-size 128 --app-at 180,208 --apps-at 480,208)
[ -z "$bgname" ] || layout+=("--background=.background/$bgname")
python3 -I "$here/dmg-ds-store.py" "${layout[@]}" || { say "the window's layout (.DS_Store) could not be written"; exit 1; }
# The hidden flag keeps Finder from showing them; where it shows hidden
# files anyway, the .DS_Store places them right of the window.
chflags hidden "$mount/.background" "$mount/.VolumeIcon.icns" 2>/dev/null || true

chmod -Rf go-w "$mount" 2>/dev/null || true
rm -rf "$mount/.fseventsd" "$mount/.Trashes" 2>/dev/null || true
sync

# Finder or Spotlight may still hold the volume for a moment.
for attempt in 1 2 3 4 5; do
  if hdiutil detach -quiet "$device"; then device=""; break; fi
  sleep "$attempt"
done
if [ -n "$device" ]; then
  hdiutil detach -quiet -force "$device"
  device=""
fi

retry "$out" hdiutil convert -quiet "$rw" -format UDZO -imagekey zlib-level=9 -o "$out"
hdiutil verify -quiet "$out"
say "made $out"
