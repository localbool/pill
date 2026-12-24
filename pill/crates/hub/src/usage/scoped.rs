//! A dashboard read from the events, through an [`EventScope`]: what a
//! filter or a split by thread or outcome takes, since the rollups keep no
//! thread. Each range the reply needs (the window, the one before, the
//! rhythm's thirteen weeks, the sliding day) is read in one pass over the
//! events they cover together: through `usage_event_thread_at`, one thread
//! at a time, when the scope keeps a few hundred threads or fewer; else
//! through `usage_event_at`. A scope that keeps no thread reads nothing;
//! one that keeps every event (a split alone) reads its window alone, the
//! rest from the rollups.
//!
//! Each event is placed in its bucket by its own instant in the zone asked
//! for (never approximate) and valued at its day's rates: the UTC day for
//! an hour grain, as the hour rollups are, else the hub's day, as the day
//! rollups are. The threads and outcomes a reply names are numbered by the
//! reply alone, from 1 in the order of their names ([`Names`]).

use super::*;

/// The most threads read one at a time through `usage_event_thread_at`:
/// more are read through `usage_event_at`, each event checked.
pub(super) const THREADS_BY_INDEX_MOST: usize = 500;

/// How the events of one thread are read: through `usage_event_thread_at`.
pub(crate) const BY_THREAD: &str = "SELECT at_ms, model, harness, role, project, tier, provider, 1, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms, thread FROM usage_event WHERE thread = ?1 AND at_ms >= ?2 AND at_ms < ?3";
/// How the events of a range are read: through `usage_event_at`.
pub(crate) const BY_RANGE: &str = "SELECT at_ms, model, harness, role, project, tier, provider, 1, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms, thread FROM usage_event WHERE at_ms >= ?1 AND at_ms < ?2";

/// Names numbered by the reply that holds them.
#[derive(Default)]
pub(super) struct Names {
    ids: HashMap<String, u32>,
    names: Vec<String>,
}

impl Names {
    /// The name's number as it is met, from 1.
    pub(super) fn id(&mut self, name: &str) -> u32 {
        if let Some(id) = self.ids.get(name) {
            return *id;
        }
        self.names.push(name.to_owned());
        let id = self.names.len() as u32;
        self.ids.insert(name.to_owned(), id);
        id
    }

    /// Each number as met to its number in the reply (1, 2... in the order
    /// of the names): `order[met - 1]`.
    pub(super) fn order(&self) -> Vec<u32> {
        let mut by_name: Vec<usize> = (0..self.names.len()).collect();
        by_name.sort_by(|a, b| self.names[*a].cmp(&self.names[*b]));
        let mut order = vec![0; self.names.len()];
        for (rank, at) in by_name.into_iter().enumerate() {
            order[at] = rank as u32 + 1;
        }
        order
    }

    /// `[[id, name], ...]` by the reply's numbers.
    pub(super) fn dims(&self, order: &[u32]) -> Vec<Json> {
        let mut rows: Vec<(u32, &str)> = self.names.iter().enumerate().map(|(at, name)| (order[at], name.as_str())).collect();
        rows.sort_unstable();
        rows.into_iter().map(|(id, name)| json!([id, name])).collect()
    }
}

/// Renumbers a map's keys by `order` (see [`Names::order`]).
fn renumber<V>(map: &mut FxMap<u32, V>, order: &[u32]) {
    let old = std::mem::take(map);
    for (id, value) in old {
        let id = order.get((id as usize).wrapping_sub(1)).copied().unwrap_or(id);
        map.insert(id, value);
    }
}

/// What a read through the events folds to: each part taken once by the
/// dashboard's build.
pub(super) struct Folds {
    pub(super) fold: Option<Fold>,
    pub(super) prior: Option<Fold>,
    pub(super) rhythm: Option<Fold>,
    pub(super) sliding: Option<Fold>,
    pub(super) threads: Names,
    pub(super) outcomes: Names,
    pub(super) thread_order: Vec<u32>,
    pub(super) outcome_order: Vec<u32>,
    /// The instants the window was read from and to.
    pub(super) from: i64,
    pub(super) to: i64,
}

/// The instants a window is read over from the events: a custom one's own,
/// to the millisecond; else its buckets'.
pub(super) fn bounds(range: UsageRange, window: &Window) -> (i64, i64) {
    match range {
        UsageRange::Custom { from, to } => custom_bounds(from, to),
        _ => (window.from_ms, window.to_ms),
    }
}

/// The day an event is valued at in a window of this grain: the UTC day for
/// hours, as the hour rollups are; else the hub's day, as the day rollups.
fn price_day(grain: Grain, hub: &Zone, at_ms: i64) -> i32 {
    match grain {
        Grain::Hour => at_ms.div_euclid(DAY_MS) as i32,
        _ => hub.day(at_ms),
    }
}

/// The bucket of `window` an instant is in, in `zone`.
fn bucket_of(window: &Window, zone: &Zone, at_ms: i64) -> Option<usize> {
    let bucket = match window.grain {
        Grain::Hour => at_ms.div_euclid(HOUR_MS),
        Grain::Day => zone.day(at_ms) as i64,
        Grain::Week => week_of(zone.day(at_ms)) as i64,
    };
    let idx = bucket - window.from;
    (idx >= 0 && (idx as usize) < window.len()).then_some(idx as usize)
}

/// Ranges merged where they meet or overlap, oldest first.
fn merged(mut ranges: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    ranges.retain(|(from, to)| from < to);
    ranges.sort_unstable();
    let mut out: Vec<(i64, i64)> = Vec::with_capacity(ranges.len());
    for (from, to) in ranges {
        match out.last_mut() {
            Some(last) if from <= last.1 => last.1 = last.1.max(to),
            _ => out.push((from, to)),
        }
    }
    out
}

/// The events of `ranges` a scope may keep, each with its thread: one
/// thread at a time when the scope keeps few enough, else every event.
pub(super) fn scan_scoped(tx: &Transaction, ranges: &[(i64, i64)], scope: &EventScope, f: &mut dyn FnMut(i64, Row, Option<&str>)) -> rusqlite::Result<()> {
    if scope.matches_nothing() {
        return Ok(());
    }
    let one_by_one: Option<Vec<&String>> = scope.include_threads.as_ref().filter(|only| only.len() <= THREADS_BY_INDEX_MOST).map(|only| {
        let mut sorted: Vec<&String> = only.iter().filter(|t| scope.lets(Some(t.as_str()))).collect();
        sorted.sort_unstable();
        sorted
    });
    let mut each = |row: &rusqlite::Row<'_>| -> rusqlite::Result<()> {
        let (at_ms, event) = raw_row(row)?;
        let thread = match row.get_ref(15)? {
            rusqlite::types::ValueRef::Text(text) => std::str::from_utf8(text).ok(),
            _ => None,
        };
        if scope.lets(thread) {
            f(at_ms, event, thread);
        }
        Ok(())
    };
    match one_by_one {
        Some(threads) => {
            let mut stmt = tx.prepare_cached(BY_THREAD)?;
            for thread in threads {
                for (from, to) in ranges {
                    let mut rows = stmt.query(params![thread, from, to])?;
                    while let Some(row) = rows.next()? {
                        each(row)?;
                    }
                }
            }
        }
        None => {
            let mut stmt = tx.prepare_cached(BY_RANGE)?;
            for (from, to) in ranges {
                let mut rows = stmt.query(params![from, to])?;
                while let Some(row) = rows.next()? {
                    each(row)?;
                }
            }
        }
    }
    Ok(())
}

/// Folds every part of a dashboard from the events, in one pass: the
/// window (`full`), the one before it, the rhythm's days in the hub's zone
/// and, for 24 h, the sliding day.
///
/// The window before is read only while all of it is still kept (from
/// `events_cut` on): one cut short is none (`prior` stays `None`), never
/// a smaller sum told as the change. A scope that keeps every event
/// ([`EventScope::is_unfiltered`], a split alone) reads the window (and
/// the sliding day) alone: its window before, rhythm and streak are the
/// rollups' own, the same with or without the split, and as long as they.
#[allow(clippy::too_many_arguments)]
pub(super) fn fold_events(tx: &Transaction, ask: &Ask, ctx: &Context, zone: &Zone, window: &Window, rhythm_window: &Window, scope: &EventScope, allowed: &Allowed, pricer: &mut Pricer, group: u8, events_cut: i64) -> rusqlite::Result<Folds> {
    let (from, to) = bounds(ask.range, window);
    let mut fold = Fold::new(window.len(), group);
    fold.scoped = true;
    let split_alone = scope.is_unfiltered();
    // The window before: as long, just before it; none for all of it, nor
    // where its events were cut.
    let before: Option<(i64, i64)> = match ask.range {
        _ if split_alone => None,
        UsageRange::All => None,
        UsageRange::Custom { .. } => Some((from - (to - from), from)),
        _ => {
            let before = window.prior(zone);
            Some((before.from_ms, before.to_ms))
        }
    };
    let before = before.filter(|(before, _)| *before >= events_cut);
    let mut prior = before.map(|_| Fold::sums_only(1, group));
    let rhythm_span = (!split_alone).then_some((rhythm_window.from_ms, rhythm_window.to_ms));
    let mut rhythm = rhythm_span.map(|_| Fold::sums_only(rhythm_window.len(), group));
    let sliding_span = (ask.range == UsageRange::H24).then(|| (ask.now - DAY_MS, ask.now));
    let mut sliding = sliding_span.map(|_| Fold::sums_only(1, group));
    let (mut threads, mut outcomes) = (Names::default(), Names::default());

    let mut ranges = vec![(from, to)];
    ranges.extend(rhythm_span);
    ranges.extend(before);
    ranges.extend(sliding_span);
    let ranges = merged(ranges);
    let within = |span: (i64, i64), at: i64| at >= span.0 && at < span.1;
    let hub = ctx.zone;
    scan_scoped(tx, &ranges, scope, &mut |at_ms, mut row, thread| {
        if !allowed.lets(&row) {
            return;
        }
        if within((from, to), at_ms) {
            if let Some(idx) = bucket_of(window, zone, at_ms) {
                let mut placed = row;
                placed.idx = idx;
                placed.day = price_day(window.grain, hub, at_ms);
                placed.thread = threads.id(thread.unwrap_or(""));
                placed.outcome = outcomes.id(scope.outcome_of(thread));
                fold_row(&mut fold, pricer, &placed);
            }
        }
        if let (Some(span), Some(prior)) = (before, prior.as_mut()) {
            if within(span, at_ms) {
                row.idx = 0;
                row.day = price_day(window.grain, hub, at_ms);
                fold_row(prior, pricer, &row);
            }
        }
        if let (Some(span), Some(rhythm)) = (rhythm_span, rhythm.as_mut()) {
            if within(span, at_ms) {
                if let Some(idx) = bucket_of(rhythm_window, hub, at_ms) {
                    row.idx = idx;
                    row.day = hub.day(at_ms);
                    fold_row(rhythm, pricer, &row);
                }
            }
        }
        if let (Some(span), Some(sliding)) = (sliding_span, sliding.as_mut()) {
            if within(span, at_ms) {
                row.idx = 0;
                row.day = at_ms.div_euclid(DAY_MS) as i32;
                fold_row(sliding, pricer, &row);
            }
        }
    })?;

    // The reply's own numbers, in the order of the names.
    let (thread_order, outcome_order) = (threads.order(), outcomes.order());
    renumber(&mut fold.by[kind_at(THREAD)], &thread_order);
    renumber(&mut fold.by[kind_at(OUTCOME)], &outcome_order);
    let order = match group {
        THREAD => Some(&thread_order),
        OUTCOME => Some(&outcome_order),
        _ => None,
    };
    if let Some(order) = order {
        renumber(&mut fold.usd, order);
        renumber(&mut fold.tokens, order);
    }
    Ok(Folds { fold: Some(fold), prior, rhythm, sliding, threads, outcomes, thread_order, outcome_order, from, to })
}

/// The first week of all of it, read from the events: where the oldest
/// event kept is, in `zone`.
pub(super) fn first_event_week(tx: &Transaction, zone: &Zone) -> rusqlite::Result<Option<i64>> {
    let first: Option<i64> = tx.query_row("SELECT MIN(at_ms) FROM usage_event", [], |row| row.get(0))?;
    Ok(first.map(|at| week_of(zone.day(at)) as i64))
}

/// One thread's sums, or one of its models'.
#[derive(Default)]
struct Spent {
    acc: Acc,
    estimated_usd: f64,
    first: Option<i64>,
    last: Option<i64>,
}

impl Spent {
    fn add(&mut self, at_ms: i64, row: &Row, priced: Option<&Value>, estimated: bool) {
        self.acc.add(row, priced);
        if let (Some(v), true) = (priced, estimated) {
            self.estimated_usd += v.total();
        }
        self.first = Some(self.first.map_or(at_ms, |f| f.min(at_ms)));
        self.last = Some(self.last.map_or(at_ms, |l| l.max(at_ms)));
    }

    /// Its sums as told: `usd` is what its models' cents add up to, as the
    /// dashboard's totals are.
    fn json(&self, usd: f64) -> Map<String, Json> {
        let (acc, t) = (&self.acc, &self.acc.tokens);
        let mut out = Map::new();
        for (key, value) in [
            ("events", json!(acc.events)),
            ("input", json!(t.input)),
            ("output", json!(t.output)),
            ("reasoning", json!(t.reasoning)),
            ("cacheRead", json!(t.cache_read)),
            ("cacheWriteShort", json!(t.cache_write_short)),
            ("cacheWriteLong", json!(t.cache_write_long)),
            ("cacheWrite", json!(t.cache_write_short + t.cache_write_long)),
            ("tokens", json!(t.total())),
            ("genMs", json!(acc.gen_ms)),
            ("usd", json!(cents(usd))),
            ("usdSaved", json!(cents(acc.value.saved))),
            ("unpricedTokens", json!(acc.unpriced)),
            ("estimatedUsd", json!(cents(self.estimated_usd))),
        ] {
            out.insert(key.into(), value);
        }
        out
    }
}

impl Reader {
    /// What each thread asked for spent over a window, from the events
    /// (one seek of `usage_event_thread_at` a thread), each event valued at
    /// the hub's day it is in, as the dashboard values a day: in the order
    /// asked, a thread with none among them.
    pub fn thread_usage(&mut self, ask: &ThreadAsk, book: &Book, hub: &Zone) -> rusqlite::Result<Json> {
        let tx = self.conn.transaction()?;
        let watermark: u64 = tx.query_row("SELECT seq FROM sqlite_sequence WHERE name = 'usage_event'", [], |row| row.get::<_, i64>(0)).optional()?.unwrap_or(0).max(0) as u64;
        let zone = ask.tz.as_deref().and_then(Zone::parse).unwrap_or_else(|| hub.clone());
        let events_cut = events_cut(&tx)?;
        let (from, to) = match ask.range {
            UsageRange::All => (i64::MIN, i64::MAX),
            range => bounds(range, &window_of(range, &zone, ask.now, None)),
        };
        let dims = Dims::load(&tx)?;
        let allowed: Option<HashSet<u32>> = ask.projects.as_ref().map(|keys| keys.iter().flat_map(|key| dims.ids(dim::PROJECT, std::slice::from_ref(key))).collect());
        let mut pricer = Pricer::new(book, &dims);
        let mut told = Vec::with_capacity(ask.threads.len());
        let mut totals = Spent::default();
        // By model across every thread: the totals' dollars are what each
        // model's cents add up to, as the dashboard's are.
        let mut total_by_model: FxMap<u32, f64> = FxMap::default();
        {
            let mut stmt = tx.prepare_cached(BY_THREAD)?;
            for thread in &ask.threads {
                let mut spent = Spent::default();
                let mut by_model: FxMap<u32, Spent> = FxMap::default();
                let mut rows = stmt.query(params![thread, from, to])?;
                while let Some(row) = rows.next()? {
                    let (at_ms, mut row) = raw_row(row)?;
                    if allowed.as_ref().is_some_and(|ids| !ids.contains(&row.project)) {
                        continue;
                    }
                    row.day = hub.day(at_ms);
                    let priced = pricer.value(&row);
                    let estimated = priced.is_some() && pricer.estimated(row.model);
                    spent.add(at_ms, &row, priced.as_ref(), estimated);
                    totals.add(at_ms, &row, priced.as_ref(), estimated);
                    by_model.entry(row.model).or_default().add(at_ms, &row, priced.as_ref(), estimated);
                    *total_by_model.entry(row.model).or_default() += priced.map_or(0.0, |v| v.total());
                }
                let mut models: Vec<(u32, Spent)> = by_model.into_iter().collect();
                models.sort_by(|a, b| b.1.acc.value.total().total_cmp(&a.1.acc.value.total()).then(b.1.acc.tokens.total().cmp(&a.1.acc.tokens.total())).then(dims.name(a.0).cmp(dims.name(b.0))));
                let usd: f64 = models.iter().map(|(_, m)| cents(m.acc.value.total())).sum();
                let mut entry = Map::new();
                entry.insert("thread".into(), json!(thread));
                entry.extend(spent.json(usd));
                entry.insert("firstAt".into(), json!(spent.first));
                entry.insert("lastAt".into(), json!(spent.last));
                let by_model: Vec<Json> = models
                    .iter()
                    .map(|(model, m)| {
                        let mut row = Map::new();
                        row.insert("model".into(), json!(dims.name(*model)));
                        row.extend(m.json(m.acc.value.total()));
                        row.remove("genMs");
                        row.remove("estimatedUsd");
                        Json::Object(row)
                    })
                    .collect();
                entry.insert("byModel".into(), Json::Array(by_model));
                told.push(Json::Object(entry));
            }
        }
        let bounded = |at: i64| (at != i64::MIN && at != i64::MAX).then_some(at);
        Ok(json!({
            "v": 1,
            "asOf": ask.now,
            "watermark": watermark,
            "priceBook": book.version,
            "pricesAsOf": book.fetched,
            "tz": zone.name(),
            "range": {
                "name": range_name(ask.range),
                "from": bounded(from),
                "to": bounded(to),
                "eventsCut": bounded(events_cut),
                "complete": from >= events_cut,
            },
            "totals": Json::Object(totals.json(total_by_model.values().map(|usd| cents(*usd)).sum())),
            "threads": told,
        }))
    }
}
