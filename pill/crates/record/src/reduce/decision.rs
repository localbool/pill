//! `decision.record` and `decision.retract` (Wave HM-5): a decision a
//! project's conversation settled, kept apart from its rules; one that
//! takes the place of an active one supersedes it in the same step. Who
//! may touch which is `crate::decision`'s rule; every refusal that could
//! say another project or decision is there says it as if it were not.

use pill_proto::*;
use rusqlite::types::Value as Sql;
use serde_json::json;

use crate::ctx::{self, invalid, no, not_allowed, Ctx, R};
use crate::decision::{caller_of, may_touch, project_for, reaches_owner, Caller};

fn no_decision<T>(id: &DecisionId) -> R<T> {
    no(Rejected::not_found(RowRef::new(RowKind::Decision, id.to_string())))
}

/// The decision `id` as `caller` may see it, else refused as not there.
fn seen(ctx: &Ctx, caller: &Caller, id: &DecisionId) -> R<DecisionRow> {
    match ctx.get::<DecisionRow>(id.as_str())? {
        Some(found) if may_touch(ctx.conn, caller, &found)? => Ok(found),
        _ => no_decision(id),
    }
}

/// The thread a decision was settled in: a project's thread's is its own;
/// a thread outside projects names none (its own conversation is one the
/// project's threads never see, so the decision would be hidden from the
/// project it is for); the member or the hub may name one of the project.
fn thread_of(ctx: &Ctx, caller: &Caller, project: &ProjectId, named: Option<&ThreadId>) -> R<Option<ThreadId>> {
    match caller {
        Caller::Project { row, .. } => return Ok(Some(row.id.clone())),
        Caller::Outside { .. } => return Ok(None),
        Caller::Member => {}
    }
    let Some(thread) = named else { return Ok(None) };
    match ctx.get::<Thread>(thread.as_str())? {
        Some(row) if row.project.as_ref() == Some(project) => Ok(Some(row.id)),
        _ => no(Rejected::not_found(RowRef::new(RowKind::Thread, thread.to_string()))),
    }
}

pub(crate) fn record(ctx: &mut Ctx, a: &DecisionRecord) -> R<Output> {
    let caller = caller_of(ctx.conn, &ctx.actor)?;
    let project = project_for(ctx.conn, &caller, a.project.as_ref())?.id;
    let title = decision_title(&a.title).or_else(invalid)?;
    let statement = decision_statement(&a.statement).or_else(invalid)?;
    let rationale = decision_rationale(a.rationale.as_deref()).or_else(invalid)?;
    let message_id = decision_message_id(a.message_id.as_deref()).or_else(invalid)?;
    let thread = thread_of(ctx, &caller, &project, a.thread.as_ref())?;
    // Where in its thread's history it was settled: the hub says (the piece
    // of the message a capture came from); a project's thread's is its
    // newest piece as the record knows it, whatever it says; one outside
    // projects names no thread, so no place in one.
    let source_seq = match &caller {
        Caller::Member => a.source_seq.filter(|_| thread.is_some()),
        Caller::Project { row, .. } => (row.last_seq > 0).then_some(row.last_seq),
        Caller::Outside { .. } => None,
    };
    // A thread's decision is an agent's, whatever it says; the member's is
    // his own; the hub says whose it captured.
    let decided_by = match (&caller, &ctx.actor) {
        (Caller::Member, Actor::Member { .. }) => DecisionAuthor::Owner,
        (Caller::Member, _) => a.decided_by.unwrap_or_default(),
        _ => DecisionAuthor::Agent,
    };
    // The decision it takes the place of: an active one of the same
    // project, seen by the caller; an owner's only where it speaks for him.
    let mut replaced = match &a.supersedes {
        None => None,
        Some(old) => {
            let found = seen(ctx, &caller, old)?;
            if found.project != project {
                return no_decision(old);
            }
            if found.status != DecisionStatus::Active {
                return invalid(format!("decision {old} is {} already: supersede an active one", found.status.as_str()));
            }
            if !caller.speaks_for_owner() && reaches_owner(ctx.conn, &found)? {
                return not_allowed("an owner's decision (or one in its place) is superseded in a turn of his own message, or by him");
            }
            Some(found)
        }
    };
    let active = Sql::Text(DecisionStatus::Active.as_str().into());
    if replaced.is_none() && ctx.count(RowKind::Decision, "project = ? AND status = ?", &[Sql::Text(project.to_string()), active])? >= DECISIONS_ACTIVE_MOST {
        return invalid(format!("a project keeps at most {DECISIONS_ACTIVE_MOST} active decisions: supersede or retract one first"));
    }
    let retention = super::retention::sources(&a.retention_sources)?;
    let mut decision = DecisionRow {
        retention_sources: retention,
        id: ctx.id(),
        project: project.clone(),
        title,
        statement,
        rationale,
        thread,
        message_id,
        source_seq,
        decided_by,
        status: DecisionStatus::Active,
        supersedes: replaced.as_ref().map(|old| old.id.clone()),
        superseded_by: None,
        at: ctx.now,
        updated_at: ctx.now,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut decision)?;
    ctx.emit(
        EventKind::DecisionRecorded,
        ctx::row_ref(&decision),
        json!({ "decision": decision.id, "project": decision.project, "thread": decision.thread, "decided_by": decision.decided_by, "supersedes": decision.supersedes, "by": ctx.actor }),
    );
    if let Some(old) = replaced.as_mut() {
        old.status = DecisionStatus::Superseded;
        old.superseded_by = Some(decision.id.clone());
        old.updated_at = ctx.now;
        ctx.put(old)?;
        ctx.emit(
            EventKind::DecisionSuperseded,
            ctx::row_ref(&*old),
            json!({ "decision": old.id, "project": old.project, "superseded_by": decision.id, "by": ctx.actor }),
        );
    }
    Ok(Output::Decision { id: decision.id, project, status: DecisionStatus::Active, superseded: replaced.map(|old| old.id) })
}

pub(crate) fn retract(ctx: &mut Ctx, a: &DecisionRetract) -> R<Output> {
    let caller = caller_of(ctx.conn, &ctx.actor)?;
    let mut decision = seen(ctx, &caller, &a.id)?;
    if decision.status != DecisionStatus::Active {
        return invalid(format!("decision {} is {} already", decision.id, decision.status.as_str()));
    }
    if !caller.speaks_for_owner() && reaches_owner(ctx.conn, &decision)? {
        return not_allowed("an owner's decision (or one in its place) is retracted in a turn of his own message, or by him");
    }
    decision.status = DecisionStatus::Retracted;
    decision.updated_at = ctx.now;
    ctx.put(&mut decision)?;
    ctx.emit(EventKind::DecisionRetracted, ctx::row_ref(&decision), json!({ "decision": decision.id, "project": decision.project, "by": ctx.actor }));
    Ok(Output::Decision { id: decision.id, project: decision.project, status: DecisionStatus::Retracted, superseded: None })
}

/// The decisions a thread's edit abandons: the active ones of its
/// project settled in `thread` at or after the edited message's piece
/// (`edited_seq`), from that message or a later turn of the history the
/// edit leaves behind. Told apart by where in the transcript each was
/// settled (`source_seq`), never by comparing the hub's clock with the
/// node's: a decision captured at a turn's end from its opening message
/// survives an edit of a message steered into that turn. A decision with
/// no place recorded (from before it was kept) falls back to when it was
/// written against when the edited message was (`edited_at`). Each is
/// retracted, its curated document with it; none is put back in the place
/// of the one it superseded. How many there were.
pub(crate) fn retract_abandoned(ctx: &mut Ctx, project: &ProjectId, thread: &ThreadId, edited_seq: u64, edited_at: Option<Millis>) -> R<usize> {
    let found: Vec<DecisionRow> =
        ctx.list("project = ? AND status = 'active' AND json_extract(body, '$.thread') = ?", &[Sql::Text(project.to_string()), Sql::Text(thread.to_string())])?;
    let mut count = 0;
    for mut decision in found {
        let abandoned = match decision.source_seq {
            Some(seq) => seq >= edited_seq,
            None => edited_at.is_some_and(|at| decision.at >= at),
        };
        if !abandoned {
            continue;
        }
        count += 1;
        decision.status = DecisionStatus::Retracted;
        decision.updated_at = ctx.now;
        ctx.put(&mut decision)?;
        ctx.emit(
            EventKind::DecisionRetracted,
            ctx::row_ref(&decision),
            json!({ "decision": decision.id, "project": decision.project, "by": ctx.actor, "why": "the message it came from was edited" }),
        );
    }
    Ok(count)
}
