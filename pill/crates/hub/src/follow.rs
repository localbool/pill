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
//! - **Pull requests.** One never read is read at once, ahead of the open
//!   ones read again on the slow tick (`hub.pr_checked`). One just tied is
//!   read before its `pr.link` answers, and one still unread as a push
//!   stands on it ([`check_pr_link_now`]): beside this loop, never twice at
//!   once.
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
use std::sync::{Arc, LazyLock, Mutex};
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

/// The longest a caller waits on [`check_pr_link_now`].
pub(crate) const PR_CHECK_NOW_WAIT: Duration = Duration::from_secs(8);

/// The first reads of pull requests under way, each with what ends as its
/// read does: a link is read for the first time by one at once, whoever
/// asks (its `pr.link`, a push standing on it, or [`Follow`]'s own pass),
/// so its forge is never asked twice over.
static FIRST_READS: LazyLock<Mutex<HashMap<PrLinkId, tokio::sync::watch::Receiver<()>>>> = LazyLock::new(Mutex::default);

/// One first read under way, over when this goes, however it ends.
struct FirstRead {
    link: PrLinkId,
    /// Closed as this goes, after the link is out of [`FIRST_READS`].
    _reading: tokio::sync::watch::Sender<()>,
}

impl FirstRead {
    /// The first read of `link`, begun; or, one under way already, what
    /// ends with it.
    fn begin(link: &PrLinkId) -> Result<(FirstRead, tokio::sync::watch::Receiver<()>), tokio::sync::watch::Receiver<()>> {
        let mut reads = FIRST_READS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(under_way) = reads.get(link) {
            return Err(under_way.clone());
        }
        let (reading, ended) = tokio::sync::watch::channel(());
        reads.insert(link.clone(), ended.clone());
        Ok((FirstRead { link: link.clone(), _reading: reading }, ended))
    }
}

impl Drop for FirstRead {
    fn drop(&mut self) {
        FIRST_READS.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&self.link);
    }
}

/// `link` as the record has it now, while it is open and its forge never
/// read it, with the account it is read with: a moved one signing in as its
/// profile does ([`git::as_its_profile`]), as [`Follow::pass`] reads it.
/// None once it is read, closed, untied, or its account is gone.
async fn never_read(record: &Record, link: &PrLinkId) -> Option<(PrLink, GitAccount)> {
    let id = link.clone();
    let read = record
        .read(move |store| {
            let Some(link) = store.find::<PrLink>(id.as_str())?.filter(|link| link.state.open() && link.checked_at.is_none()) else { return Ok(None) };
            let Some(account) = store.find::<GitAccount>(link.git_account.as_str())? else { return Ok(None) };
            let account = git::as_its_profile(&account, &store.all::<pill_proto::IntegrationProfileRow>()?);
            Ok(Some((link, account)))
        })
        .await;
    read.unwrap_or_else(|why| {
        eprintln!("pill-hub: pull request tie {link} was not read from the record: {why}");
        None
    })
}

/// Whether `account` can be asked now: a CLI's only while its node is here.
fn reachable(outbox: &Outbox, account: &GitAccount) -> bool {
    match &account.sign_in {
        GitSignIn::Cli { node, .. } => outbox.connected(node),
        GitSignIn::App { .. } => true,
    }
}

/// What the forge says of `link` now, asked with `account` and kept in the
/// record where it changed. A forge not reached, or a write refused, is
/// logged and left to the next read.
async fn read_and_keep(record: &Record, forges: &Forges, link: &PrLink, account: &GitAccount) {
    match forges.read(link, account).await {
        Ok(read) => {
            let Some(checked) = git::checked(&link.id, &read) else { return };
            if !git::same(link, &checked) {
                if let Err(why) = record.hub(command_id(&format!("pr:{}", link.id), record.revision()), Command::HubPrChecked(checked)).await {
                    eprintln!("pill-hub: pull request {} #{} was not kept: {why:?}", link.repo, link.number);
                }
            }
        }
        Err(why) => eprintln!("pill-hub: pull request {} #{} was not read: {why}", link.repo, link.number),
    }
}

/// Reads an open pull request its forge never read, now, and says whether
/// the record has it read: before `pr.link` answers, so the caller's next
/// call (a `branch_push` its head ties) already stands on it, and again as
/// a push finds one still unread. Nothing is asked of a CLI whose node is
/// away, nor of a link read or closed already.
///
/// The caller waits [`PR_CHECK_NOW_WAIT`] at most, and never fails for it:
/// a read slower than that goes on beside it to its own forge's limits and
/// is kept when it answers; one that fails is [`Follow`]'s to try again. A
/// read under way already is waited on, never begun a second time.
pub(crate) async fn check_pr_link_now(record: &Record, forges: &Arc<Forges>, outbox: &Outbox, link: &PrLinkId) -> bool {
    check_pr_link_within(record, forges, outbox, link, PR_CHECK_NOW_WAIT).await
}

/// [`check_pr_link_now`], its caller waiting `wait` at most.
async fn check_pr_link_within(record: &Record, forges: &Arc<Forges>, outbox: &Outbox, link: &PrLinkId, wait: Duration) -> bool {
    let mut ended = match FirstRead::begin(link) {
        Ok((reading, ended)) => {
            let (record, forges, outbox) = (record.clone(), forges.clone(), outbox.clone());
            tokio::spawn(async move {
                if let Some((link, account)) = never_read(&record, &reading.link).await {
                    if reachable(&outbox, &account) {
                        read_and_keep(&record, &forges, &link, &account).await;
                    }
                }
                drop(reading);
            });
            ended
        }
        Err(under_way) => under_way,
    };
    // Nothing is ever sent on it: it errs as the read goes.
    if tokio::time::timeout(wait, ended.changed()).await.is_err() {
        return false;
    }
    let id = link.clone();
    record.read(move |store| Ok(store.find::<PrLink>(id.as_str())?.is_some_and(|link| link.checked_at.is_some()))).await.unwrap_or(false)
}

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
        for link in pr_order(links, &state.tried, full) {
            let Some(account) = accounts.iter().find(|account| account.id == link.git_account) else { continue };
            // Read once its node is here.
            if !reachable(&self.outbox, account) {
                continue;
            }
            if link.checked_at.is_some() {
                read_and_keep(&self.record, &self.forges, link, account).await;
                continue;
            }
            // Being read already (`check_pr_link_now`): left to that read,
            // and to the next pass should it fail.
            let Ok((_reading, _)) = FirstRead::begin(&link.id) else { continue };
            state.tried.insert(link.id.clone());
            // As it is now: one read since this pass began is not read again.
            let Some((link, account)) = never_read(&self.record, &link.id).await else { continue };
            read_and_keep(&self.record, &self.forges, &link, &account).await;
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

/// The pull requests a pass reads, in order: those never read nor `tried`
/// first, so one just tied never waits behind every open one a `full` pass
/// reads again.
fn pr_order<'a>(links: &'a [PrLink], tried: &HashSet<PrLinkId>, full: bool) -> Vec<&'a PrLink> {
    let (new, rest): (Vec<&PrLink>, Vec<&PrLink>) = links.iter().partition(|link| link.checked_at.is_none() && !tried.contains(&link.id));
    new.into_iter().chain(rest.into_iter().filter(|link| full && link.state.open())).collect()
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

    /// A record with a thread and a Git account signed in by `gh` on a
    /// node, that node's line, and the pull requests its `gh` was asked of.
    /// Each answers with head `feat/x` once `answers` is on.
    struct Site {
        record: Record,
        forges: Arc<Forges>,
        outbox: Outbox,
        node: pill_proto::NodeId,
        me: pill_proto::Actor,
        thread: String,
        account: String,
        answers: tokio::sync::watch::Sender<bool>,
        asked: Arc<Mutex<Vec<String>>>,
        dir: std::path::PathBuf,
        _transcripts: crate::transcripts::Transcripts,
    }

    impl Drop for Site {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    async fn made(record: &Record, by: &pill_proto::Actor, name: &str, args: serde_json::Value) -> String {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap();
        let id = format!("t{}", NEXT.fetch_add(1, Ordering::Relaxed));
        let done = record.apply(pill_proto::Envelope::new(id, by.clone(), command)).await.unwrap_or_else(|why| panic!("{name}: {why:?}"));
        serde_json::to_value(&done.output).unwrap()["row"]["id"].as_str().unwrap_or_else(|| panic!("{name}: {:?}", done.output)).to_owned()
    }

    impl Site {
        async fn new(name: &str) -> Site {
            let dir = std::env::temp_dir().join(format!("pill-follow-{name}-{}", crate::keys::random_hex(6).unwrap()));
            std::fs::create_dir_all(&dir).unwrap();
            let clock = Arc::new(crate::clock::ManualClock::at(1_800_000_000_000));
            let path = dir.join("record.db");
            let owner = crate::record::init(&path, "A workspace", "Its owner", clock.as_ref()).unwrap();
            let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
            let grouping = crate::transcripts::Grouping { every: Duration::from_millis(5), most: 1_000, backlog: 10_000 };
            let outbox = Outbox::default();
            let transcripts = crate::transcripts::Transcripts::open(&dir.join("transcripts.db"), grouping, outbox.clone(), tx.clone()).unwrap();
            let record = Record::open(&path, transcripts.said().unwrap(), clock, tx, false, pill_proto::DEFAULT_REGISTRY_NUDGE_MS, pill_record::DEFAULT_BOARD_SWEEP_MS).unwrap();
            let me = pill_proto::Actor::Member { member: owner };
            let node = made(&record, &me, "node.pair", json!({ "name": "the laptop", "public_key": format!("sha256:{}", "cd".repeat(32)) })).await;
            let thread = made(&record, &me, "thread.create", json!({ "title": "The site" })).await;
            let account = made(&record, &me, "git_account.add", json!({ "forge": "github", "login": "acme", "sign_in": { "kind": "cli", "node": node, "program": "gh" } })).await;

            let keys = Arc::new(Keys::open_with_key(&dir.join("keys.db"), &dir.join("local.key"), crate::keys::Kek::random().unwrap()).unwrap());
            let shapes = crate::forges::load(None).unwrap();
            let files = crate::files::Files::new(outbox.clone(), keys.clone());
            let forges = Forges::new(files.clone(), Arc::new(Setup::with_forges(shapes.clone())), keys, shapes, Vec::new());
            let node: pill_proto::NodeId = node.parse().unwrap();
            let (line, mut sent) = outbox.line();
            outbox.put(&node, 1, line);
            let (answers, on) = tokio::sync::watch::channel(true);
            let asked: Arc<Mutex<Vec<String>>> = Arc::default();
            let (calls, of) = (asked.clone(), node.clone());
            tokio::spawn(async move {
                while let Some(out) = sent.recv().await {
                    let crate::outbox::Out::Frame(text) = out else { continue };
                    let order: serde_json::Value = serde_json::from_str(&text).unwrap();
                    if order["frame"] != "forge_call" {
                        continue;
                    }
                    let items = if order["call"] == "pr" {
                        calls.lock().unwrap().push(order["pr"].as_str().unwrap().to_owned());
                        json!([{ "title": "A fix", "state": "OPEN", "head": "feat/x", "fork": false }])
                    } else {
                        json!([])
                    };
                    let said = pill_proto::wire::ForgeFrame { id: order["id"].as_str().unwrap().into(), items: serde_json::from_value(items).unwrap(), error: None };
                    let (files, of, mut on) = (files.clone(), of.clone(), on.clone());
                    tokio::spawn(async move {
                        if on.wait_for(|on| *on).await.is_ok() {
                            files.answered(&of, pill_proto::wire::NodeFrame::Forge(said));
                        }
                    });
                }
            });
            Site { record, forges, outbox, node, me, thread, account, answers, asked, dir, _transcripts: transcripts }
        }

        async fn link(&self, number: u64) -> PrLinkId {
            made(&self.record, &self.me, "pr.link", json!({ "repo": "acme/site", "number": number, "git_account": self.account, "thread": self.thread })).await.parse().unwrap()
        }

        async fn row(&self, link: &PrLinkId) -> PrLink {
            let id = link.clone();
            self.record.read(move |store| store.find::<PrLink>(id.as_str())).await.unwrap().unwrap()
        }

        async fn check(&self, link: &PrLinkId, wait: Duration) -> bool {
            check_pr_link_within(&self.record, &self.forges, &self.outbox, link, wait).await
        }

        fn asked(&self) -> Vec<String> {
            self.asked.lock().unwrap().clone()
        }
    }

    const LONG: Duration = Duration::from_secs(30);

    /// A pull request never read is read once, its head branch kept by the
    /// time its check answers, whoever else asks meanwhile; one read, closed
    /// or untied asks its forge nothing.
    #[tokio::test]
    async fn a_pull_request_never_read_is_read_now_and_once_whoever_asks() {
        let site = Site::new("now").await;
        let link = site.link(7).await;
        assert!(site.row(&link).await.branch.is_none());
        let (one, two) = tokio::join!(site.check(&link, LONG), site.check(&link, LONG));
        assert!(one && two);
        let row = site.row(&link).await;
        assert_eq!((row.branch.as_deref(), row.fork, row.state, row.checked_at.is_some()), (Some("feat/x"), Some(false), pill_proto::PrState::Open, true));
        assert!(site.check(&link, LONG).await, "read already");
        assert_eq!(site.asked(), ["7"], "asked once");
        let gone: PrLinkId = "prl_01JD0000000000000000000099".parse().unwrap();
        assert!(!site.check(&gone, LONG).await, "no such tie");
        assert_eq!(site.asked(), ["7"]);
        assert!(!FIRST_READS.lock().unwrap().contains_key(&link) && !FIRST_READS.lock().unwrap().contains_key(&gone), "none left under way");
    }

    /// A caller waits so long alone: the read goes on beside it, no second
    /// one is begun, and what it finds is kept.
    #[tokio::test]
    async fn a_slow_forge_holds_no_one_and_is_kept_once_it_answers() {
        let site = Site::new("slow").await;
        site.answers.send(false).unwrap();
        let link = site.link(8).await;
        assert!(!site.check(&link, Duration::from_millis(200)).await);
        assert!(!site.check(&link, Duration::from_millis(50)).await, "waited on, never asked again");
        assert!(FirstRead::begin(&link).is_err(), "a pass leaves it to the read under way");
        assert!(site.row(&link).await.checked_at.is_none());
        site.answers.send(true).unwrap();
        assert!(site.check(&link, LONG).await);
        assert_eq!((site.row(&link).await.branch.as_deref(), site.asked()), (Some("feat/x"), vec!["8".to_owned()]));
    }

    /// A CLI's node away: nothing is asked and no one waits, and it is read
    /// once the node is back.
    #[tokio::test]
    async fn an_accounts_node_away_is_asked_nothing_and_waited_on_never() {
        let site = Site::new("away").await;
        let link = site.link(9).await;
        let away = Outbox::default();
        assert!(!away.connected(&site.node) && site.outbox.connected(&site.node), "the premise");
        assert!(!check_pr_link_within(&site.record, &site.forges, &away, &link, LONG).await);
        assert!(site.asked().is_empty());
        assert!(site.check(&link, LONG).await);
    }

    /// One never read goes ahead of every open one a full pass reads again;
    /// one tried and still unread waits for a full pass.
    #[test]
    fn a_pull_request_just_tied_is_read_before_the_open_ones_read_again() {
        let link = |n: u32, state: &str, read: bool| -> PrLink {
            serde_json::from_value(json!({ "id": format!("prl_01JD{n:022}"), "git_account": "gac_01JD0000000000000000000001", "repo": "acme/site", "number": n, "state": state, "checked_at": read.then_some(1), "rev": 1, "created_rev": 1 })).unwrap()
        };
        let links = [link(1, "open", true), link(2, "open", false), link(3, "merged", true), link(4, "draft", true), link(5, "open", false)];
        let tried = HashSet::from([links[1].id.clone()]);
        let order = |full: bool| pr_order(&links, &tried, full).iter().map(|link| link.number).collect::<Vec<_>>();
        assert_eq!(order(true), [5, 1, 2, 4]);
        assert_eq!(order(false), [5]);
    }
}
