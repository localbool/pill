#!/bin/sh
# fake agy_acp_server for the fault matrix (acp_fault_matrix.rs).
#
# Each session/prompt picks a scenario by its words and plays the shape a
# live Antigravity turn was seen to take. The process stays up between
# turns, as agy does, writes its pid to the path after `pidfile:` in a
# prompt, and appends every method it is sent (and each model it is told to
# use) to `agy-calls.log` in its working folder.
#
#   empty-final-end      text, a final empty chunk (""), then end_turn
#   empty-final-stall    text, a final empty chunk (""), then no prompt answer
#   end-then-late-stray  end_turn, then a stray empty chunk and stray text
#   usage-limit          agy's live quota banner (title, blank line, body)
#                        as reply text + end_turn
#   refusal-empty-tail   the B96 refusal, a trailing "" chunk, then end_turn
#   big-output           one 512 KiB chunk + emoji, ANSI, quotes, NUL, bad bytes
#   prompt-stall         nothing at all after the prompt (no answer, no update)
#   anything else        "All done." + end_turn

emit() { printf '%s\n' "$1"; }
rid() { printf '%s' "$1" | sed 's/.*"id":\([0-9]*\).*/\1/'; }
has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }
update() { emit "{\"method\":\"session/update\",\"params\":{\"sessionId\":\"agy-f1\",\"update\":$1}}"; }
chunk() { update "{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"$1\"}}"; }
log() { printf '%s\n' "$1" >> agy-calls.log; }

OPTIONS='[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"gemini-4-neon-high","options":[{"value":"gemini-4-neon-high","name":"Gemini 4 Neon (High)"},{"value":"gemini-3.7-flash-high","name":"Gemini 3.7 Flash (High)"}]},{"id":"mode","name":"Session Mode","category":"mode","type":"select","currentValue":"default","options":[{"value":"default","name":"Default"},{"value":"yolo","name":"YOLO"}]}]'

while read -r line; do
  has "$line" '"id":' || continue
  id=$(rid "$line")
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  [ -n "$method" ] && log "$method"
  if has "$line" '"method":"initialize"'; then
    emit "{\"id\":$id,\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{\"loadSession\":true},\"authMethods\":[]}}"
  elif has "$line" '"method":"session/new"' || has "$line" '"method":"session/load"'; then
    emit "{\"id\":$id,\"result\":{\"sessionId\":\"agy-f1\",\"configOptions\":$OPTIONS}}"
  elif has "$line" '"method":"session/set_config_option"'; then
    value=$(printf '%s' "$line" | sed -n 's/.*"value":"\([^"]*\)".*/\1/p')
    log "set:$value"
    emit "{\"id\":$id,\"result\":{\"configOptions\":$OPTIONS}}"
  elif has "$line" '"method":"session/prompt"'; then
    if has "$line" 'pidfile:'; then
      pidfile=$(printf '%s' "$line" | sed 's/.*pidfile:\([^ "\\]*\).*/\1/')
      printf '%s' "$$" > "$pidfile"
    fi
    if has "$line" 'scenario:empty-final-stall'; then
      chunk 'The answer is 42.'
      chunk ''
      # Never answer the prompt: the turn-silence watchdog owns the end.
      continue
    elif has "$line" 'scenario:prompt-stall'; then
      continue
    elif has "$line" 'scenario:empty-final-end'; then
      chunk 'The answer is 42.'
      chunk ''
    elif has "$line" 'scenario:end-then-late-stray'; then
      chunk 'First turn.'
      # end_turn and both strays in ONE write(2) of a few hundred bytes (far
      # under PIPE_BUF), so all three lines are in the pipe together when the
      # ACP loop's non-blocking tail drain runs, and the strays always land in
      # this turn (no race on a loaded runner). External `env printf`, not the
      # shell builtin: the builtin may write line by line (macOS /bin/sh, bash
      # 3.2, makes three writes here), while the external printf's stdio fully
      # buffers a pipe and flushes it once, at exit, under any /bin/sh.
      u='{"method":"session/update","params":{"sessionId":"agy-f1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":'
      env printf '%s\n%s""}}}}\n%s"STRAY_AFTER_END"}}}}\n' \
        "{\"id\":$id,\"result\":{\"stopReason\":\"end_turn\"}}" "$u" "$u"
      continue
    elif has "$line" 'scenario:usage-limit'; then
      chunk 'Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 51 minutes, 9 seconds.'
    elif has "$line" 'scenario:refusal-empty-tail'; then
      chunk 'Request contains an invalid argument.'
      chunk ''
    elif has "$line" 'scenario:big-output'; then
      big=$(head -c 524288 /dev/zero | tr '\0' 'x')
      chunk "$big"
      # Emoji, an ANSI colour escape, an escaped (unmatched) quote, a NUL and
      # a control char, all JSON-escaped; then raw bytes that are not UTF-8.
      update '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"|\ud83e\uddea \u001b[31mred\u001b[0m \"unmatched \u0000 \u0007|"}}'
      printf '{"method":"session/update","params":{"sessionId":"agy-f1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"bad:\377\376:end"}}}}\n'
    else
      chunk 'All done.'
    fi
    emit "{\"id\":$id,\"result\":{\"stopReason\":\"end_turn\"}}"
  elif has "$line" '"method":"session/cancel"'; then
    :
  else
    emit "{\"id\":$id,\"result\":{}}"
  fi
done
