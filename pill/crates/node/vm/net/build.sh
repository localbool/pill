#!/usr/bin/env bash
# Builds pill-vm-net, the user-mode network process of one pill microVM.
#
#   ./build.sh [--out <dir>] [--goos linux|darwin|windows] [--goarch amd64|arm64]
#
# --out defaults to pill/target/release (next to pill-node). --goos and
# --goarch default to this machine. Writes <out>/pill-vm-net (pill-vm-net.exe
# for windows) and <out>/LICENSES-pill-vm-net.txt (every Go module linked in,
# with its version and license text).
#
# The build is static and reproducible: CGO_ENABLED=0, -trimpath,
# -buildvcs=false, an empty build id, and -mod=readonly against the committed
# go.sum. The Go toolchain comes from go.mod's toolchain line (the local Go if
# it is at least that new); set GOTOOLCHAIN=go1.27.4 to build with exactly
# that release for byte-identical output across machines.
#
# For windows it carries its name, maker and version, as every program of
# Pill's does there (internal/tools/winres): PILL_BUILD_VERSION when set, else
# Pill's own, from pill/Cargo.toml.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="${here}/../../../../target/release"
goos=""
goarch=""

need_value() {
  if [[ $# -lt 2 || -z "$2" ]]; then
    echo "$1 needs a value" >&2
    exit 2
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) need_value "$@"; out="$2"; shift 2 ;;
    --out=*) out="${1#--out=}"; shift ;;
    --goos) need_value "$@"; goos="$2"; shift 2 ;;
    --goos=*) goos="${1#--goos=}"; shift ;;
    --goarch) need_value "$@"; goarch="$2"; shift 2 ;;
    --goarch=*) goarch="${1#--goarch=}"; shift ;;
    -h|--help) sed -n '2,20p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

case "${goos}" in
  ""|linux|darwin|windows) ;;
  *) echo "--goos must be linux, darwin or windows" >&2; exit 2 ;;
esac
case "${goarch}" in
  ""|amd64|arm64) ;;
  *) echo "--goarch must be amd64 or arm64" >&2; exit 2 ;;
esac

if ! command -v go >/dev/null 2>&1; then
  echo "pill-vm-net needs Go (see go.mod for the version)" >&2
  exit 1
fi

mkdir -p "${out}"
out="$(cd "${out}" && pwd)"

cd "${here}"
export GOFLAGS=-mod=readonly
goos="${goos:-$(go env GOOS)}"
goarch="${goarch:-$(go env GOARCH)}"
binary="${out}/pill-vm-net"
if [[ "${goos}" == windows ]]; then
  binary="${binary}.exe"
  version="${PILL_BUILD_VERSION:-}"
  version="${version#v}"
  if [[ -z "${version}" ]]; then
    version="$(sed -n '/^\[workspace\.package\]/,/^\[/s/^version *= *"\(.*\)"$/\1/p' "${here}/../../../../Cargo.toml")"
  fi
  [[ -n "${version}" ]] || { echo "pill/Cargo.toml names no version for pill-vm-net.exe" >&2; exit 1; }
  # go build takes a resource from a .syso file beside the program's source
  # alone (-overlay does not reach one): so from a copy, and this folder stays
  # as it is. -trimpath leaves no trace of where that was.
  work="$(mktemp -d)"
  trap 'rm -rf "${work}"' EXIT
  cp -R "${here}/." "${work}/"
  env -u GOOS -u GOARCH CGO_ENABLED=0 go run -trimpath ./internal/tools/winres \
    -version "${version}" -goarch "${goarch}" -o "${work}/version_windows_${goarch}.syso"
  cd "${work}"
fi
CGO_ENABLED=0 GOOS="${goos}" GOARCH="${goarch}" \
  go build -trimpath -buildvcs=false -ldflags "-s -w -buildid=" -o "${binary}" .

cd "${here}"
# The notice tool runs on this machine, whatever the target.
env -u GOOS -u GOARCH CGO_ENABLED=0 go run -trimpath ./internal/tools/licenses \
  -binary "${binary}" \
  -modcache "$(go env GOMODCACHE)" \
  -goroot "$(go env GOROOT)" \
  -o "${out}/LICENSES-pill-vm-net.txt"

echo "built ${binary} ($(go version | awk '{print $3}'), ${goos}/${goarch})" >&2
