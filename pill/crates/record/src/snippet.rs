//! Who may read, save and remove the composer's prompt snippets
//! (`snippet.save`, `snippet.remove`, C12). Home's are the workspace's own;
//! a project's are that project's.
//!
//! - The member and the hub: every snippet. An archived project's are read
//!   and never changed.
//! - A project's thread: its own project's alone, and only while its whole
//!   reach sees its project (a thread under a sealed parent or a straddler
//!   has none). Another project named, sealed or open or not there, is
//!   refused in the same words, never looked up first. It cannot name Home:
//!   a snippet it saves with no project is its project's.
//! - A thread outside projects (the owner's assistant, Home): Home's where
//!   its reach sees work outside projects, and those of each project its
//!   whole reach sees. One it may not see and one that is not there are
//!   refused alike.
//! - A contact's conversation, a routine's run, a view or an outside
//!   caller: none, ever.
//! - A thread that only reads changes none.
//!
//! What a thread reads is held by the hub (`pill_hub::reads`), as every
//! collection of `record.rows` is, to the same rule.

use pill_proto::*;
use rusqlite::Connection;

use crate::ctx::{self, not_allowed, R};
use crate::outward::{contacts, no_project, sees_project, sees_projectless};

/// Who is asking, as snippets tell callers apart.
pub(crate) enum Caller {
    /// The member or the hub.
    Member,
    /// A thread of a project: its own project alone.
    Project { own: ProjectId, row: Box<Thread> },
    /// A thread outside projects, not a contact's.
    Outside { row: Box<Thread> },
}

/// Whoever may change snippets at all, or why not.
pub(crate) fn writer_of(conn: &Connection, actor: &Actor) -> R<Caller> {
    match actor {
        Actor::Member { .. } | Actor::Hub => Ok(Caller::Member),
        Actor::Thread { thread } => {
            let row: Thread = ctx::need(conn, thread.as_str())?;
            if contacts(conn, &row)? {
                return not_allowed("a contact's conversation keeps no snippets");
            }
            if crate::reduce::ask::reads_only_in(conn, thread)? {
                return not_allowed("this thread only reads: it saves and removes no snippet");
            }
            Ok(match row.project.clone() {
                Some(own) => Caller::Project { own, row: Box::new(row) },
                None => Caller::Outside { row: Box::new(row) },
            })
        }
        Actor::Routine { .. } => not_allowed("a routine's run keeps no snippets"),
        Actor::Outside { .. } => not_allowed("snippets are the workspace's"),
        Actor::Page { .. } => not_allowed("a view keeps no snippets"),
    }
}

/// Where a caller keeps a new snippet (`named`, a project's thread's own,
/// or Home), as it may.
pub(crate) fn scope_for(conn: &Connection, caller: &Caller, named: Option<&ProjectId>) -> R<Option<ProjectId>> {
    let project = match caller {
        Caller::Member => match named {
            None => return Ok(None),
            Some(pid) => pid,
        },
        Caller::Project { own, row } => {
            // Never looked up: naming another project is refused as such,
            // whatever it is.
            if named.is_some_and(|pid| pid != own) {
                return not_allowed("a project's thread keeps its own project's snippets alone");
            }
            if !sees_project(conn, row, own)? {
                return not_allowed("this thread's reach does not see its project's work");
            }
            own
        }
        Caller::Outside { row } => match named {
            None => {
                if !sees_projectless(conn, row)? {
                    return not_allowed("this thread's reach does not see Home's work");
                }
                return Ok(None);
            }
            Some(pid) => {
                if !sees_project(conn, row, pid)? {
                    return no_project(pid);
                }
                pid
            }
        },
    };
    match ctx::get::<Project>(conn, project.as_str())? {
        Some(found) => live(&found)?,
        None => return no_project(project),
    }
    Ok(Some(project.clone()))
}

/// Whether a caller may see a snippet, and so change it where it is.
pub(crate) fn may_touch(conn: &Connection, caller: &Caller, snippet: &SnippetRow) -> R<bool> {
    Ok(match (caller, &snippet.project) {
        (Caller::Member, _) => true,
        (Caller::Project { own, row }, Some(project)) => project == own && sees_project(conn, row, own)?,
        (Caller::Project { .. }, None) => false,
        (Caller::Outside { row }, Some(project)) => sees_project(conn, row, project)?,
        (Caller::Outside { row }, None) => sees_projectless(conn, row)?,
    })
}

/// Refuses a change in an archived project: its snippets are only read.
pub(crate) fn live(project: &Project) -> R<()> {
    if project.state == ProjectState::Archived {
        return ctx::conflict("the project is archived: its snippets are only read");
    }
    Ok(())
}
