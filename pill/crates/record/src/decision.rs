//! Who may record, supersede and retract decisions (`decision.record`,
//! `decision.retract`, Wave HM-5), and the scope the hub captures them in.
//!
//! - A contact's conversation, a routine's run or an outside caller:
//!   nothing, ever.
//! - A project's thread: its own project's alone, and only while its whole
//!   reach sees its project (a thread under a sealed parent or a straddler
//!   writes none). Another project named, sealed or open or not there, is
//!   refused in the same words, never looked up first. Its decisions are
//!   an agent's (`DecisionAuthor::Agent`), whatever it says.
//! - A thread outside projects (the owner's assistant, Home): a project its
//!   whole reach sees, not archived; one it may not see and one that is not
//!   there are refused alike.
//! - The member and the hub: every project.
//!
//! An owner's decision is changed (superseded or retracted) by a thread
//! only in a turn of the member's own message (one that let go of his word
//! as the thread was moved, or that a routine or another agent steered since,
//! only once he says it again), and so is any decision that
//! took the place of one of his ([`reaches_owner`]): an agent never
//! overrules the owner on its own, at any link.
//!
//! A thread outside projects records into a project with no thread of its
//! own named: its own conversation (the owner's assistant, Home) is one
//! the project's threads never see, and what it decided for the project is
//! the project's to read.

use pill_proto::*;
use rusqlite::types::Value as Sql;
use rusqlite::Connection;

use crate::ctx::{self, not_allowed, R};
use crate::outward::{contacts, no_project, outside_sees, sees_project};

/// Who is asking, as decisions tell callers apart.
pub(crate) enum Caller {
    /// The member or the hub.
    Member,
    /// A thread of a project: its own project alone.
    Project { own: ProjectId, row: Box<Thread> },
    /// A thread outside projects, not a contact's.
    Outside { row: Box<Thread> },
}

impl Caller {
    /// The thread asking, if a thread asks.
    pub(crate) fn thread(&self) -> Option<&Thread> {
        match self {
            Caller::Member => None,
            Caller::Project { row, .. } | Caller::Outside { row } => Some(row),
        }
    }

    /// Whether it may change a decision the owner stated: the member and
    /// the hub always; a thread only as a turn of the member's own message
    /// runs, and not the rest of one that let go of his word, or that anyone
    /// else steered, until he says it again (`direct::members_own_turn_on`).
    pub(crate) fn speaks_for_owner(&self, conn: &Connection) -> R<bool> {
        match self.thread() {
            None => Ok(true),
            Some(row) => Ok(crate::reduce::direct::members_own_turn_on(conn, row)?.is_some()),
        }
    }

    /// Why one that does not speak for the owner has `what` (superseded,
    /// retracted) no decision of his.
    pub(crate) fn owners_alone(&self, what: &str) -> String {
        match self.thread() {
            Some(row) if on_his_message(row) && crate::reduce::direct::let_go(row) => format!("this turn let go of his word since his message (the thread was moved, or he took an answer back), so an owner's decision (or one in its place) is {what} once he says it again here, or by him"),
            _ => format!("an owner's decision (or one in its place) is {what} in a turn of his own message, or by him"),
        }
    }
}

/// Whether a turn of the member's own message runs in `row`.
fn on_his_message(row: &Thread) -> bool {
    row.state == ThreadState::Running && row.turn.is_some() && matches!(row.turn_by, Some(Actor::Member { .. }))
}

/// The caller, or why it may not touch decisions at all.
pub(crate) fn caller_of(conn: &Connection, actor: &Actor) -> R<Caller> {
    match actor {
        Actor::Member { .. } | Actor::Hub => Ok(Caller::Member),
        Actor::Thread { thread } => {
            let row: Thread = ctx::need(conn, thread.as_str())?;
            if contacts(conn, &row)? {
                return not_allowed("a contact's conversation records no decisions");
            }
            Ok(match row.project.clone() {
                Some(own) => Caller::Project { own, row: Box::new(row) },
                None => Caller::Outside { row: Box::new(row) },
            })
        }
        Actor::Routine { .. } => not_allowed("a routine's run records decisions from its thread"),
        Actor::Outside { .. } => not_allowed("decisions are a project's"),
        // A view sends only what its bridge allows, as the member viewing
        // it, never as the member: a decision is said in a conversation.
        Actor::Page { .. } => not_allowed("a view records no decisions"),
    }
}

/// The project a caller records a decision in (`named`, or a project's
/// thread's own), as it may: there and not archived, and seen.
pub(crate) fn project_for(conn: &Connection, caller: &Caller, named: Option<&ProjectId>) -> R<Project> {
    let found = match caller {
        Caller::Member => {
            let Some(pid) = named else { return ctx::invalid("name the decision's `project`") };
            match ctx::get::<Project>(conn, pid.as_str())? {
                Some(found) => found,
                None => return no_project(pid),
            }
        }
        Caller::Project { own, row } => {
            // Never looked up: naming another project is refused as such,
            // whatever it is.
            if named.is_some_and(|pid| pid != own) {
                return not_allowed("a project's thread records its own project's decisions alone");
            }
            if !sees_project(conn, row, own)? {
                return not_allowed("this thread's reach does not see its project's work");
            }
            ctx::need::<Project>(conn, own.as_str())?
        }
        Caller::Outside { row } => {
            let Some(pid) = named else { return ctx::invalid("a thread outside projects names the decision's `project`") };
            match outside_sees(conn, row, pid)? {
                Some(found) => found,
                None => return no_project(pid),
            }
        }
    };
    if found.state == ProjectState::Archived {
        return ctx::invalid("the project is archived: it records no new decisions");
    }
    Ok(found)
}

/// Whether a caller may see and change a decision: one of a project it
/// may record in.
pub(crate) fn may_touch(conn: &Connection, caller: &Caller, decision: &DecisionRow) -> R<bool> {
    Ok(match caller {
        Caller::Member => true,
        Caller::Project { own, row } => &decision.project == own && sees_project(conn, row, own)?,
        Caller::Outside { row } => outside_sees(conn, row, &decision.project)?.is_some(),
    })
}

/// The most links of a `supersedes` chain [`reaches_owner`] walks.
pub(crate) const CHAIN_MOST: usize = 64;

/// Whether a decision is the owner's, or takes the place (through any
/// number of `supersedes` links, at most [`CHAIN_MOST`], each looked at
/// once) of one that is: an agent's decision that replaced the owner's
/// carries his protection on, so no later link overrules him outside his
/// own turn. A chain too long to walk is held to be the owner's.
pub(crate) fn reaches_owner(conn: &Connection, decision: &DecisionRow) -> R<bool> {
    let mut seen: std::collections::HashSet<DecisionId> = std::collections::HashSet::new();
    let mut at = decision.clone();
    for _ in 0..CHAIN_MOST {
        if at.decided_by == DecisionAuthor::Owner {
            return Ok(true);
        }
        let Some(before) = at.supersedes.clone() else { return Ok(false) };
        if !seen.insert(before.clone()) {
            return Ok(false);
        }
        match ctx::get::<DecisionRow>(conn, before.as_str())? {
            Some(row) => at = row,
            None => return Ok(false),
        }
    }
    Ok(true)
}

/// A project's active decisions, oldest first.
pub(crate) fn active(conn: &Connection, project: &ProjectId) -> R<Vec<DecisionRow>> {
    let mut found: Vec<DecisionRow> = ctx::list(conn, "project = ? AND status = 'active'", &[Sql::Text(project.to_string())])?;
    found.sort_by(|a, b| a.at.cmp(&b.at).then(a.id.as_str().cmp(b.id.as_str())));
    Ok(found)
}

/// Where the hub may capture decisions from a turn of `thread`: a listed
/// Discussion of a project (never a hidden worker, a check-in, a routine's
/// run, a helper or a channel's line), not a contact's conversation, whose
/// project is there and not archived, remembers (its memory on), and is
/// seen by the thread's whole reach. The project and its active
/// decisions, oldest first, to dedupe against; none anywhere else.
pub(crate) fn capture_scope(conn: &Connection, thread: &ThreadId) -> R<Option<(ProjectId, Vec<DecisionRow>)>> {
    let Some(row) = ctx::get::<Thread>(conn, thread.as_str())? else { return Ok(None) };
    let Some(project) = row.project.clone() else { return Ok(None) };
    if !crate::SqliteStore::listed_as_discussion(&row) || contacts(conn, &row)? {
        return Ok(None);
    }
    match ctx::get::<Project>(conn, project.as_str())? {
        Some(found) if found.state != ProjectState::Archived && found.settings.memory.remembered_from().is_some() => {}
        _ => return Ok(None),
    }
    if !sees_project(conn, &row, &project)? {
        return Ok(None);
    }
    let active = active(conn, &project)?;
    Ok(Some((project, active)))
}
