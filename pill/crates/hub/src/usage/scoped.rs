//! A dashboard read from the events, through an [`EventScope`]: what a
//! filter or a split by thread or outcome takes, since the rollups keep no
//! thread. Each range the reply needs (the window, the one before, the
//! rhythm's thirteen weeks, the sliding day) is read in one pass over the
//! events they cover together: through `usage_event_thread_at`, one thread
//! at a time, when the scope keeps a few hundred threads or fewer; else
//! through `usage_event_project_at`, one project at a time, when the filter
//! keeps to a few; else through `usage_event_at`. A scope that keeps no
//! thread, or a filter that keeps no project, reads nothing; a scope that
//! keeps every event (a split alone) reads its window alone, the rest from
//! the rollups.
//!
//! A scope that only leaves threads out (a thread caller's: the threads it
//! does not see) takes most of the rhythm from the day rollups, less the
//! events of the threads it leaves out ([`rhythm_from_days`]): the same sums
//! as reading thirteen weeks of events, each checked, at the cost of the
//! few that are left out.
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

/// How the events of one project are read: through `usage_event_project_at`.
pub(crate) const BY_PROJECT_RANGE: &str = "SELECT at_ms, model, harness, role, project, tier, provider, 1, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms, thread FROM usage_event WHERE project = ?1 AND at_ms >= ?2 AND at_ms < ?3";

/// The most projects read one at a time through `usage_event_project_at`.
pub(crate) const PROJECTS_BY_INDEX_MOST: usize = 64;

/// Up to this many events, the rhythm is read from them: too few for the
/// day rollups to be worth netting.
const RHYTHM_EVENTS_MOST: i64 = 20_000;

/// The first thread that has an event, and the next after one: a seek each
/// of `usage_event_thread_at`, never a read of the events.
pub(crate) const FIRST_THREAD: &str = "SELECT MIN(thread) FROM usage_event WHERE thread IS NOT NULL";
pub(crate) const NEXT_THREAD: &str = "SELECT MIN(thread) FROM usage_event WHERE thread > ?1";
/// How many events a thread, a project or everything has in a range: each
/// counted in its index alone.
pub(crate) const COUNT_BY_THREAD: &str = "SELECT COUNT(*) FROM usage_event WHERE thread = ?1 AND at_ms >= ?2 AND at_ms < ?3";
pub(crate) const COUNT_BY_PROJECT: &str = "SELECT COUNT(*) FROM usage_event WHERE project = ?1 AND at_ms >= ?2 AND at_ms < ?3";
pub(crate) const COUNT_BY_RANGE: &str = "SELECT COUNT(*) FROM usage_event WHERE at_ms >= ?1 AND at_ms < ?2";
/// The same of one project alone, through `usage_event_project_thread_at`:
/// its threads, how many events one has there, and those events. What a
/// thread has in other projects is never come to.
pub(crate) const FIRST_THREAD_IN: &str = "SELECT MIN(thread) FROM usage_event WHERE project = ?1 AND thread IS NOT NULL";
pub(crate) const NEXT_THREAD_IN: &str = "SELECT MIN(thread) FROM usage_event WHERE project = ?1 AND thread > ?2";
pub(crate) const COUNT_BY_PROJECT_THREAD: &str = "SELECT COUNT(*) FROM usage_event WHERE project = ?1 AND thread = ?2 AND at_ms >= ?3 AND at_ms < ?4";
pub(crate) const BY_PROJECT_THREAD: &str = "SELECT at_ms, model, harness, role, project, tier, provider, 1, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms, thread FROM usage_event WHERE project = ?1 AND thread = ?2 AND at_ms >= ?3 AND at_ms < ?4";

/// Holds a test's reads to one way of reading the rhythm, and says which
/// way the last one took.
#[cfg(test)]
pub(crate) mod rhythm_way {
    use std::cell::Cell;
    thread_local! {
        /// From the days (`true`) wherever they can tell it, or from the
        /// events alone; `None`, the cheaper as it is judged.
        pub(crate) static HELD_TO: Cell<Option<bool>> = const { Cell::new(None) };
        pub(crate) static FROM_DAYS: Cell<bool> = const { Cell::new(false) };
    }
}

/// Which way a test holds the rhythm to; none otherwise.
fn rhythm_held_to() -> Option<bool> {
    #[cfg(test)]
    return rhythm_way::HELD_TO.get();
    #[cfg(not(test))]
    None
}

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

/// Every event of `ranges` as a row of [`BY_RANGE`]: of the projects given
/// (dim ids) one at a time when they are few enough, of none when none is;
/// else every event, whatever its project.
pub(super) fn each_event(tx: &Transaction, ranges: &[(i64, i64)], projects: Option<&[u32]>, f: &mut dyn FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<()>) -> rusqlite::Result<()> {
    match projects {
        Some([]) => {}
        Some(projects) if projects.len() <= PROJECTS_BY_INDEX_MOST => {
            let mut stmt = tx.prepare_cached(BY_PROJECT_RANGE)?;
            for project in projects {
                for (from, to) in ranges {
                    let mut rows = stmt.query(params![project, from, to])?;
                    while let Some(row) = rows.next()? {
                        f(row)?;
                    }
                }
            }
        }
        _ => {
            let mut stmt = tx.prepare_cached(BY_RANGE)?;
            for (from, to) in ranges {
                let mut rows = stmt.query(params![from, to])?;
                while let Some(row) = rows.next()? {
                    f(row)?;
                }
            }
        }
    }
    Ok(())
}

/// The events of `ranges` a scope may keep, each with its thread: one
/// thread at a time when the scope keeps few enough; else those of the
/// projects given, or every event ([`each_event`]).
pub(super) fn scan_scoped(tx: &Transaction, ranges: &[(i64, i64)], scope: &EventScope, projects: Option<&[u32]>, f: &mut dyn FnMut(i64, Row, Option<&str>)) -> rusqlite::Result<()> {
    if scope.matches_nothing() || projects.is_some_and(<[u32]>::is_empty) {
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
    let Some(threads) = one_by_one else {
        return each_event(tx, ranges, projects, &mut each);
    };
    let mut stmt = tx.prepare_cached(BY_THREAD)?;
    for thread in threads {
        for (from, to) in ranges {
            let mut rows = stmt.query(params![thread, from, to])?;
            while let Some(row) = rows.next()? {
                each(row)?;
            }
        }
    }
    Ok(())
}

/// A thread a scope leaves out, with the project it has events in when the
/// read is kept to some (each such pair), else none (its events anywhere).
type LeftOut = (Option<u32>, String);

/// The threads with an event that a scope leaves out, whoever they are: one
/// it names, or one the caller does not see (sealed off, held, removed, or
/// that the record never had). Told by the events' own threads, so none is
/// missed for being unknown to the record; and of the projects given alone,
/// so what is left out elsewhere costs nothing.
fn threads_left_out(tx: &Transaction, scope: &EventScope, projects: Option<&[u32]>) -> rusqlite::Result<Vec<LeftOut>> {
    let mut out = Vec::new();
    match projects {
        Some(projects) => {
            let (mut first, mut next) = (tx.prepare_cached(FIRST_THREAD_IN)?, tx.prepare_cached(NEXT_THREAD_IN)?);
            for project in projects {
                let mut at: Option<String> = first.query_row([project], |row| row.get(0))?;
                while let Some(thread) = at {
                    at = next.query_row(params![project, thread], |row| row.get(0))?;
                    if !scope.lets(Some(&thread)) {
                        out.push((Some(*project), thread));
                    }
                }
            }
        }
        None => {
            let mut at: Option<String> = tx.prepare_cached(FIRST_THREAD)?.query_row([], |row| row.get(0))?;
            let mut next = tx.prepare_cached(NEXT_THREAD)?;
            while let Some(thread) = at {
                at = next.query_row([&thread], |row| row.get(0))?;
                if !scope.lets(Some(&thread)) {
                    out.push((None, thread));
                }
            }
        }
    }
    Ok(out)
}

/// The rhythm's days as the day rollups have them, less what a scope leaves
/// out ([`rhythm_from_days`]).
struct Days {
    /// Each on its day. A row with no provider (0) had events left out of
    /// it, and names none: which of them the one it was kept with came
    /// from cannot be told.
    rows: Vec<Row>,
    /// The instant the first of these days begins: what is before it (days
    /// whose events were cut, in whole or in part, or that were kept in an
    /// older zone) is the events' to tell.
    from: i64,
}

/// The rhythm's days from the day rollups, less the events of the threads
/// the scope leaves out.
///
/// None when the events are to be read instead: a scope kept to some
/// threads; a filter by provider, which a rollup does not keep apart (it is
/// kept with the provider of the first event it was made of); few events in
/// all; more left out than there are to read; or an event left out that the
/// rollups do not hold as it is (they are being made again), since nothing
/// of a thread left out may be told.
#[allow(clippy::too_many_arguments)]
fn rhythm_from_days(tx: &Transaction, hub: &Zone, window: &Window, scope: &EventScope, allowed: &Allowed, projects: Option<&[u32]>, pricer: &Pricer, events_cut: i64) -> rusqlite::Result<Option<Days>> {
    let held_to = rhythm_held_to();
    if scope.include_threads.is_some() || projects.is_some_and(<[u32]>::is_empty) || held_to == Some(false) || allowed.names(dim::PROVIDER) {
        return Ok(None);
    }
    // Events given new tiers, their rollups not yet made again: an event
    // left out could be taken from another's sums, its own told. So too
    // where the days are another zone's than the one read in.
    if crate::usage::meta(tx, crate::usage::ROLLUPS_STALE)?.is_some() || crate::usage::meta(tx, "rollup_tz")?.as_deref() != Some(hub.name()) {
        return Ok(None);
    }
    // The first day every event of which is kept, on the day the hub's zone
    // has it on.
    let frontier = crate::usage::ingest::frontier(tx)?;
    let whole = |day: i64| {
        let start = hub.day_start_ms(day as i32);
        start >= events_cut && start >= frontier.0 && day > frontier.1
    };
    let Some(first) = (window.from..=window.to).find(|day| whole(*day)) else { return Ok(None) };
    let (from, to) = (hub.day_start_ms(first as i32), window.to_ms);

    let projects = projects.filter(|projects| projects.len() <= PROJECTS_BY_INDEX_MOST);
    let events: i64 = match projects {
        Some(projects) => {
            let mut count = tx.prepare_cached(COUNT_BY_PROJECT)?;
            projects.iter().map(|project| count.query_row(params![project, from, to], |row| row.get::<_, i64>(0))).sum::<rusqlite::Result<i64>>()?
        }
        None => tx.prepare_cached(COUNT_BY_RANGE)?.query_row(params![from, to], |row| row.get(0))?,
    };
    if held_to.is_none() && events <= RHYTHM_EVENTS_MOST {
        return Ok(None);
    }
    let left_out = threads_left_out(tx, scope, projects)?;
    let (mut count, mut count_in) = (tx.prepare_cached(COUNT_BY_THREAD)?, tx.prepare_cached(COUNT_BY_PROJECT_THREAD)?);
    let mut held: i64 = 0;
    for (project, thread) in &left_out {
        held += match project {
            Some(project) => count_in.query_row(params![project, thread, from, to], |row| row.get::<_, i64>(0))?,
            None => count.query_row(params![thread, from, to], |row| row.get::<_, i64>(0))?,
        };
        if held_to.is_none() && held >= events {
            return Ok(None);
        }
    }

    // What is left out, by day and key, as the rollups would hold it.
    #[allow(clippy::type_complexity)]
    let mut less: FxMap<(i64, (u32, u32, u32, u32, u8)), [i64; 8]> = FxMap::default();
    let (mut read, mut read_in) = (tx.prepare_cached(BY_THREAD)?, tx.prepare_cached(BY_PROJECT_THREAD)?);
    for (project, thread) in &left_out {
        let mut rows = match project {
            Some(project) => read_in.query(params![project, thread, from, to])?,
            None => read.query(params![thread, from, to])?,
        };
        while let Some(row) = rows.next()? {
            let (at_ms, row) = raw_row(row)?;
            if allowed.lets(&row) {
                add_signed(less.entry((hub.day(at_ms) as i64, key_of(&row))).or_insert([0; 8]), &row, -1);
            }
        }
    }
    // A provider every event of a model is kept with, for the model's name
    // alone, says nothing of the events left out.
    let mut by_name: FxMap<u32, Option<String>> = FxMap::default();
    let mut of_name = |row: &Row| {
        let known = by_name.entry(row.model).or_insert_with(|| Some(pricer.book.info(pricer.dims.name(row.model)).1).filter(|provider| provider != "unknown"));
        known.as_deref() == Some(pricer.dims.name(row.provider))
    };
    let mut rows = Vec::new();
    // Kept to one project, no other's rows are come to.
    let one = projects.filter(|projects| projects.len() == 1).map(|projects| projects[0]);
    let mut stmt = tx.prepare_cached(&format!("SELECT {COLUMNS} FROM usage_rollup_day WHERE bucket BETWEEN ?1 AND ?2 AND (?3 IS NULL OR project = ?3)"))?;
    for row in stmt.query_map(params![first, window.to, one], raw_row)? {
        let (day, mut row) = row?;
        if !allowed.lets(&row) {
            continue;
        }
        (row.idx, row.day) = ((day - window.from) as usize, day as i32);
        let Some(mut sums) = less.remove(&(day, key_of(&row))) else {
            rows.push(row);
            continue;
        };
        add_signed(&mut sums, &row, 1);
        if sums.iter().any(|sum| *sum < 0) {
            return Ok(None);
        }
        let provider = if of_name(&row) { row.provider } else { 0 };
        rows.extend(netted(key_of(&row), provider, sums, day, window.from));
    }
    Ok(less.is_empty().then_some(Days { rows, from }))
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
/// One that only leaves threads out takes the rhythm's whole days from the
/// rollups less what it leaves out ([`rhythm_from_days`]), and the rest of
/// it from the events with the other parts.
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
    let hub = ctx.zone;
    let projects = allowed.projects();
    let projects = projects.as_deref();
    let days = if split_alone { None } else { rhythm_from_days(tx, hub, rhythm_window, scope, allowed, projects, pricer, events_cut)? };
    #[cfg(test)]
    rhythm_way::FROM_DAYS.set(days.is_some());
    // The rhythm's days read from the events: all, or those before the
    // first the rollups tell.
    let rhythm_span = (!split_alone).then(|| (rhythm_window.from_ms, days.as_ref().map_or(rhythm_window.to_ms, |days| days.from)));
    let mut rhythm = rhythm_span.map(|_| Fold::sums_only(rhythm_window.len(), group));
    if let (Some(rhythm), Some(days)) = (rhythm.as_mut(), &days) {
        for row in &days.rows {
            if row.provider == 0 {
                rhythm.provider_untold.insert(row.model);
            }
            fold_row(rhythm, pricer, row);
        }
    }
    let sliding_span = (ask.range == UsageRange::H24).then(|| (ask.now - DAY_MS, ask.now));
    let mut sliding = sliding_span.map(|_| Fold::sums_only(1, group));
    let (mut threads, mut outcomes) = (Names::default(), Names::default());

    let mut ranges = vec![(from, to)];
    ranges.extend(rhythm_span);
    ranges.extend(before);
    ranges.extend(sliding_span);
    let ranges = merged(ranges);
    let within = |span: (i64, i64), at: i64| at >= span.0 && at < span.1;
    scan_scoped(tx, &ranges, scope, projects, &mut |at_ms, mut row, thread| {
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
