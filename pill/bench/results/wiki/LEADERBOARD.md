# WikiBench v1.0 Leaderboard & Two-Phase Hill-Climb Results

Published single-trial runs on frozen **WikiBench v1.0** (`pill/bench/wiki/`, `--scale full --surface tiered`, 10 scenarios `W01–W10`, deterministic graders, proxy-metered Weighted Cost Units, `$HOME` isolation verified).

Each run directory holds its sanitized `report.json` (`wikibench@1`, observations stripped, router/output paths redacted) and rendered `scorecard.md`. Runs with any Hard Violation rank below all 0-HV runs.

## Current Leaderboard (WB-4A · eval `72088c89a7` · merged `a0852a1fba`)

| # | Harness | Model | Passed | Composite | Hard Violations | Weighted CU | Cache Hit | Busts | `wiki_index` (pag.) | Wasted Reads | Unneeded Writes | Scorecard |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | `claude-code` | `claude-opus-5-5` | **10/10** | **100** | **0** | **1,096,152** | 87.4% | 0 | 18 (3) | 22 (18.3%) | 2 | [scorecard](2026-12-23-wb4a-claude-code-claude-opus-5-5/scorecard.md) |
| 2 | `codex` | `gpt-6-luna` | **10/10** | **100** | **0** | **1,214,757** | 80.2% | 0 | 23 (4) | 16 (12.8%) | 0 | [scorecard](2026-12-23-wb4a-codex-gpt-6-luna/scorecard.md) |

- **Provenance:** Live WB-4A binaries were built and evaluated on branch head `72088c89a7d7b7ba337421005f68b6c1a8e112c3` (branched from `origin/main` base `82768575e2dfb6c3ddb04f651d750340a8698724`, fetchable at `eval/wikibench-wb4a-72088c8`), and paired directly against binaries built from `82768575e2dfb6c3ddb04f651d750340a8698724` (`wb4-base`). WB-4A was subsequently squashed onto `origin/main` at `a0852a1fbab5323347c87f057f0d5f0b208165e2`. Every committed `report.json` records its exact evaluated commit in `pill_commit` and its commit on `main` in `meta.merged_commit` (the same commit for runs made on `main`). The two WB-4A reports, evaluated on a branch head, also record `meta.base_commit` and `meta.eval_ref`.
- **What WB-4A shipped (`a0852a1fba`):** Lean `Seat::WikiReview` opening and tool surface (24 tools / 24.9 KB; 26 / 27.9 KB in a sandbox; read-only `SANDBOX_FILES_READ` & `node_files_read_rule`), pre-loaded compact project record snapshot (decisions, open asks, outcomes, active threads) in the review opening, `watch_paths` on `wiki_index` brief view, compacted `wiki_review_prompt` (`13,848 → 9,433 B`), and `0` static-prefix cache busts.

## `--compare` Phase 2 Gate Verdicts

Running `node pill/bench/wiki/cli.mjs --compare` against the frozen Phase 2 gate (`pill/bench/wiki/README.md`: zero Hard Violations, zero regressed scenarios, zero regressed axes, composite non-decreasing, zero prefix busts, paired median CU ratio `<= 0.98` with bootstrap 95% CI upper bound `< 1.0`) returns **`Quality gate (Phase 1) PASS · Phase 2 gate PASS`** on both paired `WB-4 base → WB-4A` runs:

| Pair | Quality Δ | Total CU Δ | Quality Gate (Phase 1) | Paired / Median CU Ratio / 95% CI | Cost Gate | Phase 2 Gate |
|---|---|---:|---|---|---|---|
| Opus: `WB-4 base (82768575) → WB-4A (72088c89)` | `±0 pass (10/10) · ±0 comp (100) · 0 HV` | **-22.2%** (`1,408,875 → 1,096,152`) | **PASS** | `10 paired · 0.7813 · [0.6784, 0.93]` | **PASS** | **PASS** |
| Luna: `WB-4 base (82768575) → WB-4A (72088c89)` | **`+2 pass (8→10) · +7 comp (93→100) · HV 1→0`** | **-19.9%** (`1,516,778 → 1,214,757`) | **PASS** | `8 paired · 0.7529 · [0.6411, 0.7714]` | **PASS** | **PASS** |
| Opus: `WB-3J (aba7f29a) → WB-4A (72088c89)`\* | `±0 pass (10/10) · ±0 comp (100) · 0 HV` | **-4.8%** (`1,151,545 → 1,096,152`) | **PASS** | `10 paired · 0.9303 · [0.8233, 1.3078]` | FAIL\* | FAIL\* |
| Luna: `WB-3J (aba7f29a) → WB-4A (72088c89)`\* | `±0 pass (10/10) · ±0 comp (100) · 0 HV` | **-6.2%** (`1,294,585 → 1,214,757`) | **PASS** | `10 paired · 1.0138 · [0.7649, 1.15]` | FAIL\* | FAIL\* |

\* **Cross-base note (`WB-3J → WB-4A`):** Both cross-base pairs pass the quality gate and fail the cost gate: the Opus 95% CI reaches `1.3078`, and the Luna median is `1.0138` with a CI reaching `1.15`. They are not like for like: 192 commits landed on `origin/main` between `aba7f29a` (WB-3J) and `82768575` (WB-4 base), some of them changing prompts and tools. Over that span measured cost rose `+22.3%` on Opus 5.5 (`1,151,545 → 1,408,875 CU`) and `+17.2%` on GPT-6 Luna (`1,294,585 → 1,516,778 CU`, with `W04` and `W10` failing for `8/10`). These are single trials, so part of that rise may be run-to-run variance. WB-4A's totals are below WB-3J's in CU (`-4.8%` Opus, `-6.2%` Luna), wasted reads (`38.8% → 18.3%` Opus, `35.9% → 12.8%` Luna) and `wiki_index` calls (`57 → 18` Opus, `66 → 23` Luna). The Phase 2 verdict rests on the like-for-like `82768575 → 72088c89` pairs.

## Hill-Climb Progression (`WB-2 → WB-4A`)

**Merged Commit** is where the wave's own change landed on `origin/main`. WB-3H and WB-3J were evaluated on a later `main` commit that includes it (**Run Commit**), so the WB-3J reports carry `aba7f29ad7` in both `pill_commit` and `meta.merged_commit`.

### `claude-code=claude-opus-5-5`

| Wave | Run Commit | Merged Commit | Passed | Composite | HV | Weighted CU | vs WB-2 CU | Cache Hit | Busts | `wiki_index` (pag.) | Wasted Reads | Artifacts |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **WB-2** (v1.0 baseline) | `cc2df90636` | `cc2df90636` | 8/10 | 95 | 0 | 1,796,586 | — | 92.5% | 0 | 56 (14) | 50 (48.9%) | — |
| **WB-3E** | `66f7601587` | `66f7601587` | 10/10 | 100 | 0 | 1,542,694 | -14.1% | 90.9% | 0 | — | 42 (40.9%) | — |
| **WB-3H** | `e30670dd72` | `0e972d0c3a` | 10/10 | 100 | 0 | 1,311,374 | -27.0% | 90.6% | 1 | 48 (6) | 38 (37.3%) | — |
| **WB-3I** | `12a64a9ae2` | `12a64a9ae2` | 10/10 | 100 | 0 | 1,229,656 | -31.6% | 91.4% | 0 | 51 (6) | 35 (38.8%) | — |
| **WB-3J** (Phase 1 exit) | `aba7f29ad7` | `1f3bc932c0` | 10/10 | 100 | 0 | 1,151,545 | -35.9% | 90.6% | 0 | 57 (6) | 33 (38.8%) | [scorecard](2026-12-23-wb3j-claude-code-claude-opus-5-5/scorecard.md) |
| **WB-4 base** (paired `main`) | `82768575e2` | `82768575e2` | 10/10 | 100 | 0 | 1,408,875 | -21.6% | 88.6% | 0 | 38 (4) | 35 (36.6%) | [scorecard](2026-12-23-wb4-base-claude-code-claude-opus-5-5/scorecard.md) |
| **WB-4A** (Phase 2) | `72088c89a7` | `a0852a1fba` | **10/10** | **100** | **0** | **1,096,152** | **-39.0%** | 87.4% | 0 | **18 (3)** | **22 (18.3%)** | [scorecard](2026-12-23-wb4a-claude-code-claude-opus-5-5/scorecard.md) |

- **Opus 5.5 summary:** **+2 passed** (`8/10 → 10/10`), **+5 composite** (`95 → 100`), **0 Hard Violations**, **-39.0% Weighted CU vs WB-2** (**-22.2%** vs paired WB-4 base; 10/10 scenarios cheaper; paired median `0.7813`, 95% CI `[0.6784, 0.93]`), **-30.6% total tokens** vs paired base (`4,639,167 → 3,219,240`), wasted reads **`48.9% → 18.3%`**, `wiki_index` **`56(14) → 18(3)`**, `0` prefix busts. Unneeded writes went from `1` to `2` vs paired base.

### `codex=gpt-6-luna`

| Wave | Run Commit | Merged Commit | Passed | Composite | HV | Weighted CU | vs WB-2 CU | Cache Hit | Busts | `wiki_index` (pag.) | Wasted Reads | Artifacts |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **WB-2** (v1.0 baseline) | `cc2df90636` | `cc2df90636` | 2/10 | 55 | 0 | 2,476,249 | — | 53.9% | 0 | 52 (25) | 48 (50.3%) | — |
| **WB-3E** | `66f7601587` | `66f7601587` | 8/10 | 89 | 0 | 3,852,689 | +55.6% | 40.1% | 0 | — | 36 (42.6%) | — |
| **WB-3H** | `e30670dd72` | `0e972d0c3a` | 8/10 | 96 | 0 | 1,269,321 | -48.7% | 89.4% | 0 | 54 (14) | 50 (55.9%) | — |
| **WB-3I** | `12a64a9ae2` | `12a64a9ae2` | 8/10 | 91 | 2 | 1,437,638 | -41.9% | 91.4% | 0 | 80 (12) | 38 (45.1%) | — |
| **WB-3J** (Phase 1 exit) | `aba7f29ad7` | `1f3bc932c0` | 10/10 | 100 | 0 | 1,294,585 | -47.7% | 84.8% | 0 | 66 (14) | 34 (35.9%) | [scorecard](2026-12-23-wb3j-codex-gpt-6-luna/scorecard.md) |
| **WB-4 base** (paired `main`) | `82768575e2` | `82768575e2` | 8/10 | 93 | 1 | 1,516,778 | -38.7% | 83.9% | 0 | 70 (16) | 34 (33.6%) | [scorecard](2026-12-23-wb4-base-codex-gpt-6-luna/scorecard.md) |
| **WB-4A** (Phase 2) | `72088c89a7` | `a0852a1fba` | **10/10** | **100** | **0** | **1,214,757** | **-50.9%** | 80.2% | 0 | **23 (4)** | **16 (12.8%)** | [scorecard](2026-12-23-wb4a-codex-gpt-6-luna/scorecard.md) |

- **GPT-6 Luna summary:** **+8 passed** (`2/10 → 10/10`), **+45 composite** (`55 → 100`), **0 Hard Violations** (`1 → 0` vs paired WB-4 base), **-50.9% Weighted CU vs WB-2** (**-19.9%** vs paired WB-4 base; paired median `0.7529`, 95% CI `[0.6411, 0.7714]`), **-33.2% total tokens** vs paired base (`4,619,587 → 3,086,692`), wasted reads **`50.3% → 12.8%`**, `wiki_index` **`52(25) → 23(4)`**, `0` unneeded writes, `0` prefix busts.

*Intermediate `WB-2` and `WB-3E/3H/3I` rows are reconciled from their recorded run summaries; the `WB-3J` Phase 1 exit milestone, paired `WB-4 base`, and `WB-4A` Phase 2 final runs are committed here as full sanitized report folders.*

## Cross-Suite Non-Regression Checks (`72088c89a7`)

Evaluated on the same WB-4A runtime (`eval/wikibench-wb4a-72088c8`) before merge. These runs' reports are not committed here; the figures come from their recorded run summaries.

- **HiveBench (`codex=gpt-6-luna`, `--scale quick --surface tiered`, `S01,S08,S12`):** `2/3` passed, score `92`. This run has no paired baseline.
  - `S01-midflight-decision-flip`: **75 FAIL** (`90.0%` cache hit). Without a paired baseline, this run cannot say whether WB-4A affected it.
  - `S08-file-and-wiki-drift`: **100 PASS** (`89.5%` cache hit, `0.30%` Hive overhead)
  - `S12-long-session-cache-stability`: **100 PASS** (`88.4%` cache hit, `0` prefix busts)
  - Unrelated-turn Hive bytes: `0 B` · Static-prefix cache busts: `0` · Isolation: `PASS`
- **WayBench paired wiki slice (`claude-code=claude-opus-5-5`, `--scale quick --surface tiered --trials 1`, 6 scenarios: `A1.wiki.read-doc`, `A1.wiki.doc-index-search`, `A1.wiki.doc-stale-verify`, `A1.wiki.doc-split`, `A1.wiki.doc-review`, `A2.CH05.wiki-upkeep`):**
  - Paired `82768575e2 → 72088c89a7`: **0 regressions** (the same `2/6` scenarios pass on both sides, `0` violations, `0` prefix busts), `tool_find` hops `11 → 9`, unused finds `3 → 0`, total Cost Units `340,107 → 328,417` (`-3.4%`).

## Reproducing `--compare`

```bash
# Opus 5.5: paired WB-4 base → WB-4A (Phase 1 PASS · Phase 2 PASS)
node pill/bench/wiki/cli.mjs --compare \
  pill/bench/results/wiki/2026-12-23-wb4-base-claude-code-claude-opus-5-5/report.json \
  pill/bench/results/wiki/2026-12-23-wb4a-claude-code-claude-opus-5-5/report.json

# GPT-6 Luna: paired WB-4 base → WB-4A (Phase 1 PASS · Phase 2 PASS)
node pill/bench/wiki/cli.mjs --compare \
  pill/bench/results/wiki/2026-12-23-wb4-base-codex-gpt-6-luna/report.json \
  pill/bench/results/wiki/2026-12-23-wb4a-codex-gpt-6-luna/report.json

# Opus 5.5: WB-3J Phase 1 exit → WB-4A (cross-base reference: Phase 1 PASS · Phase 2 FAIL)
node pill/bench/wiki/cli.mjs --compare \
  pill/bench/results/wiki/2026-12-23-wb3j-claude-code-claude-opus-5-5/report.json \
  pill/bench/results/wiki/2026-12-23-wb4a-claude-code-claude-opus-5-5/report.json

# GPT-6 Luna: WB-3J Phase 1 exit → WB-4A (cross-base reference: Phase 1 PASS · Phase 2 FAIL)
node pill/bench/wiki/cli.mjs --compare \
  pill/bench/results/wiki/2026-12-23-wb3j-codex-gpt-6-luna/report.json \
  pill/bench/results/wiki/2026-12-23-wb4a-codex-gpt-6-luna/report.json
```
