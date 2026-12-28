#!/bin/sh
# Fake Codex app-server for zeron-harness tests.
#
# Speaks scripted JSON-RPC 2.0 over stdio: initialize handshake, thread
# start/resume, then a scenario picked from the turn/start prompt text. Driven
# by crates/harness/tests/codex.rs.

emit() { printf '%s\n' "$1"; }
rid() { printf '%s' "$1" | sed 's/.*"id":\([0-9]*\).*/\1/'; }
has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }

# A `thread/resume` never names a model provider: Codex refuses one naming
# another than the thread's (live, codex-cli 0.178.0: -32600 "Cannot change
# this thread's model provider … on resume") instead of switching, so a
# change of provider is always a `thread/fork`.
resume_without_provider() { # $1 = a request line
  if has "$1" '"method":"thread/resume"' && has "$1" '"modelProvider"'; then exit 19; fi
}

# A `thread/fork` of thread $2 onto model provider $3.
fork_of() { # $1 = a request line, $2 = source thread id, $3 = provider
  has "$1" '"method":"thread/fork"' || exit 12
  has "$1" "\"threadId\":\"$2\"" || exit 13
  has "$1" "\"modelProvider\":\"$3\"" || exit 14
}

fail_turn() { # $1 = request id, $2 = message
  emit "{\"id\":$1,\"result\":{\"turn\":{\"id\":\"t-bad\"}}}"
  emit "{\"method\":\"turn/failed\",\"params\":{\"turn\":{\"id\":\"t-bad\",\"error\":{\"message\":\"$2\"}}}}"
}

# A standby's test reads which process it is.
[ -n "$FAKE_CODEX_PIDFILE" ] && printf '%s' "$$" > "$FAKE_CODEX_PIDFILE"

# ---- handshake -------------------------------------------------------------
read -r line || exit 1 # initialize
has "$line" '"method":"initialize"' || exit 1
has "$line" '"experimentalApi":true' || exit 1
has "$line" '"name":"zeron-native"' || exit 1
if [ -n "$FAKE_CODEX_REJECT_OPT_OUT" ] && has "$line" 'optOutNotificationMethods'; then
  # An app-server that predates notification opt-outs: refuse, then expect
  # the handshake again without them.
  emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32602,\"message\":\"unknown field optOutNotificationMethods\"}}"
  read -r line || exit 1
  has "$line" '"method":"initialize"' || exit 1
  has "$line" 'optOutNotificationMethods' && exit 7
fi
init_line="$line"
emit "{\"id\":$(rid "$line"),\"result\":{\"userAgent\":\"fake-codex\"}}"

read -r line || exit 1 # initialized notification (no reply)
has "$line" '"method":"initialized"' || exit 1

# ---- thread start / resume -------------------------------------------------
read -r line || exit 1
if has "$line" '"method":"skills/extraRoots/set"'; then
  # The host's folders of skills: Codex Security's runs always name one.
  emit "{\"id\":$(rid "$line"),\"result\":{}}"
  read -r line || exit 1
fi
if has "$line" '"method":"account/read"'; then
  emit "{\"id\":$(rid "$line"),\"result\":{\"account\":null,\"requiresOpenaiAuth\":false}}"
  read -r line || exit 1
fi
if has "$line" '"method":"config/read"'; then
  emit "{\"id\":$(rid "$line"),\"result\":{\"config\":{\"mcp_servers\":{\"test\":{\"enabled\":true}}}}}"
  config_read=1
  read -r line || exit 1
fi
thread_line="$line"
resume_without_provider "$line"
if has "$line" 'crash-on-thread-start'; then
  # The app-server dies under thread/start: the run must report why.
  echo 'thread 1 panicked at config.rs: bad toml in mcp_servers' >&2
  exit 3
fi
if has "$line" '"method":"skills/list"'; then
  # Skill discovery probe: answer with two cwd groups sharing one skill
  # (dedupe by identity) and settle; no thread ever starts.
  emit "{\"id\":$(rid "$line"),\"result\":{\"data\":[{\"cwd\":\"/w\",\"skills\":[{\"name\":\"imagegen\",\"path\":\"/skills/imagegen/SKILL.md\",\"description\":\"Model-facing paragraph about images.\",\"interface\":{\"displayName\":\"Image Gen\",\"shortDescription\":\"Generate or edit images\"}},{\"name\":\"bare\",\"path\":\"/skills/bare/SKILL.md\",\"description\":\"No interface block\"}]},{\"cwd\":\"/x\",\"skills\":[{\"name\":\"imagegen\",\"path\":\"/skills/imagegen/SKILL.md\",\"description\":\"dupe\",\"interface\":{\"shortDescription\":\"dupe\"}}]}]}}"
  exec sleep 30
fi
if has "$line" '"method":"model/list"'; then
  # Live model discovery: force pagination and put the default model second,
  # proving the harness consumes nextCursor and honors isDefault.
  has "$line" '"includeHidden":false' || exit 1
  has "$line" '"limit":20' || exit 1
  emit "{\"id\":$(rid "$line"),\"result\":{\"data\":[{\"id\":\"gpt-5.6-terra\",\"model\":\"gpt-5.6-terra\",\"displayName\":\"GPT-5.6-Terra\",\"description\":\"Balanced agentic coding model for everyday work.\",\"hidden\":false,\"supportedReasoningEfforts\":[{\"reasoningEffort\":\"low\"},{\"reasoningEffort\":\"high\"}],\"additionalSpeedTiers\":[],\"serviceTiers\":[],\"defaultServiceTier\":null,\"isDefault\":false},{\"id\":\"gpt-6-astra\",\"model\":\"gpt-6-astra\",\"displayName\":\"GPT-6-Astra\",\"description\":\"Our most capable model for complex, demanding work.\",\"hidden\":false,\"supportedReasoningEfforts\":[{\"reasoningEffort\":\"low\"},{\"reasoningEffort\":\"medium\"},{\"reasoningEffort\":\"high\"},{\"reasoningEffort\":\"xhigh\"},{\"reasoningEffort\":\"max\"},{\"reasoningEffort\":\"ultra\"}],\"additionalSpeedTiers\":[\"fast\"],\"serviceTiers\":[{\"id\":\"priority\",\"name\":\"Fast\"}],\"defaultServiceTier\":null,\"isDefault\":true}],\"nextCursor\":\"page-2\"}}"
  read -r line || exit 1
  has "$line" '"method":"model/list"' || exit 1
  has "$line" '"cursor":"page-2"' || exit 1
  emit "{\"id\":$(rid "$line"),\"result\":{\"data\":[{\"id\":\"gpt-5.6-sol\",\"model\":\"gpt-5.6-sol\",\"displayName\":\"GPT-5.6-Sol\",\"description\":\"Reliable agentic workhorse for everyday tasks.\",\"hidden\":false,\"supportedReasoningEfforts\":[{\"reasoningEffort\":\"low\"},{\"reasoningEffort\":\"ultra\"}],\"additionalSpeedTiers\":[],\"serviceTiers\":[],\"defaultServiceTier\":null,\"isDefault\":false}],\"nextCursor\":null}}"
  exec sleep 30
fi
if has "$line" '"method":"thread/resume"'; then
  if has "$line" '"threadId":"resume-with-child-v1"'; then
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-resumed\",\"turns\":[{\"items\":[{\"type\":\"collabAgentToolCall\",\"id\":\"spawn-alpha\",\"tool\":\"spawnAgent\",\"status\":\"completed\",\"receiverThreadIds\":[\"child-alpha\"]}]}]}}}"
  elif has "$line" '"threadId":"resume-with-child-v2"'; then
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-resumed\",\"turns\":[{\"items\":[{\"type\":\"subAgentActivity\",\"id\":\"spawn-alpha\",\"kind\":\"started\",\"agentThreadId\":\"child-alpha\",\"agentPath\":\"/root/alpha\"},{\"type\":\"subAgentActivity\",\"id\":\"subagent-completed-old\",\"kind\":\"completed\",\"agentThreadId\":\"child-alpha\",\"agentPath\":\"/root/alpha\"}]}]}}}"
  elif has "$line" '"threadId":"resume-fail"'; then
    # Missing rollout (live 0.164.0 wording): reject, expect the fresh-start
    # fallback.
    emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"no rollout found for thread id resume-fail\"}}"
    read -r line || exit 1
    has "$line" '"method":"thread/start"' || exit 1
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-fresh\"}}}"
  elif has "$line" '"threadId":"resume-empty"'; then
    # An empty rollout file (live 0.164.0 wording): unreadable for good, so
    # the same fresh-start fallback.
    emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32603,\"message\":\"failed to read thread: thread-store internal error: failed to read session metadata /h/sessions/2026/10/23/rollout-2026-10-23T10-00-00-resume-empty.jsonl: rollout at /h/sessions/2026/10/23/rollout-2026-10-23T10-00-00-resume-empty.jsonl is empty\"}}"
    read -r line || exit 1
    has "$line" '"method":"thread/start"' || exit 1
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-fresh\"}}}"
  elif has "$line" '"threadId":"resume-archived"'; then
    # Archived (live 0.164.0 wording): expect thread/unarchive, then the
    # resume again.
    emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"session resume-archived is archived. Run \`codex unarchive resume-archived\` to unarchive it first.\"}}"
    read -r line || exit 1
    has "$line" '"method":"thread/unarchive"' && has "$line" '"threadId":"resume-archived"' || exit 1
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"resume-archived\"}}}"
    read -r line || exit 1
    has "$line" '"method":"thread/resume"' || exit 1
    resume_without_provider "$line"
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-unarchived\"}}}"
  elif has "$line" '"threadId":"resume-in-plan"'; then
    # A thread left in plan mode (live 0.164.0 resume shape).
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-resumed\"},\"model\":\"gpt-resumed\",\"reasoningEffort\":\"medium\",\"collaborationMode\":{\"mode\":\"plan\",\"settings\":{\"model\":\"gpt-resumed\",\"reasoning_effort\":\"medium\",\"developer_instructions\":\"# Plan Mode\"}}}}"
  elif has "$line" '"threadId":"resume-busy-once"'; then
    # The thread's earlier process has not let go of it yet (live, 0.178.0
    # wording): refuse once, then open it when asked again.
    emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"thread resume-busy-once already has an active writer\"}}"
    read -r line || exit 1
    has "$line" '"method":"thread/resume"' || exit 1
    resume_without_provider "$line"
    has "$line" '"threadId":"resume-busy-once"' || exit 1
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-resumed\"}}}"
  elif has "$line" '"threadId":"resume-busy-always"'; then
    # Another process keeps the thread open: every resume is refused, and
    # no fresh thread may take its place.
    printf '%s\n' "$line" >> "${FAKE_CODEX_RESUME_LOG:-/dev/null}"
    emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"thread resume-busy-always already has an active writer\"}}"
    while read -r line; do
      if has "$line" '"method":"thread/resume"'; then
        printf '%s\n' "$line" >> "${FAKE_CODEX_RESUME_LOG:-/dev/null}"
        emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"thread resume-busy-always already has an active writer\"}}"
      elif has "$line" '"method":"thread/start"'; then
        emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-wrongly-fresh\"}}}"
      fi
    done
    exit 0
  elif has "$line" '"threadId":"resume-writer"'; then
    # A thread only one app-server may hold: while the run that opened it
    # (FAKE_CODEX_WRITER names its lock file) is still exiting, a resume
    # is refused. Codex's own refusal is stood in for by one that is not
    # "active writer", so no retry may hide a resume that did not wait.
    if [ -n "$FAKE_CODEX_WRITER" ] && [ -e "$FAKE_CODEX_WRITER" ]; then
      emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32603,\"message\":\"failed to load configuration: the thread is still held\"}}"
      while read -r line; do :; done
      exit 0
    fi
    [ -n "$FAKE_CODEX_WRITER" ] && : > "$FAKE_CODEX_WRITER"
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"resume-writer\"}}}"
  elif has "$line" '"threadId":"resume-mcp-clash"'; then
    # A run's server merged into a config.toml server of its name reached at
    # an address (live, codex-cli 0.179.0 wording): no fresh thread may follow.
    emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"failed to load configuration: url is not supported for stdio\\nin \`mcp_servers.clashing\`\\n\"}}"
    while read -r line; do
      has "$line" '"method":"thread/start"' && emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-wrongly-fresh\"}}}"
    done
    exit 0
  elif has "$line" '"threadId":"resume-provider-not-configured"' \
    || has "$line" '"threadId":"resume-provider-fork-'; then
    # A Gateway thread (provider `pill`) resumed in Account mode, whose
    # config.toml has no `[model_providers.pill]` (live, codex-cli 0.179.0
    # refusal, verbatim): the harness reads the config (no `model_provider`:
    # Codex's default, `openai`) and forks the thread onto it.
    source=$(printf '%s' "$line" | sed 's/.*"threadId":"\([^"]*\)".*/\1/')
    emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"This chat uses model provider “pill”, which is no longer configured. Restore this provider’s configuration to continue.\",\"data\":{\"type\":\"modelProviderNotConfigured\",\"modelProvider\":\"pill\"}}}"
    read -r line || exit 1
    has "$line" '"method":"config/read"' || exit 11
    emit "{\"id\":$(rid "$line"),\"result\":{\"config\":{\"model\":\"gpt-5\"}}}"
    read -r line || exit 1
    fork_of "$line" "$source" openai
    case "$source" in
    resume-provider-not-configured)
      emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-forked-acct\",\"turns\":[{\"id\":\"turn-gw-1\",\"items\":[]}]},\"modelProvider\":\"openai\",\"model\":\"gpt-5\"}}"
      want_thread=th-forked-acct
      ;;
    resume-provider-fork-archived)
      # The source archived (live 0.164.0 wording): unarchived, then the
      # fork asked for again.
      emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"session $source is archived. Run \`codex unarchive $source\` to unarchive it first.\"}}"
      read -r line || exit 1
      has "$line" '"method":"thread/unarchive"' || exit 21
      has "$line" "\"threadId\":\"$source\"" || exit 21
      emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"$source\"}}}"
      read -r line || exit 1
      fork_of "$line" "$source" openai
      emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-forked-acct\"},\"modelProvider\":\"openai\",\"model\":\"gpt-5\"}}"
      want_thread=th-forked-acct
      ;;
    resume-provider-fork-busy-once)
      # The source still open in another process (live, 0.178.0 wording):
      # refused once, forked when asked again.
      emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"thread $source already has an active writer\"}}"
      read -r line || exit 1
      fork_of "$line" "$source" openai
      emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-forked-acct\"},\"modelProvider\":\"openai\",\"model\":\"gpt-5\"}}"
      want_thread=th-forked-acct
      ;;
    resume-provider-fork-lost)
      # The source rollout went missing in between: lost for good.
      emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"no rollout found for thread id $source\"}}"
      read -r line || exit 1
      has "$line" '"method":"thread/start"' || exit 15
      emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-fresh\"}}}"
      ;;
    *)
      if [ "$source" = resume-provider-fork-wrong-provider ]; then
        # Codex kept the fork on the gateway's provider: never to be run.
        emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-forked-wrong\"},\"modelProvider\":\"pill\"}}"
      else
        # A refusal a fresh thread would share: no thread/start may follow.
        emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32603,\"message\":\"failed to load configuration\"}}"
      fi
      while read -r line; do
        has "$line" '"method":"thread/start"' && emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-wrongly-fresh\"}}}"
      done
      exit 0
      ;;
    esac
  elif has "$line" '"threadId":"resume-provider-mismatch'; then
    # An Account thread (provider `openai`, built into Codex) resumed in
    # Gateway mode: Codex resumes it on `openai` anyway (live, 0.179.0), so
    # the harness lets go of it and forks it onto config.toml's `pill`.
    source=$(printf '%s' "$line" | sed 's/.*"threadId":"\([^"]*\)".*/\1/')
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"$source\"},\"modelProvider\":\"openai\",\"model\":\"gpt-5\"}}"
    read -r line || exit 1
    has "$line" '"method":"config/read"' || exit 11
    emit "{\"id\":$(rid "$line"),\"result\":{\"config\":{\"model_provider\":\"pill\"}}}"
    read -r line || exit 1
    has "$line" '"method":"thread/unsubscribe"' || exit 16
    has "$line" "\"threadId\":\"$source\"" || exit 17
    case "$source" in
    resume-provider-mismatch-unsubscribe-lost)
      # The app-server dies under thread/unsubscribe: the run fails closed.
      echo 'unsubscribe: app-server panicked' >&2
      exit 23
      ;;
    resume-provider-mismatch-unsubscribe-refused)
      # An older app-server without thread/unsubscribe: refused, not lost,
      # so the fork goes on.
      emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32601,\"message\":\"Method not found\"}}"
      ;;
    *)
      emit "{\"id\":$(rid "$line"),\"result\":{\"status\":\"unsubscribed\"}}"
      ;;
    esac
    read -r line || exit 1
    fork_of "$line" "$source" pill
    if [ "$source" = resume-provider-mismatch-fork-fails ]; then
      # The fork refused after the source was let go of: the run fails, and
      # no thread/start may follow.
      emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32603,\"message\":\"failed to load configuration\"}}"
      while read -r line; do
        has "$line" '"method":"thread/start"' && emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-wrongly-fresh\"}}}"
      done
      exit 0
    fi
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-forked-gw\"},\"modelProvider\":\"pill\",\"model\":\"gpt-5\"}}"
    want_thread=th-forked-gw
  elif has "$line" '"threadId":"resume-provider-match"'; then
    # Resumed in the mode it was made in: no unsubscribe, no fork.
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"resume-provider-match\"},\"modelProvider\":\"pill\",\"model\":\"gpt-5\"}}"
    read -r line || exit 1
    has "$line" '"method":"config/read"' || exit 11
    emit "{\"id\":$(rid "$line"),\"result\":{\"config\":{\"model_provider\":\"pill\"}}}"
    read -r line || exit 1
    if has "$line" '"method":"thread/unsubscribe"' || has "$line" '"method":"thread/fork"'; then
      exit 18
    fi
    pending_turnline="$line"
    want_thread=resume-provider-match
  elif has "$line" '"threadId":"resume-title-provider-'; then
    # A warm consult's bare turn resumed: its config was read once already
    # (to switch its MCP servers off; no `model_provider`, so `openai`), and
    # the provider check reuses that answer. A second config/read exits.
    [ -n "$config_read" ] || exit 22
    source=$(printf '%s' "$line" | sed 's/.*"threadId":"\([^"]*\)".*/\1/')
    case "$source" in
    *-match) provider=openai ;;
    *) provider=pill ;;
    esac
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"$source\"},\"modelProvider\":\"$provider\",\"model\":\"gpt-5\"}}"
    read -r line || exit 1
    has "$line" '"method":"config/read"' && exit 20
    if [ "$provider" = openai ]; then
      if has "$line" '"method":"thread/unsubscribe"' || has "$line" '"method":"thread/fork"'; then
        exit 18
      fi
      pending_turnline="$line"
      want_thread="$source"
    else
      has "$line" '"method":"thread/unsubscribe"' || exit 16
      has "$line" "\"threadId\":\"$source\"" || exit 17
      emit "{\"id\":$(rid "$line"),\"result\":{\"status\":\"unsubscribed\"}}"
      read -r line || exit 1
      fork_of "$line" "$source" openai
      emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-forked-title\"},\"modelProvider\":\"openai\",\"model\":\"gpt-5\"}}"
      want_thread=th-forked-title
    fi
  elif has "$line" '"threadId":"resume-broken"'; then
    # A failure a fresh thread would share: no thread/start may follow.
    emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32603,\"message\":\"failed to load configuration\"}}"
    while read -r line; do
      has "$line" '"method":"thread/start"' && emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-wrongly-fresh\"}}}"
    done
    exit 0
  else
    emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-resumed\"}}}"
  fi
elif has "$line" '"method":"thread/start"' && has "$line" '"mcp_servers.clashing.command"'; then
  # The same refusal for a fresh thread.
  emit "{\"id\":$(rid "$line"),\"error\":{\"code\":-32600,\"message\":\"failed to load configuration: url is not supported for stdio\\nin \`mcp_servers.clashing\`\\n\"}}"
  while read -r line; do :; done
  exit 0
elif has "$line" '"method":"thread/start"'; then
  emit "{\"id\":$(rid "$line"),\"result\":{\"thread\":{\"id\":\"th-1\"}}}"
else
  exit 1
fi

# ---- bare runs: the MCP check before the first turn -------------------------
# A bare (title) run lists the thread's MCP servers, every page, before its
# turn: all must be switched off. Two pages, so the cursor is followed;
# FAKE_CODEX_LIVE_MCP leaves one server on.
mcp_checked=
if [ -n "$pending_turnline" ]; then
  turnline="$pending_turnline"
else
  read -r turnline || exit 1
fi
while has "$turnline" '"method":"mcpServerStatus/list"'; do
  has "$turnline" '"detail":"toolsAndAuthOnly"' || exit 1
  if has "$turnline" '"cursor":"mcp-page-2"'; then
    if [ -n "$FAKE_CODEX_LIVE_MCP" ]; then
      emit "{\"id\":$(rid "$turnline"),\"result\":{\"data\":[{\"name\":\"test\",\"runtimeStatus\":\"connected\"}],\"nextCursor\":null}}"
    else
      emit "{\"id\":$(rid "$turnline"),\"result\":{\"data\":[{\"name\":\"test\",\"runtimeStatus\":\"disabled\"}],\"nextCursor\":null}}"
    fi
    mcp_checked=1
  else
    emit "{\"id\":$(rid "$turnline"),\"result\":{\"data\":[{\"name\":\"zeron\",\"runtimeStatus\":\"disabled\"}],\"nextCursor\":\"mcp-page-2\"}}"
  fi
  read -r turnline || exit 0
done

# ---- first turn ------------------------------------------------------------
tid=$(rid "$turnline")
# A thread forked onto another provider: every turn goes to the fork.
if [ -n "$want_thread" ] && ! has "$turnline" "\"threadId\":\"$want_thread\""; then
  fail_turn "$tid" "turn on the wrong thread"; exit 0
fi
# A standby's test reads when (and whether) its turn came.
[ -n "$FAKE_CODEX_TURN_MARK" ] && printf '%s\n' "$turnline" > "$FAKE_CODEX_TURN_MARK"

if has "$turnline" '"method":"thread/compact/start"'; then
  emit "{\"id\":$tid,\"result\":{}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"native-1"}}}'
  emit '{"method":"item/completed","params":{"item":{"id":"compact-1","type":"contextCompaction"}}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"native-1","status":"completed"}}}'
  exec sleep 30
fi
if has "$turnline" '"method":"review/start"'; then
  has "$turnline" '"delivery":"inline"' || exit 1
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"native-1\"}}}"
  emit '{"method":"item/completed","params":{"item":{"id":"review-1","type":"exitedReviewMode","review":"Review fixture result"}}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"native-1","status":"completed"}}}'
  exec sleep 30
fi

case "$turnline" in
*scenario:local-images*)
  # Staged images ride turn/start and turn/steer as localImage items, after
  # the text; a missing file and a non-image never do, and a PDF (which no
  # Codex input item carries) is told of in the text instead (MM-2).
  for want in '"method":"turn/start"' '"type":"localImage"' 'shot.png"' 'Not shown to you: notes.pdf (PDF)'; do
    has "$turnline" "$want" || { fail_turn "$tid" "initial localImage or withheld note missing"; exit 0; }
  done
  if has "$turnline" 'missing.png"' || has "$turnline" 'notes.pdf"'; then
    fail_turn "$tid" "a missing or non-image file went as localImage"; exit 0
  fi
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  read -r steerline || exit 1
  sid=$(rid "$steerline")
  for want in '"method":"turn/steer"' '"type":"localImage"' 'steer.jpg"'; do
    has "$steerline" "$want" || { fail_turn "$sid" "steered localImage missing"; exit 0; }
  done
  emit "{\"id\":$sid,\"result\":{}}"
  emit '{"method":"item/agentMessage/delta","params":{"delta":"images accepted"}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"completed"}}}'
  ;;

*scenario:native-skills*)
  for want in '"type":"skill"' '"path":"/repo/a b/SKILL.md"' '[lib.rs](src/lib.rs)'; do
    has "$turnline" "$want" || { fail_turn "$tid" "initial native skill or file path missing"; exit 0; }
  done
  if has "$turnline" 'zeron-invoke:' || has "$turnline" 'zeron-file:'; then
    fail_turn "$tid" "private chip URI leaked"; exit 0
  fi
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  read -r steerline || exit 1
  sid=$(rid "$steerline")
  for want in '"method":"turn/steer"' '"type":"skill"' '"path":"/repo/other/SKILL.md"'; do
    has "$steerline" "$want" || { fail_turn "$sid" "steered native skill missing"; exit 0; }
  done
  emit "{\"id\":$sid,\"result\":{}}"
  emit '{"method":"item/agentMessage/delta","params":{"delta":"native skills accepted"}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"completed"}}}'
  ;;

*scenario:native-queue-order*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"delta":"working"}}'
  sleep 0.1
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"completed"}}}'
  read -r next || exit 1
  has "$next" '"method":"review/start"' || { fail_turn "$(rid "$next")" "followup overtook queued review"; exit 0; }
  emit "{\"id\":$(rid "$next"),\"result\":{\"turn\":{\"id\":\"t-2\"}}}"
  emit '{"method":"item/completed","params":{"item":{"id":"review-2","type":"exitedReviewMode","review":"Queued review result"}}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-2","status":"completed"}}}'
  read -r next || exit 1
  has "$next" '"method":"turn/start"' && has "$next" 'Follow up after review' || { fail_turn "$(rid "$next")" "followup was lost"; exit 0; }
  emit "{\"id\":$(rid "$next"),\"result\":{\"turn\":{\"id\":\"t-3\"}}}"
  emit '{"method":"item/agentMessage/delta","params":{"delta":"followup"}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-3","status":"completed"}}}'
  ;;

*scenario:native-queue*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"delta":"working"}}'
  sleep 0.1
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"completed"}}}'
  read -r next || exit 1
  has "$next" '"method":"review/start"' || { fail_turn "$(rid "$next")" "native command was sent as prompt text"; exit 0; }
  emit "{\"id\":$(rid "$next"),\"result\":{\"turn\":{\"id\":\"t-2\"}}}"
  emit '{"method":"item/completed","params":{"item":{"id":"review-2","type":"exitedReviewMode","review":"Queued review result"}}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-2","status":"completed"}}}'
  ;;


*scenario:lease-shutdown*)
  # Keep the child alive until the harness escalates and reaps it. The update
  # writer must not acquire its gate just because the host drops the stream.
  trap '' TERM
  printf '%s\n' "$$" > lease-child.pid
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"completed"}}}'
  exec sleep 30
  ;;

*scenario:image-*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"item/started","params":{"threadId":"th-1","item":{"id":"image-1","type":"imageGeneration","status":"in_progress","result":""}}}'
  if has "$turnline" 'scenario:image-success'; then
    emit '{"method":"item/completed","params":{"threadId":"th-1","item":{"id":"image-1","type":"imageGeneration","status":"completed","result":"INLINE_IMAGE_SENTINEL","savedPath":"/codex/generated_images/goblin.png"}}}'
  elif has "$turnline" 'scenario:image-failure'; then
    emit '{"method":"item/completed","params":{"threadId":"th-1","item":{"id":"image-1","type":"imageGeneration","status":"failed","result":"INLINE_IMAGE_SENTINEL","failure":{"type":"usageLimitExceeded"}}}}'
  else
    emit '{"method":"item/completed","params":{"threadId":"th-1","item":{"id":"image-1","type":"imageGeneration","status":"completed","result":"INLINE_IMAGE_SENTINEL"}}}'
  fi
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"completed"}}}'
  ;;

*scenario:view-image*)
  # `view_image` (live 0.164.0 shape): started and completed arrive together.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"item/started","params":{"item":{"type":"imageView","id":"exec-view-1","path":"/Users/me/Documents/Codex/mockup.png"},"threadId":"th-1","turnId":"t-1","startedAtMs":1792848136768},"emittedAtMs":1792848136769}'
  emit '{"method":"item/completed","params":{"item":{"type":"imageView","id":"exec-view-1","path":"/Users/me/Documents/Codex/mockup.png"},"threadId":"th-1","turnId":"t-1","completedAtMs":1792848136769},"emittedAtMs":1792848136772}'
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m1","delta":"The preview is above."}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"completed"}}}'
  ;;

*scenario:read-only-consult*)
  # A read-only consult: its MCP servers checked off before the turn, the
  # tools that read alone, none of the run's servers, never its mark. A
  # warm consult's later turn resumes its kept thread, not ephemeral.
  [ -z "$ZERON_CODEX_READ_ONLY_CONSULT" ] || { fail_turn "$tid" "the consult's mark reached the app-server"; exit 0; }
  [ -n "$mcp_checked" ] || { fail_turn "$tid" "consult turn started before its MCP servers were checked"; exit 0; }
  [ -n "$config_read" ] || { fail_turn "$tid" "consult config never read"; exit 0; }
  if has "$thread_line" '"method":"thread/resume"'; then
    for want in '"threadId":"consult-warm"' '"ephemeral":false'; do
      has "$thread_line" "$want" || { fail_turn "$tid" "warm consult resume missing: $want"; exit 0; }
    done
  else
    has "$thread_line" '"method":"thread/start"' || { fail_turn "$tid" "consult thread neither started nor resumed"; exit 0; }
    has "$thread_line" '"ephemeral":true' || { fail_turn "$tid" "one-off consult not ephemeral"; exit 0; }
  fi
  for want in '"sandbox":"read-only"' '"approvalPolicy":"never"' '"project_doc_max_bytes":0' '"web_search":"disabled"' '"features.apply_patch_freeform":false' '"features.browser_use_full_cdp_access":false' '"features.sleep_tool":false' '"features.code_mode":false' '"features.code_mode_only":false' '"features.computer_use":false' '"features.plugins":false' '"mcp_servers.test.enabled":false' '"features.multi_agent":false' '"features.multi_agent_v2":false' '"agents.enabled":false'; do
    has "$thread_line" "$want" || { fail_turn "$tid" "consult restriction missing: $want"; exit 0; }
  done
  for unwanted in '"features.shell_tool"' '"features.unified_exec"' '"features.view_image"' '"baseInstructions"' '"mcp_servers.zeron.' '"mcp_servers.extra.' '"composed.key"'; do
    has "$thread_line" "$unwanted" && { fail_turn "$tid" "consult has $unwanted"; exit 0; }
  done
  has "$turnline" '"approvalPolicy":"never"' || { fail_turn "$tid" "consult turn asks: nobody answers it"; exit 0; }
  has "$turnline" '"sandboxPolicy":{"type":"readOnly"}' || { fail_turn "$tid" "consult turn not read-only"; exit 0; }
  th=$(printf '%s' "$turnline" | sed 's/.*"threadId":"\([^"]*\)".*/\1/')
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  if [ -n "$FAKE_CODEX_CONSULT_ASKS" ]; then
    # Asks a consult's policy should never send: each declined all the same.
    refused() { # $1 = the reply, $2 = its id, $3 = the refusal
      { has "$1" "\"id\":$2" && has "$1" "$3"; } && return 0
      emit "{\"method\":\"turn/failed\",\"params\":{\"threadId\":\"$th\",\"turn\":{\"id\":\"t-1\",\"error\":{\"message\":\"consult let ask $2 through\"}}}}"
      return 1
    }
    emit "{\"id\":501,\"method\":\"item/commandExecution/requestApproval\",\"params\":{\"threadId\":\"$th\",\"itemId\":\"c1\",\"command\":\"git push\"}}"
    read -r a1 || exit 1
    refused "$a1" 501 '"decision":"decline"' || exit 0
    emit "{\"id\":502,\"method\":\"item/fileChange/requestApproval\",\"params\":{\"threadId\":\"$th\",\"itemId\":\"f1\",\"changes\":[{\"path\":\"/a.rs\",\"kind\":\"update\"}]}}"
    read -r a2 || exit 1
    refused "$a2" 502 '"decision":"decline"' || exit 0
    emit "{\"id\":503,\"method\":\"item/permissions/requestApproval\",\"params\":{\"threadId\":\"$th\",\"itemId\":\"p1\",\"reason\":\"fetch\",\"permissions\":{\"network\":{\"enabled\":true}}}}"
    read -r a3 || exit 1
    refused "$a3" 503 '"permissions":{}' || exit 0
    # One the bridge could ask, and one it could not.
    emit "{\"id\":504,\"method\":\"mcpServer/elicitation/request\",\"params\":{\"threadId\":\"$th\",\"serverName\":\"deploy\",\"mode\":\"form\",\"message\":\"Ship it?\",\"requestedSchema\":{\"type\":\"object\",\"required\":[\"confirm\"],\"properties\":{\"confirm\":{\"type\":\"boolean\",\"title\":\"Confirm\"}}}}}"
    read -r a4 || exit 1
    refused "$a4" 504 '"action":"decline"' || exit 0
    emit "{\"id\":505,\"method\":\"mcpServer/elicitation/request\",\"params\":{\"threadId\":\"$th\",\"serverName\":\"auth\",\"mode\":\"url\",\"message\":\"Sign in\",\"url\":\"https://example.invalid\",\"elicitationId\":\"e1\"}}"
    read -r a5 || exit 1
    refused "$a5" 505 '"action":"decline"' || exit 0
    emit "{\"id\":506,\"method\":\"item/tool/requestUserInput\",\"params\":{\"threadId\":\"$th\",\"turnId\":\"t-1\",\"itemId\":\"q1\",\"questions\":[{\"id\":\"which\",\"header\":\"Which\",\"question\":\"Which one?\",\"options\":[{\"label\":\"Yes\",\"description\":\"y\"},{\"label\":\"No\",\"description\":\"n\"}]}]}}"
    read -r a6 || exit 1
    refused "$a6" 506 '"answers":{}' || exit 0
    # A plain read the person's own thread would be let through.
    emit "{\"id\":507,\"method\":\"item/commandExecution/requestApproval\",\"params\":{\"threadId\":\"$th\",\"itemId\":\"c2\",\"cwd\":\"/tmp\",\"command\":\"/bin/bash -lc 'cat a'\"}}"
    read -r a7 || exit 1
    refused "$a7" 507 '"decision":"decline"' || exit 0
  fi
  emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"$th\",\"delta\":\"Consulted.\"}}"
  emit "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"$th\",\"turn\":{\"id\":\"t-1\"}}}"
  ;;

*scenario:title*)
  [ -n "$mcp_checked" ] || { fail_turn "$tid" "title turn started before its MCP servers were checked"; exit 0; }
  for want in '"sandbox":"read-only"' '"ephemeral":true' '"baseInstructions":"You generate session titles.' '"features.shell_tool":false' '"mcp_servers.test.enabled":false' '"features.multi_agent":false' '"features.multi_agent_v2":false' '"agents.enabled":false'; do
    has "$thread_line" "$want" || { fail_turn "$tid" "title restriction missing"; exit 0; }
  done
  has "$turnline" '"sandboxPolicy":{"type":"readOnly"}' || { fail_turn "$tid" "title turn not read-only"; exit 0; }
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","delta":"Fix Login Flow"}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  ;;


*scenario:standby*)
  # A bare standby's one turn: its thread started bare before it (its MCP
  # servers checked off), the turn read-only with the job's input.
  [ -n "$mcp_checked" ] || { fail_turn "$tid" "standby turn started before its MCP servers were checked"; exit 0; }
  for want in '"ephemeral":true' '"baseInstructions":"Clean up the dictated transcript.' '"features.shell_tool":false' '"mcp_servers.test.enabled":false'; do
    has "$thread_line" "$want" || { fail_turn "$tid" "standby restriction missing: $want"; exit 0; }
  done
  has "$turnline" '"method":"turn/start"' || { fail_turn "$tid" "not a turn"; exit 0; }
  has "$turnline" '"sandboxPolicy":{"type":"readOnly"}' || { fail_turn "$tid" "standby turn not read-only"; exit 0; }
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","delta":"clean words"}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  exec sleep 30
  ;;

*scenario:reasoning*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"item/started","params":{"threadId":"th-1","item":{"id":"call_alpha","type":"subAgentActivity","kind":"spawned","agentThreadId":"child-1","agentPath":"/root/alpha"}}}'
  emit '{"method":"item/reasoning/summaryPartAdded","params":{"threadId":"th-1","itemId":"r1","summaryIndex":0}}'
  emit '{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"th-1","itemId":"r1","summaryIndex":0,"delta":"**Implementing file"}}'
  emit '{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"child-1","itemId":"r1","summaryIndex":0,"delta":"**Checking"}}'
  emit '{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"th-1","itemId":"r1","summaryIndex":0,"delta":" badges**"}}'
  emit '{"method":"item/reasoning/summaryPartAdded","params":{"threadId":"th-1","itemId":"r1","summaryIndex":1}}'
  emit '{"method":"item/reasoning/summaryPartAdded","params":{"threadId":"th-1","itemId":"r1","summaryIndex":1}}'
  emit '{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"th-1","itemId":"r1","summaryIndex":1,"delta":"**Preparing fixture screenshots**"}}'
  emit '{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"child-1","itemId":"r1","summaryIndex":0,"delta":" layout**"}}'
  emit '{"method":"item/reasoning/summaryPartAdded","params":{"threadId":"child-1","itemId":"r1","summaryIndex":1}}'
  emit '{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"child-1","itemId":"r1","delta":"Inspecting the output panel."}}'
  emit '{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"th-1","itemId":"r2","summaryIndex":0,"delta":"Checking the final result."}}'
  emit '{"method":"turn/completed","params":{"threadId":"child-1","turn":{"id":"ct-1"}}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  ;;

*scenario:publication*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"publication-turn\"}}}"
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"publication-answer","delta":"Publication turn completed"}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"publication-turn","status":"completed"}}}'
  ;;

*scenario:happy*)
  # Verify the turn/start + thread/start params the harness must send.
  for want in '"method":"turn/start"' '"effort":"ultra"' '"model":"gpt-5.6-sol"' \
    '"sandboxPolicy":{"type":"dangerFullAccess"}' \
    '"approvalPolicy":"never"' '"summary":"auto"' \
    '"serviceTier":"fast"'; do
    has "$turnline" "$want" || { fail_turn "$tid" "turn param missing: $want"; exit 0; }
  done
  for want in '"approvalPolicy":"never"' '"sandbox":"danger-full-access"' '"cwd":"/tmp"' \
    '"serviceTier":"fast"'; do
    has "$thread_line" "$want" || { fail_turn "$tid" "thread param missing: $want"; exit 0; }
  done
  # Full access is the wire as it was before access modes and plan mode.
  for unwanted in 'approvalsReviewer' 'collaborationMode'; do
    if has "$thread_line" "$unwanted" || has "$turnline" "$unwanted"; then
      fail_turn "$tid" "full access sent $unwanted"; exit 0
    fi
  done
  for want in '"optOutNotificationMethods":[' '"turn/diff/updated"' '"item/fileChange/outputDelta"'; do
    has "$init_line" "$want" || { fail_turn "$tid" "initialize opt-out missing: $want"; exit 0; }
  done
  # Command output stays on: a command that outlives its turn shows its tail.
  if has "$init_line" '"item/commandExecution/outputDelta"'; then
    fail_turn "$tid" "initialize opted out of command output"; exit 0
  fi
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  # Deltas — both field spellings must be accepted.
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"m1","delta":"Hello"}}'
  emit '{"method":"item/reasoning/textDelta","params":{"itemId":"r1","textDelta":"thinking hard"}}'
  emit '{"method":"item/reasoning/summaryTextDelta","params":{"itemId":"r1","delta":"summary"}}'
  # Item lifecycles.
  emit '{"method":"item/started","params":{"item":{"id":"c1","type":"commandExecution","command":"ls -la"}}}'
  emit '{"method":"item/completed","params":{"item":{"id":"c1","type":"commandExecution","command":"ls -la","status":"completed","exitCode":1}}}'
  emit '{"method":"item/started","params":{"item":{"id":"f1","type":"fileChange","changes":[{"path":"/tmp/new.rs","kind":"add"}]}}}'
  emit '{"method":"item/completed","params":{"item":{"id":"f1","type":"fileChange","status":"completed","changes":[{"path":"/tmp/new.rs","kind":"add"}]}}}'
  emit '{"method":"item/started","params":{"item":{"id":"mcp1","type":"mcpToolCall","server":"linear","tool":"search","arguments":{"q":"bug"}}}}'
  emit '{"method":"item/completed","params":{"item":{"id":"mcp1","type":"mcpToolCall","server":"linear","tool":"search","status":"failed"}}}'
  emit '{"method":"item/started","params":{"item":{"id":"w1","type":"webSearch","query":"rust"}}}'
  emit '{"method":"item/completed","params":{"item":{"id":"w1","type":"webSearch","query":"rust"}}}'
  # Completion-only lifecycle: must still open AND close the tool call.
  emit '{"method":"item/completed","params":{"item":{"id":"td1","type":"todoList","items":[{"text":"a","completed":true},{"text":"b","completed":false}]}}}'
  # Streamed agentMessage: completed text must NOT re-emit.
  emit '{"method":"item/completed","params":{"item":{"id":"m1","type":"agentMessage","text":"Hello world"}}}'
  # Never-streamed agentMessage: completed text is the fallback delta.
  emit '{"method":"item/completed","params":{"item":{"id":"m2","type":"agentMessage","text":"unstreamed tail"}}}'
  # Unknown notification methods must be tolerated.
  emit '{"method":"some/unknownNotification","params":{"x":1}}'
  emit '{"method":"thread/tokenUsage/updated","params":{"tokenUsage":{"last":{"inputTokens":42,"outputTokens":7}}}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1"}}}'
  ;;

*scenario:child-identity*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  cat "$(dirname "$0")/codex/child-identity.jsonl"
  ;;

*scenario:v1-subagents*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  cat "$(dirname "$0")/codex/v1-subagents.jsonl"
  ;;

*scenario:v2-lifecycle*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  cat "$(dirname "$0")/codex/v2-lifecycle.jsonl"
  ;;

*scenario:subagent*)
  # Multi-agent v2 child-thread routing: registration via subAgentActivity,
  # tagged child items, consumed child turn bookkeeping (must never settle
  # the parent turn), tagged Done on thread/closed.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  # Parent spawn item registers the child (call id = the parent chip).
  emit '{"method":"item/started","params":{"threadId":"th-1","item":{"id":"call_alpha","type":"subAgentActivity","kind":"started","agentThreadId":"child-1","agentPath":"/root/alpha"}}}'
  emit '{"method":"item/completed","params":{"threadId":"th-1","item":{"id":"call_alpha","type":"subAgentActivity","kind":"started","agentThreadId":"child-1","agentPath":"/root/alpha"}}}'
  # The wire also emits subAgentActivity about the ROOT during collab runs:
  # no chip, no registration.
  emit '{"method":"item/started","params":{"threadId":"th-1","item":{"id":"call_root","type":"subAgentActivity","kind":"interacted","agentThreadId":"th-1","agentPath":"/root"}}}'
  # Child traffic: status is consumed; item lifecycles arrive tagged.
  emit '{"method":"thread/status/changed","params":{"threadId":"child-1","status":{"type":"running"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"child-1","itemId":"cm1","delta":"child says hi"}}'
  emit '{"method":"item/started","params":{"threadId":"child-1","item":{"id":"cs1","type":"commandExecution","command":"echo hi"}}}'
  emit '{"method":"item/completed","params":{"threadId":"child-1","item":{"id":"cs1","type":"commandExecution","command":"echo hi","status":"completed","exitCode":0}}}'
  # The parent steering the child (collab send_message): a userMessage item
  # on the CHILD thread — tagged UserMessage, emitted once (completed only).
  emit '{"method":"item/started","params":{"threadId":"child-1","item":{"id":"cu1","type":"userMessage","text":"also check the rebuild"}}}'
  emit '{"method":"item/completed","params":{"threadId":"child-1","item":{"id":"cu1","type":"userMessage","text":"also check the rebuild"}}}'
  # The child settles ITS turn — the parent turn must keep running.
  emit '{"method":"turn/completed","params":{"threadId":"child-1","turn":{"id":"ct-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m1","delta":"parent still going"}}'
  # Unknown method addressed to the child must fall through, not vanish.
  emit '{"method":"thread/somethingBrandNew","params":{"threadId":"child-1"}}'
  # Child closes → tagged terminal; the spawn chip resolves on the parent.
  emit '{"method":"thread/closed","params":{"threadId":"child-1"}}'
  emit '{"method":"item/completed","params":{"threadId":"th-1","item":{"id":"subagent-completed-alpha","type":"subAgentActivity","kind":"completed","agentThreadId":"child-1","agentPath":"/root/alpha"}}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  ;;

# NOTE: steer-race before steer — `case` takes the first matching glob.
*scenario:steer-item*)
  # Live shape (0.159.3): an accepted turn/steer joins the turn only when
  # the reply streaming ahead of it finishes — its userMessage item carries
  # the clientUserMessageId it was sent with as `clientId`.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m1","delta":"first"}}'
  read -r steerline || exit 1
  has "$steerline" '"method":"turn/steer"' || exit 8
  cid=$(printf '%s' "$steerline" | sed 's/.*"clientUserMessageId":"\([^"]*\)".*/\1/')
  [ -n "$cid" ] && [ "$cid" != "$steerline" ] || exit 8
  emit "{\"id\":$(rid "$steerline"),\"result\":{\"turnId\":\"t-1\"}}"
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m1","delta":"-still-first"}}'
  emit '{"method":"item/completed","params":{"threadId":"th-1","item":{"type":"agentMessage","id":"m1","text":"first-still-first"}}}'
  emit "{\"method\":\"item/started\",\"params\":{\"threadId\":\"th-1\",\"item\":{\"type\":\"userMessage\",\"id\":\"u2\",\"clientId\":\"$cid\",\"content\":[{\"type\":\"text\",\"text\":\"redirect please\"}]}}}"
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m2","delta":"steered"}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"completed"}}}'
  ;;

*scenario:stale-completion*)
  # A completion for a turn other than the one in flight must not settle it.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m1","delta":"before"}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-zombie","status":"completed"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m1","delta":"after"}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"completed"}}}'
  # A duplicate of the settled turn's completion is stale too.
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"completed"}}}'
  ;;

*scenario:stop-before-announce*)
  # The turn/start response lands before the app-server registers the turn:
  # an interrupt now is rejected ("no active turn to interrupt", live
  # 0.159.3). The stop must wait for turn/started.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m1","delta":"working"}}'
  if read -t 1 early; then
    has "$early" '"method":"turn/interrupt"' &&
      emit "{\"id\":$(rid "$early"),\"error\":{\"code\":-32600,\"message\":\"no active turn to interrupt\"}}"
    exec sleep 30
  fi
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  read -r intline || exit 1
  has "$intline" '"method":"turn/interrupt"' && has "$intline" '"turnId":"t-1"' || exit 9
  emit "{\"id\":$(rid "$intline"),\"result\":{}}"
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"interrupted"}}}'
  cat >/dev/null
  ;;

*scenario:background-commands*)
  # A command still running after its turn is background work; an
  # interrupted turn's foreground command is killed without item/completed
  # (live, 0.159.3) and must not pin the runtime once its process is gone.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  # processId names Codex's own exec session, not an OS process: only
  # thread/backgroundTerminals/list can tell it still runs.
  emit '{"method":"item/started","params":{"threadId":"th-1","item":{"type":"commandExecution","id":"bg","command":"npm run dev","processId":"codex-pty-7","status":"inProgress"}}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"completed"}}}'
  read -r next || exit 1
  emit "{\"id\":$(rid "$next"),\"result\":{\"turn\":{\"id\":\"t-2\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-2"}}}'
  emit '{"method":"item/started","params":{"threadId":"th-1","item":{"type":"commandExecution","id":"fg","command":"sleep 60","processId":"999999","status":"inProgress"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m2","delta":"running"}}'
  read -r intline || exit 1
  has "$intline" '"method":"turn/interrupt"' || exit 9
  emit "{\"id\":$(rid "$intline"),\"result\":{}}"
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-2","status":"interrupted"}}}'
  while read -r last; do
    has "$last" '"method":"thread/backgroundTerminals/list"' || break
    has "$last" '"threadId":"th-1"' || exit 9
    emit "{\"id\":$(rid "$last"),\"result\":{\"data\":[{\"processId\":\"codex-pty-7\",\"itemId\":\"bg\",\"command\":\"npm run dev\",\"cwd\":\"/tmp\",\"osPid\":null}],\"nextCursor\":null}}"
  done
  has "$last" '"method":"turn/start"' || exit 9
  emit "{\"id\":$(rid "$last"),\"result\":{\"turn\":{\"id\":\"t-3\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-3"}}}'
  emit '{"method":"item/completed","params":{"threadId":"th-1","item":{"type":"commandExecution","id":"bg","status":"completed"}}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-3","status":"completed"}}}'
  cat >/dev/null
  ;;

*scenario:stop-beside-git*)
  # A `git` read let through, then a Stop: Codex tells no end of it, and
  # lists no command as running. An edit is asked for after, then another
  # once the read's end is told; each decision is said back.
  approval() { # $1 = its id, $2 = commandExecution or fileChange, $3 = its item, $4 = more params
    emit "{\"id\":$1,\"method\":\"item/$2/requestApproval\",\"params\":{\"threadId\":\"th-1\",\"turnId\":\"t-1\",\"itemId\":\"$3\"$4}}"
    read -r reply || exit 1
    has "$reply" "\"id\":$1" || exit 9
    decision=$(printf '%s' "$reply" | sed 's/.*"decision":"\([a-z]*\)".*/\1/')
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"threadId\":\"th-1\",\"itemId\":\"m1\",\"delta\":\"$decision \"}}"
  }
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  emit '{"method":"item/started","params":{"threadId":"th-1","item":{"type":"commandExecution","id":"g1","command":"git status","processId":"999999","status":"inProgress"}}}'
  approval 701 commandExecution g1 ",\"command\":\"/bin/bash -lc 'git status'\",\"cwd\":\"$PWD\""
  read -r intline || exit 1
  has "$intline" '"method":"turn/interrupt"' || exit 9
  emit "{\"id\":$(rid "$intline"),\"result\":{}}"
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"interrupted"}}}'
  read -r last || exit 1
  has "$last" '"method":"thread/backgroundTerminals/list"' || exit 9
  emit "{\"id\":$(rid "$last"),\"result\":{\"data\":[],\"nextCursor\":null}}"
  read -r last || exit 1
  has "$last" '"method":"turn/start"' || exit 9
  emit "{\"id\":$(rid "$last"),\"result\":{\"turn\":{\"id\":\"t-2\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-2"}}}'
  edit() { # $1 = its item
    emit "{\"method\":\"item/started\",\"params\":{\"threadId\":\"th-1\",\"item\":{\"type\":\"fileChange\",\"id\":\"$1\",\"changes\":[{\"path\":\"$PWD/a\",\"kind\":{\"type\":\"add\"}}],\"status\":\"inProgress\"}}}"
  }
  edit e1
  approval 702 fileChange e1 ''
  emit '{"method":"item/completed","params":{"threadId":"th-1","item":{"type":"commandExecution","id":"g1","command":"git status","status":"completed"}}}'
  edit e2
  approval 703 fileChange e2 ''
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-2","status":"completed"}}}'
  cat >/dev/null
  ;;

*scenario:background-terminate*)
  # A command outliving its turn streams output, and a host stop terminates
  # its exec session by processId; its item/completed follows the exit.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  emit '{"method":"item/started","params":{"threadId":"th-1","item":{"type":"commandExecution","id":"bg","command":"/usr/bin/zsh -lc '"'"'npm run dev'"'"'","processId":"codex-pty-7","status":"inProgress"}}}'
  emit '{"method":"item/commandExecution/outputDelta","params":{"threadId":"th-1","turnId":"t-1","itemId":"bg","delta":"\u001b[32mready\u001b[0m on :3000\r\n"}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"completed"}}}'
  read -r stop || exit 1
  has "$stop" '"method":"thread/backgroundTerminals/terminate"' || exit 9
  has "$stop" '"processId":"codex-pty-7"' || exit 9
  emit "{\"id\":$(rid "$stop"),\"result\":{\"terminated\":true}}"
  emit '{"method":"item/completed","params":{"threadId":"th-1","item":{"type":"commandExecution","id":"bg","status":"failed","exitCode":143}}}'
  cat >/dev/null
  ;;

*scenario:steer-race*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  read -r steerline || exit 1
  sid=$(rid "$steerline")
  has "$steerline" '"method":"turn/steer"' ||
    { emit "{\"id\":$sid,\"result\":{}}"; emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"expected turn/steer"}}}}'; exit 0; }
  # The turn completed under the steer: reject, then announce completion.
  emit "{\"id\":$sid,\"error\":{\"code\":-32602,\"message\":\"turn already completed\"}}"
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1"}}}'
  # The harness must fall back to a follow-up turn/start carrying the text.
  read -r followline || exit 1
  fid=$(rid "$followline")
  if has "$steerline" '"type":"skill"'; then
    has "$followline" '"type":"skill"' && has "$followline" '"path":"/repo/followup/SKILL.md"' ||
      { fail_turn "$fid" "native skill lost on steer fallback"; exit 0; }
  fi
  if has "$followline" '"method":"turn/start"' && has "$followline" 'redirect please'; then
    emit "{\"id\":$fid,\"result\":{\"turn\":{\"id\":\"t-2\"}}}"
    emit '{"method":"turn/started","params":{"turn":{"id":"t-2"}}}'
    emit '{"method":"item/agentMessage/delta","params":{"itemId":"m2","delta":"fallback"}}'
    emit '{"method":"turn/completed","params":{"turn":{"id":"t-2"}}}'
  else
    fail_turn "$fid" "expected fallback turn/start with steer text"
  fi
  ;;

*scenario:steer*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"m1","delta":"first"}}'
  read -r steerline || exit 1
  sid=$(rid "$steerline")
  if has "$steerline" '"method":"turn/steer"' &&
    has "$steerline" '"expectedTurnId":"t-1"' &&
    has "$steerline" 'redirect please'; then
    emit "{\"id\":$sid,\"result\":{}}"
    emit '{"method":"item/agentMessage/delta","params":{"itemId":"m1","delta":"steered"}}'
    emit '{"method":"turn/completed","params":{"turn":{"id":"t-1"}}}'
  else
    emit "{\"id\":$sid,\"error\":{\"code\":-32600,\"message\":\"bad steer\"}}"
    emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"steer verification failed"}}}}'
  fi
  ;;

*scenario:approve*)
  # Supervised: codex asks before anything it does not know to be safe, in
  # a read-only sandbox, and every approval round-trips as an input question.
  for want in '"approvalPolicy":"untrusted"' '"sandbox":"read-only"' '"approvalsReviewer":"user"'; do
    has "$thread_line" "$want" || { fail_turn "$tid" "supervised thread param missing: $want"; exit 0; }
  done
  for want in '"approvalPolicy":"untrusted"' '"sandboxPolicy":{"type":"readOnly"}' '"approvalsReviewer":"user"'; do
    has "$turnline" "$want" || { fail_turn "$tid" "supervised turn param missing: $want"; exit 0; }
  done
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"id":101,"method":"item/commandExecution/requestApproval","params":{"itemId":"c1","command":"rm -rf /tmp/x"}}'
  read -r a1 || exit 1
  { has "$a1" '"id":101' && has "$a1" '"decision":"accept"'; } ||
    { emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"command approval not accepted"}}}}'; exit 0; }
  emit '{"id":102,"method":"item/fileChange/requestApproval","params":{"itemId":"f1","changes":[{"path":"/tmp/a.rs","kind":"update"}]}}'
  read -r a2 || exit 1
  { has "$a2" '"id":102' && has "$a2" '"decision":"accept"'; } ||
    { emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"file approval not accepted"}}}}'; exit 0; }
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1"}}}'
  ;;

*scenario:plain-reads*)
  # What the file the test names holds, one a line: `command` or `edit` and
  # an approval's params as Codex 0.179.0 sends them, each decision said back
  # as reply text; or `note` and a notification.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  n=600
  while read -r kind params <&3; do
    case "$kind" in
    note) emit "$params"; continue ;;
    edit) method=item/fileChange/requestApproval ;;
    *) method=item/commandExecution/requestApproval ;;
    esac
    emit "{\"id\":$n,\"method\":\"$method\",\"params\":$params}"
    read -r reply || exit 1
    has "$reply" "\"id\":$n" || { emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"another reply"}}}}'; exit 0; }
    decision=$(printf '%s' "$reply" | sed 's/.*"decision":"\([a-z]*\)".*/\1/')
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"itemId\":\"m1\",\"delta\":\"$decision \"}}"
    n=$((n + 1))
  done 3<"$FAKE_CODEX_ASKS"
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1"}}}'
  ;;

*scenario:auto-edits*)
  # Auto-accept edits: the workspace is writable (network on). A file change
  # in the run's folder is accepted without asking; a command that does more than read and a
  # permission grant are asked (the test answers No).
  for want in '"approvalPolicy":"untrusted"' '"sandbox":"workspace-write"' '"approvalsReviewer":"user"'; do
    has "$thread_line" "$want" || { fail_turn "$tid" "auto-edits thread param missing: $want"; exit 0; }
  done
  for want in '"approvalPolicy":"untrusted"' '"type":"workspaceWrite"' '"networkAccess":true' '"approvalsReviewer":"user"'; do
    has "$turnline" "$want" || { fail_turn "$tid" "auto-edits turn param missing: $want"; exit 0; }
  done
  has "$turnline" 'collaborationMode' && { fail_turn "$tid" "collaborationMode without plan"; exit 0; }
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit "{\"method\":\"item/started\",\"params\":{\"item\":{\"type\":\"fileChange\",\"id\":\"f1\",\"changes\":[{\"path\":\"$PWD/a.rs\",\"kind\":{\"type\":\"update\",\"move_path\":null}}],\"status\":\"inProgress\"}}}"
  emit '{"id":401,"method":"item/fileChange/requestApproval","params":{"itemId":"f1"}}'
  read -r a1 || exit 1
  { has "$a1" '"id":401' && has "$a1" '"decision":"accept"'; } ||
    { emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"file change not accepted"}}}}'; exit 0; }
  emit '{"id":402,"method":"item/commandExecution/requestApproval","params":{"itemId":"c1","command":"git push"}}'
  read -r a2 || exit 1
  { has "$a2" '"id":402' && has "$a2" '"decision":"decline"'; } ||
    { emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"command not declined"}}}}'; exit 0; }
  emit '{"id":403,"method":"item/permissions/requestApproval","params":{"itemId":"p1","reason":"fetch","permissions":{"network":{"enabled":true}}}}'
  read -r a3 || exit 1
  { has "$a3" '"id":403' && has "$a3" '"permissions":{}'; } ||
    { emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"permissions not refused"}}}}'; exit 0; }
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1"}}}'
  ;;

*scenario:plan*)
  # Plan mode rides turn/start as the `plan` collaboration mode, repeating
  # the turn's model and effort; the proposed plan arrives as a `plan` item.
  # Leaving plan (and going supervised) is the next turn's explicit
  # `default`, and a later plain turn still names it.
  for want in '"collaborationMode":{' '"mode":"plan"' '"model":"gpt-5.6-sol"' '"reasoning_effort":"ultra"' \
    '"developer_instructions":null' '"approvalPolicy":"never"'; do
    has "$turnline" "$want" || { fail_turn "$tid" "plan turn param missing: $want"; exit 0; }
  done
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"m1","delta":"Here is the plan."}}'
  emit '{"method":"item/completed","params":{"item":{"id":"m1","type":"agentMessage","text":"Here is the plan."}}}'
  emit '{"method":"item/plan/delta","params":{"itemId":"p1","delta":"# Plan"}}'
  emit '{"method":"item/completed","params":{"item":{"id":"p1","type":"plan","text":"# Plan\n\n1. Read\n2. Change\n"}}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"completed"}}}'
  n=2
  for want in 'build it|"mode":"default"|"approvalPolicy":"untrusted"' \
    'plain|"mode":"default"|"approvalPolicy":"untrusted"'; do
    read -r next || exit 1
    text=${want%%|*}; rest=${want#*|}; mode=${rest%%|*}; policy=${rest#*|}
    { has "$next" '"method":"turn/start"' && has "$next" "\"text\":\"$text\"" \
      && has "$next" '"collaborationMode":{' && has "$next" "$mode" && has "$next" "$policy" \
      && has "$next" '"sandboxPolicy":{"type":"readOnly"}' && ! has "$next" '"mode":"plan"'; } \
      || { fail_turn "$(rid "$next")" "turn $n: wanted $text with $mode $policy"; exit 0; }
    emit "{\"id\":$(rid "$next"),\"result\":{\"turn\":{\"id\":\"t-$n\"}}}"
    emit "{\"method\":\"turn/started\",\"params\":{\"turn\":{\"id\":\"t-$n\"}}}"
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"itemId\":\"m$n\",\"delta\":\"$text\"}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    n=$((n + 1))
  done
  cat >/dev/null
  ;;

*scenario:leave-plan*)
  # A resumed thread still in plan mode, on a run that is not: the turn
  # names `default`, with the model and effort the thread reported.
  for want in '"collaborationMode":{' '"mode":"default"' '"model":"gpt-resumed"' '"reasoning_effort":"medium"'; do
    has "$turnline" "$want" || { fail_turn "$tid" "leave-plan turn param missing: $want"; exit 0; }
  done
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"completed"}}}'
  ;;

*scenario:decline*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"id":201,"method":"item/commandExecution/requestApproval","params":{"itemId":"c1","command":"rm -rf /"}}'
  read -r a1 || exit 1
  { has "$a1" '"id":201' && has "$a1" '"decision":"decline"'; } ||
    { emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"expected decline"}}}}'; exit 0; }
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1"}}}'
  ;;

*scenario:interrupt*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"m1","delta":"working"}}'
  read -r intline || exit 1
  iid=$(rid "$intline")
  if has "$intline" '"method":"turn/interrupt"' && has "$intline" '"turnId":"t-1"'; then
    emit "{\"id\":$iid,\"result\":{}}"
    emit '{"method":"turn/aborted","params":{"turn":{"id":"t-1"}}}'
  else
    emit "{\"id\":$iid,\"result\":{}}"
    emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"expected turn/interrupt"}}}}'
  fi
  ;;

*scenario:stop-in-place*)
  # A turn stop: turn/interrupt ends the turn, the app-server stays up, and
  # the next prompt is a turn/start on the same thread.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"m1","delta":"working"}}'
  read -r intline || exit 1
  iid=$(rid "$intline")
  has "$intline" '"method":"turn/interrupt"' && has "$intline" '"turnId":"t-1"' || exit 8
  emit "{\"id\":$iid,\"result\":{}}"
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"interrupted"}}}'
  read -r nextline || exit 1
  has "$nextline" '"method":"turn/start"' && has "$nextline" '"threadId":"th-1"' || exit 9
  emit "{\"id\":$(rid "$nextline"),\"result\":{\"turn\":{\"id\":\"t-2\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-2"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"m2","delta":"resumed"}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-2","status":"completed"}}}'
  cat >/dev/null
  ;;

*scenario:reconfigure*)
  # Model changes sent mid-turn (A -> B -> A, then a plain follow-up): none
  # may ride turn/steer, which carries no model. Each starts its own turn
  # with the configuration it was sent with.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"m1","delta":"working"}}'
  sleep 0.5
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"completed"}}}'
  n=2
  for want in 'to-b|"model":"model-b"|"effort":"low"' \
    'back-to-a|"model":"gpt-5.6-sol"|"effort":"ultra"' \
    'plain|"model":"gpt-5.6-sol"|"effort":"ultra"'; do
    read -r next || exit 1
    text=${want%%|*}; rest=${want#*|}; model=${rest%%|*}; effort=${rest#*|}
    { has "$next" '"method":"turn/start"' && has "$next" "\"text\":\"$text\"" \
      && has "$next" "$model" && has "$next" "$effort"; } \
      || { fail_turn "$(rid "$next")" "turn $n: wanted $text with $model $effort"; exit 0; }
    emit "{\"id\":$(rid "$next"),\"result\":{\"turn\":{\"id\":\"t-$n\"}}}"
    emit "{\"method\":\"turn/started\",\"params\":{\"turn\":{\"id\":\"t-$n\"}}}"
    emit "{\"method\":\"item/agentMessage/delta\",\"params\":{\"itemId\":\"m$n\",\"delta\":\"$text\"}}"
    emit "{\"method\":\"turn/completed\",\"params\":{\"turn\":{\"id\":\"t-$n\",\"status\":\"completed\"}}}"
    n=$((n + 1))
  done
  cat >/dev/null
  ;;

*scenario:wedge*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"m1","delta":"working"}}'
  # Ignore turn/interrupt entirely — forces the SIGTERM escalation path.
  exec sleep 30
  ;;

*scenario:retry-errors*)
  # Live shapes (0.164.0 schema): retries announce themselves as `error`
  # with willRetry; the final error repeats as turn.error.
  resets=$(( $(date +%s) + 2 * 3600 + 600 ))
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  emit "{\"method\":\"account/rateLimits/updated\",\"params\":{\"rateLimits\":{\"primary\":{\"usedPercent\":100,\"windowDurationMins\":300,\"resetsAt\":$resets},\"secondary\":null}}}"
  emit '{"method":"error","params":{"threadId":"th-1","turnId":"t-1","willRetry":true,"error":{"message":"Reconnecting... 1/5 (rate limit)","codexErrorInfo":{"responseStreamDisconnected":{"httpStatusCode":429}}}}}'
  emit '{"method":"error","params":{"threadId":"th-1","turnId":"t-1","willRetry":true,"error":{"message":"Reconnecting... 2/5 (rate limit)","codexErrorInfo":{"responseStreamDisconnected":{"httpStatusCode":429}}}}}'
  emit '{"method":"error","params":{"threadId":"th-1","turnId":"t-1","willRetry":false,"error":{"message":"You have hit your usage limit.","codexErrorInfo":"usageLimitExceeded"}}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"failed","error":{"message":"You have hit your usage limit.","codexErrorInfo":"usageLimitExceeded"}}}}'
  ;;

*scenario:crash-after-error*)
  # A final error, then the app-server dies before the turn's end.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  emit '{"method":"error","params":{"threadId":"th-1","turnId":"t-1","willRetry":false,"error":{"message":"unexpected status 401 Unauthorized: Incorrect API key provided","codexErrorInfo":{"httpConnectionFailed":{"httpStatusCode":401}}}}}'
  echo 'thread main panicked at session.rs: lost the model client' >&2
  exit 3
  ;;

*scenario:foreign-interrupt*)
  # Interrupted by another client of the thread, not by us.
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"threadId":"th-1","itemId":"m1","delta":"half an ans"}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"interrupted"}}}'
  ;;

*scenario:server-requests*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"th-1","turn":{"id":"t-1"}}}'
  emit '{"id":301,"method":"item/permissions/requestApproval","params":{"threadId":"th-1","turnId":"t-1","itemId":"p1","cwd":"/tmp","startedAtMs":1,"reason":"fetch deps","permissions":{"network":{"enabled":true}}}}'
  read -r r1 || exit 1
  { has "$r1" '"id":301' && has "$r1" '"permissions":{"network":{"enabled":true}}' && has "$r1" '"scope":"turn"'; } ||
    { emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"failed","error":{"message":"permissions not granted"}}}}'; exit 0; }
  emit '{"id":302,"method":"mcpServer/elicitation/request","params":{"threadId":"th-1","serverName":"auth","mode":"url","message":"Sign in","url":"https://example.invalid","elicitationId":"e1"}}'
  read -r r2 || exit 1
  { has "$r2" '"id":302' && has "$r2" '"action":"decline"' && ! has "$r2" '"error"'; } ||
    { emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"failed","error":{"message":"url elicitation not declined"}}}}'; exit 0; }
  emit '{"id":303,"method":"mcpServer/elicitation/request","params":{"threadId":"th-1","serverName":"deploy","mode":"form","message":"Ship it?","requestedSchema":{"type":"object","required":["confirm"],"properties":{"confirm":{"type":"boolean","title":"Confirm"}}}}}'
  read -r r3 || exit 1
  { has "$r3" '"id":303' && has "$r3" '"action":"accept"' && has "$r3" '"confirm":true'; } ||
    { emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"failed","error":{"message":"form elicitation not answered"}}}}'; exit 0; }
  emit '{"id":304,"method":"brand/newRequest","params":{}}'
  read -r r4 || exit 1
  { has "$r4" '"id":304' && has "$r4" '"code":-32601'; } ||
    { emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"failed","error":{"message":"unknown request not refused"}}}}'; exit 0; }
  emit '{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t-1","status":"completed"}}}'
  ;;

*scenario:fail*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"turn/failed","params":{"turn":{"id":"t-1","error":{"message":"boom"}}}}'
  ;;

*scenario:resumed-child*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-2\"}}}"
  emit '{"method":"turn/started","params":{"threadId":"child-alpha","turn":{"id":"alpha-resumed"}}}'
  emit '{"method":"item/completed","params":{"threadId":"th-resumed","item":{"type":"subAgentActivity","id":"resumed-interaction","kind":"interacted","agentThreadId":"child-alpha","agentPath":"/root/alpha"}}}'
  emit '{"method":"item/completed","params":{"threadId":"child-alpha","item":{"type":"agentMessage","id":"resumed-answer","text":"resumed alpha"}}}'
  emit '{"method":"turn/completed","params":{"threadId":"child-alpha","turn":{"id":"alpha-resumed","status":"completed"}}}'
  emit '{"method":"turn/completed","params":{"threadId":"th-resumed","turn":{"id":"t-2","status":"completed"}}}'
  ;;

*scenario:writer-hold*)
  # Holds its thread until it has exited: told to stop (SIGTERM, the
  # harness's teardown), it takes a second to let go of the thread, then
  # exits. `wait` returns at once on the trapped signal, as `read` may not.
  trap 'sleep 1; rm -f "$FAKE_CODEX_WRITER"; exit 0' TERM
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"item/agentMessage/delta","params":{"itemId":"m1","delta":"held"}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"completed"}}}'
  sleep 30 &
  wait $!
  rm -f "$FAKE_CODEX_WRITER"
  exit 0
  ;;

*scenario:effort-clamped*)
  # Persistent asked of gpt-5.5, whose catalog lists up to xhigh: the
  # harness sends xhigh, never a level Codex would swap for its default.
  for want in '"method":"turn/start"' '"model":"gpt-5.5"' '"effort":"xhigh"'; do
    has "$turnline" "$want" || { fail_turn "$tid" "turn param missing: $want"; exit 0; }
  done
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1","status":"completed"}}}'
  ;;

*scenario:resumed*)
  emit "{\"id\":$tid,\"result\":{\"turn\":{\"id\":\"t-1\"}}}"
  emit '{"method":"turn/started","params":{"turn":{"id":"t-1"}}}'
  emit '{"method":"turn/completed","params":{"turn":{"id":"t-1"}}}'
  ;;

*)
  fail_turn "$tid" "unknown scenario"
  ;;
esac
