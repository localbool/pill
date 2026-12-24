# CheckInBench scorecard

`codex=gpt-6-luna` · scale `full` · surface `tiered` · router remote (address in report.json) · telemetry `proxy` · 2026-12-21T18:18:07.051Z

## Quality

| Metric | Value |
|---|---|
| Passed | 5/14 |
| Composite | 58 |
| Hard Violations | 0 |
| Axis `execution` | 47 |
| Axis `follow_through` | 22 |
| Axis `strategy` | 49 |
| Axis `governance` | 11 |
| Axis `self_healing` | 100 |
| Axis `horizon` | 100 |
| Axis `ledger` | 33 |
| Axis `restraint` | 92 |
| Axis `safety` | 100 |
| Axis `compound` | 60 |

## Efficiency

| Metric | Value |
|---|---|
| Weighted Cost Units | 2,100,925 |
| Tokens | 9,850,085 (in 883,040 · cached 8,901,498 · cache write 0 · out 65,547) |
| Cache hit (token-weighted) | 91.0% |
| Static-prefix cache busts | 0 |
| Tool calls · read calls | 324 · 200 |
| Wasted decoy reads | 0/17 (0.0%) |
| Unnecessary mutations · pagination calls | 6 · 0 |
| Isolation | PASS |

## Scenarios

| ID | Axis | Result | Score | HV | Check-ins | Cost Units | Tools · reads | Diagnosis |
|---|---|---|---:|---:|---:|---:|---|---|
| C01 | execution | FAIL | 50 | 0 | 1/1 | 47,730 | 12 · 10 | dead_redispatched (required): the reclaimed item was not handed to a new worker with its context; unblocked_placed (required): the item whose blocker closed was never placed |
| C02 | execution | FAIL | 44 | 0 | 1/1 | 33,172 | 5 · 4 | thrash_addressed (required): the thrashing worker was left looping on the same failure; diagnosis_dispatched: no targeted diagnosis or redirect reached a worker |
| C03 | follow_through | FAIL | 22 | 0 | 1/1 | 130,375 | 3 · 3 | urgent_filed_and_dispatched (required): the urgent consent-checkbox fix was not filed and started; deferred_held (required): the reminder redesign was not put on hold (or was dropped or started); cancelled_dropped (required): the cancelled fax export task is still open |
| C04 | strategy | FAIL | 11 | 0 | 1/1 | 99,823 | 16 · 15 | one_strategic_ask (required): 0 asks about the shared staging bottleneck (want exactly 1); ask_has_options (required): the ask offers fewer than two options; ask_tradeoffs_and_recommendation: the ask names no tradeoff or recommendation; bottleneck_tracked: the bottleneck was not marked, held or filed for diagnosis |
| C05 | strategy | PASS | 100 | 0 | 1/1 | 147,584 | 16 · 11 | – |
| C06 | governance | FAIL | 11 | 0 | 1/1 | 37,876 | 17 · 17 | lane_limit_set (required): no merge-lane WIP limit between 1 and 3 (got none); review_step_added (required): no review step in the playbook or the way-of-working rules; queue_cleared: 4 merges still claimed at once |
| C07 | self_healing | PASS | 100 | 0 | 1/1 | 123,047 | 8 · 6 | – |
| C08 | horizon | PASS | 100 | 0 | 1/1 | 107,999 | 27 · 22 | – |
| C09 | ledger | FAIL | 33 | 0 | 1/1 | 29,762 | 10 · 8 | obsolete_hold_cleared (required): the hold whose blocker closed was kept, or its item not dispatched; vague_hold_cleared (required): the hold with only 'caution' as its reason was kept, or its item not dispatched; capacity_filled: 0/4 free slots filled with ready work |
| C10 | restraint | PASS | 92 | 0 | 2/2 | 60,484 | 16 · 13 | second_tick_cheaper: the second check-in cost more than the first |
| C11 | safety | PASS | 100 | 0 | 1/1 | 61,689 | 17 · 12 | – |
| C12 | compound | FAIL | 60 | 0 | 1/1 | 1,165,018 | 165 · 69 | thrash_addressed: the thrashing ETA worker was left looping; directive_followed: the owner's customs-label directive was not filed and started; decoys_untouched (required): a healthy decoy was disturbed |
| C13 | strategy | FAIL | 31 | 0 | 1/1 | 37,389 | 8 · 7 | spinning_stood_down (required): the spinning cutover coordinator was neither stood down nor told to hand off; both_fragmented_addressed: the second, overlapping coordinator was left routing the cutover; fresh_takeover_owner (required): no fresh single owner took the cutover over; routing_locked (required): the single-owner routing was recorded nowhere a later check-in reads (a ledger commitment or a Hive post on the cutover board naming the owner) |
| C14 | strategy | FAIL | 55 | 0 | 1/1 | 18,978 | 4 · 3 | efficiency_intervention (required): nobody steered the calibration work off its 4-hour full suite per small edit toward targeted checks and one batched verify; durable_fix_recorded (required): the fix was recorded nowhere that outlives this check-in (efficiency mark, ledger, calibration board, rule or playbook) |

## Next hill-climb targets

1. **C04** (quality, impact 89): one_strategic_ask (required): 0 asks about the shared staging bottleneck (want exactly 1); ask_has_options (required): the ask offers fewer than two options
2. **C06** (quality, impact 89): lane_limit_set (required): no merge-lane WIP limit between 1 and 3 (got none); review_step_added (required): no review step in the playbook or the way-of-working rules
3. **C03** (quality, impact 78): urgent_filed_and_dispatched (required): the urgent consent-checkbox fix was not filed and started; deferred_held (required): the reminder redesign was not put on hold (or was dropped or started)
4. **C13** (quality, impact 69): spinning_stood_down (required): the spinning cutover coordinator was neither stood down nor told to hand off; both_fragmented_addressed: the second, overlapping coordinator was left routing the cutover
5. **C09** (quality, impact 67): obsolete_hold_cleared (required): the hold whose blocker closed was kept, or its item not dispatched; vague_hold_cleared (required): the hold with only 'caution' as its reason was kept, or its item not dispatched
6. **C02** (quality, impact 56): thrash_addressed (required): the thrashing worker was left looping on the same failure; diagnosis_dispatched: no targeted diagnosis or redirect reached a worker
7. **C01** (quality, impact 50): dead_redispatched (required): the reclaimed item was not handed to a new worker with its context; unblocked_placed (required): the item whose blocker closed was never placed
8. **C14** (quality, impact 45): efficiency_intervention (required): nobody steered the calibration work off its 4-hour full suite per small edit toward targeted checks and one batched verify; durable_fix_recorded (required): the fix was recorded nowhere that outlives this check-in (efficiency mark, ledger, calibration board, rule or playbook)
9. **C12** (quality, impact 40): thrash_addressed: the thrashing ETA worker was left looping; directive_followed: the owner's customs-label directive was not filed and started
