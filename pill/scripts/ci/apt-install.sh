#!/usr/bin/env bash
# Installs Debian/Ubuntu packages for a CI job: as root in a container
# (release.yml's ubuntu:22.04 has no sudo), through passwordless sudo on a
# runner VM (Boat CI, GitHub's hosted runners). A runner that has every
# package already fetches nothing; otherwise all of them are installed (with
# their recommended packages) as a plain `apt-get install -y` would.
#
#   bash pill/scripts/ci/apt-install.sh <package>...
set -euo pipefail

missing=()
for p in "$@"; do
  dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' || missing+=("$p")
done
if [ "${#missing[@]}" -eq 0 ]; then
  echo "apt-install.sh: all $# packages are installed"
  exit 0
fi

if [ "$(id -u)" = 0 ]; then
  as_root=()
elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
  as_root=(sudo -n)
else
  echo "apt-install.sh: not root and no passwordless sudo; cannot install: ${missing[*]}" >&2
  exit 1
fi

apt=(env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Dpkg::Use-Pty=0)
echo "apt-install.sh: missing ${missing[*]}; installing $*"
${as_root[@]+"${as_root[@]}"} "${apt[@]}" update -qq
${as_root[@]+"${as_root[@]}"} "${apt[@]}" install -y -qq "$@"
