//! Which machines hold what the hub handed over of a program's own sign-in,
//! kept so it is always taken back: Google's `authorized_user` credentials
//! last until they are revoked, so one left on a machine that was away, or
//! that its profile has since left, is never forgotten.
//!
//! One list ([`LEDGER`]), sealed in the hub's key store beside the sign-ins
//! themselves: each [`Place`] something was handed to, written before it is
//! handed over, and whether it is `owed` back. It holds no secret. An entry
//! goes only once its machine says what it kept is gone, so a hub restarted
//! meanwhile still asks for it.
//!
//! A sign-in of several variables (QuickBooks: its access token and its
//! company) has an entry for each, noted, owed and paid together; the machine
//! is told of all of them in one order ([`by_spot`]), under one lock.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use pill_proto::{Millis, NodeId};
use serde::{Deserialize, Serialize};

use crate::keys::Keys;

/// The name the list is kept under: the hub's own
/// ([`crate::remote_mcp::reserved`]), and never a sign-in's key
/// ([`crate::remote_mcp::token_key`] always has a second `:`).
pub(super) const LEDGER: &str = "remote_mcp:@handed";

/// What a machine keeps of one integration's profile, under its slug: every
/// variable of it is handed over, and taken back, in one order.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Spot {
    pub integration: String,
    pub slug: String,
    pub node: NodeId,
}

impl Spot {
    /// The places `envs` are kept in here.
    pub fn places(&self, envs: &[String]) -> Vec<Place> {
        envs.iter().map(|env| Place { integration: self.integration.clone(), slug: self.slug.clone(), node: self.node.clone(), env: env.clone() }).collect()
    }
}

/// Where a machine keeps what it was handed: a variable among the secrets
/// it keeps under an integration's profile's slug.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub(crate) struct Place {
    pub integration: String,
    pub slug: String,
    pub node: NodeId,
    pub env: String,
}

impl Place {
    pub fn spot(&self) -> Spot {
        Spot { integration: self.integration.clone(), slug: self.slug.clone(), node: self.node.clone() }
    }
}

/// `places` as the orders that name them: each spot once, with every variable
/// of it, both in the order they came.
pub(crate) fn by_spot(places: &[Place]) -> Vec<(Spot, Vec<String>)> {
    let mut spots: Vec<(Spot, Vec<String>)> = Vec::new();
    for place in places {
        let spot = place.spot();
        match spots.iter_mut().find(|(at, _)| *at == spot) {
            Some((_, envs)) if envs.contains(&place.env) => {}
            Some((_, envs)) => envs.push(place.env.clone()),
            None => spots.push((spot, vec![place.env.clone()])),
        }
    }
    spots
}

/// A sign-in to be handed over: where, in which variables, and whose it is.
#[derive(Clone, Debug)]
pub(crate) struct Handing {
    pub spot: Spot,
    /// Every variable it is handed over in ([`IntegrationOauth::handed_envs`]).
    ///
    /// [`IntegrationOauth::handed_envs`]: pill_plugin::integration::IntegrationOauth::handed_envs
    pub envs: Vec<String>,
    pub profile: String,
    /// The profile's way in.
    pub provider: Option<String>,
}

impl Handing {
    pub fn places(&self) -> Vec<Place> {
        self.spot.places(&self.envs)
    }

    /// Each of its places, as it is noted: the sign-in's own.
    pub fn entries(&self) -> Vec<Handed> {
        self.places().into_iter().map(|place| Handed { place, profile: self.profile.clone(), provider: self.provider.clone(), owed: false, current: true }).collect()
    }
}

/// A place something was handed to, and the profile it was handed for.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Handed {
    pub place: Place,
    pub profile: String,
    /// The profile's way in then.
    #[serde(default)]
    pub provider: Option<String>,
    /// To be taken back: its sign-in was let go, or its profile left.
    #[serde(default)]
    pub owed: bool,
    /// The sign-in the hub keeps now belongs here: made for this place, or
    /// handed to it. Apart from `owed`: a machine may still owe an earlier
    /// sign-in when the next one is made for it.
    #[serde(default)]
    pub current: bool,
}

impl Handed {
    pub fn is_of(&self, integration: &str, profile: &str) -> bool {
        self.place.integration == integration && self.profile == profile
    }

    /// Whether the sign-in kept now belongs here. One noted before
    /// `current` was, and not owed, does.
    pub fn is_current(&self) -> bool {
        self.current || !self.owed
    }
}

/// The list's own locks: one for the list, and one per [`Spot`], so a machine
/// is never told to keep and to let go of the same thing at once.
#[derive(Default)]
pub(crate) struct Ledger {
    list: Mutex<()>,
    spots: Mutex<HashMap<Spot, Arc<tokio::sync::Mutex<()>>>>,
}

impl Ledger {
    /// The lock of one spot: taken after a sign-in's own `turn`, never
    /// before it.
    pub fn at(&self, spot: &Spot) -> Arc<tokio::sync::Mutex<()>> {
        let mut spots = self.spots.lock().unwrap_or_else(PoisonError::into_inner);
        if spots.len() > 1024 {
            spots.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        spots.entry(spot.clone()).or_default().clone()
    }

    /// Everything handed over and not yet taken back.
    pub fn read(&self, keys: &Keys) -> Result<Vec<Handed>, String> {
        match keys.try_secret(LEDGER)? {
            Some((text, _)) => serde_json::from_str(&text).map_err(|err| format!("the list of machines handed a sign-in does not read: {err}")),
            None => Ok(Vec::new()),
        }
    }

    /// Changes the list, written only where `change` changed it.
    pub fn change<T>(&self, keys: &Keys, now: Millis, change: impl FnOnce(&mut Vec<Handed>) -> T) -> Result<T, String> {
        let _one = self.list.lock().unwrap_or_else(PoisonError::into_inner);
        let was = self.read(keys)?;
        let mut all = was.clone();
        let out = change(&mut all);
        if all.is_empty() && !was.is_empty() {
            keys.drop_secret(LEDGER)?;
        } else if all != was {
            keys.put_hub_secret(LEDGER, &serde_json::to_string(&all).map_err(|err| err.to_string())?, now)?;
        }
        Ok(out)
    }
}

/// `handed` noted before it is handed over, its place the sign-in's own
/// from then: a debt the place still has stands until the machine keeps the
/// new one.
pub(super) fn note(all: &mut Vec<Handed>, handed: &Handed) {
    match all.iter_mut().find(|kept| kept.place == handed.place) {
        Some(kept) => {
            kept.profile.clone_from(&handed.profile);
            kept.provider.clone_from(&handed.provider);
            kept.current = true;
        }
        None => all.push(Handed { owed: false, current: true, ..handed.clone() }),
    }
}

/// Everything handed over for a profile, and in each of `also` (where its
/// sign-in would be now, whether or not it was noted), owed back: every place
/// its profile owes. A place in `also` that is another profile's own by now
/// (one made again under the same slug) is left as it is: whatever the machine
/// keeps there, that one's sign-in or, until it is handed over, one before it,
/// is that one's to write over or take back.
pub(super) fn owe(all: &mut Vec<Handed>, integration: &str, profile: &str, also: &[Place]) -> Vec<Place> {
    for place in also {
        if !all.iter().any(|kept| kept.place == *place) {
            all.push(Handed { place: place.clone(), profile: profile.to_owned(), provider: None, owed: true, current: false });
        }
    }
    let mut owed = Vec::new();
    for kept in all.iter_mut().filter(|kept| kept.is_of(integration, profile) || (also.contains(&kept.place) && !kept.is_current())) {
        kept.owed = true;
        kept.current = false;
        owed.push(kept.place.clone());
    }
    owed
}

/// `place` gave back what it held: gone from the list, unless the sign-in
/// kept now belongs there, still to be handed over.
pub(super) fn paid(all: &mut Vec<Handed>, place: &Place) {
    all.iter_mut().filter(|kept| kept.place == *place).for_each(|kept| kept.owed = false);
    all.retain(|kept| kept.place != *place || kept.current);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(slug: &str, node: &str) -> Place {
        Place { integration: "google-analytics".into(), slug: slug.into(), node: node.parse().unwrap(), env: "GOOGLE_APPLICATION_CREDENTIALS".into() }
    }

    const A: &str = "nod_01ARZ3NDEKTSV4RRFFQ69G5F02";
    const B: &str = "nod_01ARZ3NDEKTSV4RRFFQ69G5F04";

    #[test]
    fn every_place_a_profile_was_handed_at_is_owed_and_no_others() {
        let handed = |slug: &str, node: &str, profile: &str| Handed { place: place(slug, node), profile: profile.into(), provider: None, owed: false, current: false };
        let mut all = Vec::new();
        for one in [handed("work", A, "p1"), handed("old", B, "p1"), handed("home", A, "p2")] {
            note(&mut all, &one);
            note(&mut all, &one);
        }
        assert_eq!(all.len(), 3, "noted once");
        assert_eq!(owe(&mut all, "google-analytics", "p1", &[place("work", B)]), [place("work", A), place("old", B), place("work", B)]);
        assert_eq!(all.iter().filter(|kept| kept.owed).count(), 3);
        assert!(!all.iter().find(|kept| kept.profile == "p2").unwrap().owed, "another profile's stays");
        // Handed to a new profile of the same slug: its debt stands until
        // the machine keeps the new one.
        note(&mut all, &handed("work", A, "p3"));
        let kept = all.iter().find(|kept| kept.place == place("work", A)).unwrap();
        assert_eq!((kept.profile.as_str(), kept.owed, kept.is_current()), ("p3", true, true));
        // The debt paid, the new sign-in is still known to belong there; an
        // old one's place is forgotten.
        paid(&mut all, &place("work", A));
        paid(&mut all, &place("old", B));
        let kept = all.iter().find(|kept| kept.place == place("work", A)).unwrap();
        assert_eq!((kept.owed, kept.is_current()), (false, true));
        assert!(!all.iter().any(|kept| kept.place == place("old", B)));
    }

    /// An old profile's sign-in undone just after the one made again under its
    /// slug was handed its own: the new one's is never owed with it.
    #[test]
    fn a_place_that_is_another_profiles_own_now_is_not_owed() {
        let handed = |slug: &str, node: &str, profile: &str| Handed { place: place(slug, node), profile: profile.into(), provider: None, owed: false, current: true };
        let mut all = Vec::new();
        for one in [handed("work", A, "old"), handed("work", B, "old"), handed("work", A, "new")] {
            note(&mut all, &one);
        }
        let also = [place("work", A)];
        assert_eq!(owe(&mut all, "google-analytics", "old", &also), [place("work", B)], "the old one's other machine alone");
        assert_eq!(all.iter().find(|kept| kept.place == also[0]), Some(&handed("work", A, "new")), "left as it is");
        // Its own profile's sign-in let go: owed, and then asked for by
        // whoever finds it there.
        assert_eq!(owe(&mut all, "google-analytics", "new", &also), also);
        assert_eq!(owe(&mut all, "google-analytics", "old", &also), [place("work", A), place("work", B)]);
    }

    /// QuickBooks' two variables: an entry each, one order for both, and one
    /// noted by a hub from before it knew of the second reads as it did.
    #[test]
    fn every_variable_of_a_sign_in_is_noted_owed_and_paid() {
        let (token, realm) = ("QBO_ACCESS_TOKEN".to_owned(), "QBO_REALM_ID".to_owned());
        let spot = |node: &str| Spot { integration: "quickbooks".into(), slug: "work".into(), node: node.parse().unwrap() };
        let to = Handing { spot: spot(A), envs: vec![token.clone(), realm.clone()], profile: "p1".into(), provider: None };
        let mut all: Vec<Handed> = serde_json::from_value(serde_json::json!([{ "place": { "integration": "quickbooks", "slug": "work", "node": A, "env": token }, "profile": "p1" }])).unwrap();
        assert!(all[0].is_current() && all[0].place == to.places()[0]);
        for one in to.entries() {
            note(&mut all, &one);
        }
        assert_eq!(all.iter().map(|kept| kept.place.clone()).collect::<Vec<_>>(), to.places(), "an entry each, the old one kept");

        let owed = owe(&mut all, "quickbooks", "p1", &spot(B).places(&to.envs));
        assert_eq!(by_spot(&owed), [(spot(A), to.envs.clone()), (spot(B), to.envs.clone())], "one order a machine");
        assert!(all.iter().all(|kept| kept.owed && !kept.is_current()));
        paid(&mut all, &to.places()[0]);
        assert_eq!(all.iter().filter(|kept| kept.place.node.as_str() == A).map(|kept| kept.place.env.clone()).collect::<Vec<_>>(), [realm], "the other still owed");
        for place in owed {
            paid(&mut all, &place);
        }
        assert!(all.is_empty());
    }
}
