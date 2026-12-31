#!/usr/bin/env bash
# Checks that a macOS tarball signed with a Developer ID is signed with it
# throughout: every program and library, outside PillNode.app (pill, pill-hub,
# cua/cua-driver, the Isolated VM's pill-vm-net, pill-vm-darwin, pill-vm-krun
# and lib/libkrun.1.dylib, and any added since) and inside it (its own copies
# of those, and any helper added since), as PillNode.app itself is.
#
#   pill/scripts/check-macos-signatures.sh <pill-v…-macos-….tar.gz>...
#
# Read back from the packed tarball with codesign, never taken from having
# signed it. PillNode.app must verify and not be ad hoc; then each Mach-O file,
# the app's own too, in every arch a universal one holds, must verify, be
# signed by the same authority and team, have the hardened runtime, and a
# secure timestamp when PillNode.app has one. pill-vm-krun and pill-vm-darwin
# must also hold their own entitlements, without which macOS starts them no VM,
# and pill-dictation-worker the one that lets it load sherpa-onnx's library,
# which no other file may hold: with it a program loads anyone's.
# Every file that fails is named; one is enough to fail the check.
#
# build-release.sh runs it on what it packs with a Developer ID. A stable
# release is ad hoc until sign-macos-tarballs.sh signs it, which has its own
# audit. Needs macOS (codesign, lipo) and python3. Runs under /bin/bash 3.2.
set -euo pipefail

[ "$#" -ge 1 ] || { echo "usage: check-macos-signatures.sh <macos tarball>..." >&2; exit 2; }
for tool in codesign lipo python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "check-macos-signatures.sh: $tool is needed" >&2; exit 2; }
done
export COPYFILE_DISABLE=1

work="$(mktemp -d "${TMPDIR:-/tmp}/check-macos-signatures.XXXXXX")"
trap 'rm -rf "$work"' EXIT
failed=0
bad() { echo "check-macos-signatures.sh: $top: $*" >&2; failed=1; }

# Every Mach-O file, PillNode.app's too, one a line, by their first bytes
# (cafebabe is a Java class's too: there the next four are its version).
code_in() { # folder
  python3 -I - "$1" <<'PY'
import os, sys
root = sys.argv[1]
thin = {"cffaedfe", "cefaedfe", "feedfacf", "feedface", "bebafeca", "bfbafeca"}
def macho(path):
    with open(path, "rb") as f:
        head = f.read(8)
    if head[:4].hex() in ("cafebabe", "cafebabf"):
        return len(head) == 8 and 1 <= int.from_bytes(head[4:], "big") <= 32
    return head[:4].hex() in thin
def stop(err):
    raise err
found = []
for folder, _, names in os.walk(root, onerror=stop):
    for name in names:
        path = os.path.join(folder, name)
        if not os.path.islink(path) and macho(path):
            found.append(os.path.relpath(path, root))
print("\n".join(sorted(found)))
PY
}

# Who signed it: codesign's first Authority (the certificate) and the team.
signer() { sed -n -e '/^Authority=/{p;q;}' <<<"$1"; sed -n 's/^TeamIdentifier=/team /p' <<<"$1"; }

any_library=com.apple.security.cs.disable-library-validation
check_signature() { # name entitlement codesign's-arguments...
  local name="$1" ent="$2" info ents
  shift 2
  info="$(codesign -dvv "$@" 2>&1)" || { bad "$name's signature cannot be read"; return 0; }
  if grep -q '^Signature=adhoc' <<<"$info"; then bad "$name is ad hoc signed, and PillNode.app is not"; return 0; fi
  [ "$(signer "$info")" = "$want" ] || bad "$name is not signed as PillNode.app is ($(signer "$info" | tr '\n' ' ')and not $(tr '\n' ' ' <<<"$want"))"
  grep -Eq '^CodeDirectory .*flags=0x[0-9a-fA-F]+\([^)]*runtime[^)]*\)' <<<"$info" || bad "$name has no hardened runtime"
  [ "$stamped" = 0 ] || grep -q '^Timestamp=' <<<"$info" || bad "$name has no secure timestamp, and PillNode.app has one"
  ents="$(codesign -d --entitlements - --xml "$@" 2>/dev/null)" || { bad "$name's entitlements cannot be read"; return 0; }
  [ -z "$ent" ] || grep -qF "<key>$ent</key>" <<<"$ents" || bad "$name is missing the entitlement $ent"
  if [ "$ent" != "$any_library" ] && grep -qF "$any_library" <<<"$ents"; then bad "$name holds the entitlement $any_library, which is pill-dictation-worker's alone"; fi
}

check_tarball() { # tarball
  local dir root app info rel ent archs slice n=0 inside=0
  top="$(basename "$1" .tar.gz)"
  dir="$(mktemp -d "$work/tarball.XXXXXX")"
  tar -xzf "$1" -C "$dir" || { bad "not a readable tarball"; return 0; }
  root="$dir/$top" app="$dir/$top/PillNode.app"
  [ -d "$app/Contents" ] || { bad "has no PillNode.app"; return 0; }
  codesign --verify --strict --deep "$app" || { bad "PillNode.app does not verify"; return 0; }
  info="$(codesign -dvv "$app" 2>&1)" || { bad "PillNode.app's signature cannot be read"; return 0; }
  if grep -q '^Signature=adhoc' <<<"$info" || ! grep -q '^Authority=' <<<"$info"; then bad "PillNode.app is not signed with a Developer ID"; return 0; fi
  want="$(signer "$info")" stamped=0
  ! grep -q '^Timestamp=' <<<"$info" || stamped=1
  code_in "$root" >"$dir/code"
  # fd 3, so no program in the loop reads the list for its own input.
  while IFS= read -r rel <&3; do
    [ -n "$rel" ] || continue
    case "$rel" in PillNode.app/*) inside=$((inside + 1)) ;; *) n=$((n + 1)) ;; esac
    case "/$rel" in
      */pill-vm-krun) ent=com.apple.security.hypervisor ;;
      */pill-vm-darwin) ent=com.apple.security.virtualization ;;
      */pill-dictation-worker) ent="$any_library" ;;
      *) ent="" ;;
    esac
    codesign --verify --strict "$root/$rel" || { bad "$rel does not verify"; continue; }
    archs="$(lipo -archs "$root/$rel")" && [ -n "${archs// /}" ] || { bad "$rel's archs cannot be read"; continue; }
    # codesign shows one arch's signature, this Mac's, unless told which.
    case "${archs% }" in
      *" "*) for slice in $archs; do check_signature "$rel ($slice)" "$ent" -a "$slice" "$root/$rel"; done ;;
      *) check_signature "$rel" "$ent" "$root/$rel" ;;
    esac
  done 3<"$dir/code"
  [ "$n" -gt 0 ] || bad "holds no program outside PillNode.app"
  [ "$inside" -gt 0 ] || bad "holds no program in PillNode.app"
  [ "$failed" = 1 ] || echo "check-macos-signatures.sh: $top: $n programs and libraries outside PillNode.app and $inside in it, each signed as it is ($(tr '\n' ' ' <<<"$want" | sed 's/^Authority=//;s/ $//'))"
  rm -rf "$dir"
}

for tarball in "$@"; do
  [ -f "$tarball" ] || { echo "check-macos-signatures.sh: no tarball at $tarball" >&2; exit 1; }
  check_tarball "$tarball"
done
[ "$failed" = 0 ]
