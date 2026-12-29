#!/bin/sh
# fake acp agent that wedges in one chosen step of the setup handshake, for
# the phase-attribution tests (B111).
#
# advertises antigravity 1.3's restore capabilities (loadSession and
# sessionCapabilities.resume, so antigravity restores by session/resume) and
# answers every request except the one FAKE_ACP_HANG names, which it keeps
# reading past without ever answering: initialize, session/resume,
# session/new, config (session/set_config_option) or session/prompt. writes
# its pid to FAKE_ACP_PIDFILE when set, so a test can check the run killed it.
#
# FAKE_ACP_PROMPT says how a prompt ends: refused (an rpc error at once) or
# cancelled (nothing until a session/cancel, then as cancelled).
# FAKE_ACP_LINGERS=1 keeps the process there once its stdin has ended.
#
# FAKE_ACP_CRASH_LEAVING names a file: its first prompt then kills it, with a
# child of its own left running that ignores SIGTERM, the pid in that file.

emit() { printf '%s\n' "$1"; }
rid() { printf '%s' "$1" | sed 's/.*"id":\([0-9]*\).*/\1/'; }
has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }

[ -n "${FAKE_ACP_PIDFILE:-}" ] && printf '%s' "$$" > "$FAKE_ACP_PIDFILE"
HANG=${FAKE_ACP_HANG:-}
OPTIONS='[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"gemini-3.7-flash-high","options":[{"value":"gemini-3.7-flash-high","name":"Gemini 3.7 Flash (High)"},{"value":"gemini-3.1-pro-low","name":"Gemini 3.1 Pro (Low)"}]}]'

while read -r line; do
  if has "$line" '"method":"session/cancel"' && [ -n "${held:-}" ]; then
    emit "{\"id\":$held,\"result\":{\"stopReason\":\"cancelled\"}}"
    held=
  fi
  has "$line" '"id":' || continue
  id=$(rid "$line")
  if has "$line" '"method":"initialize"'; then
    [ "$HANG" = initialize ] && continue
    emit "{\"id\":$id,\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{\"loadSession\":true,\"sessionCapabilities\":{\"resume\":{}}},\"authMethods\":[]}}"
  elif has "$line" '"method":"session/resume"' || has "$line" '"method":"session/load"'; then
    # the real agent's stderr before the wedge: signed in, mcp booting.
    printf 'User is already onboarded\nloading mcp_servers.py\n' >&2
    [ "$HANG" = session/resume ] && continue
    emit "{\"id\":$id,\"result\":{\"configOptions\":$OPTIONS}}"
  elif has "$line" '"method":"session/new"'; then
    [ "$HANG" = session/new ] && continue
    emit "{\"id\":$id,\"result\":{\"sessionId\":\"hang-fresh\",\"configOptions\":$OPTIONS}}"
  elif has "$line" '"method":"session/set_config_option"'; then
    [ "$HANG" = config ] && continue
    emit "{\"id\":$id,\"result\":{\"configOptions\":$OPTIONS}}"
  elif has "$line" '"method":"session/prompt"'; then
    if [ -n "${FAKE_ACP_CRASH_LEAVING:-}" ]; then
      sh -c 'trap "" TERM; printf "%s" "$$" > "$1"; exec sleep 60' leftover "$FAKE_ACP_CRASH_LEAVING" </dev/null >/dev/null 2>&1 &
      while [ ! -s "$FAKE_ACP_CRASH_LEAVING" ]; do sleep 0.02; done
      exit 3
    fi
    [ "$HANG" = session/prompt ] && continue
    case "${FAKE_ACP_PROMPT:-}" in
      refused) emit "{\"id\":$id,\"error\":{\"code\":-32603,\"message\":\"not today\"}}"; continue ;;
      cancelled) held=$id; continue ;;
    esac
    emit "{\"method\":\"session/update\",\"params\":{\"sessionId\":\"hang-fresh\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"ok\"}}}}"
    emit "{\"id\":$id,\"result\":{\"stopReason\":\"end_turn\"}}"
  else
    emit "{\"id\":$id,\"result\":{}}"
  fi
done
[ -z "${FAKE_ACP_LINGERS:-}" ] || exec sleep 60
