//! What a thread's role lets it do.
//!
//! A role's fields are enforced here, by the hub, and are not left to the
//! agent: a thread claims only what its role picks up, is placed only where
//! its role may be, and raises a channel draft only if its role drafts
//! outward. An outward draft for Inbox (`PartSpec::OutwardDraft`) any thread
//! may raise but one that only reads. A project hands a gate to a role only
//! if the role may decide it.
//!
//! How the lists read. An empty `picks_up` and an empty list of places mean
//! the role does not say, and anything in its scope will do. An empty
//! `may_decide` and an empty list of connections mean none. A thread with no
//! role has a role with nothing in it: it decides nothing alone, uses no
//! connection and drafts nothing outward on a channel. What a role may do is
//! a member's alone to set.

use pill_proto::*;

use crate::ctx::{no, Ctx, R};
use crate::derive;
use rusqlite::types::Value as Sql;

pub(crate) fn role_of(ctx: &Ctx, thread: &Thread) -> R<Option<Role>> {
    match &thread.role {
        Some(role) => ctx.get::<Role>(role.as_str()),
        None => Ok(None),
    }
}

/// Whether a thread is its project's Hive.
pub(crate) fn hive(ctx: &Ctx, project: &Project, thread: &Thread) -> R<bool> {
    if thread.project.as_ref() != Some(&project.id) {
        return Ok(false);
    }
    let role = role_of(ctx, thread)?;
    Ok(derive::is_hive(project, thread, role.as_ref()))
}

/// The role a project starts with, of either kind.
pub(crate) fn project_role(ctx: &Ctx, project: &ProjectId, kind: ProjectRole) -> R<Option<Role>> {
    // Only the project's own roles, found through the index on their
    // scope: a workspace holds two for every project.
    let of_project = format!("{} = ?", crate::schema::SCOPE_PROJECT);
    let roles = ctx.list::<Role>(&of_project, &[Sql::Text(project.to_string())])?;
    Ok(roles.into_iter().find(|role| {
        role.project_role == Some(kind)
            && matches!(&role.scope, Scope::Project { project: of } if of == project)
    }))
}

fn called(role: Option<&Role>) -> String {
    match role {
        Some(role) => format!("the role `{}`", role.name),
        None => "a thread with no role".to_owned(),
    }
}

fn refuse<T>(role: Option<&Role>, reason: String) -> R<T> {
    no(Rejected::RoleMayNot {
        role: role.map(|role| role.id.clone()),
        reason,
    })
}

/// Whether an outcome is one of `within`, or a part of one.
fn under(ctx: &Ctx, outcome: Option<&OutcomeId>, within: &[OutcomeId]) -> R<bool> {
    let mut next = outcome.cloned();
    let mut steps = 0;
    while let Some(id) = next {
        if within.contains(&id) {
            return Ok(true);
        }
        next = ctx
            .get::<Outcome>(id.as_str())?
            .and_then(|outcome| outcome.parent);
        steps += 1;
        if steps > 64 {
            break;
        }
    }
    Ok(false)
}

/// A thread claims an item when the item is held for its role or for no
/// role, and is within its role's `picks_up`: in the role's scope, under an
/// outcome the role works in, and closing on what the role takes. An empty
/// list means the role does not say. Gates do not decide who may claim an
/// item; they decide what stops for a decision.
pub(crate) fn pick_up(ctx: &Ctx, thread: &Thread, item: &Item) -> R<()> {
    let role = role_of(ctx, thread)?;
    if let Holder::Agent { role: Some(wanted) } = &item.holder {
        if thread.role.as_ref() != Some(wanted) {
            let name = ctx
                .get::<Role>(wanted.as_str())?
                .map_or_else(|| wanted.to_string(), |role| role.name);
            return refuse(
                role.as_ref(),
                format!(
                    "the item is for the role `{name}`; {} may not claim it",
                    called(role.as_ref())
                ),
            );
        }
    }
    // A thread whose work is in a project (`Reaching::own`: a project's
    // thread, or a project-less helper started under one) picks up only
    // items whose work is that project's (`item_work_project`: the item's
    // project, or for an item in no project the project of the thread that
    // owes it), or one it owes itself, whatever its role's scope, and with
    // no role too. Only Home and a Home thread's helper are outside
    // projects here, as `item::own_project` reads them for changing.
    let own = crate::reduce::reach::reaching(ctx, thread)?.own.project;
    let theirs = crate::reduce::item::item_work_project(ctx, item)?;
    if own.is_some() && own != theirs && item.thread.as_ref() != Some(&thread.id) {
        return refuse(role.as_ref(), format!("{} works in its own project only", called(role.as_ref())));
    }
    let Some(role) = role else {
        return Ok(());
    };
    if let Scope::Project { project } = &role.scope {
        if theirs.as_ref() != Some(project) {
            return refuse(
                Some(&role),
                format!("{} works in its own project only", called(Some(&role))),
            );
        }
    }
    let picks_up = &role.picks_up;
    let kind = item.closes_on.kind();
    if !picks_up.closes_on.is_empty() && !picks_up.closes_on.contains(&kind) {
        return refuse(
            Some(&role),
            format!(
                "{} does not pick up items that close on `{}`",
                called(Some(&role)),
                kind.as_str()
            ),
        );
    }
    if !picks_up.outcomes.is_empty() && !under(ctx, item.outcome.as_ref(), &picks_up.outcomes)? {
        return refuse(
            Some(&role),
            format!(
                "{} does not work in this item's outcome",
                called(Some(&role))
            ),
        );
    }
    Ok(())
}

/// What `other` may do that `own` may not, if anything: it picks up more,
/// decides more, uses more, or drafts outward where `own` does not; it is
/// the project's Hive role where `own` is not; or it writes where `own`
/// only reads. A thread with no role has a role with nothing in it.
fn more_than(ctx: &Ctx, own: Option<&Role>, other: Option<&Role>) -> R<Option<&'static str>> {
    if let (Some(own), Some(other)) = (own, other) {
        if own.id == other.id {
            return Ok(None);
        }
    }
    // The project's Hive role is the Hive's alone to start a thread in: a
    // worker that could would hand its helper the project's coordination.
    let is_hive = |role: Option<&Role>| role.is_some_and(|role| role.project_role == Some(ProjectRole::Hive));
    if is_hive(other) && !is_hive(own) {
        return Ok(Some("is the project's Hive"));
    }
    // A thread whose role only reads starts none that writes.
    if own.is_some_and(|role| role.reads_only) && !other.is_some_and(|role| role.reads_only) {
        return Ok(Some("writes where its starter only reads"));
    }
    let nothing = PicksUp::default();
    let nowhere = MayUse::default();
    let picks = |role: Option<&Role>| role.map_or(nothing.clone(), |role| role.picks_up.clone());
    let uses = |role: Option<&Role>| role.map_or(nowhere.clone(), |role| role.may_use.clone());
    let (own_picks, other_picks) = (picks(own), picks(other));
    // A project's role picks up in its project only.
    if let Some(Scope::Project { project }) = own.map(|role| &role.scope) {
        let same = other.is_some_and(
            |role| matches!(&role.scope, Scope::Project { project: of } if of == project),
        );
        if !same {
            return Ok(Some("picks up more"));
        }
    }
    if !own_picks.outcomes.is_empty() {
        if other_picks.outcomes.is_empty() {
            return Ok(Some("picks up more"));
        }
        for outcome in &other_picks.outcomes {
            if !under(ctx, Some(outcome), &own_picks.outcomes)? {
                return Ok(Some("picks up more"));
            }
        }
    }
    if !own_picks.closes_on.is_empty()
        && (other_picks.closes_on.is_empty()
            || other_picks
                .closes_on
                .iter()
                .any(|kind| !own_picks.closes_on.contains(kind)))
    {
        return Ok(Some("picks up more"));
    }
    let decides = |role: Option<&Role>| role.map_or(Vec::new(), |role| role.may_decide.clone());
    let own_decides = decides(own);
    if decides(other)
        .iter()
        .any(|gate| !own_decides.contains(gate))
    {
        return Ok(Some("decides more"));
    }
    let (own_uses, other_uses) = (uses(own), uses(other));
    if other_uses
        .connections
        .iter()
        .any(|connection| !own_uses.connections.contains(connection))
    {
        return Ok(Some("uses more"));
    }
    if !own_uses.places.is_empty()
        && (other_uses.places.is_empty()
            || other_uses
                .places
                .iter()
                .any(|place| !own_uses.places.contains(place)))
    {
        return Ok(Some("uses more"));
    }
    if other.is_some_and(|role| role.drafts_outward) && !own.is_some_and(|role| role.drafts_outward)
    {
        return Ok(Some("drafts outward"));
    }
    // A role that does not say, and a thread with no role, ask first as the
    // workspace says (System, Approvals).
    let workspace = ctx.get::<Workspace>(WORKSPACE_KEY)?.map(|w| w.asks_first).unwrap_or_default();
    let asks = |role: Option<&Role>| role.and_then(|role| role.asks_first).unwrap_or(workspace);
    if asks(other).level() < asks(own).level() {
        return Ok(Some("asks first before less"));
    }
    Ok(None)
}

/// A thread starts another thread only in its own role or in a role that
/// may do no more than its own. A project's Hive starts a thread of its
/// project in any role, unless it only reads. `by` is the thread that
/// starts it.
pub(crate) fn start(
    ctx: &Ctx,
    by: &Thread,
    role: Option<&RoleId>,
    project: Option<&ProjectId>,
) -> R<()> {
    // A thread that only reads (`ask::reads_only`), its project's Hive
    // included, starts only threads that only read: it never has one edit
    // for it.
    let other: Option<Role> = match role {
        Some(role) => ctx.get(role.as_str())?,
        None => None,
    };
    if !other.as_ref().is_some_and(|role| role.reads_only) && crate::reduce::ask::reads_only(ctx, &by.id)? {
        let own = role_of(ctx, by)?;
        return refuse(
            own.as_ref(),
            format!(
                "{} only reads, so it starts threads only in a role that only reads; {} writes",
                called(own.as_ref()),
                called(other.as_ref())
            ),
        );
    }
    if let (Some(project), true) = (project, project == by.project.as_ref()) {
        let hive = match ctx.get::<Project>(project.as_str())? {
            Some(row) => hive(ctx, &row, by)?,
            None => false,
        };
        if hive {
            return Ok(());
        }
    }
    let own = role_of(ctx, by)?;
    match more_than(ctx, own.as_ref(), other.as_ref())? {
        None => Ok(()),
        Some(what) => refuse(
            own.as_ref(),
            format!(
                "{} may start a thread only in a role that may do no more than its own; {} {what}",
                called(own.as_ref()),
                called(other.as_ref())
            ),
        ),
    }
}

/// The places a thread's role confines it to. `None` when the role names
/// none: then the places its project offers decide.
pub(crate) fn confined_to(role: Option<&Role>) -> Option<&[PlaceId]> {
    role.map(|role| role.may_use.places.as_slice())
        .filter(|places| !places.is_empty())
}

/// A thread is placed only where its role may be, whoever places it, and
/// never on the hub.
pub(crate) fn place(ctx: &Ctx, role: Option<&RoleId>, place: &PlaceId) -> R<()> {
    if let Some(row) = ctx.get::<Place>(place.as_str())? {
        if !row.kind.takes_threads() {
            return crate::ctx::invalid(format!(
                "{} {}",
                row.name,
                row.kind.takes_no_threads()
            ));
        }
    }
    let role: Option<Role> = match role {
        Some(role) => ctx.get(role.as_str())?,
        None => None,
    };
    match confined_to(role.as_ref()) {
        Some(places) if !places.contains(place) => {
            let name = ctx
                .get::<Place>(place.as_str())?
                .map_or_else(|| place.to_string(), |place| place.name);
            refuse(
                role.as_ref(),
                format!("{} may not use {name}", called(role.as_ref())),
            )
        }
        _ => Ok(()),
    }
}

/// A project hands a gate to a role only if the role may decide it.
pub(crate) fn decide(role: &Role, gate: &str) -> R<()> {
    if role.may_decide.iter().any(|may| may == gate) {
        return Ok(());
    }
    refuse(
        Some(role),
        format!("{} may not decide `{gate}`", called(Some(role))),
    )
}

/// A thread raises a draft that goes out on a channel (`PartSpec::Draft`),
/// or sends on one, only if its role drafts outward. The owner's assistant
/// thread has no role and acts for him, so its sends on a channel are never
/// held to this (`channel::outward`); a draft it raises is. An outward draft
/// for Inbox is [`draft_for_inbox`]'s.
pub(crate) fn draft_outward(ctx: &Ctx, thread: &ThreadId) -> R<()> {
    let thread: Thread = ctx.need(thread.as_str())?;
    let role = role_of(ctx, &thread)?;
    if role.as_ref().is_some_and(|role| role.drafts_outward) {
        return Ok(());
    }
    refuse(
        role.as_ref(),
        format!(
            "{} does not write text that goes outside",
            called(role.as_ref())
        ),
    )
}

/// A thread raises an outward draft (`PartSpec::OutwardDraft`: an email, an
/// invite or a message the member approves in Inbox) in any role, or in
/// none, unless it only reads (`ask::reads_only`: its role does, or it helps
/// a thread that does). Its role need not draft outward: the draft is the
/// member's alone to approve (never the owner's assistant's for him) and
/// sends nothing by itself. Only the thread the ask is for sends an approved
/// email or invite, once, held to its access to the integration: so a draft
/// raised for another thread is held to this for both. A contact's
/// conversation raises no ask at all, which `ask::raise_as` holds.
///
/// A refusal for a thread whose work the caller does not see
/// (`ask::caller_sees`: a helper of its own in a sealed project) names
/// neither its role nor why it only reads.
pub(crate) fn draft_for_inbox(ctx: &Ctx, thread: &ThreadId) -> R<()> {
    if !crate::reduce::ask::reads_only(ctx, thread)? {
        return Ok(());
    }
    let thread: Thread = ctx.need(thread.as_str())?;
    if !crate::reduce::ask::caller_sees(ctx, &thread)? {
        return refuse(None, "the thread this ask is for only reads, so it raises and sends no outward draft".to_owned());
    }
    let role = role_of(ctx, &thread)?;
    let why = if role.as_ref().is_some_and(|role| role.reads_only) {
        format!("{} only reads", called(role.as_ref()))
    } else {
        format!("{} helps one that only reads", thread.id)
    };
    refuse(role.as_ref(), format!("{why}, so it raises and sends no outward draft"))
}
