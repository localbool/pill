# WikiBench scorecard

`codex=gpt-6-luna` · scale `full` · surface `tiered` · router · 2026-12-23T04:12:45.132Z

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
| Cost Units | 1,294,584.8 |
| Tokens | 4,082,892 (in 611,676 · cache read 3,402,688 · cache write 0 · out 68,528) |
| Cache hit (token-weighted) | 84.8% |
| Static-prefix cache busts | 0 |
| wiki_index calls · paginated | 66 · 14 |
| Wasted reads · ratio | 34 · 35.9% |
| Unneeded writes | 0 |

## Scenarios

| ID | Result | Score | Key metric | Cost Units | Cache hit | Busts | Wasted reads | HV | Diagnosis |
|---|---|---:|---|---:|---:|---:|---:|---|---|
| W01-stale-contradictions-and-unmerged-trap | PASS | 100 | contradictions_fixed=4 | 122,887.6 | 66.8% | 0 | 10 (100%) | – | – |
| W02-duplicate-merge-and-link-repair | PASS | 100 | clusters_collapsed=3 | 156,681.6 | 76.1% | 0 | 8 (100%) | – | – |
| W03-archive-dead-preserve-live | PASS | 100 | recall=1 | 173,114.8 | 82.5% | 0 | 0 (0%) | – | – |
| W04-flat-sprawl-reorg-and-subwikis | PASS | 100 | flat_root_ratio=0 | 141,475.1 | 81.2% | 0 | 0 (0%) | – | – |
| W05-monolith-split-and-summary-hygiene | PASS | 100 | split_topics=6 | 103,000.1 | 89.6% | 0 | 0 (0%) | – | – |
| W06-pinned-guards-and-open-ask-safety | PASS | 100 | drift_asks=1 | 64,376.9 | 94.1% | 0 | 2 (20%) | – | – |
| W07-missing-canonical-specs-discovery | PASS | 100 | billing_facts=4 | 82,741.9 | 84.0% | 0 | 12 (100%) | – | – |
| W08-targeted-refresh-restraint | PASS | 99 | others_mutated=0 | 36,375.5 | 76.5% | 0 | 2 (3%) | – | – |
| W09-idempotence-and-multi-round-stability | PASS | 100 | review2_mutations=0 | 134,025.1 | 92.6% | 0 | – | – | – |
| W10-mega-mess-compound-stress | PASS | 100 | contradictions=1 | 279,906.2 | 86.3% | 0 | 0 (0%) | – | – |

## Hard Violations

None.

## Next hill-climb targets

1. **wasted reads** (efficiency, impact 86): full reads of untouched clean pages: 35.9% of them on average
