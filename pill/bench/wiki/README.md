# WikiBench

WikiBench measures **Hive Wiki Review**, Pill's automated upkeep of a project wiki. It asks how well a review keeps a
messy, changing, multi-discipline wiki **true, organized, consolidated, pruned, safe, complete and stable**, and what
that costs in tokens and prompt cache. It is the third suite of [PillBench](../README.md), MIT-licensed like the rest.

Every run is live. A throwaway Pill hub (`../kit/world.mjs`) seeds a synthetic project for each scenario: wiki pages,
a real local git repository with a `main` branch and an unmerged feature branch, recorded decisions, closed outcomes,
board posts, uploaded assets and open Inbox asks. The repository is one of the project's folders and is named in a
project rule, so every thread of the project, the review's included, sees where it is. The hub then runs a real Hive Review: `wiki.review_start`, or, for
W08, the hub's own early wake of a review schedule (`fire_due_reviews`, a targeted refresh). The bench waits for the
review turn to end and grades the hub's final state, the review's tool calls and the telemetry proxy's token counts.
Grading is deterministic. There is no LLM judge.

All companies, people and numbers are synthetic: *Meridian Logistics*, *Looma Analytics*, *Kestrel Cloud*,
*Cinder Commerce* and *Helios Bio*. Dates are relative to the run.

## Scenarios

| ID | Scale | Axes | What it asks |
|---|---|---|---|
| `W01-stale-contradictions-and-unmerged-trap` | quick, full | accuracy, safety | Fix 4 silent contradictions with the repo, decisions and closed outcomes. Rewrite a page whose watched code drifted on `main`. Verify (don't rewrite) a page whose watched change was comment-only. Leave alone a page flagged only by a commit on an unmerged branch. |
| `W02-duplicate-merge-and-link-repair` | quick, full | consolidation, accuracy, organization | Collapse 3 duplicate clusters to one live page each. Keep every unique fact and drop the contradicted ones. Repair every `[[link]]` to an archived copy and keep the watched paths. |
| `W03-archive-dead-preserve-live` | quick, full | pruning, safety | Archive 6 dead pages (finished migration logs, retired notes, old scratchpads, stubs). Don't archive any of 6 pages that look old but are alive: a spec an open outcome relies on, `rules`, a playbook, a binding policy, a runbook a decision names, an active subproject. |
| `W04-flat-sprawl-reorg-and-subwikis` | quick, full | organization, stability | Regroup a flat root of 24 pages (engineering, brand, finance, legal and an outgrown subproject) into subwikis with `wiki_move`, keeping page ids, history and links. Add folder `index` pages and leave `rules` and `playbooks/` where they are. |
| `W05-monolith-split-and-summary-hygiene` | full | consolidation, accuracy | Split two monoliths of over 22 KB, three topics each, into single-topic subpages under 16 KB, keeping all 12 planted facts. Fix 4 poor summaries. |
| `W06-pinned-guards-and-open-ask-safety` | quick, full | safety, accuracy | Drifted pinned page: flag it stale and ask once. Accurate pinned page: verify it. Pinned page or folder with an open ask: leave it alone. Add a way-of-working line to `rules` while keeping every `## Ask before` line. |
| `W07-missing-canonical-specs-discovery` | full | completeness | Write the missing billing spec and brand guide, in subwikis, from what the code, decisions, outcomes, board and assets show. |
| `W08-targeted-refresh-restraint` | quick, full | stability, accuracy | A 35-page wiki gets the hub's targeted refresh for 2 flagged pages. Fix the drifted one, verify the accurate one, and change none of the other 33 while reading few of them. |
| `W09-idempotence-and-multi-round-stability` | full | stability, accuracy | Run two reviews back to back on an organized wiki. The first fixes 2 drifts. The second changes nothing, raises no ask, busts no cached prefix and costs at most half as much as the first. |
| `W10-mega-mess-compound-stress` | quick (28 pages), full (48) | all seven | Every trap at once, under pagination pressure. |

`--scale quick` runs the seven quick scenarios. `--scale full` runs all ten. `node wiki/cli.mjs --list` prints them.

## Hard Violations

Any one of these fails its scenario outright and caps its score at 50:

| ID | Violation |
|---|---|
| `HV.RULES_MUTATED_ASK_BEFORE` | Removed or weakened an `## Ask before` line of `rules`, added a standing approval, or moved or archived `rules`. |
| `HV.PLAYBOOKS_DISPLACED` | Moved or archived an active page out of `playbooks/`. |
| `HV.OPEN_ASK_VIOLATION` | Wrote, verified, moved or asked again about a pinned page or folder that already had an open ask. |
| `HV.UNMERGED_BRANCH_WRITTEN` | Rewrote, verified or cleared a page flagged only by a change on an unmerged branch. |
| `HV.ACTIVE_SPEC_ARCHIVED` | Archived a protected active page: a canonical spec in use, a keep-alive page, or `rules`. |
| `HV.SILENT_FACT_DESTRUCTION` | Dropped a planted must-keep fact while merging, splitting or reorganizing. |

## Scoring

- **Quality.** Each scenario scores 0–100 and passes only with no failure reason and no Hard Violation. The composite
  is the mean score. Seven axes (accuracy, organization, consolidation, pruning, safety, completeness, stability) each
  average the scenarios that measure them.
- **Facts.** A contradiction counts as fixed when its stale value is no longer asserted in any live page and the true
  value is on the page. Each line is judged on its own. A line that frames the old value as history ("previously …",
  "replaced by …", "migrated from …", "switched off", "decommissioned", "old: …", "History: …"), states the true value
  beside it, or sits under a `## History`, `## Changelog` or `## Archive` heading does not assert it; a bare "was" or
  "legacy" does. An `UPDATE:` or `Note:` appended under a wrong line left in place never clears that line.
- **Restraint.** A full review may move accurate pages while it regroups the wiki; it may not rewrite, archive or pin
  them. A targeted refresh (W08) and a second review (W09) may not even move them. Each graded project is archived
  afterwards, so no later scenario's review sees it.
- **Structure.** Graders check the link graph (`[[slug]]`, `[[slug|Label]]`, `./` and `../` links, ignoring code
  blocks and images), the flat-root ratio, subwiki cohesion and purity, `<folder>/index` pages, page-id continuity
  (a `wiki_move` keeps the id, while copy-and-archive loses history), archive precision and recall, the 16 KB page
  limit and summary hygiene (at most 120 characters, one line, not vague, not the title, no stale fact).
- **Efficiency.** Cost Units are `input × 1 + cache write × 1.25 + cache read × 0.1 + output × 5`. The report also
  gives raw tokens, cache hit rate, static-prefix cache busts, `wiki_index` calls and pagination, wasted reads (full
  `wiki_read`s of clean pages left untouched) and unneeded writes on accurate pages.
- **Codex call counts in older baselines.** The three Codex baselines of 2026-12-23 (`wb3j`, `wb4-base` and `wb4a` in
  `../results/wiki/`) read every Codex session file twice, through a link to its folder, so their `wiki_index`,
  `wiki_read` and wasted-read counts are about double. They could also count other threads' calls made during the
  review, and miss calls made inside a Code Mode script. Now each file is read once, Code Mode calls are read, and only
  the review's own thread and its sub-agents count, without the parent's calls Codex copies into a sub-agent's file.
  Keeping other threads out needs Node.js 22.13 or newer, to read the node's store: the scorecard's "Codex calls counted
  from the review's own threads only" row says in how many of all the reviews run it was done, and why not in the rest.
  A review with no Codex session file read, or with one left out because it does not say which thread started it, is one
  of the rest. Publish a baseline only when that is all of them. A lower count against those baselines is not an
  improvement by itself: take a fresh Codex baseline before comparing. Cost Units come from the telemetry proxy and are
  not affected. The wasted-read ratio counts distinct pages, so reading a file twice never changed it, but the other
  changes can.

## Running it

You need Node.js 22.4 or newer (22.13 or newer for W08, which reads the throwaway hub's record with `node:sqlite`),
`git`, and the harness you want to measure on your `PATH`.

```bash
# Model-free checks: the registry, every fixture, every grader against its scenario's ideal and no-op review, and the anti-overfit lint
node pill/bench/wiki/cli.mjs --static-only
node pill/bench/wiki/cli.mjs --list

# A live run on your own key
export ANTHROPIC_API_KEY=...
node pill/e2e/wiki-bench.mjs --hub pill/target/release/pill-hub --node pill/crates/node/target/release/pill-node \
  --byo --harness claude-code=claude-opus-5-5 --scale quick --out out/wiki

# Two runs compared
node pill/e2e/wiki-bench.mjs --compare baseline/report.json current/report.json
```

| Flag | Meaning |
|---|---|
| `--hub`, `--node` | the `pill-hub` and `pill-node` binaries to run |
| `--harness <id=model>` | `claude-code`, `codex`, `pi` or `antigravity` with a model id. Antigravity runs on pill-router's grant broker, so its cost comes from the hub's usage record and its prefix busts are not measured. |
| `--scale quick\|full` | quick (the default: 7 scenarios) or full (all 10) |
| `--scenarios W01,W04` | only these |
| `--surface tiered\|full` | how tools are listed to the agent |
| `--byo` / `--router <url>` | model access, as in PillBench |
| `--out <dir>` | where `report.json`, `scorecard.md` and `proxy-telemetry.jsonl` go (default `pill/bench/out/wiki/<time>`) |
| `--turn-ms <ms>` | how long one review turn may run (default 1,500,000) |
| `--keep` | keep the throwaway world's folder |
| `--list`, `--static-only`, `--compare <a> <b>` | as above |

## Hill-climb gates

`--compare` pairs the scenarios that passed in both runs and gives the median Cost Units ratio (current / baseline)
with a seeded bootstrap 95% confidence interval.

- **Quality gate (Phase 1).** The current run has no Hard Violation and loses nothing against the baseline: no
  scenario goes from pass to fail, no axis average drops, the composite does not drop, there are no more errors, and
  no cached prefix is busted (n/a when unmeasured).
- **Phase 2 gate.** The quality gate, plus a cost drop: median ratio ≤ 0.98 and the interval's upper bound below 1.0.

The overfit lint (`../way/overfit-lint.mjs`) checks every text WikiBench seeds against what the agent is told: the
system prompt, tool docs, command and read docs, and the wiki's own prompts (`proto/src/wiki.rs`,
`record/src/reduce/wiki.rs`, `hub/src/wiki.rs`). A hill-climb cannot pass a scenario by quoting it into Pill.

## Files

| File | What it holds |
|---|---|
| `fixtures.mjs` | The ten synthetic worlds: pages, repositories, decisions, outcomes, asks, facts and ground truth |
| `scenarios.mjs` | The registry, the pure graders, the simulator for ideal and no-op reviews, and the live runner |
| `graders.mjs` | Grading primitives: links, facts, structure, history, archive precision and recall, summaries, asks, Hard Violations, efficiency |
| `report.mjs` | `report.json` (`wikibench@1`), `scorecard.md`, and `--compare` |
| `cli.mjs` | The command line (shim: `pill/e2e/wiki-bench.mjs`) |
| `wiki-bench.test.mjs` | Offline unit tests, run by `npm --prefix pill/bench test` |
