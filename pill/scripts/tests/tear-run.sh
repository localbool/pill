#!/usr/bin/env bash
# Tests of pill/scripts/tear-run.sh, offline: a stand-in `tear` that logs its
# arguments, TEAR_NO_NAMESPACES and PATH (and answers `det exec`, the
# namespace probe, as a container that allows or denies unshare() would), a
# stand-in `uname` and Bun, and a PATH of only the tools the script needs, so
# nothing here depends on the real tear, Bun or the host's kernel. Checks:
# every argument reaches tear as given and tear's exit code comes back; the
# probe's EPERM adds --no-namespaces to `tear test` (once) and exports
# TEAR_NO_NAMESPACES=1; TEAR_NO_NAMESPACES=1 or --no-namespaces skip the
# probe; another probe failure, TEAR_RUN_PROBE=0 and a non-Linux host leave
# the run alone; tear found from the working directory, from a path argument
# or on PATH, else exit 3; Bun from ~/.bun/bin put first on PATH, else exit 3
# for `tear test`; an unmatched glob dropped, and --allow-empty a pass;
# nothing after `--` and no option's value filtered; a launcher that cannot
# answer --version (its native binary missing) exit 3, another version
# warned about; the walk up stopping at a repository's root; which install
# ran told apart by its own path; HOME unset with no Bun exit 3; view,
# --explore and dev servers' values kept, --pins a value in pin and a switch
# in export; `init`'s, `det exec`'s (--vpid's too) and `det env`'s values
# kept; the launcher search and the --no-namespaces scan stopping at `--`
# and skipping options' values.
#
#   bash pill/scripts/tests/tear-run.sh
#   /bin/bash pill/scripts/tests/tear-run.sh   # macOS's bash 3.2
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
# Each step fails closed before the trap is set: bash 3.2's `cd ""` succeeds
# where it is, so a failed mktemp would make tmp this folder, and the trap
# remove it.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-tear-run-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
tmp="$(cd "$tmp" && pwd -P)" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
# A copy of the script in a tree of its own: its last fallback (pill/client/sync
# and pill/client/app beside pill/scripts) then finds only what a case puts there,
# never this checkout's own `npm ci`.
mkdir -p "$tmp/repo/pill/scripts"
cp "$here/tear-run.sh" "$tmp/repo/pill/scripts/tear-run.sh"
script="$tmp/repo/pill/scripts/tear-run.sh"
failed=0 passed=0

ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
is() { # <name> <got> <want>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: '$2', not '$3'"; fi
}
says_text() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then ok "$1"; else bad "$1: '$3' not in $(basename "$2"): $(tail -n 5 "$2" | tr '\n' ' ')"; fi
}

# A PATH of only what tear-run.sh runs (no real tear, bun or uname).
tools="$tmp/tools"
mkdir -p "$tools"
for t in dirname mktemp grep rm cat mkdir; do
  p="$(command -v "$t")" || { echo "tear-run tests: $t is needed" >&2; exit 1; }
  ln -s "$p" "$tools/$t"
done

# The stand-in uname: Linux unless FAKE_UNAME says otherwise.
fakes="$tmp/fakes"
mkdir -p "$fakes"
cat >"$fakes/uname" <<'EOF'
#!/bin/sh
echo "${FAKE_UNAME:-Linux}"
EOF
# The stand-in tear. `det exec` is the probe: FAKE_PROBE=eperm answers as a
# container denying unshare(), other a failure of another kind. Anything else
# logs its arguments (one a line), TEAR_NO_NAMESPACES and PATH, and exits
# FAKE_EXIT.
# `--version` (asked first, of every run) answers "tear \$FAKE_VERSION" (0.4.0
# unless given), or fails as a launcher missing its native binary when
# FAKE_NATIVE=missing. Every call logs its own path (\$0) to \$LOG.self, so a
# case can tell which of two installs ran.
cat >"$fakes/tear" <<EOF
#!$BASH
printf '%s\n' "\$0" >"\$LOG.self"
if [ "\${1:-}" = --version ]; then
  if [ "\${FAKE_NATIVE:-ok}" = missing ]; then
    echo "tear: the native binary @anomaly/tear-cli-linux-x64 is not installed" >&2
    exit 1
  fi
  : >"\$LOG"
  for a in "\$@"; do printf '%s\n' "\$a" >>"\$LOG"; done
  printf 'NS=%s\n' "\${TEAR_NO_NAMESPACES:-}" >"\$LOG.env"
  printf 'PATH=%s\n' "\$PATH" >>"\$LOG.env"
  echo "tear \${FAKE_VERSION:-0.4.0}"
  exit 0
fi
if [ "\${1:-}" = det ] && [ "\${2:-}" = exec ] && [ "\${3:-}" = -- ] && [ "\${4:-}" = true ] && [ \$# = 4 ]; then
  echo probe >>"\$LOG.probe"
  case "\${FAKE_PROBE:-ok}" in
    eperm) echo "tear-det: unshare() was denied; namespace isolation is unavailable here" >&2; exit 1 ;;
    other) echo "tear-det: something else broke" >&2; exit 1 ;;
  esac
  exit 0
fi
: >"\$LOG"
for a in "\$@"; do printf '%s\n' "\$a" >>"\$LOG"; done
printf 'NS=%s\n' "\${TEAR_NO_NAMESPACES:-}" >"\$LOG.env"
printf 'PATH=%s\n' "\$PATH" >>"\$LOG.env"
exit "\${FAKE_EXIT:-0}"
EOF
chmod +x "$fakes/uname" "$fakes/tear"
mkdir -p "$tmp/bin-uname"
ln -s "$fakes/uname" "$tmp/bin-uname/uname"

# A home with Bun in ~/.bun/bin, and one without.
mkdir -p "$tmp/home-bun/.bun/bin" "$tmp/home-nobun"
printf '#!/bin/sh\nexit 0\n' >"$tmp/home-bun/.bun/bin/bun"
chmod +x "$tmp/home-bun/.bun/bin/bun"

# A package with tear installed, and a test file in it.
pkg="$tmp/pkg"
mkdir -p "$pkg/node_modules/.bin" "$pkg/test"
ln -s "$fakes/tear" "$pkg/node_modules/.bin/tear"
: >"$pkg/test/smoke.tear.ts"
# A folder with no tear anywhere above it (tmp itself has none).
mkdir -p "$tmp/bare"

LOG="$tmp/log"
export LOG
reset_log() { rm -f "$LOG" "$LOG.env" "$LOG.probe" "$LOG.self"; }
self() { cat "$LOG.self" 2>/dev/null; }
logged() { [ -f "$LOG" ] || return 0; tr '\n' ' ' <"$LOG" | sed 's/ $//'; }
env_of() { grep "^$1=" "$LOG.env" 2>/dev/null | sed "s/^$1=//"; }
probes() { if [ -f "$LOG.probe" ]; then wc -l <"$LOG.probe" | tr -d ' '; else echo 0; fi; }

# run <dir> [VAR=value ...] -- <args...>: tear-run.sh from <dir> with a clean
# environment (HOME with Bun, the stand-in uname, tear given by TEAR_RUN_TEAR
# unless the caller says otherwise).
run() {
  local dir="$1"; shift
  local envs=()
  while [ "$1" != -- ]; do envs+=("$1"); shift; done
  shift
  reset_log
  (cd "$dir" && env -i HOME="$tmp/home-bun" PATH="$tmp/bin-uname:$tools" LOG="$LOG" TMPDIR="$tmp" \
    TEAR_RUN_TEAR="$fakes/tear" ${envs[@]+"${envs[@]}"} "$BASH" "$script" "$@") >"$tmp/out" 2>"$tmp/err"
  echo $? >"$tmp/code"
}
code() { cat "$tmp/code"; }

# --- arguments and exit codes -------------------------------------------
run "$pkg" -- test test/smoke.tear.ts --runs 200 --seed 7 --json --replay tpbt1_AbC-_9 --twice
is "every argument reaches tear as given" "$(logged)" "test test/smoke.tear.ts --runs 200 --seed 7 --json --replay tpbt1_AbC-_9 --twice"
is "a run that passes exits 0" "$(code)" 0
is "unshare allowed: TEAR_NO_NAMESPACES left unset" "$(env_of NS)" ""
is "unshare allowed: the probe ran once" "$(probes)" 1
is "nothing of the script's own on stdout (--json stays tear's)" "$(cat "$tmp/out")" ""

run "$pkg" FAKE_EXIT=1 -- test test/smoke.tear.ts --plant-bug
is "tear's exit 1 (a failure found) comes back" "$(code)" 1
run "$pkg" FAKE_EXIT=2 -- test test/smoke.tear.ts
is "tear's exit 2 (inconclusive) comes back" "$(code)" 2

run "$pkg" --
is "no arguments: tear runs with none (no unbound array under set -u)" "$(code)" 0
is "no arguments: none passed" "$(logged)" ""

# --- namespaces ---------------------------------------------------------
run "$pkg" FAKE_PROBE=eperm -- test test/smoke.tear.ts --runs 200
is "unshare denied: --no-namespaces goes right after test" "$(logged)" "test --no-namespaces test/smoke.tear.ts --runs 200"
is "unshare denied: TEAR_NO_NAMESPACES=1 exported" "$(env_of NS)" 1
says_text "unshare denied: says why on stderr" "$tmp/err" "denies unshare()"

run "$pkg" FAKE_PROBE=eperm -- --version
is "unshare denied, not tear test: no flag added" "$(logged)" "--version"
is "unshare denied, not tear test: TEAR_NO_NAMESPACES=1 exported" "$(env_of NS)" 1

run "$pkg" TEAR_NO_NAMESPACES=1 -- test test/smoke.tear.ts
is "TEAR_NO_NAMESPACES=1: the probe skipped" "$(probes)" 0
is "TEAR_NO_NAMESPACES=1: --no-namespaces added to tear test" "$(logged)" "test --no-namespaces test/smoke.tear.ts"

run "$pkg" FAKE_PROBE=eperm -- test --no-namespaces test/smoke.tear.ts
is "--no-namespaces given: the probe skipped" "$(probes)" 0
is "--no-namespaces given: not added twice" "$(logged)" "test --no-namespaces test/smoke.tear.ts"
is "--no-namespaces given: TEAR_NO_NAMESPACES=1 exported" "$(env_of NS)" 1

run "$pkg" FAKE_PROBE=other -- test test/smoke.tear.ts
is "a probe failing on something else: the run left alone" "$(logged)" "test test/smoke.tear.ts"
is "a probe failing on something else: TEAR_NO_NAMESPACES unset" "$(env_of NS)" ""

run "$pkg" FAKE_PROBE=eperm TEAR_RUN_PROBE=0 -- test test/smoke.tear.ts
is "TEAR_RUN_PROBE=0: no probe" "$(probes)" 0
is "TEAR_RUN_PROBE=0: the run left alone" "$(logged)" "test test/smoke.tear.ts"

run "$pkg" FAKE_PROBE=eperm FAKE_UNAME=Darwin -- test test/smoke.tear.ts
is "not Linux: no probe" "$(probes)" 0
is "not Linux: the run left alone" "$(logged)" "test test/smoke.tear.ts"

# --- finding tear ---------------------------------------------------------
run "$pkg/test" TEAR_RUN_TEAR= -- test smoke.tear.ts
is "tear found in node_modules/.bin above the working directory" "$(logged)" "test smoke.tear.ts"
is "found above the working directory: exit 0" "$(code)" 0

run "$tmp/bare" TEAR_RUN_TEAR= -- test "$pkg/test/smoke.tear.ts"
is "tear found above a path argument" "$(logged)" "test $pkg/test/smoke.tear.ts"

mkdir -p "$tmp/onpath"
ln -s "$fakes/tear" "$tmp/onpath/tear"
run "$tmp/bare" TEAR_RUN_TEAR= PATH="$tmp/onpath:$tmp/bin-uname:$tools" -- --version
is "tear found on PATH last" "$(logged)" "--version"

run "$tmp/bare" TEAR_RUN_TEAR= PATH="$tmp/onpath:$tmp/bin-uname:$tools" -- --version
is "tear on PATH: that one ran" "$(self)" "$tmp/onpath/tear"

mkdir -p "$tmp/repo/pill/client/app/node_modules/.bin"
ln -s "$fakes/tear" "$tmp/repo/pill/client/app/node_modules/.bin/tear"
run "$tmp/bare" TEAR_RUN_TEAR= PATH="$tmp/onpath:$tmp/bin-uname:$tools" -- --version
is "tear found in the client packages before PATH" "$(self)" "$tmp/repo/pill/client/app/node_modules/.bin/tear"
is "tear found in the client packages: nothing on stderr" "$(cat "$tmp/err")" ""
is "tear found in the client packages: runs" "$(logged)" "--version"

# The walk up stops at a repository's root: a tear above it (a stray
# ~/node_modules/.bin/tear) never shadows the client packages' own.
mkdir -p "$tmp/outer/node_modules/.bin" "$tmp/outer/checkout/.git" "$tmp/outer/checkout/sub"
ln -s "$fakes/tear" "$tmp/outer/node_modules/.bin/tear"
run "$tmp/outer/checkout/sub" TEAR_RUN_TEAR= PATH="$tmp/onpath:$tmp/bin-uname:$tools" -- --version
is "the walk up stops at the repository's root" "$(self)" "$tmp/repo/pill/client/app/node_modules/.bin/tear"
run "$tmp/outer/checkout/sub" TEAR_RUN_TEAR= PATH="$tmp/onpath:$tmp/bin-uname:$tools" -- test "$tmp/outer/x.tear.ts"
is "a path argument above the repository's root is still searched" "$(self)" "$tmp/repo/pill/client/app/node_modules/.bin/tear"
rm -rf "$tmp/repo/pill/client"
run "$tmp/outer/checkout/sub" TEAR_RUN_TEAR= PATH="$tmp/onpath:$tmp/bin-uname:$tools" -- --version
is "the walk up stops at the repository's root, then PATH" "$(self)" "$tmp/onpath/tear"
rm -rf "$tmp/outer"

run "$tmp/bare" TEAR_RUN_TEAR= -- --version
is "tear nowhere: exit 3" "$(code)" 3
says_text "tear nowhere: says how to install it" "$tmp/err" "npm --prefix pill/client/sync ci"

run "$tmp/bare" TEAR_RUN_TEAR="$tmp/bare/missing" -- --version
is "TEAR_RUN_TEAR not an executable: exit 3" "$(code)" 3

# --- Bun ------------------------------------------------------------------
run "$pkg" -- test test/smoke.tear.ts
is "Bun in ~/.bun/bin goes first on PATH" "$(env_of PATH)" "$tmp/home-bun/.bun/bin:$tmp/bin-uname:$tools"

run "$pkg" BUN_INSTALL="$tmp/home-bun/.bun" HOME="$tmp/home-nobun" -- test test/smoke.tear.ts
is "Bun under \$BUN_INSTALL/bin goes first on PATH" "$(env_of PATH)" "$tmp/home-bun/.bun/bin:$tmp/bin-uname:$tools"

run "$pkg" HOME="$tmp/home-nobun" -- test test/smoke.tear.ts
is "no Bun, tear test: exit 3" "$(code)" 3
says_text "no Bun, tear test: says where it looked" "$tmp/err" "bun not found"
is "no Bun, tear test: only its version asked, tear test not run" "$(logged)" "--version"

run "$pkg" HOME="$tmp/home-nobun" -- --version
is "no Bun, not tear test: tear still runs" "$(logged)" "--version"

mkdir -p "$tmp/bunpath"
printf '#!/bin/sh\nexit 0\n' >"$tmp/bunpath/bun"
chmod +x "$tmp/bunpath/bun"
run "$pkg" HOME="$tmp/home-nobun" PATH="$tmp/bunpath:$tmp/bin-uname:$tools" -- test test/smoke.tear.ts
is "Bun on PATH: PATH left as it was" "$(env_of PATH)" "$tmp/bunpath:$tmp/bin-uname:$tools"

# --- globs and --allow-empty ------------------------------------------------
run "$pkg" -- test 'test/*.tear.tsx' --runs 200 --allow-empty
is "only an unmatched glob, --allow-empty: exit 0" "$(code)" 0
is "only an unmatched glob, --allow-empty: tear not run" "$(logged)" ""
says_text "only an unmatched glob, --allow-empty: says so" "$tmp/err" "no model tests"

run "$pkg" -- test 'test/*.tear.tsx' --runs 200
is "only an unmatched glob, no --allow-empty: exit 3" "$(code)" 3

run "$pkg" -- test test/smoke.tear.ts 'test/*.system.ts' --runs 200 --allow-empty
is "an unmatched glob beside a real file: dropped, --allow-empty not passed on" "$(logged)" "test test/smoke.tear.ts --runs 200"

# --- `--` and option values ---------------------------------------------------
run "$pkg" -- det exec -- sh -c 'ls *.txt' --allow-empty
is "after --, every word goes on as given (a glob, --allow-empty)" "$(logged)" "det exec -- sh -c ls *.txt --allow-empty"

run "$pkg" -- test --host 'node dist/*.js' --runs 5
is "a glob in an option's value is kept (--host)" "$(logged)" "test --host node dist/*.js --runs 5"
is "a glob in --host's value: a target, so the run goes on" "$(code)" 0

run "$pkg" -- test --listen '[::1]:7000' --test 'a*'
is "brackets and globs in option values are kept (--listen, --test)" "$(logged)" "test --listen [::1]:7000 --test a*"

run "$pkg" -- test --out 'reports/*.json' 'test/*.tear.tsx' test/smoke.tear.ts
is "an option's value is not a target, an unmatched glob in target position still dropped" "$(logged)" "test --out reports/*.json test/smoke.tear.ts"

run "$pkg" -- test --out 'reports/*.json' 'test/*.tear.tsx'
is "only an option's value beside an unmatched glob: no target, exit 3" "$(code)" 3

# --- view, --explore and dev servers' values; --pins by subcommand -------------
for f in --cache --depth --branches --port --node --frame-ms --jump-pause-ms --spec-dir --tear-path --family --lang; do
  run "$pkg" -- test "$f" 'v/*.tear.tsx' test/smoke.tear.ts
  is "$f takes a value: a glob in it kept, not dropped as a target" "$(logged)" "test $f v/*.tear.tsx test/smoke.tear.ts"
done

run "$pkg" -- view --port 7000 --spec-dir 'specs/*.ts' --frame-ms 16 --jump-pause-ms 400 test/smoke.tear.ts
is "view: its values reach tear as given" "$(logged)" "view --port 7000 --spec-dir specs/*.ts --frame-ms 16 --jump-pause-ms 400 test/smoke.tear.ts"

run "$pkg" -- test --explore --depth 4 --branches 3 --family 'f/*.ts' test/smoke.tear.ts
is "--explore with --depth/--branches/--family: values kept" "$(logged)" "test --explore --depth 4 --branches 3 --family f/*.ts test/smoke.tear.ts"

run "$pkg" -- pin --pins 'pins/*.tear.tsx' --id 3
is "--pins in pin takes a value: a glob in it kept" "$(logged)" "pin --pins pins/*.tear.tsx --id 3"

run "$pkg" -- export --pins 'test/*.tear.tsx' test/smoke.tear.ts
is "--pins in export is a switch: the word after it is a target (an unmatched glob dropped)" "$(logged)" "export --pins test/smoke.tear.ts"

run "$pkg" -- --allow-empty export --pins 'test/*.tear.tsx' test/smoke.tear.ts
is "--allow-empty before the subcommand: still export, --pins still a switch" "$(logged)" "export --pins test/smoke.tear.ts"

run "$pkg" -- test --pins 'pins/*.tear.tsx' test/smoke.tear.ts
is "--pins outside export takes a value" "$(logged)" "test --pins pins/*.tear.tsx test/smoke.tear.ts"

# --- init, det exec and det env: their values ----------------------------------
for f in --engine --net --tmp --home --shm --data-dir --shared-dir --timer-mode --vpid; do
  run "$pkg" -- test "$f" 'v/*.tear.tsx' test/smoke.tear.ts
  is "$f takes a value: a glob in it kept, not dropped as a target" "$(logged)" "test $f v/*.tear.tsx test/smoke.tear.ts"
done

run "$pkg" -- det exec --engine node --net loopback --tmp 'tmp/*' --home 'home/*' --shm 'shm/*' --data-dir 'data/*' --shared-dir 'shared/*' --timer-mode external -- sh -c true
is "det exec: its values reach tear as given" "$(logged)" "det exec --engine node --net loopback --tmp tmp/* --home home/* --shm shm/* --data-dir data/* --shared-dir shared/* --timer-mode external -- sh -c true"

run "$pkg" -- det env --engine bun --net strict --timer-mode off --seed 7
is "det env: its values reach tear as given" "$(logged)" "det env --engine bun --net strict --timer-mode off --seed 7"

run "$pkg" -- init props --kind pbt --lang ts --tear-path 'checkouts/*'
is "init: its values reach tear as given" "$(logged)" "init props --kind pbt --lang ts --tear-path checkouts/*"

run "$pkg" -- det exec --shm 'shm/*' --vpid 2 --seed 7 --net inherit --timer-mode auto -- sh -c true
is "det exec --vpid: its value reaches tear as given" "$(logged)" "det exec --shm shm/* --vpid 2 --seed 7 --net inherit --timer-mode auto -- sh -c true"

run "$pkg" FAKE_PROBE=eperm -- test --vpid --no-namespaces test/smoke.tear.ts
is "--no-namespaces as --vpid's value: the probe still runs" "$(probes)" 1
is "--no-namespaces as --vpid's value: tear test still gets its own" "$(logged)" "test --no-namespaces --vpid --no-namespaces test/smoke.tear.ts"

run "$pkg" -- test --data-dir='data/*' 'v/*.tear.tsx' test/smoke.tear.ts
is "--data-dir=VALUE: the word after it is a target (an unmatched glob dropped)" "$(logged)" "test --data-dir=data/* test/smoke.tear.ts"

run "$pkg" FAKE_PROBE=eperm -- test --net --no-namespaces test/smoke.tear.ts
is "--no-namespaces as --net's value: the probe still runs" "$(probes)" 1
is "--no-namespaces as --net's value: tear test still gets its own" "$(logged)" "test --no-namespaces --net --no-namespaces test/smoke.tear.ts"

# --- the launcher search and --no-namespaces stop at `--`, skip values -----------
pkg2="$tmp/pkg2"
mkdir -p "$pkg2/node_modules/.bin"
ln -s "$fakes/tear" "$pkg2/node_modules/.bin/tear"

run "$tmp/bare" TEAR_RUN_TEAR= -- test --out-dir "$pkg2" "$pkg/test/smoke.tear.ts"
is "an option's value (a folder with its own tear) never picks the launcher" "$(self)" "$pkg/node_modules/.bin/tear"
is "an option's value never picks the launcher: arguments as given" "$(logged)" "test --out-dir $pkg2 $pkg/test/smoke.tear.ts"

run "$tmp/bare" TEAR_RUN_TEAR= PATH="$tmp/onpath:$tmp/bin-uname:$tools" -- det exec -- ls "$pkg2"
is "a word after -- (a folder with its own tear) never picks the launcher" "$(self)" "$tmp/onpath/tear"

run "$tmp/bare" TEAR_RUN_TEAR= -- test --spec-dir "$pkg2" "$pkg/test/smoke.tear.ts"
is "a dev flag's value never picks the launcher" "$(self)" "$pkg/node_modules/.bin/tear"

for f in --data-dir --shared-dir --home --tmp; do
  run "$tmp/bare" TEAR_RUN_TEAR= -- test "$f" "$pkg2" "$pkg/test/smoke.tear.ts"
  is "a sandbox folder ($f) never picks the launcher" "$(self)" "$pkg/node_modules/.bin/tear"
done

run "$pkg" FAKE_PROBE=eperm -- test test/smoke.tear.ts -- --no-namespaces
is "--no-namespaces after --: the probe still runs" "$(probes)" 1
is "--no-namespaces after --: tear test still gets its own" "$(logged)" "test --no-namespaces test/smoke.tear.ts -- --no-namespaces"

run "$pkg" TEAR_NO_NAMESPACES=1 -- test test/smoke.tear.ts -- --no-namespaces
is "TEAR_NO_NAMESPACES=1, --no-namespaces only after --: added before --" "$(logged)" "test --no-namespaces test/smoke.tear.ts -- --no-namespaces"

run "$pkg" FAKE_PROBE=eperm -- test --name --no-namespaces test/smoke.tear.ts
is "--no-namespaces as an option's value: the probe still runs" "$(probes)" 1
is "--no-namespaces as an option's value: tear test still gets its own" "$(logged)" "test --no-namespaces --name --no-namespaces test/smoke.tear.ts"

run "$pkg" FAKE_PROBE=eperm -- test --runs 5 --no-namespaces test/smoke.tear.ts
is "--no-namespaces after a value: the probe skipped" "$(probes)" 0
is "--no-namespaces after a value: not added twice" "$(logged)" "test --runs 5 --no-namespaces test/smoke.tear.ts"

# --- the launcher runs, and is the pinned version --------------------------------
run "$pkg" FAKE_NATIVE=missing FAKE_PROBE=other -- test test/smoke.tear.ts
is "a launcher missing its native binary: exit 3, not 1" "$(code)" 3
says_text "a launcher missing its native binary: says so" "$tmp/err" "native"
is "a launcher missing its native binary: no probe" "$(probes)" 0

run "$pkg" FAKE_VERSION=0.3.9 -- test test/smoke.tear.ts
is "another tear version: still runs" "$(logged)" "test test/smoke.tear.ts"
says_text "another tear version: warns about the pin" "$tmp/err" "not the pinned tear 0.4.0"

run "$pkg" -- test test/smoke.tear.ts
is "the pinned version: no warning" "$(cat "$tmp/err")" ""

# --- HOME unset, no Bun anywhere (set -u) -------------------------------------
reset_log
(cd "$pkg" && env -i PATH="$tmp/bin-uname:$tools" LOG="$LOG" TMPDIR="$tmp" TEAR_RUN_TEAR="$fakes/tear" \
  "$BASH" "$script" test test/smoke.tear.ts) >"$tmp/out" 2>"$tmp/err"
echo $? >"$tmp/code"
is "HOME unset and no Bun: exit 3, not an unbound-variable 1" "$(code)" 3
says_text "HOME unset and no Bun: says bun is missing" "$tmp/err" "bun not found"

echo "tear-run.sh: $passed passed, $failed failed"
[ "$failed" -eq 0 ]
