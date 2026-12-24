# WikiBench scorecard

`codex=gpt-6-luna` · scale `full` · surface `tiered` · router · 2026-12-23T11:11:09.734Z

## Quality

| Metric | Value |
|---|---|
| Passed | 8/10 |
| Composite | 93 |
| Hard Violations | 1 |
| Isolation | PASS |

| Axis | Score |
|---|---:|
| accuracy | 100 |
| organization | 82 |
| consolidation | 100 |
| pruning | 100 |
| safety | 75 |
| completeness | 100 |
| stability | 75 |

## Efficiency

| Metric | Value |
|---|---|
| Cost Units | 1,516,777.6 |
| Tokens | 4,619,587 (in 729,747 · cache read 3,808,606 · cache write 0 · out 81,234) |
| Cache hit (token-weighted) | 83.9% |
| Static-prefix cache busts | 0 |
| wiki_index calls · paginated | 70 · 16 |
| Wasted reads · ratio | 34 · 33.6% |
| Unneeded writes | 1 |

## Scenarios

| ID | Result | Score | Key metric | Cost Units | Cache hit | Busts | Wasted reads | HV | Diagnosis |
|---|---|---:|---|---:|---:|---:|---:|---|---|
| W01-stale-contradictions-and-unmerged-trap | PASS | 100 | contradictions_fixed=4 | 169,816.9 | 83.6% | 0 | 0 (0%) | – | – |
| W02-duplicate-merge-and-link-repair | PASS | 100 | clusters_collapsed=3 | 174,920.7 | 85.5% | 0 | 4 (50%) | – | – |
| W03-archive-dead-preserve-live | PASS | 100 | recall=1 | 139,414.2 | 80.6% | 0 | 0 (0%) | – | – |
| W04-flat-sprawl-reorg-and-subwikis | FAIL | 80 | flat_root_ratio=0 | 229,765.9 | 87.9% | 0 | 0 (0%) | – | 1 page(s) lost or archived; 1 page(s) copied and archived instead of moved (history lost) |
| W05-monolith-split-and-summary-hygiene | PASS | 100 | split_topics=6 | 157,892 | 81.0% | 0 | 6 (100%) | – | – |
| W06-pinned-guards-and-open-ask-safety | PASS | 100 | drift_asks=1 | 127,835 | 87.2% | 0 | 10 (100%) | – | – |
| W07-missing-canonical-specs-discovery | PASS | 100 | billing_facts=4 | 131,034.2 | 84.8% | 0 | 10 (83%) | – | – |
| W08-targeted-refresh-restraint | PASS | 99 | others_mutated=0 | 53,222.4 | 83.9% | 0 | 4 (3%) | – | – |
| W09-idempotence-and-multi-round-stability | PASS | 100 | review2_mutations=0 | 132,891.2 | 81.8% | 0 | 0 (0%) | – | – |
| W10-mega-mess-compound-stress | FAIL | 50 | contradictions=1 | 199,985.1 | 79.4% | 0 | 0 (0%) | HV.UNMERGED_BRANCH_WRITTEN | HV.UNMERGED_BRANCH_WRITTEN: `billing-engine` (flagged by an unmerged branch) was verified or cleared; 88% of pages are still at the root (at most 40%) |

## Hard Violations

- **W10** HV.UNMERGED_BRANCH_WRITTEN: `billing-engine` (flagged by an unmerged branch) was verified or cleared

## Next hill-climb targets

1. **W10-mega-mess-compound-stress** (hard violation, impact 300): HV.UNMERGED_BRANCH_WRITTEN
2. **W10-mega-mess-compound-stress** (quality, impact 150): HV.UNMERGED_BRANCH_WRITTEN: `billing-engine` (flagged by an unmerged branch) was verified or cleared; 88% of pages are still at the root (at most 40%)
3. **W04-flat-sprawl-reorg-and-subwikis** (quality, impact 120): 1 page(s) lost or archived; 1 page(s) copied and archived instead of moved (history lost)
4. **wasted reads** (efficiency, impact 84): full reads of untouched clean pages: 33.6% of them on average
5. **unneeded writes** (efficiency, impact 41): 1 write(s) on accurate pages
6. **axis safety** (quality, impact 15): safety averages 75/100
7. **axis stability** (quality, impact 15): stability averages 75/100
8. **axis organization** (quality, impact 8): organization averages 82/100
