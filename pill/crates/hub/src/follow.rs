//! What the hub does by itself as the record changes: it checks Git
//! accounts and reads the pull requests tied to work, and folds drafts
//! merged into one `To send` ask into one message.
//!
//! It wakes when the record's revision moves, when a node says what it
//! found, and every `PILL_HUB_PRS_MS` to read open pull requests again.
//! Each pass writes only what changed: a pull request read the same, an
//! account found the same, an ask folded already are left alone.
//!
//! - **Git accounts.** A CLI account is checked from what its node last
//!   found; an app account by asking its forge who its token is, once per
//!   version of the kept token and again on the slow tick while it fails.
//! - **Pull requests.** One never read is read at once; open ones again on
//!   the slow tick (`hub.pr_checked`).
//! - **Connections.** One in test is checked at once on its node; good,
//!   failing and signed-out ones again on the slow tick
//!   (`crate::connections`, `hub.connection_checked`).
//! - **Integrations' health.** Every connected integration's profiles,
//!   on their own schedule, and what is found broken told to the owner's
//!   assistant once (`crate::integrations::health`).
//! - **Integrations' versions.** Each connected built-in Pill installs at a
//!   pinned version, on each machine that keeps it: as the hub starts, as a
//!   machine connects, and after a failed install's wait
//!   (`crate::integrations::reconcile`).
//! - **Readers.** One in test is tested at once on its node (`health`,
//!   then reads that prove its ids last, nothing is read twice and its
//!   position only moves forward); good ones again on the slow tick; and
//!   the routines that read through one are run by it (`crate::readers`).
//! - **Merged drafts.** An open ask with two or more merged drafts and no
//!   folded text is folded by the small chat model (a decisions provider
//!   only decides: it cannot write), checked by the decision model where one
//!   is set, and written with `ask.combine`. With no chat model the drafts
//!   stay as they are, each sent in its own words, together.
//! - **Nothing a turn ends with goes out on a channel.** A thread sends
//!   on a channel only when it says so, with `channel.send`, which the way
//!   in sends through the plugin host (`crate::way_in`): it may write
//!   mid-turn, split what it says, write to someone else, or stay silent.
//!   No answer is sent for it when its turn ends.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use pill_proto::ask::{Ask, AskState, PartSpec};
use pill_proto::command::AskCombine;
use pill_proto::{AskId, Command, GitAccount, GitAccountId, GitSignIn, PrLink, PrLinkId};
use serde_json::json;

use crate::decisions::{ask, Decider};
use crate::git::{self, Forges};
use crate::keys::Keys;
use crate::outbox::Outbox;
use crate::record::Record;
use crate::setup::Setup;

/// A short pause after a wake, so a burst of commits is one pass.
const GATHER: Duration = Duration::from_millis(150);

pub struct Follow {
    pub record: Record,
    pub keys: Arc<Keys>,
    pub setup: Arc<Setup>,
    pub forges: Arc<Forges>,
    pub outbox: Outbox,
    pub decider: Arc<Decider>,
    /// How often open pull requests are read again.
    pub every: Duration,
    /// Connections checked on their nodes.
    pub checks: crate::connections::Checks,
    /// Readers tested on their nodes, and routines' reads through them.
    pub readers: crate::readers::Readers,
    /// Integrations' profiles checked on their schedule.
    pub health: crate::integrations::health::IntegrationHealth,
    /// Connected built-ins kept at the versions this hub pins. Held here
    /// alone (the node welcome holds it weakly), so a demotion ends it.
    /// None for a hub made in code (`Config::integration_reconcile`).
    pub reconcile: Option<Arc<crate::integrations::reconcile::IntegrationReconciler>>,
}

#[derive(Default)]
struct State {
    /// Pull requests read since they were tied, read or not.
    tried: HashSet<PrLinkId>,
    /// The token version each app account was checked with.
    apps: HashMap<GitAccountId, (String, u64)>,
    /// Asks folded, by their number of parts then.
    folded: HashSet<(AskId, usize)>,
}

/// Writes a folded message and says whether it keeps everything.
pub trait Folds {
    /// The drafts folded into one message, or none when nothing writes.
    fn write(&self, instructions: &str, given: &str) -> impl Future<Output = Result<Option<String>, String>> + Send;
    /// Whether the folded message says what each draft says. None when
    /// nothing decides.
    fn keeps(&self, drafts: &[String], folded: &str) -> impl Future<Output = Result<Option<bool>, String>> + Send;
}

impl Folds for Decider {
    async fn write(&self, instructions: &str, given: &str) -> Result<Option<String>, String> {
        Ok(Decider::write(self, instructions, given).await?.map(|(text, _)| text))
    }

    async fn keeps(&self, drafts: &[String], folded: &str) -> Result<Option<bool>, String> {
        let question = ask::fold_keeps_everything();
        let decided = self.decide(json!({ "drafts": drafts, "folded": folded }), std::slice::from_ref(&question)).await?;
        Ok(decided.and_then(|decided| decided.answers.get("fold_keeps_everything").map(|answer| answer.yes())))
    }
}

/// What a merged ask's drafts say, in order, and who to.
pub fn drafts_of(ask: &Ask) -> Option<(String, Vec<String>)> {
    let mut to = None;
    let mut texts = Vec::new();
    for part in &ask.parts {
        let PartSpec::Draft { recipient, text, .. } = &part.spec else { return None };
        to.get_or_insert_with(|| recipient.clone());
        texts.push(text.trim().to_owned());
    }
    (texts.len() >= 2).then(|| (to.unwrap_or_default(), texts))
}

/// The one message merged drafts are sent as, when something writes it and
/// nothing that decides says it lost or added anything.
pub async fn fold<F: Folds>(folds: &F, ask: &Ask) -> Result<Option<String>, String> {
    let Some((to, drafts)) = drafts_of(ask) else { return Ok(None) };
    let instructions = format!(
        "Several drafts to {to} were written close together and go as one message. Fold them into that one message: keep every fact, question, date and promise each says, say each thing once, add nothing, and keep their voice. Reply with the message only."
    );
    let given = drafts.iter().enumerate().map(|(n, text)| format!("Draft {}:\n{text}", n + 1)).collect::<Vec<_>>().join("\n\n");
    let Some(folded) = folds.write(&instructions, &given).await? else { return Ok(None) };
    let folded = folded.trim().to_owned();
    if folded.is_empty() {
        return Ok(None);
    }
    match folds.keeps(&drafts, &folded).await {
        Ok(Some(false)) => Ok(None),
        Ok(_) => Ok(Some(folded)),
        Err(why) => Err(format!("the folded message was not checked: {why}")),
    }
}

/// The leader's supervisor of metered integration sessions (NI-P4): every
/// session owed a stop recovered as it starts, then idle and hard limits
/// and threads' ends looked at every `PILL_SESSION_REAPER_MS`
/// ([`crate::integrations::sessions`]). Started on the hub that runs here
/// alone; its stops under way end with it when a move demotes this hub.
pub fn sessions_supervisor(sessions: &Arc<crate::integrations::sessions::Sessions>) -> tokio::task::JoinHandle<()> {
    sessions.start()
}

impl Follow {
    pub fn start(self) -> tokio::task::JoinHandle<()> {
        tokio::spawn(async move {
            let follow = Arc::new(self);
            let mut moved = follow.record.follow();
            let mut every = tokio::time::interval(follow.every.max(Duration::from_millis(100)));
            every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            let mut state = State::default();
            loop {
                let full = tokio::select! {
                    _ = every.tick() => true,
                    changed = moved.changed() => {
                        if changed.is_err() {
                            return;
                        }
                        false
                    }
                    _ = follow.setup.changed() => false,
                    _ = follow.checks.woken() => false,
                    _ = follow.readers.woken() => false,
                    _ = follow.health.woken() => false,
                    _ = reconcile_woken(follow.reconcile.as_deref()) => false,
                };
                tokio::time::sleep(GATHER).await;
                Box::pin(follow.pass(&mut state, full)).await;
            }
        })
    }

    fn id(&self, what: &str) -> String {
        command_id(what, self.record.revision())
    }

    async fn pass(&self, state: &mut State, full: bool) {
        let read = self
            .record
            .read(|store| {
                let asks: Vec<Ask> = store.all::<Ask>()?.into_iter().filter(|ask| ask.state == AskState::Open && ask.merged.len() >= 2 && ask.combined.is_none()).collect();
                Ok((store.all::<GitAccount>()?, store.all::<PrLink>()?, asks, store.all::<pill_proto::IntegrationProfileRow>()?))
            })
            .await;
        let (accounts, links, asks, profiles) = match read {
            Ok(read) => read,
            Err(why) => {
                eprintln!("pill-hub: the record was not read for its pull requests and drafts: {why}");
                return;
            }
        };
        // Started first, and run beside the rest: a slow node holds up
        // nothing here.
        Box::pin(self.checks.pass(full)).await;
        Box::pin(self.readers.pass(full)).await;
        Box::pin(self.health.pass(full)).await;
        if let Some(reconcile) = &self.reconcile {
            Box::pin(reconcile.pass(full)).await;
        }
        Box::pin(self.accounts(state, &accounts, full)).await;
        // A moved account's pull requests are read as its profile signs in.
        let as_profiles: Vec<GitAccount> = accounts.iter().map(|account| git::as_its_profile(account, &profiles)).collect();
        Box::pin(self.prs(state, &links, &as_profiles, full)).await;
        Box::pin(self.drafts(state, &asks)).await;
    }

    async fn accounts(&self, state: &mut State, accounts: &[GitAccount], full: bool) {
        let paired = self.keys.nodes();
        for account in accounts {
            let checked = match &account.sign_in {
                GitSignIn::Cli { node, .. } => {
                    let Some(found) = self.setup.last(node) else { continue };
                    let name = paired.iter().find(|known| &known.id == node).map(|known| known.name.clone()).unwrap_or_else(|| node.to_string());
                    git::found_account(account, &found, &name)
                }
                GitSignIn::App { secret_ref, .. } => {
                    let version = self.keys.secret(secret_ref).map(|(_, version)| version).unwrap_or(0);
                    let mark = (secret_ref.clone(), version);
                    let again = full && account.state == pill_proto::GitAccountState::Failing;
                    if state.apps.get(&account.id) == Some(&mark) && !again {
                        continue;
                    }
                    state.apps.insert(account.id.clone(), mark);
                    Some(self.forges.check_app(account).await)
                }
            };
            let Some(checked) = checked else { continue };
            if checked.state != account.state || checked.reason != account.reason {
                let _ = self.record.hub(self.id(&format!("git-account:{}", account.id)), Command::HubGitAccountChecked(checked)).await;
            }
        }
    }

    async fn prs(&self, state: &mut State, links: &[PrLink], accounts: &[GitAccount], full: bool) {
        for link in links {
            let new = link.checked_at.is_none() && !state.tried.contains(&link.id);
            if !new && !(full && link.state.open()) {
                continue;
            }
            let Some(account) = accounts.iter().find(|account| account.id == link.git_account) else { continue };
            if let GitSignIn::Cli { node, .. } = &account.sign_in {
                // Read once its node is here.
                if !self.outbox.connected(node) {
                    continue;
                }
            }
            state.tried.insert(link.id.clone());
            match self.forges.read(link, account).await {
                Ok(read) => {
                    let Some(checked) = git::checked(&link.id, &read) else { continue };
                    if !git::same(link, &checked) {
                        if let Err(why) = self.record.hub(self.id(&format!("pr:{}", link.id)), Command::HubPrChecked(checked)).await {
                            eprintln!("pill-hub: pull request {} #{} was not kept: {why:?}", link.repo, link.number);
                        }
                    }
                }
                Err(why) => eprintln!("pill-hub: pull request {} #{} was not read: {why}", link.repo, link.number),
            }
        }
        state.tried.retain(|id| links.iter().any(|link| &link.id == id));
    }

    async fn drafts(&self, state: &mut State, asks: &[Ask]) {
        for ask in asks {
            let key = (ask.id.clone(), ask.parts.len());
            if !state.folded.insert(key) {
                continue;
            }
            match fold(self.decider.as_ref(), ask).await {
                Ok(Some(text)) => {
                    let combine = Command::AskCombine(AskCombine { retention_sources: Default::default(), ask: ask.id.clone(), text });
                    let _ = self.record.hub(self.id(&format!("fold:{}", ask.id)), combine).await;
                }
                Ok(None) => {}
                Err(why) => eprintln!("pill-hub: the drafts of ask {} were not folded: {why}", ask.id),
            }
        }
    }
}

/// When the reconciler, if there is one, wants a pass: never without one.
async fn reconcile_woken(reconcile: Option<&crate::integrations::reconcile::IntegrationReconciler>) {
    match reconcile {
        Some(reconcile) => reconcile.woken().await,
        None => std::future::pending().await,
    }
}

/// A record command id of this process: what it is, this process's nonce
/// ([`crate::files::process_nonce`]), the record's revision and a count.
/// Never the process id, which a hub started again repeats (PID 1 in a
/// container): an earlier hub's id, kept by the record, is never taken for
/// a new command's.
fn command_id(what: &str, revision: impl std::fmt::Display) -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!("{what}:{}:{revision}:{}", crate::files::process_nonce(), NEXT.fetch_add(1, Ordering::Relaxed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::ask::Part;
    use std::sync::Mutex;

    struct StandIn {
        folded: Option<String>,
        keeps: Option<bool>,
        asked: Mutex<Vec<String>>,
    }

    impl Folds for StandIn {
        async fn write(&self, _instructions: &str, given: &str) -> Result<Option<String>, String> {
            self.asked.lock().unwrap().push(given.to_owned());
            Ok(self.folded.clone())
        }

        async fn keeps(&self, _drafts: &[String], _folded: &str) -> Result<Option<bool>, String> {
            Ok(self.keeps)
        }
    }

    fn merged(texts: &[&str]) -> Ask {
        let parts: Vec<Part> = texts
            .iter()
            .enumerate()
            .map(|(n, text)| {
                serde_json::from_value(json!({
                    "id": format!("p{}", n + 1),
                    "spec": { "kind": "draft", "recipient": "Dana", "text": text },
                    "required": true,
                }))
                .unwrap()
            })
            .collect();
        let mut ask: Ask = serde_json::from_value(json!({
            "id": "ask_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "title": "To send",
            "state": "open",
            "parts": [],
            "raised": { "by": { "kind": "hub" }, "at": 1 },
            "rev": 1,
            "created_rev": 1,
        }))
        .unwrap();
        ask.parts = parts;
        ask
    }

    #[tokio::test]
    async fn merged_drafts_are_folded_only_when_the_fold_keeps_everything() {
        let ask = merged(&["The launch is on the 4th.", "Can you bring the banners?"]);
        let writes = StandIn { folded: Some("The launch is on the 4th. Can you bring the banners?".into()), keeps: Some(true), asked: Mutex::default() };
        assert_eq!(fold(&writes, &ask).await.unwrap().as_deref(), Some("The launch is on the 4th. Can you bring the banners?"));
        assert_eq!(writes.asked.lock().unwrap()[0], "Draft 1:\nThe launch is on the 4th.\n\nDraft 2:\nCan you bring the banners?");
        // The decision model says it lost something: left as it is.
        let loses = StandIn { keeps: Some(false), ..writes };
        assert_eq!(fold(&loses, &ask).await.unwrap(), None);
        // Nothing decides: the fold stands.
        let alone = StandIn { keeps: None, ..loses };
        assert!(fold(&alone, &ask).await.unwrap().is_some());
        // Nothing writes: nothing is folded.
        let silent = StandIn { folded: None, ..alone };
        assert_eq!(fold(&silent, &ask).await.unwrap(), None);
        // One draft is nothing to fold.
        assert_eq!(fold(&silent, &merged(&["only one"])).await.unwrap(), None);
    }

    /// Its command ids carry this process's nonce, never its process id.
    #[test]
    fn command_ids_carry_this_processs_nonce_never_its_pid() {
        let nonce = crate::files::process_nonce();
        let (first, second) = (command_id("pr-checks", 7), command_id("pr-checks", 7));
        assert_ne!(first, second);
        for id in [&first, &second] {
            assert!(id.starts_with(&format!("pr-checks:{nonce}:7:")), "{id}");
            // By segment, not by substring: a PID of 7 would match the
            // revision field `:7:` and make a substring check flake.
            assert_eq!(id.split(':').nth(1), Some(nonce), "{id}");
        }
    }
}
