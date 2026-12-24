#!/usr/bin/env bash
# Tests of scripts/ci/check-windows-msvc.sh's setup, in a repository of
# stand-ins (its own setup-rust.sh and apt-install.sh, but no real curl,
# rustup, cargo, clang or dpkg): on a box with a standalone Rust and no
# rustup (a Home Sandbox Heavy VM) it installs rustup and the pinned
# toolchain, whole (rust-toolchain.toml's components, the Windows target),
# and every cargo and rustc after is that one, never the box's own, from any
# folder; a second run and a box with rustup take the short way; the homes
# used are ones it can write; with no toolchain named it stops (exit 2)
# before fetching anything; --no-setup installs nothing; and a run that
# changes a tracked file fails. Offline. Needs bash 4 or newer, as the
# script does.
#
#   bash pill/scripts/tests/check-windows-msvc.sh
set -uo pipefail
unset BASH_ENV
if [ "${BASH_VERSINFO[0]}" -lt 4 ]; then
  echo "skip check-windows-msvc.sh (bash $BASH_VERSION; it needs 4 or newer, and never runs on a Mac)"
  exit 0
fi
here="$(cd "$(dirname "$0")/.." && pwd)"
script="$here/ci/check-windows-msvc.sh"
# Each step fails closed before the trap is set (setup-rust.sh's test says why).
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-check-windows-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
tmp="$(cd "$tmp" && pwd -P)" || exit 1
[ -n "$tmp" ] || exit 1
trap 'chmod -R u+w "$tmp" 2>/dev/null; rm -rf "$tmp"' EXIT
failed=0 passed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
has() { # <name> <file> <fixed string>
  if grep -qF -- "$3" "$2" 2>/dev/null; then ok "$1"; else bad "$1: '$3' not in $(basename "$2"): $(cat "$2" 2>/dev/null)"; fi
}
hasnt() { # <name> <file> <fixed string>
  if grep -qF -- "$3" "$2" 2>/dev/null; then bad "$1: '$3' in $(basename "$2"): $(cat "$2")"; else ok "$1"; fi
}
exits() { # <name> <code>: of the last run
  if [ "$got" = "$2" ]; then ok "$1"; else bad "$1: exit $got, not $2: $(cat "$tmp/$c/err")"; fi
}
exe() { cat >"$1"; chmod +x "$1"; } # <path>, its text on stdin

pin() { sed -n "s/^$1=//p" "$script"; }
target="$(pin TARGET)"

# What rustup-init puts in $CARGO_HOME/bin: a rustup that logs its arguments
# and keeps its toolchains as folders of $RUSTUP_HOME, and a cargo and rustc
# that run only under a toolchain that is installed, named by
# RUSTUP_TOOLCHAIN or the rust-toolchain.toml above the folder they run in.
# rustup's own fall back to its default; these fail, so a call that would
# leave the toolchain to the default is caught.
kit="$tmp/kit"
mkdir -p "$kit"
exe "$kit/rustup" <<'EOS'
#!/bin/sh
echo "rustup $*" >>"$BOX/log"
echo "RUSTUP_HOME=$RUSTUP_HOME CARGO_HOME=$CARGO_HOME" >>"$BOX/rustup.env"
if [ "$1 $2" = "toolchain install" ]; then mkdir -p "$RUSTUP_HOME/toolchains/$3"; fi
EOS
exe "$kit/proxy" <<'EOS'
#!/bin/sh
me="${0##*/}"
t="${RUSTUP_TOOLCHAIN:-}"
d="$PWD"
while [ -z "$t" ]; do
  if [ -f "$d/rust-toolchain.toml" ]; then t="$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$d/rust-toolchain.toml")"; break; fi
  [ -n "$d" ] || break
  d="${d%/*}"
done
if [ -z "$t" ] || [ ! -d "${RUSTUP_HOME:-$HOME/.rustup}/toolchains/$t" ]; then
  echo "managed $me with no toolchain ('$t') in $PWD: $*" >>"$BOX/log"
  echo "error: rustup could not choose a version of $me to run" >&2
  exit 1
fi
echo "managed $me $t: $*" >>"$BOX/log"
bin="${0%/*}"
case "$me $*" in
  "rustc --version" | "cargo --version") echo "$me $t (managed)" ;;
  "cargo xwin --version") [ -f "$bin/cargo-xwin" ] || exit 101; cat "$bin/cargo-xwin" ;;
  "cargo install cargo-xwin --version ="*) v="${4#=}"; echo "cargo-xwin $v" >"$bin/cargo-xwin" ;;
  "cargo xwin check "* | "cargo xwin clippy "*)
    mkdir -p "$XWIN_CACHE_DIR/xwin"
    printf 'Microsoft.VC.%s.CRT.x64.Desktop\nWin11SDK_%s_headers\n' "$XWIN_CRT_VERSION" "$XWIN_SDK_VERSION" >"$XWIN_CACHE_DIR/xwin/DONE"
    [ -z "${DIRTY:-}" ] || echo changed >>"$DIRTY" ;;
  *) exit 101 ;;
esac
EOS

# A box: PATH is its bin/ alone, so no rustup or cargo of the host's is found.
box() { # <case>
  c="$1"
  root="$tmp/$c/repo"
  local b="$tmp/$c/bin" t
  mkdir -p "$b" "$tmp/$c/home" "$tmp/$c/llvm" "$root/pill/scripts/ci" "$root/pill/crates/node" "$root/pill/desktop/scripts"
  for t in bash sh env dirname mkdir sed head awk cut grep cat cp ln chmod mktemp rm diff git; do ln -s "$(command -v "$t")" "$b/$t"; done
  cp "$here/ci/check-windows-msvc.sh" "$here/ci/setup-rust.sh" "$here/ci/apt-install.sh" "$root/pill/scripts/ci/"
  : >"$root/Cargo.toml"; : >"$root/pill/Cargo.toml"; : >"$root/pill/desktop/Cargo.toml"
  printf '[toolchain]\n# The pin.\nchannel = "1.2.3"\ncomponents = ["rustfmt", "clippy"]\n' >"$root/rust-toolchain.toml"
  printf '#!/bin/sh\nexit 0\n' | exe "$root/pill/desktop/scripts/placeholders.sh"
  printf '#!/bin/sh\n[ "$1" = -dumpversion ] && echo 19.1.1 || echo "clang 19.1.1"\n' | exe "$tmp/$c/llvm/clang"
  # Every package is there: apt-install.sh asks, and installs nothing.
  printf '#!/bin/sh\necho "dpkg-query $*" >>"$BOX/log"\necho "install ok installed"\n' | exe "$b/dpkg-query"
  # The box's own Rust, with no cargo-xwin.
  for t in cargo rustc; do
    printf '#!/bin/sh\necho "standalone %s: $*" >>"$BOX/log"\nexit 101\n' "$t" | exe "$b/$t"
  done
  # Gives rustup-init for sh.rustup.rs, and nothing else.
  exe "$b/curl" <<'EOS'
#!/bin/sh
echo "curl $*" >>"$BOX/log"
case " $* " in *" https://sh.rustup.rs "*) ;; *) exit 22 ;; esac
while [ "$#" -gt 0 ]; do [ "$1" != -o ] || { cp "$KIT/init" "$2"; exit; }; shift; done
exit 2
EOS
  (cd "$root" && git init -q . && git add -A) || bad "$c: no repository"
}
exe "$kit/init" <<'EOS'
#!/bin/sh
echo "rustup-init $*" >>"$BOX/log"
mkdir -p "$CARGO_HOME/bin"
cp "$KIT/rustup" "$CARGO_HOME/bin/rustup"
cp "$KIT/proxy" "$CARGO_HOME/bin/cargo"
cp "$KIT/proxy" "$CARGO_HOME/bin/rustc"
printf 'export PATH="%s:$PATH"\n' "$CARGO_HOME/bin" >"$CARGO_HOME/env"
EOS
cd_to=
run() { # [NAME=value]... -- [args]...: from $cd_to, else the repository
  local vars=()
  while [ "$1" != -- ]; do vars+=("$1"); shift; done
  shift
  : >"$tmp/$c/log"; : >"$tmp/$c/rustup.env"
  got=0
  (cd "${cd_to:-$root}" && env -i PATH="$tmp/$c/bin" HOME="$tmp/$c/home" BOX="$tmp/$c" KIT="$kit" PILL_LLVM_BIN="$tmp/$c/llvm" \
    ${vars[@]+"${vars[@]}"} bash "$root/pill/scripts/ci/check-windows-msvc.sh" "$@") >"$tmp/$c/out" 2>"$tmp/$c/err" || got=$?
}
rustup_dir() { # a rustup already on PATH, its toolchain in place
  mkdir -p "$tmp/$c/home/.rustup/toolchains/1.2.3"
  cp "$kit/rustup" "$tmp/$c/bin/rustup"
  cp "$kit/proxy" "$tmp/$c/bin/cargo"
  cp "$kit/proxy" "$tmp/$c/bin/rustc"
}

# 1. No rustup, a standalone Rust first on PATH.
box bootstrap
run -- --clippy
log="$tmp/$c/log"
exits "no rustup: green" 0
has "no rustup: says it is green" "$tmp/$c/out" "green for $target"
has "no rustup: rustup is fetched" "$log" "https://sh.rustup.rs"
has "no rustup: the pin, whole, with the Windows target" "$log" \
  "rustup toolchain install 1.2.3 --profile minimal --no-self-update --component rustfmt --component clippy --target $target"
has "no rustup: into \$HOME's homes" "$tmp/$c/rustup.env" "RUSTUP_HOME=$tmp/$c/home/.rustup CARGO_HOME=$tmp/$c/home/.cargo"
hasnt "no rustup: the box's own cargo and rustc are never run" "$log" "standalone"
hasnt "no rustup: no cargo or rustc runs without a toolchain" "$log" "no toolchain"
has "no rustup: the rustc it reports is rustup's" "$tmp/$c/out" "== rustc 1.2.3 (managed)"
has "no rustup: cargo-xwin is installed by rustup's cargo" "$log" "managed cargo 1.2.3: install cargo-xwin --version =$(pin CARGO_XWIN_VERSION) --locked --force"
has "no rustup: it checks" "$log" "managed cargo 1.2.3: xwin check --locked --target $target"
has "no rustup: --clippy lints" "$log" "managed cargo 1.2.3: xwin clippy --locked --target $target"
has "no rustup: apt-install.sh is asked for Clang 19" "$log" "clang-19"

# 2. The same box again: rustup is there now, by ~/.cargo/env.
run -- --clippy
exits "a second run: green" 0
hasnt "a second run: fetches nothing" "$log" "curl"
has "a second run: the short way" "$log" "rustup target add $target"
hasnt "a second run: cargo-xwin is kept" "$log" "install cargo-xwin"

# 3. From another folder, with no --clippy: still whole, still found.
box elsewhere
cd_to="$tmp/$c/home"; run --; cd_to=
log="$tmp/$c/log"
exits "from another folder: green" 0
hasnt "from another folder: no cargo or rustc runs without a toolchain" "$log" "no toolchain"
has "with no --clippy: rust-toolchain.toml's components all the same" "$log" "--component rustfmt --component clippy"
hasnt "with no --clippy: no lint" "$log" "xwin clippy"

# 4. RUSTUP_TOOLCHAIN and homes given: those, not the file's or $HOME's.
box given
run RUSTUP_TOOLCHAIN=1.9.9 RUSTUP_HOME="$tmp/$c/sys/rustup" CARGO_HOME="$tmp/$c/sys/cargo" --
log="$tmp/$c/log"
exits "RUSTUP_TOOLCHAIN and homes given: green" 0
has "RUSTUP_TOOLCHAIN is the toolchain installed" "$log" "rustup toolchain install 1.9.9 "
has "the given homes are used" "$tmp/$c/rustup.env" "RUSTUP_HOME=$tmp/$c/sys/rustup CARGO_HOME=$tmp/$c/sys/cargo"
hasnt "the given homes: the box's own cargo is never run" "$log" "standalone"
if [ -e "$tmp/$c/home/.cargo" ] || [ -e "$tmp/$c/home/.rustup" ]; then bad "homes were made in \$HOME too"; else ok "no homes are made in \$HOME"; fi

# 5. Homes it cannot write: $HOME's instead. (root writes anything.)
if [ "$(id -u)" = 0 ]; then
  echo "skip unwritable homes (running as root)"
else
  box unwritable
  mkdir -p "$tmp/$c/sys/rustup" "$tmp/$c/sys/cargo"
  chmod 555 "$tmp/$c/sys/rustup" "$tmp/$c/sys/cargo"
  run RUSTUP_HOME="$tmp/$c/sys/rustup" CARGO_HOME="$tmp/$c/sys/cargo" --
  exits "homes it cannot write: green" 0
  has "homes it cannot write: \$HOME's instead" "$tmp/$c/rustup.env" "RUSTUP_HOME=$tmp/$c/home/.rustup CARGO_HOME=$tmp/$c/home/.cargo"
  hasnt "homes it cannot write: the box's own cargo is never run" "$tmp/$c/log" "standalone"
fi

# 6. rustup on PATH: the target and clippy added, no bootstrap.
box fast; rustup_dir
run -- --clippy
log="$tmp/$c/log"
exits "rustup there: green" 0
has "rustup there: adds the target" "$log" "rustup target add $target"
has "rustup there: adds clippy" "$log" "rustup component add clippy"
hasnt "rustup there: installs no toolchain" "$log" "toolchain install"
hasnt "rustup there: fetches nothing" "$log" "curl"
box fast-plain; rustup_dir
run --
exits "rustup there, no --clippy: green" 0
hasnt "rustup there, no --clippy: adds no clippy" "$tmp/$c/log" "component add"

# 7. No rustup and no toolchain named: stops before it fetches anything.
for how in missing unpinned; do
  box "nopin-$how"
  if [ "$how" = missing ]; then rm "$root/rust-toolchain.toml"; else printf '[toolchain]\n' >"$root/rust-toolchain.toml"; fi
  run --
  exits "toolchain $how: exit 2" 2
  has "toolchain $how: says so" "$tmp/$c/err" "no RUSTUP_TOOLCHAIN or channel in $root/rust-toolchain.toml"
  hasnt "toolchain $how: fetches nothing" "$tmp/$c/log" "curl"
done

# 8. rustup does not install: the run ends there.
box nonet
printf '#!/bin/sh\nexit 6\n' | exe "$tmp/$c/bin/curl"
run --
if [ "$got" != 0 ]; then ok "rustup cannot be fetched: fails"; else bad "rustup cannot be fetched: exit 0"; fi
hasnt "rustup cannot be fetched: checks nothing" "$tmp/$c/log" "xwin"

# 9. --no-setup: what is there, or exit 2.
box nosetup
run -- --no-setup
exits "--no-setup with no cargo-xwin: exit 2" 2
has "--no-setup: says which cargo-xwin it wants" "$tmp/$c/err" "not the pinned $(pin CARGO_XWIN_VERSION)"
for w in curl rustup dpkg-query install; do hasnt "--no-setup: no $w" "$tmp/$c/log" "$w"; done
if [ -e "$tmp/$c/home/.cargo" ] || [ -e "$tmp/$c/home/.rustup" ]; then bad "--no-setup made a home"; else ok "--no-setup makes no home"; fi

# 10. A run that changes a tracked file fails.
box dirty
run DIRTY="$root/Cargo.toml" --
exits "a changed tracked file: exit 1" 1
has "a changed tracked file: says so" "$tmp/$c/err" "the run changed tracked files"

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
