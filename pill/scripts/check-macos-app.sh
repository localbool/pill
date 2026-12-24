#!/usr/bin/env bash
# Checks where a built Pill.app or PillNode.app keeps Cua Driver
# (pill/packaging/cua-driver.json), and that macOS will ask for Automation
# and the microphone in plain words:
#
#   Contents/Helpers/cua-driver, cua-cursor-theme      executable files
#   Contents/Resources/LICENSE-cua-driver,             its MIT licence and the
#     THIRD_PARTY_NOTICES-cua-driver.md                notices it carries
#   Contents/MacOS                                     neither program, and
#                                                      nothing but Mach-O code
#   Contents/Info.plist                                NSAppleEventsUsageDescription,
#                                                      NSMicrophoneUsageDescription
#
# Why not Contents/MacOS: AppKit and LaunchServices take a process's bundle
# from its executable's path, and cua-driver starts AppKit (its cursor
# overlay). From Contents/MacOS it would check in as Pill itself, and opening
# Pill (Dock, Finder, `open -a`) would activate that windowless process
# instead of the app. From Contents/Helpers it runs as an unnamed UI element.
# Without NSAppleEventsUsageDescription, macOS refuses the app's Apple Events
# outright, never asking (Automation, computer use's faster app actions).
# Without NSMicrophoneUsageDescription, WebKit gives the app's page no
# navigator.mediaDevices at all, so dictation cannot record.
#
# PillNode.app (its Info.plist names dev.pill.node; pill/packaging/macos-node)
# is also checked for what makes it the node's own app: its executable is
# Contents/MacOS/pill-node itself (no launcher in between), its name in macOS's
# questions and System Settings is "Pill Node", it has Pill's icon, it is a UI
# element (LSUIElement: no Dock icon), and
# its Info.plist says why it asks for each thing pill-node.entitlements lets
# it ask for (Automation, Calendars, Contacts, Reminders) and for the folders
# macOS guards: NODE_PURPOSES below. (The microphone's is checked for both
# apps, above.) As the responsible app it is asked on behalf of the node and
# every agent it starts, and macOS refuses a request with no purpose string
# outright.
#
#   pill/scripts/check-macos-app.sh <Pill.app | PillNode.app>
#
# Pure file checks: runs anywhere (the release workflow runs it on the
# unsigned and the signed app; tests/installers.sh and
# tests/macos-node-app.sh on stand-ins). Runs under macOS's /bin/bash 3.2.
set -euo pipefail

[ "$#" -eq 1 ] || { echo "usage: check-macos-app.sh <Pill.app | PillNode.app>" >&2; exit 2; }
app="$1"
[ -d "$app/Contents" ] || { echo "check-macos-app: $app is not an app bundle" >&2; exit 2; }
failed=0
fail() { echo "FAIL $*" >&2; failed=1; }
pass() { echo "ok   $*"; }

for f in cua-driver cua-cursor-theme; do
  p="$app/Contents/Helpers/$f"
  if [ -f "$p" ] && [ ! -L "$p" ] && [ -x "$p" ]; then pass "Contents/Helpers/$f is an executable file"; else fail "Contents/Helpers/$f is missing or not an executable file"; fi
  if [ -e "$app/Contents/MacOS/$f" ] || [ -L "$app/Contents/MacOS/$f" ]; then fail "Contents/MacOS/$f exists: it belongs in Contents/Helpers"; else pass "Contents/MacOS has no $f"; fi
done
for f in LICENSE-cua-driver THIRD_PARTY_NOTICES-cua-driver.md; do
  if [ -s "$app/Contents/Resources/$f" ]; then pass "Contents/Resources/$f"; else fail "Contents/Resources/$f is missing or empty"; fi
done
grep -q 'MIT License' "$app/Contents/Resources/LICENSE-cua-driver" 2>/dev/null \
  && pass "LICENSE-cua-driver is the MIT licence" || fail "LICENSE-cua-driver is not the MIT licence"

# Contents/MacOS holds code alone: a file there that is not a Mach-O
# program or library (a licence, a script) makes the bundle's signature
# fail. Read by its first four bytes: thin 32- and 64-bit, either byte
# order, and universal (fat) files.
macho() { # file
  local magic
  magic="$(od -An -tx1 -N4 "$1" 2>/dev/null | tr -d ' \n')"
  case "$magic" in cffaedfe | cefaedfe | feedfacf | feedface | cafebabe | cafebabf | bebafeca | bfbafeca) return 0 ;; *) return 1 ;; esac
}
stray=""
if [ -d "$app/Contents/MacOS" ]; then
  for f in "$app/Contents/MacOS"/* "$app/Contents/MacOS"/.[!.]*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    if [ -d "$f" ] || [ -L "$f" ] || ! macho "$f"; then stray="$stray $(basename "$f")"; fi
  done
fi
if [ -z "$stray" ]; then pass "Contents/MacOS holds Mach-O programs alone"; else fail "Contents/MacOS holds what is not a Mach-O program:$stray (licences go in Contents/Resources)"; fi

plist="$app/Contents/Info.plist"
# A key's own <string> (the XML form), whitespace between them allowed.
value_of() { { tr -d '\n\t' <"$plist"; } 2>/dev/null | sed -n "s:.*<key>$1</key> *<string>\([^<]*\)</string>.*:\1:p" | head -n 1; }
if [ -n "$(value_of NSAppleEventsUsageDescription)" ]; then
  pass "Info.plist says why it asks for Automation (NSAppleEventsUsageDescription)"
else
  fail "Info.plist has no NSAppleEventsUsageDescription: macOS refuses its Apple Events without asking"
fi
if [ -n "$(value_of NSMicrophoneUsageDescription)" ]; then
  pass "Info.plist says why it asks for the microphone (NSMicrophoneUsageDescription)"
else
  fail "Info.plist has no NSMicrophoneUsageDescription: macOS refuses it the microphone without asking"
fi

if [ "$(value_of CFBundleIdentifier)" = dev.pill.node ] || [ "$(basename "$app")" = PillNode.app ]; then
  [ "$(value_of CFBundleIdentifier)" = dev.pill.node ] && pass "PillNode.app is dev.pill.node" || fail "PillNode.app's CFBundleIdentifier is not dev.pill.node"
  [ "$(value_of CFBundleName)" = "Pill Node" ] && pass "PillNode.app's CFBundleName is Pill Node" || fail "PillNode.app's CFBundleName is not \"Pill Node\""
  # macOS shows an app's file name (PillNode) unless CFBundleDisplayName is that
  # very name and an InfoPlist.strings gives another in its place.
  [ "$(value_of CFBundleDisplayName)" = PillNode ] && pass "its CFBundleDisplayName is its file name, so macOS reads its localized one" || fail "PillNode.app's CFBundleDisplayName is not its file name, PillNode: macOS would show \"PillNode\", not \"Pill Node\""
  if grep -qx 'CFBundleDisplayName = "Pill Node";' "$app/Contents/Resources/en.lproj/InfoPlist.strings" 2>/dev/null; then pass "System Settings lists it as Pill Node"; else fail "Contents/Resources/en.lproj/InfoPlist.strings does not name it \"Pill Node\""; fi
  icon="$(value_of CFBundleIconFile)"
  if [ -n "$icon" ] && [ "$(head -c 4 "$app/Contents/Resources/${icon%.icns}.icns" 2>/dev/null)" = icns ]; then pass "its icon is Contents/Resources/${icon%.icns}.icns"; else fail "PillNode.app has no icon (CFBundleIconFile in Contents/Resources): macOS shows a generic one in its questions"; fi
  [ "$(value_of CFBundleExecutable)" = pill-node ] && pass "its executable is pill-node itself" || fail "PillNode.app's CFBundleExecutable is not pill-node"
  if { tr -d '\n\t ' <"$plist"; } 2>/dev/null | grep -q '<key>LSUIElement</key><true/>'; then pass "a UI element: no Dock icon"; else fail "PillNode.app is not LSUIElement"; fi
  p="$app/Contents/MacOS/pill-node"
  if [ -f "$p" ] && [ ! -L "$p" ] && [ -x "$p" ]; then pass "Contents/MacOS/pill-node is an executable file"; else fail "Contents/MacOS/pill-node is missing or not an executable file"; fi
  # Pill's own helpers an integration runs, found beside the node.
  for helper in pill-zoho-cliq pill-quickbooks; do
    p="$app/Contents/MacOS/$helper"
    if [ -f "$p" ] && [ ! -L "$p" ] && [ -x "$p" ]; then pass "Contents/MacOS/$helper is an executable file"; else fail "Contents/MacOS/$helper is missing or not an executable file"; fi
  done
  # The folders macOS guards (Desktop, Documents, Downloads, external and
  # network drives) are asked about by name, with the reason the app gives.
  # Calendars and Reminders are one entitlement (personal-information.calendars:
  # EventKit), each with its own question, and a full-access form since macOS 14.
  # The microphone's is every app's, checked above.
  NODE_PURPOSES="NSAppleEventsUsageDescription NSCalendarsUsageDescription NSCalendarsFullAccessUsageDescription NSContactsUsageDescription NSRemindersUsageDescription NSRemindersFullAccessUsageDescription NSDesktopFolderUsageDescription NSDocumentsFolderUsageDescription NSDownloadsFolderUsageDescription NSRemovableVolumesUsageDescription NSNetworkVolumesUsageDescription"
  for key in $NODE_PURPOSES; do
    if [ -n "$(value_of "$key")" ]; then pass "Info.plist says why it asks ($key)"; else fail "PillNode.app's Info.plist has no $key: macOS refuses that request without asking"; fi
  done
fi

if [ "$failed" = 0 ]; then echo "check-macos-app: ok"; else echo "check-macos-app: failed" >&2; fi
[ "$failed" = 0 ]
