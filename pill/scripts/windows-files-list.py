#!/usr/bin/env python3
"""Writes the list of the files Pill's Windows installer puts in the app's
folder, which the app updates itself by (pill/desktop/src/shipped.rs): it moves
and removes those alone, and takes a version for whole once each is there.

    python3 -I pill/scripts/windows-files-list.py [--no-uninstaller] <conf.json> <desktop-dir> <version> <target> <Pill.exe> <out>

From the bundle's configuration (its programs and resources: all of
tauri.windows.conf.json, and what build-windows-desktop.sh adds), as they lie in
<desktop-dir>. Each file's size with it, but for the
uninstaller, which the installer makes as it runs, and this list itself; and
for <Pill.exe> while it is not built yet: build-windows-desktop.sh has the list
made before Tauri builds, which looks for every resource then, and again
(beforeBundleCommand) once it is.

--no-uninstaller leaves uninstall.exe out, for the .msi (sign-windows-release.py):
Windows Installer takes that one away itself and puts no uninstaller in the
folder, and an app whose list names a file that is not there is never whole.
"""

import json
import os
import sys

LIST = "pill-files.json"


def main(conf_file, desktop, version, target, program, out, uninstaller=True):
    with open(conf_file, encoding="utf-8") as f:
        conf = json.load(f)
    size = os.path.getsize
    files = {conf["mainBinaryName"] + ".exe": size(program) if os.path.isfile(program) else None, LIST: None}
    if uninstaller:
        files["uninstall.exe"] = None

    def put(name, at):
        if name.lower() in {had.lower() for had in files}:
            sys.exit(f"windows-files-list.py: two files are put in as {name}")
        files[name] = size(at)

    for sidecar in conf["bundle"]["externalBin"]:
        name = sidecar.rsplit("/", 1)[-1]
        put(name + ".exe", os.path.join(desktop, f"{sidecar}-{target}.exe"))
    for source, to in conf["bundle"]["resources"].items():
        if to == LIST:
            continue
        at = os.path.join(desktop, source)
        if not source.endswith("/"):
            put(to, at)
            continue
        for top, _, names in os.walk(at):
            under = os.path.relpath(top, at).replace(os.sep, "/")
            for name in names:
                put(to + (name if under == "." else f"{under}/{name}"), os.path.join(top, name))
    # Whole or not at all: Tauri may read it at any time.
    with open(out + ".part", "w", encoding="utf-8") as f:
        json.dump({"version": version, "files": dict(sorted(files.items()))}, f, indent=0)
        f.write("\n")
    os.replace(out + ".part", out)


args = sys.argv[1:]
uninstaller = args[:1] != ["--no-uninstaller"]
if not uninstaller:
    args = args[1:]
if len(args) != 6 or args[0].startswith("-"):
    sys.exit("usage: windows-files-list.py [--no-uninstaller] <conf.json> <desktop-dir> <version> <target> <Pill.exe> <out>")
main(*args, uninstaller=uninstaller)
