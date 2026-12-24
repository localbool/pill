#!/bin/sh
# Fake Codex app-server for the turn watchdog and the wedged-pipe reaper
# (codex_watchdog.rs).
#
# The handshake and thread start of fake-codex-faults.sh, then one
# turn/start after another, each playing a scenario picked by its prompt;
# the process stays up between turns and writes its pid to `codex.pid` in
# its working folder.
#
#   silent-hang        a delta, then nothing at all, for good
#   keepalive-stall    a delta, then only token-usage and rate-limit
#                      bookkeeping every 0.2 s, for good
#   exit-held-stdout   a delta, then the app-server exits while a grandchild
#                      (pid in `grandchild.pid`) keeps its stdout open
#   anything else      "ok:<n>" and completed

emit() { printf '%s\n' "$1"; }
rid() { printf '%s' "$1" | sed 's/.*"id":\([0-9]*\).*/\1/'; }
has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }

printf '%s' "$$" > codex.pid

read -r line || exit 1
has "$line" '"method":"initialize"' || exit 1
emit "{\"id\":$(rid "$line"),\"result\":{\"userAgent\":\"fake-codex-watchdog\"}}"
read -r line || exit 1
has "$line" '"method":"initialized"' || exit 1
read -r line || exit 1
if has "$line" '"method":"thread/start"' || has "$line" '"method":"thread/resume"'; then
  emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-w\"}}}"
else
  exit 1
fi

delta() { # $1 = turn, $2 = text
  emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-w\",\"turnId\":\"t-$1\",\"itemId\":\"m$1\",\"delta\":\"$2\"}}"
}

n=0
while read -r turnline; do
  has "$turnline" '"id":' || continue
  tid=$(rid "$turnline")
  if ! has "$turnline" '"method":"turn/start"'; then
    emit "{\"id\":$tid,\"result\":{}}"
    continue
  fi
  n=$((n + 1))
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-$n\"}}}"
  emit "{\"method\":\"turn/started\",\"params\":{\"threadId\":\"th-w\",\"turn\":{\"id\":\"t-$n\"}}}"
  case "$turnline" in
  *scenario:silent-hang*)
    delta "$n" "working"
    sleep 30
    exit 0
    ;;
  *scenario:keepalive-stall*)
    delta "$n" "working"
    i=0
    while [ "$i" -lt 150 ]; do
      sleep 0.2
      emit "{\"method\":\"thread/tokenUsage/updated\",\"params\":{\"threadId\":\"th-w\",\"turnId\":\"t-$n\",\"tokenUsage\":{\"total\":{\"inputTokens\":$i,\"outputTokens\":1,\"cachedInputTokens\":0,\"reasoningOutputTokens\":0,\"totalTokens\":$i},\"last\":{\"inputTokens\":1,\"outputTokens\":1,\"cachedInputTokens\":0,\"reasoningOutputTokens\":0,\"totalTokens\":2},\"modelContextWindow\":200000}}}"
      emit "{\"method\":\"account/rateLimits/updated\",\"params\":{\"rateLimits\":{\"primary\":{\"usedPercent\":1,\"windowDurationMins\":300,\"resetsAt\":null}}}}"
      emit "{\"method\":\"thread/status/changed\",\"params\":{\"threadId\":\"th-w\",\"status\":{\"type\":\"active\"}}}"
      i=$((i + 1))
    done
    exit 0
    ;;
  *scenario:exit-held-stdout*)
    delta "$n" "half"
    # A grandchild in the app-server's group holds stdout (and stderr) open
    # after the app-server itself is gone: EOF never comes on its own.
    sleep 30 &
    printf '%s' "$!" > grandchild.pid
    exit 0
    ;;
  *)
    delta "$n" "ok:$n"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-w\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  esac
done
