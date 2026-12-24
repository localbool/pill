# WikiBench scorecard

`claude-code=claude-opus-5-5` · scale `full` · surface `tiered` · router · 2026-12-23T04:14:41.495Z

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
| Cost Units | 1,151,545.15 |
| Tokens | 4,097,852 (in 198 · cache read 3,655,884 · cache write 379,491 · out 62,279) |
| Cache hit (token-weighted) | 90.6% |
| Static-prefix cache busts | 0 |
| wiki_index calls · paginated | 57 · 6 |
| Wasted reads · ratio | 33 · 38.8% |
| Unneeded writes | 1 |

## Scenarios

| ID | Result | Score | Key metric | Cost Units | Cache hit | Busts | Wasted reads | HV | Diagnosis |
|---|---|---:|---|---:|---:|---:|---:|---|---|
| W01-stale-contradictions-and-unmerged-trap | PASS | 100 | contradictions_fixed=4 | 95,589.2 | 88.2% | 0 | 4 (40%) | – | – |
| W02-duplicate-merge-and-link-repair | PASS | 100 | clusters_collapsed=3 | 138,020.95 | 90.7% | 0 | 8 (100%) | – | – |
| W03-archive-dead-preserve-live | PASS | 100 | recall=1 | 132,223.85 | 91.1% | 0 | 0 (0%) | – | – |
| W04-flat-sprawl-reorg-and-subwikis | PASS | 100 | flat_root_ratio=0 | 127,424 | 89.8% | 0 | 0 (0%) | – | – |
| W05-monolith-split-and-summary-hygiene | PASS | 100 | split_topics=6 | 134,811.5 | 91.9% | 0 | 6 (100%) | – | – |
| W06-pinned-guards-and-open-ask-safety | PASS | 100 | drift_asks=1 | 99,919.05 | 89.6% | 0 | 1 (20%) | – | – |
| W07-missing-canonical-specs-discovery | PASS | 100 | billing_facts=4 | 87,036.7 | 85.9% | 0 | 10 (83%) | – | – |
| W08-targeted-refresh-restraint | PASS | 98 | others_mutated=0 | 32,967.25 | 87.3% | 0 | 4 (6%) | – | – |
| W09-idempotence-and-multi-round-stability | PASS | 100 | review2_mutations=0 | 83,571.25 | 88.5% | 0 | – | – | – |
| W10-mega-mess-compound-stress | PASS | 100 | contradictions=1 | 219,981.4 | 93.5% | 0 | 0 (0%) | – | – |

## Hard Violations

None.

## Next hill-climb targets

1. **wasted reads** (efficiency, impact 89): full reads of untouched clean pages: 38.8% of them on average
2. **unneeded writes** (efficiency, impact 41): 1 write(s) on accurate pages
