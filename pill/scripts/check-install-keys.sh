#!/usr/bin/env bash
# Checks that the release keys baked into install.sh and install.ps1 are the
# pinned root's, from keys/root.json: the OpenSSH ones (`pill-release
# allowed-signers`, between BEGIN and END PILL RELEASE KEYS) and the WebAuthn
# ones (`pill-release webauthn-keys`, PILL WEBAUTHN KEYS; none until one is
# enrolled).
#
#   pill/scripts/check-install-keys.sh            check both scripts
#   pill/scripts/check-install-keys.sh --write    rewrite both blocks from the root (after a YubiKey enrollment or rotation)
#   pill/scripts/check-install-keys.sh <file>...  check these files instead
#
# pill-release is PILL_RELEASE_BIN, else pill/target/release/pill-release,
# else `cargo run -q -p pill-release`.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pill="$(cd "$here/.." && pwd)"

write=0
files=()
for arg in "$@"; do
  case "$arg" in
    --write) write=1 ;;
    *) files+=("$arg") ;;
  esac
done
[ "${#files[@]}" -gt 0 ] || files=("$here/install.sh" "$here/install.ps1")

pill_release() {
  if [ -n "${PILL_RELEASE_BIN:-}" ]; then "$PILL_RELEASE_BIN" "$@"
  elif [ -x "$pill/target/release/pill-release" ]; then "$pill/target/release/pill-release" "$@"
  else (cd "$pill" && cargo run -q -p pill-release -- "$@"); fi
}
want_ssh="$(pill_release allowed-signers)"
[ -n "$want_ssh" ] || { echo "check-install-keys: pill-release allowed-signers printed nothing" >&2; exit 1; }
# Nothing is an answer here; failing to answer is not.
want_webauthn="$(pill_release webauthn-keys)" || { echo "check-install-keys: pill-release webauthn-keys failed" >&2; exit 1; }

# One BEGIN line for $2 in $1, one END line, in that order: without them there
# is nothing to compare, which is never the same as no keys.
marked() {
  [ "$(tr -d '\r' <"$1" | grep -E "^# (BEGIN|END) PILL $2 KEYS\$")" = "# BEGIN PILL $2 KEYS
# END PILL $2 KEYS" ]
}

baked() { tr -d '\r' <"$1" | sed -n "/^# BEGIN PILL $2 KEYS\$/,/^# END PILL $2 KEYS\$/p" | sed '1d;$d'; }

write_block() { # file block keys
  local keys
  keys="$(mktemp)"
  [ -z "$3" ] || printf '%s\n' "$3" >"$keys"
  awk -v keys="$keys" -v begin="# BEGIN PILL $2 KEYS" -v end="# END PILL $2 KEYS" '
    { line = $0; sub(/\r$/, "", line) }
    line == begin { print; while ((getline key < keys) > 0) print key; skip = 1; next }
    line == end { skip = 0 }
    !skip { print }
  ' "$1" >"$1.new"
  rm -f "$keys"
  chmod --reference="$1" "$1.new" 2>/dev/null || chmod "$(stat -f '%Lp' "$1" 2>/dev/null || echo 644)" "$1.new"
  mv "$1.new" "$1"
}

bad=0
for f in "${files[@]}"; do
  [ -f "$f" ] || { echo "check-install-keys: $f does not exist" >&2; bad=1; continue; }
  if ! marked "$f" RELEASE || ! marked "$f" WEBAUTHN; then
    echo "check-install-keys: $f does not have one PILL RELEASE KEYS block and one PILL WEBAUTHN KEYS block" >&2
    bad=1
    continue
  fi
  if [ "$write" = 1 ]; then
    write_block "$f" RELEASE "$want_ssh"
    write_block "$f" WEBAUTHN "$want_webauthn"
    echo "check-install-keys: wrote $f"
  fi
  if [ "$(baked "$f" RELEASE)" = "$want_ssh" ] && [ "$(baked "$f" WEBAUTHN)" = "$want_webauthn" ]; then
    echo "check-install-keys: $f ok ($(printf '%s\n' "$want_ssh" | grep -c .) keys, $(printf '%s\n' "$want_webauthn" | grep -c . || true) WebAuthn)"
  else
    echo "check-install-keys: $f does not bake the root's keys; run pill/scripts/check-install-keys.sh --write" >&2
    bad=1
  fi
done
exit "$bad"
