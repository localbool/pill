#!/usr/bin/env bash
# Tests of pill/scripts/sync-cua-driver.sh, offline: a stand-in GitHub API
# and release served from file:// fixtures (PILL_CUA_GITHUB_API,
# PILL_CUA_ALLOW_FILE_URLS=1), a cache of the test's own, and a stand-in
# cosign. Checks --check's exit codes (0 current, 2 an update, 1 no answer)
# and its JSON; --update's pin (every target, the three sums agreeing, a
# release with no published release passed over); --fetch's happy paths
# (--out, --out-dir, --tauri-sidecar-dir, a zip for Windows, the cache
# working offline); the per-target asset choice (0.81.1's thin macOS,
# Linux -cli and Windows -cli assets first, the universal macOS and -binary
# archives of older tags after) and staging each; and that it fails closed: a SHA-256 or size mismatch
# (the download deleted, nothing staged), an archive with `..`, an absolute
# path, a link or a duplicated member, a program for the wrong OS, a pin
# that is not https, and a Sigstore bundle that does not verify when one is
# required. Needs jq, curl, python3. The script under test runs under the
# same bash as this file ("$BASH", never the first bash on PATH), so
# `/bin/bash pill/scripts/tests/sync-cua-driver.sh` tests it under macOS's
# bash 3.2 (the release workflow's macOS job does), Homebrew's bash or not.
#
#   bash pill/scripts/tests/sync-cua-driver.sh
#   /bin/bash pill/scripts/tests/sync-cua-driver.sh   # macOS's bash 3.2
#
# The live check against the pinned upstream release is not here (it needs
# the network): pill/scripts/sync-cua-driver.sh --check, and --fetch --target
# x86_64-unknown-linux-gnu --out /tmp/cua-driver && /tmp/cua-driver --version.
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
script="$here/sync-cua-driver.sh"
# Each step fails closed before the trap is set: bash 3.2's `cd ""` succeeds
# where it is, so a failed mktemp would make tmp this folder, and the trap
# remove it.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-sync-cua-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
tmp="$(cd "$tmp" && pwd -P)" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0

ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
exits() { # <name> <code> <command...>: passes when the command exits with code
  local name="$1" want="$2"; shift 2
  "$@" >"$tmp/out" 2>"$tmp/err"
  local got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got, not $want ($(tail -n 5 "$tmp/err" | tr '\n' ' '))"; fi
}
says_text() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then ok "$1"; else bad "$1: '$3' not in $(basename "$2"): $(tail -n 5 "$2" | tr '\n' ' ')"; fi
}
is() { # <name> <got> <want>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: '$2', not '$3'"; fi
}
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
mode_of() { if stat -c %a "$1" >/dev/null 2>&1; then stat -c %a "$1"; else stat -f %Lp "$1"; fi; }

for tool in jq curl python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "sync-cua-driver tests: $tool is needed" >&2; exit 1; }
done

exits "bash -n sync-cua-driver.sh" 0 "$BASH" -n "$script"

# ------------------------------------------------------------ the fixtures
# Programs with the magic numbers of their OS (ELF, Mach-O fat, PE), and an
# upstream release as trycua/cua lays it out: <name>-binary archives with
# the programs at their top, checksums.txt (fenced, as upstream's is),
# SHA256SUMS and a Sigstore bundle per asset.
fx="$tmp/fx"
mkdir -p "$fx/progs" "$fx/dl"
python3 -I - "$fx" <<'PY'
import io, json, os, sys, tarfile, zipfile
fx = sys.argv[1]
def fat(*cputypes):
    # A universal Mach-O header: magic, slice count, one 20-byte fat_arch each.
    h = b"\xca\xfe\xba\xbe" + len(cputypes).to_bytes(4, "big")
    for ct in cputypes:
        h += ct.to_bytes(4, "big") + bytes(16)
    return h
X86_64, ARM64 = 0x01000007, 0x0100000C
magic = {"linux": b"\x7fELF", "macos": fat(X86_64, ARM64), "windows": b"MZ\x90\x00"}
def prog(os_, name):
    return magic[os_] + f"\n{name} for {os_}\n".encode()
def tgz(path, entries):
    with tarfile.open(path, "w:gz", format=tarfile.PAX_FORMAT) as t:
        for name, data, kind in entries:
            info = tarfile.TarInfo(name)
            info.mtime = 1700000000
            if kind == "file":
                info.size = len(data); info.mode = 0o755
                t.addfile(info, io.BytesIO(data))
            elif kind == "dir":
                info.type = tarfile.DIRTYPE; info.mode = 0o755
                t.addfile(info)
            elif kind == "symlink":
                info.type = tarfile.SYMTYPE; info.linkname = data.decode()
                t.addfile(info)
def zipf(path, entries):
    with zipfile.ZipFile(path, "w") as z:
        for name, data in entries:
            z.writestr(zipfile.ZipInfo(name, (2023, 11, 14, 0, 0, 0)), data)
def release(version):
    d = os.path.join(fx, "dl", f"cua-driver-rs-v{version}")
    os.makedirs(d, exist_ok=True)
    for os_, suf in [("macos", "darwin-universal-binary"), ("linux", "linux-arm64-binary"), ("linux", "linux-x86_64-binary")]:
        tgz(os.path.join(d, f"cua-driver-rs-{version}-{suf}.tar.gz"),
            [("cua-driver", prog(os_, f"cua-driver {version}"), "file"), ("cua-cursor-theme", prog(os_, "cua-cursor-theme"), "file"),
             ("libcua_driver_sdk.so", b"lib", "file"), ("wayland-helper/", b"", "dir"), ("wayland-helper/README.md", b"x", "file")])
    for suf in ["windows-arm64-binary", "windows-x86_64-binary"]:
        zipf(os.path.join(d, f"cua-driver-rs-{version}-{suf}.zip"),
             [("cua-driver.exe", prog("windows", f"cua-driver {version}")), ("cua-cursor-theme.exe", prog("windows", "cua-cursor-theme")), ("cua-driver-uia.exe", b"MZ")])
    for f in os.listdir(d):
        open(os.path.join(d, f + ".sigstore.json"), "w").write(json.dumps({"base64Signature": "x", "cert": "y", "rekorBundle": {}}))
release("0.1.0")
release("0.2.0")
release("0.2.1-rc.1")
def thin(cputype):
    # A thin 64-bit Mach-O header: magic, then its cputype, little-endian.
    return b"\xcf\xfa\xed\xfe" + cputype.to_bytes(4, "little") + bytes(8)
def release_cli(version, drop=(), flat_windows=(), theme=True):
    # The layout of cua-driver-rs 0.81.1: thin macOS programs (and the
    # universal one), Linux and Windows -cli archives (Windows' in a folder
    # named for the asset), beside the -binary archives older tags had, the
    # full archives and the macOS -cli app that is never pinned. `drop`
    # leaves assets out; `flat_windows` lays those -cli zips out flat; without
    # `theme` no archive holds cua-cursor-theme (0.87.0's layout).
    d = os.path.join(fx, "dl", f"cua-driver-rs-v{version}")
    os.makedirs(d, exist_ok=True)
    def lib(n): return (n, b"lib", "file")
    mac = {"arm64": thin(ARM64), "x86_64": thin(X86_64), "universal": fat(X86_64, ARM64)}
    assets = {}
    for arch, h in mac.items():
        assets[f"darwin-{arch}-binary.tar.gz"] = ("tgz", [("cua-driver", h + f"\ncua-driver {version} for macos {arch}\n".encode(), "file"),
            ("cua-cursor-theme", h + f"\ncua-cursor-theme {arch}\n".encode(), "file"), lib("libcua_driver_sdk.dylib"), lib("cua_driver_abi.h")])
        assets[f"darwin-{arch}.tar.gz"] = ("tgz", [("cua-driver", h + b"\nfull\n", "file"), ("cua-cursor-theme", h, "file"), lib("libcua_driver_sdk.dylib")])
    for arch in ["arm64", "x86_64"]:
        assets[f"darwin-{arch}-cli.tar.gz"] = ("tgz", [("CuaDriver.app/", b"", "dir"), ("CuaDriver.app/Contents/", b"", "dir"),
            ("CuaDriver.app/Contents/MacOS/", b"", "dir"), ("CuaDriver.app/Contents/MacOS/cua-driver", mac[arch] + b"\napp\n", "file")])
        for kind in ["cli", "binary"]:
            body = [("cua-driver", prog("linux", f"cua-driver {version} {arch} {kind}"), "file"), ("cua-cursor-theme", prog("linux", "cua-cursor-theme"), "file")]
            body += [("wayland-helper/", b"", "dir"), ("wayland-helper/README.md", b"x", "file"), ("LICENSE", b"MIT", "file")]
            if kind == "binary": body.append(lib("libcua_driver_sdk.so"))
            assets[f"linux-{arch}-{kind}.tar.gz"] = ("tgz", body)
        assets[f"linux-{arch}.tar.gz"] = ("tgz", [("cua-driver", prog("linux", "full"), "file"), ("cua-cursor-theme", prog("linux", "t"), "file")])
        files = [("cua-driver.exe", prog("windows", f"cua-driver {version} {arch} cli")), ("cua-cursor-theme.exe", prog("windows", "cua-cursor-theme")),
                 ("cua-driver-uia.exe", b"MZ"), ("LICENSE", b"MIT")]
        folder = "" if f"windows-{arch}-cli.zip" in flat_windows else f"cua-driver-rs-{version}-windows-{arch}-cli/"
        assets[f"windows-{arch}-cli.zip"] = ("zip", [(folder + n, b) for n, b in files])
        assets[f"windows-{arch}-binary.zip"] = ("zip", [("cua-driver.exe", prog("windows", f"cua-driver {version} {arch} binary")),
            ("cua-cursor-theme.exe", prog("windows", "cua-cursor-theme")), ("cua-driver-uia.exe", b"MZ")])
        assets[f"windows-{arch}.zip"] = ("zip", [("cua-driver.exe", prog("windows", "full")), ("cua-cursor-theme.exe", prog("windows", "t"))])
    for suf, (kind, body) in assets.items():
        if suf in drop: continue
        if not theme: body = [entry for entry in body if "cua-cursor-theme" not in entry[0]]
        path = os.path.join(d, f"cua-driver-rs-{version}-{suf}")
        tgz(path, body) if kind == "tgz" else zipf(path, body)
    for f in os.listdir(d):
        open(os.path.join(d, f + ".sigstore.json"), "w").write(json.dumps({"base64Signature": "x", "cert": "y", "rekorBundle": {}}))
release_cli("0.4.0")
# 0.4.1: no thin Intel macOS program and no Linux arm64 -cli (each target
# falls back), and a Windows x64 -cli zip laid out flat (a layout change).
release_cli("0.4.1", drop=("darwin-x86_64-binary.tar.gz", "linux-arm64-cli.tar.gz"), flat_windows=("windows-x86_64-cli.zip",))
# 0.90.0: 0.87.0's layout, with no cua-cursor-theme. 0.90.1 has it again.
release_cli("0.90.0", theme=False)
release_cli("0.90.1")
# Bad archives, one fault each, all holding a good cua-driver too.
bad = os.path.join(fx, "bad"); os.makedirs(bad, exist_ok=True)
good = [("cua-driver", prog("linux", "cua-driver"), "file"), ("cua-cursor-theme", prog("linux", "theme"), "file")]
tgz(os.path.join(bad, "dotdot.tar.gz"), good + [("../evil", b"pwned", "file")])
tgz(os.path.join(bad, "deep-dotdot.tar.gz"), good + [("a/../../evil", b"pwned", "file")])
tgz(os.path.join(bad, "absolute.tar.gz"), good + [("/tmp/pill-cua-evil", b"pwned", "file")])
tgz(os.path.join(bad, "link.tar.gz"), [("cua-driver", b"/etc/passwd", "symlink"), ("cua-cursor-theme", prog("linux", "theme"), "file")])
tgz(os.path.join(bad, "dup.tar.gz"), good + [("./cua-driver", prog("linux", "second"), "file")])
tgz(os.path.join(bad, "nobin.tar.gz"), [("cua-cursor-theme", prog("linux", "theme"), "file")])
tgz(os.path.join(bad, "notelf.tar.gz"), [("cua-driver", b"#!/bin/sh\necho hi\n", "file"), ("cua-cursor-theme", prog("linux", "theme"), "file")])
tgz(os.path.join(bad, "arm64only.tar.gz"), [("cua-driver", fat(ARM64) + b"\narm64 alone\n", "file"), ("cua-cursor-theme", fat(ARM64) + b"\nt\n", "file")])
zipf(os.path.join(bad, "zipslip.zip"), [("cua-driver.exe", prog("windows", "x")), ("cua-cursor-theme.exe", prog("windows", "t")), ("..\\evil.exe", b"MZ")])
PY

# checksums.txt (fenced, as upstream's) and SHA256SUMS for each release.
for d in "$fx"/dl/*/; do
  (cd "$d" && {
    echo '## SHA256 Checksums'; echo '```'
    for f in cua-driver-rs-*; do case "$f" in *.sigstore.json) ;; *) echo "$(sha "$f")  $f" ;; esac; done
    echo '```'
  } >checksums.txt && for f in cua-driver-rs-*; do case "$f" in *.sigstore.json) ;; *) echo "$(sha "$f")  $f" ;; esac; done >SHA256SUMS)
done

# The stand-in GitHub API: the tag list, and a release per published tag
# (0.3.0 is a tag with no release yet, as upstream's newest tags often are).
# 0.4.0, 0.4.1, 0.90.0 and 0.90.1 are pinned by --tag alone (they are not in
# the tag list, so the newest stable release stays 0.2.0).
api="$tmp/api"
mkdir -p "$api/repos/trycua/cua/git/matching-refs/tags" "$api/repos/trycua/cua/releases/tags"
jq -n '[ "0.1.0", "0.2.0", "0.3.0", "0.2.1-rc.1", "not-semver" ] | map({ref: ("refs/tags/cua-driver-rs-v" + .)})' \
  >"$api/repos/trycua/cua/git/matching-refs/tags/cua-driver-rs-v"
release_json() { # version
  local d="$fx/dl/cua-driver-rs-v$1" f
  for f in "$d"/*; do
    jq -n --arg n "$(basename "$f")" --arg u "file://$f" --argjson s "$(wc -c <"$f" | tr -d ' ')" --arg dg "sha256:$(sha "$f")" \
      '{name: $n, browser_download_url: $u, size: $s, digest: $dg}'
  done | jq -s --arg v "$1" '{tag_name: ("cua-driver-rs-v" + $v), draft: false, prerelease: true, published_at: "2026-12-08T12:17:09Z",
    html_url: ("https://github.com/trycua/cua/releases/tag/cua-driver-rs-v" + $v), assets: .}'
}
for v in 0.1.0 0.2.0 0.2.1-rc.1 0.4.0 0.4.1 0.90.0 0.90.1; do release_json "$v" >"$api/repos/trycua/cua/releases/tags/cua-driver-rs-v$v"; done

# The stand-in raw host: upstream's LICENSE.md and Cua Driver's notices at
# each tag, the same as the copies beside the pin, except 0.2.1-rc.1's
# notices, which gained an embedded project.
raw="$tmp/raw"
mkdir -p "$tmp/pindir"
printf 'MIT License\n\nCopyright (c) 2025 Cua AI, Inc.\n' >"$tmp/pindir/cua-driver.LICENSE"
printf '# Third-party notices\n\n| trope-cua | MIT |\n' >"$tmp/pindir/cua-driver.THIRD_PARTY_NOTICES.md"
for v in 0.1.0 0.2.0 0.2.1-rc.1 0.4.0 0.4.1 0.90.0 0.90.1; do
  mkdir -p "$raw/trycua/cua/cua-driver-rs-v$v/libs/cua-driver/rust"
  cp "$tmp/pindir/cua-driver.LICENSE" "$raw/trycua/cua/cua-driver-rs-v$v/LICENSE.md"
  cp "$tmp/pindir/cua-driver.THIRD_PARTY_NOTICES.md" "$raw/trycua/cua/cua-driver-rs-v$v/libs/cua-driver/rust/THIRD_PARTY_NOTICES.md"
done
printf '| new-project | GPL-3.0 |\n' >>"$raw/trycua/cua/cua-driver-rs-v0.2.1-rc.1/libs/cua-driver/rust/THIRD_PARTY_NOTICES.md"

export PILL_CUA_GITHUB_API="file://$api" PILL_CUA_RAW_BASE="file://$raw" PILL_CUA_ALLOW_FILE_URLS=1 COSIGN="$tmp/no-cosign"
unset GITHUB_TOKEN GH_TOKEN XDG_CACHE_HOME
pin="$tmp/pindir/pin.json"
run() { PILL_CUA_MANIFEST="$pin" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" "$@"; }

# ---------------------------------------------------------------- --update
exits "--update pins the newest release with a published release" 0 run --update --tag 0.1.0
is "  ... --tag pins that one" "$(jq -r .tag "$pin")" "cua-driver-rs-v0.1.0"
exits "--update moves to the newest stable release" 0 run --update
says_text "  ... without cosign, a loud warning" "$tmp/err" "WARNING: cosign is not installed: the cua-driver-rs-v0.2.0 pin's Sigstore provenance is NOT verified"
is "  ... 0.2.0 (0.3.0 has no release, 0.2.1-rc.1 is a pre-release)" "$(jq -r .version "$pin")" "0.2.0"
is "  ... every target" "$(jq -r '.targets | keys | join(" ")' "$pin")" \
  "aarch64-apple-darwin aarch64-pc-windows-msvc aarch64-unknown-linux-gnu universal-apple-darwin x86_64-apple-darwin x86_64-pc-windows-msvc x86_64-unknown-linux-gnu"
a="$fx/dl/cua-driver-rs-v0.2.0/cua-driver-rs-0.2.0-linux-x86_64-binary.tar.gz"
is "  ... the asset's SHA-256" "$(jq -r '.targets["x86_64-unknown-linux-gnu"].sha256' "$pin")" "$(sha "$a")"
is "  ... its size" "$(jq -r '.targets["x86_64-unknown-linux-gnu"].size' "$pin")" "$(wc -c <"$a" | tr -d ' ')"
is "  ... macOS is the universal binary (no thin one in 0.2.0)" "$(jq -r '.targets["aarch64-apple-darwin"].asset' "$pin")" "cua-driver-rs-0.2.0-darwin-universal-binary.tar.gz"
is "  ... Linux and Windows the -binary archives (no -cli ones)" "$(jq -r '[.targets["x86_64-unknown-linux-gnu"].asset, .targets["aarch64-pc-windows-msvc"].asset] | join(" ")' "$pin")" \
  "cua-driver-rs-0.2.0-linux-x86_64-binary.tar.gz cua-driver-rs-0.2.0-windows-arm64-binary.zip"
says_text "  ... saying it fell back" "$tmp/err" "aarch64-apple-darwin: cua-driver-rs-v0.2.0 has no cua-driver-rs-0.2.0-darwin-arm64-binary.tar.gz; pinning cua-driver-rs-0.2.0-darwin-universal-binary.tar.gz"
is "  ... Windows' member is the .exe, in a zip" "$(jq -r '.targets["x86_64-pc-windows-msvc"] | .archive_member + " " + .format' "$pin")" "cua-driver.exe zip"
is "  ... cua-cursor-theme beside it" "$(jq -r '.targets["aarch64-unknown-linux-gnu"].companions[0].name' "$pin")" "cua-cursor-theme"
is "  ... the Sigstore bundle's SHA-256" "$(jq -r '.targets["x86_64-unknown-linux-gnu"].sigstore_sha256' "$pin")" "$(sha "$a.sigstore.json")"
is "  ... the Sigstore identity is the tag's release workflow" "$(jq -r .sigstore.certificate_identity "$pin")" \
  "https://github.com/trycua/cua/.github/workflows/cd-rust-cua-driver.yml@refs/tags/cua-driver-rs-v0.2.0"
is "  ... MIT" "$(jq -r .license "$pin")" "MIT"
before="$(sha "$pin")"
exits "--update again: already pinned" 0 run --update
says_text "  ... says so" "$tmp/out" "already pinned to cua-driver-rs-v0.2.0"
is "  ... and leaves the pin alone" "$(sha "$pin")" "$before"
notices_before="$(sha "$tmp/pindir/cua-driver.THIRD_PARTY_NOTICES.md")"
exits "--update to a tag whose notices changed is refused" 1 run --update --include-prerelease
says_text "  ... showing the diff" "$tmp/err" "+| new-project | GPL-3.0 |"
says_text "  ... and what to do" "$tmp/err" "--accept-license-change"
is "  ... the pin is unchanged" "$(jq -r .version "$pin")" "0.2.0"
is "  ... the notices are unchanged" "$(sha "$tmp/pindir/cua-driver.THIRD_PARTY_NOTICES.md")" "$notices_before"
exits "--update --include-prerelease --accept-license-change takes 0.2.1-rc.1" 0 run --update --include-prerelease --accept-license-change
is "  ... pinned" "$(jq -r .version "$pin")" "0.2.1-rc.1"
says_text "  ... and the notices are upstream's now" "$tmp/pindir/cua-driver.THIRD_PARTY_NOTICES.md" "| new-project | GPL-3.0 |"
says_text "  ... saying so" "$tmp/err" "updated $tmp/pindir/cua-driver.THIRD_PARTY_NOTICES.md from upstream"
cp "$raw/trycua/cua/cua-driver-rs-v0.2.0/libs/cua-driver/rust/THIRD_PARTY_NOTICES.md" "$tmp/pindir/cua-driver.THIRD_PARTY_NOTICES.md"
mv "$raw/trycua/cua/cua-driver-rs-v0.1.0/LICENSE.md" "$tmp/lic.away"
exits "--update when upstream's LICENSE.md cannot be read fails" 1 run --update --tag 0.1.0
is "  ... the pin is unchanged" "$(jq -r .version "$pin")" "0.2.1-rc.1"
mv "$tmp/lic.away" "$raw/trycua/cua/cua-driver-rs-v0.1.0/LICENSE.md"
exits "--update to an older release without --tag is refused" 1 run --update
is "  ... the pin is unchanged" "$(jq -r .version "$pin")" "0.2.1-rc.1"
exits "--update --tag back to 0.2.0" 0 run --update --tag cua-driver-rs-v0.2.0
is "  ... pinned" "$(jq -r .version "$pin")" "0.2.0"
exits "--update --tag of a tag with no release" 1 run --update --tag 0.3.0

# Sums that disagree are refused, and the pin is left as it was.
cp -R "$fx/dl/cua-driver-rs-v0.1.0" "$tmp/disagree"
awk '$2 == "cua-driver-rs-0.1.0-linux-x86_64-binary.tar.gz" { $1 = "0000000000000000000000000000000000000000000000000000000000000000"; print $1 "  " $2; next } { print }' \
  "$fx/dl/cua-driver-rs-v0.1.0/SHA256SUMS" >"$tmp/disagree/SHA256SUMS"
jq --arg d "$tmp/disagree" '.assets |= map(.browser_download_url = ("file://" + $d + "/" + .name))' \
  "$api/repos/trycua/cua/releases/tags/cua-driver-rs-v0.1.0" >"$tmp/rel-disagree.json"
cp "$api/repos/trycua/cua/releases/tags/cua-driver-rs-v0.1.0" "$tmp/rel-0.1.0.json"
cp "$tmp/rel-disagree.json" "$api/repos/trycua/cua/releases/tags/cua-driver-rs-v0.1.0"
before="$(sha "$pin")"
exits "--update refuses checksums.txt and SHA256SUMS that disagree" 1 run --update --tag 0.1.0
says_text "  ... and says which" "$tmp/err" "SHA256SUMS says"
is "  ... the pin is unchanged" "$(sha "$pin")" "$before"
# The API's digest that disagrees with checksums.txt.
jq '.assets |= map(if .name == "cua-driver-rs-0.1.0-linux-arm64-binary.tar.gz" then .digest = ("sha256:" + ("0" * 64)) else . end)' \
  "$tmp/rel-0.1.0.json" >"$api/repos/trycua/cua/releases/tags/cua-driver-rs-v0.1.0"
exits "--update refuses an API digest that disagrees" 1 run --update --tag 0.1.0
says_text "  ... and says so" "$tmp/err" "the GitHub API's digest says"
# A release missing a target's asset.
jq '.assets |= map(select(.name != "cua-driver-rs-0.1.0-windows-arm64-binary.zip"))' \
  "$tmp/rel-0.1.0.json" >"$api/repos/trycua/cua/releases/tags/cua-driver-rs-v0.1.0"
exits "--update refuses a release missing a target" 1 run --update --tag 0.1.0
says_text "  ... and names it (the asset it looks for first)" "$tmp/err" "has no cua-driver-rs-0.1.0-windows-arm64-cli.zip (for aarch64-pc-windows-msvc)"
cp "$tmp/rel-0.1.0.json" "$api/repos/trycua/cua/releases/tags/cua-driver-rs-v0.1.0"
is "  ... the pin is still 0.2.0" "$(jq -r .version "$pin")" "0.2.0"

# ----------------------------------------------------------------- --check
exits "--check: current" 0 run --check
says_text "  ... says up to date" "$tmp/out" "cua-driver: up to date"
exits "--check --json: current" 0 run --check --json
is "  ... update_available false" "$(jq -r .update_available "$tmp/out")" "false"
exits "--check --include-prerelease: a newer pre-release" 2 run --check --include-prerelease
exits "--update --tag 0.1.0 (to check from)" 0 run --update --tag 0.1.0
exits "--check: an update is available" 2 run --check
says_text "  ... names it" "$tmp/out" "cua-driver latest: 0.2.0 (cua-driver-rs-v0.2.0"
exits "--check --json: an update is available" 2 run --check --json
is "  ... JSON" "$(jq -c '{pinned, latest, latest_tag, update_available}' "$tmp/out")" \
  '{"pinned":"0.1.0","latest":"0.2.0","latest_tag":"cua-driver-rs-v0.2.0","update_available":true}'
exits "--check with no API answer" 1 env PILL_CUA_GITHUB_API="file://$tmp/no-api" PILL_CUA_MANIFEST="$pin" "$BASH" "$script" --check
exits "--check with no pin" 1 env PILL_CUA_MANIFEST="$tmp/no-pin.json" "$BASH" "$script" --check
exits "--check --json with no pin" 1 env PILL_CUA_MANIFEST="$tmp/no-pin.json" "$BASH" "$script" --check --json
is "  ... still JSON, with the error" "$(jq -c '{pinned, update_available, e: (.error | test("no pin"))}' "$tmp/out" 2>&1)" '{"pinned":null,"update_available":null,"e":true}'
printf '{"repo":"someone/else","targets":{}}' >"$tmp/bad-pin-json.json"
exits "--check --json with a malformed pin" 1 env PILL_CUA_MANIFEST="$tmp/bad-pin-json.json" "$BASH" "$script" --check --json
is "  ... still JSON" "$(jq -r '.error | test("not trycua/cua")' "$tmp/out" 2>&1)" "true"
exits "--check --json with no API answer" 1 env PILL_CUA_GITHUB_API="file://$tmp/no-api" PILL_CUA_MANIFEST="$pin" "$BASH" "$script" --check --json
is "  ... still JSON" "$(jq -c '{latest, latest_tag, update_available}' "$tmp/out" 2>&1)" '{"latest":null,"latest_tag":null,"update_available":null}'
exits "--check of an https-less API is refused" 1 env PILL_CUA_GITHUB_API="http://example.invalid" PILL_CUA_MANIFEST="$pin" "$BASH" "$script" --check
exits "--update --tag 0.2.0 (to fetch from)" 0 run --update --tag 0.2.0

# ----------------------------------------------------------------- --fetch
out="$tmp/staged"
exits "--fetch --out" 0 run --fetch --target x86_64-unknown-linux-gnu --out "$out/bin/cua-driver"
is "  ... the binary from the archive" "$(tail -n 1 "$out/bin/cua-driver")" "cua-driver 0.2.0 for linux"
is "  ... 0755" "$(mode_of "$out/bin/cua-driver")" "755"
[ ! -e "$out/bin/cua-cursor-theme" ] && ok "  ... --out is cua-driver alone" || bad "  ... --out staged more than cua-driver"
exits "--fetch --out-dir" 0 run --fetch --target aarch64-unknown-linux-gnu --out-dir "$out/dir"
is "  ... cua-driver and cua-cursor-theme, nothing else" "$(cd "$out/dir" && ls | tr '\n' ' ')" "cua-cursor-theme cua-driver "
exits "--fetch --tauri-sidecar-dir" 0 run --fetch --target universal-apple-darwin --tauri-sidecar-dir "$out/sidecars"
is "  ... named for Tauri's externalBin" "$(cd "$out/sidecars" && ls | tr '\n' ' ')" "cua-cursor-theme-universal-apple-darwin cua-driver-universal-apple-darwin "
exits "--fetch a Windows zip" 0 run --fetch --target x86_64-pc-windows-msvc --tauri-sidecar-dir "$out/win" --out-dir "$out/win-bin"
is "  ... sidecars end in .exe" "$(cd "$out/win" && ls | tr '\n' ' ')" "cua-cursor-theme-x86_64-pc-windows-msvc.exe cua-driver-x86_64-pc-windows-msvc.exe "
is "  ... and the bin dir's too" "$(cd "$out/win-bin" && ls | tr '\n' ' ')" "cua-cursor-theme.exe cua-driver.exe "
exits "--fetch --no-companions" 0 run --fetch --target x86_64-unknown-linux-gnu --out-dir "$out/alone" --no-companions
is "  ... cua-driver alone" "$(cd "$out/alone" && ls | tr '\n' ' ')" "cua-driver "
# The cache: the release gone, a second fetch is served from it.
mv "$fx/dl" "$fx/dl.away"
exits "--fetch again with the release offline (the cache)" 0 run --fetch --target x86_64-unknown-linux-gnu --out "$out/again"
is "  ... the same bytes" "$(sha "$out/again")" "$(sha "$out/bin/cua-driver")"
exits "--fetch of an asset never cached, offline" 1 env PILL_CUA_MANIFEST="$pin" PILL_CUA_CACHE_DIR="$tmp/cold" "$BASH" "$script" --fetch --target x86_64-unknown-linux-gnu --out "$out/cold"
mv "$fx/dl.away" "$fx/dl"
# A cached file that was changed is downloaded again, not trusted.
cached="$tmp/cache/sha256/$(jq -r '.targets["x86_64-unknown-linux-gnu"].sha256' "$pin")/cua-driver-rs-0.2.0-linux-x86_64-binary.tar.gz"
printf 'tampered' >>"$cached"
exits "--fetch with a tampered cache" 0 run --fetch --target x86_64-unknown-linux-gnu --out "$out/retamper"
says_text "  ... downloads it again" "$tmp/err" "no longer matches its SHA-256"
is "  ... the cache is whole again" "$(sha "$cached")" "$(jq -r '.targets["x86_64-unknown-linux-gnu"].sha256' "$pin")"

# A pin of a target with an entry rewritten: <target> <jq-update>.
bad_pin() { jq --arg t "$1" ".targets[\$t] |= ($2)" "$pin" >"$tmp/bad-pin.json"; }
fetch_bad() { # name exit target [args]
  local name="$1" want="$2" t="$3"; shift 3
  rm -rf "$out/bad"
  exits "$name" "$want" env PILL_CUA_MANIFEST="$tmp/bad-pin.json" PILL_CUA_CACHE_DIR="$tmp/cache-bad" "$BASH" "$script" --fetch --target "$t" --out-dir "$out/bad" "$@"
  [ ! -e "$out/bad" ] && ok "  ... nothing staged" || bad "  ... $(ls "$out/bad" | tr '\n' ' ') staged"
}
bad_pin x86_64-unknown-linux-gnu ".sha256 = (\"0\" * 64)"
fetch_bad "--fetch: SHA-256 mismatch fails closed" 1 x86_64-unknown-linux-gnu
says_text "  ... and says so" "$tmp/err" "the pin says 0000000000000000000000000000000000000000000000000000000000000000: deleted"
left="$(find "$tmp/cache-bad" -type f 2>/dev/null | wc -l | tr -d ' ')"
is "  ... the download is deleted (nothing in the cache)" "$left" "0"
left="$(find "$tmp/cache-bad/tmp" -mindepth 1 2>/dev/null | wc -l | tr -d ' ')"
is "  ... and the run's temporary folder is gone" "$left" "0"
bad_pin x86_64-unknown-linux-gnu ".size = 12"
fetch_bad "--fetch: size mismatch fails closed" 1 x86_64-unknown-linux-gnu
says_text "  ... and says so" "$tmp/err" "the pin says 12: deleted"
bad_pin x86_64-unknown-linux-gnu ".sha256 = \"abc\""
fetch_bad "--fetch: a pinned SHA-256 that is not 64 hex" 1 x86_64-unknown-linux-gnu
bad_pin x86_64-unknown-linux-gnu ".url |= sub(\"^file://\"; \"http://example.invalid\")"
fetch_bad "--fetch: an http URL is refused" 1 x86_64-unknown-linux-gnu
exits "--fetch: file:// without PILL_CUA_ALLOW_FILE_URLS is refused" 1 env -u PILL_CUA_ALLOW_FILE_URLS PILL_CUA_MANIFEST="$pin" PILL_CUA_CACHE_DIR="$tmp/cache-nf" "$BASH" "$script" --fetch --target x86_64-unknown-linux-gnu --out "$out/nf"
bad_pin x86_64-unknown-linux-gnu '.'
exits "--fetch: an unknown target" 1 env PILL_CUA_MANIFEST="$pin" "$BASH" "$script" --fetch --target riscv64gc-unknown-linux-gnu --out "$out/x"

# Archives that must never be unpacked: each pinned by its true SHA-256.
for case in "dotdot:unsafe path" "deep-dotdot:unsafe path" "absolute:unsafe path" "link:holds a link" "dup:entries named cua-driver" "nobin:0 entries named cua-driver" "notelf:is not a linux program"; do
  name="${case%%:*}" why="${case#*:}" f="$fx/bad/$name.tar.gz"
  bad_pin x86_64-unknown-linux-gnu ".url = \"file://$f\" | .asset = \"$name.tar.gz\" | .sha256 = \"$(sha "$f")\" | .size = $(wc -c <"$f" | tr -d ' ')"
  fetch_bad "--fetch: an archive with $name is refused" 1 x86_64-unknown-linux-gnu
  says_text "  ... '$why'" "$tmp/err" "$why"
done
[ ! -e "$out/evil" ] && [ ! -e "$tmp/evil" ] && [ ! -e /tmp/pill-cua-evil ] && ok "  ... nothing was written outside" || bad "  ... a traversal path was written"
f="$fx/bad/zipslip.zip"
bad_pin x86_64-pc-windows-msvc ".url = \"file://$f\" | .asset = \"zipslip.zip\" | .sha256 = \"$(sha "$f")\" | .size = $(wc -c <"$f" | tr -d ' ')"
fetch_bad "--fetch: a zip with a backslash path is refused" 1 x86_64-pc-windows-msvc
f="$fx/dl/cua-driver-rs-v0.2.0/cua-driver-rs-0.2.0-linux-x86_64-binary.tar.gz"
bad_pin aarch64-apple-darwin ".url = \"file://$f\" | .asset = \"x.tar.gz\" | .sha256 = \"$(sha "$f")\" | .size = $(wc -c <"$f" | tr -d ' ')"
fetch_bad "--fetch: a Linux program pinned for macOS is refused" 1 aarch64-apple-darwin
says_text "  ... 'not a macos program'" "$tmp/err" "is not a macos program"
f="$fx/bad/arm64only.tar.gz"
bad_pin x86_64-apple-darwin ".url = \"file://$f\" | .asset = \"arm64only.tar.gz\" | .sha256 = \"$(sha "$f")\" | .size = $(wc -c <"$f" | tr -d ' ')"
fetch_bad "--fetch: an arm64-only 'universal' binary for an Intel Mac is refused" 1 x86_64-apple-darwin
says_text "  ... 'no x86_64 slice'" "$tmp/err" "has no x86_64 slice"
bad_pin aarch64-apple-darwin ".url = \"file://$f\" | .asset = \"arm64only.tar.gz\" | .sha256 = \"$(sha "$f")\" | .size = $(wc -c <"$f" | tr -d ' ')"
rm -rf "$out/arm"
exits "--fetch: the same arm64-only binary for Apple silicon is taken" 0 env PILL_CUA_MANIFEST="$tmp/bad-pin.json" PILL_CUA_CACHE_DIR="$tmp/cache-bad" "$BASH" "$script" --fetch --target aarch64-apple-darwin --out-dir "$out/arm"

# ---------------------------------------------------------------- Sigstore
mkdir -p "$tmp/bin"
cat >"$tmp/bin/cosign-ok" <<STUB
#!/bin/sh
echo "\$*" >>"$tmp/cosign.log"
exit 0
STUB
cat >"$tmp/bin/cosign-bad" <<'STUB'
#!/bin/sh
echo "error: none of the expected identities matched" >&2
exit 1
STUB
chmod +x "$tmp/bin/"*
exits "--fetch --verify-sigstore with no cosign" 1 run --fetch --target x86_64-unknown-linux-gnu --out "$out/s1" --verify-sigstore
says_text "  ... says cosign is needed" "$tmp/err" "cosign is needed"
[ ! -e "$out/s1" ] && ok "  ... nothing staged" || bad "  ... staged without its signature checked"
exits "--fetch with no cosign (auto): the SHA-256 pin is the gate" 0 run --fetch --target x86_64-unknown-linux-gnu --out "$out/s2"
says_text "  ... and warns loudly that provenance is not verified" "$tmp/err" "WARNING: cosign is not installed: cua-driver-rs-0.2.0-linux-x86_64-binary.tar.gz's Sigstore provenance is NOT verified"
exits "--fetch --verify-sigstore with a bundle that verifies" 0 env COSIGN="$tmp/bin/cosign-ok" PILL_CUA_MANIFEST="$pin" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --fetch --target x86_64-unknown-linux-gnu --out "$out/s3" --verify-sigstore
says_text "  ... cosign is asked for the tag's workflow identity" "$tmp/cosign.log" "--certificate-identity https://github.com/trycua/cua/.github/workflows/cd-rust-cua-driver.yml@refs/tags/cua-driver-rs-v0.2.0"
says_text "  ... from GitHub's OIDC issuer" "$tmp/cosign.log" "--certificate-oidc-issuer https://token.actions.githubusercontent.com"
exits "--fetch --verify-sigstore with a bundle that does not verify" 1 env COSIGN="$tmp/bin/cosign-bad" PILL_CUA_MANIFEST="$pin" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --fetch --target x86_64-unknown-linux-gnu --out "$out/s4" --verify-sigstore
[ ! -e "$out/s4" ] && ok "  ... nothing staged" || bad "  ... staged with a bad signature"
exits "--fetch (auto) with a bundle that does not verify: a warning" 0 env COSIGN="$tmp/bin/cosign-bad" PILL_CUA_MANIFEST="$pin" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --fetch --target x86_64-unknown-linux-gnu --out "$out/s5"
says_text "  ... says so" "$tmp/err" "warning:"
bad_pin x86_64-unknown-linux-gnu ".sigstore_sha256 = (\"0\" * 64)"
exits "--fetch (auto) with a bundle that is not the pinned one: a warning" 0 env COSIGN="$tmp/bin/cosign-ok" PILL_CUA_MANIFEST="$tmp/bad-pin.json" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --fetch --target x86_64-unknown-linux-gnu --out "$out/s5b"
says_text "  ... says provenance is not verified" "$tmp/err" "provenance is NOT verified"
exits "--fetch --verify-sigstore with a bundle that is not the pinned one" 1 env COSIGN="$tmp/bin/cosign-ok" PILL_CUA_MANIFEST="$tmp/bad-pin.json" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --fetch --target x86_64-unknown-linux-gnu --out "$out/s6" --verify-sigstore
bad_pin x86_64-unknown-linux-gnu 'del(.sigstore_url, .sigstore_asset, .sigstore_sha256)'
exits "--fetch --verify-sigstore with no bundle pinned" 1 env COSIGN="$tmp/bin/cosign-ok" PILL_CUA_MANIFEST="$tmp/bad-pin.json" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --fetch --target x86_64-unknown-linux-gnu --out "$out/s7" --verify-sigstore
exits "--update --require-sigstore with no cosign" 1 run --update --tag 0.1.0 --require-sigstore
is "  ... the pin is unchanged" "$(jq -r .version "$pin")" "0.2.0"
: >"$tmp/cosign.log"
exits "--update --require-sigstore verifies every asset" 0 env COSIGN="$tmp/bin/cosign-ok" PILL_CUA_MANIFEST="$pin" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --update --tag 0.1.0 --require-sigstore
is "  ... cosign ran once per target" "$(grep -c verify-blob "$tmp/cosign.log")" "7"

# ------------------------------------------ the 0.81.1 layout (slim assets)
# Each target pins its smallest asset that holds its programs alone: thin
# macOS programs, the Linux and Windows -cli archives (Windows' in a folder);
# never the macOS -cli app, nor the full archives.
pin2="$tmp/pindir/pin-slim.json"
run2() { PILL_CUA_MANIFEST="$pin2" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" "$@"; }
exits "--update --tag 0.4.0 (the 0.81.1 layout)" 0 run2 --update --tag 0.4.0
is "  ... every target's asset" "$(jq -r '[.targets | to_entries[] | .key + "=" + (.value.asset | ltrimstr("cua-driver-rs-0.4.0-"))] | join(" ")' "$pin2")" \
  "aarch64-apple-darwin=darwin-arm64-binary.tar.gz x86_64-apple-darwin=darwin-x86_64-binary.tar.gz universal-apple-darwin=darwin-universal-binary.tar.gz aarch64-unknown-linux-gnu=linux-arm64-cli.tar.gz x86_64-unknown-linux-gnu=linux-x86_64-cli.tar.gz aarch64-pc-windows-msvc=windows-arm64-cli.zip x86_64-pc-windows-msvc=windows-x86_64-cli.zip"
is "  ... Linux's programs at the archive's top" "$(jq -r '.targets["aarch64-unknown-linux-gnu"] | .archive_member + " " + .companions[0].name + "=" + .companions[0].archive_member + " " + .format' "$pin2")" \
  "cua-driver cua-cursor-theme=cua-cursor-theme tar.gz"
is "  ... Windows' in the -cli zip's folder" "$(jq -r '.targets["x86_64-pc-windows-msvc"] | .archive_member + " " + .companions[0].name + "=" + .companions[0].archive_member + " " + .format' "$pin2")" \
  "cua-driver-rs-0.4.0-windows-x86_64-cli/cua-driver.exe cua-cursor-theme.exe=cua-driver-rs-0.4.0-windows-x86_64-cli/cua-cursor-theme.exe zip"
is "  ... (arm64's too)" "$(jq -r '.targets["aarch64-pc-windows-msvc"].archive_member' "$pin2")" "cua-driver-rs-0.4.0-windows-arm64-cli/cua-driver.exe"
a="$fx/dl/cua-driver-rs-v0.4.0/cua-driver-rs-0.4.0-windows-x86_64-cli.zip"
is "  ... the -cli zip's SHA-256, size and bundle" "$(jq -r '.targets["x86_64-pc-windows-msvc"] | [.sha256, .size, .sigstore_sha256] | map(tostring) | join(" ")' "$pin2")" \
  "$(sha "$a") $(wc -c <"$a" | tr -d ' ') $(sha "$a.sigstore.json")"
: >"$tmp/cosign.log"
exits "--update --tag 0.4.0 --require-sigstore --force: every asset verified and opened" 0 env COSIGN="$tmp/bin/cosign-ok" PILL_CUA_MANIFEST="$pin2" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --update --tag 0.4.0 --require-sigstore --force
is "  ... cosign ran once per target" "$(grep -c verify-blob "$tmp/cosign.log")" "7"
says_text "  ... on the thin arm64 asset" "$tmp/cosign.log" "cua-driver-rs-0.4.0-darwin-arm64-binary.tar.gz"

out2="$tmp/staged-slim"
exits "--fetch aarch64-apple-darwin: the thin arm64 program" 0 run2 --fetch --target aarch64-apple-darwin --out-dir "$out2/arm"
is "  ... cua-driver and cua-cursor-theme, nothing else" "$(cd "$out2/arm" && ls | tr '\n' ' ')" "cua-cursor-theme cua-driver "
is "  ... a thin Mach-O" "$(od -An -tx1 -N8 "$out2/arm/cua-driver" | tr -d ' \n')" "cffaedfe0c000001"
is "  ... 0.4.0's" "$(tail -n 1 "$out2/arm/cua-driver")" "cua-driver 0.4.0 for macos arm64"
exits "--fetch x86_64-apple-darwin: the thin x86_64 program" 0 run2 --fetch --target x86_64-apple-darwin --tauri-sidecar-dir "$out2/x86"
is "  ... named for Tauri" "$(cd "$out2/x86" && ls | tr '\n' ' ')" "cua-cursor-theme-x86_64-apple-darwin cua-driver-x86_64-apple-darwin "
is "  ... a thin x86_64 Mach-O" "$(tail -n 1 "$out2/x86/cua-driver-x86_64-apple-darwin")" "cua-driver 0.4.0 for macos x86_64"
exits "--fetch universal-apple-darwin: the universal program" 0 run2 --fetch --target universal-apple-darwin --out "$out2/uni/cua-driver"
is "  ... both slices" "$(tail -n 1 "$out2/uni/cua-driver")" "cua-driver 0.4.0 for macos universal"
exits "--fetch x86_64-unknown-linux-gnu from the -cli archive" 0 run2 --fetch --target x86_64-unknown-linux-gnu --out-dir "$out2/linux"
is "  ... its two programs alone (no wayland-helper, no LICENSE)" "$(cd "$out2/linux" && ls | tr '\n' ' ')" "cua-cursor-theme cua-driver "
is "  ... the -cli one" "$(tail -n 1 "$out2/linux/cua-driver")" "cua-driver 0.4.0 x86_64 cli for linux"
exits "--fetch aarch64-unknown-linux-gnu from the -cli archive" 0 run2 --fetch --target aarch64-unknown-linux-gnu --out "$out2/linux-arm/cua-driver"
is "  ... the -cli one" "$(tail -n 1 "$out2/linux-arm/cua-driver")" "cua-driver 0.4.0 arm64 cli for linux"
for w in x86_64 aarch64; do
  exits "--fetch $w-pc-windows-msvc from the -cli zip's folder" 0 run2 --fetch --target "$w-pc-windows-msvc" --out-dir "$out2/win-$w" --tauri-sidecar-dir "$out2/win-$w-sc"
  is "  ... flat in the bin dir" "$(cd "$out2/win-$w" && ls | tr '\n' ' ')" "cua-cursor-theme.exe cua-driver.exe "
  is "  ... and as sidecars" "$(cd "$out2/win-$w-sc" && ls | tr '\n' ' ')" "cua-cursor-theme-$w-pc-windows-msvc.exe cua-driver-$w-pc-windows-msvc.exe "
done
is "  ... the -cli one" "$(tail -n 1 "$out2/win-aarch64/cua-driver.exe")" "cua-driver 0.4.0 arm64 cli for windows"
is "  ... the theme beside it" "$(tail -n 1 "$out2/win-x86_64/cua-cursor-theme.exe")" "cua-cursor-theme for windows"
# A thin arm64 program pinned for an Intel Mac is refused.
jq --arg u "$(jq -c '.targets["aarch64-apple-darwin"]' "$pin2")" '.targets["x86_64-apple-darwin"] = ($u | fromjson)' "$pin2" >"$tmp/bad-pin.json"
fetch_bad "--fetch: the thin arm64 program for an Intel Mac is refused" 1 x86_64-apple-darwin
says_text "  ... 'no x86_64 slice'" "$tmp/err" "has no x86_64 slice"
# Members that name a path outside the archive's own are refused, before
# anything is read from it.
for m in "../cua-driver" "/cua-driver" "C:cua-driver" 'x\cua-driver' "-cua-driver" "a/../../cua-driver"; do
  jq --arg m "$m" '.targets["x86_64-unknown-linux-gnu"].archive_member = $m' "$pin2" >"$tmp/bad-pin.json"
  fetch_bad "--fetch: archive_member '$m' is refused" 1 x86_64-unknown-linux-gnu
  says_text "  ... 'unsafe archive member name'" "$tmp/err" "unsafe archive member name"
done
jq '.targets["x86_64-pc-windows-msvc"].companions[0].archive_member = "../cua-cursor-theme.exe"' "$pin2" >"$tmp/bad-pin.json"
fetch_bad "--fetch: a companion's unsafe archive_member is refused" 1 x86_64-pc-windows-msvc
says_text "  ... 'unsafe archive member name'" "$tmp/err" "unsafe archive member name"
# The -cli zip pinned as if flat: its programs are in a folder, so none is found.
jq '.targets["x86_64-pc-windows-msvc"].archive_member = "cua-driver.exe"' "$pin2" >"$tmp/bad-pin.json"
fetch_bad "--fetch: a -cli zip pinned without its folder is refused" 1 x86_64-pc-windows-msvc
says_text "  ... '0 entries'" "$tmp/err" "holds 0 entries named cua-driver.exe"

# 0.4.1: an asset missing falls back to the older one for that target alone.
pin3="$tmp/pindir/pin-fallback.json"
exits "--update --tag 0.4.1 (some slim assets missing)" 0 env PILL_CUA_MANIFEST="$pin3" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --update --tag 0.4.1
is "  ... each falls back alone" "$(jq -r '[.targets["x86_64-apple-darwin", "aarch64-apple-darwin", "aarch64-unknown-linux-gnu", "x86_64-unknown-linux-gnu"].asset | ltrimstr("cua-driver-rs-0.4.1-")] | join(" ")' "$pin3")" \
  "darwin-universal-binary.tar.gz darwin-arm64-binary.tar.gz linux-arm64-binary.tar.gz linux-x86_64-cli.tar.gz"
says_text "  ... saying which" "$tmp/err" "x86_64-apple-darwin: cua-driver-rs-v0.4.1 has no cua-driver-rs-0.4.1-darwin-x86_64-binary.tar.gz; pinning cua-driver-rs-0.4.1-darwin-universal-binary.tar.gz"
# Its x64 -cli zip lays its programs out flat, not in its folder: an --update
# that opens the assets refuses it, and the pin is left as it was.
before="$(sha "$pin3")"
exits "--update --require-sigstore refuses an asset without the files the pin would name" 1 env COSIGN="$tmp/bin/cosign-ok" PILL_CUA_MANIFEST="$pin3" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --update --tag 0.4.1 --require-sigstore --force
says_text "  ... and says which" "$tmp/err" "holds 0 entries named cua-driver-rs-0.4.1-windows-x86_64-cli/cua-driver.exe"
is "  ... the pin is unchanged" "$(sha "$pin3")" "$before"

# ------------------------- the 0.87.0 layout (cua-driver alone in each asset)
pin4="$tmp/pindir/pin-alone.json"
run4() { PILL_CUA_MANIFEST="$pin4" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" "$@"; }
exits "--update --tag 0.90.0 (no cua-cursor-theme since 0.87.0)" 0 run4 --update --tag 0.90.0
is "  ... no target pins a companion" "$(jq -c '[.targets[].companions] | unique' "$pin4")" "[[]]"
exits "  ... nor with every asset verified and opened" 0 env COSIGN="$tmp/bin/cosign-ok" PILL_CUA_MANIFEST="$pin4" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --update --tag 0.90.0 --require-sigstore --force
is "  ... all seven targets" "$(jq '.targets | length' "$pin4") $(jq -c '[.targets[].companions] | unique' "$pin4")" "7 [[]]"
for t in x86_64-unknown-linux-gnu aarch64-apple-darwin; do
  exits "--fetch $t: cua-driver" 0 run4 --fetch --target "$t" --out-dir "$tmp/staged-alone/$t"
  is "  ... alone" "$(cd "$tmp/staged-alone/$t" && ls | tr '\n' ' ')" "cua-driver "
done
exits "--fetch x86_64-pc-windows-msvc: cua-driver.exe" 0 run4 --fetch --target x86_64-pc-windows-msvc --out-dir "$tmp/staged-alone/win"
is "  ... alone" "$(cd "$tmp/staged-alone/win" && ls | tr '\n' ' ')" "cua-driver.exe "
before="$(sha "$pin4")"
exits "--update refuses a later release that has cua-cursor-theme again" 1 env COSIGN="$tmp/bin/cosign-ok" PILL_CUA_MANIFEST="$pin4" PILL_CUA_CACHE_DIR="$tmp/cache" "$BASH" "$script" --update --tag 0.90.1 --require-sigstore
says_text "  ... and says so" "$tmp/err" "holds cua-cursor-theme, which no release since 0.87.0 has"
is "  ... the pin is unchanged" "$(sha "$pin4")" "$before"

# ------------------------------------------------------------------- usage
exits "no mode" 64 "$BASH" "$script"
exits "two modes" 64 "$BASH" "$script" --check --update
exits "--fetch with no target" 64 "$BASH" "$script" --fetch --out "$out/u"
exits "--fetch with nowhere to put it" 64 "$BASH" "$script" --fetch --target x86_64-unknown-linux-gnu
exits "an unknown flag" 64 "$BASH" "$script" --check --frobnicate
exits "--help" 0 "$BASH" "$script" --help

# The committed pin itself: well-formed, every target, every sum 64 hex,
# https only, and the asset names its own version.
real="$here/../packaging/cua-driver.json"
if [ -f "$real" ]; then
  if jq -e --arg p cua-driver-rs-v '
      .repo == "trycua/cua" and .license == "MIT" and .tag == ($p + .version)
      and (.targets | keys) == ["aarch64-apple-darwin","aarch64-pc-windows-msvc","aarch64-unknown-linux-gnu","universal-apple-darwin","x86_64-apple-darwin","x86_64-pc-windows-msvc","x86_64-unknown-linux-gnu"]
      and ([.targets[] | (.sha256 | test("^[0-9a-f]{64}$")) and (.url | startswith("https://github.com/trycua/cua/releases/download/"))
            and (.asset | contains("-" + $v + "-")) and (.size > 0) and (.sigstore_sha256 | test("^[0-9a-f]{64}$"))] | all)' \
      --arg v "$(jq -r .version "$real")" "$real" >/dev/null; then
    ok "pill/packaging/cua-driver.json: every target pinned, https, 64-hex SHA-256s"
  else
    bad "pill/packaging/cua-driver.json is not a well-formed pin"
  fi
fi

echo "sync-cua-driver: $passed passed, $failed failed"
[ "$failed" = 0 ]
