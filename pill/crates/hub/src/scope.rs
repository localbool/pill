//! Which integrations a thread is offered (BRIEF-E9 section 7).
//!
//! An integration is a connection or a Git account, and each has a reach
//! (`pill_proto::Reach`): who may use it. A thread is offered only the
//! ones whose reach covers it, as itself and as its root thread, so a
//! helper is offered nothing its parent is not; a project in a sealed
//! compartment only what names it. One it is not offered is never
//! borrowed. The sealed wall stands both ways: work outside a sealed
//! compartment is not told its integrations are there, and work with a
//! sealed side is not told of any it is not offered, open ones too.
//!
//! Several of one kind are normal: two inboxes, two accounts on one forge.
//! Of one kind, one whose reach names the thread's project, compartment,
//! root or line wins over one that reaches it only broadly
//! (`pill_proto::offered`). Two still level are both
//! offered until the member says which the thread uses
//! (`thread.integration_choose`), and the thread keeps it
//! (`Thread.integration_choices`). Nobody is asked by the hub: the asks
//! an earlier hub raised by itself (`hub.integration_ask`) are withdrawn
//! at start while still open ([`hub_integration_ask`]). An older hub kept
//! its asks in its folder (`integration-asks.json`); they are moved into
//! the record once, at start ([`old_asks`]).
//!
//! The kind of an integration is read from its row and nothing else: a
//! Git account's is its forge's host, a connection's is what it declares
//! it reads, reports and does.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use pill_proto::{Actor, AnswerValue, Ask, AskId, AskState, Channel, Compartment, Connection, GitAccount, Integration, IntegrationChoice, Offer, ProjectId, ProjectReach, Reach, Reaching, Rejected, RowKind, RowRef, Thread, ThreadId, ThreadReach};
use pill_record::{SqliteStore, StoreError};

/// The id of the one part of the ask that says which integration a thread
/// uses.
pub const WHICH: &str = "which";

/// An integration as a thread may be offered it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Named {
    pub integration: Integration,
    /// Its row's id: `con_…` or `gac_…`.
    pub id: String,
    /// The member's name for it.
    pub name: String,
    pub kind: String,
    pub reach: Reach,
    /// The thread that made it, for a connection a thread made.
    pub made_by: Option<ThreadId>,
    /// Its reach names a sealed compartment, a project in one, a thread
    /// whose work is in one or a line kept for one ([`names_sealed`]): work
    /// it does not cover is not told it is there, not even its name.
    pub sealed: bool,
}

/// What a connection is: the kind it declares, else by what it declares
/// it reads, reports and does, so two that do the same are of one kind
/// (`Connection::integration_kind`).
pub fn kind_of_connection(row: &Connection) -> String {
    row.integration_kind()
}

/// A Git account's kind is its forge's host: two accounts on one host
/// could serve the same repository.
pub fn kind_of_account(row: &GitAccount) -> String {
    row.integration_kind()
}

pub fn of_connection(row: &Connection) -> Named {
    Named {
        integration: Integration::Connection { connection: row.id.clone() },
        id: row.id.to_string(),
        name: row.name.clone(),
        kind: kind_of_connection(row),
        reach: row.reach.clone(),
        made_by: row.made_by.clone(),
        sealed: false,
    }
}

pub fn of_account(row: &GitAccount) -> Named {
    Named {
        integration: Integration::GitAccount { git_account: row.id.clone() },
        id: row.id.to_string(),
        name: format!("{} on {}", row.login, row.host),
        kind: kind_of_account(row),
        reach: row.reach.clone(),
        made_by: None,
        sealed: false,
    }
}

/// Every integration in the record, each marked when its reach names a
/// sealed compartment.
pub fn integrations(store: &SqliteStore) -> Result<Vec<Named>, StoreError> {
    let mut all: Vec<Named> = store.all::<Connection>()?.iter().map(of_connection).collect();
    all.extend(store.all::<GitAccount>()?.iter().map(of_account));
    for named in &mut all {
        named.sealed = names_sealed(store, &named.reach)?;
    }
    Ok(all)
}

/// Whether a reach names anything sealed, as the record reads it
/// (`reduce::setting::names_sealed`): a sealed compartment, a project in
/// one (reached, or left out by `except`), a thread whose work is in one,
/// or a line whose channel is kept for one. The integration is that
/// compartment's.
///
/// A line's channel counts for what it is kept for, never its `except`
/// (the integration's row names the line, not what its channel leaves
/// out); one kept for sealed and open work alike seals every integration
/// on it, for every thread it does not cover: one answer, whoever asks.
pub fn names_sealed(store: &SqliteStore, reach: &Reach) -> Result<bool, StoreError> {
    names_sealed_through(store, reach, true, &mut Vec::new())
}

/// [`names_sealed`], each line's channel followed once (`lines_seen`), so
/// lines that name each other end; `excepting` when the reach's own
/// `except` counts (the integration's, not a line's channel's).
fn names_sealed_through(store: &SqliteStore, reach: &Reach, excepting: bool, lines_seen: &mut Vec<String>) -> Result<bool, StoreError> {
    let project_sealed = |project: &ProjectId| -> Result<bool, StoreError> { Ok(crate::reach::of_work(store, Some(project))?.sealed()) };
    match &reach.projects {
        ProjectReach::Only { projects } => {
            for project in projects {
                if project_sealed(project)? {
                    return Ok(true);
                }
            }
        }
        ProjectReach::Compartments { compartments } => {
            for compartment in compartments {
                if store.find::<Compartment>(compartment.as_str())?.is_some_and(|c| c.sealed) {
                    return Ok(true);
                }
            }
        }
        ProjectReach::None | ProjectReach::All => {}
    }
    if excepting {
        for project in &reach.except {
            if project_sealed(project)? {
                return Ok(true);
            }
        }
    }
    if let ThreadReach::Only { threads } = &reach.threads {
        for thread in threads {
            if let Some(row) = store.find::<Thread>(thread.as_str())? {
                if crate::reach::reaching(store, &row)?.sealed() {
                    return Ok(true);
                }
            }
        }
    }
    for line in &reach.lines {
        if lines_seen.contains(line) {
            continue;
        }
        lines_seen.push(line.clone());
        if let Some(channel) = store.find::<Channel>(line)? {
            if names_sealed_through(store, &channel.reach, false, lines_seen)? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// What a thread is told of an integration it is not offered across a
/// sealed wall, in either direction: one of a sealed compartment the
/// thread is outside, and, for a thread that is sealed or has a sealed
/// side (a straddler), any one whose reach does not cover it, open or
/// another compartment's. What the record says of an id that is not
/// there, word for word, so the two are never told apart: not its name,
/// not that it is not offered, not that a compartment is sealed.
pub fn not_found(named: &Named) -> String {
    let kind = match named.integration {
        Integration::Connection { .. } => RowKind::Connection,
        Integration::GitAccount { .. } => RowKind::GitAccount,
    };
    crate::tools::refusal(&Rejected::NotFound { row: RowRef::new(kind, named.id.clone()) })
}

/// Two or more of one kind that could serve a thread, none scoped closer
/// than another, and the member has not said which: all are offered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Level {
    pub kind: String,
    pub ids: Vec<String>,
    /// The same, sorted, as the record keeps them.
    pub among: Vec<Integration>,
}

/// What one thread is offered, and why each other integration is not.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ThreadOffers {
    pub offered: Vec<Named>,
    /// Of a kind with two or more level, none chosen.
    pub level: Vec<Level>,
    /// An integration's id, and why the thread is not offered it.
    pub not: BTreeMap<String, String>,
}

impl ThreadOffers {
    pub fn ids(&self) -> Vec<&str> {
        self.offered.iter().map(|named| named.id.as_str()).collect()
    }

    pub fn offers(&self, id: &str) -> bool {
        self.offered.iter().any(|named| named.id == id)
    }
}

fn here(reaching: &Reaching) -> &'static str {
    let at = reaching.blocker();
    match (&at.line, &at.compartment, &at.project) {
        (_, Some(_), _) if at.sealed => "this thread's sealed compartment",
        (_, Some(_), _) => "this thread's compartment",
        (Some(_), None, None) => "this channel's threads",
        (_, None, Some(_)) => "this thread's project",
        (None, None, None) => "threads outside projects",
    }
}

/// What a thread is offered, as a reach sees it. `choices` are the
/// thread's: the member's choices, and what an earlier hub asked him
/// about. A choice holds while the one chosen is still level for the
/// thread, whatever else of its kind came since.
///
/// The sealed wall stands both ways: one whose reach does not cover the
/// thread is not there for it ([`not_found`]) when the integration is a
/// sealed compartment's, or when the thread is sealed or has a sealed
/// side. Only an open thread is told why an open one is not offered.
pub fn work_out(all: &[Named], thread: &ThreadId, reaching: &Reaching, choices: &[IntegrationChoice]) -> ThreadOffers {
    let offers: Vec<Offer> = all.iter().map(|named| Offer { integration: named.integration.clone(), kind: named.kind.clone(), reach: named.reach.clone() }).collect();
    let picked = pill_proto::offered(&offers, reaching);
    let mut out = ThreadOffers::default();
    let mut kinds: BTreeMap<&str, Vec<&Named>> = BTreeMap::new();
    for named in all {
        if picked.contains(&named.integration) {
            kinds.entry(named.kind.as_str()).or_default().push(named);
        } else if !reaching.covers(&named.reach) && (named.sealed || reaching.sealed()) {
            out.not.insert(named.id.clone(), not_found(named));
        } else if !reaching.covers(&named.reach) {
            out.not.insert(named.id.clone(), format!("`{}` is not offered to this thread: its reach does not cover {}", named.name, here(reaching)));
        } else {
            let closer: Vec<String> = all
                .iter()
                .filter(|other| other.kind == named.kind && picked.contains(&other.integration))
                .map(|other| format!("`{}`", other.name))
                .collect();
            out.not.insert(
                named.id.clone(),
                format!("`{}` is not offered to this thread: {} names {} and is used here instead", named.name, closer.join(" and "), here(reaching)),
            );
        }
    }
    for (kind, mut of_kind) in kinds {
        of_kind.sort_by(|a, b| a.id.cmp(&b.id));
        if of_kind.len() < 2 {
            out.offered.extend(of_kind.into_iter().cloned());
            continue;
        }
        let ids: Vec<String> = of_kind.iter().map(|named| named.id.clone()).collect();
        let mut among: Vec<Integration> = of_kind.iter().map(|named| named.integration.clone()).collect();
        among.sort();
        // The member's choice of the kind holds while the one he chose is
        // still among them, a new one of the kind or not; once it is gone,
        // all of them are offered again.
        let theirs = choices.iter().find(|choice| choice.kind == kind);
        let picked = theirs.and_then(|choice| choice.chosen.as_ref()).and_then(|chosen| of_kind.iter().find(|named| &named.integration == chosen));
        match picked {
            Some(choice) => {
                for named in &of_kind {
                    if named.id != choice.id {
                        out.not.insert(named.id.clone(), format!("`{}` is not offered to this thread: the member chose `{}` for it", named.name, choice.name));
                    }
                }
                out.offered.push((*choice).clone());
            }
            None => {
                out.offered.extend(of_kind.into_iter().cloned());
                out.level.push(Level { kind: kind.to_owned(), ids, among });
            }
        }
    }
    // A connection the thread made itself stays its own to test and mend,
    // unless a sealed wall now stands between them, either way: it is a
    // sealed compartment's the thread is outside, or the thread is sealed
    // (or has a sealed side) and it no longer covers the thread. Then it
    // is not there for it, as any other across the wall.
    for named in all {
        let sealed_off = (named.sealed || reaching.sealed()) && !reaching.covers(&named.reach);
        if named.made_by.as_ref() == Some(thread) && !out.offers(&named.id) && !sealed_off {
            out.not.remove(&named.id);
            out.offered.push(named.clone());
        }
    }
    out.offered.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// The integration a member chose in an ask, if he has.
pub fn chosen_in(ask: &Ask) -> Option<String> {
    let part = ask.parts.iter().find(|part| part.id == WHICH)?;
    match &part.answer.as_ref()?.value {
        AnswerValue::Chosen { options } => options.first().cloned(),
        _ => None,
    }
}

/// An ask a hub raised on its own (`hub.integration_ask`) about which of
/// several integrations of one kind a thread uses, still open: raised by
/// the hub, on a thread, with one part, the choice of which ([`WHICH`]),
/// not answered. Nothing else raises such an ask: a thread's own is
/// raised by the thread, a member's by him, and every other ask the hub
/// raises names its parts otherwise (`q1`, `send`, `p1`...).
pub fn hub_integration_ask(ask: &Ask) -> bool {
    ask.state == AskState::Open
        && matches!(ask.raised.by, Actor::Hub)
        && ask.thread.is_some()
        && matches!(ask.parts.as_slice(), [part] if part.id == WHICH && part.answer.is_none() && matches!(part.spec, pill_proto::PartSpec::Choice { .. }))
}

/// What a thread is offered, as the record has it now.
pub fn read(store: &SqliteStore, thread: &ThreadId) -> Result<Option<ThreadOffers>, StoreError> {
    let Some(row) = store.find::<Thread>(thread.as_str())? else { return Ok(None) };
    let all = integrations(store)?;
    let reaching = crate::reach::reaching(store, &row)?;
    Ok(Some(work_out(&all, thread, &reaching, &row.integration_choices)))
}

/// The asks an older hub kept in its folder: each thread with the ask it
/// raised. None when there is no such file; an error when it cannot be
/// read.
pub fn old_asks(path: &Path) -> Result<Option<Vec<(ThreadId, AskId)>>, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    let plain: HashMap<String, String> = serde_json::from_slice(&bytes).map_err(|err| err.to_string())?;
    let asks = plain
        .into_iter()
        .filter_map(|(at, ask)| Some((at.split_whitespace().next()?.parse().ok()?, AskId::parse(&ask).ok()?)))
        .collect();
    Ok(Some(asks))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::{CompartmentId, ConnectionId, GitAccountId, ProjectId, ProjectReach, ReachCtx, ThreadReach};

    fn id<T: std::str::FromStr>(prefix: &str, n: u8) -> T
    where
        T::Err: std::fmt::Debug,
    {
        format!("{prefix}01ARZ3NDEKTSV4RRFFQ69G5F{:02}", n).parse().unwrap()
    }

    fn inbox(n: u8, name: &str, reach: Reach) -> Named {
        let connection: ConnectionId = id("con_", n);
        Named {
            integration: Integration::Connection { connection: connection.clone() },
            id: connection.to_string(),
            name: name.into(),
            kind: "connection: reads inbox".into(),
            reach,
            made_by: None,
            sealed: false,
        }
    }

    fn only(projects: &[&ProjectId], channels: &[&str]) -> Reach {
        Reach {
            projects: if projects.is_empty() { ProjectReach::None } else { ProjectReach::Only { projects: projects.iter().map(|p| (*p).clone()).collect() } },
            threads: ThreadReach::None,
            lines: channels.iter().map(|c| (*c).to_owned()).collect(),
            except: Vec::new(),
        }
    }

    /// A thread of this project, or of this line, its own root.
    fn at(thread: &ThreadId, project: Option<&ProjectId>, line: Option<&str>) -> Reaching {
        Reaching::work(ReachCtx { project: project.cloned(), root: Some(thread.clone()), line: line.map(str::to_owned), ..ReachCtx::default() })
    }

    fn names(offers: &ThreadOffers) -> Vec<&str> {
        offers.offered.iter().map(|named| named.name.as_str()).collect()
    }

    #[test]
    fn each_project_gets_its_own_and_none_is_borrowed() {
        let thread: ThreadId = id("thr_", 1);
        let launch: ProjectId = id("prj_", 1);
        let office: ProjectId = id("prj_", 2);
        let all = vec![inbox(1, "Work email", only(&[&launch], &[])), inbox(2, "Home email", only(&[&office], &[]))];
        let none: Vec<IntegrationChoice> = Vec::new();
        assert_eq!(names(&work_out(&all, &thread, &at(&thread, Some(&launch), None), &none)), ["Work email"]);
        assert_eq!(names(&work_out(&all, &thread, &at(&thread, Some(&office), None), &none)), ["Home email"]);
        let outside = work_out(&all, &thread, &at(&thread, None, None), &none);
        assert!(outside.offered.is_empty(), "never borrowed");
        assert!(outside.not[&all[0].id].contains("does not cover threads outside projects"), "{:?}", outside.not);
    }

    #[test]
    fn a_project_scoped_one_wins_over_one_for_everywhere_and_another_kind_stands_beside() {
        let thread: ThreadId = id("thr_", 1);
        let launch: ProjectId = id("prj_", 1);
        let mut calendar = inbox(3, "Shared calendar", Reach::everywhere());
        calendar.kind = "connection: reads calendar".into();
        let all = vec![inbox(1, "Work email", only(&[&launch], &[])), inbox(2, "Old email", Reach::everywhere()), calendar];
        let offers = work_out(&all, &thread, &at(&thread, Some(&launch), None), &[]);
        assert_eq!(names(&offers), ["Work email", "Shared calendar"]);
        assert!(offers.level.is_empty());
        assert!(offers.not[&all[1].id].contains("`Work email` names this thread's project"), "{:?}", offers.not);
        assert_eq!(names(&work_out(&all, &thread, &at(&thread, None, None), &[])), ["Old email", "Shared calendar"]);
    }

    #[test]
    fn a_channel_scoped_one_is_offered_only_in_that_channels_threads() {
        let thread: ThreadId = id("thr_", 1);
        let launch: ProjectId = id("prj_", 1);
        let all = vec![inbox(1, "Notes email", only(&[], &["iMessage"]))];
        let none: Vec<IntegrationChoice> = Vec::new();
        assert_eq!(names(&work_out(&all, &thread, &at(&thread, None, Some("iMessage")), &none)), ["Notes email"]);
        assert!(work_out(&all, &thread, &at(&thread, None, Some("Telegram")), &none).offered.is_empty());
        assert!(work_out(&all, &thread, &at(&thread, None, None), &none).offered.is_empty());
        assert!(work_out(&all, &thread, &at(&thread, Some(&launch), None), &none).offered.is_empty());
    }

    #[test]
    fn two_level_are_both_offered_until_the_member_chooses_one() {
        let thread: ThreadId = id("thr_", 1);
        let all = vec![inbox(1, "Work email", Reach::everywhere()), inbox(2, "Home email", Reach::everywhere())];
        let offers = work_out(&all, &thread, &at(&thread, None, None), &[]);
        assert_eq!(offers.offered.len(), 2);
        assert_eq!(offers.level.len(), 1);
        let level = offers.level[0].clone();
        assert_eq!(level.kind, "connection: reads inbox");
        // Asked by an earlier hub, and not answered: both still.
        let asked = vec![IntegrationChoice { kind: level.kind.clone(), among: level.among.clone(), ask: Some(id("ask_", 1)), chosen: None }];
        let waiting = work_out(&all, &thread, &at(&thread, None, None), &asked);
        assert_eq!(waiting.offered.len(), 2);
        assert_eq!(waiting.level, offers.level);
        let chosen = vec![IntegrationChoice { chosen: Some(all[1].integration.clone()), ..asked[0].clone() }];
        let after = work_out(&all, &thread, &at(&thread, None, None), &chosen);
        assert_eq!(names(&after), ["Home email"]);
        assert!(after.level.is_empty());
        assert!(after.not[&all[0].id].contains("the member chose `Home email`"), "{:?}", after.not);
        // A third of the kind comes: his choice still holds, and the new
        // one is not offered beside it.
        let mut more = all.clone();
        more.push(inbox(3, "Shared email", Reach::everywhere()));
        let again = work_out(&more, &thread, &at(&thread, None, None), &chosen);
        assert_eq!(names(&again), ["Home email"], "his choice holds with a new one of the kind");
        assert!(again.level.is_empty());
        assert!(again.not[&more[2].id].contains("the member chose `Home email`"), "{:?}", again.not);
        // The one he chose goes: the rest are offered again, all of them.
        let gone: Vec<Named> = more.iter().filter(|named| named.id != all[1].id).cloned().collect();
        let fallen = work_out(&gone, &thread, &at(&thread, None, None), &chosen);
        assert_eq!(names(&fallen), ["Work email", "Shared email"]);
        assert_eq!(fallen.level.len(), 1);
        assert!(fallen.not.is_empty(), "{:?}", fallen.not);
        // A choice of another kind holds nothing here.
        let other_kind = vec![IntegrationChoice { kind: "calendar".into(), ..chosen[0].clone() }];
        assert_eq!(work_out(&more, &thread, &at(&thread, None, None), &other_kind).offered.len(), 3);
    }

    #[test]
    fn a_thread_keeps_what_it_made_and_two_forge_accounts_are_one_kind() {
        let thread: ThreadId = id("thr_", 1);
        let launch: ProjectId = id("prj_", 1);
        let mut own = inbox(1, "Its own reader", only(&[&launch], &[]));
        own.made_by = Some(thread.clone());
        let offers = work_out(&[own.clone()], &thread, &at(&thread, None, None), &[]);
        assert!(offers.offers(&own.id) && offers.not.is_empty());

        let account = |n: u8, login: &str, scope| {
            let git_account: GitAccountId = id("gac_", n);
            Named { integration: Integration::GitAccount { git_account: git_account.clone() }, id: git_account.to_string(), name: format!("{login} on github.com"), kind: "git: github.com".into(), reach: scope, made_by: None, sealed: false }
        };
        let all = vec![account(1, "work", only(&[&launch], &[])), account(2, "home", Reach::everywhere())];
        assert_eq!(names(&work_out(&all, &thread, &at(&thread, Some(&launch), None), &[])), ["work on github.com"]);
        assert_eq!(names(&work_out(&all, &thread, &at(&thread, None, None), &[])), ["home on github.com"]);
    }

    #[test]
    fn a_sealed_compartment_is_offered_only_what_names_it() {
        let thread: ThreadId = id("thr_", 1);
        let cbp: ProjectId = id("prj_", 1);
        let comp: CompartmentId = id("cmp_", 1);
        let names_it = Reach { projects: ProjectReach::Compartments { compartments: vec![comp.clone()] }, threads: ThreadReach::None, lines: Vec::new(), except: Vec::new() };
        let mut calendar = inbox(3, "Personal calendar", Reach::everywhere());
        calendar.kind = "connection: reads calendar".into();
        let all = vec![inbox(1, "Personal email", Reach::everywhere()), inbox(2, "CBP email", names_it), calendar];
        let sealed = Reaching::work(ReachCtx { project: Some(cbp.clone()), compartment: Some(comp.clone()), sealed: true, root: Some(thread.clone()), line: None });
        let offers = work_out(&all, &thread, &sealed, &[]);
        assert_eq!(names(&offers), ["CBP email"]);
        // The open ones it is not offered are not there for it, word for
        // word as an id the record does not have: never their names, never
        // "not offered", never the sealed compartment.
        for named in [&all[0], &all[2]] {
            let said = &offers.not[&named.id];
            assert_eq!(*said, not_found(named), "{}", named.name);
            assert!(!said.contains(&named.name) && !said.contains("not offered") && !said.contains("sealed compartment"), "{said}");
        }
        // Unsealed, the compartment's own still wins its kind, and the
        // calendar for everywhere stands beside it.
        let open = Reaching::work(ReachCtx { sealed: false, ..sealed.own.clone() });
        assert_eq!(names(&work_out(&all, &thread, &open, &[])), ["CBP email", "Personal calendar"]);
    }

    #[test]
    fn a_sealed_compartments_integration_is_not_found_and_never_named() {
        let thread: ThreadId = id("thr_", 1);
        let launch: ProjectId = id("prj_", 1);
        let vault: ProjectId = id("prj_", 2);
        let mut ledger = inbox(1, "Private ledger", only(&[&vault], &[]));
        ledger.sealed = true;
        let open = inbox(2, "Office email", only(&[&vault], &[]));
        let offers = work_out(&[ledger.clone(), open.clone()], &thread, &at(&thread, Some(&launch), None), &[]);
        assert!(offers.offered.is_empty());
        let said = &offers.not[&ledger.id];
        assert_eq!(*said, not_found(&ledger));
        assert!(!said.contains("Private ledger") && said.contains(&ledger.id), "{said}");
        let missing = crate::tools::refusal(&Rejected::NotFound { row: RowRef::new(RowKind::Connection, ledger.id.clone()) });
        assert_eq!(*said, missing, "word for word what an id not there is told");
        // One kept for work it does not cover, not sealed, still says why.
        assert!(offers.not[&open.id].contains("`Office email` is not offered"), "{:?}", offers.not);
        // From inside, it is offered as any other.
        let inside = work_out(&[ledger.clone()], &thread, &at(&thread, Some(&vault), None), &[]);
        assert!(inside.offers(&ledger.id));
    }

    #[test]
    fn a_thread_loses_its_own_connection_once_a_sealed_compartment_holds_it() {
        let thread: ThreadId = id("thr_", 1);
        let launch: ProjectId = id("prj_", 1);
        let vault: ProjectId = id("prj_", 2);
        let mut own = inbox(1, "Its own ledger", only(&[&vault], &[]));
        own.made_by = Some(thread.clone());
        let open = work_out(&[own.clone()], &thread, &at(&thread, Some(&launch), None), &[]);
        assert!(open.offers(&own.id), "its own, open: kept to test and mend");
        own.sealed = true;
        let sealed = work_out(&[own.clone()], &thread, &at(&thread, Some(&launch), None), &[]);
        assert!(!sealed.offers(&own.id));
        assert_eq!(sealed.not[&own.id], not_found(&own), "not there, as any sealed one");
    }

    fn compartment(comp: &CompartmentId) -> Reach {
        Reach { projects: ProjectReach::Compartments { compartments: vec![comp.clone()] }, threads: ThreadReach::None, lines: Vec::new(), except: Vec::new() }
    }

    fn side(project: Option<&ProjectId>, comp: Option<&CompartmentId>, sealed: bool, root: &ThreadId) -> ReachCtx {
        ReachCtx { project: project.cloned(), compartment: comp.cloned(), sealed, root: Some(root.clone()), line: None }
    }

    /// Every one not offered is what an id not there is told, and names
    /// nothing of itself.
    fn all_not_found(offers: &ThreadOffers, refused: &[&Named]) {
        for named in refused {
            let said = &offers.not[&named.id];
            assert_eq!(*said, not_found(named), "{}: {:?}", named.name, offers.not);
            assert!(!said.contains(&named.name) && !said.contains("not offered") && !said.contains("sealed"), "{said}");
        }
    }

    /// Two of one kind that both name a sealed thread's compartment or
    /// project both cover it: a sealed side is covered only by naming, so
    /// neither shadows the other there. Both are offered until the member
    /// chooses, and the one not chosen says only that, naming the one he
    /// chose: both reach the thread, so nothing crosses the wall.
    #[test]
    fn two_of_a_sealed_compartment_both_cover_its_thread_and_the_choice_names_only_its_own() {
        let thread: ThreadId = id("thr_", 1);
        let cbp: ProjectId = id("prj_", 1);
        let comp: CompartmentId = id("cmp_", 1);
        let mut broad = inbox(1, "Client email", compartment(&comp));
        broad.sealed = true;
        let mut closer = inbox(2, "CBP email", only(&[&cbp], &[]));
        closer.sealed = true;
        let outside = inbox(3, "Personal email", Reach::everywhere());
        let all = vec![broad.clone(), closer.clone(), outside.clone()];
        let sealed = Reaching::work(side(Some(&cbp), Some(&comp), true, &thread));
        let offers = work_out(&all, &thread, &sealed, &[]);
        assert_eq!(names(&offers), ["Client email", "CBP email"]);
        assert_eq!(offers.level.len(), 1);
        all_not_found(&offers, &[&outside]);
        let chosen = vec![IntegrationChoice { kind: offers.level[0].kind.clone(), among: offers.level[0].among.clone(), ask: None, chosen: Some(closer.integration.clone()) }];
        let after = work_out(&all, &thread, &sealed, &chosen);
        assert_eq!(names(&after), ["CBP email"]);
        assert_eq!(after.not[&broad.id], "`Client email` is not offered to this thread: the member chose `CBP email` for it");
        all_not_found(&after, &[&outside]);
    }

    /// A thread with a sealed side and an open one (a straddler) is not
    /// told of any integration that does not cover both, open or another
    /// compartment's, nor kept one it made that does not; one that covers
    /// every side is offered.
    #[test]
    fn a_straddler_is_told_of_nothing_that_does_not_cover_every_side() {
        let thread: ThreadId = id("thr_", 2);
        let root: ThreadId = id("thr_", 1);
        let launch: ProjectId = id("prj_", 1);
        let vault: ProjectId = id("prj_", 2);
        let other: ProjectId = id("prj_", 3);
        let comp: CompartmentId = id("cmp_", 1);
        let elsewhere: CompartmentId = id("cmp_", 2);
        let mut theirs = inbox(4, "Other client email", compartment(&elsewhere));
        theirs.sealed = true;
        let mut made = inbox(5, "Its own launch reader", only(&[&launch], &[]));
        made.made_by = Some(thread.clone());

        // An open project's helper under a sealed root.
        let open_child = Reaching { own: side(Some(&launch), None, false, &root), root: side(Some(&vault), Some(&comp), true, &root), between: Vec::new() };
        let launch_only = inbox(1, "Launch email", only(&[&launch], &[]));
        let everywhere = inbox(2, "Shared email", Reach::everywhere());
        let mut both = inbox(3, "Bridge email", only(&[&launch, &vault], &[]));
        both.sealed = true;
        let all = vec![launch_only.clone(), everywhere.clone(), both.clone(), theirs.clone(), made.clone()];
        let offers = work_out(&all, &thread, &open_child, &[]);
        assert_eq!(names(&offers), ["Bridge email"]);
        all_not_found(&offers, &[&launch_only, &everywhere, &theirs, &made]);

        // A sealed project's helper under a root outside projects.
        let sealed_child = Reaching { own: side(Some(&vault), Some(&comp), true, &root), root: side(None, None, false, &root), between: Vec::new() };
        let mut vault_only = inbox(1, "Vault email", only(&[&vault], &[]));
        vault_only.sealed = true;
        let mut vault_and_home = inbox(3, "Vault and home email", Reach { threads: ThreadReach::AllOutside, ..only(&[&vault], &[]) });
        vault_and_home.sealed = true;
        let all = vec![vault_only.clone(), everywhere.clone(), vault_and_home.clone(), theirs.clone(), made.clone()];
        let offers = work_out(&all, &thread, &sealed_child, &[]);
        assert_eq!(names(&offers), ["Vault and home email"]);
        all_not_found(&offers, &[&vault_only, &everywhere, &theirs, &made]);

        // One sealed compartment's project under another's root.
        let nested = Reaching { own: side(Some(&other), Some(&elsewhere), true, &root), root: side(Some(&vault), Some(&comp), true, &root), between: Vec::new() };
        let mut root_compartment = inbox(1, "Client email", compartment(&comp));
        root_compartment.sealed = true;
        let mut both_compartments = inbox(3, "Both clients email", Reach { projects: ProjectReach::Compartments { compartments: vec![comp.clone(), elsewhere.clone()] }, ..Reach::nowhere() });
        both_compartments.sealed = true;
        let all = vec![root_compartment.clone(), everywhere.clone(), both_compartments.clone(), theirs.clone(), made.clone()];
        let offers = work_out(&all, &thread, &nested, &[]);
        assert_eq!(names(&offers), ["Both clients email"]);
        all_not_found(&offers, &[&root_compartment, &everywhere, &theirs, &made]);
    }

    /// A thread moved into a sealed compartment loses an open connection
    /// it made that does not cover it, as one not there; one it made that
    /// covers it there it keeps. Open, it keeps the open one to mend.
    #[test]
    fn a_sealed_thread_loses_an_open_connection_it_made_that_does_not_cover_it() {
        let thread: ThreadId = id("thr_", 1);
        let launch: ProjectId = id("prj_", 1);
        let vault: ProjectId = id("prj_", 2);
        let comp: CompartmentId = id("cmp_", 1);
        let mut launch_reader = inbox(1, "Its launch reader", only(&[&launch], &[]));
        launch_reader.made_by = Some(thread.clone());
        let mut broad_reader = inbox(2, "Its broad reader", Reach::everywhere());
        broad_reader.made_by = Some(thread.clone());
        broad_reader.kind = "connection: reads calendar".into();
        let mut vault_reader = inbox(3, "Its vault reader", only(&[&vault], &[]));
        vault_reader.made_by = Some(thread.clone());
        vault_reader.sealed = true;
        vault_reader.kind = "connection: reads ledger".into();
        let all = vec![launch_reader.clone(), broad_reader.clone(), vault_reader.clone()];

        let open = work_out(&all, &thread, &at(&thread, Some(&launch), None), &[]);
        assert!(open.offers(&launch_reader.id) && open.offers(&broad_reader.id), "open, its own are kept: {:?}", open.not);
        assert!(!open.offers(&vault_reader.id), "a sealed compartment's, outside it");

        let sealed = work_out(&all, &thread, &Reaching::work(side(Some(&vault), Some(&comp), true, &thread)), &[]);
        assert_eq!(names(&sealed), ["Its vault reader"]);
        all_not_found(&sealed, &[&launch_reader, &broad_reader]);
    }

    #[test]
    fn a_helper_is_offered_nothing_its_root_is_not() {
        let helper: ThreadId = id("thr_", 2);
        let root: ThreadId = id("thr_", 1);
        let launch: ProjectId = id("prj_", 1);
        let all = vec![inbox(1, "Launch email", only(&[&launch], &[]))];
        // The helper sits in the project, but its root is outside projects.
        let reaching = Reaching {
            own: ReachCtx { project: Some(launch.clone()), root: Some(root.clone()), ..ReachCtx::default() },
            root: ReachCtx { root: Some(root.clone()), ..ReachCtx::default() },
            between: Vec::new(),
        };
        assert!(work_out(&all, &helper, &reaching, &[]).offered.is_empty());
    }

    #[test]
    fn an_older_hubs_asks_are_read_from_its_file() {
        let dir = std::env::temp_dir().join(format!("pill-asked-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("integration-asks.json");
        let _ = std::fs::remove_file(&path);
        assert_eq!(old_asks(&path), Ok(None), "no file, nothing to move");
        let thread: ThreadId = id("thr_", 1);
        let ask: AskId = id("ask_", 1);
        std::fs::write(&path, serde_json::json!({ format!("{thread} 0123abcd"): ask.to_string(), "not a thread": "nor an ask" }).to_string()).unwrap();
        assert_eq!(old_asks(&path), Ok(Some(vec![(thread, ask)])));
        std::fs::write(&path, "not json").unwrap();
        assert!(old_asks(&path).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Only an open, unanswered ask the hub raised on a thread with the
    /// one choice of which integration it uses is one of the hub's own
    /// asks about integrations: none a thread or a member raised, none of
    /// the hub's of another shape, none answered or closed.
    #[test]
    fn only_the_hubs_own_open_which_asks_are_its_integration_asks() {
        use pill_proto::{ChoiceOption, Part, PartAnswer, PartSpec, Revision, Stamp};
        let thread: ThreadId = id("thr_", 1);
        let which = |part: &str| Part {
            id: part.into(),
            spec: PartSpec::Choice {
                question: "Several of the kind email could serve this thread. Which does it use?".into(),
                options: vec![ChoiceOption { id: "con_1".into(), label: "Work email".into(), consequence: String::new(), blocks: Vec::new() }],
                several: false,
            },
            required: true,
            recommended: None,
            on: None,
            answer: None,
            asked_again: None,
            blocks: Vec::new(),
            when: None,
            updated_rev: Revision::ZERO,
            edited_by_member: false,
            edited_rev: None,
        };
        let hubs = Ask {
            retention_sources: Default::default(),
            merged: Vec::new(),
            combined: None,
            from: pill_proto::AskFrom::Pill,
            on_channel: None,
            channel_prompt: None,
            id: id("ask_", 1),
            item: None,
            thread: Some(thread.clone()),
            to: None,
            for_hive: None,
            for_hive_sandbox: None,
            via: None,
            title: "Which email does Mail use?".into(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            state: AskState::Open,
            parts: vec![which(WHICH)],
            together: false,
            raised: Stamp { by: Actor::Hub, at: 1 },
            withdrawn: None,
            held: None,
            surfaced_at: None,
            surfaced_rev: None,
            proved: Vec::new(),
            turn: None,
            project: None,
            behind: 0,
            own_rev: None,
            pinned_deliverables_count: 0,
            pins_rev: Revision::ZERO,
            rev: Revision::ZERO,
            created_rev: Revision::ZERO,
            brief: Default::default(),
            blocks: Vec::new(),
            updates: Vec::new(),
            retired_parts: Vec::new(),
            record_raised: false,
            always_scope: None,
            from_routine: None,
        };
        assert!(hub_integration_ask(&hubs));
        let by_thread = Ask { raised: Stamp { by: Actor::Thread { thread: thread.clone() }, at: 1 }, ..hubs.clone() };
        assert!(!hub_integration_ask(&by_thread), "a thread's own ask is its own");
        let by_member = Ask { raised: Stamp { by: Actor::Member { member: id("mem_", 1) }, at: 1 }, ..hubs.clone() };
        assert!(!hub_integration_ask(&by_member), "a member's ask is his");
        let other_part = Ask { parts: vec![which("q1")], ..hubs.clone() };
        assert!(!hub_integration_ask(&other_part), "another of the hub's asks");
        let two_parts = Ask { parts: vec![which(WHICH), which("q2")], ..hubs.clone() };
        assert!(!hub_integration_ask(&two_parts));
        let approve = Ask { parts: vec![Part { spec: PartSpec::Text { question: "Why?".into(), multiline: false, initial: String::new(), placeholder: String::new() }, ..which(WHICH) }], ..hubs.clone() };
        assert!(!hub_integration_ask(&approve), "not a choice");
        let no_thread = Ask { thread: None, ..hubs.clone() };
        assert!(!hub_integration_ask(&no_thread));
        for state in [AskState::Answered, AskState::Withdrawn] {
            assert!(!hub_integration_ask(&Ask { state, ..hubs.clone() }), "{state:?}");
        }
        let answer: PartAnswer = serde_json::from_value(serde_json::json!({ "value": { "kind": "chosen", "options": ["con_1"] }, "at": 2 })).unwrap();
        let answered = Part { answer: Some(answer), ..which(WHICH) };
        assert!(!hub_integration_ask(&Ask { parts: vec![answered], ..hubs.clone() }));
    }
}
