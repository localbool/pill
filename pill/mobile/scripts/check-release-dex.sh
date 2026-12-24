#!/usr/bin/env bash
# Checks a release APK's dex for the classes and constructors that are only ever reached by reflection, which R8 full
# mode strips unless `proguard-rules.pro` keeps them. A release build once crashed at launch without them
# (`NoSuchMethodException: androidx.work.impl.WorkDatabase_Impl.<init> []`, from WorkManagerInitializer).
#
#   scripts/check-release-dex.sh <app-release.apk>        (ANDROID_HOME set; uses build-tools' dexdump)
#
# Prints each class and constructor it found, and fails naming any that is missing.
set -euo pipefail
APK="${1:?usage: check-release-dex.sh <apk>}"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[[ -n "$SDK" ]] || { echo "check-release-dex: ANDROID_HOME is not set" >&2; exit 1; }
DEXDUMP="$(ls -1d "$SDK"/build-tools/*/dexdump 2>/dev/null | sort -V | tail -n 1 || true)"
[[ -x "$DEXDUMP" ]] || { echo "check-release-dex: no dexdump under $SDK/build-tools" >&2; exit 1; }
[[ -f "$APK" ]] || { echo "check-release-dex: no such file: $APK" >&2; exit 1; }
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# unzip is given a link with a plain name, not the APK's own: it takes [ ] * ? in an archive's name as a pattern, and
# tries NAME.zip when NAME is not a zip, so it could read another file beside this one. Escaping stops only the first.
[[ "$APK" == /* ]] && TARGET="$APK" || TARGET="$PWD/$APK"
ln -s "$TARGET" "$WORK/checked.apk"
unzip -q -o "$WORK/checked.apk" 'classes*.dex' -d "$WORK" || { echo "check-release-dex: could not unpack the dex of $APK" >&2; exit 1; }
for dex in "$WORK"/classes*.dex; do "$DEXDUMP" "$dex"; done > "$WORK/dump.txt"
python3 - "$WORK/dump.txt" <<'PY'
import re, sys

CTX = "Landroid/content/Context;Landroidx/work/WorkerParameters;"
# class descriptor -> constructor signatures that must survive (empty: the class itself must).
WANT = {
    "Landroidx/work/impl/WorkDatabase_Impl;": ["()V"],
    "Landroidx/work/WorkManagerInitializer;": ["()V"],
    "Landroidx/startup/InitializationProvider;": ["()V"],
    "Landroidx/work/OverwritingInputMerger;": ["()V"],
    "Landroidx/work/CoroutineWorker;": [],
    "Landroidx/glance/session/SessionWorker;": [f"({CTX})V"],
    "Ldev/pill/app/SyncWorker;": [f"({CTX})V"],
    "Ldev/pill/app/widgets/InboxGlanceWidget;": ["()V"],
    "Ldev/pill/app/widgets/RunningThreadsGlanceWidget;": ["()V"],
    "Ldev/pill/app/widgets/QuickCaptureGlanceWidget;": ["()V"],
    "Ldev/pill/app/widgets/InboxWidgetReceiver;": ["()V"],
    "Ldev/pill/app/widgets/RunningThreadsWidgetReceiver;": ["()V"],
    "Ldev/pill/app/widgets/QuickCaptureWidgetReceiver;": ["()V"],
    "Ldev/pill/app/widgets/WidgetRefreshReceiver;": ["()V"],
    "Ldev/pill/app/widgets/WidgetConfigActivity;": ["()V"],
    "Ldev/pill/app/widgets/WidgetDictateActivity;": ["()V"],
}
found = {}
cls = None
name = None
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    m = re.match(r"\s*Class descriptor\s*:\s*'([^']+)'", line)
    if m:
        cls = m.group(1)
        found.setdefault(cls, set())
        continue
    m = re.match(r"\s*name\s*:\s*'([^']+)'", line)
    if m:
        name = m.group(1)
        continue
    m = re.match(r"\s*type\s*:\s*'([^']+)'", line)
    if m and cls and name == "<init>":
        found[cls].add(m.group(1))
        name = None
missing = []
for c, inits in WANT.items():
    if c not in found:
        missing.append(f"{c} (class)")
        continue
    for sig in inits:
        if sig in found[c]:
            print(f"ok  {c}.<init>{sig}")
        else:
            missing.append(f"{c}.<init>{sig} (has {sorted(found[c])})")
    if not inits:
        print(f"ok  {c}")
if missing:
    print("check-release-dex: missing from the release dex:", *missing, sep="\n  ", file=sys.stderr)
    sys.exit(1)
print(f"check-release-dex: {len(WANT)} classes and their constructors survive R8")
PY
