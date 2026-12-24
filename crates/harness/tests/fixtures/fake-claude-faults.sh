#!/bin/sh
# Fake Claude Code CLI for the fault matrix (claude_fault_matrix.rs).
#
# Answers the SDK `initialize`, reads the first user line, writes its pid to
# `claude.pid` in its working folder, and plays the stream-json a live CLI
# was seen to emit for each fault:
#
#   refusal-200        HTTP 200 policy refusal: redacted_thinking only, zero
#                      text deltas, stop_reason "refusal", result success ""
#   gateway-401-retry  two api_retry frames for a 401 the pill.dev gateway
#                      answered (unknown_token), then the CLI keeps waiting
#   gateway-401-result the CLI gives up on that 401: a result error whose
#                      text carries the gateway's own words
#   gateway-401-fail:<code>
#                      the gateway's 401 <code> with `x-should-retry: false`:
#                      no api_retry, at once a synthetic authentication_failed
#                      message in the gateway's words, then a result error
#   upstream-401-once  one 401 api_retry, then the call goes through
#   gw-token-401x3-ok
#                      three 401 api_retry frames (a wake racing its turn's
#                      opening at the gateway), then the call goes through
#   gw-token-401x4 four 401 api_retry frames, then the CLI keeps waiting
#   empty-502-retried  a 502 with an empty body retried by the CLI, then a
#                      real answer: nothing of the 502 in the reply
#   empty-502-giveup   the CLI gives up on 502 empty completions
#   large-stdout       600 KiB of text + emoji, ANSI, quotes, NUL, bad bytes
#   crash-mid-turn     text, then the CLI is SIGKILLed mid-turn
#   partial-trunc-retried
#                      thinking and text stream, the SSE is cut before
#                      message_stop, the CLI says api_retry and streams the
#                      answer again whole (WS3: PARTIAL-TRUNC1241)
#   partial-trunc-after-tool
#                      the same cut, after a finished Read step

read -r first || exit 1
while :; do
  case "$first" in
    *'"request_id":"zeron_initialize"'*)
      printf '%s\n' '{"type":"control_response","response":{"subtype":"success","request_id":"zeron_initialize","response":{}}}'
      read -r first || exit 1
      ;;
    *) break ;;
  esac
done

emit() { printf '%s\n' "$1"; }
printf '%s' "$$" > claude.pid
init() { emit '{"type":"system","subtype":"init","model":"claude-haiku-5-5","tools":["Bash","Read"],"cwd":"/tmp","session_id":"sess-fault"}'; }
delta() { emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"$1\"}}}"; }
ok() { emit "{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"$1\",\"errors\":[],\"usage\":{\"input_tokens\":10,\"output_tokens\":2},\"session_id\":\"sess-fault\"}"; }
# Waits for stdin to close (the harness retiring us), at most 30 s.
park() { ( sleep 30; kill $$ ) >/dev/null 2>&1 & while read -r _; do :; done; }

case "$first" in

*scenario:refusal-200*)
  init
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_start","message":{"id":"msg_r","type":"message","role":"assistant","model":"claude-haiku-5-5","content":[],"stop_reason":null,"usage":{"input_tokens":10,"output_tokens":0}}}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_start","index":0,"content_block":{"type":"redacted_thinking","data":"EuYBCkQYAiJA"}}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_stop","index":0}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_delta","delta":{"stop_reason":"refusal","stop_sequence":null},"usage":{"output_tokens":0}}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_stop"}}'
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"id":"msg_r","role":"assistant","model":"claude-haiku-5-5","content":[{"type":"redacted_thinking","data":"EuYBCkQYAiJA"}],"stop_reason":"refusal","usage":{"input_tokens":10,"output_tokens":0}}}'
  emit '{"type":"result","subtype":"success","is_error":false,"result":"","stop_reason":"refusal","errors":[],"usage":{"input_tokens":10,"output_tokens":0},"session_id":"sess-fault"}'
  ;;

*scenario:gateway-401-retry*)
  init
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512.4,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1103.9,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  park
  ;;

*scenario:gateway-401-result*)
  init
  emit '{"type":"result","subtype":"success","is_error":true,"result":"API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"pill.dev gateway: the token belongs to no thread\",\"code\":\"unknown_token\"}}","errors":[],"api_error_status":401,"terminal_reason":"api_error","usage":{"input_tokens":0,"output_tokens":0},"session_id":"sess-fault"}'
  ;;

*scenario:gateway-401-fail:*)
  code=$(printf '%s' "$first" | sed -n 's/.*scenario:gateway-401-fail:\([a-z_]*\).*/\1/p')
  case "$code" in
    no_token) words='the request carries no token' ;;
    unknown_token) words='the token belongs to no thread' ;;
    thread_ended) words="the token's thread has ended" ;;
    *) words="the token's thread has no open turn" ;;
  esac
  said="Failed to authenticate. API Error: 401 pill.dev gateway: $words"
  init
  emit "{\"type\":\"assistant\",\"parent_tool_use_id\":null,\"message\":{\"id\":\"msg_a\",\"role\":\"assistant\",\"model\":\"<synthetic>\",\"content\":[{\"type\":\"text\",\"text\":\"$said\"}]},\"error\":\"authentication_failed\",\"api_error_status\":401,\"session_id\":\"sess-fault\"}"
  emit "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":true,\"result\":\"$said\",\"errors\":[],\"api_error_status\":401,\"terminal_reason\":\"api_error\",\"usage\":{\"input_tokens\":0,\"output_tokens\":0},\"session_id\":\"sess-fault\"}"
  ;;

*scenario:gw-token-401x3-ok*)
  init
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512.4,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1103.9,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  emit '{"type":"system","subtype":"api_retry","attempt":3,"max_retries":10,"retry_delay_ms":2207.1,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  delta 'admitted'
  ok 'admitted'
  ;;

*scenario:gw-token-401x4*)
  init
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512.4,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1103.9,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  emit '{"type":"system","subtype":"api_retry","attempt":3,"max_retries":10,"retry_delay_ms":2207.1,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  emit '{"type":"system","subtype":"api_retry","attempt":4,"max_retries":10,"retry_delay_ms":4391.0,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  park
  ;;

*scenario:upstream-401-once*)
  init
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":498.0,"error_status":401,"error":"authentication_failed","session_id":"sess-fault"}'
  delta 'renewed'
  ok 'renewed'
  ;;

*scenario:empty-502-retried*)
  init
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":520.0,"error_status":502,"error":"server_error","session_id":"sess-fault"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1040.0,"error_status":502,"error":"server_error","session_id":"sess-fault"}'
  delta 'real answer'
  ok 'real answer'
  ;;

*scenario:empty-502-giveup*)
  init
  emit '{"type":"result","subtype":"success","is_error":true,"result":"API Error: 502 ","errors":[],"api_error_status":502,"terminal_reason":"api_error","usage":{"input_tokens":0,"output_tokens":0},"session_id":"sess-fault"}'
  ;;

*scenario:large-stdout*)
  init
  big=$(head -c 614400 /dev/zero | tr '\0' 'x')
  delta "$big"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"|🧪 \u001b[31mred\u001b[0m \"unmatched \u0000 \u0007|"}}}'
  printf '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"bad:\377\376:end"}}}\n'
  printf 'not json at all \033[2K\r\n'
  ok 'big'
  ;;

*scenario:partial-trunc-retried*)
  init
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm"}}}'
  delta 'PARTIAL-'
  delta 'TRUNC'
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":530.0,"error":"unknown","session_id":"sess-fault"}'
  delta '1241'
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"id":"msg_2","role":"assistant","model":"claude-haiku-5-5","content":[{"type":"text","text":"1241"}],"stop_reason":"end_turn","usage":{"input_tokens":10,"output_tokens":2}}}'
  ok '1241'
  ;;

*scenario:partial-trunc-after-tool*)
  init
  delta 'Checking files...'
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"id":"msg_1","role":"assistant","model":"claude-haiku-5-5","content":[{"type":"text","text":"Checking files..."},{"type":"tool_use","id":"toolu_read","name":"Read","input":{"file_path":"/tmp/notes.txt"}}],"stop_reason":"tool_use","usage":{"input_tokens":10,"output_tokens":5}}}'
  emit '{"type":"user","parent_tool_use_id":null,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_read","content":"notes","is_error":false}]}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm..."}}}'
  delta 'PARTIAL-TRUNC'
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":530.0,"error":"unknown","session_id":"sess-fault"}'
  delta '1241'
  ok '1241'
  ;;

*scenario:crash-mid-turn*)
  init
  delta 'partial '
  kill -9 $$
  ;;

*)
  init
  delta 'All done.'
  ok 'All done.'
  ;;
esac
