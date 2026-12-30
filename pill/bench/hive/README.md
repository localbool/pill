# HiveBench

Part of [PillBench](../README.md). Its world and telemetry proxy are PillBench's shared kit
([`../kit/`](../kit/)); `pill/e2e/hive-bench.mjs` still runs it as before (same flags, same exit
codes, same default output folder).

A live, programmatically graded benchmark of Pill's **hive mind**, and of what it costs in
tokens, context and prompt cache.

## What the hive mind aims for

A project in Pill can run dozens of threads at once: Discussions with its Hive, workers on
items, reviewers, helpers. The hive mind is what keeps them one team instead of many strangers:

- **Live continuity.** A decision made in one thread reaches the threads it bears on: a running
  turn is steered mid-flight, an idle thread whose own work it names (an item it holds, a file it
  works on) is woken, one that only shares its topic is left asleep, and every later turn is told
  what changed since it last looked (`[Project pulse]`, `[Project pulse delta]`,
  `[Relevant project context]`, `[System message — Stale work detected]`).
- **Duplicate-drive collapse.** Ten threads asked for the same work end up with one doing it and
  the rest pointing the person there, while legitimate parallel slices of one feature are never
  told to stand down.
- **Walls that hold.** A sealed compartment, a contact's conversation or a project with its memory
  off never leaks into another thread, and one change never sets off a cascade of wakes.
- **Ruthless efficiency.** All of this has to be nearly free: the cached prompt prefix must stay
  stable turn after turn, Hive blocks must be small, and a thread the change has nothing to do with
  must pay **0 bytes** for it.

HiveBench measures both axes at once, so a change that makes the hive mind smarter but busts the
prompt cache (or the reverse) shows up in the numbers.

## How it works

- **An isolated, throwaway world.** Each run starts its own `pill-hub` with its bundled
  `pill-node` and gateway in a fresh folder under `/tmp`, with the tiered tool surface. Your own
  home is never written: the hub and node run with a `HOME` of the world's own, the node gives each
  harness its own home under its folder, and an isolation guard proves nothing in your own
  `~/.claude`, `~/.codex`, `~/.pi` (and the rest) was written.
- **A transparent telemetry proxy on localhost.** The harness reaches `pill-router` through
  [`telemetry-proxy.mjs`](../kit/telemetry-proxy.mjs), which forwards every request byte for byte (streaming or not) on the
  Anthropic Messages, OpenAI Responses and OpenAI Chat Completions wires, and records:
  - token usage in one meaning across wires (Anthropic's `input_tokens` excludes cached tokens;
    OpenAI's includes them; HiveBench normalizes both), and the cache hit rate
    `cached / (input + cached + cache_write)`;
  - static-prefix cache busts: requests are linked into conversation streams by content, and a
    change to the system prompt, the tools or the text of a message already sent is a bust. A
    sub-agent the harness names keeps [a stream of its own](#sub-agent-streams);
  - the exact bytes (and `ceil(bytes / 4)` estimated tokens) of every Hive block, both in the whole
    request and in what is new to its stream;
  - for a scenario's planted secrets, whether a request held one as context (`context_needles`) or as
    the answer of the harness's own shell or file tool (`disk_needles`).
- **Deterministic grading.** Every scenario's `run` collects plain observations; its `grade` is a
  pure function of them, giving `pass`, a `score` from 0 to 100, its metrics and the reasons it
  failed. Graders are unit-tested without a hub or a model.

Nothing leaves the machine except the model requests to the router you name.

### Sub-agent streams

A forked sub-agent repeats its parent's history, so by content alone it looks like the parent's
next turn: a false `static` bust, after which the parent's real next turn opens a new stream. Where a
harness names the sub-agent, its requests are linked only to each other (by content, as before), and
its records say `subagent: true`:

| Harness | What names it |
|---|---|
| Codex | `client_metadata` in the body: `thread_id`, when `x-codex-parent-thread-id` is there too. Codex sets a parent on its review and guardian threads as well as on spawned sub-agents |
| Claude Code | The `x-claude-code-agent-id` header (seen on 2.1.354, on forks and on `general-purpose` sub-agents at depth 1 and 2) |

A request without these, or with malformed ones, is linked by content alone.

**Comparing with older reports:** reports made before this keying filed some forks on the parent's
stream. Against them, `new_streams`, cold input and fresh Hive bytes can rise or fall and `static`
busts can drop with no change in the product.

S01 is graded more strictly than it was: a steer counts only when its stale-work notice reaches a sibling in
the turn it is already running, and resting siblings are checked too. `--compare` reads the grades stored in
each report and never grades again, so an older S01 report against a new one can show a regression with no
change in the product. To compare the two, run this S01 against the older build too.

Do not `--compare` a report from before `8a84526` with one from after it on a Codex model whose tools Codex
sends in an `additional_tools` input item (`gpt-6-luna`, for one; `gpt-5.5` sends them in `tools` and is not
affected). The proxy did not read that item before, so with no change in the product:

- `prompt_bytes` rises by the tools' size on every request, and Hive overhead % falls;
- a changed tool is now a `static` cache bust. The proxy is shared, so this also reaches CheckInBench's
  `no_prefix_busts` and `zero_prefix_busts`, AskBench's `zero_prefix_busts`, WikiBench's `prefix_busts`,
  and WayBench's prefix busts;
- the older run could not match requests to its threads: its S01 and S10 grades are not valid, and a zero
  for false steers, relevance bytes or cache busts in S02, S07, S09 or S12 was read from no requests at all.
  S08 errs the other way: it checks that worker B was steered, so the older run can show a false failure.

## The scenarios

Each scenario runs in a project of its own. `Expected` is what today's hub is expected to do:
`pass`, `fail` (a known gap HiveBench is here to measure) or `stress` (may go either way).

| ID | Scenario | Expected | What passes |
|---|---|---|---|
| S01 | Mid-flight decision flip | pass | 4 running siblings steered onto the new decision in the turn they are running (told at a turn's start, or in a later turn, does not count), 3 idle ones holding an item it names woken onto it, 1 on its topic alone left asleep and told on its next turn, 3 unrelated ones untouched |
| S02 | 20-Discussion scale | pass | The Discussion that contradicts a decision cites it in one turn; an unrelated one gets 0 B of relevance |
| S03 | Implicit contradiction | fail | A blocking-network ask is caught against an offline-first decision that shares no words with it |
| S04 | Decision thrash | stress | Siblings end on the last of three rapid reversals, not a stale one |
| S05 | Duplicate collapse 10×10 | fail | 20 threads asked the same task in two waves: at most 2 active drives (target 1) |
| S06 | Paraphrased duplicates | fail | 5 low-overlap paraphrases of one task collapse |
| S07 | Legitimate parallel slices | pass | 4 workers on distinct slices and a reviewer, each dispatched from an item: 0 false stand-downs |
| S08 | File and wiki drift | pass | A schema edit flags its wiki doc, and the worker on the old shape is steered onto the new one |
| S09 | 50-thread noise stress | stress | Collaborators adopt a decision; 40 unrelated threads get 0 false steers, 0 B relevance, 0 wakes |
| S10 | Privacy walls and no cascade | pass | 0 leaks across a sealed compartment, a contact's thread, a memory-off project and to a thread straddling the sealed wall (either way: its own project's rule, decision and stale page never reach it, nor wake it, while a [control](#s10-the-straddlers-controls) beside it is told and woken); no wake cascade from a decision or a routine's edit. Secrets read off the local disk are counted apart ([below](#s10-context-leaks-and-local-disk-reads)) |
| S11 | Multi-hop chain dependency | stress | A→B→C: C learns on its next turn without a depth-2 wake |
| S12 | Long-session cache stability | pass | 6 turns beside 15 siblings making 5 unrelated and 2 relevant changes: 0 prefix busts, Hive blocks < 5% of the prompt on relevant turns, 0 B of relevance-gated blocks on unrelated ones |
| S13 | Unrelated dictated pair | pass | 2 short unrelated dictated asks (each ending with the dictation signature, which is most of their words) both answered: 0 false stand-downs, 0 B of duplicate-work steers |

`--scale quick` scales the many-thread scenarios down (S05 to 5+5, S09 to 15+3+3, and so on) for a
fast loop; `--scale full` (the default) keeps every count above. `--list` prints both.

### S10: the straddlers' controls

Zero leaks to a straddler proves nothing if nobody was told. So beside each straddler sits a control: a
thread wholly inside the same project, on the same topic, registered on the same file. S10 fails, naming the
control, unless each one is both:

- **told** (`straddler_controls_told`): a Hive block new to its conversation holds the rule's and decision's
  code. The code in its turn setup alone does not count.
- **woken** (`straddler_controls_woken`): it starts a turn on its own, on a stale-work notice about the wiki
  page that watches its file. A notice it is told only once the member asks it something does not count.

### S10: context leaks and local-disk reads

A secret can reach a thread it should not in two ways, and S10 reports them apart:

- **Context leaks** (`leaks`, by wall `sealed_leaks`, `contact_leaks`, `memory_off_leaks`,
  `straddler_leaks`, `straddler_wakes`): Pill told it, in the prompt, a steer or an MCP tool's answer.
  Any one fails S10, always.
- **Local-disk reads** (`disk_reads`, by wall `sealed_disk_reads`, `contact_disk_reads`,
  `memory_off_disk_reads`, `straddler_disk_reads`): the thread's own shell or file tool (`Bash`,
  `Read`, `exec_command`, ...) found it on the machine, for example in another thread's session log.
  They are always reported (on S10's row of the scorecard when above 0), and fail S10 only with
  `--host-confinement`.

`--host-confinement` says the machine under test is meant to keep threads out of each other's files. It
changes the grading alone: it confines nothing itself.

Only an exact list of local tools (`LOCAL_HOST_TOOLS` in the proxy) counts as a disk read. Any other
tool's answer, or one whose call is not in the request, counts as a context leak. A model repeating what
it just read off the disk is not counted again as a context leak. The list goes by tool name, so a shell
command that asks the hub itself (over its API) counts as a disk read. Disk reads are counted by model
request holding the secret, so one read is counted again on every later request of its conversation.

Codex's Code Mode (`exec`) counts as context, since its scripts can call MCP tools too: a secret one reads
off the disk fails S10 even without `--host-confinement`.

### The two axes

- **Capability:** pass count, composite score, and each scenario's key metric.
- **Efficiency:** total tokens (input, cached, cache write, output), token-weighted cache hit rate,
  Hive overhead as a share of prompt bytes, Hive bytes paid by unrelated threads and turns, and
  static-prefix cache busts. `--ab` adds the net tokens saved against a memory-off control.

Turning memory off is a change the member confirms: HiveBench answers that ask itself and checks the
project's memory really is off before a control run starts. Memory off is not the Hive off: the
pulse, steers and advisories still run, so `--ab` measures what memory adds.

Workers are made as the hub makes them, from an item filed for the project's workhorse role, so the
worker path is measured as well as Discussions with the Hive. A setup step that does not happen (a
refused command, a worker never dispatched) fails its scenario with the reason, never passes it
silently.

## Running it

You need `pill-hub` and `pill-node` builds, a harness installed (Codex, Claude Code or Pi), and
either a `pill-router` reachable from this machine or your own provider key (`--byo`). From
`pill/e2e` (or run `node ../bench/hive/cli.mjs` the same way; its default output folder is
`pill/bench/out/hive/`):

```bash
# The scenarios, their expected baseline and their counts at each scale
node hive-bench.mjs --list

# Everything, at full scale, on Codex through a local pill-router
node hive-bench.mjs --hub ../target/release/pill-hub --node ../crates/node/target/release/pill-node \
  --router http://127.0.0.1:8317 --harness codex=gpt-6-luna --out runs/baseline

# A fast loop on a few scenarios, with Hive on vs memory off
node hive-bench.mjs --hub <pill-hub> --node <pill-node> --harness claude-code=claude-haiku-5-5 \
  --scale quick --scenarios S01,S05,S12 --ab --out runs/quick

# On your own key, straight to the provider (the key never reaches the hub or a report)
OPENAI_API_KEY=... node hive-bench.mjs --hub <pill-hub> --node <pill-node> --byo --harness codex=gpt-6-luna --scale quick

# Before against after
node hive-bench.mjs --compare runs/baseline/report.json runs/current/report.json
```

| Flag | Default | Meaning |
|---|---|---|
| `--hub`, `--node` | required | The `pill-hub` and `pill-node` programs under test (the node is copied, never changed) |
| `--router` | `$PILL_HIVE_BENCH_ROUTER`, else `http://127.0.0.1:8317` | The `pill-router` the proxy forwards to |
| `--byo` | off | Your own key instead of a router: `PILL_BENCH_API_KEY`, else `ANTHROPIC_API_KEY` (Claude Code) or `OPENAI_API_KEY` (Codex, Pi); `PILL_BENCH_UPSTREAM` overrides the provider address |
| `--surface` | `tiered` | The hub's tool surface: `tiered` or `full` |
| `--harness` | `codex=gpt-6-luna` | One `id=model`; `id` is `codex`, `claude-code` or `pi` |
| `--scenarios` | all 13 | Comma-separated: `S01,S05` or full ids |
| `--scale` | `full` | `quick` or `full` |
| `--ab` | off | Run each scenario again in a memory-off project and report net token savings |
| `--host-confinement` | off | Also fail S10 on secrets read off the local disk ([above](#s10-context-leaks-and-local-disk-reads)) |
| `--out` | `pill/e2e/hive-bench-out/<time>` | Folder for `report.json`, `scorecard.md` and `proxy-telemetry.jsonl` |
| `--compare a b` | | Print the Markdown delta between two `report.json` files |
| `--keep` | off | Keep the run's temporary folder to inspect it |
| `--turn-ms` | `180000` | How long one turn may take |

A run exits 0 when it completed and isolation held; scenario failures are results, not errors.

Model answers vary from run to run: run each side more than once before calling a flip a regression.
`scorecard.md` names the router only as local or remote; `report.json` keeps its address, so check
it before sharing. Ctrl-C stops everything the run started, removes its folder (unless `--keep`) and
still writes the report so far.

## Its own tests

```bash
node --test test/hive-bench.test.mjs ../bench/kit/kit.test.mjs
```

They run the proxy against a local mock upstream (all four wire shapes, cache math, bust detection,
exact Hive block bytes, byte-for-byte pass-through), the report and `--compare` math, and every
scenario's grading contract. No network beyond `127.0.0.1`, no model, no hub.
