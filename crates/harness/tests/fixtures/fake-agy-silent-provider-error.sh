#!/bin/sh
# fake agy for the #32234 tests (acp_silent_provider_error.rs).
#
# agy_acp_server 1.5.2 raises only Google's 400/401/403 out of a failed
# agent step: for a 429 or 5xx it only logs `local_connection.py:526] System
# step error (HTTP 429): ...` (behind the CLI's `harness stderr: Agent run
# failed: executor run failed: Error 429, ...`) and may settle the prompt
# end_turn with no reply, at the start of the turn or right after its tool
# calls. Each prompt picks a scenario by its words, and writes the process's
# pid to the path after `pidfile:`.
#
# Step 3 P1-1: `scenario:preempt-*` leaves the prompt open until our
# `session/cancel` (a steer's preempt), then settles it `cancelled`, first
# logging what the scenario's `cancel-says:` names: agy's own words for the
# run the cancel ended (`mcp`: the MCP start it aborted, `plain`: a cause
# that never says it was cancelled), or a genuine 429 racing the cancel
# (`429`). Only the first such prompt hangs: the steer's prompt, joined
# with it when it showed nothing, is answered.

emit() { printf '%s\n' "$1"; }
rid() { printf '%s' "$1" | sed 's/.*"id":\([0-9]*\).*/\1/'; }
has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }
update() { emit "{\"method\":\"session/update\",\"params\":{\"sessionId\":\"agy-1\",\"update\":$1}}"; }
chunk() { update "{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"$1\"}}"; }
tool_open() { update "{\"sessionUpdate\":\"tool_call\",\"toolCallId\":\"$1\",\"title\":\"ls\",\"kind\":\"execute\",\"status\":\"in_progress\",\"rawInput\":{\"command\":\"ls\"}}"; }
tool_close() { update "{\"sessionUpdate\":\"tool_call_update\",\"toolCallId\":\"$1\",\"status\":\"completed\",\"rawOutput\":\"$2\"}"; }

quota_429() {
  printf '%s\n' 'I1219 17:08:07.398112 48211 server.py:1904] harness stderr: Agent run failed: executor run failed: Error 429, Message: Individual quota reached for gemini-4-neon-high. Resets in 1h13m47s., Status: RESOURCE_EXHAUSTED, Details: [{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"QUOTA_EXHAUSTED","domain":"cloudcode-pa.googleapis.com","metadata":{"model":"gemini-4-neon-high","quotaResetDelay":"1h13m47s","quotaResetTimeStamp":"2026-12-19T18:21:55Z"}}]' >&2
  printf '%s\n' 'W1219 17:08:07.412093 48211 local_connection.py:526] System step error (HTTP 429): Agent execution terminated due to error. (agent executor error: Error 429, Message: Individual quota reached for gemini-4-neon-high. Resets in 1h13m47s., Status: RESOURCE_EXHAUSTED)' >&2
  sleep 0.2
}

# The same two lines with the prompt's response right behind them (M4).
quota_429_now() {
  printf '%s\n' 'I1219 17:08:07.398112 48211 server.py:1904] harness stderr: Agent run failed: executor run failed: Error 429, Message: Individual quota reached for gemini-4-neon-high. Resets in 1h13m47s., Status: RESOURCE_EXHAUSTED, Details: [{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"QUOTA_EXHAUSTED","domain":"cloudcode-pa.googleapis.com","metadata":{"model":"gemini-4-neon-high","quotaResetDelay":"1h13m47s","quotaResetTimeStamp":"2026-12-19T18:21:55Z"}}]' >&2
  printf '%s\n' 'W1219 17:08:07.412093 48211 local_connection.py:526] System step error (HTTP 429): Agent execution terminated due to error. (agent executor error: Error 429, Message: Individual quota reached for gemini-4-neon-high. Resets in 1h13m47s., Status: RESOURCE_EXHAUSTED)' >&2
}

pending=
hung=
cancel_says=

OPTIONS='[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"gemini-3.7-flash-high","options":[{"value":"gemini-3.7-flash-high","name":"Gemini 3.7 Flash (High)"}]},{"id":"mode","name":"Session Mode","category":"mode","type":"select","currentValue":"default","options":[{"value":"default","name":"Default"},{"value":"auto_edit","name":"Auto Edit"},{"value":"yolo","name":"YOLO"}]}]'

while read -r line; do
  if has "$line" '"method":"session/cancel"'; then
    if [ -n "$pending" ]; then
      case "$cancel_says" in
        mcp) printf '%s\n' 'I1219 17:08:09.100000 48211 server.py:1904] harness stderr: Agent run failed: executor run failed: MCP load failed for dia: context canceled' >&2 ;;
        plain) printf '%s\n' 'I1219 17:08:09.100000 48211 server.py:1904] harness stderr: Agent run failed: executor run failed: stream closed before the step finished' >&2 ;;
        429) quota_429_now ;;
      esac
      # Read before the response, so the harness has the line in hand.
      sleep 0.2
      emit "{\"id\":$pending,\"result\":{\"stopReason\":\"cancelled\"}}"
      pending=
    fi
    continue
  fi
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
    if [ -z "$hung" ] && has "$line" 'scenario:preempt-'; then
      hung=1
      cancel_says=
      has "$line" 'cancel-says:mcp' && cancel_says=mcp
      has "$line" 'cancel-says:plain' && cancel_says=plain
      has "$line" 'cancel-says:429' && cancel_says=429
      if has "$line" 'scenario:preempt-after-tool'; then
        chunk 'Let me look at the site.'
        tool_open t1
        tool_close t1 ok
      elif has "$line" 'scenario:preempt-after-429'; then
        quota_429
      fi
      # Open until our session/cancel.
      pending=$id
      continue
    elif has "$line" 'scenario:quota-no-sleep'; then
      # M4: the response races the stderr lines, no pause between.
      quota_429_now
    elif has "$line" 'scenario:quota-at-start'; then
      # Hit #2: nothing answered, the run ended on the limit.
      quota_429
    elif has "$line" 'scenario:quota-after-tool'; then
      # Hit #1: the agent acted, then the run ended on the limit with no
      # reply after its tool call.
      chunk 'Let me look at the site.'
      tool_open t1
      tool_close t1 ok
      quota_429
    elif has "$line" 'scenario:outage-at-start'; then
      printf '%s\n' 'W1219 09:12:44.501230 3317 local_connection.py:526] System step error (HTTP 503): Agent execution terminated due to error. (agent executor error: Error 503, Message: The service is currently unavailable., Status: UNAVAILABLE)' >&2
      sleep 0.2
    elif has "$line" 'scenario:retry-then-answer'; then
      # agy retries a passing 429 itself and answers.
      printf '%s\n' 'I1219 17:07:58.001100 48211 server.py:1904] harness stderr: W1219 17:07:58.001100 48211 planner_generator.go:388] Encountered retryable api error. retrying in 4s: Error 429, Message: Resource has been exhausted (e.g. check quota)., Status: RESOURCE_EXHAUSTED' >&2
      sleep 0.2
      chunk 'All done after a retry.'
    elif has "$line" 'scenario:tool-output-quotes-it'; then
      # A tool's output (a grep over node.log) quotes the words; agy logs
      # it, never as its own record.
      tool_open t1
      printf '%s\n' 'I1219 17:07:58.001100 48211 server.py:2210] tool output: node.log:1659364: W1219 local_connection.py:526] System step error (HTTP 429): Agent execution terminated due to error.' >&2
      sleep 0.2
      tool_close t1 'node.log:1659364: W1219 local_connection.py:526] System step error (HTTP 429)'
    elif has "$line" 'scenario:quota-then-answer'; then
      # The line came, yet the agent answered after it.
      quota_429
      chunk 'Here is the answer anyway.'
    elif has "$line" 'scenario:quiet'; then
      :
    else
      chunk 'All done.'
    fi
    emit "{\"id\":$id,\"result\":{\"stopReason\":\"end_turn\"}}"
  else
    emit "{\"id\":$id,\"result\":{}}"
  fi
done
