//! Accounts a thread's person must verify before their provider serves them
//! (Antigravity's `Verify your account to continue.`), as a node says a turn
//! failed on one ([`pill_proto::verification`]).
//!
//! The address to open carries a one-time sign-in token. It is held here in
//! memory alone, for [`VERIFICATION_TTL_MS`] and at most [`MOST_PENDING`] of
//! them, and told only to the owner's screens that have the thread open
//! ([`crate::clients::Lines`]): it signs whoever opens it in as them. As it
//! comes, and again as one opens the thread while it stands, so a page
//! loaded again still has it. Nothing here writes it, logs it or gives it
//! to a tool.
//!
//! One of an account leased from a pool never gets here: the node drops it,
//! and the hub drops it again ([`crate::nodes`]), whatever the node says.
//! Nor does any on a hub that offers no card to open it from ([`FEATURE`]).

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, PoisonError};

use pill_proto::verification::{google_verification_action_url, VerificationRequired, VerificationRequiredFrame, MOST_VERIFICATION_REASON, VERIFICATION_TTL_MS};
use pill_proto::wire::{HARNESS_SIGNED_IN, HARNESS_SIGN_IN_WAITING};
use pill_proto::{Millis, NodeId, ThreadId};

/// The product feature whose card the address is opened from: a hub that
/// does not offer it holds and tells none.
pub const FEATURE: &str = "antigravity_verification";

/// The most verifications held at once, one to a thread: past it, the oldest
/// goes first.
pub const MOST_PENDING: usize = 256;

/// The verifications that stand, by thread.
#[derive(Default)]
pub struct Verifications {
    held: Mutex<Held>,
}

#[derive(Default)]
struct Held {
    pending: HashMap<ThreadId, VerificationRequired>,
    /// Whether they are being swept: one task does, however often the last
    /// goes and another comes.
    swept: bool,
    /// The machines last said to wait for Antigravity's sign-in there.
    signing_in: HashSet<NodeId>,
}

/// What [`Verifications::hold`] leaves its caller to do.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Holding {
    /// Nobody sweeps them yet: whoever is told so does, until
    /// [`Verifications::sweep`] says none is left.
    pub sweep: bool,
    /// The threads whose own went to make room, to be told it is over.
    pub let_go: Vec<ThreadId>,
}

/// What the screens may be told of `frame` at `now`: none unless it is
/// Antigravity's and its address is one a person may be offered to open
/// ([`google_verification_action_url`]), whatever the node held it to. The reason
/// is bounded, on one line, and no link in it keeps its query.
pub fn checked(frame: VerificationRequiredFrame, now: Millis) -> Option<VerificationRequired> {
    let VerificationRequiredFrame { thread, harness, reason, verification_url, credentials_cleared } = frame;
    if pill_proto::api::harness_id(&harness) != "antigravity" {
        return None;
    }
    let verification_url = google_verification_action_url(&verification_url)?.to_owned();
    let reason = crate::grant_broker::sanitize_feedback_reason(&reason);
    let reason = reason.split(|c: char| c.is_whitespace() || c.is_control()).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    Some(VerificationRequired {
        thread,
        harness: "antigravity".into(),
        reason: reason.chars().take(MOST_VERIFICATION_REASON).collect(),
        verification_url,
        credentials_cleared,
        expires_at: now + VERIFICATION_TTL_MS,
    })
}

impl Verifications {
    fn held(&self, now: Millis) -> std::sync::MutexGuard<'_, Held> {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        held.pending.retain(|_, one| one.expires_at > now);
        held
    }

    /// Holds `required`, in place of the thread's last.
    pub fn hold(&self, required: VerificationRequired, now: Millis) -> Holding {
        let mut held = self.held(now);
        held.pending.insert(required.thread.clone(), required);
        let mut let_go = Vec::new();
        while held.pending.len() > MOST_PENDING {
            let Some(oldest) = held.pending.values().min_by_key(|one| one.expires_at).map(|one| one.thread.clone()) else { break };
            held.pending.remove(&oldest);
            let_go.push(oldest);
        }
        Holding { sweep: !std::mem::replace(&mut held.swept, true), let_go }
    }

    /// What stands for `thread`, if anything.
    pub fn of(&self, thread: &ThreadId, now: Millis) -> Option<VerificationRequired> {
        self.held(now).pending.get(thread).cloned()
    }

    /// `thread`'s stands no longer. Whether one did.
    pub fn clear(&self, thread: &ThreadId, now: Millis) -> bool {
        self.held(now).pending.remove(thread).is_some()
    }

    /// None stands any longer: the threads one did for.
    pub fn clear_all(&self, now: Millis) -> Vec<ThreadId> {
        self.held(now).pending.drain().map(|(thread, _)| thread).collect()
    }

    /// Lets go of what has lapsed: its address is not kept past its time,
    /// though nobody asks for it. Whether any stands: with none left the
    /// sweeping is over, and the next one held starts it again.
    pub fn sweep(&self, now: Millis) -> bool {
        let mut held = self.held(now);
        held.swept = !held.pending.is_empty();
        held.swept
    }

    /// How Antigravity's own sign-in on `node` stands, as the machine says
    /// it. Whether that is a sign-in seen to wait there, now done: one that
    /// was signed in all along ends nothing.
    pub fn sign_in_said(&self, node: &NodeId, state: &str) -> bool {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        if state == HARNESS_SIGN_IN_WAITING {
            held.signing_in.insert(node.clone());
            return false;
        }
        held.signing_in.remove(node) && state == HARNESS_SIGNED_IN
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: Millis = 1_000_000;

    fn thread(n: u64) -> ThreadId {
        ThreadId::parse(&format!("thr_{n:026}")).unwrap()
    }

    fn said(n: u64, url: &str) -> VerificationRequiredFrame {
        VerificationRequiredFrame { thread: thread(n), harness: "antigravity".into(), reason: "Verify your account to continue.".into(), verification_url: url.into(), credentials_cleared: true }
    }

    const LINK: &str = "https://accounts.google.com/v3/signin/continue?plt=SECRET";

    #[test]
    fn only_antigravitys_own_google_address_is_taken_and_its_reason_is_plain() {
        let live = format!("{LINK}&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser");
        assert_eq!(checked(said(1, &live), NOW).unwrap().verification_url, live);
        let taken = checked(said(1, LINK), NOW).unwrap();
        assert_eq!((taken.verification_url.as_str(), taken.expires_at, taken.credentials_cleared), (LINK, NOW + VERIFICATION_TTL_MS, true));
        for url in ["http://accounts.google.com/x", "https://sites.google.com/view/phish?next=https://accounts.google.com/", "https://evilgoogle.com/x", "https://google.com.evil.com/x", "https://a@accounts.google.com/x", "javascript:alert(1)", "",
            // Google's sign-in, but another page of it, no token, or on to elsewhere.
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https://evil.example/&plt=x", "https://accounts.google.com/v3/signin/identifier?plt=x&continue=https://developers.google.com/x", "https://accounts.google.com/signin/continue?plt=x&continue=https://developers.google.com/x",
            "https://accounts.google.com/ServiceLogin?continue=https://sites.google.com/view/phish", "https://accounts.google.com/Logout", "https://accounts.google.com/v3/signin/continue/../../../o/oauth2/v2/auth?plt=x", "https://accounts.google.com/v3/signin/continue",
            "https://accounts.google.com/v3/signin/continue?plt=&continue=https://developers.google.com/x", "https://accounts.google.com/v3/signin/continue?plt=x&continue=https://accounts.google.com/o/oauth2/v2/auth", "https://accounts.google.com/v3/signin/continue?plt=x&continue=https://sites.google.com/view/phish"] {
            assert_eq!(checked(said(1, url), NOW), None, "{url}");
        }
        assert_eq!(checked(VerificationRequiredFrame { harness: "codex".into(), ..said(1, LINK) }, NOW), None);
        let long = format!("See\n{LINK} \u{7}now {}", "é".repeat(900));
        let taken = checked(VerificationRequiredFrame { reason: long, ..said(1, LINK) }, NOW).unwrap();
        assert!(taken.reason.starts_with("See https://accounts.google.com/v3/signin/continue now é"), "{}", taken.reason);
        assert_eq!(taken.reason.chars().count(), MOST_VERIFICATION_REASON);
    }

    #[test]
    fn one_stands_to_a_thread_until_its_time_or_its_end() {
        let all = Verifications::default();
        all.hold(checked(said(1, LINK), NOW).unwrap(), NOW);
        let newer = format!("{LINK}2");
        all.hold(checked(said(1, &newer), NOW + 5).unwrap(), NOW + 5);
        assert_eq!(all.of(&thread(1), NOW + 5).unwrap().verification_url, newer);
        assert_eq!(all.of(&thread(2), NOW + 5), None);
        assert!(all.of(&thread(1), NOW + 4 + VERIFICATION_TTL_MS).is_some());
        assert_eq!(all.of(&thread(1), NOW + 5 + VERIFICATION_TTL_MS), None, "lapsed");
        all.hold(checked(said(1, LINK), NOW).unwrap(), NOW);
        assert!(all.clear(&thread(1), NOW) && !all.clear(&thread(1), NOW));
        for n in [3, 4] {
            all.hold(checked(said(n, LINK), NOW).unwrap(), NOW);
        }
        assert!(all.sweep(NOW));
        assert_eq!(all.clear_all(NOW).len(), 2);
        assert!(!all.sweep(NOW));
    }

    /// One task sweeps them, however often the last goes and another comes
    /// before it next looks; once it found none, the next one held starts it.
    #[test]
    fn they_are_swept_by_one_task_at_a_time() {
        let all = Verifications::default();
        let hold = |n: u64| all.hold(checked(said(n, LINK), NOW).unwrap(), NOW).sweep;
        assert!(hold(1), "the first");
        assert!(!hold(2));
        for _ in 0..3 {
            all.clear_all(NOW);
            assert!(!hold(1), "still swept");
        }
        assert!(all.sweep(NOW), "one stands: it goes on");
        assert!(!hold(3));
        all.clear_all(NOW);
        assert!(!all.sweep(NOW), "none left: it ends");
        assert!(hold(1), "and starts again");
        assert!(!all.sweep(NOW + VERIFICATION_TTL_MS), "lapsed");
    }

    /// A machine's own sign-in ends them once it was seen to wait: never one
    /// that is only looked at, called off or failed.
    #[test]
    fn a_machines_sign_in_is_done_once_it_waited() {
        let all = Verifications::default();
        let (mac, other) = (NodeId::parse(&format!("nod_{:026}", 1)).unwrap(), NodeId::parse(&format!("nod_{:026}", 2)).unwrap());
        assert!(!all.sign_in_said(&mac, HARNESS_SIGNED_IN), "signed in all along");
        assert!(!all.sign_in_said(&mac, HARNESS_SIGN_IN_WAITING));
        assert!(!all.sign_in_said(&other, HARNESS_SIGNED_IN), "another machine's");
        assert!(all.sign_in_said(&mac, HARNESS_SIGNED_IN));
        assert!(!all.sign_in_said(&mac, HARNESS_SIGNED_IN), "once");
        assert!(!all.sign_in_said(&mac, HARNESS_SIGN_IN_WAITING));
        assert!(!all.sign_in_said(&mac, pill_proto::wire::HARNESS_SIGNED_OUT), "called off");
        assert!(!all.sign_in_said(&mac, HARNESS_SIGNED_IN));
    }

    #[test]
    fn past_the_bound_the_oldest_goes_first() {
        let all = Verifications::default();
        let last = MOST_PENDING as u64;
        for n in 0..last {
            assert_eq!(all.hold(checked(said(n, LINK), NOW + n as Millis).unwrap(), NOW + n as Millis).let_go, []);
        }
        let now = NOW + last as Millis;
        assert_eq!(all.hold(checked(said(last, LINK), now).unwrap(), now).let_go, [thread(0)], "said, so its screens are told");
        assert_eq!(all.clear_all(now).len(), MOST_PENDING);
        all.hold(checked(said(1, LINK), now).unwrap(), now);
        assert!(all.of(&thread(0), now).is_none() && all.of(&thread(1), now).is_some());
    }
}
