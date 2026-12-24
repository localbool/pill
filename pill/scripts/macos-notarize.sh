#!/usr/bin/env bash
# Notarizes PillNode.app with Apple and staples the ticket to it, so
# Gatekeeper (`spctl -a -vvv`) accepts it offline and macOS keeps treating
# each update as the same, trusted app. Opt-in: with no notary credentials
# it says so and leaves the app as signed (a dev or ad hoc build is never
# broken by it). Run after macos-sign.sh --node-app, before the app is packed
# (package.sh): the ticket is part of the bundle the tarball carries.
#
#   pill/scripts/macos-notarize.sh <PillNode.app>
#
# Credentials, the first found:
#   PILL_MACOS_NOTARY_PROFILE   a `xcrun notarytool store-credentials` profile
#                               (in PILL_MACOS_SIGN_KEYCHAIN when set)
#   APPLE_API_KEY               an App Store Connect API key (.p8) path, with
#                               APPLE_API_KEY_ID and APPLE_API_ISSUER
#
# A stapled app is no longer the same bytes on every rebuild (its ticket is
# Apple's); an ad hoc signed app is never sent (Apple notarizes only a
# Developer ID signature with the hardened runtime and a secure timestamp).
set -euo pipefail

[ "$#" -eq 1 ] || { echo "usage: macos-notarize.sh <PillNode.app>" >&2; exit 2; }
app="$1"
[ -d "$app/Contents" ] || { echo "macos-notarize.sh: $app is not an app bundle" >&2; exit 1; }

creds=()
if [ -n "${PILL_MACOS_NOTARY_PROFILE:-}" ]; then
  creds=(--keychain-profile "$PILL_MACOS_NOTARY_PROFILE")
  [ -z "${PILL_MACOS_SIGN_KEYCHAIN:-}" ] || creds+=(--keychain "$PILL_MACOS_SIGN_KEYCHAIN")
elif [ -n "${APPLE_API_KEY:-}" ]; then
  [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER:-}" ] || { echo "macos-notarize.sh: APPLE_API_KEY needs APPLE_API_KEY_ID and APPLE_API_ISSUER" >&2; exit 2; }
  [ -f "$APPLE_API_KEY" ] || { echo "macos-notarize.sh: no API key at APPLE_API_KEY" >&2; exit 2; }
  creds=(--key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")
else
  echo "macos-notarize.sh: no notary credentials (PILL_MACOS_NOTARY_PROFILE or APPLE_API_KEY): $app is left signed, not notarized"
  exit 0
fi

signature="$(codesign -dvv "$app" 2>&1 || true)"
if grep -q '^Signature=adhoc' <<<"$signature" || ! grep -q '^Authority=Developer ID Application' <<<"$signature"; then
  echo "macos-notarize.sh: $app is not signed with a Developer ID (PILL_MACOS_SIGN_IDENTITY): Apple notarizes no other; not sent" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
zip="$work/$(basename "$app" .app).zip"
# ditto, not zip: it keeps the bundle's links and its signature's resource
# forks as notarytool expects; no AppleDouble files beside them.
COPYFILE_DISABLE=1 ditto -c -k --keepParent "$app" "$zip"
echo "macos-notarize.sh: sending $(basename "$app") to Apple's notary service"
xcrun notarytool submit "$zip" "${creds[@]}" --wait --timeout 30m
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl -a -vvv -t exec "$app"
codesign --verify --strict --deep "$app" || { echo "macos-notarize.sh: $app does not verify after stapling" >&2; exit 1; }
echo "notarized and stapled $app"
