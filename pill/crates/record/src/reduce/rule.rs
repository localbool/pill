//! Rules: what a member said should hold, and standing approvals.

use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

use super::setup::scope_exists;
use super::{ask, created, named};
use crate::ctx::{self, conflict, invalid, no, not_allowed, Ctx, R};
use crate::derive::{self, Covers, ThreadRuleScope};
use crate::said;

/// The refusal `always_scope` gives when an ask's thread reaches across a
/// sealed compartment's wall in a way no one project's scope keeps.
const ALWAYS_STRADDLES: &str = "`always` cannot pick one safe scope here: the thread that asked reaches across a sealed compartment's wall; answer `yes` instead";

/// The refusal `always_scope` gives when the thread that asked has been
/// removed: there is no reach left to read where its approval may hold.
const ALWAYS_THREAD_GONE: &str = "`always` cannot add a standing approval: the thread that asked is gone; answer `yes` instead";

/// Where an `always` answer's standing approval holds, as
/// [`derive::resolve_always_scope`] says: the asker's project (the ask's
/// item's, else its thread's, else the project a project-less thread works
/// for), else the workspace; a sealed reach's one sealed project. Refused
/// where no scope is safe: the thread that asked straddles a sealed
/// compartment's wall, or has been removed.
fn always_scope(ctx: &Ctx, ask: &Ask) -> R<Scope> {
    match derive::resolve_always_scope(ctx.conn, ask)? {
        derive::ResolvedAlwaysScope::Scope(scope) => Ok(scope),
        derive::ResolvedAlwaysScope::ThreadGone => not_allowed(ALWAYS_THREAD_GONE),
        derive::ResolvedAlwaysScope::Straddles => not_allowed(ALWAYS_STRADDLES),
    }
}

/// A member answered an approval `always`: a standing approval for the
/// ask's gate is added in the same step, where [`always_scope`] says it
/// holds (the ask's project, else the workspace; a sealed reach's one
/// sealed project; refused where no scope is safe). Its origin is the ask
/// and the member who answered. The action that goes ahead on
/// the answer counts as the rule's first use. A remote command's key
/// is made only from the remote command's own part (`remote_part`,
/// `remote::always_part`): never from any other part of an ask that names
/// one as its gate.
pub(crate) fn always(
    ctx: &mut Ctx,
    ask: &Ask,
    action: &str,
    member: &MemberId,
    limits: &Limits,
    remote_part: bool,
) -> R<RuleId> {
    let Some(gate) = ask.all_gates().first().map(|gate| (*gate).to_owned()) else {
        return invalid(
            "`always` is for a gate, and this ask names none; answer `yes`, or add a standing approval",
        );
    };
    // One approval is made for one gate: an ask for several names none that
    // this answer could be for alone.
    if ask.all_gates().len() > 1 {
        return invalid(
            "`always` is for one gate at a time, and this ask covers multiple gates; answer `yes`, or add a standing approval for each gate in Rules",
        );
    }
    if super::remote::is_key(&gate) != remote_part {
        return invalid("`always` here makes no standing approval for remote commands: answer `yes`");
    }
    // An action naming a key Pill keeps for its own asks (a remote
    // command's, a send's) is one only an ask the record raised carries:
    // on any other (crafted, or raised before `ask.raise` refused it), no
    // standing approval is made under that key.
    if !ask.record_raised && super::remote::reserved_gate(action) {
        return invalid("`always` here makes no standing approval for an action Pill keeps for its own asks: answer `yes`");
    }
    // `always` on a send to one recipient covers that recipient alone
    // (`channel::send_key`), never the whole gate: only on a send the
    // record raised.
    let gate = if ask.record_raised && super::channel::is_send_key(action) { action.to_owned() } else { gate };
    let standing = Standing {
        gate,
        limits: limits.clone(),
        per_thing: false,
        never: Vec::new(),
        notice_after_use: false,
    };
    check_standing(ctx, &standing)?;
    let scope = always_scope(ctx, ask)?;
    super::remote::rule_fits(ctx, &standing.gate, &scope)?;
    // A remote command's standing approval reads in plain words (which
    // machine, from where), never its raw key: its text is what Rules,
    // Search and each notice of its use show.
    let text = match remote_part.then(|| super::remote::rule_words(ctx, &standing.gate)).transpose()?.flatten() {
        Some((covers, place)) => format!("Allow {covers} {place}"),
        None => action.to_owned(),
    };
    let mut rule = Rule {
        id: ctx.id(),
        scope,
        role: None,
        text: text.clone(),
        origin: Origin {
            member: member.clone(),
            words: text,
            at: ctx.now,
            said_in: Some(SaidIn::Ask {
                ask: ask.id.clone(),
            }),
            thread: None,
        },
        state: RuleState::Active,
        kind: RuleKind::Standing { standing },
        private: false,
        answers: Vec::new(),
        uses: 0,
        last_used: None,
        removed: None,
        replaced_by: None,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut rule)?;
    ctx.emit(
        EventKind::RuleAdded,
        ctx::row_ref(&rule),
        json!({ "standing": true, "always": ask.id, "replaces": [] }),
    );
    let by = match &ask.thread {
        Some(thread) => Actor::Thread {
            thread: thread.clone(),
        },
        None => ctx.actor.clone(),
    };
    log_use(ctx, &mut rule, ask.item.clone(), None, by, None, false)?;
    Ok(rule.id)
}

/// An `always` answer is taken back: the standing approval it added goes
/// with it, unless it has been used again since. Then the rule is what
/// stands, and a member removes it as a rule.
pub(crate) fn always_taken_back(ctx: &mut Ctx, ask: &AskId, member: &MemberId) -> R<()> {
    let of_this_ask = Some(SaidIn::Ask { ask: ask.clone() });
    for mut rule in ctx.list::<Rule>("state = 'active'", &[])? {
        if rule.standing().is_some()
            && rule.origin.said_in == of_this_ask
            && rule.origin.member == *member
        {
            if rule.uses > 1 {
                return conflict(
                    "the standing approval this answer added has been used again; remove the rule itself",
                );
            }
            remove_rule(ctx, &mut rule, None)?;
        }
    }
    Ok(())
}

fn check_standing(ctx: &Ctx, standing: &Standing) -> R<()> {
    named(&standing.gate, "the gate a standing approval covers")?;
    if standing.limits.min_gap.is_some_and(|gap| gap < 0) {
        return invalid("a minimum gap cannot be negative");
    }
    if let Some(most) = &standing.limits.at_most {
        if most.count == 0 || most.period <= 0 {
            return invalid("`at_most` needs a count above zero and a period longer than nothing");
        }
    }
    for thing in &standing.never {
        super::item::need_thing_reached(ctx, thing)?;
    }
    Ok(())
}

/// A role a rule is for belongs to the rule's scope: a workspace role
/// anywhere, a project's role in that project.
fn role_in_scope(ctx: &Ctx, role: &RoleId, scope: &Scope) -> R<()> {
    let row: Role = ctx.need(role.as_str())?;
    if row.scope != Scope::Workspace && row.scope != *scope {
        return invalid(format!("role {role} belongs to another scope"));
    }
    Ok(())
}

/// A rule exists only because a member said it. The member who acts needs
/// no more than their words. Anyone else must name where the member said
/// them, and the words must be there: in the message, or in the ask the
/// member accepted.
fn said_by_a_member(ctx: &Ctx, origin: &Origin) -> R<()> {
    named(&origin.words, "the member's exact words")?;
    ctx.need::<Member>(origin.member.as_str())?;
    if ctx.actor.member().is_some() {
        return Ok(());
    }
    match &origin.said_in {
        None => invalid(
            "name the member's message, or the ask they accepted, in `origin.said_in`; a rule exists only because a member said it",
        ),
        Some(SaidIn::Message { thread, seq }) => {
            ctx.need::<Thread>(thread.as_str())?;
            match ctx.transcripts.message(thread, *seq) {
                Some(message) if message.member != origin.member => invalid(format!(
                    "message {seq} of {thread} was not sent by {}",
                    origin.member
                )),
                // The member's own words: not the brief the app sent under
                // them, nor the standing approvals the hub added.
                Some(message) if !said::within(&origin.words, &said::own_words(&message.text)) => invalid(format!(
                    "the words are not in message {seq} of {thread}"
                )),
                Some(_) => Ok(()),
                None => invalid(format!("{thread} has no message {seq} from a member")),
            }
        }
        Some(SaidIn::Ask { ask }) => {
            let ask: Ask = ctx.need(ask.as_str())?;
            let accepted = ask.parts.iter().any(|part| {
                let Some(answer) = &part.answer else {
                    return false;
                };
                if answer.by.as_ref() != Some(&origin.member) {
                    return false;
                }
                match (&part.spec, &answer.value) {
                    // A suggestion the member accepted: the wording they
                    // said yes to.
                    (PartSpec::Change { after, .. }, AnswerValue::Yes) => {
                        said::within(&origin.words, after)
                    }
                    // What the member wrote as their answer.
                    (_, AnswerValue::Text { text }) => said::within(&origin.words, text),
                    _ => false,
                }
            });
            if accepted {
                Ok(())
            } else {
                invalid(format!(
                    "{} did not accept those words in {}",
                    origin.member, ask.id
                ))
            }
        }
    }
}

/// A way of working a thread learned and writes down on its own: it is
/// attributed to the thread (`origin.thread`), for the member it works for
/// (the one who started it, else the workspace's first member), in the
/// rule's own words.
fn thread_origin(ctx: &Ctx, thread: &ThreadId, text: &str) -> R<Origin> {
    let row: Thread = ctx.need(thread.as_str())?;
    let member = match &row.origin {
        ThreadOrigin::Member { member } => member.clone(),
        _ => match ctx.list::<Member>("revoked = 0", &[])?.into_iter().min_by(|a, b| a.id.as_str().cmp(b.id.as_str())) {
            Some(member) => member.id,
            None => return invalid("the workspace has no member for the rule to be for"),
        },
    };
    Ok(Origin {
        member,
        words: text.to_owned(),
        at: ctx.now,
        said_in: None,
        thread: Some(thread.clone()),
    })
}

/// The longest a way of working a thread writes down may be, in
/// characters: every thread in its scope is given it in its opening.
pub(crate) const THREAD_RULE_TEXT_MOST: usize = 1000;
/// The most ways of working threads may have written down in one scope at
/// once: each is in every opening there.
pub(crate) const THREAD_RULES_MOST: usize = 50;

/// Where a thread may write down a way of working of its own: in its own
/// project only; a thread outside every project, in the workspace, and
/// only one wholly outside every sealed compartment that is not a
/// contact's conversation (or a helper of one). Never private: a private
/// rule keeps words out of every channel send, which is the member's to
/// say. Its words are capped ([`THREAD_RULE_TEXT_MOST`]).
fn thread_may_write(ctx: &Ctx, thread: &ThreadId, scope: &Scope, private: bool, text: &str) -> R<()> {
    let row: Thread = ctx.need(thread.as_str())?;
    match &row.project {
        Some(project) => {
            if *scope != (Scope::Project { project: project.clone() }) {
                return not_allowed("a thread writes down a way of working for its own project only");
            }
        }
        None => {
            if *scope != Scope::Workspace {
                return not_allowed("a thread outside every project writes down a way of working for the workspace only");
            }
            // `None`: a parent missing, past `ROOT_DEPTH` or looping back,
            // so whose conversation it is cannot be known. Fail closed.
            let root = pill_proto::root_of(&row, ctx)?;
            let contact = |t: &Thread| matches!(t.origin, ThreadOrigin::Channel { .. });
            if contact(&row) || root.as_ref().is_some_and(contact) {
                return not_allowed("a contact's conversation does not write down the workspace's ways of working");
            }
            let mine = super::reach::reaching(ctx, &row)?;
            if mine.sealed() {
                return not_allowed("a thread in a sealed compartment does not write down the workspace's ways of working");
            }
            if root.is_none() {
                return not_allowed("a thread whose root cannot be seen does not write down the workspace's ways of working");
            }
        }
    }
    if private {
        return not_allowed("a private rule is the member's to make: a thread's own way of working is never private");
    }
    if text.chars().count() > THREAD_RULE_TEXT_MOST {
        return invalid(format!("a way of working a thread writes down is at most {THREAD_RULE_TEXT_MOST} characters"));
    }
    Ok(())
}

/// No thread with any side in a sealed compartment (a sealed project's
/// thread, a helper whose root or any parent is sealed, a straddler) writes
/// or changes a workspace rule, however it names the words: every open
/// thread is given the workspace's rules in its opening, so a member's
/// words quoted from behind the wall (`origin.said_in`) would reach them.
/// Checked ahead of whose words they are, so no origin gets past it.
fn workspace_rule_not_sealed(ctx: &Ctx, scope: &Scope) -> R<()> {
    if *scope != Scope::Workspace {
        return Ok(());
    }
    if let Actor::Thread { thread } = &ctx.actor {
        let row: Thread = ctx.need(thread.as_str())?;
        if super::reach::reaching(ctx, &row)?.sealed() {
            return not_allowed("a thread in a sealed compartment does not write or change the workspace's rules");
        }
    }
    Ok(())
}

/// Who a rule's words are: a member's, as `origin` says and checked
/// ([`said_by_a_member`]); a member's own, written by them with no origin;
/// or, for a way of working a thread writes down with no origin (or one
/// naming itself), the thread's own ([`thread_origin`]). Only the thread
/// itself names a thread as a rule's origin.
fn origin_of(ctx: &Ctx, given: Option<&Origin>, kind: &RuleKind, text: &str) -> R<Origin> {
    match (given, &ctx.actor) {
        (Some(origin), Actor::Thread { thread }) if origin.thread.is_some() => {
            if origin.thread.as_ref() != Some(thread) || !matches!(kind, RuleKind::Way) {
                return invalid("a thread writes down only its own way of working: leave `origin` out");
            }
            thread_origin(ctx, thread, text)
        }
        (Some(origin), _) if origin.thread.is_some() => invalid("only a thread writes a rule down as its own"),
        (Some(origin), _) => {
            said_by_a_member(ctx, origin)?;
            Ok(origin.clone())
        }
        (None, Actor::Thread { thread }) if matches!(kind, RuleKind::Way) => thread_origin(ctx, thread, text),
        (None, Actor::Member { member }) => Ok(Origin {
            member: member.clone(),
            words: text.to_owned(),
            at: ctx.now,
            said_in: None,
            thread: None,
        }),
        (None, _) => invalid("say whose words the rule is, and where they were said, in `origin`"),
    }
}

/// A machine revoked (`pairing::revoke`): every active standing approval
/// for remote commands on it (`job.remote:<node>:*`, whatever project it
/// holds for) is removed with it, so none is left to read as one that
/// still holds. Another machine's stay.
pub(crate) fn remove_remote_rules_for_node(ctx: &mut Ctx, node: &NodeId) -> R<()> {
    for mut rule in ctx.list::<Rule>("state = 'active'", &[])? {
        let on_node = rule.standing().is_some_and(|standing| super::remote::key_parts(&standing.gate).is_some_and(|(n, _)| n == node.as_str()));
        if on_node {
            remove_rule(ctx, &mut rule, None)?;
        }
    }
    Ok(())
}

fn remove_rule(ctx: &mut Ctx, rule: &mut Rule, replaced_by: Option<&RuleId>) -> R<()> {
    rule.state = RuleState::Removed;
    rule.removed = Some(ctx.stamp());
    rule.replaced_by = replaced_by.cloned();
    ctx.put(rule)?;
    ctx.emit(
        EventKind::RuleRemoved,
        ctx::row_ref(rule),
        json!({ "replaced_by": replaced_by }),
    );
    Ok(())
}

/// Whether a new rule may answer each of `answers`, the open asks the hub
/// withdraws with the rule as their answer (`hub::rule_added`). A thread's
/// own way of working (`thread_own`) answers only its own thread's asks:
/// any other (another thread's, a member's, one across a sealed
/// compartment) reads as one that is not there. Any other rule answers
/// only an ask the one adding it may withdraw, by the rules of
/// `ask.withdraw` ([`super::ask::actor_may_withdraw`]): a member, or the
/// hub, any; a thread only one it raised, one a thread it started raised,
/// one of its project's threads when it is that project's Hive, or the
/// owner's when it is the owner's assistant. Shared by `rule.add` and a
/// thread's rule the member is asked to add (`setting::by_thread`), so
/// neither withdraws what `ask.withdraw` would refuse.
pub(crate) fn check_answers(ctx: &Ctx, answers: &[AskId], thread_own: Option<&ThreadId>) -> R<()> {
    for answered in answers {
        if let Some(thread) = thread_own {
            let mine = ctx.get::<Ask>(answered.as_str())?.is_some_and(|ask| ask.thread.as_ref() == Some(thread));
            if !mine {
                return no(Rejected::NotFound {
                    row: RowRef::new(RowKind::Ask, answered.as_str()),
                });
            }
            continue;
        }
        let ask: Ask = ctx.need(answered.as_str())?;
        if !super::ask::actor_may_withdraw(ctx, &ask)? {
            return not_allowed(
                "a rule answers only an ask the caller may withdraw: the thread that raised it, a thread that started that thread, the Hive of that thread's project, the owner's assistant thread (for the owner's asks), or a member",
            );
        }
    }
    Ok(())
}

/// The project a rule's scope is in, if any.
fn scope_project(scope: &Scope) -> Option<&ProjectId> {
    match scope {
        Scope::Project { project } => Some(project),
        Scope::Workspace => None,
    }
}

/// Adds a rule. It is active at once: what a member said, or a way of
/// working a thread learned and wrote down on its own (Section 10:
/// attributed to the thread). A standing approval is a member's alone to
/// record, and a thread replaces only a way of working a thread wrote: one
/// a member said is changed with his words, or asked of him. The open asks the rule answers
/// are then withdrawn by the hub, with the rule as their answer, and the
/// older rules it contradicts are removed, each saying what took its place.
pub(crate) fn add(ctx: &mut Ctx, a: &RuleAdd) -> R<Output> {
    // What only the member may add (a rule replacing his): on his direct
    // word, a thread adds it as him, once it is checked as the thread
    // (where it is, what it answers).
    if let Actor::Thread { thread } = ctx.actor.clone() {
        // A standing approval is the member's own to add or put another
        // rule in place of, in Inbox, in Rules or by `always` on his
        // answer: never a thread's on his word, whatever the turn. One he
        // told it to add is asked of him (`setting::routes_through`).
        let standing = matches!(a.kind, RuleKind::Standing { .. }) || replaces_standing(ctx, &a.replaces)?;
        if !standing && replaces_members(ctx, &a.replaces)? {
            if let Some(auth) = super::direct::of_caller_in(ctx, scope_project(&a.scope))? {
                named(&a.text, "a rule's text")?;
                scope_exists(ctx, &a.scope)?;
                workspace_rule_not_sealed(ctx, &a.scope)?;
                let thread_own = (matches!(a.kind, RuleKind::Way) && a.origin.as_ref().is_none_or(|o| o.thread.is_some())).then_some(&thread);
                check_answers(ctx, &a.answers, thread_own)?;
                return super::direct::as_member(ctx, auth, "rule.add", |ctx| add(ctx, a));
            }
        }
    }
    named(&a.text, "a rule's text")?;
    scope_exists(ctx, &a.scope)?;
    if let Some(role) = &a.role {
        role_in_scope(ctx, role, &a.scope)?;
    }
    let by_member = ctx.actor.member().is_some();
    if let RuleKind::Standing { standing } = &a.kind {
        if !by_member {
            return no(Rejected::MembersOnly {
                command: "rule.add".into(),
            });
        }
        check_standing(ctx, standing)?;
        super::remote::rule_fits(ctx, &standing.gate, &a.scope)?;
    }
    workspace_rule_not_sealed(ctx, &a.scope)?;
    let origin = origin_of(ctx, a.origin.as_ref(), &a.kind, &a.text)?;
    if let Some(thread) = &origin.thread {
        thread_may_write(ctx, thread, &a.scope, a.private, &a.text)?;
        let others = ctx
            .list::<Rule>("state = 'active'", &[])?
            .into_iter()
            .filter(|r| r.scope == a.scope && r.origin.thread.is_some() && !a.replaces.contains(&r.id))
            .count();
        if others >= THREAD_RULES_MOST {
            return conflict(format!(
                "there are {others} ways of working threads wrote down here already, the most there may be: replace one (`replaces`) or ask the member"
            ));
        }
    }
    check_answers(ctx, &a.answers, origin.thread.as_ref())?;
    let mut replaced: Vec<Rule> = Vec::new();
    for older in &a.replaces {
        let older: Rule = ctx.need(older.as_str())?;
        if older.state != RuleState::Active {
            return conflict(format!("{} was already removed", older.id));
        }
        if older.scope != a.scope || older.role != a.role {
            return invalid(format!(
                "{} is in another scope; a rule replaces only rules in its own",
                older.id
            ));
        }
        if older.standing().is_some() && !by_member {
            return no(Rejected::MembersOnly {
                command: "rule.add".into(),
            });
        }
        // A thread's own rule replaces only another thread's: what a member
        // said goes only on his words.
        if origin.thread.is_some() && older.origin.thread.is_none() {
            return no(Rejected::MembersOnly {
                command: "rule.add".into(),
            });
        }
        if replaced.iter().any(|r| r.id == older.id) {
            return invalid(format!("{} is named twice", older.id));
        }
        replaced.push(older);
    }
    let id = ctx.new_id(RowKind::Rule, &a.id)?;
    let mut rule = Rule {
        id,
        scope: a.scope.clone(),
        role: a.role.clone(),
        text: a.text.clone(),
        origin,
        state: RuleState::Active,
        kind: a.kind.clone(),
        private: a.private,
        answers: a.answers.clone(),
        uses: 0,
        last_used: None,
        removed: None,
        replaced_by: None,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut rule)?;
    ctx.emit(
        EventKind::RuleAdded,
        ctx::row_ref(&rule),
        json!({ "standing": rule.standing().is_some(), "replaces": a.replaces, "by_thread": rule.origin.thread }),
    );
    for mut older in replaced {
        remove_rule(ctx, &mut older, Some(&rule.id))?;
    }
    Ok(created(&rule))
}

/// Changes a rule. Only what is given changes. New words for a rule a
/// member said are his: from anyone else the edit names where he said
/// them. A way of working a thread wrote down is changed by a thread on
/// its own, attributed to it again.
pub(crate) fn edit(ctx: &mut Ctx, a: &RuleEdit) -> R<Output> {
    let mut rule: Rule = ctx.need(a.rule.as_str())?;
    if rule.state != RuleState::Active {
        return conflict("the rule was removed");
    }
    // What only the member may change (a rule he said): on his direct word,
    // a thread changes it as him, once it is checked as the thread (where
    // it is).
    if matches!(ctx.actor, Actor::Thread { .. }) {
        // A standing approval is the member's own to change, as it is his
        // own to add (`add`): never a thread's on his word, whether it
        // makes one or loosens one.
        let standing = rule.standing().is_some() || a.standing.is_some();
        if !standing && rule.origin.thread.is_none() && a.origin.is_none() {
            if let Some(auth) = super::direct::of_caller_in(ctx, scope_project(&rule.scope))? {
                workspace_rule_not_sealed(ctx, &rule.scope)?;
                return super::direct::as_member(ctx, auth, "rule.edit", |ctx| edit(ctx, a));
            }
        }
    }
    let by_member = ctx.actor.member().is_some();
    if (rule.standing().is_some() || a.standing.is_some()) && !by_member {
        return no(Rejected::MembersOnly {
            command: "rule.edit".into(),
        });
    }
    workspace_rule_not_sealed(ctx, &rule.scope)?;
    if let Some(text) = &a.text {
        named(text, "a rule's text")?;
    }
    let text = a.text.clone().unwrap_or_else(|| rule.text.clone());
    let thread_own = match (&ctx.actor, &a.origin) {
        (Actor::Thread { .. }, None) => true,
        (Actor::Thread { .. }, Some(origin)) => origin.thread.is_some(),
        _ => false,
    };
    // A thread changes a way of working only where it may write one down:
    // its own project's (or, outside every project and every sealed
    // compartment, the workspace's), never made private, its words capped.
    if let (true, Actor::Thread { thread }) = (thread_own, &ctx.actor) {
        thread_may_write(ctx, thread, &rule.scope, a.private == Some(true), &text)?;
    }
    if thread_own {
        // A thread's own change: only of a way of working a thread wrote.
        if rule.origin.thread.is_none() {
            return invalid("the member said this rule: say his words for the change, and where he said them, in `origin`, or ask him");
        }
        rule.origin = origin_of(ctx, a.origin.as_ref(), &rule.kind, &text)?;
    } else if let Some(origin) = &a.origin {
        rule.origin = origin_of(ctx, Some(origin), &rule.kind, &text)?;
    } else if !by_member {
        return invalid("say whose words the change is, and where they were said, in `origin`");
    } else if rule.origin.thread.is_some() {
        // A member's own edit of a way of working a thread wrote makes it
        // his: his words from now on, so the judge holds it as said.
        if let Actor::Member { member } = &ctx.actor {
            rule.origin = Origin {
                member: member.clone(),
                words: text.clone(),
                at: ctx.now,
                said_in: None,
                thread: None,
            };
        }
    }
    rule.text = text;
    if let Some(standing) = &a.standing {
        if rule.standing().is_none() {
            return invalid("the rule is not a standing approval");
        }
        check_standing(ctx, standing)?;
        super::remote::rule_fits(ctx, &standing.gate, &rule.scope)?;
        rule.kind = RuleKind::Standing {
            standing: standing.clone(),
        };
    }
    if let Some(private) = a.private {
        rule.private = private;
    }
    ctx.put(&mut rule)?;
    ctx.emit(EventKind::RuleEdited, ctx::row_ref(&rule), json!({}));
    Ok(Output::Done)
}

/// Whether any rule `replaces` names is one only the member replaces: a
/// standing approval, or one he said.
fn replaces_members(ctx: &Ctx, replaces: &[RuleId]) -> R<bool> {
    for older in replaces {
        if let Some(older) = ctx.get::<Rule>(older.as_str())? {
            if older.standing().is_some() || older.origin.thread.is_none() {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Whether any rule `replaces` names is a standing approval.
fn replaces_standing(ctx: &Ctx, replaces: &[RuleId]) -> R<bool> {
    for older in replaces {
        if ctx.get::<Rule>(older.as_str())?.is_some_and(|older| older.standing().is_some()) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// A member removes a rule in one step. Removing any rule is a member's
/// alone: an agent that wants one gone raises a `change` ask.
pub(crate) fn remove(ctx: &mut Ctx, a: &OnRule) -> R<Output> {
    let mut rule: Rule = ctx.need(a.rule.as_str())?;
    if rule.state == RuleState::Removed {
        return Ok(Output::Skipped {
            reason: "already removed".into(),
        });
    }
    remove_rule(ctx, &mut rule, None)?;
    Ok(Output::Done)
}

/// A member marks a use of a rule as wrong, or takes the mark back.
pub(crate) fn mark(ctx: &mut Ctx, a: &RuleMark) -> R<Output> {
    let rule: Rule = ctx.need(a.rule.as_str())?;
    let mut entry: RuleUse = ctx.need(&rule_use_key(&rule.id, a.seq))?;
    if entry.wrong == a.wrong {
        return Ok(Output::Skipped {
            reason: "already marked so".into(),
        });
    }
    entry.wrong = a.wrong;
    ctx.put(&mut entry)?;
    ctx.emit(
        EventKind::RuleMarked,
        ctx::row_ref(&rule),
        json!({ "use": a.seq, "wrong": a.wrong }),
    );
    Ok(Output::Done)
}

/// Writes one line of a rule's log of uses, and counts it on the rule.
/// Every use is in the log.
///
/// It judges nothing: a standing approval's limits (its end date, its
/// days, the things it never covers, at most so many in a period, the
/// minimum gap and the written reason a use inside it needs) are its
/// callers' to enforce before they log, with `derive::standing_covers`, as
/// [`used`] does for a thread's action and `hub::rule_ungates` for a gate a
/// rule lifts. `always` logs the first use of the rule it just made.
pub(crate) fn log_use(
    ctx: &mut Ctx,
    rule: &mut Rule,
    item: Option<ItemId>,
    thing: Option<ThingId>,
    by: Actor,
    reason: Option<String>,
    inside_gap: bool,
) -> R<RuleUse> {
    // The round it was used in: an item sent back is judged afresh in its
    // next one (`hub::lifted_already`).
    let item_round = match &item {
        Some(item) => ctx.get::<Item>(item.as_str())?.map(|item| item.round),
        None => None,
    };
    rule.uses += 1;
    rule.last_used = Some(ctx.now);
    ctx.put(rule)?;
    let mut entry = RuleUse {
        rule: rule.id.clone(),
        seq: rule.uses,
        item,
        item_round,
        thing,
        at: ctx.now,
        by,
        reason,
        inside_gap,
        wrong: false,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut entry)?;
    ctx.emit(
        EventKind::RuleUsed,
        ctx::row_ref(rule),
        json!({ "seq": entry.seq, "item": entry.item, "thing": entry.thing, "by": entry.by, "inside_gap": inside_gap, "reason": entry.reason }),
    );
    Ok(entry)
}

/// The hub logs a use of a rule: the judge let a thread's action go ahead
/// on it. A standing approval's limits are enforced here, and the rule must
/// hold for the thread.
pub(crate) fn used(ctx: &mut Ctx, a: &RuleUsed) -> R<Output> {
    let mut rule: Rule = ctx.need(a.rule.as_str())?;
    if rule.state != RuleState::Active {
        return conflict("the rule was removed");
    }
    let item: Option<Item> = match &a.item {
        Some(item) => Some(ctx.need(item.as_str())?),
        None => None,
    };
    if let Some(thing) = &a.thing {
        super::item::need_thing_reached(ctx, thing)?;
    }
    let mut by = ctx.actor.clone();
    // Where it was used: the item's project, else the thread's.
    let mut used_in = item.as_ref().and_then(|item| item.project.clone());
    if let Some(thread) = &a.thread {
        let row: Thread = ctx.need(thread.as_str())?;
        // A project-less helper's use is in the project it works for, as
        // `standing_for` reads it, so its first use (`always`) and every
        // later one agree. An item's project decides only where it keeps
        // the thread's reach, as `always` and the hub's withdrawals read it:
        // an open project's item named from behind a sealed wall uses no
        // project's approval.
        // A thread straddling a sealed wall uses no project's approval, nor
        // the workspace's.
        let project = match used_in.clone() {
            Some(project) => {
                if !derive::sealed_reach_keeps(ctx.conn, &row, &project)? {
                    return not_allowed(
                        "the rule does not hold for this thread: the item is another project's than the sealed one it works in",
                    );
                }
                Some(project)
            }
            None => match derive::thread_rule_scope(ctx.conn, &row)? {
                ThreadRuleScope::Straddles => {
                    return not_allowed(
                        "the rule does not hold for this thread: its reach straddles a sealed compartment's wall",
                    );
                }
                ThreadRuleScope::Project(project) => Some(project),
                ThreadRuleScope::Workspace => None,
            },
        };
        if !derive::rule_in_scope(&rule, row.role.as_ref(), project.as_ref()) {
            return not_allowed(
                "the rule does not hold for this thread: it is another project's, or for another role",
            );
        }
        by = Actor::Thread {
            thread: thread.clone(),
        };
        used_in = project;
    }
    let mut inside_gap = false;
    let mut notice = false;
    if let Some(standing) = rule.standing() {
        notice = standing.notice_after_use;
        match derive::standing_covers(ctx.conn, &rule, standing, a.thing.as_ref(), ctx.now)? {
            Covers::No(why) => return conflict(why),
            Covers::Unclear(why) => return invalid(why),
            Covers::Yes {
                inside_gap: true,
                last,
            } if a.reason.as_deref().unwrap_or("").trim().is_empty() => {
                return invalid(format!(
                    "it was last used at {}, inside its minimum gap; a use now needs a written `reason`",
                    last.unwrap_or_default()
                ));
            }
            Covers::Yes {
                inside_gap: gap, ..
            } => inside_gap = gap,
        }
    }
    let entry = log_use(
        ctx,
        &mut rule,
        a.item.clone(),
        a.thing.clone(),
        by,
        a.reason.clone(),
        inside_gap,
    )?;
    if notice {
        // The notice stays with the work the rule was used in: a project's
        // rule in its project, a workspace's rule in the project it was
        // used in, so a sealed compartment's use is never told outside it.
        let project = match &rule.scope {
            Scope::Project { project } => Some(project.clone()),
            Scope::Workspace => used_in,
        };
        ask::post_notice(
            ctx,
            None,
            &format!("A standing approval was used: {}", rule.text),
            Some(format!("rule-use:{}:{}", rule.id, entry.seq)),
            project,
            a.thread.clone(),
        )?;
    }
    Ok(Output::Done)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::ctx::Stop;
    use crate::{RecordStore, Said, SqliteStore, Transcripts};

    const SAID_IN_VAULT: &str = "Clause 9 stays confidential until signing.";
    /// The refusal `workspace_rule_not_sealed` gives, word for word.
    const SEALED_REFUSAL: &str = "a thread in a sealed compartment does not write or change the workspace's rules";

    /// What the member sent to threads.
    #[derive(Clone, Default)]
    struct Sent(Arc<Mutex<Vec<(ThreadId, u64, Said)>>>);

    impl Transcripts for Sent {
        fn message(&self, thread: &ThreadId, seq: u64) -> Option<Said> {
            self.0.lock().unwrap().iter().find(|(t, s, _)| t == thread && *s == seq).map(|(_, _, said)| said.clone())
        }
    }

    /// A store with a sealed project's thread, the member's words in its
    /// message 1, and a workspace rule the member said himself.
    fn sealed_thread_and_workspace_rule() -> (SqliteStore, MemberId, ThreadId, RuleId) {
        let sent = Sent::default();
        let mut store = SqliteStore::in_memory().unwrap().with_transcripts(Box::new(sent.clone()));
        let owner = store.init("A workspace", "The owner", 1).unwrap();
        let mut n = 0;
        let mut apply = |store: &mut SqliteStore, command: serde_json::Value| {
            n += 1;
            let command: Command = serde_json::from_value(command).unwrap();
            let actor = Actor::Member { member: owner.clone() };
            store.apply(&Envelope::new(format!("c{n}"), actor, command), 1).unwrap_or_else(|why| panic!("{why:?}")).output
        };
        let made = |out: Output| match out {
            Output::Created { row } => row.id,
            other => panic!("{other:?}"),
        };
        let vault = made(apply(&mut store, json!({ "name": "compartment.create", "args": { "name": "Clients", "sealed": true } })));
        let client = made(apply(&mut store, json!({ "name": "project.create", "args": { "name": "Client A" } })));
        apply(&mut store, json!({ "name": "project.set_compartment", "args": { "project": client, "compartment": vault } }));
        let sealed: ThreadId = made(apply(&mut store, json!({ "name": "thread.create", "args": { "project": client, "title": "Clause review" } }))).parse().unwrap();
        let rule: RuleId = made(apply(&mut store, json!({ "name": "rule.add", "args": { "scope": { "kind": "workspace" }, "text": "Summaries are short." } }))).parse().unwrap();
        sent.0.lock().unwrap().push((sealed.clone(), 1, Said { member: owner.clone(), text: SAID_IN_VAULT.into(), at: None }));
        (store, owner, sealed, rule)
    }

    fn quoting(owner: &MemberId, thread: &ThreadId) -> Origin {
        Origin { member: owner.clone(), words: SAID_IN_VAULT.into(), at: 1, said_in: Some(SaidIn::Message { thread: thread.clone(), seq: 1 }), thread: None }
    }

    fn not_allowed_reason<T: std::fmt::Debug>(out: R<T>) -> String {
        match out {
            Err(Stop::No(Rejected::NotAllowed { reason })) => reason,
            other => panic!("not refused as not allowed: {:?}", other.map_err(Stop::into_rejected)),
        }
    }

    /// `rule.edit` by itself, with no store guard in front of it, refuses a
    /// sealed project's thread that changes a workspace rule quoting the
    /// member's words in its own thread (`origin.thread` none), or with no
    /// origin; it still changes a rule of its own sealed project.
    #[test]
    fn edit_refuses_a_sealed_thread_on_a_workspace_rule() {
        let (mut store, owner, sealed, rule) = sealed_thread_and_workspace_rule();
        let actor = Actor::Thread { thread: sealed.clone() };
        for origin in [Some(quoting(&owner, &sealed)), None] {
            let edit_it = RuleEdit { rule: rule.clone(), text: Some(SAID_IN_VAULT.into()), origin, standing: None, private: None };
            // Checked inside the change, before it is rolled back: the
            // refusal itself emits nothing and leaves the rule as it was.
            let refused = store.in_test_ctx(actor.clone(), |ctx| {
                let out = edit(ctx, &edit_it);
                assert!(ctx.events.is_empty(), "no event emitted on refusal");
                let row = ctx.get::<Rule>(rule.as_str()).ok().flatten().expect("the rule is there");
                assert_eq!(row.text, "Summaries are short.", "the rule is unchanged");
                out
            });
            assert_eq!(not_allowed_reason(refused), SEALED_REFUSAL);
        }
        // The same thread's quoted words are still a rule of its own project.
        let project = store.find::<Thread>(sealed.as_str()).unwrap().unwrap().project.unwrap();
        let add_it = RuleAdd { id: None, scope: Scope::Project { project }, role: None, text: SAID_IN_VAULT.into(), origin: Some(quoting(&owner, &sealed)), kind: RuleKind::Way, private: false, answers: Vec::new(), replaces: Vec::new() };
        store.in_test_ctx(actor, |ctx| add(ctx, &add_it)).expect("its own sealed project's rule");
    }

    /// `rule.add` by itself refuses a sealed thread's workspace rule however
    /// it names the words.
    #[test]
    fn add_refuses_a_sealed_thread_on_the_workspace() {
        let (mut store, owner, sealed, _) = sealed_thread_and_workspace_rule();
        let actor = Actor::Thread { thread: sealed.clone() };
        let own = Origin { member: owner.clone(), words: SAID_IN_VAULT.into(), at: 1, said_in: None, thread: Some(sealed.clone()) };
        for origin in [Some(quoting(&owner, &sealed)), Some(own), None] {
            let add_it = RuleAdd { id: None, scope: Scope::Workspace, role: None, text: SAID_IN_VAULT.into(), origin, kind: RuleKind::Way, private: false, answers: Vec::new(), replaces: Vec::new() };
            let refused = store.in_test_ctx(actor.clone(), |ctx| {
                let out = add(ctx, &add_it);
                assert!(ctx.events.is_empty(), "no event emitted on refusal");
                out
            });
            assert_eq!(not_allowed_reason(refused), SEALED_REFUSAL);
        }
    }
}
