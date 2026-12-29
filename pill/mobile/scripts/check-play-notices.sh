#!/usr/bin/env bash
# Checks that a built play app carries the open-source notices inside Google's own libraries (`GoogleNotices` in
# android/app/build.gradle.kts), which their licence asks to be passed on.
#
#   scripts/check-play-notices.sh <file.apk|file.aab> [<another>]
#
# Fails unless the file is there once, among the app's own assets and not the web client's (an in-app UI update replaces
# those), says first where it is from, and has the notices known to be in Google's libraries. Given a second build of the
# same source, the two must have it byte for byte the same.
set -euo pipefail
[[ $# -ge 1 && $# -le 2 ]] || { echo "usage: check-play-notices.sh <file.apk|file.aab> [<another>]" >&2; exit 2; }
for f in "$@"; do [[ -f "$f" ]] || { echo "check-play-notices: no such file: $f" >&2; exit 2; }; done
python3 -I - "$@" <<'PY'
import hashlib, re, sys, zipfile

FILE = "play-licenses/THIRD_PARTY_NOTICES-google-play-services.txt"
FIRST = "Upstream third-party open-source notices extracted verbatim from Google Play services and Firebase SDK archives bundled in the Google Play build of Pill."
RULE = "=" * 80
NAMED = ["Animal Sniffer", "Checker Framework Annotations", "Guava JDK5", "J2ObjC", "JSR 305", "Kotlin", "Protocol Buffers for Java"]
# In a library Firebase brings in that is neither Firebase's nor Play services' by name (com.google.android.datatransport).
WORDS = ["Copyright 2012 The Dagger Authors"]


def problems(path):
    try:
        archive = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        sys.exit(f"check-play-notices: not a zip archive: {path}")
    with archive:
        found = [n for n in archive.namelist() if "google-play-services" in n]
        if len(found) != 1 or found[0] not in (f"assets/{FILE}", f"base/assets/{FILE}"):
            return [f"assets/{FILE} should be there once, and there is: {', '.join(found) or 'none'}"], b""
        data = archive.read(found[0])
    out = []
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return ["it is not UTF-8"], data
    if text.split("\n", 1)[0] != FIRST:
        out.append("its first line does not say where it is from")
    if "\r" in text:
        out.append("its lines do not all end in LF")
    names = {n for title in re.findall(rf"^{RULE}\n((?:.+\n)+?){RULE}$", text, re.M) for n in title.splitlines()}
    out += [f"no notice of {n}" for n in NAMED if n not in names]
    out += [f"no \"{w}\"" for w in WORDS if w not in text]
    return out, data


seen = []
for path in sys.argv[1:]:
    wrong, data = problems(path)
    if wrong:
        print(f"check-play-notices: {path}", *wrong, sep="\n  ", file=sys.stderr)
        sys.exit(1)
    seen.append(data)
if len(set(seen)) > 1:
    sys.exit(f"check-play-notices: {' and '.join(sys.argv[1:])} do not have the same notices")
print(f"check-play-notices: {len(seen[0])} bytes, sha256 {hashlib.sha256(seen[0]).hexdigest()}{', the same in both' if len(seen) > 1 else ''}")
PY
