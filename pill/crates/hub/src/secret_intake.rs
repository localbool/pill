//! The hub's side of a `secrets.pill.link` form (VC-1): a line that opens
//! with [`ClientFrame::SecretIntake`] in place of a hello, through the
//! relay's end-to-end tunnel or straight to the hub. It is told the form's
//! spec (`get_spec`) or hands the secret typed in (`submit`), and is never
//! a device's: no rows, feed, command or pairing.
//!
//! What holds it to that (the spec addendum's Layer 3):
//! - the token: 256 bits, kept as its SHA-256 digest alone, good 15
//!   minutes by default and 60 at most, spent once, in one write, on a
//!   submit that is kept (`keys.db`'s `secret_intake_token`); one that
//!   takes the Vault password (VP-1), also on its third wrong one; one that
//!   answers a card's share (PC-2 N3d), as soon as that share is answered
//!   anywhere or withdrawn;
//! - the feed (`pill_sync`): at most 8 such lines at once, one `get_spec`
//!   and one `submit` each, closed at once on a refusal;
//! - here: a token is looked up first, and one that is good is answered
//!   whatever was tried before it, so nobody trying made-up ones keeps a real
//!   form out. One that is not (never made, lapsed, spent) is counted, and
//!   past 10 a minute from one address (through the relay, which has none, of
//!   one token), or 100 from everywhere, is told to wait, not why. What keeps
//!   a token from being guessed is its 256 bits, never this.
//!
//! A value goes from the frame to the key store in buffers wiped when
//! dropped; it is never logged, written to the record, or told back.
//!
//! [`ClientFrame::SecretIntake`]: pill_proto::client::ClientFrame::SecretIntake

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pill_proto::vault::{CardApprovalOption, CardApprovalSpec, SecretIntake, SecretIntakeKept, SecretIntakeMode, SecretIntakeReply, SecretIntakeSpec, INTAKE_TOKEN_PREFIX, SECRET_INTAKE_PICTURE_MOST, VAULT_UNLOCK_TRIES_MOST};
use pill_proto::{Actor, Command, Envelope, Member, MemberRole, Rejected, Workspace, WORKSPACE_KEY};
use serde_json::{json, Value};
use zeroize::Zeroizing;

use crate::keys::vault_lock::Proof;
use crate::vault::Ticket;
use crate::vault_unlock::NotOpened;
use crate::way_in::WayIn;

/// The most unknown, lapsed or spent tokens taken a minute from one peer: a
/// screen's address, or, for a stream through the relay (which has none), the
/// token it shows. Never one count for every stream through the relay, which
/// anyone could fill for all the others.
pub const FAILED_MOST: usize = 10;
/// And from everyone together: a cap over every peer, on what is kept of
/// them too. It is told to tokens that are not good alone.
pub const FAILED_MOST_ALL: usize = 100;
/// The window both are counted in.
pub const FAILED_WINDOW: Duration = Duration::from_secs(60);

/// What a refused token is told: the same whether it was never made, has
/// lapsed or was spent, so a try learns nothing of which.
pub const EXPIRED: &str = "this link has expired or was used: ask for a new one";
/// The owner keeps unlocking to the app: said to a link made before too.
pub(crate) const IN_THE_APP_ALONE: &str = "the owner unlocks the vault in the app's Inbox alone: no unlock link is made or taken";
/// What a card share's form is told once its ask waits no more: answered
/// here or in the app, withdrawn, or its approval spent.
pub const HANDLED: &str = "This approval request has already been handled or expired.";
/// What a form is told when what it asks about could not be read just then:
/// nothing was tried, and its link is as good as it was. The form stays open
/// on these words (`vaultRefusal` in the client's `early.ts`).
const UNREAD: &str = "the hub could not read this request: try again";
/// What a try with a token that is not good is told while too many failed.
pub const TOO_MANY: &str = "too many tries with links that are no longer good: wait a minute and try again";

/// Failed tries, by peer and in all, each a list of when.
#[derive(Default)]
struct Failed {
    by_peer: HashMap<String, VecDeque<Instant>>,
    all: VecDeque<Instant>,
}

impl Failed {
    fn forget(list: &mut VecDeque<Instant>, now: Instant) {
        while list.front().is_some_and(|at| now.saturating_duration_since(*at) >= FAILED_WINDOW) {
            list.pop_front();
        }
    }
}

/// Why an unlock link's answer was not taken.
enum NotUnlocked {
    /// What was typed: the form is shown again while its link is good.
    /// Only ever said once the link itself was weighed.
    Tried(String),
    /// The link itself, as things are now: nothing of it is shown.
    Untold(String),
}

impl From<String> for NotUnlocked {
    fn from(why: String) -> NotUnlocked {
        NotUnlocked::Tried(why)
    }
}

/// The intake: the way in, to keep and answer with, and the failed tries
/// counted over the last minute.
pub struct Intake {
    way: Arc<WayIn>,
    failed: Mutex<Failed>,
}

impl Intake {
    pub fn new(way: Arc<WayIn>) -> Intake {
        Intake { way, failed: Mutex::new(Failed::default()) }
    }

    fn failed(&self) -> std::sync::MutexGuard<'_, Failed> {
        self.failed.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Whether `peer`'s tries with tokens that are not good are told to wait
    /// now (its own ten, or everyone's hundred), the old ones forgotten first.
    fn shut(&self, peer: &str, now: Instant) -> bool {
        let mut failed = self.failed();
        Failed::forget(&mut failed.all, now);
        failed.by_peer.retain(|_, list| {
            Failed::forget(list, now);
            !list.is_empty()
        });
        failed.all.len() >= FAILED_MOST_ALL || failed.by_peer.get(peer).is_some_and(|list| list.len() >= FAILED_MOST)
    }

    fn count_failed(&self, peer: &str, now: Instant) {
        let mut failed = self.failed();
        failed.all.push_back(now);
        while failed.all.len() > FAILED_MOST_ALL {
            failed.all.pop_front();
        }
        let list = failed.by_peer.entry(peer.to_owned()).or_default();
        list.push_back(now);
        while list.len() > FAILED_MOST {
            list.pop_front();
        }
    }

    /// A form's frame, answered. Its token is looked up by digest alone.
    /// `peer` is the screen's address, none for a stream through the relay.
    pub async fn answer(&self, frame: SecretIntake, peer: Option<String>) -> SecretIntakeReply {
        // What was typed is wiped whichever way this ends, a link refused
        // before anything of it is read too.
        let mut typed = pill_proto::vault::WipedIntake(frame);
        let frame = &mut typed.0;
        let now = Instant::now();
        // A link made by another hub is refused before its token is
        // looked up (or counted against this one's tries).
        if let Some(key) = frame.hub_key().map(str::trim).filter(|key| !key.is_empty()) {
            let places = &self.way.places;
            if key != places.hub_key() && places.relay_key().as_deref() != Some(key) {
                return SecretIntakeReply::refused("this link is for another hub");
            }
        }
        let token = frame.token().trim();
        let shaped = token.strip_prefix(INTAKE_TOKEN_PREFIX).is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()));
        let digest = crate::keys::digest(token);
        let at = self.way.clock.now();
        // One that could not be read is not one that is no good: it is asked
        // for again, and counts as no failed try of whoever showed it.
        let kept = match if shaped { self.way.keys.intake_spec(&digest, at) } else { Ok(None) } {
            Ok(kept) => kept,
            Err(why) => return SecretIntakeReply::refused(unread(why)),
        };
        let Some((spec, expires_at)) = kept else {
            let peer = peer.unwrap_or_else(|| format!("relay:{digest}"));
            if self.shut(&peer, now) {
                return SecretIntakeReply::refused(TOO_MANY);
            }
            self.count_failed(&peer, now);
            return SecretIntakeReply::refused(EXPIRED);
        };
        let Ok(mut ticket) = serde_json::from_str::<Ticket>(&spec) else {
            return SecretIntakeReply::refused(EXPIRED);
        };
        if ticket.mode == SecretIntakeMode::CardApprove {
            return self.card_share(frame, &ticket, &digest, expires_at).await;
        }
        match frame {
            SecretIntake::GetSpec { .. } if ticket.mode == SecretIntakeMode::VaultUnlock => {
                // Told to unlock in the app alone since it was sent, a link
                // says nothing of the ask it was for.
                if let Err(rejected) = self.way.channels_may_unlock().await {
                    return SecretIntakeReply::refused(unlock_said(rejected));
                }
                if let Err(why) = self.has_tries(&digest) {
                    return SecretIntakeReply::refused(why);
                }
                let minter = match self.way.keys.intake_minter(&digest, at) {
                    Ok(Some(minter)) => minter,
                    Ok(None) => return SecretIntakeReply::refused(EXPIRED),
                    Err(why) => return SecretIntakeReply::refused(unread(why)),
                };
                match self.unlock_shown(&mut ticket, &minter).await {
                    Ok(()) => SecretIntakeReply { ok: true, spec: Some(self.spec(&ticket, &digest, expires_at).await), kept: None, error: None },
                    Err(why) => SecretIntakeReply::refused(why),
                }
            }
            SecretIntake::GetSpec { .. } => SecretIntakeReply { ok: true, spec: Some(self.spec(&ticket, &digest, expires_at).await), kept: None, error: None },
            SecretIntake::Submit { payload, deny, use_recovery_key, .. } if ticket.mode != SecretIntakeMode::Intake => {
                let raw = Zeroizing::new(payload.as_str().unwrap_or_default().to_owned());
                wipe(payload);
                let done = match ticket.mode {
                    SecretIntakeMode::VaultPasswordSetup => self.set_up(&digest, raw).await.map_err(NotUnlocked::Tried),
                    _ => self.unlock(&mut ticket, &digest, *deny, *use_recovery_key, raw).await,
                };
                match done {
                    Ok(kept) => SecretIntakeReply { ok: true, spec: None, kept: Some(kept), error: None },
                    Err(NotUnlocked::Untold(why)) => SecretIntakeReply::refused(why),
                    // A wrong password leaves the link good for its other
                    // tries: the form is told how many are left. One not
                    // read just now is not one that is spent.
                    Err(NotUnlocked::Tried(why)) => {
                        let good = ticket.mode == SecretIntakeMode::VaultUnlock
                            && !matches!(self.way.keys.intake_spec(&digest, self.way.clock.now()), Ok(None))
                            && !matches!(self.tries_left(&digest), Ok(None | Some(0)));
                        let left = if good { Some(self.spec(&ticket, &digest, expires_at).await) } else { None };
                        SecretIntakeReply { ok: false, spec: left, kept: None, error: Some(why) }
                    }
                }
            }
            SecretIntake::Submit { label, payload, .. } => {
                let raw = Zeroizing::new(match &*payload {
                    Value::String(text) => text.clone(),
                    other => other.to_string(),
                });
                wipe(payload);
                match self.submit(&ticket, &digest, label.take(), raw).await {
                    Ok(kept) => SecretIntakeReply { ok: true, spec: None, kept: Some(kept), error: None },
                    Err(why) => SecretIntakeReply::refused(why),
                }
            }
        }
    }

    /// What a form is shown: what is asked for, and the assistant it goes
    /// to by the name and picture the workspace gives it. A picture not
    /// kept here, or too large for one message of the line, is left out.
    async fn spec(&self, ticket: &Ticket, digest: &str, expires_at: pill_proto::Millis) -> SecretIntakeSpec {
        let workspace = self.way.record.read_fast(|store| store.find::<Workspace>(WORKSPACE_KEY)).await.ok().flatten();
        let assistant_name = workspace.as_ref().map(Workspace::effective_assistant_name).filter(|name| !name.trim().is_empty());
        let assistant_picture = workspace
            .as_ref()
            .and_then(|ws| ws.assistant_picture.as_deref())
            .and_then(|at| self.way.pictures.get(at))
            .filter(|picture| picture.bytes.len() <= SECRET_INTAKE_PICTURE_MOST)
            .map(|picture| format!("data:{};base64,{}", picture.media_type, crate::pictures::base64_encode(&picture.bytes)));
        SecretIntakeSpec {
            title: ticket.title.clone(),
            what: ticket.what.clone(),
            requester: ticket.requester.clone(),
            name: ticket.name.clone(),
            secret_kind: ticket.kind,
            label: ticket.label.clone(),
            fields: ticket.fields.clone(),
            scope: ticket.scope,
            expires_at,
            mode: ticket.mode,
            action: ticket.action,
            target: ticket.target.clone(),
            amount: ticket.amount,
            currency: ticket.currency.clone(),
            card_save: ticket.card_save.clone(),
            card_label: ticket.card_label.clone(),
            // Not read, none is told: never as many as a new link's.
            attempts_remaining: if ticket.mode == SecretIntakeMode::VaultUnlock { self.tries_left(digest).ok().flatten() } else { None },
            assistant_name,
            assistant_picture,
            card: None,
        }
    }

    /// A card share's form (PC-2 N3d): shown as the share stands now, and
    /// answered as the member its ask is to. Whatever is wrong with an
    /// answer is said with the link still good (the spec beside it); a share
    /// that waits no more spends every link to it.
    async fn card_share(&self, frame: &mut SecretIntake, ticket: &Ticket, digest: &str, expires_at: pill_proto::Millis) -> SecretIntakeReply {
        // Taken out of the frame first, so it is wiped whatever comes next.
        let typed = match frame {
            SecretIntake::GetSpec { .. } => None,
            SecretIntake::Submit { payload, deny, use_recovery_key, .. } => {
                let typed = card_answer(payload).filter(|_| !*deny && !*use_recovery_key);
                wipe(payload);
                Some(typed)
            }
        };
        let way = &self.way;
        let Some(ask) = &ticket.ask else { return SecretIntakeReply::refused(EXPIRED) };
        let over = || async {
            crate::cards::burn_links(way, ask).await;
            SecretIntakeReply::refused(HANDLED)
        };
        if !way.cards_enabled() {
            return over().await;
        }
        let unread = |why: String| {
            eprintln!("pill-hub: a card share's form for {ask} was not read: {why}");
            SecretIntakeReply::refused(UNREAD)
        };
        let cards = match way.cards() {
            Ok(cards) => cards,
            Err(why) => return unread(why),
        };
        let found = match crate::cards::app::waiting(way, &cards, ask).await {
            Ok(Some(found)) => found,
            Ok(None) => return over().await,
            Err(why) => return unread(why),
        };
        // Sealed since its link was made, whoever made it: answered in the
        // app, as none is sent for it either (`approve_link::links_for`).
        match crate::cards::approve_link::walled(way, &found.row).await {
            Ok(false) => {}
            Ok(true) => return over().await,
            Err(why) => return unread(why),
        }
        let spec = self.card_spec(ticket, digest, expires_at, &found).await;
        let Some(typed) = typed else { return SecretIntakeReply { ok: true, spec: Some(spec), kept: None, error: None } };
        // Nothing is spent on an answer that is not one: the form says why.
        let again = |why: String| SecretIntakeReply { ok: false, spec: Some(spec.clone()), kept: None, error: Some(why) };
        let Some((choice, password)) = typed else { return again("choose one of this request's answers".into()) };
        let Some(choice) = found.options.iter().copied().find(|id| *id == choice) else { return again("this request does not take that answer".into()) };
        if let Some(password) = &password {
            if !matches!(choice, crate::cards::ALLOW_ONCE | crate::cards::ALWAYS) {
                return again("a password goes only with an answer that allows the link".into());
            }
            // The card's own rule, never the Vault password's.
            if let Err(why) = pill_proto::cards::password_ok(password) {
                return again(why);
            }
        }
        let member = match &found.row.to {
            Some(member) => member.clone(),
            None => match self.owner().await {
                Ok(member) => member,
                Err(why) => return again(why),
            },
        };
        let password_set = password.is_some();
        // In a task of its own, which a dropped line does not end.
        let (its_way, its_cards) = (way.clone(), cards.clone());
        let given = crate::cards::app::Given { ask: ask.clone(), choice, password, expect_rev: Some(found.rev), through: "a secret form", link: Some(digest.to_owned()) };
        let given = tokio::spawn(async move { crate::cards::app::answer_from_form(&its_way, &its_cards, member, given).await })
            .await
            .unwrap_or_else(|err| Err(format!("the approval stopped: {err}")));
        if let Err(why) = given {
            // Answered or withdrawn while this one was on its way: over. Else
            // it may be tried again, for as long as its link is good.
            return match crate::cards::app::waiting(way, &cards, ask).await {
                Ok(Some(_)) => match way.keys.intake_spec(digest, way.clock.now()) {
                    Ok(Some(_)) => again(why),
                    Ok(None) => over().await,
                    // Not read is not spent: every link to it stays.
                    Err(why) => unread(why),
                },
                Ok(None) => over().await,
                Err(why) => unread(why),
            };
        }
        eprintln!("pill-hub: a secret form answered the card share {ask}");
        let kept = SecretIntakeKept {
            name: ticket.name.clone(),
            kind: Default::default(),
            label: Some(found.asked.title),
            meta: Some(json!({ "choice": choice, "password_set": password_set })),
            unlocked_until: None,
            denied: choice == crate::cards::DECLINE,
            recovery_key: None,
        };
        SecretIntakeReply { ok: true, spec: None, kept: Some(kept), error: None }
    }

    /// What a card share's form shows: the terms as they stand, and the
    /// answers its ask takes now in the hub's own words, never the ask's,
    /// which its asker may rewrite.
    async fn card_spec(&self, ticket: &Ticket, digest: &str, expires_at: pill_proto::Millis, found: &crate::cards::app::Waiting) -> SecretIntakeSpec {
        let always = if found.row.project.is_some() { "Always in project" } else { "Always in Assistant" };
        let label = |id: &str| match id {
            crate::cards::ALLOW_ONCE => "Allow once",
            crate::cards::ALWAYS => always,
            crate::cards::IN_APP_ONLY => "Keep in-app",
            _ => "Decline",
        };
        let asked = &found.asked;
        let days = asked.expires_in_days.map(|days| u32::try_from(days.max(0)).unwrap_or(u32::MAX));
        let card = CardApprovalSpec {
            title: asked.title.clone(),
            kind: asked.kind.clone(),
            expires_in_days: days,
            // In the words the app's own approval says it in (`expiresWord`).
            expires_label: match (found.hours, days) {
                (Some(..0), _) => "Already expired".into(),
                (Some(0), _) => "In <1 hour".into(),
                (Some(1), _) => "In 1 hour".into(),
                (Some(hours), _) => format!("In {hours} hours"),
                (None, None) => "Never".into(),
                (None, Some(0)) => "In <12 hours".into(),
                (None, Some(1)) => "In 1 day".into(),
                (None, Some(days)) => format!("In {days} days"),
            },
            password: asked.password,
            replaces_yours: asked.replaces_yours,
            preview_hidden: asked.preview_hidden,
            already_public: asked.already_public,
            options: found.options.iter().map(|id| CardApprovalOption { id: (*id).to_owned(), label: label(id).to_owned() }).collect(),
        };
        SecretIntakeSpec { card: Some(card), ..self.spec(ticket, digest, expires_at).await }
    }

    /// How many tries an unlock link has left; none when it is kept no more.
    fn tries_left(&self, digest: &str) -> Result<Option<u32>, String> {
        Ok(self.way.keys.intake_tries(digest)?.map(|had| VAULT_UNLOCK_TRIES_MOST.saturating_sub(had)))
    }

    /// Refused, in a form's words, where an unlock link has no try left: used
    /// up, though it is kept still where it could not be let go of then.
    fn has_tries(&self, digest: &str) -> Result<(), String> {
        match self.tries_left(digest) {
            Ok(None | Some(0)) => Err(EXPIRED.into()),
            Ok(Some(_)) => Ok(()),
            Err(why) => Err(unread(why)),
        }
    }

    /// An unlock link's ticket as it may be shown now, or why nothing of it
    /// is ([`WayIn::unlock_ticket_shown`]). What could not be read is not
    /// taken for what the link was made with: it is asked for again.
    async fn unlock_shown(&self, ticket: &mut Ticket, minter: &str) -> Result<(), String> {
        self.way.unlock_ticket_shown(ticket, minter).await.map_err(unlock_said)
    }

    /// The Vault password typed for one ask (VP-1): the ask answered yes and
    /// its item unlocked for its thread, once; or, with `deny`, answered no.
    /// The link is spent on either, and on the last of
    /// [`VAULT_UNLOCK_TRIES_MOST`] wrong passwords; each try is counted
    /// before its password is checked, so tries sent at once get no more.
    /// `ticket` is brought up to its item as it is now.
    ///
    /// Each of these is written only while the vault may be: a hub being
    /// copied for its move, or moved, refuses the form before a try is
    /// counted. The password is checked in between with nothing held, or a
    /// move would wait for the hash: one that starts meanwhile finds that try
    /// counted, and the link otherwise as good as it was.
    async fn unlock(&self, ticket: &mut Ticket, digest: &str, deny: bool, recovery: bool, raw: Zeroizing<String>) -> Result<SecretIntakeKept, NotUnlocked> {
        let (Some(ask), Some(part)) = (ticket.ask.clone(), ticket.part.clone()) else { return Err(NotUnlocked::Untold(EXPIRED.into())) };
        let (ask, part) = (&ask, &part);
        let way = &self.way;
        let minter = way.keys.intake_minter(digest, way.clock.now()).map_err(|why| NotUnlocked::Untold(unread(why)))?.ok_or_else(|| NotUnlocked::Untold(EXPIRED.into()))?;
        // Told to unlock in the app alone since it was sent, a link says
        // nothing of its ask here either, as `GetSpec` does not.
        way.channels_may_unlock().await.map_err(|rejected| NotUnlocked::Untold(unlock_said(rejected)))?;
        // One answer to an ask at a time, wherever it is typed: held from
        // reading what is asked to the answer given.
        let _turn = way.keys.unlocks.turn(ask).await;
        // Looked at in its turn: the last try of one before may be given back.
        self.has_tries(digest).map_err(NotUnlocked::Untold)?;
        // An ask answered, withdrawn or rewritten since is told so before
        // any password is tried.
        let target = way.vault_unlock_target(ask, part, ticket.part_rev, deny).await;
        // Whether the link may still be taken is weighed once its item is
        // read, and comes before all that was read says: an item hidden
        // from its asker is neither unlocked nor told apart from one gone,
        // by a refusal's words or by a password asked for.
        self.unlock_shown(ticket, &minter).await.map_err(NotUnlocked::Untold)?;
        let ticket = &*ticket;
        let target = target.map_err(unlock_said)?;
        if ticket.part_rev != Some(target.part_rev) {
            return Err("this ask was answered, withdrawn or changed since: ask for a new link".to_owned().into());
        }
        let member = self.owner().await?;
        let id = format!("vault-unlock:{digest}");
        let kept = |unlocked_until, denied| SecretIntakeKept { name: ticket.name.clone(), kind: ticket.kind, label: ticket.label.clone(), meta: None, unlocked_until, denied, recovery_key: None };
        let burnt = || async {
            let _writing = way.vault_writing().await.map_err(|rejected| said(&rejected))?;
            // Spent or lapsed meanwhile, its form is not shown again.
            way.keys.burn_intake_token(digest, way.clock.now())?.map(drop).ok_or_else(|| NotUnlocked::Untold(EXPIRED.into()))
        };
        if deny {
            burnt().await?;
            way.vault_unlock_denied(id, member, &target, "a secret form").await.map_err(|rejected| said(&rejected))?;
            return Ok(kept(None, true));
        }
        if raw.is_empty() {
            return Err("type the Vault password".to_owned().into());
        }
        let now = way.clock.now();
        let tried = {
            let _writing = way.vault_writing().await.map_err(|rejected| said(&rejected))?;
            way.keys.intake_try(digest, VAULT_UNLOCK_TRIES_MOST, now)?
        };
        let Some(left) = tried else { return Err(NotUnlocked::Untold(EXPIRED.into())) };
        let proof = if recovery { Proof::Recovery(raw) } else { Proof::Password(raw) };
        let opened = match way.keys.vault_open(proof, now).await {
            Ok(opened) => opened,
            Err(why @ NotOpened::Wrong { .. }) => {
                if left == 0 {
                    // Refused by a move, or not read, it is as used up: no
                    // try is left, so its form is not shown again.
                    let _ = burnt().await;
                    return Err(NotUnlocked::Untold(format!("{}: this link is used up; ask for a new one", why.said())));
                }
                return Err(format!("{}: {left} {} left", why.said(), if left == 1 { "try" } else { "tries" }).into());
            }
            Err(why) => {
                if let Ok(_writing) = way.vault_writing().await {
                    way.keys.intake_try_back(digest);
                }
                return Err(why.said().into());
            }
        };
        burnt().await?;
        let until = way.vault_unlock_given(id, member, &target, opened).await.map_err(|rejected| said(&rejected))?;
        Ok(kept(Some(until), false))
    }

    /// A Vault password set for the first time (VP-1): the vault locked,
    /// and the recovery key told to the form alone, this once.
    async fn set_up(&self, digest: &str, raw: Zeroizing<String>) -> Result<SecretIntakeKept, String> {
        // Checked before the link is spent, so a short one, or one typed
        // while the hub is moving already, leaves it good. It is spent before
        // the password is hashed, so one sent twice at once is taken once: a
        // move that starts during the hash still refuses the password, and
        // the link is used up.
        crate::keys::vault_lock::password_ok(&raw)?;
        self.way.vault_password_offered().map_err(|rejected| said(&rejected))?;
        self.way.vault_password_settable().map_err(|rejected| said(&rejected))?;
        {
            // Let go before the password is set, which waits for every one
            // that holds it.
            let _writing = self.way.vault_writing().await.map_err(|rejected| said(&rejected))?;
            if self.way.keys.burn_intake_token(digest, self.way.clock.now())?.is_none() {
                return Err(EXPIRED.into());
            }
        }
        let recovery_key = self.way.vault_password_set(raw, crate::vault_unlock::TypedIn::Link).await.map_err(|rejected| said(&rejected))?.recovery_key;
        Ok(SecretIntakeKept { name: "vault-password".into(), kind: Default::default(), label: None, meta: None, unlocked_until: None, denied: false, recovery_key: Some(recovery_key) })
    }

    /// A form's secret, checked, its token spent, and kept: as the ask's
    /// answer (through the way an answer pasted in Inbox goes), or as a new
    /// secret. Checked before the token is spent, so a typo leaves the link
    /// good; once spent, it is never good again however the keeping goes.
    async fn submit(&self, ticket: &Ticket, digest: &str, label: Option<String>, raw: Zeroizing<String>) -> Result<SecretIntakeKept, String> {
        let label = label.map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()).or_else(|| ticket.label.clone());
        let parsed = crate::vault::parse(ticket.kind, &raw, label.as_deref(), &ticket.fields)?;
        drop(raw);
        let keys = &self.way.keys;
        let name = ticket.name.clone();
        if keys.secret_names().iter().any(|(kept, _)| *kept == name) {
            return Err(format!("a secret is kept under `{name}` already: ask for a new link under another name"));
        }
        // What the ask's path would refuse anyway is refused before the link
        // is spent: an ask answered, withdrawn or rewritten since.
        if let (Some(ask), Some(part)) = (&ticket.ask, &ticket.part) {
            let id = ask.clone();
            let row = self.way.record.read_fast(move |store| store.find::<pill_proto::Ask>(id.as_str())).await.map_err(|err| err.to_string())?;
            let open = row.as_ref().is_some_and(|row| {
                matches!(row.state, pill_proto::AskState::Open | pill_proto::AskState::Answered)
                    && row.part_is_active(part)
                    && row.part(part).is_some_and(|found| found.answer.is_none() && ticket.part_rev.is_none_or(|rev| found.updated_rev == rev))
            });
            if !open {
                return Err("this ask was answered, withdrawn or changed since: ask for a new link".into());
            }
        }
        let now = self.way.clock.now();
        // Spent only while the vault may be written: a hub being copied for
        // its move, or moved, refuses the form with its link still good.
        let burnt = || keys.burn_intake_token(digest, now).and_then(|spent| spent.map(drop).ok_or_else(|| EXPIRED.to_owned()));
        match (&ticket.ask, &ticket.part) {
            (Some(ask), Some(part)) => {
                {
                    // Let go before the answer, which takes it itself: a move
                    // that starts in between refuses it, the link used up.
                    let _writing = self.way.vault_writing().await.map_err(|why| said(&why))?;
                    burnt()?;
                }
                let member = match &ticket.minted_by {
                    Some(member) => member.clone(),
                    None => self.owner().await?,
                };
                // As the member answers it in Inbox: the same checks (the
                // ask's reach, a name kept already, one the hub keeps), the
                // same key store write, the record told the name alone.
                // The answer is built as a command directly: its value goes
                // in once, as the member's pasted key, never through a JSON
                // tree left behind.
                let mut answer: pill_proto::command::AskAnswer = serde_json::from_value(json!({
                    "ask": ask,
                    "part": part,
                    "value": { "kind": "given" },
                    "through": "a secret form",
                }))
                .map_err(|err| err.to_string())?;
                answer.expect_rev = ticket.part_rev;
                if let pill_proto::AnswerValue::Given { secret, .. } = &mut answer.value {
                    *secret = Some(pill_proto::dictation::PastedKey(parsed.value.to_string()));
                }
                let command = Command::AskAnswer(answer);
                let id = format!("secret-intake:{digest}");
                let applied = self.way.apply(Envelope::new(id, Actor::Member { member }, command)).await;
                if let Err(rejected) = applied {
                    return Err(said(&rejected));
                }
                let typed = keys.secret_typed(&name).unwrap_or_default();
                eprintln!("pill-hub: a secret form answered ask {ask}'s `{name}`");
                Ok(SecretIntakeKept { name, kind: typed.kind, label: typed.label, meta: typed.meta, unlocked_until: None, denied: false, recovery_key: None })
            }
            _ => {
                let owner = ticket.owner();
                let kept = async {
                    let _writing = self.way.vault_writing().await.map_err(|why| said(&why))?;
                    // Taken since it was looked at above.
                    if keys.secret_kept(&name) {
                        return Ok(None);
                    }
                    self.way.stale_policy_dropped(&name).await.map_err(|why| said(&why))?;
                    // Last, once nothing else can refuse it: a move that
                    // begins before here leaves the link good.
                    burnt()?;
                    keys.put_typed_secret(&name, &parsed.value, now, Some(&owner), &parsed.typed, true)
                };
                let kept = self.way.one_secret(&name, Box::pin(kept)).await?;
                if kept.is_none() {
                    return Err(format!("a secret is kept under `{name}` already: ask for a new link under another name"));
                }
                eprintln!("pill-hub: a secret form kept a {} secret as `{name}`", parsed.typed.kind.as_str());
                Ok(SecretIntakeKept { name, kind: parsed.typed.kind, label: parsed.typed.label.clone(), meta: parsed.typed.meta.clone(), unlocked_until: None, denied: false, recovery_key: None })
            }
        }
    }

    /// The workspace's owner, who answers an ask through a form a thread
    /// sent: the lowest id among the owners, the same every time.
    async fn owner(&self) -> Result<pill_proto::MemberId, String> {
        let members = self.way.record.read(|store| store.all::<Member>()).await.map_err(|err| err.to_string())?;
        members
            .into_iter()
            .filter(|m| m.role == MemberRole::Owner && !m.revoked)
            .map(|m| m.id)
            .min_by(|a, b| a.as_str().cmp(b.as_str()))
            .ok_or_else(|| "this workspace has no owner to answer it".to_owned())
    }
}

/// A card share's answer as its form sends it, `{ "choice": …, "password"?: … }`
/// and nothing else: the password taken out of the frame whole, never copied,
/// and an empty one is none. None for any other shape.
fn card_answer(payload: &mut Value) -> Option<(String, Option<Zeroizing<String>>)> {
    let fields = payload.as_object_mut()?;
    if !fields.keys().all(|key| matches!(key.as_str(), "choice" | "password")) {
        return None;
    }
    let choice = fields.get("choice")?.as_str()?.to_owned();
    let password = match fields.get_mut("password") {
        None | Some(Value::Null) => None,
        Some(Value::String(typed)) => Some(Zeroizing::new(std::mem::take(typed))).filter(|typed| !typed.is_empty()),
        Some(_) => return None,
    };
    Some((choice, password))
}

/// A refusal as a form says it: its reason, never a value (none is in it).
pub(crate) fn said(rejected: &pill_proto::Rejected) -> String {
    match rejected {
        pill_proto::Rejected::SecretExists { reason, .. } => reason.clone(),
        other => serde_json::to_value(other).ok().and_then(|v| v["reason"].as_str().or_else(|| v["error"].as_str()).map(str::to_owned)).unwrap_or_else(|| "it was not kept".into()),
    }
}

/// A refusal as an unlock link's form says it: what could not be read is
/// logged, and asked for again.
fn unlock_said(rejected: Rejected) -> String {
    match rejected {
        Rejected::Failed { error } => unread(error),
        refused => said(&refused),
    }
}

/// What a form is told of what could not be read: why is logged alone.
pub(crate) fn unread(why: String) -> String {
    eprintln!("pill-hub: a secret form's request was not read: {why}");
    UNREAD.to_owned()
}

/// Writes over every string in a JSON tree before it goes.
pub(crate) use pill_proto::vault::wipe_json as wipe;
