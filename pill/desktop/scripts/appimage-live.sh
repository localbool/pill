#!/usr/bin/env bash
# "Add to Applications" with nothing stood in: Pill's real AppImage, made as a release makes it (Tauri's own bundler),
# in two versions, with its real hub, watchdog and node, opened from a person's Downloads in its own WebKitGTK window.
# It is added, opened again from its new place, taken out of the menu, met by an older one, opened by its menu entry,
# and made to fail to open (appimage-live.mjs says what is checked). Exits 1 when a check fails or a step never comes.
#
#   bash pill/desktop/scripts/appimage-live.sh [<folder for the pictures and logs>]
#
# For a throwaway Ubuntu build box: it installs WebKitGTK, Xvfb and the rest with apt, and builds everything. The shell
# is a debug build, and the sidecars this does not use are placeholders. Where the box has no FUSE the AppImage unpacks
# itself to run (APPIMAGE_EXTRACT_AND_RUN), as it would for a person there: the first line says which it was.
set -euo pipefail
# The packer refuses an app others could not read, and a box may check code out for its own user alone (umask 077).
umask 022
desktop="$(cd "$(dirname "$0")/.." && pwd)"
pill="$(cd "$desktop/.." && pwd)"
work="$(mktemp -d)"
out="${1:-$work/out}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
sudo=(); if [ "$(id -u)" != 0 ]; then sudo=(sudo -n); fi

"${sudo[@]}" apt-get update -qq >"$work/apt.log" 2>&1 || true
"${sudo[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libwebkit2gtk-4.1-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev libxdo-dev build-essential pkg-config patchelf file xdg-utils xvfb xdotool x11-utils imagemagick openbox dbus-x11 at-spi2-core libgl1-mesa-dri gnome-keyring libsecret-tools fonts-noto-core procps desktop-file-utils libglib2.0-bin fuse3 libfuse2t64 >>"$work/apt.log" 2>&1 ||
  "${sudo[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libwebkit2gtk-4.1-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev libxdo-dev build-essential pkg-config patchelf file xdg-utils xvfb xdotool x11-utils imagemagick openbox dbus-x11 at-spi2-core libgl1-mesa-dri gnome-keyring libsecret-tools fonts-noto-core procps desktop-file-utils libglib2.0-bin libfuse2 >>"$work/apt.log" 2>&1 || { tail -20 "$work/apt.log"; exit 1; }
if ! command -v cargo >/dev/null 2>&1; then . "$HOME/.cargo/env"; fi

cd "$pill"
bins="$pill/target/release"
export CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
[ -x "$bins/pill-hub" ] || cargo build --quiet --locked --release -p pill-hub --bin pill-hub
[ -x "$bins/pill-watchdog" ] || cargo build --quiet --locked --release -p pill-watchdog
[ -x "$bins/pill-node" ] || cargo build --quiet --locked --release --manifest-path crates/node/Cargo.toml --bin pill-node --bin pill-shim --target-dir target
for package in sync app; do [ -d "client/$package/node_modules" ] || npm --prefix "client/$package" ci --ignore-scripts --no-audit --no-fund >"$work/npm-$package.log" 2>&1 || { tail -20 "$work/npm-$package.log"; exit 1; }; done
npm --prefix client/sync run -s build
npm --prefix client/app run -s build 2>&1 | tail -2

triple="$(rustc -vV | sed -n 's/^host: //p')"
mkdir -p "$desktop/binaries" "$desktop/resources" "$desktop/lib"
for b in pill-hub pill-watchdog pill-node pill-shim; do cp "$bins/$b" "$desktop/binaries/$b-$triple"; done
rm -rf "$desktop/resources/app"; cp -r client/app/dist "$desktop/resources/app"
for f in libkrun.so.1 LICENSE-libkrun NOTICE-libkrun LICENSES-pill-vm-net.txt; do [ -e "$desktop/lib/$f" ] || : >"$desktop/lib/$f"; done
(cd "$desktop" && bash scripts/placeholders.sh)
chmod -R a+rX "$desktop/binaries" "$desktop/resources" "$desktop/lib" "$desktop/cua" "$desktop/icons" "$desktop/linux" "$pill/packaging"
chmod a+r "$pill"/../{LICENSE,NOTICE,THIRD_PARTY_NOTICES.md}
images="$work/images"; mkdir -p "$images"
for version in 1.0.1 1.0.2; do
  (cd "$desktop" && rm -rf target/debug/bundle && APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=1 PATCHELF="$pill/scripts/appimage-patchelf.sh" PILL_DESKTOP_VERSION="$version" npx --yes @tauri-apps/cli@2 build --verbose --debug --bundles appimage --config "{\"version\":\"$version\"}" -- --locked) >"$out/bundle-$version.log" 2>&1 || { grep -v "Compiling\|rustc --crate" "$out/bundle-$version.log" | tail -60 | cut -c1-400; exit 1; }
  cp "$desktop"/target/debug/bundle/appimage/*.AppImage "$images/Pill-v$version-linux.AppImage"
done
ls -la "$images"

home="$work/home"
mkdir -p "$home/Downloads" "$work/run"; chmod 700 "$work/run"
if [ -e /dev/fuse ] && "$images/Pill-v1.0.1-linux.AppImage" --appimage-version >/dev/null 2>&1 && [ -w /dev/fuse ] && [ -z "${APPIMAGE_EXTRACT_AND_RUN:-}" ]; then
  echo "runs: mounted (FUSE)"
else
  export APPIMAGE_EXTRACT_AND_RUN=1
  echo "runs: unpacked (no FUSE here)"
fi
echo "its home is on: $(stat -f -c %T "$home")"
# A data folder under the temp folder has no key store unless told.
export HOME="$home" PILL_KEYCHAIN=on XDG_RUNTIME_DIR="$work/run"
unset XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME
export PILL_HUB_FEATURES=redpill PILL_HUB_RELEASE_CHECK_MS=0 PILL_HUB_TAILSCALE_URL=off
export LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1

started=()
finish() {
  pkill -x pill-desktop 2>/dev/null || true
  for pid in "${started[@]}"; do kill "$pid" 2>/dev/null || true; done
  cp "$home/.local/share/dev.pill.app/logs/hub.log" "$out/" 2>/dev/null || true
  for mount in gvfs doc; do fusermount -uz "$work/run/$mount" 2>/dev/null || true; done
  rm -rf "$work" 2>/dev/null || true
}
trap finish EXIT
for display in $(seq 90 120); do [ -e "/tmp/.X$display-lock" ] || break; done
Xvfb ":$display" -screen 0 1440x1000x24 >/dev/null 2>&1 & started+=($!)
export DISPLAY=":$display"
sleep 1
openbox >/dev/null 2>&1 & started+=($!)
eval "$(dbus-launch --sh-syntax)"; started+=("$DBUS_SESSION_BUS_PID")
printf 'test\n' | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1
sleep 1
printf x | secret-tool store --label=probe probe 1
[ "$(secret-tool lookup probe 1)" = x ] || { echo "no key store here"; exit 1; }

code=0
timeout 900 node "$desktop/scripts/appimage-live.mjs" "$images" "$out" || code=$?
[ "$code" = 0 ] || { tail -c 2500 "$out/app.log"; tail -c 2500 "$home/.local/share/dev.pill.app/logs/hub.log"; } 2>/dev/null || true
exit "$code"
