#!/usr/bin/env bash
# Renders the Homebrew Cask for pill-tech/homebrew-tap (Casks/pill.rb) from
# pill/packaging/homebrew/pill.rb.tmpl, for one release's universal disk
# image, published with each stable release.
#
#   pill/scripts/render-homebrew-cask.sh --version <X.Y.Z> --sha256 <hex> [--out <path>]
#   pill/scripts/render-homebrew-cask.sh --version <X.Y.Z> --sums <SHA256SUMS> [--out <path>]
#
# --sums takes the release's SHA256SUMS and reads the line of
# Pill-v<version>-macos-universal.dmg. Without --out the cask goes to stdout.
# Exits 2 on a bad argument, 1 when the checksum cannot be found.
set -euo pipefail
export LC_ALL=C

usage() { echo "usage: render-homebrew-cask.sh --version <X.Y.Z> (--sha256 <hex> | --sums <SHA256SUMS>) [--out <path>]" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
template="${PILL_CASK_TEMPLATE:-$here/../packaging/homebrew/pill.rb.tmpl}"

version="" sha="" sums="" out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) [ "$#" -ge 2 ] || usage; version="${2#v}"; shift 2 ;;
    --sha256) [ "$#" -ge 2 ] || usage; sha="$2"; shift 2 ;;
    --sums) [ "$#" -ge 2 ] || usage; sums="$2"; shift 2 ;;
    --out) [ "$#" -ge 2 ] || usage; out="$2"; shift 2 ;;
    -h | --help) usage ;;
    *) echo "render-homebrew-cask.sh: unknown argument $1" >&2; usage ;;
  esac
done

[ -n "$version" ] || { echo "render-homebrew-cask.sh: --version is needed" >&2; usage; }
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || { echo "render-homebrew-cask.sh: $version is not a version" >&2; exit 2; }
if [ -n "$sha" ] && [ -n "$sums" ]; then echo "render-homebrew-cask.sh: --sha256 or --sums, not both" >&2; exit 2; fi
dmg="Pill-v$version-macos-universal.dmg"
if [ -n "$sums" ]; then
  [ -r "$sums" ] || { echo "render-homebrew-cask.sh: $sums cannot be read" >&2; exit 2; }
  # `<hex>  <name>` or `<hex> *<name>`, as sha256sum writes it.
  sha="$(awk -v name="$dmg" '{ n = $2; sub(/^\*/, "", n); if (n == name) { print $1; exit } }' "$sums")"
  [ -n "$sha" ] || { echo "render-homebrew-cask.sh: $sums has no line for $dmg" >&2; exit 1; }
fi
[ -n "$sha" ] || { echo "render-homebrew-cask.sh: --sha256 or --sums is needed" >&2; usage; }
sha="$(printf '%s' "$sha" | tr 'A-F' 'a-f')"
[[ "$sha" =~ ^[0-9a-f]{64}$ ]] || { echo "render-homebrew-cask.sh: $sha is not a SHA-256" >&2; exit 2; }
[ -r "$template" ] || { echo "render-homebrew-cask.sh: $template cannot be read" >&2; exit 2; }

rendered="$(sed -e "s/@VERSION@/$version/g" -e "s/@SHA256@/$sha/g" "$template")"
if grep -q '@[A-Z0-9_]*@' <<<"$rendered"; then
  echo "render-homebrew-cask.sh: the template has a placeholder left unfilled" >&2
  exit 1
fi
if [ -n "$out" ]; then
  mkdir -p "$(dirname "$out")"
  printf '%s\n' "$rendered" >"$out"
else
  printf '%s\n' "$rendered"
fi
