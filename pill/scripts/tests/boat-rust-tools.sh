#!/usr/bin/env bash
# Tests of scripts/boat-rust-tools.sh's packages (mold and rsync) against a
# stand-in apt-get, id and sudo: as root it runs apt-get itself, with no sudo
# there (a Home Sandbox Heavy VM's job) and never through one that is; as
# another user it goes through passwordless sudo; with neither it installs
# nothing, says so, carries on without mold and fails without rsync. It reads
# the package lists only when a first install fails, asks for only what is
# missing, and runs no apt-get when nothing is. Offline; runs under macOS's
# /bin/bash 3.2 too. The rest of the script (and boat-rust-env.sh) is
# pill/e2e/test/boat-rust.test.mjs's.
#
#   bash pill/scripts/tests/boat-rust-tools.sh
set -uo pipefail
unset BASH_ENV
bash_bin="$(command -v "${BASH:-bash}")"
here="$(cd "$(dirname "$0")/.." && pwd)"
script="$here/boat-rust-tools.sh"
# Each step fails closed before the trap is set (setup-rust.sh's test says why).
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-boat-rust-tools-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
tmp="$(cd "$tmp" && pwd -P)" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
has() { # <name> <file> <fixed string>
  if grep -qF -- "$3" "$2" 2>/dev/null; then ok "$1"; else bad "$1: '$3' not in $(basename "$2"): $(cat "$2" 2>/dev/null)"; fi
}
is() { # <name> <file> <all it holds; '' for no file>
  local got; got="$(cat "$2" 2>/dev/null)"
  if [ "$got" = "$3" ]; then ok "$1"; else bad "$1: $(basename "$2") is '$got', not '$3'"; fi
}
exits() { # <name> <code>: of the last run
  if [ "$got" = "$2" ]; then ok "$1"; else bad "$1: exit $got, not $2: $(cat "$tmp/$c/err")"; fi
}

exe() { cat >"$1"; chmod +x "$1"; } # <path>, its text on stdin

# A box: PATH is its bin/ alone, so nothing of the host's (sudo, mold, apt)
# is ever found. sccache and cargo-nextest are at their pins: no download.
box() { # <case> <uid> <sudo: none|refuses|works>
  c="$1"
  local b="$tmp/$c/bin" l="$tmp/$c/home/.local/bin" t
  mkdir -p "$b" "$l"
  for t in mkdir awk env chmod; do ln -s "$(command -v "$t")" "$b/$t"; done
  exe "$b/uname" <<'EOS'
#!/bin/sh
case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo "Linux x86_64" ;; esac
EOS
  exe "$b/id" <<EOS
#!/bin/sh
echo $2
EOS
  # Logs who ran it and what it was asked, then "installs" each package as a
  # program of its name in bin/. APT_STALE: installs fail until an update;
  # APT_BROKEN: they always do.
  exe "$b/apt-get" <<'EOS'
#!/bin/sh
echo "${VIA_SUDO:-direct} ${DEBIAN_FRONTEND:-asks} $*" >>"$BOX/apt.log"
case "$1" in
  update) : >"$BOX/lists"; exit 0 ;;
  install) shift ;;
  *) exit 2 ;;
esac
[ -z "${APT_BROKEN:-}" ] || exit 100
[ -z "${APT_STALE:-}" ] || [ -f "$BOX/lists" ] || exit 100
for p in "$@"; do
  case "$p" in -*) continue ;; esac
  printf '#!/bin/sh\necho "%s 1.0 (stand-in)"\n' "$p" >"$BOX/bin/$p"
  chmod +x "$BOX/bin/$p"
done
EOS
  case "$3" in
    refuses) printf '#!/bin/sh\nexit 1\n' | exe "$b/sudo" ;;
    works) exe "$b/sudo" <<'EOS'
#!/bin/sh
[ "$1" = -n ] || exit 1 # asks for a password
shift
[ "$1" != true ] || exit 0
VIA_SUDO=sudo exec "$@"
EOS
      ;;
  esac
  printf '#!/bin/sh\necho "sccache %s"\n' "$(sed -n 's/^SCCACHE_VERSION=//p' "$script")" | exe "$l/sccache"
  printf '#!/bin/sh\necho "cargo-nextest %s (stand-in)"\n' "$(sed -n 's/^NEXTEST_VERSION=//p' "$script")" | exe "$l/cargo-nextest"
}
there() { local p; for p in "$@"; do printf '#!/bin/sh\necho "%s 1.0 (there)"\n' "$p" | exe "$tmp/$c/bin/$p"; done; }
run() { # [NAME=value]...
  got=0
  env -i PATH="$tmp/$c/bin" HOME="$tmp/$c/home" BOX="$tmp/$c" "$@" \
    "$bash_bin" "$script" >"$tmp/$c/out" 2>"$tmp/$c/err" || got=$?
}

# 1. Root, with no sudo: apt-get itself.
box root 0 none; run
exits "root with no sudo: runs" 0
is "root with no sudo: apt-get itself, both packages, asking nothing" "$tmp/$c/apt.log" "direct noninteractive install -y -qq mold rsync"
has "root with no sudo: mold is there after" "$tmp/$c/out" "mold 1.0 (stand-in)"
is "root with no sudo: warns of nothing but the missing rustup" "$tmp/$c/err" \
  "rust-toolchain-ensure: no rustup here; the toolchain is left to the box"

# 2. Root, with a sudo there: still apt-get itself.
box root-sudo 0 works; run
exits "root with a sudo: runs" 0
is "root with a sudo: does not use it" "$tmp/$c/apt.log" "direct noninteractive install -y -qq mold rsync"

# 3. Root on a box with no package lists: an update, then the install again.
box root-stale 0 none; run APT_STALE=1
exits "root with no package lists: runs" 0
is "root with no package lists: updates and installs again" "$tmp/$c/apt.log" "direct noninteractive install -y -qq mold rsync
direct noninteractive update -qq
direct noninteractive install -y -qq mold rsync"

# 4. Another user with passwordless sudo (boat.dev, GitHub's runners).
box user-sudo 1000 works; run APT_STALE=1
exits "passwordless sudo: runs" 0
is "passwordless sudo: every apt-get through it" "$tmp/$c/apt.log" "sudo noninteractive install -y -qq mold rsync
sudo noninteractive update -qq
sudo noninteractive install -y -qq mold rsync"

# 5. Another user, sudo wanting a password or not there at all.
for s in refuses none; do
  box "user-$s" 1000 "$s"; there rsync; run
  exits "user, sudo $s: carries on without mold" 0
  is "user, sudo $s: runs no apt-get" "$tmp/$c/apt.log" ""
  has "user, sudo $s: says why" "$tmp/$c/err" "not root and no passwordless sudo, mold not installed"
  if grep -q 'command not found' "$tmp/$c/err"; then bad "user, sudo $s: calls what is not there: $(cat "$tmp/$c/err")"; else ok "user, sudo $s: calls nothing that is not there"; fi

  box "user-$s-norsync" 1000 "$s"; there mold; run
  exits "user, sudo $s: fails without rsync" 1
  has "user, sudo $s: says rsync is missing" "$tmp/$c/err" "rsync is missing and did not install"
done

# 6. Root, and apt-get fails: mold is optional, rsync is not.
box root-broken 0 none; there rsync; run APT_BROKEN=1
exits "apt-get fails for mold: carries on" 0
has "apt-get fails for mold: says so" "$tmp/$c/err" "mold did not install; without mold, links stay on rustc's own linker"
box root-broken-rsync 0 none; there mold; run APT_BROKEN=1
exits "apt-get fails for rsync: fails" 1
has "apt-get fails for rsync: says so" "$tmp/$c/err" "rsync is missing and did not install"

# 7. Only what is missing, and nothing when nothing is.
box root-some 0 none; there rsync; run
is "only the missing package is asked for" "$tmp/$c/apt.log" "direct noninteractive install -y -qq mold"
box root-all 0 none; there mold rsync; run
exits "both there: runs" 0
is "both there: no apt-get" "$tmp/$c/apt.log" ""

if "$bash_bin" -n "$script"; then ok "boat-rust-tools.sh parses"; else bad "boat-rust-tools.sh does not parse"; fi

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
