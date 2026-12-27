//! How many connections may be open at once whose sender the hub does not
//! know: screens before their hello is checked, nodes before theirs, plain
//! requests to the clients' address. Each takes a place before a task is
//! started for it, and lets go of it once it is known, or as it ends.
//!
//! Places are counted by address, so one address cannot take them all: an
//! IPv6 one by its /64, which one network has whole. What comes from this
//! machine is counted apart: a proxy here (`tailscale serve`, the owner's own)
//! is one address for every screen behind it, so it has room for many, and
//! what comes from elsewhere never takes its places.
//!
//! With none free, the one that has been there longest without saying who it
//! is gives its place to the new one, and is closed ([`Turn`]): a real screen
//! or node is known in milliseconds, so those that sit there are the ones
//! that hold places to keep others out. None is put out before it has had
//! [`GRACE`]; while every one is younger, the new one is closed at once, and
//! costs nothing more.

use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

/// How many are let in at once.
#[derive(Clone, Copy, Debug)]
pub struct Room {
    /// From one address elsewhere.
    pub each: usize,
    /// From every address elsewhere together.
    pub elsewhere: usize,
    /// From this machine.
    pub here: usize,
    /// Whether the oldest gives its place to a new one. Not where a long one
    /// is one in use (a download).
    pub gives_way: bool,
}

/// Screens whose hello is not checked yet.
pub const SCREENS: Room = Room { each: 64, elsewhere: 384, here: 256, gives_way: true };
/// Plain requests' connections: the app's files, a file's bytes by its
/// ticket. A browser holds six to one address, and each may stay open.
pub const REQUESTS: Room = Room { each: 256, elsewhere: 2048, here: 2048, gives_way: false };
/// Nodes not let in yet. A fleet behind one address dials back all at once
/// when the hub restarts.
pub const NODES: Room = Room { each: 128, elsewhere: 512, here: 256, gives_way: true };

/// How long a connection has to say who it is before its place may be given
/// to another: a slow phone's handshake, with room to spare.
pub const GRACE: Duration = Duration::from_secs(2);

/// How often a full room is said in the log, at most.
const SAID_EVERY: Duration = Duration::from_secs(60);

/// One connection inside.
struct Held {
    who: IpAddr,
    since: Instant,
    /// Told when its place is given away.
    out: oneshot::Sender<()>,
}

#[derive(Default)]
struct Inside {
    next: u64,
    /// Every one, the oldest first.
    held: BTreeMap<u64, Held>,
    by: HashMap<IpAddr, usize>,
    elsewhere: usize,
    here: usize,
    said: Option<Instant>,
}

impl Inside {
    /// Takes one out, if it is still in.
    fn take(&mut self, id: u64) -> Option<Held> {
        let held = self.held.remove(&id)?;
        if held.who.is_loopback() {
            self.here -= 1;
        } else {
            self.elsewhere -= 1;
        }
        if let Some(n) = self.by.get_mut(&held.who) {
            *n -= 1;
            if *n == 0 {
                self.by.remove(&held.who);
            }
        }
        Some(held)
    }
}

/// The places of one kind of connection. Cheap to clone.
#[derive(Clone)]
pub struct Knocks {
    /// What they are, as the log says it.
    of: &'static str,
    room: Room,
    inside: Arc<Mutex<Inside>>,
}

fn locked(inside: &Mutex<Inside>) -> MutexGuard<'_, Inside> {
    inside.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// One connection's place, let go of as it is dropped.
pub struct Place {
    id: u64,
    inside: Arc<Mutex<Inside>>,
}

impl Place {
    /// The connection is known: it needs no place any more. False where its
    /// place was given away before that: it is on its way out
    /// ([`Turn::is_over`]), and is not to be let in. Once this says true it
    /// is never put out, so what is done after it is never cut half way.
    #[must_use]
    pub fn let_in(self) -> bool {
        locked(&self.inside).take(self.id).is_some()
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        locked(&self.inside).take(self.id);
    }
}

impl pill_sync::Held for Place {
    fn let_in(self: Box<Self>) -> bool {
        Place::let_in(*self)
    }
}

/// How long a connection may go on: beside its work, until its place is given
/// to another.
pub struct Turn(Option<oneshot::Receiver<()>>);

impl Turn {
    /// Ends once its place was given away; never where it was let go of.
    pub async fn is_over(&mut self) {
        if let Some(out) = &mut self.0 {
            if out.await.is_ok() {
                return;
            }
            self.0 = None;
        }
        std::future::pending::<()>().await;
    }
}

/// The address a connection is counted by.
fn counted_as(peer: IpAddr) -> IpAddr {
    match peer.to_canonical() {
        ip if ip.is_loopback() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(v6) => IpAddr::V6(Ipv6Addr::from(u128::from(v6) & !u128::from(u64::MAX))),
        v4 => v4,
    }
}

impl Knocks {
    pub fn new(of: &'static str, room: Room) -> Knocks {
        Knocks { of, room, inside: Arc::default() }
    }

    /// A place for a connection from `peer`, and how long it may keep it, or
    /// none while there is no room.
    pub fn enter(&self, peer: IpAddr) -> Option<(Place, Turn)> {
        self.enter_at(peer, Instant::now())
    }

    fn enter_at(&self, peer: IpAddr, now: Instant) -> Option<(Place, Turn)> {
        let who = counted_as(peer);
        let mut inside = locked(&self.inside);
        let mine = inside.by.get(&who).copied().unwrap_or(0);
        // Whose places are full: its own address's, or everyone's elsewhere,
        // where the address with the most of them gives one up.
        let full = if who.is_loopback() {
            (inside.here >= self.room.here).then_some(who)
        } else if mine >= self.room.each {
            Some(who)
        } else if inside.elsewhere >= self.room.elsewhere {
            inside.by.iter().filter(|(at, _)| !at.is_loopback()).max_by_key(|(_, n)| **n).map(|(at, _)| *at)
        } else {
            None
        };
        if let Some(whose) = full {
            if inside.said.is_none_or(|at| now.saturating_duration_since(at) >= SAID_EVERY) {
                inside.said = Some(now);
                eprintln!("pill-hub: too many {} at once ({} from this machine, {} from elsewhere): the oldest are closed for new ones, or new ones turned away (said at most once a minute)", self.of, inside.here, inside.elsewhere);
            }
            let oldest = inside.held.iter().find(|(_, held)| held.who == whose).filter(|(_, held)| self.room.gives_way && now.saturating_duration_since(held.since) >= GRACE).map(|(id, _)| *id)?;
            if let Some(held) = inside.take(oldest) {
                let _ = held.out.send(());
            }
        }
        if who.is_loopback() {
            inside.here += 1;
        } else {
            inside.elsewhere += 1;
        }
        *inside.by.entry(who).or_default() += 1;
        let id = inside.next;
        inside.next += 1;
        let (out, over) = oneshot::channel();
        inside.held.insert(id, Held { who, since: now, out });
        Some((Place { id, inside: self.inside.clone() }, Turn(Some(over))))
    }

    /// How many places are taken now.
    #[cfg(test)]
    fn taken(&self) -> usize {
        let inside = locked(&self.inside);
        assert_eq!((inside.held.len(), inside.by.values().sum::<usize>()), (inside.here + inside.elsewhere, inside.here + inside.elsewhere));
        inside.held.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SMALL: Room = Room { each: 2, elsewhere: 3, here: 2, gives_way: true };

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    #[test]
    fn one_address_takes_its_own_places_and_never_everyones() {
        let knocks = Knocks::new("tests", SMALL);
        let (a, b) = (knocks.enter(ip("192.0.2.7")).unwrap(), knocks.enter(ip("192.0.2.7")).unwrap());
        assert!(knocks.enter(ip("192.0.2.7")).is_none(), "its third");
        let other = knocks.enter(ip("192.0.2.8")).expect("another address still has room");
        assert!(knocks.enter(ip("192.0.2.9")).is_none(), "every place elsewhere is taken");
        // Let go of, a place is free at once, and nothing is kept of its address.
        drop((a, b));
        assert_eq!(knocks.taken(), 1);
        assert!(knocks.enter(ip("192.0.2.7")).is_some());
        assert!(other.0.let_in(), "known, it takes no place");
        assert_eq!(knocks.taken(), 0);
    }

    #[test]
    fn this_machines_places_are_its_own() {
        let knocks = Knocks::new("tests", SMALL);
        let elsewhere: Vec<_> = ["192.0.2.1", "192.0.2.2", "192.0.2.3"].iter().map(|at| knocks.enter(ip(at)).unwrap()).collect();
        assert!(knocks.enter(ip("192.0.2.4")).is_none());
        let here = (knocks.enter(ip("127.0.0.1")).expect("a proxy here is never kept out from elsewhere"), knocks.enter(ip("::1")).unwrap());
        assert!(knocks.enter(ip("::ffff:127.0.0.1")).is_none(), "however loopback is written, it is one");
        drop((elsewhere, here));
        assert_eq!(knocks.taken(), 0);
    }

    #[test]
    fn an_ipv6_network_is_one_address() {
        let knocks = Knocks::new("tests", SMALL);
        let _held = (knocks.enter(ip("2001:db8:1:2::1")).unwrap(), knocks.enter(ip("2001:db8:1:2:ffff::9")).unwrap());
        assert!(knocks.enter(ip("2001:db8:1:2:abcd::5")).is_none());
        assert!(knocks.enter(ip("2001:db8:1:3::1")).is_some(), "another network's");
    }

    /// Whoever holds places and says nothing keeps nobody out for longer than
    /// the grace: the oldest goes, of the address that has the most.
    #[tokio::test]
    async fn the_oldest_that_never_said_who_it_is_gives_way() {
        let knocks = Knocks::new("tests", SMALL);
        let start = Instant::now();
        let after = |s: u64| start + Duration::from_secs(s);
        let over = |mut turn: Turn| async move { tokio::time::timeout(Duration::from_millis(20), turn.is_over()).await.is_ok() };
        let (first, first_turn) = knocks.enter_at(ip("127.0.0.1"), start).unwrap();
        let (second, second_turn) = knocks.enter_at(ip("127.0.0.1"), after(1)).unwrap();
        assert!(knocks.enter_at(ip("127.0.0.1"), after(1)).is_none(), "each has its grace");
        let (third, third_turn) = knocks.enter_at(ip("127.0.0.1"), after(2)).expect("the first gives way");
        assert!(over(first_turn).await);
        assert!(!first.let_in(), "it is on its way out, and never let in");
        assert_eq!(knocks.taken(), 2);
        // One let in is never put out, whatever comes after.
        assert!(second.let_in());
        let _more: Vec<_> = (0..3).filter_map(|n| knocks.enter_at(ip("127.0.0.1"), after(9 + 3 * n))).collect();
        assert!(!over(second_turn).await);
        assert!(over(third_turn).await);
        drop(third);

        // Elsewhere full: the address with the most gives one up, never one
        // that has a single place.
        let (alone, alone_turn) = knocks.enter_at(ip("192.0.2.1"), start).unwrap();
        let (_a, a_turn) = knocks.enter_at(ip("192.0.2.7"), after(1)).unwrap();
        let _b = knocks.enter_at(ip("192.0.2.7"), after(1)).unwrap();
        knocks.enter_at(ip("192.0.2.9"), after(4)).expect("another address gets in");
        assert!(over(a_turn).await && !over(alone_turn).await);
        assert!(alone.let_in());

        // Where a long one is one in use, none gives way.
        let requests = Knocks::new("tests", Room { gives_way: false, ..SMALL });
        let _in_use: Vec<_> = (0..2).map(|_| requests.enter_at(ip("127.0.0.1"), start).unwrap()).collect();
        assert!(requests.enter_at(ip("127.0.0.1"), after(600)).is_none());
    }
}
