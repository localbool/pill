#!/usr/bin/env bash
# Tests of pill/scripts/tear-browser.sh, offline: a stand-in playwright-core folder (TEAR_BROWSER_PW_DIR: a
# browsers.json naming chromium-headless-shell r1234, and a cli.js whose `install` makes the executable), a stand-in
# tear-run (TEAR_RUN_BIN) that logs its arguments and the PLAYWRIGHT_BROWSERS_PATH it sees, and a HOME and
# PLAYWRIGHT_BROWSERS_PATH of their own, and a PATH with no chrome-headless-shell of the machine's (sandbox images have
# one in /usr/local/bin), so nothing here needs npm, tear or Chromium, nor finds one. Checks: no tear-browser
# installed or no Chromium found skips with exit 0 (exit 3 with TEAR_BROWSER_REQUIRED=1) and runs nothing; the
# headless shell where Playwright looks is used as it is; one named in TEAR_BROWSER_CHROME or CHROME, on PATH, or in
# ~/.local/share/pill-chrome (before the older ~/.cache/pill-chrome), is linked under a scratch PLAYWRIGHT_BROWSERS_PATH
# removed afterwards; TEAR_BROWSER_INSTALL=1
# installs with the stand-in cli.js; --which prints the choice and runs nothing; arguments and the exit code pass
# through; a TEAR_RUN_BIN leading back to this script stops at once (exit 3, never nesting), and tear sees
# TEAR_BROWSER_ACTIVE. Every run is under a 30s watchdog (`timeout -k`, else a timer of its own that stops the run's
# whole process group, TERM then KILL), so a regression that nests fails as FAIL (exit 124, its SIGKILL escalation
# too) rather than hanging. The watchdog is tested itself, both ways: exit codes pass through, an early 137 too, a
# nested chain stopped at the deadline leaves no process behind, one ignoring TERM is killed (124, not 137), and its
# timer leaves no sleep behind.
#
#   bash pill/scripts/tests/tear-browser.sh
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
# Each step fails closed before the trap is set: bash 3.2's `cd ""` succeeds
# where it is, so a failed mktemp would make tmp this folder, and the trap
# remove it.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-tear-browser-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
tmp="$(cd "$tmp" && pwd -P)" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0
script="$here/tear-browser.sh"

ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
is() { # <name> <got> <want>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: '$2', not '$3'"; fi
}
says() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then ok "$1"; else bad "$1: '$3' not in output: $(tail -n 6 "$2" | tr '\n' ' ')"; fi
}

# The caller's PATH without its chrome-headless-shell: a folder that has one is stood in for by links to all else in it
# (node may well be beside it).
hidden="" n=0
IFS=: read -ra path_dirs <<<"$PATH"
for d in ${path_dirs[@]+"${path_dirs[@]}"}; do
  if [ -e "$d/chrome-headless-shell" ]; then
    n=$((n + 1))
    mkdir -p "$tmp/path/$n"
    ln -s "$(cd "$d" && pwd -P)"/* "$tmp/path/$n/" || exit 1
    rm "$tmp/path/$n/chrome-headless-shell"
    d="$tmp/path/$n"
  fi
  hidden="$hidden${hidden:+:}$d"
done
export PATH="$hidden"
is "no chrome-headless-shell of the machine's on PATH" "$(command -v chrome-headless-shell)" ""

pw="$tmp/playwright-core"
mkdir -p "$pw"
printf '{ "browsers": [ { "name": "chromium", "revision": "9999" }, { "name": "chromium-headless-shell", "revision": "1234" } ] }\n' >"$pw/browsers.json"
cat >"$pw/cli.js" <<'EOF'
const { mkdirSync, writeFileSync, chmodSync } = require("node:fs");
const { join, dirname } = require("node:path");
if (process.argv[2] !== "install" || process.argv[3] !== "chromium-headless-shell") process.exit(9);
const exe = join(process.env.PLAYWRIGHT_BROWSERS_PATH, "chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell");
mkdirSync(dirname(exe), { recursive: true });
writeFileSync(exe, "#!/bin/sh\n");
chmodSync(exe, 0o755);
EOF
REL="chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell"

fake="$tmp/tear-run"
cat >"$fake" <<'EOF'
#!/usr/bin/env bash
link="$PLAYWRIGHT_BROWSERS_PATH/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell"
printf '%s|%s|%s\n' "$*" "$PLAYWRIGHT_BROWSERS_PATH" "$(readlink "$link" 2>/dev/null || echo "-")" >>"$FAKE_LOG"
printf '%s\n' "${TEAR_BROWSER_ACTIVE:-}" >"$FAKE_LOG.active"
exit "${FAKE_EXIT:-0}"
EOF
chmod +x "$fake"

exe() { # <path>: an executable stand-in for a browser
  mkdir -p "$(dirname "$1")"
  printf '#!/bin/sh\n' >"$1"
  chmod +x "$1"
}

WATCHDOG_S=30
watchdog_kill_s=5        # TERM, then KILL this much later
watchdog_timeout=timeout # the tests below name one that is not there, to run the fallback
watchdog() { # <seconds> <cmd...>: runs cmd, stopped with exit 124 once it outlives <seconds> (so a regression, a
  # wrapper nesting without end, fails here at once instead of hanging until CI's own timeout); else cmd's own exit
  local secs="$1" rc=0 t0="$SECONDS"
  shift
  if command -v "$watchdog_timeout" >/dev/null 2>&1; then
    "$watchdog_timeout" -k "$watchdog_kill_s" "$secs" "$@" || rc=$? # kills its whole process group, nested runs too
    # Its SIGKILL escalation (cmd ignored TERM) ends timeout itself with 137: still the watchdog's stop. A 137
    # before the deadline is cmd's own and passes through.
    if [ "$rc" = 137 ] && [ $((SECONDS - t0)) -ge "$secs" ]; then rc=124; fi
    return "$rc"
  fi
  # No timeout (stock macOS): cmd and the timer each in a process group of their own (set -m), so a signal to the
  # group reaches every process cmd started, however deep, and stopping the timer takes its sleep with it. The
  # timer leaves a mark before it signals, so 124 means it fired, never a race on its pid.
  local mark had_m=
  mark="$(mktemp "${TMPDIR:-/tmp}/pill-watchdog.XXXXXX")" || return 125
  rm -f "$mark"
  case "$-" in *m*) had_m=1 ;; esac
  set -m
  "$@" &
  local pid=$!
  (
    sleep "$secs"
    : >"$mark"
    kill -TERM -- "-$pid" 2>/dev/null || exit 0
    sleep "$watchdog_kill_s"
    kill -KILL -- "-$pid" 2>/dev/null
    exit 0
  ) >/dev/null 2>&1 &
  local dog=$!
  [ -n "$had_m" ] || set +m
  wait "$pid"
  rc=$?
  if [ -e "$mark" ]; then
    rc=124
    wait "$dog" 2>/dev/null # its KILL, after the grace, for whatever outlived TERM
  else
    # KILL, not TERM: a timer signalled before it has dropped the caller's EXIT trap (cmd ended at once) would run it
    kill -KILL -- "-$dog" 2>/dev/null
    wait "$dog" 2>/dev/null
  fi
  rm -f "$mark"
  return "$rc"
}

run() { # <log> <args...>: the script with the stand-ins and a clean environment, under the watchdog; prints the
  # exit code (124: the watchdog stopped it)
  local log="$1"
  shift
  : >"$tmp/calls"
  (cd "$tmp" && watchdog "$WATCHDOG_S" env -u CHROME -u TEAR_BROWSER_CHROME -u TEAR_BROWSER_INSTALL -u TEAR_BROWSER_REQUIRED -u TEAR_BROWSER_ACTIVE \
    HOME="$tmp/home" PLAYWRIGHT_BROWSERS_PATH="$tmp/pwb" TEAR_BROWSER_PW_DIR="${PW_DIR-$pw}" TEAR_BROWSER_PLATFORM=linux64 \
    TEAR_RUN_BIN="$fake" FAKE_LOG="$tmp/calls" ${EXTRA_ENV:-} bash "$script" "$@" >"$log" 2>&1)
  echo $?
}
calls() { wc -l <"$tmp/calls" | tr -d ' '; }
mkdir -p "$tmp/home" "$tmp/pwb"

# --- tear-browser not installed ------------------------------------------------------------
is "no tear-browser: exit 0" "$(PW_DIR="$tmp/none" run "$tmp/out" test a.tear.tsx)" 0
is "no tear-browser: nothing run" "$(calls)" 0
says "no tear-browser: skip note" "$tmp/out" "SKIP: @anomaly/tear-browser is not installed here"
is "no tear-browser, required: exit 3" "$(PW_DIR="$tmp/none" EXTRA_ENV="TEAR_BROWSER_REQUIRED=1" run "$tmp/out" test a.tear.tsx)" 3
is "no tear-browser: --which says none" "$(PW_DIR="$tmp/none" run "$tmp/out" --which; cat "$tmp/out")" "0
none"

# --- no Chromium anywhere ------------------------------------------------------------------------
is "no chromium: --which says none" "$(run "$tmp/out" --which; cat "$tmp/out")" "0
none"
is "no chromium: exit 0" "$(run "$tmp/out" test a.tear.tsx --runs 5)" 0
is "no chromium: nothing run" "$(calls)" 0
says "no chromium: skip note names the revision" "$tmp/out" "SKIP: no headless Chromium here (r1234"
is "no chromium, required: exit 3" "$(EXTRA_ENV="TEAR_BROWSER_REQUIRED=1" run "$tmp/out" test a.tear.tsx)" 3
says "no chromium, required: how to install" "$tmp/out" "cli.js\" install chromium-headless-shell"
# A full Chrome on PATH is never taken unless named.
exe "$tmp/bin/google-chrome"
is "full chrome on PATH ignored: exit 0" "$(PATH="$tmp/bin:$PATH" run "$tmp/out" test a.tear.tsx)" 0
is "full chrome on PATH ignored: nothing run" "$(calls)" 0

# --- named in CHROME / TEAR_BROWSER_CHROME: linked ---------------------------------------------------
exe "$tmp/shells/chrome-headless-shell"
is "CHROME: --which linked" "$(EXTRA_ENV="CHROME=$tmp/shells/chrome-headless-shell" run "$tmp/out" --which; cat "$tmp/out")" "0
linked $tmp/shells/chrome-headless-shell"
is "CHROME: exit 0" "$(EXTRA_ENV="CHROME=$tmp/shells/chrome-headless-shell" run "$tmp/out" test a.tear.tsx --runs 7)" 0
is "CHROME: one run" "$(calls)" 1
line="$(sed -n 1p "$tmp/calls")"
is "CHROME: arguments pass through" "${line%%|*}" "test a.tear.tsx --runs 7"
is "CHROME: linked where Playwright looks" "${line##*|}" "$tmp/shells/chrome-headless-shell"
scratch="$(printf '%s' "$line" | cut -d'|' -f2)"
case "$scratch" in "$tmp/pwb") bad "CHROME: a scratch PLAYWRIGHT_BROWSERS_PATH, not the real one" ;; *) ok "CHROME: a scratch PLAYWRIGHT_BROWSERS_PATH" ;; esac
if [ -e "$scratch" ]; then bad "CHROME: scratch removed afterwards"; else ok "CHROME: scratch removed afterwards"; fi
# A relative CHROME is linked by its absolute path (never a link dangling from the scratch folder).
is "relative CHROME: exit 0" "$(EXTRA_ENV="CHROME=shells/chrome-headless-shell" run "$tmp/out" test a.tear.tsx)" 0
line="$(sed -n 1p "$tmp/calls")"
is "relative CHROME: linked absolute" "${line##*|}" "$tmp/shells/chrome-headless-shell"
exe "$tmp/shells/other"
is "TEAR_BROWSER_CHROME before CHROME" "$(EXTRA_ENV="TEAR_BROWSER_CHROME=$tmp/shells/other CHROME=$tmp/shells/chrome-headless-shell" run "$tmp/out" --which; cat "$tmp/out")" "0
linked $tmp/shells/other"
is "CHROME not executable: none" "$(EXTRA_ENV="CHROME=$tmp/shells/missing" run "$tmp/out" --which; cat "$tmp/out")" "0
none"
exe "$tmp/onpath/chrome-headless-shell"
is "chrome-headless-shell on PATH: linked" "$(PATH="$tmp/onpath:$PATH" run "$tmp/out" --which; cat "$tmp/out")" "0
linked $tmp/onpath/chrome-headless-shell"
is "CHROME before the one on PATH" "$(PATH="$tmp/onpath:$PATH" EXTRA_ENV="CHROME=$tmp/shells/chrome-headless-shell" run "$tmp/out" --which; cat "$tmp/out")" "0
linked $tmp/shells/chrome-headless-shell"
is "exit code passes through" "$(EXTRA_ENV="CHROME=$tmp/shells/chrome-headless-shell FAKE_EXIT=1" run "$tmp/out" test a.tear.tsx)" 1

# --- bench/chrome.sh's cache: ~/.local/share/pill-chrome, then the older ~/.cache/pill-chrome -------------
SHARE="$tmp/home/.local/share/pill-chrome/151.0.1/chrome-headless-shell-linux64/chrome-headless-shell"
LEGACY="$tmp/home/.cache/pill-chrome/150.0.9/chrome-headless-shell-linux64/chrome-headless-shell"
exe "$SHARE"
is "pill-chrome share: linked" "$(run "$tmp/out" --which; cat "$tmp/out")" "0
linked $SHARE"
is "pill-chrome share: exit 0" "$(run "$tmp/out" test a.tear.tsx)" 0
is "pill-chrome share: linked where Playwright looks" "$(sed -n 1p "$tmp/calls" | cut -d'|' -f3)" "$SHARE"
exe "$LEGACY"
is "pill-chrome share before the older cache" "$(run "$tmp/out" --which; cat "$tmp/out")" "0
linked $SHARE"
is "CHROME before pill-chrome share" "$(EXTRA_ENV="CHROME=$tmp/shells/chrome-headless-shell" run "$tmp/out" --which; cat "$tmp/out")" "0
linked $tmp/shells/chrome-headless-shell"
rm -rf "$tmp/home/.local"
is "older pill-chrome cache: linked" "$(run "$tmp/out" --which; cat "$tmp/out")" "0
linked $LEGACY"
chmod -x "$LEGACY"
exe "$SHARE"
chmod -x "$SHARE"
is "pill-chrome not executable: none" "$(run "$tmp/out" --which; cat "$tmp/out")" "0
none"
rm -rf "$tmp/home/.cache" "$tmp/home/.local"

# --- TEAR_BROWSER_INSTALL=1 -----------------------------------------------------------------------
is "install: exit 0" "$(EXTRA_ENV="TEAR_BROWSER_INSTALL=1" run "$tmp/out" test a.tear.tsx)" 0
is "install: installed where Playwright looks" "$([ -x "$tmp/pwb/$REL" ] && echo yes)" yes
is "install: then run" "$(calls)" 1
says "install: says so" "$tmp/out" "(installed, playwright-core r1234)"

# --- already where Playwright looks: used as it is ----------------------------------------------------------
is "playwright: --which" "$(EXTRA_ENV="CHROME=$tmp/shells/other" run "$tmp/out" --which; cat "$tmp/out")" "0
playwright $tmp/pwb/$REL"
is "playwright: exit 0" "$(run "$tmp/out" test b.tear.tsx)" 0
is "playwright: real PLAYWRIGHT_BROWSERS_PATH kept" "$(sed -n 1p "$tmp/calls" | cut -d'|' -f2)" "$tmp/pwb"

# --- never runs itself (TEAR_RUN_BIN naming this script, as a caller's own TEAR_RUN_BIN left set would) -------
SELF="CHROME=$tmp/shells/chrome-headless-shell TEAR_RUN_BIN=$script"
started="$(date +%s)"
code="$(EXTRA_ENV="$SELF" run "$tmp/out" test a.tear.tsx)"
is "TEAR_RUN_BIN is this script: ends within the ${WATCHDOG_S}s watchdog" "$([ "$code" != 124 ] && echo yes || echo "no (stopped)")" yes
is "TEAR_RUN_BIN is this script: exit 3, not nesting" "$code" 3
is "TEAR_RUN_BIN is this script: stops at once" "$([ $(($(date +%s) - started)) -lt 20 ] && echo yes)" yes
is "TEAR_RUN_BIN is this script: one level, then stops" "$(grep -c 'tear-browser: chromium:' "$tmp/out")" 1
says "TEAR_RUN_BIN is this script: says why" "$tmp/out" "runs inside tear-browser.sh already (pid "
says "TEAR_RUN_BIN is this script: names TEAR_RUN_BIN" "$tmp/out" "TEAR_RUN_BIN ($script) leads back here"
code="$(EXTRA_ENV="CHROME=$tmp/shells/chrome-headless-shell TEAR_BROWSER_ACTIVE=42" run "$tmp/out" test a.tear.tsx)"
is "already inside: ends within the ${WATCHDOG_S}s watchdog" "$([ "$code" != 124 ] && echo yes || echo "no (stopped)")" yes
is "already inside: exit 3" "$code" 3
is "already inside: nothing run" "$(calls)" 0
is "already inside: --which still answers" "$(EXTRA_ENV="CHROME=$tmp/shells/chrome-headless-shell TEAR_BROWSER_ACTIVE=42" run "$tmp/out" --which; cat "$tmp/out")" "0
playwright $tmp/pwb/$REL"
rm -f "$tmp/calls.active"
is "tear runs: exit 0" "$(run "$tmp/out" test a.tear.tsx)" 0
is "tear sees TEAR_BROWSER_ACTIVE (this script's pid)" "$(grep -cE '^[0-9]+$' "$tmp/calls.active")" 1

# --- the watchdog itself, with timeout and without -------------------------------------------------------------
alive() { # <pid>: running (a zombie, killed and only waiting to be reaped, is not)
  kill -0 "$1" 2>/dev/null || return 1
  local st=
  if [ -r "/proc/$1/stat" ]; then st="$(sed 's/.*) //' "/proc/$1/stat" 2>/dev/null | cut -c1)"; else st="$(ps -o stat= -p "$1" 2>/dev/null)"; fi
  case "$st" in Z*) return 1 ;; esac
}
survivors() { # <pid file>: how many of its pids still run, after up to 2s for the last KILLs to land
  local n i pid
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    n=0
    while read -r pid; do if alive "$pid"; then n=$((n + 1)); fi; done <"$1"
    [ "$n" -gt 0 ] || break
    sleep 0.1
  done
  echo "$n"
}
sleeps() { # <seconds>: how many `sleep <seconds>` processes run (a timer left behind)
  ps -eo args= 2>/dev/null | grep -cx "sleep $1"
}
nest="$tmp/nest.sh"
cat >"$nest" <<'EOF'
#!/usr/bin/env bash
# <depth> <pid file> [ignore-term]: records its pid, starts the next level and a sleep, and waits on both
[ -z "${3:-}" ] || trap '' TERM
echo "$$" >>"$2"
[ "$1" -le 0 ] || bash "$0" $(($1 - 1)) "$2" ${3:-} &
sleep 60 &
echo "$!" >>"$2"
wait
EOF
wd_paths="fallback"
command -v timeout >/dev/null 2>&1 && wd_paths="timeout fallback"
for how in $wd_paths; do
  bin=timeout
  [ "$how" = timeout ] || bin="$tmp/no-such-timeout"
  started="$(date +%s)"
  code=0
  watchdog_timeout="$bin" watchdog 23 bash -c 'exit 3' || code=$?
  is "watchdog ($how): exit 3 passes through" "$code" 3
  code=0
  watchdog_timeout="$bin" watchdog 23 true || code=$?
  is "watchdog ($how): exit 0" "$code" 0
  code=0
  watchdog_timeout="$bin" watchdog 23 bash -c 'kill -KILL $$' 2>/dev/null || code=$? # bash notes the KILL
  is "watchdog ($how): 137 before the deadline passes through" "$code" 137
  is "watchdog ($how): returns at once" "$([ $(($(date +%s) - started)) -lt 10 ] && echo yes)" yes
  is "watchdog ($how): no timer sleep left behind" "$(sleeps 23)" 0
  : >"$tmp/pids"
  code=0
  watchdog_timeout="$bin" watchdog 1 bash "$nest" 3 "$tmp/pids" || code=$?
  is "watchdog ($how): nested chain stopped, 124" "$code" 124
  is "watchdog ($how): nested chain, 8 processes seen" "$(wc -l <"$tmp/pids" | tr -d ' ')" 8
  is "watchdog ($how): nested chain, none left" "$(survivors "$tmp/pids")" 0
  : >"$tmp/pids"
  code=0
  watchdog_kill_s=1 watchdog_timeout="$bin" watchdog 1 bash "$nest" 2 "$tmp/pids" ignore-term 2>/dev/null || code=$?
  is "watchdog ($how): ignoring TERM, killed: 124, not 137" "$code" 124
  is "watchdog ($how): ignoring TERM, none left" "$(survivors "$tmp/pids")" 0
done

echo "tear-browser tests: $passed passed, $failed failed"
[ "$failed" -eq 0 ]
