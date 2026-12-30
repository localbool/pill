#!/usr/bin/env bash
# Tests of scripts/rust-toolchain-ensure.sh (and boat-rust-tools.sh running
# it) against a stand-in rustup that keeps a rustup home on disk: a whole
# toolchain is left alone with no install; a missing one is installed once
# with the pinned components (--profile minimal, --no-self-update); a half
# installed one, as a boat.dev sandbox came up with (rustup's recovery
# failing with os error 39), is removed and installed again, by `rustup
# toolchain uninstall` or, when that fails on the same conflict, by removing
# its folders and update hash, with rustup's tmp folder cleared; an install
# that leaves a component out is redone; one that never works stops after
# three tries (exit 1); RUSTUP_TOOLCHAIN wins over rust-toolchain.toml, its
# components with it (CI's component-less toolchain is whole as it is); a
# path toolchain is left to rustup; an rm that fails (a home this job cannot
# write) is said and the tries go on; a RUSTUP_HOME with no toolchains/ has
# its tmp left alone; the repository's own rust-toolchain.toml is read by
# default; no rustup, or no toolchain named anywhere, does nothing; a bad
# name is refused. Offline; runs under macOS's /bin/bash 3.2 too.
#
#   bash pill/scripts/tests/rust-toolchain-ensure.sh
set -uo pipefail
unset BASH_ENV RUSTUP_TOOLCHAIN
bash_bin="$(command -v "${BASH:-bash}")"
here="$(cd "$(dirname "$0")/.." && pwd)"
script="$here/rust-toolchain-ensure.sh"
tools="$here/boat-rust-tools.sh"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-toolchain-ensure-test.XXXXXX")" || exit 1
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
lacks() { # <name> <file> <fixed string>
  if grep -qF -- "$3" "$2" 2>/dev/null; then bad "$1: '$3' in $(basename "$2")"; else ok "$1"; fi
}
count() { # <name> <file> <fixed string> <times>
  local n
  n="$(grep -cF -- "$3" "$2" 2>/dev/null)"
  if [ "${n:-0}" = "$4" ]; then ok "$1"; else bad "$1: '$3' ${n:-0} times in $(basename "$2"), not $4"; fi
}
status() { # <name> <want> <got> <stderr file>
  if [ "$3" = "$2" ]; then ok "$1"; else bad "$1: exit $3, not $2: $(cat "$4" 2>/dev/null)"; fi
}

# The stand-in rustup. A toolchain is $RUSTUP_HOME/toolchains/<name>-<host>:
# whole with a `whole` file in it, half installed with a `partial` one (an
# install then fails as rustup's recovery did, leaving tmp behind), its
# components one per line in `components`. FAIL_INSTALLS (a file holding a
# count) fails that many installs first, as a network that will not answer;
# DROP_CLIPPY makes the first install leave clippy out; UNINSTALL_FAILS fails
# every uninstall on the conflict.
mock="$tmp/mock-bin"
mkdir -p "$mock"
cat >"$mock/rustup" <<'EOF'
#!/bin/sh
host=x86_64-unknown-linux-gnu
printf '%s\n' "$*" >>"$RUSTUP_LOG"
tc() { case "$1" in *-"$host") echo "$1" ;; *) echo "$1-$host" ;; esac; }
case "$1 $2" in
  "show home") echo "$RUSTUP_HOME"; exit 0 ;;
  "show "*) echo "Default host: $host"; echo "rustup home:  $RUSTUP_HOME"; exit 0 ;;
  "run "*)
    d="$RUSTUP_HOME/toolchains/$(tc "$2")"
    [ -f "$d/whole" ] || { echo "error: toolchain '$2' is not installed" >&2; exit 1; }
    echo "$3 1.100.1 (stand-in)"; exit 0 ;;
  "component list")
    d="$RUSTUP_HOME/toolchains/$(tc "$4")"
    [ -d "$d" ] || exit 1
    cat "$d/components" 2>/dev/null; exit 0 ;;
  "toolchain uninstall")
    if [ -n "${UNINSTALL_FAILS:-}" ]; then
      echo "error: failed to uninstall: Directory not empty (os error 39)" >&2; exit 1
    fi
    rm -rf "$RUSTUP_HOME/toolchains/$(tc "$3")"; rm -f "$RUSTUP_HOME/update-hashes/$(tc "$3")"; exit 0 ;;
  "toolchain install")
    name="$3"; d="$RUSTUP_HOME/toolchains/$(tc "$name")"
    if [ -f "$d/partial" ]; then
      echo "info: recovering from a partially installed toolchain" >&2
      mkdir -p "$RUSTUP_HOME/tmp/abc_dir/bk"
      echo "error: could not rename 'component' file: Directory not empty (os error 39)" >&2
      exit 1
    fi
    if [ -f "${FAIL_INSTALLS:-/nonexistent}" ]; then
      n="$(cat "$FAIL_INSTALLS")"
      if [ "$n" -gt 0 ]; then echo $((n - 1)) >"$FAIL_INSTALLS"; echo "error: could not download" >&2; exit 1; fi
    fi
    mkdir -p "$d" "$RUSTUP_HOME/update-hashes"
    : >"$d/whole"; : >"$RUSTUP_HOME/update-hashes/$(tc "$name")"
    { echo "cargo-$host"; echo "rust-std-$host"; echo "rustc-$host"; } >"$d/components"
    shift 3
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --component ]; then
        if [ "$2" = clippy ] && [ -n "${DROP_CLIPPY:-}" ] && [ ! -f "$RUSTUP_HOME/.dropped" ]; then
          : >"$RUSTUP_HOME/.dropped"
        else
          echo "$2-$host" >>"$d/components"
        fi
        shift
      fi
      shift
    done
    exit 0 ;;
esac
echo "stand-in rustup: unexpected $*" >&2
exit 3
EOF
chmod +x "$mock/rustup"

# A stand-in rm that fails on anything under a rustup home's toolchains/ or
# update-hashes/, as a home this job cannot write does (root or not), and
# passes everything else to the real rm.
real_rm="$(command -v rm)"
rmfail="$tmp/rm-fails-bin"
mkdir -p "$rmfail"
# shellcheck disable=SC2016 # the stand-in's own $@ and $a, unexpanded
{
  echo '#!/bin/sh'
  echo 'for a in "$@"; do'
  echo '  case "$a" in */toolchains/* | */update-hashes/*) echo "rm: cannot remove $a: Permission denied" >&2; exit 1 ;; esac'
  echo 'done'
  echo "exec '$real_rm' \"\$@\""
} >"$rmfail/rm"
chmod +x "$rmfail/rm"

toml="$tmp/rust-toolchain.toml"
printf '[toolchain]\n# a comment\nchannel = "1.100.1"\ncomponents = ["rustfmt", "clippy"]\n' >"$toml"

case_n=0
# run <rustup home setup: whole|partial|none> [VAR=value...]: runs the script
# in a fresh home; sets $d (its folder), $log, $err; returns its status.
run() {
  local setup="$1"; shift
  case_n=$((case_n + 1))
  d="$tmp/case$case_n"
  mkdir -p "$d/home/toolchains" "$d/home/tmp" "$d/home/update-hashes" "$d/user"
  local t="$d/home/toolchains/1.100.1-x86_64-unknown-linux-gnu"
  case "$setup" in
    whole) mkdir -p "$t"; : >"$t/whole"; printf 'cargo-x\nrust-std-x\nrustfmt-x86_64-unknown-linux-gnu\nclippy-x86_64-unknown-linux-gnu\n' >"$t/components" ;;
    partial) mkdir -p "$t/share/doc" "$t/lib/rustlib" "$d/home/downloads"; : >"$t/partial"; : >"$t/lib/rustlib/libaddr2line-8a038b7c45db2de3.rlib"; : >"$d/home/update-hashes/1.100.1-x86_64-unknown-linux-gnu"; mkdir -p "$d/home/tmp/old_dir/bk"; : >"$d/home/downloads/abc.partial"; : >"$d/home/downloads/kept" ;;
    # whole, with more components after the pinned ones than a pipe holds.
    many-whole) mkdir -p "$t"; : >"$t/whole"; awk 'BEGIN { print "rustfmt-x86_64-unknown-linux-gnu"; print "clippy-x86_64-unknown-linux-gnu"; for (i = 0; i < 20000; i++) print "another-component-" i "-x86_64-unknown-linux-gnu" }' >"$t/components" ;;
    # whole, as CI's setup-rust.sh leaves it: minimal, no rustfmt or clippy.
    bare-whole) mkdir -p "$t"; : >"$t/whole"; printf 'cargo-x\nrust-std-x\nrustc-x\n' >"$t/components" ;;
    # not a rustup home (RUSTUP_HOME=$HOME or /): no toolchains/, a tmp of its own.
    not-home) rmdir "$d/home/toolchains"; : >"$d/home/tmp/keep"; mkdir -p "$d/home/downloads"; : >"$d/home/downloads/mine.partial" ;;
  esac
  log="$d/rustup.log" err="$d/err"
  : >"$log"
  env HOME="$d/user" RUSTUP_HOME="$d/home" RUSTUP_LOG="$log" PATH="$mock:$PATH" \
    PILL_RUST_TOOLCHAIN_FILE="$toml" "$@" "$bash_bin" "$script" >"$d/out" 2>"$err"
}

run whole; status "a whole toolchain: exit 0" 0 $? "$err"
lacks "a whole toolchain: no install" "$log" "toolchain install"
lacks "a whole toolchain: no uninstall" "$log" "toolchain uninstall"
has "a whole toolchain: says so" "$err" "1.100.1 is whole"
has "a whole toolchain: std is built on (a static library is checked)" "$log" "run 1.100.1 rustc --edition 2021 --crate-type staticlib"

run many-whole; status "a whole toolchain of many components: exit 0" 0 $? "$err"
lacks "a whole toolchain of many components: left alone" "$log" "toolchain uninstall"
lacks "a whole toolchain of many components: no install" "$log" "toolchain install"

run none; status "no toolchain: exit 0" 0 $? "$err"
count "no toolchain: installed once" "$log" "toolchain install" 1
has "no toolchain: pinned components, minimal, no self-update" "$log" "toolchain install 1.100.1 --profile minimal --no-self-update --component rustfmt --component clippy"
has "no toolchain: says it is whole" "$err" "installed whole on try 1"

run partial; status "half installed: exit 0" 0 $? "$err"
count "half installed: installed twice (the failed recovery, then clean)" "$log" "toolchain install" 2
has "half installed: uninstalled" "$log" "toolchain uninstall 1.100.1"
if [ -f "$d/home/toolchains/1.100.1-x86_64-unknown-linux-gnu/whole" ] && [ ! -f "$d/home/toolchains/1.100.1-x86_64-unknown-linux-gnu/partial" ]; then ok "half installed: now whole"; else bad "half installed: not whole: $(ls "$d/home/toolchains/"*)"; fi
if [ -z "$(ls -A "$d/home/tmp")" ]; then ok "half installed: rustup's tmp cleared"; else bad "half installed: tmp left: $(ls -A "$d/home/tmp")"; fi
if [ ! -e "$d/home/downloads/abc.partial" ] && [ -e "$d/home/downloads/kept" ]; then ok "half installed: partial downloads cleared, nothing else"; else bad "half installed: downloads: $(ls -A "$d/home/downloads")"; fi
has "half installed: says why" "$err" "not whole after try 1; removing it"

run partial UNINSTALL_FAILS=1; status "half installed, uninstall fails: exit 0" 0 $? "$err"
has "half installed, uninstall fails: says it removes the folders" "$err" "could not uninstall 1.100.1; removing its folders"
if [ -f "$d/home/toolchains/1.100.1-x86_64-unknown-linux-gnu/whole" ] && [ ! -e "$d/home/toolchains/1.100.1-x86_64-unknown-linux-gnu/lib/rustlib/libaddr2line-8a038b7c45db2de3.rlib" ]; then ok "half installed, uninstall fails: folders replaced, whole"; else bad "half installed, uninstall fails: $(find "$d/home/toolchains")"; fi

run none DROP_CLIPPY=1; status "an install that leaves clippy out: exit 0" 0 $? "$err"
count "an install that leaves clippy out: redone" "$log" "toolchain install" 2
if grep -q '^clippy-' "$d/home/toolchains/1.100.1-x86_64-unknown-linux-gnu/components"; then ok "an install that leaves clippy out: clippy there"; else bad "an install that leaves clippy out: no clippy"; fi

echo 99 >"$tmp/fails"
run none FAIL_INSTALLS="$tmp/fails"; status "installs that never work: exit 1" 1 $? "$err"
count "installs that never work: three tries" "$log" "toolchain install" 3
has "installs that never work: says so" "$err" "still not whole after 3 tries"

echo 1 >"$tmp/fails"
run none FAIL_INSTALLS="$tmp/fails"; status "one failed download: exit 0" 0 $? "$err"
has "one failed download: whole on try 2" "$err" "installed whole on try 2"

run none RUSTUP_TOOLCHAIN=1.99.0; status "RUSTUP_TOOLCHAIN: exit 0" 0 $? "$err"
has "RUSTUP_TOOLCHAIN wins over the file" "$log" "toolchain install 1.99.0 --profile minimal --no-self-update"
lacks "RUSTUP_TOOLCHAIN: the file's components are not pinned with it" "$log" "--component"

# CI: setup-rust.sh installed RUSTUP_TOOLCHAIN minimal, with no components.
run bare-whole RUSTUP_TOOLCHAIN=1.100.1; status "CI's minimal toolchain under RUSTUP_TOOLCHAIN: exit 0" 0 $? "$err"
lacks "CI's minimal toolchain under RUSTUP_TOOLCHAIN: no install" "$log" "toolchain install"
lacks "CI's minimal toolchain under RUSTUP_TOOLCHAIN: no uninstall" "$log" "toolchain uninstall"
has "CI's minimal toolchain under RUSTUP_TOOLCHAIN: whole" "$err" "1.100.1 is whole"
# The same toolchain from the file still needs the file's components.
run bare-whole; status "a minimal toolchain from the file: exit 0" 0 $? "$err"
has "a minimal toolchain from the file: its components installed" "$log" "toolchain install 1.100.1 --profile minimal --no-self-update --component rustfmt --component clippy"

# Path toolchains are rustup's: nothing checked, installed or removed.
for p in /opt/rust/custom ../etc '1.100.1/x'; do
  run partial RUSTUP_TOOLCHAIN="$p"; status "path toolchain '$p': exit 0" 0 $? "$err"
  has "path toolchain '$p': left to rustup" "$err" "is a path; left to rustup"
  lacks "path toolchain '$p': nothing installed" "$log" "toolchain install"
  lacks "path toolchain '$p': nothing uninstalled" "$log" "toolchain uninstall"
  if [ -f "$d/home/toolchains/1.100.1-x86_64-unknown-linux-gnu/partial" ] && [ -d "$d/home/tmp/old_dir" ]; then ok "path toolchain '$p': nothing removed"; else bad "path toolchain '$p': the home was touched"; fi
done

# Names that are neither a toolchain nor a path are still refused.
for n in .. -x 'a b' '1.100.1\x'; do
  run partial RUSTUP_TOOLCHAIN="$n"; status "a bad toolchain name '$n': exit 2" 2 $? "$err"
  lacks "a bad toolchain name '$n': nothing installed" "$log" "toolchain install"
  if [ -f "$d/home/toolchains/1.100.1-x86_64-unknown-linux-gnu/partial" ]; then ok "a bad toolchain name '$n': nothing removed"; else bad "a bad toolchain name '$n': the home was touched"; fi
done

# A rustup home this job cannot write: rm fails, uninstall fails; the script
# says so on every try and stops after three (exit 1), never mid-way.
run partial UNINSTALL_FAILS=1 PATH="$rmfail:$mock:$PATH"; status "an unwritable rustup home: exit 1" 1 $? "$err"
count "an unwritable rustup home: three tries" "$log" "toolchain install" 3
count "an unwritable rustup home: says it could not remove, each try" "$err" "could not remove $d/home/toolchains/1.100.1" 3
has "an unwritable rustup home: says so at the end" "$err" "still not whole after 3 tries"

# RUSTUP_HOME that is not a rustup home ($HOME, /): its tmp is not emptied.
echo 99 >"$tmp/fails"
run not-home FAIL_INSTALLS="$tmp/fails"; status "not a rustup home: exit 1" 1 $? "$err"
if [ -e "$d/home/tmp/keep" ] && [ -e "$d/home/downloads/mine.partial" ]; then ok "not a rustup home: its tmp and downloads left alone"; else bad "not a rustup home: tmp $(ls -A "$d/home/tmp"), downloads $(ls -A "$d/home/downloads")"; fi
has "not a rustup home: says so" "$err" "not a rustup home, its tmp is left alone"

run none PILL_RUST_TOOLCHAIN_FILE="$tmp/missing.toml"; status "no file, no RUSTUP_TOOLCHAIN: exit 0" 0 $? "$err"
lacks "no file, no RUSTUP_TOOLCHAIN: nothing installed" "$log" "toolchain install"

# The repository's own rust-toolchain.toml, found from the script's path.
repo_channel="$(sed -n 's/^channel = "\(.*\)"/\1/p' "$here/../../rust-toolchain.toml")"
case_n=$((case_n + 1)); d="$tmp/case$case_n"; mkdir -p "$d/home" "$d/user"; log="$d/rustup.log"; : >"$log"
env -u PILL_RUST_TOOLCHAIN_FILE HOME="$d/user" RUSTUP_HOME="$d/home" RUSTUP_LOG="$log" PATH="$mock:$PATH" "$bash_bin" "$script" >/dev/null 2>"$d/err"
status "the repository's rust-toolchain.toml: exit 0" 0 $? "$d/err"
has "the repository's rust-toolchain.toml: its channel and components" "$log" "toolchain install $repo_channel --profile minimal --no-self-update --component rustfmt --component clippy"

# No rustup at all (PATH without one, no ~/.cargo/env).
case_n=$((case_n + 1)); d="$tmp/case$case_n"; mkdir -p "$d/user" "$d/bin"
env HOME="$d/user" PATH="$d/bin" "$bash_bin" "$script" >/dev/null 2>"$d/err"
status "no rustup: exit 0" 0 $? "$d/err"
has "no rustup: says so" "$d/err" "no rustup here"

# boat-rust-tools.sh runs it, with its tools already at their pins.
case_n=$((case_n + 1)); d="$tmp/case$case_n"
mkdir -p "$d/user/.local/bin" "$d/shims" "$d/home"; log="$d/rustup.log"; : >"$log"
printf '#!/bin/sh\necho "sccache 0.21.0"\n' >"$d/user/.local/bin/sccache"
printf '#!/bin/sh\necho "cargo-nextest 0.9.152 (stand-in)"\n' >"$d/user/.local/bin/cargo-nextest"
printf '#!/bin/sh\necho "mold 2.40.0 (stand-in)"\n' >"$d/shims/mold"
printf '#!/bin/sh\necho "rsync  version 3.2.7  protocol version 31"\n' >"$d/shims/rsync"
printf '#!/bin/sh\necho "zstd 1.5.7 (stand-in)"\n' >"$d/shims/zstd"
# shellcheck disable=SC2016 # the stand-in's own $1, unexpanded
printf '#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo "Linux x86_64" ;; esac\n' >"$d/shims/uname"
chmod +x "$d/user/.local/bin/"* "$d/shims/"*
env HOME="$d/user" RUSTUP_HOME="$d/home" RUSTUP_LOG="$log" PATH="$d/shims:$mock:$PATH" \
  PILL_RUST_TOOLCHAIN_FILE="$toml" "$bash_bin" "$tools" >"$d/out" 2>"$d/err"
status "boat-rust-tools.sh: exit 0" 0 $? "$d/err"
has "boat-rust-tools.sh: puts the toolchain in place" "$log" "toolchain install 1.100.1 --profile minimal"
has "boat-rust-tools.sh: still sums up its tools" "$d/out" "cargo-nextest 0.9.152"

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
