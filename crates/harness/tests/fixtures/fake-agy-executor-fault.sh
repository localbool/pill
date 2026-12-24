#!/bin/sh
# fake agy for the B129 tests (acp_executor_fault.rs).
#
# antigravity-cli handed a gateway it refuses (plain http to a non-loopback
# host) writes `Ignoring admin settings: invalid admin settings: ...` to
# stderr as it starts, advertises no models, and settles every prompt
# end_turn with nothing, or only its warnings, as the reply. FAKE_AGY_FAULT=1
# in the run's env writes the stderr line; FAKE_AGY_CATALOG=none advertises
# no models. Each prompt picks a scenario by its words, and writes the
# process's pid to the path after `pidfile:`.

emit() { printf '%s\n' "$1"; }
rid() { printf '%s' "$1" | sed 's/.*"id":\([0-9]*\).*/\1/'; }
has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }
update() { emit "{\"method\":\"session/update\",\"params\":{\"sessionId\":\"agy-1\",\"update\":$1}}"; }
chunk() { update "{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"$1\"}}"; }
tool_open() { update "{\"sessionUpdate\":\"tool_call\",\"toolCallId\":\"$1\",\"title\":\"ls\",\"kind\":\"execute\",\"status\":\"in_progress\",\"rawInput\":{\"command\":\"ls\"}}"; }
tool_close() { update "{\"sessionUpdate\":\"tool_call_update\",\"toolCallId\":\"$1\",\"status\":\"completed\",\"rawOutput\":\"ok\"}"; }

OPTIONS='[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"gemini-3.7-flash-high","options":[{"value":"gemini-3.7-flash-high","name":"Gemini 3.7 Flash (High)"}]},{"id":"mode","name":"Session Mode","category":"mode","type":"select","currentValue":"default","options":[{"value":"default","name":"Default"},{"value":"auto_edit","name":"Auto Edit"},{"value":"yolo","name":"YOLO"}]}]'
MODE_ONLY='[{"id":"mode","name":"Session Mode","category":"mode","type":"select","currentValue":"default","options":[{"value":"default","name":"Default"},{"value":"auto_edit","name":"Auto Edit"},{"value":"yolo","name":"YOLO"}]}]'
if [ "$FAKE_AGY_CATALOG" = none ]; then OPTIONS="$MODE_ONLY"; fi

if [ "$FAKE_AGY_FAULT" = 1 ]; then
  printf '%s\n' 'Ignoring admin settings: invalid admin settings: gateway URL "http://100.64.0.7:7422" uses plain http to a non-loopback host; use https (http is only allowed for localhost)' >&2
  sleep 0.2
fi

while read -r line; do
  has "$line" '"id":' || continue
  id=$(rid "$line")
  if has "$line" '"method":"initialize"'; then
    emit "{\"id\":$id,\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{\"loadSession\":true},\"authMethods\":[]}}"
  elif has "$line" '"method":"session/new"'; then
    emit "{\"id\":$id,\"result\":{\"sessionId\":\"agy-1\",\"configOptions\":$OPTIONS}}"
  elif has "$line" '"method":"session/set_config_option"'; then
    emit "{\"id\":$id,\"result\":{\"configOptions\":$OPTIONS}}"
  elif has "$line" '"method":"session/prompt"'; then
    if has "$line" 'pidfile:'; then
      pidfile=$(printf '%s' "$line" | sed 's/.*pidfile:\([^ "\\]*\).*/\1/')
      printf '%s' "$$" > "$pidfile"
    fi
    if has "$line" 'scenario:silent'; then
      :
    elif has "$line" 'scenario:reasoning'; then
      update '{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Thinking it over."}}'
    elif has "$line" 'scenario:fault-then-answer'; then
      # the admin-settings line written mid-turn, the turn still answered.
      printf '%s\n' 'Ignoring admin settings: invalid admin settings: gateway URL "http://100.64.0.7:7422" uses plain http to a non-loopback host' >&2
      sleep 0.2
      chunk 'Here is the answer anyway.'
    elif has "$line" 'scenario:warnings'; then
      chunk 'failed to construct executor: plan model not specified'
    elif has "$line" 'scenario:tool'; then
      tool_open t1
      tool_close t1
    elif has "$line" 'scenario:quoted'; then
      chunk 'The CLI printed failed to construct executor: plan model not specified earlier, but this turn ran fine.'
    else
      chunk 'All done.'
    fi
    emit "{\"id\":$id,\"result\":{\"stopReason\":\"end_turn\"}}"
  else
    emit "{\"id\":$id,\"result\":{}}"
  fi
done
