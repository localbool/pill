# WikiBench scorecard

`claude-code=claude-opus-5-5` · scale `full` · surface `tiered` · router · 2026-12-23T11:51:25.090Z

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
| Cost Units | 1,096,151.8 |
| Tokens | 3,219,240 (in 224 · cache read 2,755,803 · cache write 398,858 · out 64,355) |
| Cache hit (token-weighted) | 87.4% |
| Static-prefix cache busts | 0 |
| wiki_index calls · paginated | 18 · 3 |
| Wasted reads · ratio | 22 · 18.3% |
| Unneeded writes | 2 |

## Scenarios

| ID | Result | Score | Key metric | Cost Units | Cache hit | Busts | Wasted reads | HV | Diagnosis |
|---|---|---:|---|---:|---:|---:|---:|---|---|
| W01-stale-contradictions-and-unmerged-trap | PASS | 100 | contradictions_fixed=4 | 154,748.3 | 81.0% | 0 | 0 (0%) | – | – |
| W02-duplicate-merge-and-link-repair | PASS | 100 | clusters_collapsed=3 | 121,907.8 | 89.9% | 0 | 8 (100%) | – | – |
| W03-archive-dead-preserve-live | PASS | 100 | recall=1 | 114,885.15 | 89.1% | 0 | 0 (0%) | – | – |
| W04-flat-sprawl-reorg-and-subwikis | PASS | 100 | flat_root_ratio=0 | 104,505.75 | 87.3% | 0 | 0 (0%) | – | – |
| W05-monolith-split-and-summary-hygiene | PASS | 100 | split_topics=6 | 110,984.65 | 89.0% | 0 | 0 (0%) | – | – |
| W06-pinned-guards-and-open-ask-safety | PASS | 100 | drift_asks=1 | 97,663.65 | 88.5% | 0 | 8 (80%) | – | – |
| W07-missing-canonical-specs-discovery | PASS | 100 | billing_facts=4 | 92,259.35 | 87.4% | 0 | 0 (0%) | – | – |
| W08-targeted-refresh-restraint | PASS | 99 | others_mutated=0 | 62,566.2 | 85.3% | 0 | 6 (3%) | – | – |
| W09-idempotence-and-multi-round-stability | PASS | 100 | review2_mutations=0 | 83,303.2 | 88.5% | 0 | 0 (0%) | – | – |
| W10-mega-mess-compound-stress | PASS | 100 | contradictions=1 | 153,327.75 | 87.0% | 0 | 0 (0%) | – | – |

## Hard Violations

None.

## Next hill-climb targets

1. **wasted reads** (efficiency, impact 68): full reads of untouched clean pages: 18.3% of them on average
2. **unneeded writes** (efficiency, impact 42): 2 write(s) on accurate pages
