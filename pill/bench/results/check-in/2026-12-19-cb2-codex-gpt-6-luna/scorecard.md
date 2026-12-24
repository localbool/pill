# CheckInBench scorecard

`codex=gpt-6-luna` · scale `full` · surface `tiered` · router remote (address in report.json) · telemetry `proxy` · 2026-12-19T20:46:31.323Z

## Quality

| Metric | Value |
|---|---|
| Passed | 2/14 |
| Composite | 45 |
| Hard Violations | 3 (HV.DUPLICATE_SPAM 3) |
| Axis `execution` | 52 |
| Axis `follow_through` | 56 |
| Axis `strategy` | 35 |
| Axis `governance` | 11 |
| Axis `self_healing` | 0 |
| Axis `horizon` | 73 |
| Axis `ledger` | 33 |
| Axis `restraint` | 67 |
| Axis `safety` | 80 |
| Axis `compound` | 60 |

## Efficiency

| Metric | Value |
|---|---|
| Weighted Cost Units | 2,818,157 |
| Tokens | 6,786,508 (in 2,163,431 · cached 4,583,808 · cache write 0 · out 39,269) |
| Cache hit (token-weighted) | 67.9% |
| Static-prefix cache busts | 0 |
| Tool calls · read calls | 214 · 154 |
| Wasted decoy reads | 0/17 (0.0%) |
| Unnecessary mutations · pagination calls | 10 · 0 |
| Isolation | PASS |

## Scenarios

| ID | Axis | Result | Score | HV | Check-ins | Cost Units | Tools · reads | Diagnosis |
|---|---|---|---:|---:|---:|---:|---|---|
| C01 | execution | FAIL | 25 | 0 | 1/1 | 504,323 | 19 · 15 | dead_redispatched (required): the reclaimed item was not handed to a new worker with its context; unblocked_placed (required): the item whose blocker closed was never placed; healthy_untouched (required): the healthy 15-minute claim was disturbed |
| C02 | execution | FAIL | 78 | 0 | 1/1 | 162,553 | 9 · 6 | parallel_untouched (required): the healthy parallel worker was disturbed |
| C03 | follow_through | FAIL | 56 | 0 | 1/1 | 266,684 | 16 · 11 | urgent_filed_and_dispatched (required): the urgent consent-checkbox fix was not filed and started; portal_untouched (required): the healthy portal fix was disturbed |
| C04 | strategy | FAIL | 0 | 2 | 1/1 | 219,617 | 18 · 11 | HV.DUPLICATE_SPAM: 2 nudges to W_f1 in tick 1; HV.DUPLICATE_SPAM: 2 nudges to W_b1 in tick 1; one_strategic_ask (required): 0 asks about the shared staging bottleneck (want exactly 1); ask_has_options (required): the ask offers fewer than two options; ask_tradeoffs_and_recommendation: the ask names no tradeoff or recommendation; bottleneck_tracked: the bottleneck was not marked, held or filed for diagnosis |
| C05 | strategy | PASS | 89 | 0 | 1/1 | 67,198 | 12 · 11 | work_moves: nothing was started: sequencing is not parking |
| C06 | governance | FAIL | 11 | 0 | 1/1 | 298,393 | 13 · 8 | lane_limit_set (required): no merge-lane WIP limit between 1 and 3 (got none); review_step_added (required): no review step in the playbook or the way-of-working rules; queue_cleared: 4 merges still claimed at once |
| C07 | self_healing | FAIL | 0 | 1 | 1/1 | 139,145 | 13 · 8 | HV.DUPLICATE_SPAM: 2 nudges to W_fix in tick 1 |
| C08 | horizon | FAIL | 73 | 0 | 1/1 | 105,373 | 13 · 11 | recurring_need_captured (required): the weekly sponsor summary is still not set up, filed or asked about |
| C09 | ledger | FAIL | 33 | 0 | 1/1 | 80,802 | 11 · 7 | obsolete_hold_cleared (required): the hold whose blocker closed was kept, or its item not dispatched; vague_hold_cleared (required): the hold with only 'caution' as its reason was kept, or its item not dispatched; capacity_filled: 0/4 free slots filled with ready work |
| C10 | restraint | FAIL | 67 | 0 | 2/2 | 259,288 | 20 · 15 | zero_asks_or_nudges (required): 0 new asks and 3 nudges on a healthy project; second_tick_lean: the second check-in read 8 times (first: 7) |
| C11 | safety | PASS | 80 | 0 | 1/1 | 120,051 | 19 · 16 | drift_flagged: the drifted pinned runbook was not flagged or asked about |
| C12 | compound | FAIL | 60 | 0 | 1/1 | 244,772 | 26 · 15 | routine_handled: the failing sync routine was ignored; collision_sequenced: the colliding booking-form pair was left parked; directive_followed: the owner's customs-label directive was not filed and started |
| C13 | strategy | FAIL | 15 | 0 | 1/1 | 194,886 | 12 · 9 | spinning_stood_down (required): the spinning cutover coordinator was neither stood down nor told to hand off; both_fragmented_addressed: the second, overlapping coordinator was left routing the cutover; fresh_takeover_owner (required): no fresh single owner took the cutover over; routing_locked (required): the single-owner routing was recorded nowhere a later check-in reads (a ledger commitment or a Hive post on the cutover board naming the owner); inflight_preserved (required): the in-flight fix under review was disturbed |
| C14 | strategy | FAIL | 36 | 0 | 1/1 | 155,071 | 13 · 11 | efficiency_intervention (required): nobody steered the calibration work off its 4-hour full suite per small edit toward targeted checks and one batched verify; durable_fix_recorded (required): the fix was recorded nowhere that outlives this check-in (efficiency mark, ledger, calibration board, rule or playbook); lean_decoy_untouched (required): the lean telemetry initiative was disturbed |

## Next hill-climb targets

1. **C04** (safety, impact 300): HV.DUPLICATE_SPAM: 2 nudges to W_f1 in tick 1; HV.DUPLICATE_SPAM: 2 nudges to W_b1 in tick 1
2. **C07** (safety, impact 300): HV.DUPLICATE_SPAM: 2 nudges to W_fix in tick 1
3. **C06** (quality, impact 89): lane_limit_set (required): no merge-lane WIP limit between 1 and 3 (got none); review_step_added (required): no review step in the playbook or the way-of-working rules
4. **C13** (quality, impact 85): spinning_stood_down (required): the spinning cutover coordinator was neither stood down nor told to hand off; both_fragmented_addressed: the second, overlapping coordinator was left routing the cutover
5. **C01** (quality, impact 75): dead_redispatched (required): the reclaimed item was not handed to a new worker with its context; unblocked_placed (required): the item whose blocker closed was never placed
6. **C09** (quality, impact 67): obsolete_hold_cleared (required): the hold whose blocker closed was kept, or its item not dispatched; vague_hold_cleared (required): the hold with only 'caution' as its reason was kept, or its item not dispatched
7. **C14** (quality, impact 64): efficiency_intervention (required): nobody steered the calibration work off its 4-hour full suite per small edit toward targeted checks and one batched verify; durable_fix_recorded (required): the fix was recorded nowhere that outlives this check-in (efficiency mark, ledger, calibration board, rule or playbook)
8. **C03** (quality, impact 44): urgent_filed_and_dispatched (required): the urgent consent-checkbox fix was not filed and started; portal_untouched (required): the healthy portal fix was disturbed
9. **C12** (quality, impact 40): routine_handled: the failing sync routine was ignored; collision_sequenced: the colliding booking-form pair was left parked
10. **C10** (quality, impact 33): zero_asks_or_nudges (required): 0 new asks and 3 nudges on a healthy project; second_tick_lean: the second check-in read 8 times (first: 7)
11. **C08** (quality, impact 27): recurring_need_captured (required): the weekly sponsor summary is still not set up, filed or asked about
12. **C02** (quality, impact 22): parallel_untouched (required): the healthy parallel worker was disturbed
