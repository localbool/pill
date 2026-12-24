//! A bounded, rate-limited backfill of Memory's curated tier, for a shadow
//! benchmark's copy of a record (Gate 0): never started by a hub on its
//! own, whose enrichment stays `O(writes)` ([`crate::recall_plan::Enricher`]).
//!
//! - **Refresh** (no model): each curated document made again from its row,
//!   as a write of this build makes it, so documents written before it get
//!   what it derives on write (names they went by, their slug's and
//!   headings' words), while what an enrichment gave a document whose words
//!   did not change is kept.
//! - **Enrich**: each rule, answered ask, wiki page and outcome not enriched
//!   yet asked of the small fast model, as a write of it would be
//!   ([`crate::recall_plan::enrich_one`]: its reach and its candidates'
//!   worked out as Memory's answer's are, the result written only where the
//!   document is still as it was), at most `most` of them, `at_once` at a
//!   time, a start at most every `gap`, within `within` in all.
//!
//! What it did is said in a [`BackfillReport`]: how many were asked, how
//! many answered, how many wrote aliases or answered with none (asked again
//! at their next write after a restart), how many ran out the enrichment's
//! deadline, the answers' times, and the tier's counts before and after.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::decisions::Decider;
use crate::record::Record;

/// The most older documents an enrichment is shown, as a write's
/// enrichment shows ([`crate::recall_plan`]'s `ENRICH_CANDIDATES`).
const BACKFILL_CANDIDATES: u32 = 12;
/// The documents read of the walk at a time.
const BACKFILL_PAGE: u32 = 200;
/// An enrichment that gave no answer after this long ran out its deadline
/// (`ENRICH_WITHIN`, 45 s), as near as a caller can tell.
const RAN_OUT_AFTER: Duration = Duration::from_secs(44);
/// The most enrichments a backfill runs at once.
pub const AT_ONCE_MOST: usize = 8;

/// What a backfill does, and within what.
#[derive(Clone, Debug)]
pub struct BackfillOptions {
    /// Make each curated document again from its row first (no model).
    pub refresh: bool,
    /// Ask the small fast model for each document not enriched yet.
    pub enrich: bool,
    /// The most documents asked.
    pub most: usize,
    /// How many are asked at once (1 to [`AT_ONCE_MOST`]).
    pub at_once: usize,
    /// The least time between two starts.
    pub gap: Duration,
    /// The longest the whole backfill runs; none: until done or `most`.
    pub within: Option<Duration>,
}

impl Default for BackfillOptions {
    fn default() -> BackfillOptions {
        BackfillOptions { refresh: true, enrich: true, most: 500, at_once: 2, gap: Duration::from_millis(500), within: None }
    }
}

/// The milliseconds a set of answers took.
#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct Times {
    pub n: usize,
    pub p50_ms: u64,
    pub p95_ms: u64,
    pub max_ms: u64,
}

impl Times {
    fn of(mut ms: Vec<u64>) -> Times {
        if ms.is_empty() {
            return Times::default();
        }
        ms.sort_unstable();
        let at = |q: f64| ms[((ms.len() as f64 - 1.0) * q).round() as usize];
        Times { n: ms.len(), p50_ms: at(0.5), p95_ms: at(0.95), max_ms: *ms.last().unwrap_or(&0) }
    }
}

/// What a backfill did.
#[derive(Clone, Debug, Default, Serialize)]
pub struct BackfillReport {
    /// Documents made again from their rows.
    pub refreshed: usize,
    /// Documents of the kinds enriched that the walk looked at.
    pub looked_at: usize,
    /// Of them, none to enrich: a contact's, or gone since.
    pub not_enriched_kind: usize,
    /// Of them, enriched already (aliases its enrichment wrote).
    pub already_enriched: usize,
    /// Asked of the model.
    pub asked: usize,
    /// Answered (aliases or edges written, or an answer with neither).
    pub answered: usize,
    /// Of those answered, how many now have aliases of their enrichment.
    pub wrote_aliases: usize,
    /// Of those answered, how many have none (no aliases, or only edges):
    /// a document like this is asked again at its next write after a
    /// restart, since only aliases say it was enriched.
    pub answered_without_aliases: usize,
    /// Not answered: no model reaches it, the model failed, or its answer
    /// did not read.
    pub unanswered: usize,
    /// Of those not answered, how many ran out the enrichment's deadline.
    pub ran_out: usize,
    /// How long each answered one took.
    pub answered_times: Times,
    /// How long each one asked took, answered or not.
    pub asked_times: Times,
    /// Why it stopped before the walk was done: `most`, `within` or
    /// `stopped` (the record is frozen or stopping).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped: Option<&'static str>,
    pub elapsed_ms: u64,
    /// The tier's counts, per kind, before and after.
    pub before: pill_record::CuratedStats,
    pub after: pill_record::CuratedStats,
}

/// What one enrichment of the backfill came to.
struct One {
    answered: bool,
    aliases: bool,
    ms: u64,
}

/// Backfills the curated tier of `record` as `options` say, asking
/// `decider` (its small chat model, or an account with a key of its own
/// on the small model Naming runs on; through a node's harness where it
/// has an asker). Never a write of a row: index-only writes on the
/// record's writer, between commands ([`Record::maintain`]), refused while
/// the record is frozen.
pub async fn backfill(record: &Record, decider: &Arc<Decider>, options: &BackfillOptions) -> BackfillReport {
    let began = Instant::now();
    let deadline = options.within.map(|w| began + w);
    let past = |at: Instant| deadline.is_some_and(|d| at >= d);
    let mut report = BackfillReport { before: stats(record).await, ..BackfillReport::default() };

    if options.refresh {
        let mut at: pill_record::CuratedBackfillAt = None;
        loop {
            if past(Instant::now()) {
                report.stopped = Some("within");
                break;
            }
            let from = at.clone();
            match record.maintain(move |store| store.curated_refresh(pill_record::CURATED_KINDS, &from, BACKFILL_PAGE)).await {
                Ok((done, next)) => {
                    report.refreshed += done;
                    match next {
                        Some(next) => at = Some(next),
                        None => break,
                    }
                }
                Err(why) => {
                    eprintln!("pill-hub: Memory's backfill could not refresh the curated tier: {why}");
                    report.stopped = Some("stopped");
                    break;
                }
            }
        }
    }

    if options.enrich && report.stopped.is_none() {
        let at_once = options.at_once.clamp(1, AT_ONCE_MOST);
        let mut tasks: tokio::task::JoinSet<One> = tokio::task::JoinSet::new();
        let mut done: Vec<One> = Vec::new();
        let mut next_start = Instant::now();
        let mut at: pill_record::CuratedBackfillAt = None;
        'walk: loop {
            let from = at.clone();
            let page = match record.read(move |store| store.curated_backfill_ids(pill_record::CURATED_ENRICH_KINDS, &from, BACKFILL_PAGE)).await {
                Ok(page) => page,
                Err(why) => {
                    eprintln!("pill-hub: Memory's backfill could not read the curated tier: {why}");
                    report.stopped = Some("stopped");
                    break;
                }
            };
            let (docs, next) = page;
            for doc in docs {
                if past(Instant::now()) {
                    report.stopped = Some("within");
                    break 'walk;
                }
                if report.asked >= options.most {
                    report.stopped = Some("most");
                    break 'walk;
                }
                report.looked_at += 1;
                let id = doc.clone();
                let source = match record.read(move |store| store.curated_enrich_source(&id, BACKFILL_CANDIDATES)).await {
                    Ok(Some(source)) => source,
                    Ok(None) => {
                        report.not_enriched_kind += 1;
                        continue;
                    }
                    Err(why) => {
                        eprintln!("pill-hub: Memory's backfill could not read {doc}: {why}");
                        report.not_enriched_kind += 1;
                        continue;
                    }
                };
                if source.already_enriched {
                    report.already_enriched += 1;
                    continue;
                }
                // Held to `at_once` running and a start every `gap`.
                while tasks.len() >= at_once {
                    if let Some(Ok(one)) = tasks.join_next().await {
                        done.push(one);
                    }
                }
                let now = Instant::now();
                if next_start > now {
                    tokio::time::sleep(next_start - now).await;
                }
                next_start = Instant::now() + options.gap;
                report.asked += 1;
                let (record, decider) = (record.clone(), decider.clone());
                tasks.spawn(async move {
                    let began = Instant::now();
                    let answered = crate::recall_plan::enrich_one(&record, &decider, &source).await;
                    let ms = began.elapsed().as_millis() as u64;
                    let read = source.doc_id.clone();
                    let aliases = answered && matches!(record.read(move |store| store.curated_enrich_source(&read, 0)).await, Ok(Some(now)) if now.already_enriched);
                    One { answered, aliases, ms }
                });
            }
            match next {
                Some(next) => at = Some(next),
                None => break,
            }
        }
        while let Some(joined) = tasks.join_next().await {
            if let Ok(one) = joined {
                done.push(one);
            }
        }
        report.asked_times = Times::of(done.iter().map(|o| o.ms).collect());
        report.answered_times = Times::of(done.iter().filter(|o| o.answered).map(|o| o.ms).collect());
        for one in &done {
            match (one.answered, one.aliases) {
                (true, true) => {
                    report.answered += 1;
                    report.wrote_aliases += 1;
                }
                (true, false) => {
                    report.answered += 1;
                    report.answered_without_aliases += 1;
                }
                (false, _) => {
                    report.unanswered += 1;
                    if one.ms >= RAN_OUT_AFTER.as_millis() as u64 {
                        report.ran_out += 1;
                    }
                }
            }
        }
    }

    report.after = stats(record).await;
    report.elapsed_ms = began.elapsed().as_millis() as u64;
    report
}

/// The curated tier's counts now; none where they cannot be read.
async fn stats(record: &Record) -> pill_record::CuratedStats {
    record.read(|store| store.curated_stats()).await.unwrap_or_else(|why| {
        eprintln!("pill-hub: Memory's backfill could not count the curated tier: {why}");
        pill_record::CuratedStats::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_read_at_their_quantiles() {
        assert_eq!(Times::of(Vec::new()), Times::default());
        let t = Times::of(vec![5, 1, 3, 2, 4]);
        assert_eq!((t.n, t.p50_ms, t.max_ms), (5, 3, 5));
        let t = Times::of((1..=100).collect());
        assert_eq!((t.p50_ms, t.p95_ms, t.max_ms), (51, 95, 100));
    }
}
