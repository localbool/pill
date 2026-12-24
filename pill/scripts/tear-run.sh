#!/usr/bin/env bash
# Runs anomalyco/tear's CLI (`@anomaly/tear`, pinned in pill/client/sync and
# pill/client/app) the same way on a Mac, on boat.dev and in CI: finds the
# `tear` launcher and Bun, and skips Linux namespaces where a container
# denies unshare(). Every argument goes to tear as given.
#
#   bash pill/scripts/tear-run.sh test pill/client/sync/test/tear-smoke.tear.ts --runs 200
#   bash pill/scripts/tear-run.sh test FILE --plant-bug
#   bash pill/scripts/tear-run.sh test FILE --plant-bug --replay tpbt1_... --twice
#   bash pill/scripts/tear-run.sh --version
#
# tear: $TEAR_RUN_TEAR when set, else the first node_modules/.bin/tear found
# walking up from the working directory, then from each path argument, then
# in pill/client/sync and pill/client/app (`npm ci` there installs it), and
# last a `tear` on PATH. Missing everywhere: exit 3, tear's own code for a
# usage or infrastructure error.
#
# Bun (tear runs a *.tear.ts host in a Bun process, even in a Node project):
# bun on PATH, else ${BUN_INSTALL:-$HOME/.bun}/bin/bun, which then goes first
# on PATH. Missing for `tear test`: exit 3, with how to install it.
#
# Namespaces (Linux only): tear's Ring-1 sandbox calls unshare() for user,
# network and UTS namespaces, which a container's seccomp profile often
# denies (EPERM). When TEAR_NO_NAMESPACES=1 or --no-namespaces is given, or
# a probe (`tear det exec -- true`) fails on unshare(), the run keeps Ring 1
# and skips only the namespaces: TEAR_NO_NAMESPACES=1 is exported and
# `tear test` also gets --no-namespaces. TEAR_RUN_PROBE=0 skips the probe.
#
# Shell globs that matched nothing (test/*.tear.ts, left as written by sh)
# are dropped: a literal pattern is never a test id. Only a path-like word
# in target position is dropped: never an option's value (--host 'node
# dist/*.js', --listen [::1]:7000), and nothing after `--`, which goes to
# tear exactly as given. --allow-empty (this script's own flag, not passed
# on, and only before `--`) makes a `tear test` left with no target a pass
# (exit 0), for a package with no model tests yet; without it, exit 3.
#
# Before anything runs, `tear --version` must answer: a launcher whose native
# binary is missing (`--omit=optional`, musl, an unsupported arch) exits 3
# here, not 1 (which would read as a counterexample). A version other than
# the pinned one (TEAR_RUN_WANT, default 0.4.0) is warned about on stderr.
# The walk up from a folder stops at its repository's root (a folder with
# .git), so a stray ~/node_modules/.bin/tear never shadows the pinned one.
#
# Its notes go to stderr, so `--json` on stdout stays tear's alone.
set -euo pipefail

note() { printf 'tear-run: %s\n' "$*" >&2; }

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# tear's options that take the next word as their value (`--concurrency`'s is
# optional and only ever a number, so it is left out), given the subcommand
# (`$2`): `--pins` takes a file in `pin` (and elsewhere) but is a switch in
# `export` (`--pins [PATH]`: a PATH after it is read as a word in target
# position, and goes on as given). `view` (`--port`, `--node`, `--frame-ms`,
# `--jump-pause-ms`), `view --explore` (`--depth`, `--branches`, `--cache`)
# the dev commands' (`init --kind --lang --tear-path`, `pbt verify --spec-dir
# --family`) and the sandbox's (`det exec`: `--engine`, `--net`, `--tmp`,
# `--home`, `--shm`, `--data-dir`, `--shared-dir`, `--timer-mode`, `--seed`,
# `--vpid`; `det env`: `--engine`, `--net`, `--timer-mode`, `--seed`) values
# are here too, so a value of theirs is never read as a target, the
# launcher's path or a flag.
takes_value() {
  case "$1" in
    --pins) [ "${2:-}" != export ]; return ;;
    --runs | --time | --seed | --seeds | --max-steps | --weight | --schedule | --masks | --quiet-runs | \
      --max-trials | --max-stalls | --bug-name | --replay | --shrink | --test | --record | --jobs | --listen | \
      --host | --conditions | --out | --id | --kind | --bug | --title | --from | --from-record | \
      --runner | --out-dir | --pin-out | --name | --remove | \
      --cache | --depth | --branches | --port | --node | --frame-ms | --jump-pause-ms | --spec-dir | \
      --tear-path | --family | --lang | \
      --engine | --net | --tmp | --home | --shm | --data-dir | --shared-dir | --timer-mode | --vpid) return 0 ;;
  esac
  return 1
}

# The subcommand: the first word (--allow-empty aside), unless it is an
# option (`--version`).
sub=""
for a in "$@"; do
  case "$a" in
    --allow-empty) continue ;;
    -*) break ;;
    *) sub="$a"; break ;;
  esac
done

allow_empty=0
dropped=0
args=()
value=0 # the word before was an option taking this one as its value
rest=0  # past `--`: every word goes on as given
for a in "$@"; do
  if [ "$rest" = 1 ]; then args+=("$a"); continue; fi
  if [ "$value" = 1 ]; then value=0; args+=("$a"); continue; fi
  case "$a" in
    --) rest=1; args+=("$a"); continue ;;
    --allow-empty) allow_empty=1; continue ;;
    -*) takes_value "$a" "$sub" && value=1; args+=("$a"); continue ;;
  esac
  case "$a" in
    */* | *.ts | *.tsx | *.jsx | *.toml)
      case "$a" in
        *[*?[]*)
          if [ ! -e "$a" ]; then
            note "no file matches $a"
            dropped=$((dropped + 1))
            continue
          fi
          ;;
      esac
      ;;
  esac
  args+=("$a")
done

# What tear will be given, read the same way the loop above read it: `flags`
# are the option words before `--`, `words` the words in target position
# (after the subcommand, before `--`, never an option's value).
flags=()
words=()
value=0
skip=0
[ -z "$sub" ] || skip=1
for a in ${args[@]+"${args[@]}"}; do
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  if [ "$value" = 1 ]; then value=0; continue; fi
  case "$a" in
    --) break ;;
    -*) flags+=("$a"); takes_value "$a" "$sub" && value=1 ;;
    *) words+=("$a") ;;
  esac
done
has_flag() { # <flag>: whether it is one of `flags`
  local f
  for f in ${flags[@]+"${flags[@]}"}; do [ "$f" != "$1" ] || return 0; done
  return 1
}

if [ "$sub" = test ]; then
  # A target is a path that exists (a file or a crate's folder) or --host/--listen.
  targets=0
  value=0
  for a in "${args[@]:1}"; do
    if [ "$value" = 1 ]; then value=0; continue; fi
    case "$a" in
      --) break ;;
      --host | --listen) targets=$((targets + 1)); value=1 ;;
      --host=* | --listen=*) targets=$((targets + 1)) ;;
      -*) takes_value "$a" "$sub" && value=1 ;;
      *) [ ! -e "$a" ] || targets=$((targets + 1)) ;;
    esac
  done
  if [ "$targets" -eq 0 ] && [ "$dropped" -gt 0 ]; then
    if [ "$allow_empty" = 1 ]; then
      note "no model tests to run here yet; nothing to do"
      exit 0
    fi
    note "no test file matches; pass --allow-empty if that is expected"
    exit 3
  fi
fi

# --- tear ---------------------------------------------------------------
find_up() { # <dir>: prints the first node_modules/.bin/tear at or above <dir>, up to its repository's root
  local d
  d="$(cd "$1" 2>/dev/null && pwd)" || return 1
  while :; do
    if [ -x "$d/node_modules/.bin/tear" ]; then
      printf '%s\n' "$d/node_modules/.bin/tear"
      return 0
    fi
    [ ! -e "$d/.git" ] || return 1
    [ "$d" != / ] || return 1
    d="$(dirname "$d")"
  done
}

tear=""
if [ -n "${TEAR_RUN_TEAR:-}" ]; then
  [ -x "$TEAR_RUN_TEAR" ] || { note "TEAR_RUN_TEAR=$TEAR_RUN_TEAR is not an executable"; exit 3; }
  tear="$TEAR_RUN_TEAR"
fi
[ -n "$tear" ] || tear="$(find_up "$PWD" || true)"
if [ -z "$tear" ]; then
  # Only words in target position: an option's value (`--out reports/x`) or a
  # word after `--` (the host's own arguments) never picks the launcher.
  for a in ${words[@]+"${words[@]}"}; do
    if [ -d "$a" ]; then tear="$(find_up "$a" || true)"
    elif [ -e "$a" ]; then tear="$(find_up "$(dirname "$a")" || true)"
    fi
    [ -z "$tear" ] || break
  done
fi
if [ -z "$tear" ]; then
  for d in "$here/../client/sync" "$here/../client/app"; do
    if [ -x "$d/node_modules/.bin/tear" ]; then
      tear="$(cd "$d" && pwd)/node_modules/.bin/tear"
      break
    fi
  done
fi
[ -n "$tear" ] || tear="$(command -v tear 2>/dev/null || true)"
if [ -z "$tear" ]; then
  note "tear not found: run 'npm --prefix pill/client/sync ci --ignore-scripts --no-audit --no-fund' (it pins @anomaly/tear), or set TEAR_RUN_TEAR"
  exit 3
fi

# A launcher without its native binary fails every command; say so as an
# infrastructure error (3), before the probe below could take it for a pass.
want="${TEAR_RUN_WANT:-0.4.0}"
if ! version="$("$tear" --version 2>/dev/null)"; then
  note "$tear does not run (--version failed): its native tear-cli-<platform> binary may be missing; reinstall with 'npm --prefix pill/client/sync ci --ignore-scripts --no-audit --no-fund' (optional dependencies kept)"
  exit 3
fi
case "$version" in
  *" $want" | "$want") ;;
  *) note "warning: $tear is '${version:-unknown}', not the pinned tear $want" ;;
esac

# --- Bun ----------------------------------------------------------------
if ! command -v bun >/dev/null 2>&1; then
  if [ -n "${BUN_INSTALL:-}" ]; then bun_dir="$BUN_INSTALL/bin"
  elif [ -n "${HOME:-}" ]; then bun_dir="$HOME/.bun/bin"
  else bun_dir="(no BUN_INSTALL or HOME)"
  fi
  if [ -x "$bun_dir/bun" ]; then
    export PATH="$bun_dir:$PATH"
  elif [ "$sub" = test ]; then
    note "bun not found on PATH or in $bun_dir: tear runs *.tear.ts hosts in Bun (https://bun.sh; CI uses oven-sh/setup-bun)"
    exit 3
  fi
fi

# --- Namespaces ---------------------------------------------------------
no_ns=0
[ "${TEAR_NO_NAMESPACES:-}" != 1 ] || no_ns=1
# Given as an option of its own: not after `--` (the host's), not a value.
! has_flag --no-namespaces || no_ns=1
if [ "$no_ns" = 0 ] && [ "${TEAR_RUN_PROBE:-1}" != 0 ] && [ "$(uname -s)" = Linux ]; then
  probe_err="$(mktemp "${TMPDIR:-/tmp}/tear-run-probe.XXXXXX")"
  if ! "$tear" det exec -- true >/dev/null 2>"$probe_err"; then
    if grep -q unshare "$probe_err"; then
      note "this container denies unshare(); running with --no-namespaces (Ring 1 kept)"
      no_ns=1
    fi
  fi
  rm -f "$probe_err"
fi
if [ "$no_ns" = 1 ]; then
  export TEAR_NO_NAMESPACES=1
  if [ "$sub" = test ]; then
    has_flag --no-namespaces || args=(test --no-namespaces "${args[@]:1}")
  fi
fi

exec "$tear" ${args[@]+"${args[@]}"}
