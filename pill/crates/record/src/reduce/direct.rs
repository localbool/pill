//! A member's direct instruction, and how far it is carried.
//!
//! When the member directly tells a thread to do something, its turn acts
//! with his authority: a setting he could apply himself is applied at once,
//! never asked of him again ([`effective_direct_auth`]). That authority is
//! the turn's, from the message it took: his own, or a same-request
//! continuation of one ([`DirectAuth`] on the message). It is carried to
//! the thread's own job's end, to its helpers and children and back up, to
//! a peer's answer to what it asked, and to his answer to its ask. A
//! routine, a timer, a watch, a contact's conversation or an unsolicited
//! peer never carries it, and a turn one of them starts has none.
//!
//! It acts only while the thread's approvals ask nothing first
//! ([`asks_first`]): where the member said to be asked, he is. From a thread
//! in an Isolated VM or a cloud sandbox, `containment` says what of it still
//! applies.

use pill_proto::command::JobStart;
use pill_proto::*;
use rusqlite::types::Value as Sql;

use crate::ctx::{Ctx, R};

/// Whether `row` may carry a member's direct instruction at all: never a
/// contact's conversation, nor a thread a routine opened, began or holds,
/// nor a turn a routine's run started or steered.
pub(crate) fn may_carry(row: &Thread) -> bool {
    !row.contact_conversation()
        && !matches!(row.origin, ThreadOrigin::Routine { .. })
        && row.from_routine_turn.is_none()
        && row.routine_hold.is_none()
        && row.turn_routine.is_none()
}

/// The member's word as `row`'s turn carries it: what the turn took
/// ([`Thread::directed_by`]), stamped from his own message
/// (`of_message`, through `head_turn`) or a same-request continuation of
/// one. The sole source: a turn the row says nothing of carries nothing,
/// whoever's it is (a row written before it was kept fails closed).
fn carried(row: &Thread) -> Option<DirectAuth> {
    row.directed_by.clone()
}

/// Whether the member `auth` names is still one, with access.
fn live_member(ctx: &Ctx, auth: &DirectAuth) -> R<bool> {
    Ok(ctx.get::<Member>(auth.member.as_str())?.is_some_and(|m| !m.revoked))
}

/// How much `row` asks before it acts: its role's own setting, else the
/// workspace's (System, Approvals). The same as its harness is told
/// (`hub::runner::context::asks_first_of`).
pub(crate) fn asks_first(ctx: &Ctx, row: &Thread) -> R<AsksFirst> {
    let role = match &row.role {
        Some(role) => ctx.get::<Role>(role.as_str())?,
        None => None,
    };
    role_asks_first(ctx, role.as_ref())
}

/// How much a role's threads ask before they act (none: a thread with no
/// role): its own setting, else the workspace's.
pub(crate) fn role_asks_first(ctx: &Ctx, role: Option<&Role>) -> R<AsksFirst> {
    match role.and_then(|role| role.asks_first) {
        Some(own) => Ok(own),
        None => Ok(ctx.get::<Workspace>(WORKSPACE_KEY)?.map(|w| w.asks_first).unwrap_or_default()),
    }
}

/// The member's direct instruction `row`'s running turn acts on: Some only
/// while a turn runs, on a thread that may carry one ([`may_carry`]), taken
/// from the member's own message or a same-request continuation of one,
/// within [`LINEAGE_DEPTH_MOST`], for a member who still has access, and
/// only while the thread's approvals ask nothing first ([`asks_first`]):
/// under any other, what he told it to do is asked of him.
pub(crate) fn effective_direct_auth(ctx: &Ctx, row: &Thread) -> R<Option<DirectAuth>> {
    match told(ctx, row)? {
        Some(auth) if asks_first(ctx, row)? == AsksFirst::Nothing => Ok(Some(auth)),
        _ => Ok(None),
    }
}

/// The member's direct instruction `row`'s running turn was given, whatever
/// its approvals: what tells a change he asked for from one no one did. It
/// lets nothing be applied ([`effective_direct_auth`] does).
pub(crate) fn told(ctx: &Ctx, row: &Thread) -> R<Option<DirectAuth>> {
    if row.state != ThreadState::Running || row.turn.is_none() || !may_carry(row) {
        return Ok(None);
    }
    let Some(auth) = carried(row) else { return Ok(None) };
    if auth.depth > LINEAGE_DEPTH_MOST || !live_member(ctx, &auth)? || reads_only(ctx, row)? {
        return Ok(None);
    }
    Ok(Some(auth))
}

/// Whether `row`'s role only reads, or it helps one that does
/// (`ask::reads_only`): such a thread never acts on the member's word, as
/// every other write gate keeps it out.
fn reads_only(ctx: &Ctx, row: &Thread) -> R<bool> {
    super::ask::reads_only(ctx, &row.id)
}

/// What a message `by` sends to `row` carries of its own: the member's word,
/// on a thread that may carry one. Nothing for anyone else's.
pub(crate) fn of_message(row: &Thread, by: &Actor) -> Option<DirectAuth> {
    match by {
        Actor::Member { member } if !row.contact_conversation() && !matches!(row.origin, ThreadOrigin::Routine { .. }) => Some(DirectAuth::of(member.clone(), &row.id)),
        _ => None,
    }
}

/// Whether `a` and `b` sit on the same side of every sealed wall: each
/// sees the other.
fn same_side(ctx: &Ctx, a: &Thread, b: &Thread) -> R<bool> {
    let ra = super::reach::reaching(ctx, a)?;
    let rb = super::reach::reaching(ctx, b)?;
    Ok(sees_thread(&ra, &rb) && sees_thread(&rb, &ra))
}

/// What a job a yes started (`approved`) tells back with its end to
/// `asker`, the thread that asked for it: the member's word only when the
/// member himself said that yes (as `hub::tell_ask_thread` carries it with
/// his answer), never the Hive's yes, nor the owner's assistant's for him
/// (`ask::ASSISTANT_THROUGH`), nor whatever word the turn of whoever starts
/// it carries. Only for the part that asked for this very job, answered
/// with an approving yes, and an asker that may carry one. Never a command
/// on another machine (`job.node`): the member's yes runs that one command
/// alone, and the next is asked of him again (or runs on a standing
/// approval he made), never on a word the yes would carry on.
pub(crate) fn of_approved_job(ctx: &Ctx, approved: &AskId, job: &JobStart, asker: &ThreadId) -> R<Option<DirectAuth>> {
    if job.node.is_some() {
        return Ok(None);
    }
    let Some(ask) = ctx.get::<Ask>(approved.as_str())? else { return Ok(None) };
    if ask.thread.as_ref() != Some(asker) {
        return Ok(None);
    }
    let Some(member) = said_himself(&ask, job) else { return Ok(None) };
    let Some(row) = ctx.get::<Thread>(asker.as_str())? else { return Ok(None) };
    if !may_carry(&row) {
        return Ok(None);
    }
    Ok(of_message(&row, &Actor::Member { member }))
}

/// The member who said yes himself to the part of `ask` that asks for this
/// very job: never the Hive, nor the owner's assistant for him.
pub(crate) fn said_himself(ask: &Ask, job: &JobStart) -> Option<MemberId> {
    let given = ask.parts.iter().find_map(|part| match (&part.spec, &part.answer) {
        (PartSpec::Change { of: Some(ChangeOf::Setting { command }), .. }, Some(given)) if matches!(&**command, Command::JobStart(kept) if kept == job) => Some(given),
        _ => None,
    })?;
    let his_own = matches!(given.value, AnswerValue::Yes | AnswerValue::Always { .. }) && given.hive.is_none() && given.through != super::ask::ASSISTANT_THROUGH;
    given.by.clone().filter(|_| his_own)
}

/// What `parent`'s running turn passes down to `child` (a helper it starts,
/// a child it makes or steers): its direct instruction one deeper, to a
/// child that may carry it on the same side of every wall, and kept off the
/// bare machine at least as strictly ([`as_kept`]).
pub(crate) fn down(ctx: &Ctx, parent: &Thread, child: &Thread) -> R<Option<DirectAuth>> {
    let Some(auth) = effective_direct_auth(ctx, parent)? else { return Ok(None) };
    if child.contact_conversation() || matches!(child.origin, ThreadOrigin::Routine { .. }) || !same_side(ctx, parent, child)? || !as_kept(ctx, parent, child)? {
        return Ok(None);
    }
    Ok(auth.down(&parent.id))
}

/// [`down`], for a helper whose row is made but not kept yet: `parent`'s
/// turn's direct instruction, one deeper, to one kept at least as strictly
/// ([`as_kept`]). The rest of the helper's own row is weighed when it takes
/// the message ([`effective_direct_auth`]).
pub(crate) fn down_unmade(ctx: &Ctx, parent: &Thread, helper: &Thread) -> R<Option<DirectAuth>> {
    match effective_direct_auth(ctx, parent)? {
        Some(auth) if as_kept(ctx, parent, helper)? => Ok(auth.down(&parent.id)),
        _ => Ok(None),
    }
}

/// Whether `child` is kept off the bare machine at least as strictly as
/// `parent` (an Isolated VM over a cloud sandbox over the machine itself):
/// else what the word may not do from `parent`, it would from `child`. The
/// child by where its next turn runs, which takes the word: not the sandbox
/// it still lives in once it is set to run elsewhere.
fn as_kept(ctx: &Ctx, parent: &Thread, child: &Thread) -> R<bool> {
    let parent = super::containment::kept(ctx, parent)?;
    Ok(parent.is_none() || super::containment::placed(ctx, child)? >= parent)
}

/// What holds back the member's word on a thread: what its approvals ask
/// first, and how it is kept off the bare machine.
#[derive(Clone, Copy)]
pub(crate) struct Held {
    asks_first: AsksFirst,
    kept: Option<super::containment::Kept>,
}

/// How `row` holds the member's word now, before it is moved or set to run
/// elsewhere ([`moved`]).
pub(crate) fn held(ctx: &Ctx, row: &Thread) -> R<Held> {
    Ok(Held { asks_first: asks_first(ctx, row)?, kept: super::containment::kept(ctx, row)? })
}

/// `row` as it is where it was moved to, or set to run (its target, its pin,
/// a handoff, a task's place), before it is kept: a word its turn took while
/// its approvals asked first, or while it was kept off the bare machine more
/// strictly than it will be there, is let go, so no move makes that word do
/// more than it did. The rest of the turn running now is no longer his
/// either ([`Thread::let_go_turn`]). He says it again in the thread where it
/// is now. Let go wherever it would come back from too: what is queued, a
/// cut turn's carry-on, the threads under it, the jobs that would wake any
/// of them and the questions they asked (of it, too). Whether it let go.
pub(crate) fn moved(ctx: &mut Ctx, was: Held, row: &mut Thread) -> R<bool> {
    let lets_more = was.asks_first != AsksFirst::Nothing && asks_first(ctx, row)? == AsksFirst::Nothing;
    // By where its next turn runs, not the sandbox this one still lives in.
    if !lets_more && super::containment::placed(ctx, row)? >= was.kept {
        return Ok(false);
    }
    let id = row.id.clone();
    let mut under = super::reach::threads_under(ctx, &id)?;
    under.remove(&id);
    // One he said to a thread under it himself is that thread's own.
    let through = |auth: &DirectAuth| auth.root_thread.as_ref().is_none_or(|root| !under.contains(root));
    row.directed_by = None;
    // One that waits keeps its id as it starts.
    if matches!(row.state, ThreadState::Running | ThreadState::Queued) {
        row.let_go_turn = row.turn.clone();
    }
    row.helper_answers_pending_directed.clear();
    for message in &mut row.queued {
        // His own messages waiting say it anew.
        if !matches!(message.by, Actor::Member { .. }) {
            message.directed_by = None;
        }
    }
    if let Some(cut) = &mut row.cut_for {
        cut.directed_by = None;
        // Nor is what goes on from it his: the hub's.
        if matches!(cut.by, Actor::Member { .. }) {
            cut.by = Actor::Hub;
        }
    }
    // Whether what would come back to `thread` is let go: any of its own.
    let goes = |thread: &ThreadId, auth: &DirectAuth| *thread == id || (under.contains(thread) && through(auth));
    let let_go_questions = |asked: &mut Vec<PeerQuestion>| {
        let mut changed = false;
        for question in asked {
            if question.asker_directed_by.as_ref().is_some_and(|auth| goes(&question.from, auth)) {
                question.asker_directed_by = None;
                changed = true;
            }
        }
        changed
    };
    let_go_questions(&mut row.peer_questions);
    for mut other in ctx.list::<Thread>("state != 'archived'", &[])? {
        if other.id == id {
            continue;
        }
        let mut changed = let_go_questions(&mut other.peer_questions);
        if under.contains(&other.id) {
            if other.directed_by.as_ref().is_some_and(through) {
                other.directed_by = None;
                changed = true;
            }
            for message in other.queued.iter_mut().filter(|m| m.directed_by.as_ref().is_some_and(through)) {
                message.directed_by = None;
                changed = true;
            }
            let pending = other.helper_answers_pending_directed.len();
            other.helper_answers_pending_directed.retain(|answer| !through(&answer.directed_by));
            changed |= other.helper_answers_pending_directed.len() != pending;
            if let Some(cut) = other.cut_for.as_mut().filter(|cut| cut.directed_by.as_ref().is_some_and(through)) {
                cut.directed_by = None;
                changed = true;
            }
        }
        if changed {
            ctx.put(&mut other)?;
        }
    }
    // A job may run in one thread and wake another (`notify_thread`).
    for mut job in ctx.list::<Job>(&format!("({}) = 1", crate::schema::JOB_ACTIVE), &[])? {
        if job.directed_by.as_ref().is_some_and(|auth| goes(&job.thread, auth) || job.notify_thread.as_ref().is_some_and(|wakes| goes(wakes, auth))) {
            job.directed_by = None;
            ctx.put(&mut job)?;
        }
    }
    Ok(true)
}

/// Whether the turn `row` runs or waits with let go of the member's word
/// ([`Thread::let_go_turn`]) and he has not said it again since: his own
/// word on a turn that let go came after ([`moved`] cleared what it had), by
/// his steer, his yes or a message of his it took. One passed down to it by
/// a parent, a level deeper, is not his own.
pub(crate) fn let_go(row: &Thread) -> bool {
    row.let_go_turn.is_some() && row.let_go_turn == row.turn && !own_word(row)
}

/// Whether what `row`'s turn carries is the member's own word to it.
fn own_word(row: &Thread) -> bool {
    row.directed_by.as_ref().is_some_and(|auth| auth.depth == 0)
}

/// Whether the turn that took the message the hub puts back on `row` now
/// (`failed` and `front` on `hub.steer_folded`) had let go of his word: the
/// one running, or the last one where it has ended already.
pub(crate) fn put_back_let_go(row: &Thread) -> bool {
    if row.state == ThreadState::Running {
        return let_go(row);
    }
    row.let_go_turn.is_some() && row.let_go_turn.as_ref() == row.last_turn.as_ref().map(|over| &over.turn)
}

/// Whether `message`, a member's, was put back from a turn that had let go
/// of his word ([`put_back_let_go`]): put back so, it carries none, as any
/// other of his on a thread that may carry one does. The turn that takes it
/// is the hub's, as a cut turn's that let go is.
pub(crate) fn taken_let_go(row: &Thread, message: &QueuedMessage) -> bool {
    message.id.starts_with(super::run::FAILED) && message.directed_by.is_none() && message.from_routine.is_none() && of_message(row, &message.by).is_some()
}

/// A turn of `row` starting with the message at the head of its queue: one
/// of the member's that is not his to act on ([`taken_let_go`], or a cut
/// turn's that waited as the thread was moved) is a turn that let go, so
/// the message put back from it too is none of his; one that brings his own
/// word says it anew, though the thread was moved while the turn waited.
pub(crate) fn starts_with_head(row: &mut Thread) {
    if !row.queued.first().is_some_and(|m| matches!(m.by, Actor::Member { .. })) {
        return;
    }
    if !matches!(row.turn_by, Some(Actor::Member { .. })) {
        row.let_go_turn = row.turn.clone();
    } else if own_word(row) && row.let_go_turn == row.turn {
        row.let_go_turn = None;
    }
}

/// How each thread in `role` holds the member's word, and where its next
/// turn runs, before the role's target is changed ([`role_moved`]).
pub(crate) fn held_in_role(ctx: &Ctx, role: &RoleId) -> R<Vec<(ThreadId, Held, Option<super::containment::Kept>)>> {
    ctx.list::<Thread>("role = ? AND state != 'archived'", &[Sql::Text(role.to_string())])?
        .iter()
        .map(|row| Ok((row.id.clone(), held(ctx, row)?, super::containment::placed(ctx, row)?)))
        .collect()
}

/// The role's target changed: each of its threads that now runs elsewhere
/// lets go of the member's word as one set to run there is ([`moved`]). One
/// with a target of its own, or that stays in the sandbox it lives in, runs
/// where it did.
pub(crate) fn role_moved(ctx: &mut Ctx, was: Vec<(ThreadId, Held, Option<super::containment::Kept>)>) -> R<()> {
    for (thread, held, placed) in was {
        // As it is now: one let go of before may have changed it.
        let mut row: Thread = ctx.need(thread.as_str())?;
        if super::containment::placed(ctx, &row)? != placed && moved(ctx, held, &mut row)? {
            ctx.put(&mut row)?;
        }
    }
    Ok(())
}

/// What a `helper` settling or stuck passes back up to `parent`: `auth`,
/// the instruction the helper's turn carried (its ended turn's, handed on
/// by `end_turn`, or its running turn's, [`effective_direct_auth`]; never
/// what an idle row still says), one shallower, to a parent that may carry
/// it on the same side of every wall; none from one whose approvals ask
/// first, as its running turn's is none. A helper's own word (depth 0, the
/// member messaged it himself) never goes up to a parent he never told.
pub(crate) fn up(ctx: &Ctx, helper: &Thread, auth: Option<&DirectAuth>, parent: &Thread) -> R<Option<DirectAuth>> {
    let Some(auth) = auth else { return Ok(None) };
    if !may_carry(helper) || auth.depth > LINEAGE_DEPTH_MOST || !live_member(ctx, auth)? || reads_only(ctx, helper)? || asks_first(ctx, helper)? != AsksFirst::Nothing {
        return Ok(None);
    }
    if !may_carry(parent) || !same_side(ctx, helper, parent)? {
        return Ok(None);
    }
    Ok(auth.up())
}

/// What `row`'s running turn carries into a question it asks a peer, to be
/// given back to it alone with the answer.
pub(crate) fn of_asker(ctx: &Ctx, row: &Thread) -> R<Option<DirectAuth>> {
    effective_direct_auth(ctx, row)
}

/// Back to `asker` with a peer's answer: what it carried when it asked,
/// while it may still carry one.
pub(crate) fn back_to_asker(ctx: &Ctx, asker: &Thread, auth: Option<&DirectAuth>) -> R<Option<DirectAuth>> {
    let Some(auth) = auth else { return Ok(None) };
    if asker.contact_conversation() || matches!(asker.origin, ThreadOrigin::Routine { .. }) || !live_member(ctx, auth)? {
        return Ok(None);
    }
    Ok(Some(auth.clone()))
}

/// The instruction several messages joined into one carry: theirs only
/// when every one carries the same member's; else none (fail closed).
pub(crate) fn joined<'a>(mut each: impl Iterator<Item = Option<&'a DirectAuth>>) -> Option<DirectAuth> {
    let first = each.next()??.clone();
    let mut depth = first.depth;
    for next in each {
        let next = next?;
        if next.member != first.member {
            return None;
        }
        depth = depth.max(next.depth);
    }
    Some(DirectAuth { depth, ..first })
}

/// [`effective_direct_auth`] of the thread acting now, if a thread is, for
/// a pinned page of `project`'s wiki (none: a contact's). None from an
/// Isolated VM, whose every such change is the member's to say; and from a
/// cloud sandbox, none but for its own project's.
pub(crate) fn of_caller(ctx: &Ctx, project: Option<&ProjectId>) -> R<Option<DirectAuth>> {
    let Actor::Thread { thread } = &ctx.actor else { return Ok(None) };
    let Some(row) = ctx.get::<Thread>(thread.as_str())? else { return Ok(None) };
    match super::containment::kept(ctx, &row)? {
        Some(super::containment::Kept::Vm) => Ok(None),
        Some(super::containment::Kept::Sandbox) if project.is_none() || row.project.as_ref() != project => Ok(None),
        _ => effective_direct_auth(ctx, &row),
    }
}

/// [`of_caller`], where the thread acting now may act in `project` on it:
/// one it sees, and from sealed work (or a straddler) only its own,
/// wholly inside it. None for a project-less (workspace) change from
/// sealed work. From an Isolated VM too, only its own project's.
pub(crate) fn of_caller_in(ctx: &Ctx, project: Option<&ProjectId>) -> R<Option<DirectAuth>> {
    let Actor::Thread { thread } = &ctx.actor else { return Ok(None) };
    let Some(row) = ctx.get::<Thread>(thread.as_str())? else { return Ok(None) };
    let Some(auth) = effective_direct_auth(ctx, &row)? else { return Ok(None) };
    let mine = super::reach::reaching(ctx, &row)?;
    let sealed = mine.sealed() || super::setting::straddles(&mine);
    let in_vm = super::containment::kept(ctx, &row)? == Some(super::containment::Kept::Vm);
    let ok = match project {
        _ if in_vm && (project.is_none() || row.project.as_ref() != project) => false,
        Some(project) if sealed => row.project.as_ref() == Some(project) && !super::setting::straddles(&mine),
        Some(project) => super::setting::caller_sees_project(ctx, project)?,
        None => !sealed && sees_thread(&mine, &super::reach::of_work(ctx, None)?),
    };
    Ok(ok.then_some(auth))
}

/// Runs `f` as the member whose direct word the calling thread's turn
/// acts on (`auth`), with a `setting.changed` line saying which thread,
/// who asked, where and how far down the word was carried. For what only a
/// member may do (`name`), once every check as the thread has passed.
pub(crate) fn as_member(ctx: &mut Ctx, auth: DirectAuth, name: &str, f: impl FnOnce(&mut Ctx) -> R<Output>) -> R<Output> {
    let Actor::Thread { thread } = ctx.actor.clone() else { return f(ctx) };
    let row: Thread = ctx.need(thread.as_str())?;
    let by = std::mem::replace(&mut ctx.actor, Actor::Member { member: auth.member.clone() });
    let directed = ctx.directed.replace((thread.clone(), auth.clone()));
    let out = f(ctx);
    ctx.actor = by;
    ctx.directed = directed;
    if out.is_ok() {
        ctx.emit(
            EventKind::SettingChanged,
            crate::ctx::row_ref(&row),
            serde_json::json!({ "command": name, "by": Actor::Thread { thread: thread.clone() }, "role": row.role, "asked_by": auth.member, "thread": thread, "ask": null, "directed": true, "root_thread": auth.root_thread, "lineage_depth": auth.depth }),
        );
    }
    out
}

/// A thread's integration setup step the hub ran at once as the member on
/// his direct word (`hub.directed_step`, from `way_in`): its
/// `setting.changed` line, as [`as_member`] writes for a setting the
/// record applies so.
pub(crate) fn directed_step(ctx: &mut Ctx, a: &pill_proto::command::DirectedStep) -> R<Output> {
    super::named(&a.command, "the step's command")?;
    let row: Thread = ctx.need(a.thread.as_str())?;
    let auth = &a.directed;
    ctx.emit(
        EventKind::SettingChanged,
        crate::ctx::row_ref(&row),
        serde_json::json!({ "command": a.command, "by": Actor::Thread { thread: row.id.clone() }, "role": row.role, "asked_by": auth.member, "thread": row.id, "ask": null, "directed": true, "root_thread": auth.root_thread, "lineage_depth": auth.depth }),
    );
    Ok(Output::Done)
}

#[cfg(test)]
mod tests {
    use pill_proto::command::*;
    use pill_proto::*;

    use crate::{RecordStore, SqliteStore};

    fn send(store: &mut SqliteStore, n: &mut u32, actor: &Actor, command: Command, now: Millis) -> Applied {
        *n += 1;
        store.apply(&Envelope::new(format!("d{n}"), actor.clone(), command), now).unwrap_or_else(|why| panic!("refused: {why:?}"))
    }

    /// A thread outside projects whose turn runs on the owner's own message.
    fn his_running_turn() -> (SqliteStore, MemberId, ThreadId) {
        let mut store = SqliteStore::in_memory().unwrap();
        let owner = store.init("A workspace", "The owner", 1_000).unwrap();
        let member = Actor::Member { member: owner.clone() };
        let mut n = 0;
        let create = ThreadCreate {
            target: None,
            id: None,
            project: None,
            title: "Setting up".into(),
            ask: None,
            role: None,
            model: None,
            harness: None,
            place: None,
            anywhere: false,
            paths: Vec::new(),
            origin: None,
            parent: None,
            outcomes: Vec::new(),
            short_desc: None,
            focus_paths: Vec::new(),
            folder: None,
            effort: None,
            claim_item: None,
            claim_lease_ms: None,
            expected_holder_role: None,
            first_message: None,
            speed: None,
            source: None,
            handoff: None,
            handoff_post: None,
        };
        let thread: ThreadId = match send(&mut store, &mut n, &member, Command::ThreadCreate(create), 1_000).output {
            Output::Created { row } => row.id.parse().unwrap(),
            other => panic!("made nothing: {other:?}"),
        };
        send(&mut store, &mut n, &member, Command::ThreadSend(ThreadText { thread: thread.clone(), text: "Set the time zone".into(), mentions: Vec::new(), execution_target: None }), 1_000);
        send(&mut store, &mut n, &Actor::Hub, Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: true, move_up_only_if_queued: false }), 1_000);
        (store, owner, thread)
    }

    /// The word a turn acts on is what its row took alone, from a member
    /// who still has access, within the cap: a member gone or revoked, one
    /// the record never knew, a row past the cap, a contact's conversation
    /// and a row that took none (a legacy row whose turn was his, say) all
    /// fail closed.
    #[test]
    fn the_word_fails_closed_for_a_member_gone_a_contact_or_a_row_that_says_none() {
        let (mut store, owner, thread) = his_running_turn();
        store
            .with_ctx(Actor::Hub, 2_000, |ctx| {
                let mut row: Thread = ctx.need(thread.as_str())?;
                assert_eq!(row.state, ThreadState::Running);
                let his = super::effective_direct_auth(ctx, &row)?.expect("his own message's turn carries his word");
                assert_eq!((his.member.clone(), his.depth), (owner.clone(), 0));

                // His turn whose row says nothing (written before it was
                // kept): nothing, never his word read off `turn_by`.
                let mut legacy = row.clone();
                legacy.directed_by = None;
                assert!(matches!(legacy.turn_by, Some(Actor::Member { .. })));
                assert_eq!(super::effective_direct_auth(ctx, &legacy)?, None);

                // A member the record never knew.
                let mut unknown = row.clone();
                unknown.directed_by = Some(DirectAuth::of("mem_01JD0000000000000000000000".parse().unwrap(), &thread));
                assert_eq!(super::effective_direct_auth(ctx, &unknown)?, None);

                // Past the cap.
                let mut deep = row.clone();
                deep.directed_by = Some(DirectAuth { depth: LINEAGE_DEPTH_MOST + 1, ..his.clone() });
                assert_eq!(super::effective_direct_auth(ctx, &deep)?, None);

                // A contact's conversation carries none, nor stamps any.
                let mut contacts = row.clone();
                contacts.assistant = Some(pill_proto::assistant::AssistantSession {
                    session_context: pill_proto::assistant::SessionContext::MessageAssistant,
                    contact_id: "ctc_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap(),
                    contact_name: "Maya".into(),
                    contact_tier: Tier::Trusted,
                    line: "imessage".into(),
                    agent: false,
                    stored: true,
                    reads: true,
                });
                assert!(contacts.contact_conversation());
                assert_eq!(super::effective_direct_auth(ctx, &contacts)?, None);
                assert_eq!(super::of_message(&contacts, &Actor::Member { member: owner.clone() }), None);

                // His access gone: the word he gave no longer holds.
                let mut him: Member = ctx.need(owner.as_str())?;
                him.revoked = true;
                ctx.put(&mut him)?;
                assert_eq!(super::effective_direct_auth(ctx, &row)?, None);
                row.directed_by = None;
                Ok(())
            })
            .unwrap();
    }

    /// Up a lineage the word goes one shallower, never from the thread the
    /// member messaged himself (depth 0) to a parent he never told, and
    /// only the word handed up (an ended or running turn's), never what an
    /// idle row still says.
    #[test]
    fn the_word_goes_up_one_shallower_and_never_from_depth_zero() {
        let root: ThreadId = "thr_01JD0000000000000000000000".parse().unwrap();
        let member: MemberId = "mem_01JD0000000000000000000000".parse().unwrap();
        let his = DirectAuth::of(member, &root);
        assert_eq!(his.up(), None, "his own word on a helper goes up to no parent");
        let below = his.down(&root).unwrap();
        assert_eq!(below.up(), Some(his.clone()));

        let (mut store, owner, thread) = his_running_turn();
        store
            .with_ctx(Actor::Hub, 2_000, |ctx| {
                let row: Thread = ctx.need(thread.as_str())?;
                let parent = row.clone();
                let mine = DirectAuth::of(owner.clone(), &thread);
                assert_eq!(super::up(ctx, &row, Some(&mine), &parent)?, None, "depth 0 goes up nowhere");
                assert_eq!(super::up(ctx, &row, None, &parent)?, None, "nothing handed up, nothing carried");
                let one = mine.down(&thread).unwrap();
                assert_eq!(super::up(ctx, &row, Some(&one), &parent)?, Some(mine.clone()));
                Ok(())
            })
            .unwrap();
    }
}
