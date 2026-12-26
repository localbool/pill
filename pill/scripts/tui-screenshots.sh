#!/usr/bin/env bash
# Pictures of every screen of `pill`, dark and light, at 100x32 and 80x24 (from
# the seventh on at 80x24 alone), from the real program on a real hub
# (crates/plugin/tests/tui/shots.rs), and each pairing code read back off its
# picture.
#
#   pill/scripts/tui-screenshots.sh <folder> [install.sh with the chooser]
#
# Run as a user, not root (root's services are the whole machine's). Needs
# JetBrains Mono and DejaVu Sans as TrueType: named in PILL_SCREENSHOT_FONT,
# _BOLD and _FALLBACK, or found by fc-match. With zbarimg, or zxing-cpp for
# python3, the codes are read by those as well.
set -euo pipefail
[ "$#" -ge 1 ] || { sed -n '2,14s/^# \{0,1\}//p' "$0"; exit 2; }
mkdir -p "$1"
out="$(cd "$1" && pwd)"
if [ -n "${2:-}" ]; then
  PILL_SCREENSHOT_INSTALLER="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
  export PILL_SCREENSHOT_INSTALLER
fi
cd "$(dirname "${BASH_SOURCE[0]}")/.."
font() { # <variable> <what fc-match is asked> <what its file is to be called>
  [ -z "${!1:-}" ] || return 0
  local file
  file="$(fc-match -f '%{file}' "$2")"
  case "$file" in *"$3"*.ttf) export "$1=$file" ;; *) echo "tui-screenshots: no $2 here: set $1 to its .ttf" >&2; exit 1 ;; esac
}
font PILL_SCREENSHOT_FONT "JetBrains Mono:style=Regular" JetBrainsMono
font PILL_SCREENSHOT_BOLD "JetBrains Mono:style=Bold" JetBrainsMono
font PILL_SCREENSHOT_FALLBACK "DejaVu Sans" DejaVuSans
# The hub that is set up for them; `cargo test` builds neither.
cargo build --locked -p pill-hub -p pill-watchdog --bins
PILL_SCREENSHOTS="$out" cargo test --locked -p pill-plugin --test tui -- --ignored shots_

count="$(find "$out" -maxdepth 1 -name '[01][0-9]-*.png' | wc -l | tr -d ' ')"
[ "$count" = 40 ] || { echo "tui-screenshots: $count pictures, not 40" >&2; exit 1; }
if command -v zbarimg >/dev/null 2>&1; then
  for picture in "$out"/04-pair-*.png "$out"/polish/pair-*x24.png; do
    [ "$(zbarimg -q --raw "$picture")" = "$(cat "${picture%.png}.txt")" ] || { echo "tui-screenshots: zbar does not read $picture" >&2; exit 1; }
  done
  echo "zbar reads every code"
fi
if python3 -c 'import zxingcpp, PIL' 2>/dev/null; then
  python3 - "$out" <<'PY'
import glob, sys
import zxingcpp
from PIL import Image
for path in glob.glob(sys.argv[1] + "/04-pair-*.png") + glob.glob(sys.argv[1] + "/polish/pair-*x24.png"):
    link = open(path[:-4] + ".txt").read()
    picture = Image.open(path)
    for by in (1, 2):
        read = zxingcpp.read_barcodes(picture.resize((picture.width // by, picture.height // by), Image.BOX))
        assert [r.text for r in read] == [link], f"{path} at 1/{by}: {[r.text for r in read]}"
print("ZXing reads every code, whole and at half its size")
PY
fi
echo "$count pictures in $out, and those for the polish round in $out/polish"
