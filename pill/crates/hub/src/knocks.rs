//! How many connections may be open at once whose sender the hub does not
//! know: screens before their hello is checked, nodes before theirs, plain
//! requests to the clients' address. Each takes a place before a task is
//! started for it, and lets go of it once it is known, or as it ends.
//!
//! Places are counted by address, so one address cannot take them all: a
//! public IPv6 one by its /64, which one network has whole. A private one
//! (`fd00::/8`) is counted by itself, as a private IPv4 one is, for a local
//! network's devices all share one /64; and since any of them can give itself
//! as many addresses there as it likes, the /64 has half the places elsewhere
//! at most. What comes from this machine is counted apart: a proxy here
//! (`tailscale serve`, the owner's own) is one address for every screen behind
//! it, so it has room for many, and what comes from elsewhere never takes its
//! places.
//!
//! With none free, the one that has been there longest without saying who it
//! is gives its place to the new one, and is closed ([`Turn`]): a real screen
//! or node is known in milliseconds, so those that sit there are the ones
//! that hold places to keep others out. Of the addresses that have such a one,
//! it is the one with the most places that gives it up. One is as a rule not
//! put out before it has had [`GRACE`]. But a few addresses that dial again and
//! again could keep every place younger than that: so while all are, the
//! address with the most gives its oldest to a newcomer whose own address has
//! no more than it even then. An address's only place is never taken so, nor
//! any for a newcomer whose own address is what is full. Where none can go, the
//! new one is closed at once, and costs nothing more.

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
}

/// Screens whose hello is not checked yet.
pub const SCREENS: Room = Room { each: 64, elsewhere: 384, here: 256 };
/// Plain requests' connections: the app's files. A browser holds six to one
/// address, and each may stay open between requests. One that shows a file's
/// ticket is known, and holds no place from then on: a download is never cut.
pub const REQUESTS: Room = Room { each: 256, elsewhere: 2048, here: 2048 };
/// Nodes not let in yet. A fleet behind one address dials back all at once
/// when the hub restarts.
pub const NODES: Room = Room { each: 128, elsewhere: 512, here: 256 };

/// How long a connection has to say who it is before its place may be given
/// to any other: a slow phone's handshake, with room to spare. Only an address
/// with more places than a newcomer's gives one up sooner.
pub const GRACE: Duration = Duration::from_secs(2);

/// How often a full room is said in the log, at most.
const SAID_EVERY: Duration = Duration::from_secs(60);

/// One connection inside.
struct Held {
    from: Counted,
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
    /// Of those counted by themselves in a network, how many each has.
    within: HashMap<Ipv6Addr, usize>,
    elsewhere: usize,
    here: usize,
    said: Option<Instant>,
}

impl Inside {
    /// Takes one out, if it is still in.
    fn take(&mut self, id: u64) -> Option<Held> {
        let held = self.held.remove(&id)?;
        if held.from.who.is_loopback() {
            self.here -= 1;
        } else {
            self.elsewhere -= 1;
        }
        one_less(&mut self.by, &held.from.who);
        if let Some(network) = &held.from.network {
            one_less(&mut self.within, network);
        }
        Some(held)
    }

    /// How many places an address has.
    fn has(&self, who: &IpAddr) -> usize {
        self.by.get(who).copied().unwrap_or(0)
    }
}

/// Counts one less of `key`, and keeps nothing of one that has none.
fn one_less<K: std::hash::Hash + Eq>(counts: &mut HashMap<K, usize>, key: &K) {
    if let Some(n) = counts.get_mut(key) {
        *n -= 1;
        if *n == 0 {
            counts.remove(key);
        }
    }
}

/// The places of one kind of connection. Cheap to clone.
#[derive(Clone)]
pub struct Knocks {
    /// What they are, as the log says it.
    of: &'static str,
    room: Room,
    inside: Arc<Mutex<Inside>>,
    /// The time, where a test says it.
    #[cfg(test)]
    clock: Option<Clock>,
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
        self.release()
    }

    /// As [`Place::let_in`], for a place something else still owns: let go of
    /// now, and nothing is left to let go of as it is dropped.
    #[must_use]
    pub fn release(&self) -> bool {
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

/// What a connection is counted by.
#[derive(Clone, Copy)]
struct Counted {
    who: IpAddr,
    /// The /64 of an address counted by itself though its network has endless
    /// ones: counted too.
    network: Option<Ipv6Addr>,
}

fn counted_as(peer: IpAddr) -> Counted {
    match peer.to_canonical() {
        ip if ip.is_loopback() => Counted { who: IpAddr::V4(Ipv4Addr::LOCALHOST), network: None },
        IpAddr::V6(v6) => {
            let network = Ipv6Addr::from(u128::from(v6) & !u128::from(u64::MAX));
            match pill_proto::places::is_lan_address(v6.into()) {
                true => Counted { who: v6.into(), network: Some(network) },
                false => Counted { who: network.into(), network: None },
            }
        }
        v4 => Counted { who: v4, network: None },
    }
}

/// Which places are full for a newcomer: one of these gives way, or none.
#[derive(Clone, Copy)]
enum Full {
    /// Its own address's, or this machine's.
    Own,
    /// Its network's ([`Counted::network`]).
    Network(Ipv6Addr),
    /// Everyone's elsewhere.
    Elsewhere,
}

impl Knocks {
    pub fn new(of: &'static str, room: Room) -> Knocks {
        Knocks {
            of,
            room,
            inside: Arc::default(),
            #[cfg(test)]
            clock: None,
        }
    }

    /// A place for a connection from `peer`, and how long it may keep it, or
    /// none while there is no room.
    pub fn enter(&self, peer: IpAddr) -> Option<(Place, Turn)> {
        #[cfg(test)]
        if let Some(clock) = &self.clock {
            return self.enter_at(peer, clock.now());
        }
        self.enter_at(peer, Instant::now())
    }

    fn enter_at(&self, peer: IpAddr, now: Instant) -> Option<(Place, Turn)> {
        let from @ Counted { who, network } = counted_as(peer);
        let mut inside = locked(&self.inside);
        let mine = inside.has(&who);
        let here = who.is_loopback();
        let network_full = network.filter(|network| inside.within.get(network).is_some_and(|n| *n >= self.room.elsewhere.div_ceil(2)));
        let full = match network_full {
            _ if here => (inside.here >= self.room.here).then_some(Full::Own),
            _ if mine >= self.room.each => Some(Full::Own),
            Some(network) => Some(Full::Network(network)),
            None => (inside.elsewhere >= self.room.elsewhere).then_some(Full::Elsewhere),
        };
        if let Some(full) = full {
            if inside.said.is_none_or(|at| now.saturating_duration_since(at) >= SAID_EVERY) {
                inside.said = Some(now);
                eprintln!("pill-hub: too many {} at once ({} from this machine, {} from elsewhere): the oldest are closed for new ones, or new ones turned away (said at most once a minute)", self.of, inside.here, inside.elsewhere);
            }
            // Of those that have had their time, else of those whose address
            // has as many as the newcomer's even without it: the first of the
            // address that has the most places. An address all of whose places
            // are young is passed over while another has a stale one, so one
            // that dials again and again shields nobody's.
            let gives_way = |held: &Held| match full {
                Full::Own => held.from.who == who,
                Full::Network(network) => held.from.network == Some(network),
                Full::Elsewhere => !held.from.who.is_loopback(),
            };
            let oldest = inside
                .held
                .iter()
                .filter(|(_, held)| gives_way(held))
                .map(|(id, held)| (id, now.saturating_duration_since(held.since) < GRACE, inside.has(&held.from.who)))
                .filter(|(_, young, has)| !young || *has > mine + 1)
                .min_by_key(|(_, young, has)| (*young, std::cmp::Reverse(*has)));
            let oldest = *oldest?.0;
            if let Some(held) = inside.take(oldest) {
                let _ = held.out.send(());
            }
        }
        if here {
            inside.here += 1;
        } else {
            inside.elsewhere += 1;
        }
        *inside.by.entry(who).or_default() += 1;
        if let Some(network) = network {
            *inside.within.entry(network).or_default() += 1;
        }
        let id = inside.next;
        inside.next += 1;
        let (out, over) = oneshot::channel();
        inside.held.insert(id, Held { from, since: now, out });
        Some((Place { id, inside: self.inside.clone() }, Turn(Some(over))))
    }

    /// As they are, their time told by `clock`.
    #[cfg(test)]
    pub(crate) fn on(self, clock: &Clock) -> Knocks {
        Knocks { clock: Some(clock.clone()), ..self }
    }

    /// How many places are taken now.
    #[cfg(test)]
    fn taken(&self) -> usize {
        let inside = locked(&self.inside);
        assert_eq!((inside.held.len(), inside.by.values().sum::<usize>()), (inside.here + inside.elsewhere, inside.here + inside.elsewhere));
        assert_eq!(inside.within.values().sum::<usize>(), inside.held.values().filter(|held| held.from.network.is_some()).count());
        inside.held.len()
    }
}

/// A clock that stands still until a test moves it on, so no place grows old
/// because the machine was slow.
#[cfg(test)]
#[derive(Clone)]
pub(crate) struct Clock(Arc<Mutex<Instant>>);

#[cfg(test)]
impl Clock {
    pub(crate) fn stopped() -> Clock {
        Clock(Arc::new(Mutex::new(Instant::now())))
    }

    pub(crate) fn pass(&self, time: Duration) {
        *self.0.lock().unwrap() += time;
    }

    fn now(&self) -> Instant {
        *self.0.lock().unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SMALL: Room = Room { each: 2, elsewhere: 3, here: 2 };

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    #[test]
    fn one_address_takes_its_own_places_and_never_everyones() {
        let knocks = Knocks::new("tests", SMALL);
        let (a, b) = (knocks.enter(ip("192.0.2.7")).unwrap(), knocks.enter(ip("192.0.2.7")).unwrap());
        assert!(knocks.enter(ip("192.0.2.7")).is_none(), "its third");
        let other = knocks.enter(ip("192.0.2.8")).expect("another address still has room");
        // Every place elsewhere is taken: one more address has one of the two.
        let third = knocks.enter(ip("192.0.2.9")).expect("the first has more than its share");
        assert!(knocks.enter(ip("192.0.2.10")).is_none(), "one each");
        // Let go of, a place is free at once, and nothing is kept of its address.
        drop((a, b, third));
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

    /// The devices of a local network share one /64: each is counted by itself,
    /// as it is by a private IPv4 address, and one that takes its own places
    /// keeps no other out.
    #[test]
    fn each_device_on_an_ipv6_local_network_has_its_own_places() {
        let knocks = Knocks::new("tests", Room { each: 2, elsewhere: 8, here: 2 });
        let busy = (knocks.enter(ip("fd12:3456:789a:1::7")).unwrap(), knocks.enter(ip("fd12:3456:789a:1::7")).unwrap());
        assert!(knocks.enter(ip("fd12:3456:789a:1::7")).is_none(), "its third");
        let phone = knocks.enter(ip("fd12:3456:789a:1::8")).expect("another device of the same network");
        assert_eq!(knocks.taken(), 3);
        drop((busy, phone));
        assert_eq!(knocks.taken(), 0, "nothing is kept of them, nor of their network");
        assert!(locked(&knocks.inside).within.is_empty());
    }

    /// A device can give itself any number of addresses in its local network's
    /// /64: together they never have more than half the places, and none of
    /// anyone's outside it.
    #[test]
    fn one_ipv6_local_network_never_takes_everyones_places() {
        let knocks = Knocks::new("tests", Room { each: 2, elsewhere: 8, here: 2 });
        let elsewhere = (knocks.enter(ip("192.168.1.9")).unwrap(), knocks.enter(ip("192.168.1.9")).unwrap());
        let mut made_up: Vec<_> = (0..40).filter_map(|n| knocks.enter(ip(&format!("fd12:3456:789a:1::{n:x}")))).collect();
        assert_eq!((made_up.len(), knocks.taken()), (4, 6), "half of them");
        assert!(knocks.enter(ip("fd12:3456:789a:2::1")).is_some(), "another network has room");
        assert!(knocks.enter(ip("2001:db8::1")).is_some() && knocks.enter(ip("192.168.1.10")).is_some(), "and so has anyone else");
        assert!(elsewhere.0 .0.let_in() && elsewhere.1 .0.let_in(), "neither was put out for them");
        assert!(made_up.remove(0).0.let_in());
        assert!(knocks.enter(ip("fd12:3456:789a:1::ff")).is_some(), "one known makes room in its network");
    }

    /// A few addresses that dial faster than places grow old have every one of
    /// them, all young: a newcomer still gets in at once, at the cost of the
    /// one with the most, and is not put out for their next dials.
    #[test]
    fn a_few_addresses_that_dial_again_and_again_keep_no_newcomer_out() {
        let knocks = Knocks::new("tests", Room { each: 8, elsewhere: 32, here: 32 });
        let start = Instant::now();
        // Sixteen dials a second, each of four addresses in its turn, which
        // lets its own oldest go for it.
        let at = |n: u32| start + n * Duration::from_millis(62);
        let mut dialed: [std::collections::VecDeque<_>; 4] = Default::default();
        let mut dial = |n: u32| {
            let own = &mut dialed[n as usize % 4];
            if own.len() == 8 {
                own.pop_front();
            }
            own.extend(knocks.enter_at(ip(&format!("203.0.113.{}", n % 4)), at(n)));
        };
        for n in 0..320 {
            dial(n);
        }
        assert_eq!(knocks.taken(), 32);
        let now = at(320);
        assert!(locked(&knocks.inside).held.values().all(|held| now - held.since < GRACE), "every place is young");
        let slow = knocks.enter_at(ip("192.0.2.1"), now).expect("a newcomer gets in all the same");
        let second = knocks.enter_at(ip("192.0.2.2"), now).expect("and the next");
        // A slow handshake, for nearly all of its grace.
        for n in 320..350 {
            dial(n);
        }
        assert!(slow.0.let_in() && second.0.let_in(), "neither was put out by the dials after it");
        assert!(knocks.taken() <= 32);
    }

    /// While every place is young, only an address with more than the
    /// newcomer's gives one up, its oldest: never one's only place, and never
    /// to and fro between two that have as many.
    #[tokio::test]
    async fn a_young_place_goes_only_to_an_address_that_has_fewer() {
        let knocks = Knocks::new("tests", Room { each: 3, elsewhere: 5, here: 2 });
        let now = Instant::now();
        let over = |turn: &mut Turn| futures_util::FutureExt::now_or_never(turn.is_over()).is_some();
        let enter = |at: &str| knocks.enter_at(ip(at), now);
        let mut only = enter("192.0.2.1").unwrap();
        let mut here = enter("127.0.0.1").unwrap();
        let mut busy: Vec<_> = (0..3).map(|_| enter("192.0.2.7").unwrap()).collect();
        let _fifth = enter("192.0.2.2").unwrap();
        assert!(enter("192.0.2.7").is_none(), "its own are full: it waits for them");
        let _sixth = enter("192.0.2.3").expect("three against none");
        assert!(over(&mut busy[0].1), "its oldest went");
        let _seventh = enter("192.0.2.4").expect("two against none");
        assert!(over(&mut busy[1].1) && !over(&mut busy[2].1));
        assert!(enter("192.0.2.5").is_none() && enter("192.0.2.7").is_none(), "one each, none to spare");
        assert!(!over(&mut only.1) && !over(&mut here.1));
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
    }

    /// An address that has the most places, each let go of and taken anew
    /// before its grace is up, was the only one looked at: nothing of it could
    /// go, so a newcomer was refused beside places that had been held for a
    /// minute.
    #[tokio::test]
    async fn an_address_that_dials_again_and_again_shields_no_stale_place() {
        let knocks = Knocks::new("tests", Room { each: 4, elsewhere: 6, here: 2 });
        let start = Instant::now();
        let after = |s: u64| start + Duration::from_secs(s);
        let over = |mut turn: Turn| async move { tokio::time::timeout(Duration::from_millis(20), turn.is_over()).await.is_ok() };
        let (_here, here_turn) = knocks.enter_at(ip("127.0.0.1"), start).unwrap();
        let (_one, one_turn) = knocks.enter_at(ip("192.0.2.1"), start).unwrap();
        let (_two, two_turn) = knocks.enter_at(ip("192.0.2.2"), start).unwrap();
        let mut busy: Vec<_> = (0..4).map(|_| knocks.enter_at(ip("192.0.2.7"), after(60)).unwrap()).collect();
        let first = knocks.enter_at(ip("192.0.2.9"), after(60)).expect("a stale place gives way");
        let second = knocks.enter_at(ip("192.0.2.10"), after(60)).expect("and the other");
        assert!(over(one_turn).await && over(two_turn).await, "the stale ones went");
        assert!(!over(here_turn).await, "never this machine's");
        let third = knocks.enter_at(ip("192.0.2.9"), after(61)).expect("every one left is young: the busy address gives one up");
        let (_first_busy, first_busy_turn) = busy.remove(0);
        assert!(over(first_busy_turn).await, "its oldest");
        drop(third);
        let _again = knocks.enter_at(ip("192.0.2.7"), after(61)).expect("there is room");
        // Its own places full, it is its own oldest that goes, not another's.
        let (_busiest, busiest_turn) = busy.remove(0);
        let _more = knocks.enter_at(ip("192.0.2.7"), after(63)).expect("its oldest gives way");
        assert!(over(busiest_turn).await && !over(first.1).await && !over(second.1).await);
    }
}
