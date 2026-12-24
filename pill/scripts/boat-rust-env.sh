# shellcheck shell=sh
# Sourced before cargo on a Linux build sandbox (pill/scripts/home-rust's
# Home Sandbox VM, which sources it before every run; a boat.dev sandbox of
# Pill's own job_start; or any Linux build box). The name is historical:
# nothing here calls the boat CLI.
#
#   . pill/scripts/boat-rust-env.sh
#
# Puts the tools from boat-rust-tools.sh on PATH and holds cargo's jobs to the
# memory. mold needs nothing here: pill/scripts/fast-link finds it.
#
# sccache (RUSTC_WRAPPER) is shared across sandboxes through one S3 bucket,
# Cloudflare R2 or any S3-compatible store, and only then is it on by
# itself: PILL_SCCACHE unset (or `auto`) turns it on when sccache is on PATH,
# SCCACHE_BUCKET is set and so are credentials (AWS_ACCESS_KEY_ID and
# AWS_SECRET_ACCESS_KEY, or SCCACHE_S3_NO_CREDENTIALS true, 1 or on, in any
# case, as sccache reads it, for a public read-only bucket). For R2 set SCCACHE_ENDPOINT too
# (https://<account>.r2.cloudflarestorage.com); its region is then `auto`
# unless SCCACHE_REGION says otherwise. Keys go under SCCACHE_S3_KEY_PREFIX,
# by default `pill-rust`. A hit needs the same checkout path and CARGO_HOME
# (sccache keys on them): every home-rust VM has /workspace/pill-src, and
# every job_start sandbox on one provider its own work folder (a boat.dev
# one, /home/user/work), so hits are shared within each, not across them.
# PILL_SCCACHE=0 keeps it off whatever is set; PILL_SCCACHE=1 turns it on
# without a bucket too, cached on the sandbox's disk (SCCACHE_DIR).
# A RUSTC_WRAPPER the caller set beforehand to anything but `sccache` (a
# wrapper of its own, or sccache by a path) is the caller's: it is kept and
# sccache is neither started nor set up here, said once on stderr only when
# PILL_SCCACHE=1 asked for it.
#
# It fails open: with no sccache, no bucket or no credentials, rustc runs as
# before. When on, its server is started here; one that will not start (a
# bucket it cannot reach, credentials it is refused) leaves sccache off with
# one line on stderr, and a cache that stops answering later is passed over
# (SCCACHE_IGNORE_SERVER_IO_ERROR): rustc runs itself. The server never
# stops for being idle (SCCACHE_IDLE_TIMEOUT=0): one that stopped during a
# long link of a pill-hub test binary, its client still to come back, may be
# what twice failed a hub test compile (exit status 2, nothing said) when it
# ran with the default 10 minutes. sccache does not cache what links (test
# binaries, bins, proc-macros): it saves the dependencies' compiles, which
# are most of pill/'s crates. Incremental compilation is off under sccache,
# even if asked for: sccache cannot cache it, and its hit rate is best
# without it.
#
# Cargo's jobs are held to the memory: the first job is given 13 GiB, each
# further one 2.25 GiB, at least one and at most one per CPU. So a box of up
# to 15 GiB builds with CARGO_BUILD_JOBS=1, 16 GiB (large, 8 CPUs, 15.6 GiB
# usable) with 2 and 32 GiB (xlarge, 16 CPUs, 31.3 GiB usable) with 9. The
# first is that big for pill-hub's lib alone, whose release rustc held 9.4
# GiB at 2 jobs and 13.4 at 9 (cargo's jobs are also how many codegen threads
# it runs). Measured on a release build of the hub (Dec 2026): at 4 jobs a
# large box had pill-hub, pill-record and pill-proto compiling at once and
# reached 14.8 GiB, and some such builds were killed out of memory (SIGKILL);
# at 2 it peaked at 12.2. Fewer codegen units are no cure: with 4 of them
# pill-hub alone passed 14.7 GiB. The memory is MemTotal, or the cgroup v2
# limit (memory.max) when that is lower. With no MemTotal to read (not Linux,
# or nothing readable), nothing is set. CARGO_BUILD_JOBS set beforehand is
# kept.
#
# Incremental compilation is off (CARGO_INCREMENTAL=0) unless set beforehand,
# as in CI: a sandbox builds once and is thrown away, and pill's incremental
# folders run to gigabytes, enough to fill a sandbox's disk (os error 28).
#
# Safe to source under `set -eu` (and pipefail), from sh, dash or bash; it
# leaves no variable of its own (_pbe_*) behind and ends with status 0, so
# `. boat-rust-env.sh && cargo ...` runs cargo. PILL_BOAT_MEMINFO and
# PILL_BOAT_CGROUP_MEM_MAX name other files to read, for tests.
export PATH="$HOME/.local/bin:$PATH"
if [ -z "${CARGO_BUILD_JOBS:-}" ]; then
  _pbe_mem_kib=0
  _pbe_f=${PILL_BOAT_MEMINFO:-/proc/meminfo}
  if [ -r "$_pbe_f" ]; then
    _pbe_mem_kib=$(awk '/^MemTotal:/ { print $2; exit }' "$_pbe_f" 2>/dev/null || true)
  fi
  # Numbers are taken only as plain digits, with no leading zero (a shell may
  # read one as octal) and at most 18 of them (past any real size, and the
  # shell's arithmetic); anything else is passed over.
  case "$_pbe_mem_kib" in '' | *[!0-9]* | 0?*) _pbe_mem_kib=0 ;; esac
  if [ "${#_pbe_mem_kib}" -gt 18 ]; then _pbe_mem_kib=0; fi
  _pbe_f=${PILL_BOAT_CGROUP_MEM_MAX:-/sys/fs/cgroup/memory.max}
  if [ "$_pbe_mem_kib" -gt 0 ] && [ -r "$_pbe_f" ]; then
    # `max` is no limit.
    _pbe_cg=$(cat "$_pbe_f" 2>/dev/null || true)
    case "$_pbe_cg" in '' | *[!0-9]* | 0*) _pbe_cg= ;; esac
    if [ -n "$_pbe_cg" ] && [ "${#_pbe_cg}" -le 18 ] && [ $((_pbe_cg / 1024)) -gt 0 ] && [ $((_pbe_cg / 1024)) -lt "$_pbe_mem_kib" ]; then
      _pbe_mem_kib=$((_pbe_cg / 1024))
    fi
  fi
  if [ "$_pbe_mem_kib" -gt 0 ]; then
    _pbe_cpus=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
    case "$_pbe_cpus" in '' | *[!0-9]* | 0*) _pbe_cpus=1 ;; esac
    if [ "${#_pbe_cpus}" -gt 18 ]; then _pbe_cpus=1; fi
    # 13 GiB, then 2.25 GiB a job (in KiB). Below 13 GiB the shell's division
    # rounds to zero or less: the floor of one, below, holds.
    _pbe_jobs=$((1 + (_pbe_mem_kib - 13631488) / 2359296))
    if [ "$_pbe_jobs" -gt "$_pbe_cpus" ]; then _pbe_jobs=$_pbe_cpus; fi
    if [ "$_pbe_jobs" -lt 1 ]; then _pbe_jobs=1; fi
    export CARGO_BUILD_JOBS=$_pbe_jobs
  fi
  unset _pbe_mem_kib _pbe_f _pbe_cg _pbe_cpus _pbe_jobs
fi
if [ -z "${CARGO_INCREMENTAL:-}" ]; then export CARGO_INCREMENTAL=0; fi
# Test builds carry no debug info on Linux (CARGO_PROFILE_TEST_DEBUG=0)
# unless set beforehand. [profile.test] keeps line tables for our own crates
# (pill/Cargo.toml), and every one of pill-hub's integration test files links
# into a binary of its own: built at once, they outgrew a default boat.dev
# sandbox's 79 GB disk (os error 28 as they linked). Panics still name the
# file and line; only a backtrace's lines go. A Mac's builds are left as
# they are.
if [ -z "${CARGO_PROFILE_TEST_DEBUG:-}" ] && [ "$(uname -s 2>/dev/null)" = Linux ]; then
  export CARGO_PROFILE_TEST_DEBUG=0
fi
# The hub's integration tests keep their folders (each test's hub, with its
# record and keys stores, and the stand-in programs it runs) in memory on
# Linux: PILL_TEST_SCRATCH_DIR, read by pill/crates/hub/tests/common, is set
# to a folder of this user's own in /dev/shm when that is a tmpfs, writable,
# not noexec (the stand-ins run from there) and has at least 1 GiB free. On a
# boat.dev xlarge sandbox an fsync() on its disk took 1.4 ms alone and up to
# 13 ms with 16 at once, against about 1 us on its /dev/shm, and sixteen
# test hubs syncing their stores at once on the disk took 55-65 s to start
# and failed tests on their deadlines. Only these tests' folders go there:
# TMPDIR is left alone, so rustc's and the linker's files never fill memory.
# PILL_TEST_SCRATCH_DIR set beforehand (empty included) is kept, as is a
# Mac's (or any not Linux) temporary folder. PILL_BOAT_SHM and
# PILL_BOAT_MOUNTS name another folder and mount table, for tests.
if [ -z "${PILL_TEST_SCRATCH_DIR+x}" ] && [ "$(uname -s 2>/dev/null)" = Linux ]; then
  _pbe_shm=${PILL_BOAT_SHM:-/dev/shm}
  _pbe_f=${PILL_BOAT_MOUNTS:-/proc/mounts}
  # The last mount on it is the one seen; its type and options.
  _pbe_fs=
  if [ -r "$_pbe_f" ]; then
    _pbe_fs=$(awk -v at="$_pbe_shm" '$2 == at { fs = $3 "," $4 } END { print fs }' "$_pbe_f" 2>/dev/null || true)
  fi
  case ",$_pbe_fs," in
    ,tmpfs,*,noexec,*) ;;
    ,tmpfs,*)
      if [ -d "$_pbe_shm" ] && [ -w "$_pbe_shm" ]; then
        _pbe_free=$(df -Pk "$_pbe_shm" 2>/dev/null | awk 'NR == 2 { print $4 }' 2>/dev/null || true)
        case "$_pbe_free" in '' | *[!0-9]* | 0?*) _pbe_free=0 ;; esac
        if [ "${#_pbe_free}" -gt 18 ]; then _pbe_free=0; fi
        if [ "$_pbe_free" -ge 1048576 ]; then
          _pbe_dir="$_pbe_shm/pill-tests-$(id -u 2>/dev/null || echo 0)"
          # Its own, never one another user made first in a shared /dev/shm.
          mkdir -m 700 "$_pbe_dir" 2>/dev/null || true
          if [ -d "$_pbe_dir" ] && [ ! -L "$_pbe_dir" ] && [ -O "$_pbe_dir" ] && [ -w "$_pbe_dir" ]; then
            export PILL_TEST_SCRATCH_DIR="$_pbe_dir"
          fi
        fi
      fi
      ;;
  esac
  unset _pbe_shm _pbe_f _pbe_fs _pbe_free _pbe_dir
fi
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
_pbe_sc=${PILL_SCCACHE:-auto}
if [ "$_pbe_sc" = auto ]; then
  _pbe_sc=0
  if [ -n "${SCCACHE_BUCKET:-}" ]; then
    if [ -n "${AWS_ACCESS_KEY_ID:-}" ] && [ -n "${AWS_SECRET_ACCESS_KEY:-}" ]; then _pbe_sc=1; fi
    case "${SCCACHE_S3_NO_CREDENTIALS:-}" in [Tt][Rr][Uu][Ee] | 1 | [Oo][Nn]) _pbe_sc=1 ;; esac
  fi
fi
case "${RUSTC_WRAPPER:-}" in
  '' | sccache) ;;
  *)
    if [ "$_pbe_sc" = 1 ] && [ "${PILL_SCCACHE:-}" = 1 ]; then
      echo "boat-rust-env: RUSTC_WRAPPER is already set ($RUSTC_WRAPPER); leaving sccache to it" >&2
    fi
    _pbe_sc=0
    ;;
esac
if [ "$_pbe_sc" = 1 ] && command -v sccache >/dev/null 2>&1; then
  if [ -n "${SCCACHE_BUCKET:-}" ]; then
    export SCCACHE_S3_KEY_PREFIX="${SCCACHE_S3_KEY_PREFIX:-pill-rust}"
    if [ -n "${SCCACHE_ENDPOINT:-}" ] && [ -z "${SCCACHE_REGION:-}" ]; then export SCCACHE_REGION=auto; fi
  else
    export SCCACHE_DIR="${SCCACHE_DIR:-$HOME/.cache/sccache}"
    export SCCACHE_CACHE_SIZE="${SCCACHE_CACHE_SIZE:-40G}"
  fi
  export SCCACHE_IGNORE_SERVER_IO_ERROR=1
  export SCCACHE_IDLE_TIMEOUT=0
  # The server checks its storage as it starts: sccache 0.21's
  # `--start-server` exits 2 when it cannot read the bucket ("cache storage
  # failed to read"), and 2 with "Address in use" when a server already runs
  # (sourced a second time), which is up. `--show-stats` cannot tell: it
  # exits 0 with no server at all. Held to 30 seconds where `timeout` is
  # there, so a bucket that never answers costs no more than that.
  _pbe_up=0
  if command -v timeout >/dev/null 2>&1; then
    if _pbe_out=$(timeout 30 sccache --start-server 2>&1); then _pbe_up=1; fi
  elif _pbe_out=$(sccache --start-server 2>&1); then
    _pbe_up=1
  fi
  case "$_pbe_out" in *"Address in use"*) _pbe_up=1 ;; esac
  if [ "$_pbe_up" = 1 ]; then
    export RUSTC_WRAPPER=sccache
    export CARGO_INCREMENTAL=0
  else
    echo "boat-rust-env: sccache's server would not start (bucket ${SCCACHE_BUCKET:-none}); building without it" >&2
    if [ "${RUSTC_WRAPPER:-}" = sccache ]; then unset RUSTC_WRAPPER; fi
  fi
fi
unset _pbe_sc _pbe_up _pbe_out
