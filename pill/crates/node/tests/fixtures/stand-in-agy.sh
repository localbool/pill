#!/bin/sh
# A stand-in for Google Antigravity's ACP server (`agy acp`), as the engine
# drives it: `initialize` offers the browser sign-in (`oauth-personal`), and
# `authenticate` prints the address to open on stderr, as the real one does,
# then waits until the test says the browser part is done (the file named in
# STAND_IN_AGY_GO appears). It then keeps its credential where the real one
# keeps its own, under $GEMINI_HOME/antigravity-acp, and says it is signed
# in. With STAND_IN_AGY_REFUSE set it says the sign-in failed instead. A
# prompt is answered with one line.

emit() { printf '%s\n' "$1"; }
rid() { printf '%s' "$1" | sed 's/.*"id":\([0-9]*\).*/\1/'; }
has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }

OPTIONS='[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"stand-in-flash","options":[{"value":"stand-in-flash","name":"Stand-in Flash"}]}]'

while read -r line; do
  has "$line" '"id":' || continue
  id=$(rid "$line")
  if has "$line" '"method":"initialize"'; then
    emit "{\"id\":$id,\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{\"loadSession\":false},\"authMethods\":[{\"id\":\"oauth-personal\",\"name\":\"Log in with Google\"}]}}"
  elif has "$line" '"method":"authenticate"'; then
    has "$line" '"methodId":"oauth-personal"' || exit 1
    printf 'Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/auth?client_id=stand-in&state=stand-in-state\n' >&2
    n=0
    while [ ! -e "$STAND_IN_AGY_GO" ] && [ $n -lt 600 ]; do sleep 0.1; n=$((n + 1)); done
    if [ -n "${STAND_IN_AGY_REFUSE:-}" ]; then
      emit "{\"id\":$id,\"error\":{\"code\":-32000,\"message\":\"the account has no plan\"}}"
    else
      mkdir -p "$GEMINI_HOME/antigravity-acp"
      printf '{"access_token":"stand-in-secret-token"}\n' > "$GEMINI_HOME/antigravity-acp/acp_token.json"
      emit "{\"id\":$id,\"result\":{}}"
    fi
  elif has "$line" '"method":"session/new"'; then
    emit "{\"id\":$id,\"result\":{\"sessionId\":\"agy-1\",\"configOptions\":$OPTIONS}}"
  elif has "$line" '"method":"session/set_config_option"'; then
    emit "{\"id\":$id,\"result\":{\"configOptions\":$OPTIONS}}"
  elif has "$line" '"method":"session/prompt"'; then
    emit "{\"method\":\"session/update\",\"params\":{\"sessionId\":\"agy-1\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"The stand-in agy answers.\"}}}}"
    emit "{\"id\":$id,\"result\":{\"stopReason\":\"end_turn\"}}"
  else
    emit "{\"id\":$id,\"result\":{}}"
  fi
done
