#!/usr/bin/env bash
# The mobile checks on a fresh Linux build sandbox (boat.dev's Ubuntu image: Node, Docker and a JDK 11, nothing else):
# fetches what is missing into ~/.cache/pill-mobile (a JDK 21, the Android command-line tools; Swift runs in the
# official `swift:6.1` image), then runs the parts asked for, in order. Run from the repository root:
#
#   bash pill/mobile/scripts/boat-mobile-check.sh            every part
#   bash pill/mobile/scripts/boat-mobile-check.sh web swift  only these (web, swift, android, contract)
#
#   web       pill/client/app: npm ci, npm run build, the platform tests (links, the widget snapshot)
#   swift     pill/mobile/ios/PillCore: swift test (Swift 6.1, Linux)
#   android   pill/mobile: npm ci, sync:android (needs the web build: `web` first), Gradle testDebugUnitTest assembleDebug
#             assembleRelease (R8-minified, unsigned), then its dex checked for what is only reached by reflection
#             (scripts/check-release-dex.sh: WorkDatabase_Impl, Startup, Glance's SessionWorker, the widgets)
#   contract  pill/mobile: the store-hardening and widgets-contract tests, the widget assets current
#
# Each part prints `== <part>: ok` or stops the run with its failure.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
PILL="$ROOT/pill"
CACHE="${PILL_MOBILE_CACHE:-$HOME/.cache/pill-mobile}"
mkdir -p "$CACHE"
parts=("$@")
[[ ${#parts[@]} -gt 0 ]] || parts=(web swift android contract)
want() { local p; for p in "${parts[@]}"; do [[ "$p" == "$1" ]] && return 0; done; return 1; }
step() { echo; echo "== $*"; }

web_built=0
build_web() {
  [[ $web_built == 1 ]] && return
  step "web: npm ci (client/sync, client/app), npm run build"
  (cd "$PILL/client/sync" && npm ci --no-audit --no-fund --loglevel=error)
  (cd "$PILL/client/app" && npm ci --no-audit --no-fund --loglevel=error && npm run build)
  web_built=1
}

if want web; then
  build_web
  step "web: platform tests"
  (cd "$PILL/client/app" && node --test --test-reporter=spec src/platform/platform.test.mjs test/widget-snapshot.test.mjs)
  echo "== web: ok"
fi

if want swift; then
  step "swift: PillCore swift test (swift:6.1)"
  docker_cmd=(docker)
  docker info >/dev/null 2>&1 || docker_cmd=(sudo docker)
  "${docker_cmd[@]}" run --rm -v "$PILL/mobile:/mobile" -w /mobile/ios/PillCore swift:6.1 \
    bash -lc 'swift test 2>&1 | tail -n 120; exit ${PIPESTATUS[0]}'
  echo "== swift: ok"
fi

if want android; then
  build_web
  step "android: JDK 21 and the Android SDK"
  JDK="$CACHE/jdk21"
  if [[ ! -x "$JDK/bin/java" ]]; then
    mkdir -p "$JDK"
    curl -fsSL "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jdk/hotspot/normal/eclipse" | tar -xz -C "$JDK" --strip-components=1
  fi
  export JAVA_HOME="$JDK" PATH="$JDK/bin:$PATH"
  SDK="$CACHE/android-sdk"
  if [[ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]]; then
    mkdir -p "$SDK/cmdline-tools"
    curl -fsSL -o "$CACHE/clt.zip" "https://dl.google.com/android/repository/commandlinetools-linux-13114758_latest.zip"
    rm -rf "$SDK/cmdline-tools/latest" "$CACHE/clt" && unzip -q "$CACHE/clt.zip" -d "$CACHE/clt" && mv "$CACHE/clt/cmdline-tools" "$SDK/cmdline-tools/latest"
  fi
  export ANDROID_HOME="$SDK" ANDROID_SDK_ROOT="$SDK"
  yes | "$SDK/cmdline-tools/latest/bin/sdkmanager" --licenses >/dev/null 2>&1 || true
  "$SDK/cmdline-tools/latest/bin/sdkmanager" "platform-tools" >/dev/null
  step "android: npm ci, sync:android"
  (cd "$PILL/mobile" && npm ci --no-audit --no-fund --loglevel=error && npm run sync:android)
  step "android: gradle testDebugUnitTest assembleDebug assembleRelease"
  (cd "$PILL/mobile/android" && echo "sdk.dir=$SDK" > local.properties && ./gradlew --no-daemon --console=plain -Dorg.gradle.jvmargs=-Xmx6g testDebugUnitTest assembleDebug assembleRelease)
  # The JVM tests' own counts, from the JUnit reports.
  python3 - "$PILL/mobile/android/app/build/test-results/testDebugUnitTest" <<'PY'
import glob, sys, xml.etree.ElementTree as ET
t = f = e = s = 0
for p in glob.glob(sys.argv[1] + "/*.xml"):
    r = ET.parse(p).getroot()
    t += int(r.get("tests", 0)); f += int(r.get("failures", 0)); e += int(r.get("errors", 0)); s += int(r.get("skipped", 0))
print(f"android unit tests: {t} run, {f} failed, {e} errors, {s} skipped")
PY
  ls -l "$PILL/mobile/android/app/build/outputs/apk/debug/" "$PILL/mobile/android/app/build/outputs/apk/release/"
  step "android: release dex keeps what is reached by reflection"
  bash "$PILL/mobile/scripts/check-release-dex.sh" "$PILL/mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk"
  echo "== android: ok"
fi

if want contract; then
  step "contract: store-hardening, widgets-contract, widget assets"
  (cd "$PILL/mobile" && node scripts/gen-widget-assets.mjs --check && node --test --test-reporter=spec scripts/store-hardening.test.mjs scripts/widgets-contract.test.mjs)
  echo "== contract: ok"
fi
