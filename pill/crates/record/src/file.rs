//! Deciding what happens when a new item is about a thing an open item is
//! already about: merge, queue, or yield.
//!
//! The choice is the caller's, through [`FileDecider`]. Rules come first; if
//! none covers the pair the answer is `Undecided` and Hive decides.

use pill_proto::{Decision, Item, Rule, RuleId, Thing};

/// The item being filed, before it exists.
#[derive(Clone, Debug)]
pub struct Candidate<'a> {
    pub title: &'a str,
    pub body: &'a str,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Verdict {
    pub decision: Decision,
    /// The rule that decided, if one did.
    pub rule: Option<RuleId>,
    /// Why, in a line. Kept on both items.
    pub note: Option<String>,
}

impl Verdict {
    pub fn undecided() -> Verdict {
        Verdict {
            decision: Decision::Undecided,
            rule: None,
            note: None,
        }
    }
}

pub trait FileDecider {
    /// `existing` is an open item about `thing`, which the new item is also
    /// about. `rules` are the active rules in scope, oldest first; the first
    /// that covers the pair wins.
    fn decide(
        &self,
        new: &Candidate<'_>,
        existing: &Item,
        thing: &Thing,
        rules: &[Rule],
    ) -> Verdict;
}

/// Merges when the thing is identical and the ask is the same: the two
/// titles say the same once case and spacing are set aside. Anything else is
/// left undecided. It reads no rule text; a decider that does can wrap it.
#[derive(Clone, Copy, Debug, Default)]
pub struct DefaultDecider;

fn same_ask(a: &str, b: &str) -> bool {
    let norm = |t: &str| {
        t.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    };
    norm(a) == norm(b)
}

impl FileDecider for DefaultDecider {
    fn decide(
        &self,
        new: &Candidate<'_>,
        existing: &Item,
        _thing: &Thing,
        _rules: &[Rule],
    ) -> Verdict {
        if same_ask(new.title, &existing.title) {
            Verdict {
                decision: Decision::Merge,
                rule: None,
                note: Some("same thing, same ask".to_owned()),
            }
        } else {
            Verdict::undecided()
        }
    }
}
