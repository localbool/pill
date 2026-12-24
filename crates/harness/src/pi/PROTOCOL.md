Pi RPC compatibility contract

The native driver targets Pi >= 0.85.1. Requests and events are JSONL, never
JSON-RPC. Responses and lifecycle events must retain stdout order.

`prompt` success acknowledges preflight. Normal runs finish at `agent_settled`,
not `agent_end`; a final error message determines the terminal status after
retries. Extension commands and input handlers may acknowledge without a run.

Legacy ACK barrier (verified against installed 0.85.1 and inspected 0.87.1):
after prompt acceptance request `get_state`. In these versions AgentSession's
`isStreaming` is `_isAgentRunActive`, covering retries/post-run continuations.
The synchronous path sets it immediately after the preflight callback, before
another stdin command can execute. A false isStreaming AND false isCompacting
at this ordered barrier closes a handled prompt (or a run already settled).
This is NOT polling for idle or a quiet timeout; the one re-poll is an idle
barrier reporting pendingMessageCount > 0 (input Pi left queued, with no
settle event coming), bounded before the turn settles as it stands. Process
all preceding events before the response, and scope barriers to the submitted
execution. A future `data.disposition` is additive; the state barrier also
catches extension-started work, which can accompany a handled disposition.

State queries a turn's end waits on (`get_state`, `get_entries`) are bounded,
but not by a quiet timeout on the run: Pi's stdout is one ordered stream, so an
answer can sit behind a burst of streaming frames. Frames are read before any
deadline (`biased`; steers first of all), every frame Pi sends restarts the 15 s
silence bound, and a 90 s hard cap restarted only by an answer ends a Pi that
keeps talking but never answers (past it, at most 4096 more ready frames are
read). The error names the bound that ran out.

Harness-issued `compact` (overflow backstop): when a turn's final provider error
reads as a context overflow Pi did not recognize, so Pi neither compacted
(`compaction_start`/`auto_compaction_start`) since the last productive step nor
retried, and the turn was opened by our input with automatic compaction on (not
a bare run), the driver sends a `compact` (bounded at 10 minutes) and then a
fixed continue nudge with no attachments: one compact and one nudge per
backstop, up to 3 backstops per turn. A productive step is an assistant
`message_end` whose `stopReason` is `stop` or `toolUse`, reported once any
compaction has ended (`error`, `aborted`, `length`, a missing or unknown reason
are not progress). Pi's own compaction rules the backstop out only until such a
step: a long turn that compacted at its threshold mid-turn and later outgrows
the compacted context again still gets the backstop. Pi keeps the turn's input
in its history (only the failed assistant message is left out of later
requests), and its own overflow recovery continues with no new input; RPC has
no `continue`, so the nudge is the closest equivalent. Never twice in a row: an
overflow on the retry itself (or straight after any compaction, with no
productive step between) is surfaced, and once a turn has run 3 backstops the
next overflow is surfaced too; an interrupt during the compaction sends nothing
more. Rate-limit, throttling and unavailability wordings are not overflows (as
pi-ai's `NON_OVERFLOW_PATTERNS`). A retry that overflows again keeps the first
error in its message; any other retry failure is reported as it is, so the hub
can still hold and re-run it.
`auto_compaction_end` (older Pi's name) re-checks state like `compaction_end`.

Independent work started later by an extension is a new run (`agent_start`).
Discovery/startup timeouts diagnose startup only; no active model run is timed
out for lack of output. Interruption clears queues before aborting.

Steering uses `prompt` with `streamingBehavior: "steer"`. `set_steering_mode`
persists globally, so Pi's native `all` mode is selected only while neither
global nor project settings configure a mode.
Preflight/state barriers remain serialized, but consumption does not gate the
next submission after `queue_update` confirms an appended steering entry.
Keep one FIFO delivery record per original input, including duplicate text.
`message_start` for each consumed user input emits its own `Steered`; neither
the prompt ACK nor `queue_update` is a consumption receipt. Extension commands
wait for earlier deliveries, and unqueued/handled inputs block pipelining until
consumed or settled. An idle barrier must not confirm queued inputs that never
produced their consumption events.

Sources inspected: Pi dist/core/agent-session.js and dist/modes/rpc/rpc-mode.js
0.85.1, and upstream commit f07218c4d4bbc12bef056a7058c3dd49dfe41abe.

Session identity is refreshed from every accepted state barrier, including
extension-driven new/switch/fork operations. Pi defers file creation until an
assistant message. Only a host-owned empty-session record, checked with
get_entries (model/thinking changes only) and a second idle get_state, permits
recreation using --session-id in the same cwd. Any submitted input revokes that
proof before the write to stdin. Missing history/custom entries never authorize
recreating the same UUID; an unrestorable session starts a new one with a
visible "without the conversation so far" notice, like the other harnesses.
