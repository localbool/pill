#!/usr/bin/env bash
# Pictures of every screen of `pill`, dark and light, at 80x24, 100x32 and
# 120x36 as design/headless-tui asks for them, from the real program on a real
# hub (crates/plugin/tests/tui/shots.rs), and each pairing code read back off
# its picture. In <folder>/polish: fewer colours, smaller windows, and what is
# between two screens.
#
#   pill/scripts/tui-screenshots.sh <folder> [install.sh with the chooser]
#
# Run as a user, not root (root's services are the whole machine's), with port
# 7420 free and pill.link to be reached. Needs JetBrains Mono and DejaVu Sans
# as TrueType: named in PILL_SCREENSHOT_FONT, _BOLD and _FALLBACK, or found by
# fc-match. With zxing-cpp and Pillow for python3, and zbarimg, the codes are
# read by those as well.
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
# One at a time: most of them have the hub's usual port.
PILL_SCREENSHOTS="$out" cargo test --locked -p pill-plugin --test tui -- --ignored --test-threads=1 shots_

count="$(find "$out" -maxdepth 1 -name '[01][0-9]-*.png' | wc -l | tr -d ' ')"
[ "$count" = 52 ] || { echo "tui-screenshots: $count pictures, not 52" >&2; exit 1; }
if python3 -c 'import zxingcpp, PIL' 2>/dev/null; then
  python3 - "$out" <<'PY'
import glob, os, shutil, subprocess, sys, tempfile
import zxingcpp
from PIL import Image

out = sys.argv[1]
codes = sorted(path for path in glob.glob(out + "/04-pair-*.png") + glob.glob(out + "/polish/pair-*.png") if os.path.exists(path[:-4] + ".txt"))
zbar = shutil.which("zbarimg")
for path in codes:
    with open(path[:-4] + ".txt") as said:
        link = said.read()
    picture = Image.open(path)
    for by in (1, 2):
        sized = picture.resize((picture.width // by, picture.height // by), Image.BOX)
        # QR codes alone, as a phone looks for: in rows of text it can take a
        # few strokes for a bar code of digits.
        read = [found.text for found in zxingcpp.read_barcodes(sized, formats=zxingcpp.BarcodeFormat.QRCode)]
        assert read == [link], f"ZXing, {path} at 1/{by}: {read}"
        if zbar:
            with tempfile.NamedTemporaryFile(suffix=".png") as half:
                sized.save(half.name)
                read = subprocess.run([zbar, "-q", "--raw", "-Sdisable", "-Sqrcode.enable", half.name], capture_output=True, text=True).stdout.strip()
            assert read == link, f"zbar, {path} at 1/{by}: {read!r}"
print(f"rqrr, ZXing{' and zbar' if zbar else ''} read all {len(codes)} codes, whole and at half their size")
PY
else echo "rqrr reads every code, whole and at half its size; ZXing and zbar are not here"; fi
echo "$count pictures in $out, and $(find "$out/polish" -name '*.png' | wc -l | tr -d ' ') for the polish round in $out/polish"
