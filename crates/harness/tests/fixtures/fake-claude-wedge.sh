#!/bin/sh
# Fake Claude Code CLI that wedges mid-turn, for the watchdog, end-turn
# drain and exit-reaper tests in crates/harness/tests/claude_watchdog.rs.
#
# Answers the `initialize` handshake, reads the first user line, picks a
# scenario from its prompt (`scenario:<name> [<file>]`) and plays it. Where a
# scenario names a file, the fixture writes its own pid there (or, for the
# grandchild scenarios, the grandchild's), so the test can see it go.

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
uuid_of() { printf '%s\n' "$1" | sed 's/.*"uuid":"\([^"]*\)".*/\1/'; }
file_of() { printf '%s\n' "$1" | sed 's/.*scenario:[a-z-]* \([^" \\]*\).*/\1/'; }
init() {
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash","Read"],"cwd":"/tmp","session_id":"sess-wedge"}'
}
# The CLI took the opening message up (as 2.1.286+ says it).
started() {
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$(uuid_of "$1")\",\"state\":\"started\"}"
}
delta() {
  emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"$1\"}}}"
}
said() {
  emit "{\"type\":\"assistant\",\"parent_tool_use_id\":null,\"message\":{\"id\":\"msg_$2\",\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"$1\"}],\"stop_reason\":\"$2\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}}"
}
# The live CLI's model message (2.1.228+): its `assistant` frame carries no
# stop reason; the `message_delta` after it does, then `message_stop`.
said_live() {
  emit "{\"type\":\"assistant\",\"parent_tool_use_id\":null,\"message\":{\"id\":\"msg_live\",\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"$1\"}],\"stop_reason\":null,\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}}"
}
stopped() {
  emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"$1\",\"stop_sequence\":null},\"usage\":{\"output_tokens\":1}}}"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_stop"}}'
}
ok() {
  emit "{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"$1\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1},\"session_id\":\"sess-wedge\"}"
}
# A grandchild in a session of its own, holding stdout open: the CLI's
# process group going doesn't take it along. Its pid goes to `$1`.
grandchild() {
  python3 -c 'import os, sys, time
os.setsid()
open(sys.argv[1], "w").write(str(os.getpid()))
time.sleep(20)' "$1" &
  # Wait until it is set up and has said where it is.
  i=0
  while [ ! -s "$1" ] && [ $i -lt 100 ]; do sleep 0.02; i=$((i + 1)); done
}

case "$first" in

*scenario:silent-hang*)
  echo $$ > "$(file_of "$first")"
  init
  started "$first"
  delta 'working'
  # Wedged: alive, stdout open, nothing more.
  exec sleep 30
  ;;

*scenario:keepalive-stall*)
  echo $$ > "$(file_of "$first")"
  init
  started "$first"
  delta 'working'
  # Wedged with only bookkeeping on the wire.
  i=0
  while [ $i -lt 100 ]; do
    emit '{"type":"system","subtype":"session_state_changed","state":"running"}'
    emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"ping"}}'
    emit '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}'
    sleep 0.2
    i=$((i + 1))
  done
  ;;

*scenario:tool-hold*)
  init
  started "$first"
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"t-build","name":"Bash","input":{"command":"cargo build"}}],"stop_reason":"tool_use"}}'
  # The build runs silently past the bound, within its hold.
  sleep 2
  emit '{"type":"user","parent_tool_use_id":null,"message":{"content":[{"type":"tool_result","tool_use_id":"t-build","is_error":false,"content":"built"}]}}'
  delta 'built'
  said 'built' end_turn
  ok 'built'
  ;;

*scenario:question*)
  init
  started "$first"
  delta 'asking'
  emit '{"type":"control_request","request_id":"cr-q","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[{"header":"Choice","question":"Pick one","options":["A","B"],"multiSelect":false}]}}}'
  read -r answer || exit 1
  delta 'thanks'
  said 'thanks' end_turn
  ok 'answered'
  ;;

*scenario:end-turn-wedge*)
  echo $$ > "$(file_of "$first")"
  init
  started "$first"
  delta 'the answer'
  said 'the answer' end_turn
  # Wedged past a delivered reply: no result ever comes.
  exec sleep 30
  ;;

*scenario:live-end-turn-wedge*)
  echo $$ > "$(file_of "$first")"
  init
  started "$first"
  delta 'the answer'
  said_live 'the answer'
  stopped end_turn
  # Wedged past a delivered reply: no result ever comes.
  exec sleep 30
  ;;

*scenario:live-end-turn-continues*)
  init
  started "$first"
  delta 'first'
  said_live 'first'
  stopped end_turn
  # The turn goes on with a new message inside the drain, then is quiet
  # past it before its next output.
  sleep 0.3
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_start","message":{"stop_reason":null}}}'
  sleep 1.5
  delta 'more'
  said_live 'more'
  stopped end_turn
  ok 'done'
  ;;

*scenario:refusal-wedge*)
  init
  started "$first"
  said 'I cannot help with that.' refusal
  exec sleep 30
  ;;

*scenario:max-tokens-wedge*)
  init
  started "$first"
  delta 'a long'
  said_live 'a long'
  stopped max_tokens
  exec sleep 30
  ;;

*scenario:thinking-tokens*)
  init
  started "$first"
  delta 'thinking'
  # Summarized thinking: only the count of what the model generates.
  i=0
  while [ $i -lt 12 ]; do
    emit '{"type":"system","subtype":"thinking_tokens","estimated_tokens":3,"estimated_tokens_delta":3,"session_id":"sess-wedge"}'
    sleep 0.2
    i=$((i + 1))
  done
  delta 'done'
  said 'done' end_turn
  ok 'thought'
  ;;

*scenario:end-turn-then-result*)
  init
  started "$first"
  delta 'first'
  said 'first' end_turn
  ok 'first'
  # Parked warm: every later message gets a turn of its own.
  while read -r line; do
    case "$line" in
      *'"type":"user"'*)
        started "$line"
        delta 'second'
        said 'second' end_turn
        ok 'second'
        ;;
    esac
  done
  ;;

*scenario:tool-use-no-drain*)
  init
  started "$first"
  delta 'reading'
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"t-read","name":"Read","input":{"file_path":"/tmp/a"}}],"stop_reason":"tool_use"}}'
  sleep 0.6
  emit '{"type":"user","parent_tool_use_id":null,"message":{"content":[{"type":"tool_result","tool_use_id":"t-read","is_error":false,"content":"a"}]}}'
  delta 'read it'
  said 'read it' end_turn
  ok 'after tool'
  ;;

*scenario:grandchild-after-result*)
  grandchild "$(file_of "$first")"
  init
  started "$first"
  delta 'bye'
  said 'bye' end_turn
  ok 'bye'
  exit 0
  ;;

*scenario:grandchild-crash*)
  grandchild "$(file_of "$first")"
  init
  started "$first"
  delta 'partial'
  echo 'fatal: the fake CLI fell over' >&2
  exit 3
  ;;

*)
  emit '{"type":"result","subtype":"error_during_execution","errors":["unknown scenario"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-wedge"}'
  ;;
esac
