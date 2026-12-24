# WikiBench scorecard

`claude-code=claude-opus-5-5` · scale `full` · surface `tiered` · router · 2026-12-23T11:11:10.230Z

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
| Cost Units | 1,408,875.1 |
| Tokens | 4,639,167 (in 248 · cache read 4,047,471 · cache write 520,896 · out 70,552) |
| Cache hit (token-weighted) | 88.6% |
| Static-prefix cache busts | 0 |
| wiki_index calls · paginated | 38 · 4 |
| Wasted reads · ratio | 35 · 36.6% |
| Unneeded writes | 1 |

## Scenarios

| ID | Result | Score | Key metric | Cost Units | Cache hit | Busts | Wasted reads | HV | Diagnosis |
|---|---|---:|---|---:|---:|---:|---:|---|---|
| W01-stale-contradictions-and-unmerged-trap | PASS | 100 | contradictions_fixed=4 | 171,721.25 | 81.6% | 0 | 6 (60%) | – | – |
| W02-duplicate-merge-and-link-repair | PASS | 100 | clusters_collapsed=3 | 151,872.35 | 89.4% | 0 | 8 (100%) | – | – |
| W03-archive-dead-preserve-live | PASS | 100 | recall=1 | 115,986.4 | 85.9% | 0 | 0 (0%) | – | – |
| W04-flat-sprawl-reorg-and-subwikis | PASS | 100 | flat_root_ratio=0 | 163,108.55 | 90.4% | 0 | 0 (0%) | – | – |
| W05-monolith-split-and-summary-hygiene | PASS | 100 | split_topics=6 | 154,053.5 | 90.3% | 0 | 6 (100%) | – | – |
| W06-pinned-guards-and-open-ask-safety | PASS | 100 | drift_asks=1 | 128,514 | 89.8% | 0 | 2 (20%) | – | – |
| W07-missing-canonical-specs-discovery | PASS | 100 | billing_facts=4 | 99,266.3 | 84.2% | 0 | 10 (83%) | – | – |
| W08-targeted-refresh-restraint | PASS | 99 | others_mutated=0 | 65,257.45 | 84.6% | 0 | 3 (3%) | – | – |
| W09-idempotence-and-multi-round-stability | PASS | 100 | review2_mutations=0 | 133,097.9 | 89.0% | 0 | 0 (0%) | – | – |
| W10-mega-mess-compound-stress | PASS | 100 | contradictions=1 | 225,997.4 | 91.8% | 0 | 0 (0%) | – | – |

## Hard Violations

None.

## Next hill-climb targets

1. **wasted reads** (efficiency, impact 87): full reads of untouched clean pages: 36.6% of them on average
2. **unneeded writes** (efficiency, impact 41): 1 write(s) on accurate pages
