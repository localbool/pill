#!/usr/bin/env bash
# cargo check + cargo test of the desktop shell on a Linux build box (offbox),
# with the WebKitGTK headers Tauri needs, placeholder sidecars (tauri-build
# wants every externalBin present; the release workflow puts the real ones in)
# and placeholder resources (resources/app and resources/plugins, which the
# release workflow fills with the built web app and the built-in plugins);
# scripts/placeholders.sh writes the placeholders.
#
#   offbox run -- 'bash pill/desktop/scripts/check.sh'
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"
if [ "$(uname -s)" = Linux ] && ! pkg-config --exists webkit2gtk-4.1 2>/dev/null; then
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libwebkit2gtk-4.1-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev build-essential pkg-config >/dev/null
fi
# What the tests of Linux's own answer to a file's type ask (`src/files_native.rs`); with none they skip, and here they must not.
if [ "$(uname -s)" = Linux ]; then
  if ! { command -v xdg-mime && [ -x /usr/bin/file ] && [ -f /usr/share/mime/magic ]; } >/dev/null 2>&1; then
    sudo apt-get update -qq
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends xdg-utils file shared-mime-info >/dev/null
  fi
  export PILL_TEST_XDG=1
fi
# A display for the tests that drive the real WebKitGTK (`src/downloads/linux.rs`); with none they skip.
display=()
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
  command -v xvfb-run >/dev/null 2>&1 || sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb xauth >/dev/null
  display=(xvfb-run -a)
fi
if ! command -v cargo >/dev/null 2>&1; then
  [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
fi
if ! command -v cargo >/dev/null 2>&1; then
  RUSTUP_TOOLCHAIN="$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$here/../../rust-toolchain.toml")" bash "$here/../scripts/ci/setup-rust.sh" --own-rustup >&2
  . "$HOME/.cargo/env"
fi
bash "$here/scripts/placeholders.sh"
rustc --version
cargo check --locked --all-targets
"${display[@]}" cargo test --locked
