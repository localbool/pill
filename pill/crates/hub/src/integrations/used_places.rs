//! Where each profile, and each connection's own use, has been signed in: a
//! machine keeps a profile's folder and secrets by its slug alone, so what one
//! left there would be the next one's of that name.
//!
//! One list ([`LEDGER`]), kept in the hub's key store as the list of handed
//! sign-ins is ([`super::oauth_pkce`]): each [`Used`] place is noted before the
//! first order that may leave anything there is sent, and goes only once its
//! machine says that what it kept is gone. It holds no secret. So:
//!
//! - a profile moved to another machine and then removed is wiped off both;
//! - what a machine away kept of a removed profile is still known to be there
//!   after the hub starts again ([`crate::files::Files::settle_used`]).
//!
//! A place is owed a wipe once its `by` is gone, or has another slug
//! ([`owed`]); nothing is ever wiped for want of an entry.

use std::collections::HashSet;
use std::sync::{Mutex, PoisonError};

use pill_proto::{IntegrationConnectionRow, IntegrationProfileRow, Millis, NodeId};
use pill_record::{SqliteStore, StoreError};
use serde::{Deserialize, Serialize};

use super::pair_node;
use crate::files::ProfileOnNode;
use crate::keys::Keys;

/// The name the list is kept under: the hub's own
/// ([`crate::remote_mcp::reserved`]), and never a sign-in's key.
const LEDGER: &str = "remote_mcp:@used";

/// A slug on a machine, and one that used it there.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub(crate) struct Used {
    pub node: NodeId,
    pub integration: String,
    pub slug: String,
    /// The profile's id, or the connection's for its own use.
    pub by: String,
}

impl Used {
    pub fn of((node, integration, slug): &ProfileOnNode, by: &str) -> Used {
        Used { node: node.clone(), integration: integration.clone(), slug: slug.clone(), by: by.to_owned() }
    }

    pub fn is_at(&self, (node, integration, slug): &ProfileOnNode) -> bool {
        self.node == *node && self.integration == *integration && self.slug == *slug
    }

    pub fn place(&self) -> ProfileOnNode {
        (self.node.clone(), self.integration.clone(), self.slug.clone())
    }
}

/// The list as it is kept, and as it was last read or written here: the hub
/// alone writes it.
#[derive(Default)]
pub(crate) struct UsedPlaces {
    known: Mutex<Option<HashSet<Used>>>,
}

impl UsedPlaces {
    /// `look` at the list, read once. An error where the key store does not
    /// answer. One that does not parse is taken as empty, said once: it is
    /// written over by the next change.
    fn with<T>(&self, keys: &Keys, look: impl FnOnce(&mut HashSet<Used>) -> T) -> Result<T, String> {
        let mut known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        if known.is_none() {
            let kept = keys.try_secret(LEDGER)?.map(|(text, _)| serde_json::from_str::<HashSet<Used>>(&text));
            *known = Some(match kept {
                Some(Ok(all)) => all,
                Some(Err(err)) => {
                    eprintln!("pill-hub: the list of machines profiles were used on does not read, and is begun again: {err}");
                    HashSet::new()
                }
                None => HashSet::new(),
            });
        }
        Ok(look(known.get_or_insert_default()))
    }

    /// Changes the list: known as changed only once it is kept so.
    fn change(&self, keys: &Keys, now: Millis, change: impl FnOnce(&mut HashSet<Used>)) -> Result<(), String> {
        self.with(keys, |known| {
            let mut all = known.clone();
            change(&mut all);
            if all == *known {
                return Ok(());
            }
            if all.is_empty() {
                keys.drop_secret(LEDGER)?;
            } else {
                // In one order, so the same list is the same text.
                let mut sorted: Vec<&Used> = all.iter().collect();
                sorted.sort_by_key(|used| (used.node.as_str(), &used.integration, &used.slug, &used.by));
                keys.put_hub_secret(LEDGER, &serde_json::to_string(&sorted).map_err(|err| err.to_string())?, now)?;
            }
            *known = all;
            Ok(())
        })?
    }

    /// Noted already, as nearly every order's is, nothing is written.
    pub fn note(&self, keys: &Keys, now: Millis, places: Vec<Used>) -> Result<(), String> {
        if self.with(keys, |all| places.iter().all(|used| all.contains(used)))? {
            return Ok(());
        }
        self.change(keys, now, |all| all.extend(places))
    }

    /// `at` was wiped: whoever used it left nothing there.
    pub fn wiped(&self, keys: &Keys, now: Millis, at: &ProfileOnNode) -> Result<(), String> {
        self.change(keys, now, |all| all.retain(|used| !used.is_at(at)))
    }

    pub fn all(&self, keys: &Keys) -> Result<Vec<Used>, String> {
        self.with(keys, |all| all.iter().cloned().collect())
    }

    pub fn has(&self, keys: &Keys, used: &Used) -> Result<bool, String> {
        self.with(keys, |all| all.contains(used))
    }

    /// Who else than `by` used `at`.
    pub fn others(&self, keys: &Keys, at: &ProfileOnNode, by: Option<&str>) -> Result<Vec<Used>, String> {
        self.with(keys, |all| all.iter().filter(|used| used.is_at(at) && Some(used.by.as_str()) != by).cloned().collect())
    }
}

/// Whether what `used` left at its place is nobody's any more: its profile is
/// gone or goes by another slug now, or its connection is gone. One only moved
/// to another machine is there still, and may yet be moved back.
pub(crate) fn owed(store: &SqliteStore, used: &Used) -> Result<bool, StoreError> {
    if let Some(row) = store.find::<IntegrationProfileRow>(&used.by)? {
        return Ok(row.slug != used.slug);
    }
    Ok(store.find::<IntegrationConnectionRow>(&used.by)?.is_none())
}

/// What a hub that starts finds of its list ([`settled`]).
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Settled {
    /// Still to be wiped before another uses it.
    pub owed: Vec<ProfileOnNode>,
    /// Another's own by now, so never wiped for the one before.
    pub anothers: Vec<ProfileOnNode>,
}

/// What of `all` is still owed a wipe as the hub starts.
///
/// But not where a profile there now was found signed in though this hub never
/// noted it anywhere: a hub from before this list ran meanwhile (gone back to,
/// then updated again), and it is that one's sign-in by now. `hosted`: whether
/// an integration's server is hosted, whose check asks no machine and so proves
/// nothing of one.
pub(crate) fn settled(store: &SqliteStore, all: &[Used], hosted: impl Fn(&str) -> bool) -> Result<Settled, StoreError> {
    let mut found = Settled::default();
    let (mut profiles, mut connections) = (None, None);
    for used in all {
        let at = used.place();
        if found.owed.contains(&at) || found.anothers.contains(&at) || !owed(store, used)? {
            continue;
        }
        if profiles.is_none() {
            (profiles, connections) = (Some(store.all::<IntegrationProfileRow>()?), Some(store.all::<IntegrationConnectionRow>()?));
        }
        let connection = connections.iter().flatten().find(|c| c.integration_id == used.integration);
        let there = profiles.iter().flatten().find(|row| row.integration_id == used.integration && row.slug == used.slug && pair_node(connection, Some(row)).as_ref() == Some(&used.node));
        let unnoted = there.is_some_and(|row| row.health_last_ok_at.is_some() && !all.iter().any(|used| used.by == row.id.as_str()));
        if unnoted && !hosted(&used.integration) {
            found.anothers.push(at);
        } else {
            found.owed.push(at);
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "nod_01ARZ3NDEKTSV4RRFFQ69G5F02";
    const B: &str = "nod_01ARZ3NDEKTSV4RRFFQ69G5F04";

    fn keys() -> Keys {
        let dir = std::env::temp_dir().join(format!("pill-used-places-{}", crate::keys::random_hex(8).unwrap()));
        std::fs::create_dir_all(&dir).unwrap();
        Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap()
    }

    fn at(node: &str, slug: &str) -> ProfileOnNode {
        (node.parse().unwrap(), "github".into(), slug.into())
    }

    /// Kept across a restart, each place once for each that used it, and gone
    /// for all of them as it is wiped.
    #[test]
    fn a_place_is_known_until_it_is_wiped_whoever_starts_again_meanwhile() {
        let keys = keys();
        let used = UsedPlaces::default();
        used.note(&keys, 1, vec![Used::of(&at(A, "work"), "p1"), Used::of(&at(B, "work"), "p1"), Used::of(&at(A, "work"), "p2")]).unwrap();
        used.note(&keys, 2, vec![Used::of(&at(A, "work"), "p1")]).unwrap();
        let again = UsedPlaces::default();
        assert_eq!(again.all(&keys).unwrap().len(), 3);
        assert_eq!(again.others(&keys, &at(A, "work"), Some("p2")).unwrap(), [Used::of(&at(A, "work"), "p1")]);
        assert_eq!(again.others(&keys, &at(A, "home"), None).unwrap(), []);
        again.wiped(&keys, 3, &at(A, "work")).unwrap();
        assert_eq!(UsedPlaces::default().all(&keys).unwrap(), [Used::of(&at(B, "work"), "p1")]);
        again.wiped(&keys, 4, &at(B, "work")).unwrap();
        assert_eq!(keys.try_secret(LEDGER).unwrap(), None, "nothing is kept of an empty list");
    }

    /// One that does not read never keeps a place from being wiped, or noted.
    #[test]
    fn a_list_that_does_not_read_is_begun_again() {
        let keys = keys();
        keys.put_hub_secret(LEDGER, "{\"v\":2}", 1).unwrap();
        let used = UsedPlaces::default();
        assert_eq!(used.all(&keys).unwrap(), []);
        used.note(&keys, 2, vec![Used::of(&at(A, "work"), "p1")]).unwrap();
        assert_eq!(UsedPlaces::default().all(&keys).unwrap().len(), 1);
    }
}
