#!/usr/bin/env bash
# Installs AWS CLI v2 for a CI job that talks to R2 (mirror.yml) when the
# runner has none (a stock Boat CI VM has none; GitHub's hosted runners do).
# The official release zip, pinned by version and SHA-256, into
# $HOME/.local/aws-cli with `aws` in $HOME/.local/bin, put on the job's PATH
# (GITHUB_PATH). No sudo. Safe to run again.
#
#   bash pill/scripts/ci/setup-awscli.sh
#
# The sums are of zips whose PGP signature (awscli-exe-linux-<arch>-<v>.zip.sig)
# verified against the AWS CLI Team key, fingerprint
# FB5D B77F D5C1 18B8 0511 ADA8 A631 0ACC 4672 475C (the key in the AWS CLI
# install guide). Bumping the version: verify the new zips the same way first.
set -euo pipefail

version=2.43.5
case "$(uname -m)" in
  x86_64) arch=x86_64; sum=79708dd15abac523dbc878ee4354169651b35c3b7590794402ce9bfe01117606 ;;
  aarch64 | arm64) arch=aarch64; sum=2e962fb09daa93fc89497c5bced4aa8259b007720390335c4583ebc13458ac55 ;;
  *) echo "setup-awscli.sh: no AWS CLI for $(uname -m)" >&2; exit 1 ;;
esac

if command -v aws >/dev/null 2>&1 && aws --version 2>/dev/null | grep -q '^aws-cli/2\.'; then
  echo "setup-awscli.sh: $(aws --version) is here"
  exit 0
fi

bin="$HOME/.local/bin"
dest="$HOME/.local/aws-cli"
if ! "$bin/aws" --version 2>/dev/null | grep -q "^aws-cli/$version "; then
  command -v unzip >/dev/null 2>&1 || { echo "setup-awscli.sh: unzip is needed" >&2; exit 1; }
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$work/awscli.zip" "https://awscli.amazonaws.com/awscli-exe-linux-$arch-$version.zip"
  echo "$sum  $work/awscli.zip" | sha256sum -c --quiet - || { echo "setup-awscli.sh: SHA-256 mismatch for AWS CLI $version ($arch); nothing installed" >&2; exit 1; }
  unzip -q "$work/awscli.zip" -d "$work"
  mkdir -p "$bin" "$dest"
  "$work/aws/install" --install-dir "$dest" --bin-dir "$bin" --update
fi
export PATH="$bin:$PATH"
[ -z "${GITHUB_PATH:-}" ] || echo "$bin" >>"$GITHUB_PATH"
aws --version
