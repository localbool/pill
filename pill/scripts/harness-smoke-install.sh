#!/usr/bin/env bash
# Installs the harnesses the live smoke gate drives into one isolated prefix,
# from pill/packaging/harness-pins.json, and prints the resolved manifest
# (JSON) on stdout. Nothing outside <prefix> is written: npm, pip and every
# vendor archive land under it, with HOME and the XDG dirs pointed inside it.
#
#   pill/scripts/harness-smoke-install.sh --mode pinned|latest --prefix <dir>
#       [--harnesses all|<csv>] [--pins <file>]
#
#   --mode pinned   The exact versions and digests in the pins file. A digest
#                   or version that does not match fails the install.
#   --mode latest   Each harness's newest upstream release (the nightly drift
#                   run). Digests come from the upstream manifest where it
#                   publishes one, and are recorded either way.
#
# What is digest-verified, pinned: every vendor archive and binary (sha256 or
# sha512 per platform), each npm harness's own package tarball (npm pack of
# the exact version, its sha512 integrity checked against the pin before it
# is installed from that file), and Hermes's PyPI wheel (pip download of the
# exact pure-Python wheel, its sha256 checked before it is installed from
# that file). Not pinned: the npm and PyPI packages those depend on, which
# npm and pip resolve from their registries (no lockfile, no hash list), as
# a person installing the same version gets them. The manifest records the
# digest actually seen for every top-level artifact.
#
# Exit 0 only when every requested harness installed; the manifest records
# each harness's status, resolved version, digest and binaries either way.
# The manifest is also written to <prefix>/manifest.json.
set -euo pipefail
set +x

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
pins="$root/pill/packaging/harness-pins.json"
mode="" prefix="" wanted="all"

die() { printf 'harness-smoke-install: %s\n' "$*" >&2; exit 2; }
log() { printf 'harness-smoke-install: %s\n' "$*" >&2; }

while [ $# -gt 0 ]; do
  case "$1" in
    --mode) [ $# -ge 2 ] || die "--mode needs pinned or latest"; mode="$2"; shift ;;
    --prefix) [ $# -ge 2 ] || die "--prefix needs a folder"; prefix="$2"; shift ;;
    --harnesses) [ $# -ge 2 ] || die "--harnesses needs all or a list"; wanted="$2"; shift ;;
    --pins) [ $# -ge 2 ] || die "--pins needs a file"; pins="$2"; shift ;;
    -h | --help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done
case "$mode" in pinned | latest) ;; *) die "--mode must be pinned or latest" ;; esac
[ -n "$prefix" ] || die "--prefix is required"
[ -f "$pins" ] || die "no pins file at $pins"
for tool in jq curl tar; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is required"
done

mkdir -p "$prefix"
prefix="$(cd "$prefix" && pwd)"
mkdir -p "$prefix/bin" "$prefix/home" "$prefix/tmp" "$prefix/dl"
# Every vendor tool's own state stays inside the prefix.
export HOME="$prefix/home"
export XDG_CONFIG_HOME="$prefix/home/.config" XDG_DATA_HOME="$prefix/home/.local/share"
export XDG_STATE_HOME="$prefix/home/.local/state" XDG_CACHE_HOME="$prefix/home/.cache"
export TMPDIR="$prefix/tmp"
export npm_config_cache="$prefix/npm-cache" npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
export PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_INPUT=1 DO_NOT_TRACK=1

platform() {
  local os arch
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) die "unsupported OS $(uname -s)" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x86_64 ;;
    arm64 | aarch64) arch=aarch64 ;;
    *) die "unsupported architecture $(uname -m)" ;;
  esac
  printf '%s-%s\n' "$os" "$arch"
}
plat="$(platform)"

digest() { # <algo sha256|sha512> <file>
  if command -v "${1}sum" >/dev/null 2>&1; then
    "${1}sum" "$2" | cut -d' ' -f1
  else
    shasum -a "${1#sha}" "$2" | cut -d' ' -f1
  fi
}

all_names="$(jq -r '.harnesses | keys[]' "$pins")"
if [ "$wanted" = all ]; then
  names="$all_names"
else
  names="$(printf '%s\n' "$wanted" | tr ',' '\n' | sed 's/^ *//; s/ *$//' | grep -v '^$' || true)"
  for name in $names; do
    # A here-string: no early-closed pipe under pipefail.
    grep -qx "$name" <<<"$all_names" || die "unknown harness: $name"
  done
fi
[ -n "$names" ] || die "no harnesses named"

results="$prefix/tmp/results.jsonl"
: >"$results"

record() { # <harness> <json object>
  printf '%s\n' "$2" | jq -c --arg h "$1" '. + {harness: $h}' >>"$results"
}

# One step's fetch + verify + unpack. Prints `version<TAB>digest<TAB>bin path`.
fetch_verify() { # <url> <algo> <expected or empty> <dest file>
  local url="$1" algo="$2" want="$3" dest="$4" got
  curl -fsSL --retry 3 --retry-delay 2 -o "$dest" "$url" || { log "download failed: $url"; return 1; }
  got="$(digest "$algo" "$dest")"
  if [ -n "$want" ] && [ "$got" != "$want" ]; then
    log "$algo mismatch for $url: expected $want, got $got"
    return 1
  fi
  printf '%s\n' "$got"
}

unpack() { # <archive> <dir>
  mkdir -p "$2"
  case "$1" in
    *.zip) command -v unzip >/dev/null 2>&1 || { log "unzip is required"; return 1; }; unzip -q -o "$1" -d "$2" ;;
    *) tar -xzf "$1" -C "$2" ;;
  esac
}

# A vendor binary is started through a wrapper that execs it by its real
# path, never a symlink: agy_acp_server's .par finds the files beside it
# from its own argv[0].
link_bin() { # <name> <target>
  chmod +x "$2"
  rm -f "$prefix/bin/$1"
  printf '#!/bin/sh\nexec %s "$@"\n' "'$2'" >"$prefix/bin/$1"
  chmod +x "$prefix/bin/$1"
}

install_step() { # <harness> <step json>
  local h="$1" step="$2" kind name version url algo want entry dir file got bin pkg extras spec got_digest
  kind="$(jq -r '.kind' <<<"$step")"
  name="$(jq -r '.name' <<<"$step")"
  dir="$prefix/$h/$name"
  rm -rf "$dir"
  mkdir -p "$dir"
  case "$kind" in
    archive | binary)
      version="$(jq -r '.version' <<<"$step")"
      algo="$(jq -r '.digest' <<<"$step")"
      url="$(jq -r --arg p "$plat" '.platforms[$p].url // empty' <<<"$step")"
      want="$(jq -r --arg p "$plat" --arg a "$algo" '.platforms[$p][$a] // empty' <<<"$step")"
      entry="$(jq -r --arg p "$plat" '.platforms[$p].entry // empty' <<<"$step")"
      [ -n "$url" ] || { log "$h/$name: no pinned build for $plat"; return 1; }
      [ -n "$want" ] || { log "$h/$name: the pin carries no $algo digest"; return 1; }
      ;;
    acp-registry)
      local reg
      reg="$(curl -fsSL --retry 3 "$(jq -r '.url' <<<"$step")")" || return 1
      version="$(jq -r '.version' <<<"$reg")"
      url="$(jq -r --arg p "$plat" '.distribution.binary[$p].archive // empty' <<<"$reg")"
      want="$(jq -r --arg p "$plat" '.distribution.binary[$p].sha256 // empty' <<<"$reg")"
      entry="$(jq -r --arg p "$plat" '.distribution.binary[$p].cmd // empty' <<<"$reg")"
      entry="${entry#./}"
      algo=sha256 kind=archive
      ;;
    devin-manifest)
      local manifest triple
      manifest="$(curl -fsSL --retry 3 "$(jq -r '.url' <<<"$step")")" || return 1
      case "$plat" in
        linux-x86_64) triple=x86_64-unknown-linux ;; linux-aarch64) triple=aarch64-unknown-linux ;;
        darwin-x86_64) triple=x86_64-apple-darwin ;; darwin-aarch64) triple=aarch64-apple-darwin ;;
      esac
      version="$(jq -r '.version' <<<"$manifest")"
      url="$(jq -r --arg t "$triple" '.platforms[$t].url // empty' <<<"$manifest")"
      want="$(jq -r --arg t "$triple" '.platforms[$t].sha256 // empty' <<<"$manifest")"
      entry="$(jq -r '.entry' <<<"$step")"
      algo=sha256 kind=archive
      ;;
    fx-latest)
      local fxplat
      version="$(curl -fsSL --retry 3 "$(jq -r '.url' <<<"$step")" | tr -d '[:space:]')" || return 1
      fxplat="${plat/darwin/macos}"
      url="https://releases.fx.sh/${version}/fx-${fxplat}.tar.gz"
      version="${version#v}" want="" entry="$(jq -r '.entry' <<<"$step")" algo=sha256 kind=archive
      ;;
    muse-channel)
      local channel manifest art
      channel="$(curl -fsSL --retry 3 -A muse-code/launcher-4 "$(jq -r '.url' <<<"$step")")" || return 1
      manifest="$(curl -fsSL --retry 3 -A muse-code/launcher-4 "$(jq -r '.manifest_url' <<<"$channel")")" || return 1
      case "$plat" in
        linux-x86_64) art=x86_linux ;; linux-aarch64) art=aarch64_linux ;;
        darwin-x86_64) art=x86_macos ;; darwin-aarch64) art=aarch64_macos ;;
      esac
      version="$(jq -r '.version' <<<"$manifest")"
      url="$(jq -r --arg a "$art" '.artifacts[$a].url // empty' <<<"$manifest")"
      want="$(jq -r --arg a "$art" '.artifacts[$a].checksum // empty' <<<"$manifest")"
      algo=sha256 kind=binary entry=""
      ;;
    same-as-pinned)
      local pinned_step
      pinned_step="$(jq -c --arg h "$h" --arg n "$name" '.harnesses[$h].install.pinned[] | select(.name == $n)' "$pins")"
      [ -n "$pinned_step" ] || { log "$h/$name: same-as-pinned names no pinned step"; return 1; }
      install_step "$h" "$pinned_step"
      return
      ;;
    npm)
      command -v npm >/dev/null 2>&1 || { log "npm is required for $h"; return 1; }
      command -v node >/dev/null 2>&1 || { log "node is required for $h"; return 1; }
      pkg="$(jq -r '.package' <<<"$step")"
      version="$(jq -r '.version' <<<"$step")"
      want="$(jq -r '.integrity // empty' <<<"$step")"
      if [ "$mode" = pinned ] && [[ ! "$want" =~ ^sha512-[A-Za-z0-9+/]{86}==$ ]]; then
        log "$h: the pin of $pkg@$version carries no sha512 integrity"
        return 1
      fi
      # The package's own tarball, fetched once and checked before anything
      # is installed; npm then installs that file, never a fresh download.
      local packdir="$prefix/dl/$h-$name" tgz
      rm -rf "$packdir"
      mkdir -p "$packdir"
      (cd "$packdir" && npm pack --silent --loglevel=error "$pkg@$version" >/dev/null) || { log "$h: npm pack $pkg@$version failed"; return 1; }
      tgz="$(find "$packdir" -maxdepth 1 -name '*.tgz' | head -n 1)"
      [ -n "$tgz" ] || { log "$h: npm pack $pkg@$version wrote no tarball"; return 1; }
      got_digest="$(node -e 'const c=require("crypto"),f=require("fs");process.stdout.write("sha512-"+c.createHash("sha512").update(f.readFileSync(process.argv[1])).digest("base64"))' "$tgz")" \
        || { log "$h: cannot digest $tgz"; return 1; }
      if [ -n "$want" ] && [ "$got_digest" != "$want" ]; then
        log "$h: $pkg@$version tarball integrity $got_digest, pinned $want"
        return 1
      fi
      local flags=(--prefix "$dir" --no-save --no-package-lock --loglevel=error)
      [ "$(jq -r '.ignore_scripts // false' <<<"$step")" = true ] && flags+=(--ignore-scripts)
      printf '{"name":"smoke-%s","private":true}\n' "$name" >"$dir/package.json"
      npm install "${flags[@]}" "$tgz" >&2 || { log "$h: npm install of the checked $pkg@$version tarball failed"; return 1; }
      got="$(jq -r '.version' "$dir/node_modules/$pkg/package.json")"
      if [ "$mode" = pinned ] && [ "$got" != "$version" ]; then
        log "$h: npm resolved $pkg@$got, pinned $version"
        return 1
      fi
      bin="$(jq -r '.bin // empty' <<<"$step")"
      if [ -n "$bin" ]; then
        [ -e "$dir/node_modules/.bin/$bin" ] || { log "$h: $pkg ships no $bin"; return 1; }
        ln -sf "$dir/node_modules/.bin/$bin" "$prefix/bin/$bin"
      fi
      printf '%s\t%s\t%s\t%s\n' "$name" "$got" "$got_digest" "${bin:+$prefix/bin/$bin}"
      return
      ;;
    pypi)
      command -v python3 >/dev/null 2>&1 || { log "python3 is required for $h"; return 1; }
      pkg="$(jq -r '.package' <<<"$step")"
      version="$(jq -r '.version' <<<"$step")"
      extras="$(jq -r '.extras // empty' <<<"$step")"
      want="$(jq -r '.sha256 // empty' <<<"$step")"
      local wheel_name wheel pipdl="$prefix/dl/$h-$name"
      wheel_name="$(jq -r '.wheel // empty' <<<"$step")"
      if [ "$mode" = pinned ] && { [[ ! "$want" =~ ^[0-9a-f]{64}$ ]] || [ -z "$wheel_name" ]; }; then
        log "$h: the pin of $pkg==$version carries no wheel and sha256"
        return 1
      fi
      python3 -m venv "$dir/venv" >&2 || { log "$h: python3 -m venv failed"; return 1; }
      # The package's own wheel (or, latest, whatever it publishes), fetched
      # once and checked before anything is installed; pip then installs
      # that file, its dependencies from PyPI.
      rm -rf "$pipdl"
      mkdir -p "$pipdl"
      spec="$pkg"
      [ "$version" = latest ] || spec="$pkg==$version"
      if [ "$mode" = pinned ]; then
        "$dir/venv/bin/pip" download --quiet --no-deps --only-binary=:all: --dest "$pipdl" "$spec" >&2 || { log "$h: pip download $spec failed"; return 1; }
      else
        "$dir/venv/bin/pip" download --quiet --no-deps --dest "$pipdl" "$spec" >&2 || { log "$h: pip download $spec failed"; return 1; }
      fi
      wheel="$(find "$pipdl" -maxdepth 1 -type f | head -n 1)"
      [ -n "$wheel" ] || { log "$h: pip download $spec wrote nothing"; return 1; }
      if [ "$mode" = pinned ] && [ "$(basename "$wheel")" != "$wheel_name" ]; then
        log "$h: pip downloaded $(basename "$wheel"), pinned $wheel_name"
        return 1
      fi
      got_digest="$(digest sha256 "$wheel")"
      if [ -n "$want" ] && [ "$got_digest" != "$want" ]; then
        log "$h: $(basename "$wheel") sha256 $got_digest, pinned $want"
        return 1
      fi
      "$dir/venv/bin/pip" install --quiet "$wheel${extras:+[$extras]}" >&2 || { log "$h: pip install of the checked $(basename "$wheel") failed"; return 1; }
      got="$("$dir/venv/bin/python" -c 'import importlib.metadata,sys; print(importlib.metadata.version(sys.argv[1]))' "$pkg")"
      if [ "$mode" = pinned ] && [ "$got" != "$version" ]; then
        log "$h: pip resolved $pkg $got, pinned $version"
        return 1
      fi
      bin="$(jq -r '.bin' <<<"$step")"
      [ -x "$dir/venv/bin/$bin" ] || { log "$h: $pkg installs no $bin"; return 1; }
      ln -sf "$dir/venv/bin/$bin" "$prefix/bin/$bin"
      printf '%s\t%s\t%s\t%s\n' "$name" "$got" "sha256:$got_digest" "$prefix/bin/$bin"
      return
      ;;
    *) log "$h/$name: unknown install kind $kind"; return 1 ;;
  esac
  # archive / binary
  [ -n "$url" ] || { log "$h/$name: no build for $plat"; return 1; }
  if [ "$mode" = pinned ] && [ -z "$want" ]; then
    log "$h/$name: a pinned install needs a digest"
    return 1
  fi
  file="$prefix/dl/$h-$name-$(basename "${url%%\?*}")"
  case "$url" in *file=*) file="$prefix/dl/$h-$name-${url##*file=}" ;; esac
  got="$(fetch_verify "$url" "$algo" "$want" "$file")" || return 1
  if [ "$kind" = binary ]; then
    cp "$file" "$dir/$name"
    link_bin "$name" "$dir/$name"
    printf '%s\t%s\t%s:%s\t%s\n' "$name" "$version" "$algo" "$got" "$prefix/bin/$name"
  else
    unpack "$file" "$dir" || { log "$h/$name: unpack failed"; return 1; }
    [ -f "$dir/$entry" ] || { log "$h/$name: archive has no $entry"; return 1; }
    link_bin "$name" "$dir/$entry"
    printf '%s\t%s\t%s:%s\t%s\n' "$name" "$version" "$algo" "$got" "$prefix/bin/$name"
  fi
}

failures=0
for h in $names; do
  steps="$(jq -c --arg h "$h" --arg m "$mode" '.harnesses[$h].install[$m][]' "$pins")"
  pinned_version="$(jq -r --arg h "$h" '.harnesses[$h].version' "$pins")"
  log "installing $h ($mode)"
  out="$prefix/tmp/$h.steps"
  : >"$out"
  ok=1
  while IFS= read -r step; do
    [ -n "$step" ] || continue
    if ! install_step "$h" "$step" >>"$out"; then
      ok=0
      break
    fi
  done <<<"$steps"
  artifacts="$(jq -R -s -c 'split("\n") | map(select(length > 0) | split("\t") | {name: .[0], version: .[1], digest: .[2], bin: (.[3] // "")})' <"$out")"
  if [ "$ok" = 1 ]; then
    # The harness's own version is its first artifact's.
    resolved="$(jq -r '.[0].version' <<<"$artifacts")"
    if [ "$mode" = pinned ] && [ "$resolved" != "$pinned_version" ]; then
      log "$h: installed $resolved, pinned $pinned_version"
      ok=0
    fi
  fi
  if [ "$ok" = 1 ]; then
    record "$h" "$(jq -n -c --arg v "$resolved" --arg p "$pinned_version" --argjson a "$artifacts" '{status: "installed", version: $v, pinned_version: $p, artifacts: $a}')"
  else
    failures=$((failures + 1))
    record "$h" "$(jq -n -c --arg p "$pinned_version" --argjson a "$artifacts" '{status: "failed", version: null, pinned_version: $p, artifacts: $a}')"
  fi
done

pins_sha="$(digest sha256 "$pins")"
jq -s --arg mode "$mode" --arg prefix "$prefix" --arg plat "$plat" --arg sha "$pins_sha" \
  '{mode: $mode, prefix: $prefix, platform: $plat, pins_sha256: $sha, bin: ($prefix + "/bin"), harnesses: (map({key: .harness, value: (del(.harness))}) | from_entries)}' \
  "$results" >"$prefix/manifest.json"
cat "$prefix/manifest.json"
if [ "$failures" -gt 0 ]; then
  log "$failures harness(es) failed to install"
  exit 1
fi
