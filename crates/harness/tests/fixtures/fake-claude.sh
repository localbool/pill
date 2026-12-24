#!/bin/sh
# Fake Claude Code CLI for zeron-harness tests.
#
# Reads the first stream-json user line from stdin, picks a scenario from the
# prompt text, and plays a scripted stream-json transcript on stdout —
# including control-channel round-trips read back from stdin. Frame shapes
# mirror live captures from CLI 2.1.228. Driven by
# crates/harness/tests/claude.rs.

read -r first || exit 1
# A run opens with an `initialize` control request (the SDK handshake); the
# real CLI answers it before the first user line. (Command discovery sends
# its own initialize as the only line — matched by its scenario below.)
initialized=false
while :; do
  case "$first" in
    *'"request_id":"zeron_initialize"'*)
      case "$first" in *'"perTaskStopAffordance":true'*) initialized=true ;; esac
      printf '%s\n' '{"type":"control_response","response":{"subtype":"success","request_id":"zeron_initialize","response":{}}}'
      read -r first || exit 1
      ;;
    *) break ;;
  esac
done

emit() { printf '%s\n' "$1"; }
uuid_of() { printf '%s\n' "$1" | sed 's/.*"uuid":"\([^"]*\)".*/\1/'; }

case "$first" in

*scenario:command-echo*)
  content=$(printf '%s\n' "$first" | sed 's/.*"content":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"$content\"}}}"
  emit '{"type":"result","subtype":"success","result":"echoed","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-command-echo"}'
  ;;

*scenario:title*)
  tools_off=false
  system_set=false
  mcp_off=false
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --tools) shift; [ "$1" = "" ] && tools_off=true ;;
      # The system prompt rides a file of its own, never the command line.
      --system-prompt) exit 1 ;;
      --system-prompt-file) shift; case "$(cat "$1")" in "You generate session titles."*) system_set=true ;; esac ;;
      --strict-mcp-config) mcp_off=true ;;
      --dangerously-skip-permissions) exit 1 ;;
    esac
    shift
  done
  [ "$tools_off" = true ] && [ "$system_set" = true ] && [ "$mcp_off" = true ] || exit 1
  emit '{"type":"control_request","request_id":"title-tool","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"touch should-not-exist"}}}'
  read -r response || exit 1
  case "$response" in *'"behavior":"deny"'*) ;; *) exit 1 ;; esac
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Fix Login Flow"}}}'
  emit '{"type":"result","subtype":"success","result":"Fix Login Flow","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-title"}'
  ;;

*scenario:mcp-config-file*)
  # The run's MCP servers ride a file, never the command line: the reply
  # says what was found, and the file's path, so the test can see it go.
  where='none'
  verdict='no config'
  prev=''
  for arg in "$@"; do
    case "$arg" in *PILL_TOOLS_KEY*|*mcpServers*) verdict='inline'; break ;; esac
    if [ "$prev" = "--mcp-config" ]; then
      where=$arg
      if [ -f "$arg" ] && [ -r "$arg" ]; then
        perms=$(ls -l "$arg" | cut -c1-10)
        case "$(cat "$arg")" in
          *'"PILL_TOOLS_KEY"'*) verdict="file $perms" ;;
          *) verdict='file without key' ;;
        esac
      else
        verdict='not a file'
      fi
    fi
    prev=$arg
  done
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-mcp-file"}'
  emit "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"$verdict|$where\"}}}"
  emit '{"type":"result","subtype":"success","result":"ok","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-mcp-file"}'
  ;;

*scenario:native-subagents*)
  # A bare `--disallowedTools` rule takes the tools out of the init frame's
  # list, as 2.1.310 does (it lists the `Agent` tool as `Task`). The reply
  # says whether the Zeron server in the `--mcp-config` file is
  # side-chats-only.
  tools='"Bash","Task","Workflow"'
  server='native subagents'
  prev=''
  for arg in "$@"; do
    [ "$arg" = "--disallowedTools=Agent,Task,Workflow" ] && tools='"Bash"'
    if [ "$prev" = "--mcp-config" ] && [ -f "$arg" ]; then
      case "$(cat "$arg")" in *'"ZERON_SIDE_CHATS_ONLY":"1"'*) server='side chats only' ;; esac
    fi
    prev=$arg
  done
  emit "{\"type\":\"system\",\"subtype\":\"init\",\"model\":\"claude-fable-5\",\"tools\":[$tools],\"cwd\":\"/tmp\",\"session_id\":\"sess-native\"}"
  emit "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"$server\"}}}"
  emit '{"type":"result","subtype":"success","result":"ok","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-native"}'
  ;;


*scenario:happy*)
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash","Read"],"cwd":"/tmp","session_id":"sess-1"}'
  # Re-emitted init mid-run (background-task wakeup): must be deduped.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash","Read"],"cwd":"/tmp","session_id":"sess-1"}'
  # Post-init system subtypes the 2.1.x CLI emits (thinking accounting,
  # session state): must be tolerated and dropped.
  emit '{"type":"system","subtype":"thinking_tokens","tokens":12}'
  emit '{"type":"system","subtype":"session_state_changed","state":"running"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"pondering"}}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}}'
  # Subagent frames (parent_tool_use_id set): tagged, never in the parent feed.
  emit '{"type":"stream_event","parent_tool_use_id":"sub-1","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"SUBAGENT"}}}'
  emit '{"type":"assistant","parent_tool_use_id":"sub-1","message":{"content":[{"type":"tool_use","id":"sub-tool","name":"Bash","input":{"command":"echo sub"}}]}}'
  emit '{"type":"user","parent_tool_use_id":"sub-1","message":{"content":[{"type":"tool_result","tool_use_id":"sub-tool","is_error":false}]}}'
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"text","text":"Hello"},{"type":"tool_use","id":"tool-1","name":"Bash","input":{"command":"ls -la"}},{"type":"tool_use","id":"tool-2","name":"mcp__linear__search","input":{"q":"bug"}}]}}'
  emit '{"type":"user","parent_tool_use_id":null,"message":{"content":[{"type":"tool_result","tool_use_id":"tool-1","is_error":false},{"type":"tool_result","tool_use_id":"tool-2","is_error":true}]}}'
  # Informational rate-limit status: stays quiet.
  emit '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}'
  emit '{"type":"result","subtype":"success","result":"done!","errors":[],"usage":{"input_tokens":10,"output_tokens":20},"session_id":"sess-1","total_cost_usd":0.01}'
  ;;

*scenario:wake*)
  # Eager-done + wake, the live-verified 2.1.228 background-subagent shape:
  # the parent turn settles with result #1 while the subagent still runs;
  # tagged subagent traffic continues; the CLI then wakes with a second init
  # (SAME session id) and settles the wake turn with result #2.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-wake"}'
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"toolu_agent","name":"Agent","input":{"description":"background task","run_in_background":true}}]}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"LAUNCHED"}}}'
  emit '{"type":"result","subtype":"success","result":"LAUNCHED","errors":[],"usage":{"input_tokens":5,"output_tokens":5},"session_id":"sess-wake"}'
  # Background subagent interior, after the eager done.
  emit '{"type":"stream_event","parent_tool_use_id":"toolu_agent","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"sub working"}}}'
  emit '{"type":"assistant","parent_tool_use_id":"toolu_agent","message":{"content":[{"type":"tool_use","id":"sub-t1","name":"Bash","input":{"command":"sleep 1"}}]}}'
  emit '{"type":"user","parent_tool_use_id":"toolu_agent","message":{"content":[{"type":"tool_result","tool_use_id":"sub-t1","is_error":false}]}}'
  # The wake turn: re-init (deduped), untagged output, second result.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-wake"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"subagent finished"}}}'
  emit '{"type":"result","subtype":"success","result":"wrapped up","errors":[],"usage":{"input_tokens":3,"output_tokens":3},"session_id":"sess-wake"}'
  ;;

*scenario:shellwake*)
  # A background shell and a background agent, then the CLI's own wake turn
  # (the frame order live-captured from 2.1.319: the turn ends with the shell
  # still running; task_notification, the roster drained, a fresh init, the
  # wake turn's result).
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-shellwake"}'
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"toolu_bg","name":"Bash","input":{"command":"cargo test","run_in_background":true}}]}}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"bn1","task_type":"local_bash","description":"Run the tests"},{"task_id":"ag1","task_type":"local_agent","description":"Review the diff"}]}'
  emit '{"type":"system","subtype":"task_started","task_id":"bn1","tool_use_id":"toolu_bg"}'
  emit '{"type":"user","parent_tool_use_id":null,"message":{"content":[{"type":"tool_result","tool_use_id":"toolu_bg","is_error":false,"content":"Command running in background with ID: bn1."}]}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"waiting on the tests"}}}'
  emit '{"type":"result","subtype":"success","result":"waiting on the tests","errors":[],"usage":{"input_tokens":5,"output_tokens":5},"session_id":"sess-shellwake"}'
  sleep 0.3
  emit '{"type":"system","subtype":"task_notification","task_id":"bn1","status":"completed"}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-shellwake"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"tests passed"}}}'
  emit '{"type":"result","subtype":"success","result":"tests passed","errors":[],"usage":{"input_tokens":3,"output_tokens":3},"session_id":"sess-shellwake"}'
  ;;

*scenario:askuser*)
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-ask"}'
  # A plain tool permission request: must be auto-allowed.
  emit '{"type":"control_request","request_id":"cr-0","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls"}}}'
  read -r resp0 || exit 1
  case "$resp0" in
  *'"request_id":"cr-0"'*'"behavior":"allow"'*) ;;
  *)
    emit '{"type":"result","subtype":"error_during_execution","errors":["bash tool was not allowed"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ask"}'
    exit 0
    ;;
  esac
  # AskUserQuestion: must be intercepted and answered via updatedInput.answers.
  emit '{"type":"control_request","request_id":"cr-1","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[{"header":"Choice","question":"Pick one","options":["A","B"],"multiSelect":false}]}}}'
  read -r resp1 || exit 1
  case "$resp1" in
  *'"behavior":"allow"'*)
    case "$resp1" in
    *'"Pick one":"B"'*)
      emit '{"type":"result","subtype":"success","result":"answered","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ask"}'
      ;;
    *)
      emit '{"type":"result","subtype":"error_during_execution","errors":["answers missing from updatedInput"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ask"}'
      ;;
    esac
    ;;
  *)
    emit '{"type":"result","subtype":"error_during_execution","errors":["AskUserQuestion was denied"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ask"}'
    ;;
  esac
  ;;

*scenario:closed-question*)
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-ask"}'
  # Questions closed unanswered come back as a deny, never an empty allow.
  emit '{"type":"control_request","request_id":"cr-1","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[{"header":"Choice","question":"Pick one","options":["A","B"],"multiSelect":false}]}}}'
  read -r resp1 || exit 1
  case "$resp1" in
  *'"request_id":"cr-1"'*'"behavior":"deny"'*'dismissed'*)
    emit '{"type":"result","subtype":"success","result":"declined","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ask"}'
    ;;
  *)
    emit '{"type":"result","subtype":"error_during_execution","errors":["closed questions were not denied"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ask"}'
    ;;
  esac
  ;;

*scenario:steer*)
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-steer"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"first"}}}'
  # The queued steering user line, applied at "the step boundary" (here: now).
  read -r steer || exit 1
  case "$steer" in *'"priority":"now"'*) ;; *) exit 9 ;; esac
  # Old output continues until Claude actually consumes the input.
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"-still-first"}}}'
  emit "$steer"
  content=$(printf '%s\n' "$steer" | sed 's/.*"content":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"steered:$content\"}}}"
  emit '{"type":"result","subtype":"success","result":"steered","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-steer"}'
  ;;

*scenario:priority-probe*)
  # Each steer says the priority it was written with, after the driver has
  # seen what precedes it: (a) nothing open, (b) the same for a steer the
  # host marked non-preemptive, (c) a top-level `tool_use` block only
  # started streaming (its whole `assistant` frame not yet sent).
  probe() {
    emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"ready:$1\"}}}"
    read -r steer || exit 1
    case "$steer" in
      *'"priority":"now"'*) priority=now ;;
      *'"priority":"next"'*) priority=next ;;
      *) priority=none ;;
    esac
    emit "$steer"
    emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"priority:$1:$priority\"}}}"
  }
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-prio"}'
  probe a
  probe b
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_start","message":{"role":"assistant"}}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_race","name":"Bash","input":{}}}}'
  probe c
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_stop","index":0}}'
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"toolu_race","name":"Bash","input":{"command":"true"}}]}}'
  emit '{"type":"user","parent_tool_use_id":null,"message":{"content":[{"type":"tool_result","tool_use_id":"toolu_race","is_error":false}]}}'
  emit '{"type":"result","subtype":"success","result":"probed","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-prio"}'
  ;;

*scenario:cut-tool-probe*)
  # A request cut mid-`tool_use` and sent again whole never confirms the
  # call it had started streaming: (a) cut, then `api_retry` alone (the
  # steer comes during the retry's backoff, before the retried request's
  # `message_start`); (b) cut, then the next request's `message_start`
  # alone (a `max_tokens` re-request). Each time, a steer after the cut
  # says the priority it was written with.
  cut_probe() {
    emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"ready:$1\"}}}"
    read -r steer || exit 1
    case "$steer" in
      *'"priority":"now"'*) priority=now ;;
      *'"priority":"next"'*) priority=next ;;
      *) priority=none ;;
    esac
    emit "$steer"
    emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"priority:$1:$priority\"}}}"
  }
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-cut"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_start","message":{"role":"assistant"}}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_cut_a","name":"Bash","input":{}}}}'
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":10,"error_status":529,"error":"overloaded","session_id":"sess-cut"}'
  cut_probe a
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_start","message":{"role":"assistant"}}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_cut_b","name":"Bash","input":{}}}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_stop"}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_start","message":{"role":"assistant"}}}'
  cut_probe b
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_delta","delta":{"stop_reason":"end_turn"}}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_stop"}}'
  emit '{"type":"result","subtype":"success","result":"done","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-cut"}'
  ;;

*scenario:lifecycle-now-steer*)
  # CLI 2.1.286, captured live: every uuid-tagged user line gets
  # `command_lifecycle` frames. A `now` steer aborts the streaming turn
  # (result, terminal_reason aborted_streaming), the first command is
  # cancelled and the steer's own turn starts. That turn then runs a tool
  # for longer than any quiet-time heuristic: no Done may land before the
  # steered turn's own result.
  fid=$(uuid_of "$first")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"queued\"}"
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-lc"}'
  emit "$first"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"essay"}}}'
  read -r steer || exit 1
  case "$steer" in *'"priority":"now"'*) ;; *) exit 9 ;; esac
  sid=$(uuid_of "$steer")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"queued\"}"
  emit '{"type":"result","subtype":"success","is_error":false,"terminal_reason":"aborted_streaming","result":"essay","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-lc"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"cancelled\"}"
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-lc"}'
  emit "$steer"
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"tool-sleep","name":"Bash","input":{"command":"sleep 8"}}]}}'
  sleep "${FAKE_CLAUDE_TOOL_SECS:-6}"
  emit '{"type":"user","parent_tool_use_id":null,"message":{"content":[{"type":"tool_result","tool_use_id":"tool-sleep","is_error":false}]}}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"DONE"}}}'
  emit '{"type":"result","subtype":"success","is_error":false,"terminal_reason":"completed","result":"DONE","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-lc"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"completed\"}"
  ;;

*scenario:lifecycle-queued-behind-end*)
  # A message that reaches the CLI as its turn is finishing waits for that
  # turn's result, then starts its own turn: the first result is a
  # boundary, and the run's only Done is the queued message's.
  fid=$(uuid_of "$first")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-q"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"first answer"}}}'
  read -r steer || exit 1
  sid=$(uuid_of "$steer")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"queued\"}"
  emit '{"type":"result","subtype":"success","is_error":false,"terminal_reason":"completed","result":"first answer","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-q"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"completed\"}"
  sleep 1
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"started\"}"
  emit "$steer"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"second answer"}}}'
  emit '{"type":"result","subtype":"success","is_error":false,"terminal_reason":"completed","result":"second answer","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-q"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"completed\"}"
  ;;

*scenario:lifecycle-errored-behind-end*)
  # A turn that fails (the API's 503, said only in its result) while a
  # message waits behind it: the failed result is the boundary, and the
  # queued message takes over. The failure is said, never dropped with
  # the held result.
  fid=$(uuid_of "$first")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-qe"}'
  read -r steer || exit 1
  sid=$(uuid_of "$steer")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"queued\"}"
  emit '{"type":"result","subtype":"success","is_error":true,"api_error_status":503,"result":"API Error: 503 pill.dev gateway: every account that serves `claude-sonnet-5-5` is not answering right now","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-qe"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"completed\"}"
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"started\"}"
  emit "$steer"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"second answer"}}}'
  emit '{"type":"result","subtype":"success","is_error":false,"terminal_reason":"completed","result":"second answer","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-qe"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"completed\"}"
  ;;

*scenario:typed-fork-steer-boundary*)
  # `/probe` typed as the prompt, and a message sent while its fork runs, in
  # the order of a live 2.1.310 run: the message is queued at once, and
  # started only after the fork's replay and result. The fork's chip is an
  # open tool, so the message comes `next` (exits otherwise).
  fid=$(uuid_of "$first")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"queued\"}"
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"task_started","task_id":"t1","description":"/probe","subagent_type":"general-purpose","task_type":"local_agent","skip_transcript":true,"ambient":true,"prompt":"Probe.","is_backgrounded":false,"spawn_depth":1}'
  read -r steer || exit 1
  case "$steer" in *'"priority":"next"'*) ;; *) exit 9 ;; esac
  sid=$(uuid_of "$steer")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"queued\"}"
  emit '{"type":"system","subtype":"task_notification","task_id":"t1","status":"completed","summary":"/probe","skip_transcript":true,"ambient":true}'
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-tfb"}'
  emit '{"type":"user","parent_tool_use_id":"forked-command-probe","message":{"role":"user","content":[{"type":"text","text":"Probe."}]}}'
  emit '{"type":"assistant","parent_tool_use_id":"forked-command-probe","message":{"content":[{"type":"text","text":"probed"}]}}'
  emit '{"type":"assistant","parent_tool_use_id":null,"local_command_source":"<local-command-stdout>probed</local-command-stdout>","message":{"model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"probed"}]}}'
  emit "{\"type\":\"user\",\"parent_tool_use_id\":null,\"uuid\":\"$fid\",\"isReplay\":true,\"message\":{\"role\":\"user\",\"content\":\"/probe\"}}"
  emit '{"type":"result","subtype":"success","is_error":false,"num_turns":0,"result":"probed","errors":[],"usage":{"input_tokens":0,"output_tokens":0},"session_id":"sess-tfb"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"completed\"}"
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-tfb"}'
  emit "$steer"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"second answer"}}}'
  emit '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"second answer","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-tfb"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"completed\"}"
  cat >/dev/null
  ;;

*scenario:stop-held*)
  # "Send now" while a turn's result is held for a queued steer: the CLI is
  # slow to answer the stop, had already begun the steer's turn, and that
  # turn's aborted result lands after the stop — before the replacement.
  fid=$(uuid_of "$first")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-sh"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"first answer"}}}'
  read -r steer || exit 1
  sid=$(uuid_of "$steer")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"queued\"}"
  emit '{"type":"result","subtype":"success","is_error":false,"result":"first answer","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-sh"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"completed\"}"
  read -r stop || exit 1
  case "$stop" in *'"subtype":"interrupt"'*) ;; *) exit 8 ;; esac
  rid=$(printf '%s\n' "$stop" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  sleep 0.5
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"started\"}"
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{\"still_queued\":[]}}}"
  emit '{"type":"result","subtype":"error_during_execution","errors":["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-sh"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"cancelled\"}"
  read -r next || exit 1
  nid=$(uuid_of "$next")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$nid\",\"state\":\"started\"}"
  emit "$next"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"replacement"}}}'
  sleep 0.3
  emit '{"type":"result","subtype":"success","is_error":false,"result":"replacement","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-sh"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$nid\",\"state\":\"completed\"}"
  cat >/dev/null
  ;;

*scenario:stop-unconfirmed-replacement*)
  # A CLI that confirms nothing (no command_lifecycle, no replays): a turn is
  # stopped, and the replacement answers within the stop's settle window.
  # Its result is its own end, not the stopped turn reporting late.
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-su"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"working"}}}'
  read -r stop || exit 1
  case "$stop" in *'"subtype":"interrupt"'*) ;; *) exit 8 ;; esac
  rid=$(printf '%s\n' "$stop" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{\"still_queued\":[]}}}"
  emit '{"type":"result","subtype":"error_during_execution","errors":["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-su"}'
  read -r next || exit 1
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"new reply"}}}'
  emit '{"type":"result","subtype":"success","is_error":false,"result":"new reply","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-su"}'
  cat >/dev/null
  ;;

*scenario:stop-late-duplicate*)
  # The stopped turn reports a second, delayed result after its stop has
  # settled, with no new prompt and no new content.
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-ld"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"working"}}}'
  read -r stop || exit 1
  case "$stop" in *'"subtype":"interrupt"'*) ;; *) exit 8 ;; esac
  rid=$(printf '%s\n' "$stop" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{\"still_queued\":[]}}}"
  emit '{"type":"result","subtype":"error_during_execution","errors":["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ld"}'
  sleep 0.5
  emit '{"type":"result","subtype":"error_during_execution","errors":["late duplicate"],"usage":{"input_tokens":7,"output_tokens":7},"session_id":"sess-ld"}'
  cat >/dev/null
  ;;

*scenario:stop-typed-fork*)
  # `/probe` typed as the prompt forks with no tool call (shapes from 2.1.310).
  # The stop is answered and no result follows, so the driver ends the turn
  # itself (2.1.310 sends the stopped fork's result about 1 s after). The
  # next message says which priority it was written with.
  emit '{"type":"system","subtype":"task_started","task_id":"t1","description":"/probe","subagent_type":"general-purpose","task_type":"local_agent","skip_transcript":true,"ambient":true,"prompt":"Probe.","is_backgrounded":false,"spawn_depth":1}'
  read -r stop || exit 1
  case "$stop" in *'"subtype":"interrupt"'*) ;; *) exit 8 ;; esac
  rid=$(printf '%s\n' "$stop" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{\"still_queued\":[]}}}"
  while read -r next; do
    case "$next" in *'"type":"user"'*) break ;; esac
  done
  case "$next" in
    *'"priority":"now"'*) priority=now ;;
    *'"priority":"next"'*) priority=next ;;
    *) priority=none ;;
  esac
  emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"priority:$priority\"}}}"
  cat >/dev/null
  ;;

*scenario:typed-fork-replay*)
  # The typed `/fanout` capture (claude/live-2.1.310-typed-forked-command.jsonl)
  # in two parts, for crates/engine/tests/claude_subagents.rs: the fork's start
  # and its agents' starts, then a hold while the fork "runs" (until the test
  # drops `release` in the cwd, 20 s at most), then everything the CLI holds
  # back until the fork is over.
  frames="$(dirname "$0")/claude/live-2.1.310-typed-forked-command.jsonl"
  head -n 3 "$frames"
  i=0
  while [ ! -e release ] && [ "$i" -lt 400 ]; do
    sleep 0.05
    i=$((i + 1))
  done
  tail -n +4 "$frames"
  cat >/dev/null
  ;;

*scenario:typed-fork-parked-steer*)
  # A turn ends and the session parks with its process live. `/probe` then
  # comes in as a message to that process: queued, started, and only then
  # the fork's task start (the order of a typed prompt in 2.1.310). The fork
  # holds until the test drops `release` in the cwd (20 s at most), then its
  # notification, replay and result follow.
  fid=$(uuid_of "$first")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-tps"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"first answer"}}}'
  emit '{"type":"result","subtype":"success","is_error":false,"result":"first answer","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-tps"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"completed\"}"
  read -r steer || exit 1
  sid=$(uuid_of "$steer")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"queued\"}"
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"task_started","task_id":"t2","description":"/probe","subagent_type":"general-purpose","task_type":"local_agent","skip_transcript":true,"ambient":true,"prompt":"Probe.","is_backgrounded":false,"spawn_depth":1}'
  i=0
  while [ ! -e release ] && [ "$i" -lt 400 ]; do
    sleep 0.05
    i=$((i + 1))
  done
  emit '{"type":"system","subtype":"task_notification","task_id":"t2","status":"completed","summary":"/probe","skip_transcript":true,"ambient":true}'
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-tps"}'
  emit '{"type":"user","parent_tool_use_id":"forked-command-probe","message":{"role":"user","content":[{"type":"text","text":"Probe."}]}}'
  emit '{"type":"assistant","parent_tool_use_id":"forked-command-probe","message":{"content":[{"type":"text","text":"probed"}]}}'
  emit '{"type":"assistant","parent_tool_use_id":null,"local_command_source":"<local-command-stdout>probed</local-command-stdout>","message":{"model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"probed"}]}}'
  emit "{\"type\":\"user\",\"parent_tool_use_id\":null,\"uuid\":\"$sid\",\"isReplay\":true,\"message\":{\"role\":\"user\",\"content\":\"/probe\"}}"
  emit '{"type":"result","subtype":"success","is_error":false,"num_turns":0,"result":"probed","errors":[],"usage":{"input_tokens":0,"output_tokens":0},"session_id":"sess-tps"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"completed\"}"
  cat >/dev/null
  ;;

*scenario:typed-fork-on-disk*)
  # The typed `/f-slow-steps` capture (claude/live-2.1.310-typed-fork-slow-steps*.jsonl),
  # for crates/engine/tests/claude_subagents.rs: the fork's start, its
  # transcript written under $CLAUDE_CONFIG_DIR while stdout holds the fork
  # back (until the test drops `release` in the cwd), then the rest.
  frames="$(dirname "$0")/claude/live-2.1.310-typed-fork-slow-steps.jsonl"
  session="$CLAUDE_CONFIG_DIR/projects/-p/133a2e35-c338-4601-8108-99dcb7d09af2"
  mkdir -p "$session/subagents"
  head -n 1 "$frames"
  cp "$(dirname "$0")/claude/live-2.1.310-typed-fork-slow-steps-transcript.jsonl" \
    "$session/subagents/agent-ae74593bb0c051579.jsonl"
  i=0
  while [ ! -e release ] && [ "$i" -lt 400 ]; do
    sleep 0.05
    i=$((i + 1))
  done
  tail -n +2 "$frames"
  cat >/dev/null
  ;;

*scenario:queued-turn-count-cancelled*)
  # Zeron #1832: as lifecycle-queued-cancelled, the held result saying a
  # turn is queued behind it; that queue is then cancelled, so the released
  # end says none is.
  fid=$(uuid_of "$first")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-qtc"}'
  read -r steer || exit 1
  sid=$(uuid_of "$steer")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"queued\"}"
  emit '{"type":"result","subtype":"success","is_error":false,"result":"only","errors":[],"queued_turn_count":1,"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-qtc"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"completed\"}"
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"cancelled\"}"
  exec sleep 30
  ;;

*scenario:queued-turn-count*)
  # Zeron #1832: a turn's result says another is queued behind it (a wake
  # notification); the wake turn's own result says none is.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-qt"}'
  emit '{"type":"result","subtype":"success","result":"first","queued_turn_count":2,"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-qt"}'
  sleep 0.3
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-qt"}'
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"woke"}}}'
  emit '{"type":"result","subtype":"success","result":"woke","queued_turn_count":0,"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-qt"}'
  exec sleep 30
  ;;

*scenario:lifecycle-queued-cancelled*)
  # A queued message cancelled before any turn takes it up: the result held
  # for it was the turn's real end, released at once — no quiet timer.
  fid=$(uuid_of "$first")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"started\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-qc"}'
  read -r steer || exit 1
  sid=$(uuid_of "$steer")
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"queued\"}"
  emit '{"type":"result","subtype":"success","is_error":false,"result":"only","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-qc"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"completed\"}"
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$sid\",\"state\":\"cancelled\"}"
  exec sleep 30
  ;;

*scenario:reconfigure*)
  # A follow-up sent with another model and effort: the live process
  # adopts them (`set_model`, then `apply_flag_settings`) before the prompt
  # — the CLI reads stdin in order. Live-verified on 2.1.286.
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-rc"}'
  emit '{"type":"result","subtype":"success","result":"first","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-rc"}'
  read -r model || exit 1
  case "$model" in *'"subtype":"set_model"'*) ;; *) exit 11 ;; esac
  case "$model" in *'"model":"claude-haiku-4-5"'*) ;; *) exit 11 ;; esac
  read -r flags || exit 1
  case "$flags" in *'"subtype":"apply_flag_settings"'*) ;; *) exit 12 ;; esac
  case "$flags" in *'"effortLevel":"high"'*) ;; *) exit 13 ;; esac
  case "$flags" in *'"fastMode":null'*) ;; *) exit 14 ;; esac
  read -r prompt || exit 1
  case "$prompt" in *'"type":"user"'*) ;; *) exit 15 ;; esac
  case "$prompt" in *'switched'*) ;; *) exit 15 ;; esac
  emit '{"type":"system","subtype":"init","model":"claude-haiku-4-5","tools":[],"cwd":"/tmp","session_id":"sess-rc"}'
  emit "$prompt"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"on haiku"}}}'
  emit '{"type":"result","subtype":"success","result":"on haiku","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-rc"}'
  # An unchanged configuration sends no control request at all.
  read -r again || exit 1
  case "$again" in *'"type":"user"'*) ;; *) exit 16 ;; esac
  case "$again" in *'same again'*) ;; *) exit 16 ;; esac
  emit "$again"
  emit '{"type":"result","subtype":"success","result":"same","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-rc"}'
  ;;

*scenario:env-model-effort*)
  # Claude Code's shipped settings name the model as ANTHROPIC_MODEL, with
  # no --model (`model_in_run` off). Launched at high; two follow-ups the
  # engine sends without that environment switch to xhigh, then turn
  # thinking on: each applies xhigh live, never max (#47605).
  case " $* " in *' --effort high '*) ;; *) exit 21 ;; esac
  case " $* " in *' --model '*) exit 22 ;; esac
  [ "$ANTHROPIC_MODEL" = "claude-opus-5-6" ] || exit 23
  emit '{"type":"system","subtype":"init","model":"claude-opus-5-6","tools":[],"cwd":"/tmp","session_id":"sess-em"}'
  emit '{"type":"result","subtype":"success","result":"first","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-em"}'
  read -r flags || exit 1
  case "$flags" in *'"subtype":"apply_flag_settings"'*) ;; *) exit 24 ;; esac
  case "$flags" in *'"effortLevel":"xhigh"'*) ;; *) exit 25 ;; esac
  read -r prompt || exit 1
  case "$prompt" in *'"type":"user"'*) ;; *) exit 26 ;; esac
  case "$prompt" in *'to xhigh'*) ;; *) exit 31 ;; esac
  emit "$prompt"
  emit '{"type":"result","subtype":"success","result":"xhigh","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-em"}'
  read -r flags || exit 1
  case "$flags" in *'"subtype":"apply_flag_settings"'*) ;; *) exit 27 ;; esac
  case "$flags" in *'"effortLevel":"xhigh"'*) ;; *) exit 28 ;; esac
  case "$flags" in *'"alwaysThinkingEnabled":true'*) ;; *) exit 29 ;; esac
  read -r prompt || exit 1
  case "$prompt" in *'"type":"user"'*) ;; *) exit 30 ;; esac
  case "$prompt" in *'thinking on'*) ;; *) exit 32 ;; esac
  emit "$prompt"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"still xhigh"}}}'
  emit '{"type":"result","subtype":"success","result":"still xhigh","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-em"}'
  ;;

*scenario:approvals*)
  # One tool call of each kind through the permission channel; the result
  # says the launch's permission flags and how each call was answered.
  mode=none
  skip=none
  prev=
  for arg in "$@"; do
    [ "$prev" = "--permission-mode" ] && mode=$arg
    case "$arg" in *skip-permissions) skip=$arg ;; esac
    prev=$arg
  done
  emit "{\"type\":\"system\",\"subtype\":\"init\",\"model\":\"claude-fable-5\",\"tools\":[],\"cwd\":\"/tmp\",\"session_id\":\"sess-ap\",\"permissionMode\":\"$mode\"}"
  answer() {
    read -r resp || exit 1
    case "$resp" in
    *"\"request_id\":\"$1\""*'"behavior":"allow"'*'"mode":"'*)
      printf 'allow:%s' "$(printf '%s\n' "$resp" | sed 's/.*"mode":"\([^"]*\)".*/\1/')"
      ;;
    *"\"request_id\":\"$1\""*'"behavior":"allow"'*) printf allow ;;
    *"\"request_id\":\"$1\""*'"behavior":"deny"'*) printf deny ;;
    *) exit 1 ;;
    esac
  }
  emit '{"type":"control_request","request_id":"cr-bash","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"rm -rf build"}}}'
  bash=$(answer cr-bash) || exit 1
  emit '{"type":"control_request","request_id":"cr-edit","request":{"subtype":"can_use_tool","tool_name":"Edit","input":{"file_path":"/tmp/a.rs","old_string":"a","new_string":"b"}}}'
  edit=$(answer cr-edit) || exit 1
  emit '{"type":"control_request","request_id":"cr-plan","request":{"subtype":"can_use_tool","tool_name":"ExitPlanMode","input":{"plan":"Do it."}}}'
  plan=$(answer cr-plan) || exit 1
  emit "{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"$mode $skip bash=$bash edit=$edit plan=$plan\",\"errors\":[],\"usage\":{\"input_tokens\":1,\"output_tokens\":1},\"session_id\":\"sess-ap\"}"
  ;;

*scenario:mode-switch*)
  # Plan mode on a live process, as 2.1.311 does it: approving ExitPlanMode
  # leaves plan mode (a `status` frame says so), the next turn is put back
  # in it, and a changed access mode switches with `set_permission_mode`.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-ms","permissionMode":"plan"}'
  emit '{"type":"control_request","request_id":"cr-plan","request":{"subtype":"can_use_tool","tool_name":"ExitPlanMode","input":{"plan":"Do it."}}}'
  read -r resp || exit 1
  case "$resp" in *'"behavior":"allow"'*'"mode":"default"'*) ;; *) exit 21 ;; esac
  emit '{"type":"system","subtype":"status","status":null,"permissionMode":"default","session_id":"sess-ms"}'
  emit '{"type":"result","subtype":"success","result":"implemented","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ms"}'
  # Still a plan-mode chat: back to plan mode before the prompt.
  read -r switch || exit 1
  case "$switch" in *'"subtype":"set_permission_mode"'*) ;; *) exit 22 ;; esac
  case "$switch" in *'"mode":"plan"'*) ;; *) exit 22 ;; esac
  id=$(printf '%s\n' "$switch" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$id\",\"response\":{\"mode\":\"plan\"}}}"
  emit '{"type":"system","subtype":"status","status":null,"permissionMode":"plan","session_id":"sess-ms"}'
  read -r prompt || exit 1
  case "$prompt" in *'plan again'*) ;; *) exit 23 ;; esac
  emit "$prompt"
  emit '{"type":"result","subtype":"success","result":"planned again","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ms"}'
  # Plan mode off, edits accepted: one switch, then the prompt.
  read -r switch || exit 1
  case "$switch" in *'"subtype":"set_permission_mode"'*) ;; *) exit 24 ;; esac
  case "$switch" in *'"mode":"acceptEdits"'*) ;; *) exit 24 ;; esac
  id=$(printf '%s\n' "$switch" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$id\",\"response\":{\"mode\":\"acceptEdits\"}}}"
  emit '{"type":"system","subtype":"status","status":null,"permissionMode":"acceptEdits","session_id":"sess-ms"}'
  read -r prompt || exit 1
  case "$prompt" in *'accept edits'*) ;; *) exit 25 ;; esac
  emit "$prompt"
  # The new mode answers the next tool call: a command is asked (and the
  # test says no).
  emit '{"type":"control_request","request_id":"cr-bash","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls"}}}'
  read -r resp || exit 1
  case "$resp" in *'"request_id":"cr-bash"'*'"behavior":"deny"'*) ;; *) exit 26 ;; esac
  emit '{"type":"result","subtype":"success","result":"accepting","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-ms"}'
  read -r _ || exit 0
  ;;

*scenario:resume-killed-tasks*)
  # Captured live on 2.1.286: `--resume` of a session whose background tasks
  # died with its previous process. The CLI settles them with two empty
  # `result` frames (num_turns 0) while the new prompt is still queued —
  # they are not that prompt's end.
  fid=$(uuid_of "$first")
  emit '{"type":"system","subtype":"task_notification","task_id":"a-1","status":"stopped"}'
  emit '{"type":"system","subtype":"task_notification","task_id":"b-1","status":"stopped"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"queued\"}"
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-rk"}'
  emit '{"type":"result","subtype":"success","is_error":false,"num_turns":0,"result":"","errors":[],"usage":{"input_tokens":0,"output_tokens":0},"session_id":"sess-rk"}'
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-rk"}'
  emit '{"type":"result","subtype":"success","is_error":false,"num_turns":0,"result":"","errors":[],"usage":{"input_tokens":0,"output_tokens":0},"session_id":"sess-rk"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"started\"}"
  emit "$first"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"PONG"}}}'
  emit '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"terminal_reason":"completed","result":"PONG","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-rk"}'
  emit "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$fid\",\"state\":\"completed\"}"
  ;;

*scenario:superseded-steers*)
  # CLI 2.1.280 with rapid `now` steers: the second interrupts the turn the
  # first started before it is replayed; only the last steer is replayed.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-sup"}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"story"}}}'
  read -r steer1 || exit 1
  read -r steer2 || exit 1
  emit '{"type":"result","subtype":"success","result":"story","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-sup"}'
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-sup"}'
  emit '{"type":"result","subtype":"error_during_execution","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-sup"}'
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-sup"}'
  emit "$steer2"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"answered-both"}}}'
  emit '{"type":"result","subtype":"success","result":"answered-both","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-sup"}'
  ;;

*scenario:absorbed-steer*)
  # A steer whose replay never comes: the turn end must not be held forever.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-abs"}'
  read -r steer || exit 1
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"absorbed"}}}'
  # It says a turn is queued (the steer's): released, nothing is.
  emit '{"type":"result","subtype":"success","result":"absorbed","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"queued_turn_count":1,"session_id":"sess-abs"}'
  exec sleep 30
  ;;

*scenario:stop-in-place*)
  # A turn stop is the `interrupt` control request with `cancel_queued`: the
  # CLI ends the turn (an error_during_execution result carrying only its
  # diagnostic) and keeps reading stdin. Background tasks survive because the
  # run declared perTaskStopAffordance (live-verified 2.1.285).
  [ "$initialized" = true ] || exit 7
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-stop"}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"bg-1","task_type":"local_agent","description":"scout"}]}'
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"working"}}}'
  read -r stop || exit 1
  case "$stop" in *'"subtype":"interrupt"'*) ;; *) exit 8 ;; esac
  case "$stop" in *'"cancel_queued":true'*) ;; *) exit 8 ;; esac
  rid=$(printf '%s\n' "$stop" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{\"still_queued\":[]}}}"
  emit '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]},"parent_tool_use_id":null}'
  emit '{"type":"result","subtype":"error_during_execution","errors":["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-stop"}'
  # Same process, next turn.
  read -r next || exit 1
  case "$next" in *'"type":"image"'*) img=yes ;; *) img=no ;; esac
  emit "$next"
  emit "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"resumed:image=$img\"}}}"
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
  emit '{"type":"result","subtype":"success","result":"resumed","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-stop"}'
  # A stop between turns: answered, and no result follows.
  read -r idle_stop || exit 1
  case "$idle_stop" in *'"subtype":"interrupt"'*) ;; *) exit 9 ;; esac
  rid=$(printf '%s\n' "$idle_stop" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{\"still_queued\":[]}}}"
  cat >/dev/null
  ;;

*scenario:background-shell*)
  # `Bash` with `run_in_background`: the roster lists it, its result names
  # its output file, and it outlives the turn until `stop_task` (frame shapes
  # live-verified 2.1.312).
  out="${TMPDIR:-/tmp}/fake-claude-bgsh-$$.output"
  printf 'listening on :5173\nready in 412 ms\n' >"$out"
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-bgsh"}'
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_dev","name":"Bash","input":{"command":"npm run dev","description":"Start the dev server","run_in_background":true}}]},"parent_tool_use_id":null}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"bgsh","task_type":"local_bash","description":"Start the dev server"}]}'
  emit '{"type":"system","subtype":"task_started","task_id":"bgsh","tool_use_id":"toolu_dev","description":"Start the dev server","is_backgrounded":true,"task_type":"local_bash"}'
  emit "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"tool_use_id\":\"toolu_dev\",\"type\":\"tool_result\",\"content\":\"Command running in background with ID: bgsh. Output is being written to: $out. You will be notified when it completes.\",\"is_error\":false}]},\"parent_tool_use_id\":null}"
  emit '{"type":"result","subtype":"success","result":"started","errors":[],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-bgsh"}'
  read -r stop || exit 1
  case "$stop" in *'"subtype":"stop_task"'*'"task_id":"bgsh"'*) ;; *) exit 10 ;; esac
  rid=$(printf '%s\n' "$stop" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{}}}"
  emit "{\"type\":\"system\",\"subtype\":\"task_notification\",\"task_id\":\"bgsh\",\"tool_use_id\":\"toolu_dev\",\"status\":\"stopped\",\"output_file\":\"$out\"}"
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
  rm -f "$out"
  cat >/dev/null
  ;;

*scenario:interrupt*)
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-int"}'
  # Wedge without reading stdin — forces the SIGTERM escalation path.
  exec sleep 30
  ;;

*'"subtype":"initialize"'*)
  if [ -f .command-fixture ]; then
    rid=$(printf '%s' "$first" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
    name=$(cat .command-fixture)
    emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{\"commands\":[{\"name\":\"$name\"}]}}}"
    exec sleep 30
  fi
  # Command discovery: the initialize control request arrives as the FIRST
  # stdin line (no user message ever follows). Shape mirrors 2.1.228's
  # control_response: commands under response.response.
  rid=$(printf '%s\n' "$first" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{\"commands\":[{\"name\":\"review\",\"description\":\"Review a pull request\",\"argumentHint\":\"[pr number]\"},{\"name\":\"compact\",\"description\":\"Compact the conversation\",\"argumentHint\":\"\"},{\"name\":\"\",\"description\":\"nameless: dropped\"}],\"output_style\":\"default\"}}}"
  # Stay alive until the driver tears us down, like the real CLI would.
  exec sleep 30
  ;;

*scenario:resume-check*)
  # `--resume` of a session the CLI has no conversation for: live 2.1.309
  # answers with a result and no init, says so on stderr, and exits 1.
  resumed=none
  for arg in "$@"; do
    case "$arg" in --resume=*) resumed="${arg#--resume=}" ;; esac
  done
  case "$resumed" in
  stale-*)
    echo "No conversation found with session ID: $resumed" >&2
    emit "{\"type\":\"result\",\"subtype\":\"error_during_execution\",\"is_error\":true,\"num_turns\":0,\"session_id\":\"$resumed\",\"errors\":[\"No conversation found with session ID: $resumed\"]}"
    exit 1
    ;;
  stderr-only-*)
    echo "No conversation found with session ID: $resumed" >&2
    exit 1
    ;;
  none) sid=sess-fresh ;;
  *) sid=$resumed ;;
  esac
  emit "{\"type\":\"system\",\"subtype\":\"init\",\"model\":\"claude-fable-5\",\"tools\":[],\"cwd\":\"/tmp\",\"session_id\":\"$sid\"}"
  emit "{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"resumed=$resumed\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1},\"session_id\":\"$sid\"}"
  ;;

*scenario:crash-later-turn*)
  # The first turn ends normally; the CLI dies during the second.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-crash"}'
  emit '{"type":"result","subtype":"success","result":"first","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-crash"}'
  read -r next || exit 1
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"working"}}}'
  # stdout closes before the last stderr line is written.
  exec 1>&-
  sleep 0.05
  echo "FATAL: heap out of memory" >&2
  exit 3
  ;;

*scenario:unknown-control*)
  # A control request this host does not serve must still be answered.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-uc"}'
  emit '{"type":"control_request","request_id":"cr-x","request":{"subtype":"hook_callback","callback_id":"h1"}}'
  read -r reply || exit 1
  result=unanswered
  case "$reply" in
  *'"request_id":"cr-x"'*) case "$reply" in *'"subtype":"error"'*) result=answered ;; esac ;;
  esac
  emit "{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"$result\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1},\"session_id\":\"sess-uc\"}"
  ;;

*scenario:set-model-fails*)
  emit '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","tools":[],"cwd":"/tmp","session_id":"sess-smf"}'
  emit '{"type":"result","subtype":"success","result":"first","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-smf"}'
  read -r model || exit 1
  rid=$(printf '%s\n' "$model" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"error\",\"request_id\":\"$rid\",\"error\":\"Model not available\"}}"
  read -r prompt || exit 1
  emit "$prompt"
  emit '{"type":"result","subtype":"success","result":"second","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-smf"}'
  # The same configuration again: the failed switch is re-sent, and refused
  # the same way.
  read -r retry || exit 1
  case "$retry" in *'"subtype":"set_model"'*) ;; *) exit 17 ;; esac
  rid=$(printf '%s\n' "$retry" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"error\",\"request_id\":\"$rid\",\"error\":\"Model not available\"}}"
  # The rest of the configuration rides along before the prompt.
  while read -r again; do
    case "$again" in *'"type":"user"'*) break ;; esac
  done
  emit "$again"
  emit '{"type":"result","subtype":"success","result":"third","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-smf"}'
  ;;

*scenario:grandchild*)
  # An MCP server or tool the CLI started, still running when it exits.
  sleep 300 </dev/null >/dev/null 2>&1 &
  printf '%s' "$!" > "$ZERON_TEST_PIDFILE"
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-gc"}'
  emit '{"type":"result","subtype":"success","result":"done","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-gc"}'
  ;;

*scenario:unreadable-result*)
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-ur"}'
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"half \ud83d"}}}'
  emit '{"type":"result","subtype":"success","result":"x","usage":{"input_tokens":"lots"},"session_id":"sess-ur"}'
  # Stays up like the real CLI between turns: only the result ends the turn.
  read -r _ || exit 0
  ;;

*scenario:roster-drained-wake*)
  # A background shell ends between turns: the roster drains, and the CLI's
  # wake init comes after a gap (live: ~0.1 s; here 1.5 s to observe it).
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-gap"}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"bg1","task_type":"local_bash","description":"Build"}]}'
  emit '{"type":"result","subtype":"success","result":"waiting","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-gap"}'
  sleep 0.2
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
  sleep 1.5
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-gap"}'
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"woke"}}}'
  emit '{"type":"result","subtype":"success","result":"woke","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-gap"}'
  ;;

*scenario:roster-shrinks-wake*)
  # B121 M5: one of two background shells ends between turns (the roster
  # shrinks 2 -> 1, its task_notification first): the CLI wakes the agent
  # though the other shell runs on. Wake init 1.5 s later, to observe the
  # hold; the other shell still listed a moment past the wake turn's end.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-shrink"}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"bg1","task_type":"local_bash","description":"Build"},{"task_id":"bg2","task_type":"local_bash","description":"Serve"}]}'
  emit '{"type":"result","subtype":"success","result":"waiting","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-shrink"}'
  sleep 0.2
  emit '{"type":"system","subtype":"task_notification","task_id":"bg1","status":"completed"}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"bg2","task_type":"local_bash","description":"Serve"}]}'
  sleep 1.5
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-shrink"}'
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"woke"}}}'
  emit '{"type":"result","subtype":"success","result":"woke","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-shrink"}'
  sleep 0.6
  ;;

*scenario:monitor-notified-wake*)
  # B121 M5: a persistent Monitor reports back between turns
  # (task_notification) and stays listed (the roster 1 -> 1): the wake is
  # due all the same, and the unchanged roster never ends its hold.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-mon"}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"mon1","task_type":"local_bash","description":"Watch the logs"}]}'
  emit '{"type":"result","subtype":"success","result":"watching","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-mon"}'
  sleep 0.2
  emit '{"type":"system","subtype":"task_notification","task_id":"mon1","status":"completed"}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"mon1","task_type":"local_bash","description":"Watch the logs"}]}'
  sleep 1.5
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-mon"}'
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"woke"}}}'
  emit '{"type":"result","subtype":"success","result":"woke","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-mon"}'
  sleep 0.6
  ;;

*scenario:stopped-turn-shell-drains*)
  # Review 2 P1-1: a turn with a background shell is stopped; the node then
  # stops the shell, the roster drains, and no wake turn follows. The
  # process stays up (it reads stdin until the run ends).
  out="${TMPDIR:-/tmp}/fake-claude-stopdrain-$$.output"
  printf 'compiling\n' >"$out"
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-stopdrain"}'
  [ -n "$ZERON_TEST_PIDFILE" ] && printf '%s' "$$" > "$ZERON_TEST_PIDFILE"
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_build","name":"Bash","input":{"command":"cargo build","description":"Build","run_in_background":true}}]},"parent_tool_use_id":null}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"bgb","task_type":"local_bash","description":"Build"}]}'
  emit '{"type":"system","subtype":"task_started","task_id":"bgb","tool_use_id":"toolu_build","description":"Build","is_backgrounded":true,"task_type":"local_bash"}'
  emit "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"tool_use_id\":\"toolu_build\",\"type\":\"tool_result\",\"content\":\"Command running in background with ID: bgb. Output is being written to: $out. You will be notified when it completes.\",\"is_error\":false}]},\"parent_tool_use_id\":null}"
  emit '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"working"}}}'
  read -r stop || exit 1
  case "$stop" in *'"subtype":"interrupt"'*) ;; *) exit 8 ;; esac
  rid=$(printf '%s\n' "$stop" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{\"still_queued\":[]}}}"
  emit '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]},"parent_tool_use_id":null}'
  emit '{"type":"result","subtype":"error_during_execution","errors":["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],"usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-stopdrain"}'
  read -r stop || exit 1
  case "$stop" in *'"subtype":"stop_task"'*'"task_id":"bgb"'*) ;; *) exit 10 ;; esac
  rid=$(printf '%s\n' "$stop" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
  emit "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\",\"response\":{}}}"
  emit "{\"type\":\"system\",\"subtype\":\"task_notification\",\"task_id\":\"bgb\",\"tool_use_id\":\"toolu_build\",\"status\":\"stopped\",\"output_file\":\"$out\"}"
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
  rm -f "$out"
  cat >/dev/null
  ;;

*scenario:roster-drained-no-wake*)
  # The roster drains between turns and no wake turn follows.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":["Bash"],"cwd":"/tmp","session_id":"sess-nowake"}'
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"bg1","task_type":"local_bash","description":"Build"}]}'
  emit '{"type":"result","subtype":"success","result":"waiting","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-nowake"}'
  sleep 0.2
  emit '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
  sleep 5
  ;;

*scenario:refused-while-stopping*)
  # A turn stop is in flight when the second refusal lands.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-401-stop"}'
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512,"error_status":401,"error":"authentication_failed"}'
  read -r stop || exit 1
  case "$stop" in *'"subtype":"interrupt"'*) ;; *) exit 8 ;; esac
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1024,"error_status":401,"error":"authentication_failed"}'
  sleep 30
  ;;

*scenario:refused-wake*)
  # The turn ends; the CLI begins a wake turn by itself, and its calls are
  # refused a sign-in.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-401-wake"}'
  emit '{"type":"result","subtype":"success","result":"first","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-401-wake"}'
  sleep 0.2
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-401-wake"}'
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512,"error_status":401,"error":"authentication_failed"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1024,"error_status":401,"error":"authentication_failed"}'
  sleep 30
  ;;

*scenario:refused-between-turns*)
  # The turn ends; between turns a background agent's calls are refused a
  # sign-in, with no turn begun (no init).
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-401-idle"}'
  [ -n "$ZERON_TEST_PIDFILE" ] && printf '%s' "$$" > "$ZERON_TEST_PIDFILE"
  emit '{"type":"result","subtype":"success","result":"first","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-401-idle"}'
  sleep 0.2
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512,"error_status":403,"error":"authentication_failed"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1024,"error_status":403,"error":"authentication_failed"}'
  sleep 30
  ;;

*scenario:refused-held-steer*)
  # A result held for a steer still waiting (no lifecycle reports), then
  # the steer's calls are refused a sign-in.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-401-held"}'
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"first"}}}'
  read -r steer || exit 1
  emit '{"type":"result","subtype":"success","result":"first","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-401-held"}'
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512,"error_status":401,"error":"authentication_failed"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1024,"error_status":401,"error":"authentication_failed"}'
  sleep 30
  ;;

*scenario:refused-twice*)
  # A parked process woken with an access token that has lapsed (Wave L1):
  # every call is refused a sign-in, and the CLI backs off ten times (about
  # 3.5 minutes) before it gives up. Here it simply hangs after the second.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-401"}'
  [ -n "$ZERON_TEST_PIDFILE" ] && printf '%s' "$$" > "$ZERON_TEST_PIDFILE"
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512,"error_status":401,"error":"authentication_failed","session_id":"sess-401"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1024,"error_status":401,"error":"authentication_failed","session_id":"sess-401"}'
  sleep 30
  emit '{"type":"result","subtype":"success","is_error":true,"result":"too late","session_id":"sess-401"}'
  ;;

*scenario:refused-once*)
  # The CLI renews its own login at the first refusal and goes on.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-401-once"}'
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512,"error_status":401,"error":"authentication_failed","session_id":"sess-401-once"}'
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"renewed"}}}'
  emit '{"type":"result","subtype":"success","result":"renewed","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-401-once"}'
  ;;

*scenario:overloaded-retries*)
  # Overload and rate limits are waited out as the CLI sees fit.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-529"}'
  for status in 529 429 503 529 500; do
    emit "{\"type\":\"system\",\"subtype\":\"api_retry\",\"attempt\":1,\"max_retries\":10,\"retry_delay_ms\":10,\"error_status\":$status,\"error\":\"overloaded\",\"session_id\":\"sess-529\"}"
  done
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"through"}}}'
  emit '{"type":"result","subtype":"success","result":"through","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-529"}'
  ;;

*scenario:bare-503-twice*)
  # A bare run (Wave L1b) whose call keeps failing with a 503: the CLI
  # would back off ten times (7.5 minutes and more). Here it simply hangs
  # after the second retry.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-503"}'
  [ -n "$ZERON_TEST_PIDFILE" ] && printf '%s' "$$" > "$ZERON_TEST_PIDFILE"
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512,"error_status":503,"error":"server_error","session_id":"sess-503"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1024,"error_status":503,"error":"server_error","session_id":"sess-503"}'
  sleep 30
  emit '{"type":"result","subtype":"success","is_error":true,"result":"too late","session_id":"sess-503"}'
  ;;

*scenario:503-once*)
  # A genuine blip: one retry, then the call goes through.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-503-once"}'
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512,"error_status":503,"error":"server_error","session_id":"sess-503-once"}'
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"through"}}}'
  emit '{"type":"result","subtype":"success","result":"through","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-503-once"}'
  ;;

*scenario:503-twice-then-through*)
  # A chat's call retried twice on a 503, then through: a chat keeps the
  # CLI's own retries.
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-503-chat"}'
  emit '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":512,"error_status":503,"error":"server_error","session_id":"sess-503-chat"}'
  emit '{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1024,"error_status":503,"error":"server_error","session_id":"sess-503-chat"}'
  emit '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"through"}}}'
  emit '{"type":"result","subtype":"success","result":"through","usage":{"input_tokens":1,"output_tokens":1},"session_id":"sess-503-chat"}'
  ;;

*scenario:error*)
  emit '{"type":"system","subtype":"init","model":"claude-fable-5","tools":[],"cwd":"/tmp","session_id":"sess-err"}'
  # Terse assistant-level error code with no content.
  emit '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[]},"error":"rate_limit"}'
  # Hard-rejected claude.ai usage window.
  emit '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour"}}'
  # Result error with an EMPTY errors array: needs fallback wording.
  emit '{"type":"result","subtype":"error_max_turns","errors":[],"usage":{"input_tokens":1,"output_tokens":2},"session_id":"sess-err"}'
  ;;

*)
  emit '{"type":"result","subtype":"error_during_execution","errors":["unknown scenario"],"usage":{"input_tokens":0,"output_tokens":0},"session_id":"sess-x"}'
  ;;
esac
