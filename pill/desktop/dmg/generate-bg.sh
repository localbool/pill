#!/usr/bin/env bash
# Remakes background.tiff, the picture behind Pill's disk-image window, from
# render-background.swift: a 660x440 @1x and a 1320x880 @2x PNG joined into
# one multi-resolution TIFF, so Finder draws it sharp on Retina displays.
#
#   pill/desktop/dmg/generate-bg.sh
#
# macOS only (swift, tiffutil). The TIFF is committed, so making a disk image
# never runs this: run it after changing the drawing, and commit the result.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
font="$here/../../client/app/public/fonts/InstrumentSans-latin.woff2"
[ "$(uname -s)" = Darwin ] || { echo "generate-bg.sh: macOS only (swift, tiffutil)" >&2; exit 2; }
work="$(mktemp -d "${TMPDIR:-/tmp}/pill-dmg-bg.XXXXXX")"
trap 'rm -rf "$work"' EXIT
swift "$here/render-background.swift" "$font" "$work/background.png" "$work/background@2x.png"
tiffutil -cathidpicheck "$work/background.png" "$work/background@2x.png" -out "$here/background.tiff" >/dev/null
echo "$here/background.tiff"
