#!/usr/bin/env bash
# Installs actionlint (the GitHub Actions workflow linter), the upstream
# release binary pinned by version and SHA-256 (the release's
# checksums.txt), into $HOME/.local/bin, and puts that on the job's PATH
# (GITHUB_PATH). Safe to run again.
#
#   bash pill/scripts/ci/setup-actionlint.sh
set -euo pipefail

version=1.7.12
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) arch=amd64; sum=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 ;;
  Linux-aarch64) arch=arm64; sum=325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6 ;;
  *) echo "setup-actionlint.sh: Linux x86_64 or aarch64 only, not $(uname -sm)" >&2; exit 2 ;;
esac

bin="$HOME/.local/bin"
mkdir -p "$bin"
if [ "$("$bin/actionlint" -version 2>/dev/null | sed -n 1p)" != "$version" ]; then
  tgz="$(mktemp)"
  trap 'rm -f "$tgz"' EXIT
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$tgz" \
    "https://github.com/rhysd/actionlint/releases/download/v$version/actionlint_${version}_linux_$arch.tar.gz"
  echo "$sum  $tgz" | sha256sum -c --quiet - || { echo "setup-actionlint.sh: SHA-256 mismatch for actionlint $version; nothing installed" >&2; exit 1; }
  tar -xzf "$tgz" -C "$bin" actionlint
fi
export PATH="$bin:$PATH"
[ -z "${GITHUB_PATH:-}" ] || echo "$bin" >>"$GITHUB_PATH"
actionlint -version | sed -n 1p
