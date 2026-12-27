#!/usr/bin/env bash
# Tests of pill/scripts/build-windows-desktop.sh, offline, with stand-ins for
# the Tauri CLI (which writes the bundle's kind into the Pill.exe it packs
# unless told not to, as the real one does) and 7z: an installer passes only
# holding every file as it was built and nothing else, all that is wrong is
# said at once, and nothing is left to publish otherwise.
#
#   bash pill/scripts/tests/build-windows-desktop.sh
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
pill="$(cd "$here/.." && pwd)"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-windows-desktop-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
holds() { local name="$1"; shift; if "$@"; then ok "$name"; else bad "$name"; fi; }
says() { if grep -qF -- "$2" "$tmp/out"; then ok "$1"; else bad "$1: '$2' not in: $(cat "$tmp/out")"; fi; }
pe() { python3 -I "$here/tests/fake-pe.py" "$@"; }

# A repository of its own: the script writes into desktop/.
repo="$tmp/repo"
target=x86_64-pc-windows-msvc
mkdir -p "$repo/pill/scripts" "$repo/pill/desktop" "$repo/pill/packaging" "$tmp/bin/cua" "$tmp/bin/lib" "$tmp/app/assets" "$tmp/tools"
cp "$here/build-windows-desktop.sh" "$here/check-windows-crt.py" "$repo/pill/scripts/"
cp "$pill/desktop/tauri.windows.conf.json" "$repo/pill/desktop/"
for f in LICENSE NOTICE THIRD_PARTY_NOTICES.md pill/packaging/cua-driver.LICENSE pill/packaging/cua-driver.THIRD_PARTY_NOTICES.md; do
  echo "text of $f" >"$repo/$f"
done
for plugin in sendblue linq photon whatsapp telegram; do
  mkdir -p "$repo/pill/plugins/$plugin/tests"
  echo "{\"id\":\"$plugin\"}" >"$repo/pill/plugins/$plugin/pill-plugin.json"
  echo test >"$repo/pill/plugins/$plugin/tests/t"
done
echo '<html>' >"$tmp/app/index.html"; echo js >"$tmp/app/assets/a.js"
while IFS= read -r name; do
  name="${name#binaries/}"
  to="$tmp/bin/$name.exe"
  [ "$name" != cua-driver ] || to="$tmp/bin/cua/cua-driver.exe"
  pe "$to" KERNEL32.dll; echo "$name" >>"$to"
done < <(jq -r '.bundle.externalBin[]' "$repo/pill/desktop/tauri.windows.conf.json")
for f in krun.dll libkrunfw.dll; do pe "$tmp/bin/$f" KERNEL32.dll; echo "$f" >>"$tmp/bin/$f"; done
for f in lib/LICENSE-libkrun lib/NOTICE-libkrun LICENSES-pill-vm-net.txt; do echo "text of $f" >"$tmp/bin/$f"; done

# cargo: `cargo tauri build ...` in desktop/. $CHANGE is run in the folder the
# installer is unpacked to, with what a bad bundler would do.
cat >"$tmp/tools/cargo" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >"$FAKE/args"
rel=target/x86_64-pc-windows-msvc/release
rm -rf "$FAKE/held"; mkdir -p "$rel/bundle/nsis" "$FAKE/held/\$PLUGINSDIR"
python3 -I "$FAKE_PE" "$rel/Pill.exe" KERNEL32.dll
printf '__TAURI_BUNDLE_TYPE_VAR_UNK' >>"$rel/Pill.exe"
case " $* " in
  *" --no-binary-patching "*) cp "$rel/Pill.exe" "$FAKE/held/Pill.exe" ;;
  *) sed 's/__TAURI_BUNDLE_TYPE_VAR_UNK/__TAURI_BUNDLE_TYPE_VAR_NSS/' "$rel/Pill.exe" >"$FAKE/held/Pill.exe" ;;
esac
for f in binaries/*; do n="${f##*/}"; cp "$f" "$FAKE/held/${n%-x86_64-pc-windows-msvc.exe}.exe"; done
while IFS=$'\t' read -r from to; do
  mkdir -p "$FAKE/held/$(dirname "$to/x")"
  case "$from" in
    */) cp -R "$from." "$FAKE/held/$to" ;;
    *) rmdir "$FAKE/held/$to"; cp "$from" "$FAKE/held/$to" ;;
  esac
done < <(jq -r '.bundle.resources | to_entries[] | "\(.key)\t\(.value)"' tauri.windows.conf.json)
python3 -I "$FAKE_PE" "$FAKE/held/uninstall.exe" KERNEL32.dll
python3 -I "$FAKE_PE" "$FAKE/held/\$PLUGINSDIR/System.dll" KERNEL32.dll
(cd "$FAKE/held" && eval "${CHANGE:-:}")
python3 -I "$FAKE_PE" "$rel/bundle/nsis/Pill_1.2.3_x64-setup.exe" KERNEL32.dll
SH
cat >"$tmp/tools/7z" <<'SH'
#!/usr/bin/env bash
for a in "$@"; do case "$a" in -o*) mkdir -p "${a#-o}" && cp -R "$FAKE/held/." "${a#-o}" ;; esac; done
SH
for t in makensis cargo-tauri cargo-xwin; do printf '#!/bin/sh\nexit 1\n' >"$tmp/tools/$t"; done
chmod +x "$tmp/tools/"*

build() { # name exit-code change
  local got=0
  rm -rf "$tmp/dist"
  FAKE="$tmp" FAKE_PE="$here/tests/fake-pe.py" CHANGE="${3:-}" PATH="$tmp/tools:$PATH" \
    env -u PILL_DESKTOP_RELEASES_BASE -u PILL_READOBJ \
    bash "$repo/pill/scripts/build-windows-desktop.sh" 1.2.3 "$tmp/bin" "$tmp/app" "$tmp/dist" >"$tmp/out" 2>&1 || got=$?
  if [ "$got" = "$2" ]; then ok "$1"; else bad "$1: exit $got, not $2: $(cat "$tmp/out")"; fi
  [ "$2" = 0 ] || holds "  ... nothing to publish" test ! -e "$tmp/dist/pill-desktop-v1.2.3-windows-x86_64.exe"
}

build "an installer holding what was built" 0
holds "  ... under a release's name" test -s "$tmp/dist/pill-desktop-v1.2.3-windows-x86_64.exe"
holds "  ... Tauri told to leave Pill.exe as built" grep -q -- '--no-binary-patching .*-- --locked$' "$tmp/args"
says "  ... its notices named" "notices/LICENSE notices/LICENSE-cua-driver notices/LICENSE-libkrun notices/LICENSES-pill-vm-net.txt notices/NOTICE notices/NOTICE-libkrun notices/THIRD_PARTY_NOTICES-cua-driver.md notices/THIRD_PARTY_NOTICES.md"
holds "  ... no plugin's tests in it" test ! -e "$tmp/held/plugins/linq/tests"
build "a Pill.exe Tauri wrote into" 1 'printf x >>Pill.exe'
says "  ... said" "holds another Pill.exe than the one built"
build "another program, a missing notice and a file of its own" 1 'printf x >>pill-node.exe; rm notices/NOTICE-libkrun; echo x >extra.txt; echo x >app/more.js'
says "  ... the program" "holds another pill-node.exe than the one built"
says "  ... the notice" "holds no notices/NOTICE-libkrun"
says "  ... the file" "holds extra.txt, which nothing here put in it"
says "  ... the one deeper in" "holds app/more.js, which nothing here put in it"
says "  ... all counted" "4 wrong in it"
build "a program that needs the C runtime's DLLs" 1 'python3 -I "$FAKE_PE" "\$PLUGINSDIR/bad.dll" VCRUNTIME140.dll'
says "  ... said" "needs the C runtime's DLLs (VCRUNTIME140.dll)"
mv "$tmp/bin/pill-vm-krun.exe" "$tmp/kept"
build "a program that was not built" 1
says "  ... named" "pill-vm-krun.exe is not built"
mv "$tmp/kept" "$tmp/bin/pill-vm-krun.exe"
sed -i.bak 's/ --no-binary-patching//' "$repo/pill/scripts/build-windows-desktop.sh"
build "without the flag, Tauri's own patch is caught" 1
says "  ... said" "holds another Pill.exe than the one built"

echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
