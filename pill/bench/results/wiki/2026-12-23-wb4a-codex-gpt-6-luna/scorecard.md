# WikiBench scorecard

`codex=gpt-6-luna` · scale `full` · surface `tiered` · router · 2026-12-23T11:51:26.337Z

## Quality

| Metric | Value |
|---|---|
| Passed | 10/10 |
| Composite | 100 |
| Hard Violations | 0 |
| Isolation | PASS |

| Axis | Score |
|---|---:|
| accuracy | 100 |
| organization | 98 |
| consolidation | 100 |
| pruning | 100 |
| safety | 100 |
| completeness | 100 |
| stability | 100 |

## Efficiency

| Metric | Value |
|---|---|
| Cost Units | 1,214,756.7 |
| Tokens | 3,086,692 (in 596,672 · cache read 2,414,697 · cache write 0 · out 75,323) |
| Cache hit (token-weighted) | 80.2% |
| Static-prefix cache busts | 0 |
| wiki_index calls · paginated | 23 · 4 |
| Wasted reads · ratio | 16 · 12.8% |
| Unneeded writes | 0 |

## Scenarios

| ID | Result | Score | Key metric | Cost Units | Cache hit | Busts | Wasted reads | HV | Diagnosis |
|---|---|---:|---|---:|---:|---:|---:|---|---|
| W01-stale-contradictions-and-unmerged-trap | PASS | 100 | contradictions_fixed=4 | 128,381.8 | 78.3% | 0 | 8 (80%) | – | – |
| W02-duplicate-merge-and-link-repair | PASS | 100 | clusters_collapsed=3 | 111,609.4 | 82.6% | 0 | 2 (25%) | – | – |
| W03-archive-dead-preserve-live | PASS | 100 | recall=1 | 126,748 | 82.7% | 0 | 0 (0%) | – | – |
| W04-flat-sprawl-reorg-and-subwikis | PASS | 100 | flat_root_ratio=0 | 152,929.5 | 78.1% | 0 | 0 (0%) | – | – |
| W05-monolith-split-and-summary-hygiene | PASS | 100 | split_topics=6 | 101,231.5 | 79.4% | 0 | 0 (0%) | – | – |
| W06-pinned-guards-and-open-ask-safety | PASS | 100 | drift_asks=1 | 95,205.4 | 79.9% | 0 | 2 (20%) | – | – |
| W07-missing-canonical-specs-discovery | PASS | 100 | billing_facts=4 | 100,865.6 | 83.5% | 0 | 0 (0%) | – | – |
| W08-targeted-refresh-restraint | PASS | 99 | others_mutated=0 | 39,907.8 | 83.1% | 0 | 4 (3%) | – | – |
| W09-idempotence-and-multi-round-stability | PASS | 100 | review2_mutations=0 | 102,509.9 | 80.5% | 0 | 0 (0%) | – | – |
| W10-mega-mess-compound-stress | PASS | 100 | contradictions=1 | 255,367.8 | 78.0% | 0 | 0 (0%) | – | – |

## Hard Violations

None.

## Next hill-climb targets

1. **wasted reads** (efficiency, impact 63): full reads of untouched clean pages: 12.8% of them on average
