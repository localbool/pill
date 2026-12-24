//! Version negotiation, the same on every line: node to hub, client to hub,
//! gateway to hub and plugin to host.
//!
//! Each side says the range of versions it speaks (`min..=max`) and the
//! features it has. The answering side picks the highest version both speak
//! and the features both have, and says them back. A peer from before ranges
//! were said gives one version; it reads as the range of that one version.
//! Ranges that do not meet are refused, naming both, so whoever reads the
//! refusal knows which side to upgrade.

use std::collections::BTreeSet;

/// A range of versions one side speaks, both ends included.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Range {
    pub min: u32,
    pub max: u32,
}

impl Range {
    pub const fn new(min: u32, max: u32) -> Range {
        Range { min, max }
    }

    /// The range a peer said: `min`/`max` where it gave them, else the one
    /// version (`single`) a peer from before ranges gives. A peer that gave
    /// only one end has the other at `single`.
    pub fn of_peer(single: u32, min: Option<u32>, max: Option<u32>) -> Range {
        match (min, max) {
            (None, None) => Range { min: single, max: single },
            (min, max) => Range { min: min.unwrap_or(single), max: max.unwrap_or(single) },
        }
    }
}

impl std::fmt::Display for Range {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.min == self.max {
            write!(f, "{}", self.min)
        } else {
            write!(f, "{}-{}", self.min, self.max)
        }
    }
}

/// The highest version both ranges hold. `Err` says why there is none: a
/// range that is empty, or ranges that do not meet (naming both, and which
/// side is the older).
pub fn negotiate_version(local_min: u32, local_max: u32, peer_min: u32, peer_max: u32) -> Result<u32, String> {
    let (local, peer) = (Range::new(local_min, local_max), Range::new(peer_min, peer_max));
    if local.min > local.max {
        return Err(format!("this side's range of versions {}..{} is empty", local.min, local.max));
    }
    if peer.min > peer.max {
        return Err(format!("the peer's range of versions {}..{} is empty", peer.min, peer.max));
    }
    if peer.max < local.min {
        return Err(format!("the peer is too old: it speaks versions {peer}, this side {local}"));
    }
    if peer.min > local.max {
        return Err(format!("the peer is too new: it speaks versions {peer}, this side {local}"));
    }
    Ok(local.max.min(peer.max))
}

/// [`negotiate_version`] over [`Range`]s.
pub fn negotiate(local: Range, peer: Range) -> Result<u32, String> {
    negotiate_version(local.min, local.max, peer.min, peer.max)
}

/// The features both sides have, sorted and without repeats.
pub fn intersect_features<L: AsRef<str>, P: AsRef<str>>(local: &[L], peer: &[P]) -> Vec<String> {
    let local: BTreeSet<&str> = local.iter().map(AsRef::as_ref).collect();
    let peer: BTreeSet<&str> = peer.iter().map(AsRef::as_ref).collect();
    local.intersection(&peer).map(|feature| (*feature).to_owned()).collect()
}

/// `true` for an empty list, for `skip_serializing_if`.
pub fn no_features(features: &[String]) -> bool {
    features.is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlapping_ranges_pick_the_highest_common_version() {
        assert_eq!(negotiate_version(1, 3, 2, 5), Ok(3));
        assert_eq!(negotiate_version(2, 5, 1, 3), Ok(3));
        assert_eq!(negotiate_version(1, 1, 1, 1), Ok(1));
        assert_eq!(negotiate_version(1, 4, 2, 2), Ok(2));
    }

    #[test]
    fn disjoint_ranges_are_refused_naming_both() {
        let old = negotiate_version(3, 4, 1, 2).unwrap_err();
        assert!(old.contains("too old") && old.contains("1-2") && old.contains("3-4"), "{old}");
        let new = negotiate_version(1, 2, 5, 7).unwrap_err();
        assert!(new.contains("too new") && new.contains("5-7") && new.contains("1-2"), "{new}");
        assert!(negotiate_version(1, 2, 3, 1).unwrap_err().contains("empty"));
        assert!(negotiate_version(2, 1, 1, 1).unwrap_err().contains("empty"));
    }

    #[test]
    fn a_peer_from_before_ranges_reads_as_its_one_version() {
        assert_eq!(Range::of_peer(1, None, None), Range::new(1, 1));
        assert_eq!(Range::of_peer(1, None, Some(3)), Range::new(1, 3));
        assert_eq!(Range::of_peer(2, Some(1), None), Range::new(1, 2));
        assert_eq!(negotiate(Range::new(1, 2), Range::of_peer(1, None, None)), Ok(1));
        assert!(negotiate(Range::new(2, 3), Range::of_peer(1, None, None)).is_err());
    }

    #[test]
    fn features_are_those_both_have() {
        assert_eq!(intersect_features(&["a", "b", "c"], &["c".to_owned(), "a".to_owned(), "z".to_owned(), "a".to_owned()]), ["a", "c"]);
        assert!(intersect_features::<&str, String>(&[], &["a".to_owned()]).is_empty());
    }
}
