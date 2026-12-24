#!/usr/bin/env bash
# Runs the scale simulation and samples the hub with perf while it runs:
# where the hub (or one of its threads) spends its processor time under load.
#
#   PROFILE_AFTER_S=10 PROFILE_FOR_S=30 PROFILE_THREAD=pill-record PROFILE_STACKS=1 \
#     bash bench/profile.sh            (after npm run build and npm run stand-in)
#
# PROFILE_THREAD names one of the hub's threads (`pill-record`, the record's
# writer); left out, the whole process. PROFILE_STACKS=1 records call stacks
# (DWARF) and reports by caller as well. perf runs under sudo when sudo needs
# no password, and as this user otherwise (perf_event_paranoid permitting);
# it never waits on a password prompt.
set -u
cd "$(dirname "$0")/.."
mkdir -p dist
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# The simulation writes the hub's process id here, so the hub sampled is
# this run's and no other.
SIM_HUB_PID_FILE="$work/hub.pid" SIM_OUT=${SIM_OUT:-dist/scale-result.json} node dist/bench/scale.js > dist/sim.log 2>&1 &
sim=$!
sleep "${PROFILE_AFTER_S:-10}"
hub=$(cat "$work/hub.pid" 2>/dev/null || true)
if [ -z "$hub" ]; then
  echo "profile: the hub's process id was not written within ${PROFILE_AFTER_S:-10} s; not sampled"
else
  as=()
  if sudo -n true 2>/dev/null; then
    as=(sudo -n)
  else
    echo "profile: sudo would ask for a password; perf runs as $(id -un)"
  fi
  target=(-p "$hub")
  if [ -n "${PROFILE_THREAD:-}" ]; then
    for task in /proc/"$hub"/task/*; do
      if [ "$(cat "$task/comm" 2>/dev/null)" = "$PROFILE_THREAD" ]; then target=(-t "$(basename "$task")"); fi
    done
  fi
  stacks=()
  if [ -n "${PROFILE_STACKS:-}" ]; then stacks=(--call-graph dwarf,32768); fi
  ${as[@]+"${as[@]}"} perf record -F 299 ${stacks[@]+"${stacks[@]}"} "${target[@]}" -o "$work/hub.perf" -- sleep "${PROFILE_FOR_S:-30}" > /dev/null 2>&1 \
    || echo "profile: perf record failed"
  echo "=== perf: self time (${PROFILE_THREAD:-whole hub})"
  ${as[@]+"${as[@]}"} perf report -i "$work/hub.perf" --stdio --no-children --sort symbol --percent-limit 0.8 -g none 2>/dev/null \
    | grep -v '^$' | grep -v '^#' | cut -c1-200 | head -60
  if [ -n "${PROFILE_STACKS:-}" ]; then
    echo "=== perf: with callees"
    ${as[@]+"${as[@]}"} perf report -i "$work/hub.perf" --stdio --children --sort symbol --percent-limit 3 -g none 2>/dev/null \
      | grep -v '^$' | grep -v '^#' | cut -c1-200 | head -80
  fi
fi
wait "$sim"
code=$?
cat dist/sim.log
exit $code
