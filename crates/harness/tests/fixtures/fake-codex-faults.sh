#!/bin/sh
# Fake Codex app-server for the fault matrix (codex_fault_matrix.rs).
#
# The handshake and thread start of fake-codex.sh, then one turn/start after
# another, each playing a scenario picked by its prompt; the process stays up
# between turns and writes its pid to `codex.pid` in its working folder.
#
#   chatgpt-model    the API-only model refused on a ChatGPT account (live
#                    0.164 wording), before any output
#   big-output       512 KiB + emoji, ANSI, quotes, NUL, bad bytes, junk line
#   stdout-eof       the app-server closes stdout while it, its stderr and a
#                    grandchild (pid in `grandchild.pid`) stay alive
#   partial-trunc-retried
#                    a finished command step, then reasoning and text stream,
#                    the response stream is cut and Codex says it retries
#                    (`error {willRetry: true}`), then the answer streams
#                    again whole (WS3: PARTIAL-TRUNC1027)
#   compacted-then-retry
#                    words, then a compaction, then the next request refused
#                    at its start (`willRetry: true`, nothing streamed yet)
#                    and answered on its retry
#   plan-retried     Plan mode: a preamble streams, the proposed plan item
#                    starts, the stream is cut (`willRetry: true`), then the
#                    preamble and the plan come again whole
#   plan-completed-retried
#                    Plan mode: the proposed plan completes, the stream is cut
#                    (`willRetry: true`), then the plan comes again whole
#   gateway-401:<code>
#                    the pill.dev gateway's 401 <code> as Codex 0.167.1 reports
#                    it: attempt 1/5 with willRetry, then 2 s later (marked by
#                    `retry.2`) attempt 2/5; turn_closed is served on that
#                    retry, any other code fails the turn at the end
#   gateway-401-exhausted:<code>
#                    the gateway's 401 <code> at attempts 1 and 2 with
#                    willRetry, then Codex gives up: turn/completed failed
#                    with a bare 401 turn.error ("exceeded retry limit", no
#                    additionalDetails) and no final error notice
#   gateway-401-stopped:<code>
#                    a delta, then waits for turn/interrupt and answers it
#                    with the gateway's 401 <code> (willRetry), as above
#   router-502       pill-router's empty-completion 502 as Codex 0.178.0
#                    reports it (attempt 1/5, willRetry); waits for the
#                    turn/interrupt (marked in `interrupted.<n>`, its line
#                    kept) and ends the turn interrupted
#   router-502-wedged
#                    the same 502, then ignores turn/interrupt for good
#   generic-502      a 502 of anything else (willRetry), then served
#   router-502-child a spawned child (`th-c`) gets the router's 502 on its
#                    turn `ct-1`; waits for the child's turn/interrupt (its
#                    line kept in `child-interrupt`), ends the child's turn
#                    interrupted, then the parent's completed
#   router-502-stop  the router's 502; after the harness's turn/interrupt,
#                    waits for a second one (a Stop) and ends the turn
#                    interrupted
#   router-502-stopped
#                    a delta, then waits for a turn/interrupt (a Stop) and
#                    answers it with the router's 502 (willRetry), then ends
#                    the turn interrupted
#   router-502-early the router's 502 before turn/started; waits for the
#                    turn/interrupt and ends the turn interrupted
#   router-502-failed / router-502-aborted
#                    the router's 502; after the turn/interrupt, ends the
#                    turn with turn/failed (a bare 502) or turn/aborted
#   router-502-completed
#                    the router's 502, then the answer completes at once
#                    (before any turn/interrupt is read)
#   router-502-child-noturn
#                    router-502-child, its error naming no turnId
#   anything else    "ok:<n>" and completed
#
# Any turn/interrupt is marked in `interrupt.seen` and its line appended to
# `interrupts.log`.

emit() { printf '%s\n' "$1"; }
rid() { printf '%s' "$1" | sed 's/.*"id":\([0-9]*\).*/\1/'; }
has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }

printf '%s' "$$" > codex.pid

read -r line || exit 1
has "$line" '"method":"initialize"' || exit 1
emit "{\"id\":$(rid "$line"),\"result\":{\"userAgent\":\"fake-codex-faults\"}}"
read -r line || exit 1
has "$line" '"method":"initialized"' || exit 1
read -r line || exit 1
if has "$line" '"method":"account/read"'; then
  emit "{\"id\":$(rid "$line"),\"result\":{\"account\":{\"type\":\"chatgpt\",\"email\":\"e2e@example.com\",\"planType\":\"plus\"},\"requiresOpenaiAuth\":true}}"
  read -r line || exit 1
fi
if has "$line" '"method":"config/read"'; then
  emit "{\"id\":$(rid "$line"),\"result\":{\"config\":{}}}"
  read -r line || exit 1
fi
if has "$line" '"method":"thread/start"' || has "$line" '"method":"thread/resume"'; then
  emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-f\"}}}"
else
  exit 1
fi

gateway_words() {
  case "$1" in
    no_token) printf '%s' 'the request carries no token' ;;
    unknown_token) printf '%s' 'the token belongs to no thread' ;;
    thread_ended) printf '%s' "the token's thread has ended" ;;
    *) printf '%s' "the token's thread has no open turn" ;;
  esac
}
# gateway_401 <turn> <attempt> <willRetry> <code>
gateway_401() {
  details="unexpected status 401 Unauthorized: pill.dev gateway: $(gateway_words "$4"), url: http://127.0.0.1:4100/v1/responses"
  emit "{\"method\":\"error\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$1\",\"willRetry\":$3,\"error\":{\"message\":\"Reconnecting... $2/5\",\"codexErrorInfo\":{\"responseStreamDisconnected\":{\"httpStatusCode\":401}},\"additionalDetails\":\"$details\"}}}"
}
# Codex's reconnects after attempt 1 of the gateway's 401 <code> on turn <n>.
gateway_retries() {
  sleep 2
  : > retry.2
  if [ "$2" = turn_closed ]; then
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$1\",\"itemId\":\"m$1\",\"delta\":\"served on retry\"}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$1\",\"status\":\"completed\"}}}"
    return
  fi
  gateway_401 "$1" 2 true "$2"
  gateway_401 "$1" 5 false "$2"
  emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$1\",\"status\":\"failed\",\"error\":{\"message\":\"exceeded retry limit\",\"codexErrorInfo\":{\"responseStreamDisconnected\":{\"httpStatusCode\":401}}}}}}"
}

ROUTER_EMPTY='upstream returned an empty completion on 2 targets; not trying further targets (last: empty completion from upstream (stop_reason=end_turn, output_tokens=4)).'
# router_502 <thread> <turn id> <attempt> <willRetry> [details]
router_502() {
  details=${5:-"unexpected status 502 Bad Gateway: $ROUTER_EMPTY, url: http://127.0.0.1:4100/v1/responses"}
  emit "{\"method\":\"error\",\"params\":{\"threadId\":\"$1\",\"turnId\":\"$2\",\"willRetry\":$4,\"error\":{\"message\":\"Reconnecting... $3/5\",\"codexErrorInfo\":{\"responseStreamDisconnected\":{\"httpStatusCode\":502}},\"additionalDetails\":\"$details\"}}}"
}
seen_interrupt() {
  : > interrupt.seen
  printf '%s\n' "$1" >> interrupts.log
}
# Answer requests until a turn/interrupt comes; its line goes to <file>.
await_interrupt() {
  while read -r l; do
    has "$l" '"id":' || continue
    emit "{\"id\":$(rid "$l"),\"result\":{}}"
    if has "$l" '"method":"turn/interrupt"'; then
      seen_interrupt "$l"
      printf '%s\n' "$l" > "$1"
      return 0
    fi
  done
  exit 0
}

n=0
while read -r turnline; do
  has "$turnline" '"id":' || continue
  tid=$(rid "$turnline")
  if ! has "$turnline" '"method":"turn/start"'; then
    has "$turnline" '"method":"turn/interrupt"' && seen_interrupt "$turnline"
    emit "{\"id\":$tid,\"result\":{}}"
    continue
  fi
  n=$((n + 1))
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-$n\"}}}"
  if has "$turnline" 'scenario:router-502-early'; then
    router_502 th-f "t-$n" 1 true
    sleep 0.3
  fi
  emit "{\"method\":\"turn/started\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\"}}}"
  case "$turnline" in
  *scenario:chatgpt-model*)
    msg="unexpected status 400 Bad Request: {\\\"detail\\\":\\\"The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.\\\"}"
    emit "{\"method\":\"error\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"willRetry\":false,\"error\":{\"message\":\"$msg\",\"codexErrorInfo\":{\"badRequest\":{\"httpStatusCode\":400}}}}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"failed\",\"error\":{\"message\":\"$msg\",\"codexErrorInfo\":{\"badRequest\":{\"httpStatusCode\":400}}}}}}"
    ;;
  *scenario:big-output*)
    big=$(head -c 524288 /dev/zero | tr '\0' 'x')
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"$big\"}}"
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"|\\ud83e\\uddea \\u001b[31mred\\u001b[0m \\\"unmatched \\u0000 \\u0007|\"}}"
    printf '{"method":"item/agentMessage/delta","params":{"threadId":"th-f","turnId":"t-%s","itemId":"m%s","delta":"bad:\377\376:end"}}\n' "$n" "$n"
    printf 'stray log line \033[2K not json\n'
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  *scenario:partial-trunc-retried*)
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"ma-$n\",\"delta\":\"Checking files...\"}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"agentMessage\",\"id\":\"ma-$n\",\"text\":\"Checking files...\"}}}"
    emit "{\"method\":\"item/started\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"commandExecution\",\"id\":\"c-$n\",\"command\":\"ls\",\"status\":\"inProgress\"}}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"commandExecution\",\"id\":\"c-$n\",\"command\":\"ls\",\"status\":\"completed\",\"exitCode\":0,\"aggregatedOutput\":\"notes\"}}}"
    emit "{\"method\":\"item/reasoning/summaryTextDelta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"r-$n\",\"summaryIndex\":0,\"delta\":\"hmm\"}}"
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"mb-$n\",\"delta\":\"PARTIAL-TRUNC\"}}"
    emit "{\"method\":\"error\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"willRetry\":true,\"error\":{\"message\":\"Reconnecting... 1/5\",\"codexErrorInfo\":{\"responseStreamDisconnected\":{\"httpStatusCode\":null}}}}}"
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"mc-$n\",\"delta\":\"1027\"}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"agentMessage\",\"id\":\"mc-$n\",\"text\":\"1027\"}}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  *scenario:compacted-then-retry*)
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"ma-$n\",\"delta\":\"Working.\"}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"agentMessage\",\"id\":\"ma-$n\",\"text\":\"Working.\"}}}"
    emit "{\"method\":\"item/started\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"contextCompaction\",\"id\":\"cc-$n\"}}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"contextCompaction\",\"id\":\"cc-$n\"}}}"
    emit "{\"method\":\"thread/compacted\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\"}}"
    emit "{\"method\":\"error\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"willRetry\":true,\"error\":{\"message\":\"Reconnecting... 1/5 (429)\"}}}"
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"mb-$n\",\"delta\":\"ok\"}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"agentMessage\",\"id\":\"mb-$n\",\"text\":\"ok\"}}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  *scenario:plan-retried*)
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"ma-$n\",\"delta\":\"Drafting a plan.\"}}"
    emit "{\"method\":\"item/started\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"plan\",\"id\":\"pa-$n\",\"text\":\"\"}}}"
    emit "{\"method\":\"error\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"willRetry\":true,\"error\":{\"message\":\"Reconnecting... 1/5\",\"codexErrorInfo\":{\"responseStreamDisconnected\":{\"httpStatusCode\":null}}}}}"
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"mb-$n\",\"delta\":\"Drafting a plan.\"}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"agentMessage\",\"id\":\"mb-$n\",\"text\":\"Drafting a plan.\"}}}"
    emit "{\"method\":\"item/started\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"plan\",\"id\":\"pb-$n\",\"text\":\"\"}}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"plan\",\"id\":\"pb-$n\",\"text\":\"1. Read\\n2. Fix\"}}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  *scenario:plan-completed-retried*)
    emit "{\"method\":\"item/started\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"plan\",\"id\":\"pa-$n\",\"text\":\"\"}}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"plan\",\"id\":\"pa-$n\",\"text\":\"1. Read\"}}}"
    emit "{\"method\":\"error\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"willRetry\":true,\"error\":{\"message\":\"Reconnecting... 1/5\",\"codexErrorInfo\":{\"responseStreamDisconnected\":{\"httpStatusCode\":null}}}}}"
    emit "{\"method\":\"item/started\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"plan\",\"id\":\"pb-$n\",\"text\":\"\"}}}"
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"plan\",\"id\":\"pb-$n\",\"text\":\"1. Read\"}}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  *scenario:stdout-eof*)
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"half\"}}"
    # A grandchild that keeps stderr open, then stdout closed for good while
    # this process lives on writing to stderr.
    sleep 30 >/dev/null 2>&2 &
    printf '%s' "$!" > grandchild.pid
    exec 1>&-
    echo 'app-server: lost stdout, still running' >&2
    sleep 30
    exit 0
    ;;
  *scenario:gateway-401:*)
    code=$(printf '%s' "$turnline" | sed -n 's/.*scenario:gateway-401:\([a-z_]*\).*/\1/p')
    gateway_401 "$n" 1 true "$code"
    gateway_retries "$n" "$code"
    ;;
  *scenario:gateway-401-exhausted:*)
    code=$(printf '%s' "$turnline" | sed -n 's/.*scenario:gateway-401-exhausted:\([a-z_]*\).*/\1/p')
    gateway_401 "$n" 1 true "$code"
    gateway_401 "$n" 2 true "$code"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"failed\",\"error\":{\"message\":\"exceeded retry limit\",\"codexErrorInfo\":{\"responseStreamDisconnected\":{\"httpStatusCode\":401}}}}}}"
    ;;
  *scenario:gateway-401-stopped:*)
    code=$(printf '%s' "$turnline" | sed -n 's/.*scenario:gateway-401-stopped:\([a-z_]*\).*/\1/p')
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"working\"}}"
    while read -r l; do
      has "$l" '"id":' || continue
      emit "{\"id\":$(rid "$l"),\"result\":{}}"
      has "$l" '"method":"turn/interrupt"' && break
    done
    gateway_401 "$n" 1 true "$code"
    gateway_retries "$n" "$code"
    ;;
  *scenario:router-502-wedged*)
    router_502 th-f "t-$n" 1 true
    # Deaf to turn/interrupt: answers it, never ends the turn.
    while read -r l; do
      has "$l" '"id":' || continue
      has "$l" '"method":"turn/interrupt"' && seen_interrupt "$l"
      emit "{\"id\":$(rid "$l"),\"result\":{}}"
    done
    exit 0
    ;;
  *scenario:router-502-child-noturn*)
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"collabAgentToolCall\",\"id\":\"spawn-c\",\"tool\":\"spawnAgent\",\"status\":\"completed\",\"receiverThreadIds\":[\"th-c\"]}}}"
    emit "{\"method\":\"turn/started\",\"params\":{\"threadId\":\"th-c\",\"turn\":{\"id\":\"ct-1\"}}}"
    emit "{\"method\":\"error\",\"params\":{\"threadId\":\"th-c\",\"willRetry\":true,\"error\":{\"message\":\"Reconnecting... 1/5\",\"codexErrorInfo\":{\"responseStreamDisconnected\":{\"httpStatusCode\":502}},\"additionalDetails\":\"unexpected status 502 Bad Gateway: $ROUTER_EMPTY, url: http://127.0.0.1:4100/v1/responses\"}}}"
    await_interrupt child-interrupt
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-c\",\"turn\":{\"id\":\"ct-1\",\"status\":\"interrupted\"}}}"
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"parent ok\"}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  *scenario:router-502-stopped*)
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"working\"}}"
    await_interrupt "stopped.$n"
    router_502 th-f "t-$n" 1 true
    sleep 0.3
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"interrupted\"}}}"
    ;;
  *scenario:router-502-stop*)
    router_502 th-f "t-$n" 1 true
    await_interrupt "interrupted.$n"
    await_interrupt "stopped.$n"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"interrupted\"}}}"
    ;;
  *scenario:router-502-early*)
    await_interrupt "interrupted.$n"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"interrupted\"}}}"
    ;;
  *scenario:router-502-failed*)
    router_502 th-f "t-$n" 1 true
    await_interrupt "interrupted.$n"
    emit "{\"method\":\"turn/failed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"failed\",\"error\":{\"message\":\"exceeded retry limit, last status: 502 Bad Gateway\",\"codexErrorInfo\":{\"responseStreamDisconnected\":{\"httpStatusCode\":502}}}}}}"
    ;;
  *scenario:router-502-aborted*)
    router_502 th-f "t-$n" 1 true
    await_interrupt "interrupted.$n"
    emit "{\"method\":\"turn/aborted\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\"}}}"
    ;;
  *scenario:router-502-completed*)
    router_502 th-f "t-$n" 1 true
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"served\"}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  *scenario:router-502-child*)
    emit "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"item\":{\"type\":\"collabAgentToolCall\",\"id\":\"spawn-c\",\"tool\":\"spawnAgent\",\"status\":\"completed\",\"receiverThreadIds\":[\"th-c\"]}}}"
    emit "{\"method\":\"turn/started\",\"params\":{\"threadId\":\"th-c\",\"turn\":{\"id\":\"ct-1\"}}}"
    router_502 th-c ct-1 1 true
    await_interrupt child-interrupt
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-c\",\"turn\":{\"id\":\"ct-1\",\"status\":\"interrupted\"}}}"
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"parent ok\"}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  *scenario:router-502*)
    router_502 th-f "t-$n" 1 true
    await_interrupt "interrupted.$n"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"interrupted\"}}}"
    ;;
  *scenario:generic-502*)
    router_502 th-f "t-$n" 1 true "unexpected status 502 Bad Gateway: upstream connect error or disconnect/reset before headers, url: http://127.0.0.1:4100/v1/responses"
    sleep 1
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"served on retry\"}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  *)
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-f\",\"turnId\":\"t-$n\",\"itemId\":\"m$n\",\"delta\":\"ok:$n\"}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th-f\",\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    ;;
  esac
done
