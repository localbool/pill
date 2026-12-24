//! Who may record, change and read outward actions (`outward.record`,
//! `outward.list`), and what a caller sees of them.
//!
//! - A contact's conversation or routine: nothing, ever.
//! - A project's thread: its own project's alone, and only while its whole
//!   reach sees its project (a thread under a sealed parent, a straddler,
//!   reads none). Another project named, sealed or open or not there, is
//!   refused in the same words as one that does not exist, and never
//!   looked up first.
//! - A thread outside projects (the owner's assistant, his routines' runs,
//!   Home): each project its whole reach sees (`sees_thread`, strict: a
//!   helper under a sealed thread sees no open project), not archived; for
//!   reads, only those whose memory is on, and only actions recorded since
//!   it came on. Writes are held to the same projects, so nothing is
//!   written where it could not be read. A project it may not see and one
//!   that is not there are refused alike. Work outside projects where its
//!   reach sees open work: all of it for the owner's own threads, only what
//!   work recorded for any other (`OutwardRecorder`).
//! - The member and the hub: every project, and work outside projects.
//!
//! Every read is held in SQL: the projects and work it may see, its status,
//! its time window, newest first, and a limit where no words are matched.

use std::collections::BTreeMap;

use pill_proto::reads::TimeRange;
use pill_proto::*;
use rusqlite::types::Value as Sql;
use rusqlite::{params_from_iter, Connection};
use serde_json::{json, Value};

use crate::ctx::{self, no, not_allowed, R};
use crate::reduce::assistant::{Owners, Whose};

/// Who is asking, as outward actions tell callers apart.
pub(crate) enum Caller {
    /// The member or the hub.
    Member,
    /// A thread of a project: its own project alone.
    Project { own: ProjectId, row: Box<Thread> },
    /// A thread outside projects, not a contact's; `owners`: the owner's
    /// own (`board::owners_outside_projects`).
    Outside { row: Box<Thread>, owners: bool },
}

impl Caller {
    /// Whose what it records outside projects is.
    pub(crate) fn recorder(&self) -> OutwardRecorder {
        match self {
            Caller::Member | Caller::Outside { owners: true, .. } => OutwardRecorder::Owner,
            Caller::Project { .. } | Caller::Outside { owners: false, .. } => OutwardRecorder::Work,
        }
    }
}

/// The words every refusal to a contact's conversation says.
const CONTACTS_NONE: &str = "a contact's conversation records and reads no outward actions";

/// Whether a thread is a contact's: tagged for a contact who is not the
/// owner, or opened by a contact's channel or routine.
pub(crate) fn contacts(conn: &Connection, row: &Thread) -> R<bool> {
    Ok(match Owners::of(conn)?.whose(row)? {
        Whose::Contact { .. } => true,
        Whose::Tagged(tag) => tag.contact_tier != Tier::Owner,
        Whose::Owner | Whose::Work => false,
    })
}

/// The caller, or why it may not touch outward actions at all.
pub(crate) fn caller_of(conn: &Connection, actor: &Actor) -> R<Caller> {
    match actor {
        Actor::Member { .. } | Actor::Hub => Ok(Caller::Member),
        Actor::Thread { thread } => {
            let row: Thread = ctx::need(conn, thread.as_str())?;
            if contacts(conn, &row)? {
                return not_allowed(CONTACTS_NONE);
            }
            Ok(match row.project.clone() {
                Some(own) => Caller::Project { own, row: Box::new(row) },
                None => {
                    let owners = crate::board::owners_outside_projects(conn, &row)?;
                    Caller::Outside { row: Box::new(row), owners }
                }
            })
        }
        Actor::Routine { .. } => not_allowed("a routine's run records outward actions from its thread"),
        Actor::Outside { .. } | Actor::Page { .. } => not_allowed("outward actions are the workspace's"),
    }
}

/// Whether a thread's whole reach sees work outside projects: across no
/// sealed compartment.
pub(crate) fn sees_projectless(conn: &Connection, row: &Thread) -> R<bool> {
    let look = crate::registry::Look(conn);
    let mine = reaching_of(row, &look)?;
    Ok(sees_thread(&mine, &Reaching::work(ReachCtx::default())))
}

/// Whether a thread's whole reach sees `project`'s work, strictly
/// (`sees_thread`): a thread with a sealed side sees no project outside
/// it, a straddler none at all. False for a project that is not there.
pub(crate) fn sees_project(conn: &Connection, row: &Thread, project: &ProjectId) -> R<bool> {
    if ctx::get::<Project>(conn, project.as_str())?.is_none() {
        return Ok(false);
    }
    let look = crate::registry::Look(conn);
    let work = Reaching::work(reach_ctx_of(Some(project), &look)?);
    Ok(sees_thread(&reaching_of(row, &look)?, &work))
}

/// A project a thread outside projects may read and write outward actions
/// of: there, not archived, and seen by its whole reach ([`sees_project`]).
/// None for any other, alike.
pub(crate) fn outside_sees(conn: &Connection, row: &Thread, project: &ProjectId) -> R<Option<Project>> {
    let Some(found) = ctx::get::<Project>(conn, project.as_str())? else { return Ok(None) };
    if found.state == ProjectState::Archived || !sees_project(conn, row, project)? {
        return Ok(None);
    }
    Ok(Some(found))
}

/// The refusal for a project not there, or one the caller may not see.
pub(crate) fn no_project<T>(project: &ProjectId) -> R<T> {
    no(Rejected::not_found(RowRef::new(RowKind::Project, project.to_string())))
}

/// Which actions outside projects a caller reads.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Loose {
    /// None.
    #[default]
    None,
    /// Every one: the member, the owner's own threads.
    All,
    /// Those work recorded: any other thread outside projects.
    Work,
}

/// What a caller reads: each project with its name and from when, and
/// which actions outside projects.
#[derive(Debug, Default)]
pub(crate) struct Visible {
    pub projects: BTreeMap<ProjectId, (String, Millis)>,
    pub loose: Loose,
}

/// Whether `caller` may read and change `action`: as [`visible`] holds
/// its reads, a project's memory aside.
pub(crate) fn may_touch(conn: &Connection, caller: &Caller, action: &OutwardAction) -> R<bool> {
    Ok(match caller {
        Caller::Member => true,
        Caller::Project { own, row } => action.project.as_ref() == Some(own) && sees_project(conn, row, own)?,
        Caller::Outside { row, owners } => match &action.project {
            Some(pid) => outside_sees(conn, row, pid)?.is_some(),
            None => sees_projectless(conn, row)? && (*owners || action.recorder == OutwardRecorder::Work),
        },
    })
}

/// What `actor` reads of outward actions, held to `project` when named.
pub(crate) fn visible(conn: &Connection, actor: &Actor, project: Option<&ProjectId>) -> R<Visible> {
    let mut seen = Visible::default();
    match caller_of(conn, actor)? {
        Caller::Member => match project {
            Some(pid) => {
                let found: Project = match ctx::get(conn, pid.as_str())? {
                    Some(found) => found,
                    None => return no_project(pid),
                };
                seen.projects.insert(found.id, (found.name, Millis::MIN));
            }
            None => {
                for found in ctx::list::<Project>(conn, "1", &[])? {
                    if found.state != ProjectState::Archived {
                        seen.projects.insert(found.id, (found.name, Millis::MIN));
                    }
                }
                seen.loose = Loose::All;
            }
        },
        Caller::Project { own, row } => {
            // Never looked up: another project is not there, as far as it is
            // told.
            if let Some(other) = project.filter(|pid| **pid != own) {
                return no_project(other);
            }
            // A thread whose reach does not see its own project's work (one
            // under a sealed parent) reads none of it.
            if sees_project(conn, &row, &own)? {
                let name = ctx::get::<Project>(conn, own.as_str())?.map(|p| p.name).unwrap_or_default();
                seen.projects.insert(own, (name, Millis::MIN));
            }
        }
        Caller::Outside { row, owners } => {
            let remembered = |found: Project| -> Option<(ProjectId, (String, Millis))> {
                let since = found.settings.memory.remembered_from()?;
                Some((found.id, (found.name, since)))
            };
            match project {
                Some(pid) => {
                    if !sees_project(conn, &row, pid)? {
                        return no_project(pid);
                    }
                    if let Some(found) = outside_sees(conn, &row, pid)? {
                        seen.projects.extend(remembered(found));
                    }
                }
                None => {
                    for found in ctx::list::<Project>(conn, "1", &[])? {
                        if found.state == ProjectState::Archived || !sees_project(conn, &row, &found.id)? {
                            continue;
                        }
                        seen.projects.extend(remembered(found));
                    }
                    if sees_projectless(conn, &row)? {
                        seen.loose = if owners { Loose::All } else { Loose::Work };
                    }
                }
            }
        }
    }
    Ok(seen)
}

/// `seen` as Memory reads it: held to `scope` (a project it leaves out,
/// and the work outside projects if it leaves that out, is never read),
/// and each project to when its memory came on (one whose memory is off
/// read not at all), as the hub holds each hit after. Held before any SQL
/// `LIMIT`, so a busier project never crowds out the ones asked for.
pub(crate) fn remembered(conn: &Connection, mut seen: Visible, scope: &ProjectScope) -> R<Visible> {
    seen.projects.retain(|pid, _| scope.passes(Some(pid)));
    if !scope.passes(None) {
        seen.loose = Loose::None;
    }
    let mut kept = BTreeMap::new();
    for (pid, (name, since)) in std::mem::take(&mut seen.projects) {
        let Some(found) = ctx::get::<Project>(conn, pid.as_str())? else { continue };
        if let Some(from) = found.settings.memory.remembered_from() {
            kept.insert(pid, (name, since.max(from)));
        }
    }
    seen.projects = kept;
    Ok(seen)
}

/// What one read of outward actions is held to besides what the caller
/// sees: its statuses, when each last changed or was recorded, a window it
/// went on in at some time (`TimeRange::overlaps` over when it was
/// recorded and last changed), and how many, newest change first.
#[derive(Debug, Default)]
pub(crate) struct Held<'a> {
    pub statuses: &'a [OutwardActionStatus],
    pub updated_from: Option<Millis>,
    pub created_from: Option<Millis>,
    pub within: Option<TimeRange>,
    pub limit: Option<usize>,
}

/// The SQL that holds a read to what `seen` holds, with its parameters;
/// none when it holds nothing.
fn scope_sql(seen: &Visible) -> Option<(String, Vec<Sql>)> {
    let mut either: Vec<String> = Vec::new();
    let mut params: Vec<Sql> = Vec::new();
    for (pid, (_, since)) in &seen.projects {
        params.push(Sql::Text(pid.to_string()));
        if *since == Millis::MIN {
            either.push("project = ?".into());
        } else {
            either.push("(project = ? AND json_extract(body, '$.created_at') >= ?)".into());
            params.push(Sql::Integer(*since));
        }
    }
    match seen.loose {
        Loose::None => {}
        Loose::All => either.push("project IS NULL".into()),
        Loose::Work => {
            either.push("(project IS NULL AND json_extract(body, '$.recorder') = ?)".into());
            params.push(Sql::Text(OutwardRecorder::Work.as_str().into()));
        }
    }
    (!either.is_empty()).then(|| (format!("({})", either.join(" OR ")), params))
}

/// The condition and parameters of a read held to `seen` and `held`.
fn where_of(seen: &Visible, held: &Held) -> Option<(String, Vec<Sql>)> {
    let (mut cond, mut params) = scope_sql(seen)?;
    if !held.statuses.is_empty() {
        cond.push_str(&format!(" AND status IN ({})", vec!["?"; held.statuses.len()].join(", ")));
        params.extend(held.statuses.iter().map(|s| Sql::Text(s.as_str().into())));
    }
    if let Some(from) = held.updated_from {
        cond.push_str(" AND updated_at >= ?");
        params.push(Sql::Integer(from));
    }
    if let Some(from) = held.created_from {
        cond.push_str(" AND json_extract(body, '$.created_at') >= ?");
        params.push(Sql::Integer(from));
    }
    // As `TimeRange::overlaps` reads a span: its later end at or after
    // `after`, its earlier end before `before`.
    if let Some(within) = &held.within {
        if let Some(after) = within.after {
            cond.push_str(" AND MAX(updated_at, json_extract(body, '$.created_at')) >= ?");
            params.push(Sql::Integer(after));
        }
        if let Some(before) = within.before {
            cond.push_str(" AND MIN(updated_at, json_extract(body, '$.created_at')) < ?");
            params.push(Sql::Integer(before));
        }
    }
    Some((cond, params))
}

/// The actions `seen` holds as `held` holds them, each with its project's
/// name, newest change first.
pub(crate) fn fetch(conn: &Connection, seen: &Visible, held: &Held) -> R<Vec<(OutwardAction, Option<String>)>> {
    let Some((cond, mut params)) = where_of(seen, held) else { return Ok(Vec::new()) };
    let mut sql = format!("SELECT body FROM {} WHERE gone = 0 AND {cond} ORDER BY updated_at DESC, id DESC", crate::schema::table(RowKind::OutwardAction));
    if let Some(limit) = held.limit {
        sql.push_str(" LIMIT ?");
        params.push(Sql::Integer(limit as i64));
    }
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let body: String = row.get(0)?;
        let action: OutwardAction = serde_json::from_str(&body)?;
        let name = action.project.as_ref().and_then(|pid| seen.projects.get(pid)).map(|(name, _)| name.clone());
        out.push((action, name));
    }
    Ok(out)
}

/// How many actions `seen` holds as `held` holds them (its limit aside).
fn count(conn: &Connection, seen: &Visible, held: &Held) -> R<usize> {
    let Some((cond, params)) = where_of(seen, held) else { return Ok(0) };
    Ok(ctx::count(conn, RowKind::OutwardAction, &cond, &params)?.max(0) as usize)
}

/// The newest revision of an action `seen` holds: 0 for none.
pub(crate) fn max_rev_seen(conn: &Connection, seen: &Visible) -> R<u64> {
    let Some((cond, params)) = scope_sql(seen) else { return Ok(0) };
    let sql = format!("SELECT COALESCE(MAX(rev), 0) FROM {} WHERE gone = 0 AND {cond}", crate::schema::table(RowKind::OutwardAction));
    let rev: i64 = conn.prepare_cached(&sql)?.query_row(params_from_iter(params.iter()), |row| row.get(0))?;
    Ok(rev.max(0) as u64)
}

/// One action as a list gives it: its fields, its project's name, no
/// revisions.
pub(crate) fn listed(action: &OutwardAction, project_name: Option<&str>) -> Value {
    let mut one = serde_json::to_value(action).unwrap_or(Value::Null);
    if let Value::Object(map) = &mut one {
        map.remove("rev");
        map.remove("created_rev");
        if let Some(name) = project_name {
            map.insert("project_name".into(), json!(name));
        }
    }
    one
}

/// `outward.list`: held in SQL to what the caller sees and to `status`,
/// newest change first. With no `query`, it reads no more than `limit`
/// and counts the rest; with one, every row it may see is matched.
pub(crate) fn list(conn: &Connection, actor: &Actor, a: &OutwardListArgs) -> R<Value> {
    let seen = visible(conn, actor, a.project.as_ref())?;
    let limit = a.limit.unwrap_or(OUTWARD_LIST_DEFAULT).clamp(1, OUTWARD_LIST_MOST) as usize;
    let statuses: Vec<OutwardActionStatus> = a.status.into_iter().collect();
    let query = a.query.as_deref().map(str::trim).unwrap_or_default();
    if query.is_empty() {
        let page = fetch(conn, &seen, &Held { statuses: &statuses, limit: Some(limit), ..Held::default() })?;
        let total = count(conn, &seen, &Held { statuses: &statuses, ..Held::default() })?;
        let listed: Vec<Value> = page.iter().map(|(action, name)| listed(action, name.as_deref())).collect();
        return Ok(json!({ "actions": listed, "total": total }));
    }
    let found: Vec<(OutwardAction, Option<String>)> = fetch(conn, &seen, &Held { statuses: &statuses, ..Held::default() })?
        .into_iter()
        .filter(|(action, name)| action.matches(query, &name.as_deref().into_iter().collect::<Vec<_>>()))
        .collect();
    let total = found.len();
    let listed: Vec<Value> = found.iter().take(limit).map(|(action, name)| listed(action, name.as_deref())).collect();
    Ok(json!({ "actions": listed, "total": total }))
}

/// The newest revision of any outward action there is, seen or not:
/// whether anything changed at all since a revision.
pub(crate) fn max_rev(conn: &Connection) -> R<u64> {
    let rev: i64 = conn.query_row("SELECT COALESCE(MAX(rev), 0) FROM r_outward_action WHERE gone = 0", [], |row| row.get(0))?;
    Ok(rev.max(0) as u64)
}
