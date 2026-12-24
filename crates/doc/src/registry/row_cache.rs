//! Incremental reads of the registry's typed lists.
//!
//! Every mutation of a row's overlay (its authoritative row or a pending op
//! on it) records the row's `(kind, id)` here. A typed read then re-parses
//! only the rows touched since that read, instead of every row of the kind:
//! on a five-device account the registry changes about twice a second and
//! holds hundreds of chats and sessions, and each full read decoded all of
//! them. Per-kind change counters let a publisher skip lists whose kind
//! didn't change at all.
//!
//! Values are kept as `Arc<T>`: a read hands out the same allocation for
//! every row that didn't change, so the engine's published lists share them
//! with this cache instead of holding a second deep copy of every chat, and
//! a publisher can tell an unchanged row by pointer.

use std::any::{Any, TypeId};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// One cached typed list: the parsed value of each live row, by id.
struct Entry {
    kind: String,
    /// `HashMap<String, Arc<T>>` for the entry's `T`.
    rows: Box<dyn Any + Send>,
    /// Ids whose overlay changed since the last read of this entry.
    dirty: HashSet<String>,
    /// Everything may have changed (a full replace): rebuild on next read.
    all: bool,
}

#[derive(Default)]
pub(super) struct RowCache {
    entries: HashMap<(String, TypeId), Entry>,
    /// Per-kind change counters, plus an epoch for changes to every kind.
    versions: HashMap<String, u64>,
    epoch: u64,
}

impl RowCache {
    /// `(kind, id)`'s overlay may have changed.
    pub(super) fn touch(&mut self, kind: &str, id: &str) {
        for entry in self.entries.values_mut() {
            if entry.kind == kind && !entry.all {
                entry.dirty.insert(id.to_owned());
            }
        }
        *self.versions.entry(kind.to_owned()).or_default() += 1;
    }

    /// Any row of any kind may have changed.
    pub(super) fn touch_all(&mut self) {
        for entry in self.entries.values_mut() {
            entry.all = true;
            entry.dirty.clear();
        }
        self.epoch += 1;
    }

    /// Changes whenever any row of `kind` may have changed.
    pub(super) fn version(&self, kind: &str) -> u64 {
        self.epoch + self.versions.get(kind).copied().unwrap_or(0)
    }

    /// The typed list of `kind`, brought up to date: `rebuild` produces every
    /// live row (first read, or after a full replace); `refresh` re-reads one
    /// id (`None` when it no longer shows). Returns the values in no order,
    /// shared: a row untouched since the last read is the same `Arc`.
    /// `list` names the typed list (its raw and output types), so two
    /// readers of one kind never share an entry.
    pub(super) fn read_shared<T: Send + Sync + 'static>(
        &mut self,
        kind: &str,
        list: TypeId,
        rebuild: impl FnOnce() -> Vec<(String, T)>,
        mut refresh: impl FnMut(&str) -> Option<T>,
    ) -> Vec<Arc<T>> {
        let key = (kind.to_owned(), list);
        let entry = self.entries.entry(key).or_insert_with(|| Entry {
            kind: kind.to_owned(),
            rows: Box::new(HashMap::<String, Arc<T>>::new()),
            dirty: HashSet::new(),
            all: true,
        });
        let rows = entry
            .rows
            .downcast_mut::<HashMap<String, Arc<T>>>()
            .expect("one entry per (kind, type)");
        if entry.all {
            *rows = rebuild().into_iter().map(|(id, value)| (id, Arc::new(value))).collect();
            entry.all = false;
            entry.dirty.clear();
        } else {
            for id in entry.dirty.drain() {
                match refresh(&id) {
                    Some(value) => {
                        rows.insert(id, Arc::new(value));
                    }
                    None => {
                        rows.remove(&id);
                    }
                }
            }
        }
        rows.values().cloned().collect()
    }

    /// [`Self::read_shared`], each value cloned out of its `Arc`.
    #[cfg(test)]
    pub(super) fn read<T: Clone + Send + Sync + 'static>(
        &mut self,
        kind: &str,
        list: TypeId,
        rebuild: impl FnOnce() -> Vec<(String, T)>,
        refresh: impl FnMut(&str) -> Option<T>,
    ) -> Vec<T> {
        self.read_shared(kind, list, rebuild, refresh)
            .into_iter()
            .map(Arc::unwrap_or_clone)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An unchanged row is the same allocation on every read; a touched one
    /// is re-read into a new one, and a full replace rebuilds them all.
    #[test]
    fn unchanged_rows_share_one_arc_across_reads() {
        let mut cache = RowCache::default();
        let list = TypeId::of::<u32>();
        let rebuild = || vec![("a".to_owned(), 1u32), ("b".to_owned(), 2u32)];
        let by_id = |values: Vec<Arc<u32>>| {
            let mut values = values;
            values.sort();
            values
        };
        let first = by_id(cache.read_shared("k", list, rebuild, |_| None));
        let second = by_id(cache.read_shared("k", list, || unreachable!(), |_| unreachable!()));
        assert!(Arc::ptr_eq(&first[0], &second[0]) && Arc::ptr_eq(&first[1], &second[1]));
        cache.touch("k", "b");
        let third = by_id(cache.read_shared("k", list, || unreachable!(), |id| (id == "b").then_some(20u32)));
        assert!(Arc::ptr_eq(&first[0], &third[0]), "untouched row kept its Arc");
        assert_eq!(*third[1], 20);
        assert!(!Arc::ptr_eq(&first[1], &third[1]), "touched row re-read");
        assert_eq!(cache.read::<u32>("k", list, || unreachable!(), |_| unreachable!()).len(), 2);
        cache.touch_all();
        let fourth = by_id(cache.read_shared("k", list, rebuild, |_| None));
        assert!(!Arc::ptr_eq(&first[0], &fourth[0]), "a full replace rebuilds every row");
    }
}
