#!/usr/bin/env bash
# Builds Pill.apk (dogfood) or Pill.aab (Google Play): the bundled web client, synced into the Android app, built with
# Gradle and copied to pill/mobile/build/android/. Needs Node 22.4+, a JDK (21) and the Android SDK (ANDROID_HOME or
# local.properties).
#
#   scripts/build-android.sh                     a debug APK (debug-signed)
#   PILL_ANDROID_KEYSTORE=/path/release.jks \
#   PILL_ANDROID_KEYSTORE_PASSWORD=... \
#   PILL_ANDROID_KEYSTORE_ALIAS=pill \
#   scripts/build-android.sh                     a signed release APK (R8-minified)
#   scripts/build-android.sh --bundle            a release App Bundle, Pill.aab (bundleRelease, R8-minified): signed
#   PILL_ANDROID_FORMAT=aab \                    with the keystore above when it is set, unsigned otherwise (a smoke
#   scripts/build-android.sh                     test only: Play refuses an unsigned upload)
#
# Every build ends with scripts/check-elf-alignment.sh on its output: each 64-bit native library must be aligned for
# 16 KB pages (Play's requirement from Android 15), or the build fails. PILL_ANDROID_SKIP_ELF_CHECK=1 skips it.
#
# The signing config reads these environment variables only (optional: PILL_ANDROID_KEYSTORE_KEY_PASSWORD when the key's
# password differs from the store's); no keystore or password is ever written to the repo. FCM stays off unless
# android/app/google-services.json is present, which is never committed either.
set -euo pipefail

MOBILE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID="$MOBILE/android"
DIST="$MOBILE/../client/app/dist"
OUT="$MOBILE/build/android"

fail() {
  echo "build-android: $*" >&2
  exit 1
}

command -v npm >/dev/null || fail "npm not found: install Node 22.4 or newer"
command -v java >/dev/null || fail "java not found: install a JDK (21)"
[[ -f "$DIST/index.html" ]] || fail "no web build at $DIST: run \`npm ci && npm run build\` in pill/client/app first"
[[ -d "$MOBILE/node_modules/@capacitor/android" ]] || fail "Capacitor is not installed: run \`npm ci\` in pill/mobile first"

format="${PILL_ANDROID_FORMAT:-apk}"
for arg in "$@"; do
  case "$arg" in
    --bundle | --aab) format=aab ;;
    --apk) format=apk ;;
    *) fail "unknown argument: $arg (use --bundle for an App Bundle)" ;;
  esac
done
[[ "$format" == apk || "$format" == aab ]] || fail "PILL_ANDROID_FORMAT must be apk or aab, not $format"

release=0
if [[ -n "${PILL_ANDROID_KEYSTORE:-}" || -n "${PILL_ANDROID_KEYSTORE_PASSWORD:-}" || -n "${PILL_ANDROID_KEYSTORE_ALIAS:-}" ]]; then
  [[ -n "${PILL_ANDROID_KEYSTORE:-}" && -n "${PILL_ANDROID_KEYSTORE_PASSWORD:-}" && -n "${PILL_ANDROID_KEYSTORE_ALIAS:-}" ]] ||
    fail "a release build needs PILL_ANDROID_KEYSTORE, PILL_ANDROID_KEYSTORE_PASSWORD and PILL_ANDROID_KEYSTORE_ALIAS together"
  [[ -f "$PILL_ANDROID_KEYSTORE" ]] || fail "no keystore at $PILL_ANDROID_KEYSTORE"
  release=1
fi

echo "==> Syncing the web build into the Android app"
(cd "$MOBILE" && npm run sync:android)

mkdir -p "$OUT"
if [[ "$format" == aab ]]; then
  if [[ "$release" == 1 ]]; then
    echo "==> Building a signed release App Bundle"
  else
    echo "==> Building an UNSIGNED release App Bundle (no PILL_ANDROID_KEYSTORE: a smoke test, not uploadable to Play)"
  fi
  (cd "$ANDROID" && ./gradlew --no-daemon bundleRelease)
  BUILT="$ANDROID/app/build/outputs/bundle/release/app-release.aab"
  TARGET="$OUT/Pill.aab"
elif [[ "$release" == 1 ]]; then
  echo "==> Building a signed release APK"
  (cd "$ANDROID" && ./gradlew --no-daemon assembleRelease)
  BUILT="$ANDROID/app/build/outputs/apk/release/app-release.apk"
  TARGET="$OUT/Pill.apk"
else
  echo "==> Building a debug APK"
  (cd "$ANDROID" && ./gradlew --no-daemon assembleDebug)
  BUILT="$ANDROID/app/build/outputs/apk/debug/app-debug.apk"
  TARGET="$OUT/Pill.apk"
fi

[[ -f "$BUILT" ]] || fail "Gradle finished but $BUILT is missing"
cp "$BUILT" "$TARGET"

if [[ "${PILL_ANDROID_SKIP_ELF_CHECK:-0}" != 1 ]]; then
  echo "==> Checking 16 KB page alignment of native libraries"
  "$MOBILE/scripts/check-elf-alignment.sh" "$TARGET" || fail "native libraries in $TARGET are not 16 KB aligned"
fi
echo "==> $TARGET"
