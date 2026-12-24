//! Playbooks: how this workspace handles one kind of work, as guidance and
//! its usual steps. Hive starts an outcome from one and adapts it; the
//! outcome records where it started and each change to its plan.

use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

use super::{created, item, named};
use crate::ctx::{self, conflict, invalid, not_allowed, Ctx, R};
use crate::{hub, may};
use rusqlite::types::Value as Sql;

fn check(ctx: &Ctx, scope: &Scope, steps: &[PlaybookStep]) -> R<()> {
    if steps.is_empty() {
        return invalid("a playbook has at least one step");
    }
    for (at, step) in steps.iter().enumerate() {
        named(&step.title, "a step's title")?;
        if let Some(waits) = &step.waits_on {
            if let Some(bad) = waits.iter().find(|&&w| w >= at) {
                return invalid(format!(
                    "step {at} waits on step {bad}: a step waits only on steps before it"
                ));
            }
        }
        // A side-by-side step's Keep waits on its sides whatever they
        // carry, and closes on an answer that carries nothing: a rule on
        // either would skip work the member is then asked to choose from,
        // or skip what follows it always.
        if !step.side_by_side.is_empty() && !step.wait_rules.is_empty() {
            return invalid(format!("step {at} runs side by side and takes no `wait_rules`"));
        }
        let mut ruled = Vec::with_capacity(step.wait_rules.len());
        for rule in &step.wait_rules {
            if steps.get(rule.step).is_some_and(|named| !named.side_by_side.is_empty()) {
                return invalid(format!(
                    "step {at} has a wait rule on step {}, which runs side by side: its Keep closes on an answer with no result or tags",
                    rule.step
                ));
            }
            if rule.step >= at {
                return invalid(format!(
                    "step {at} has a wait rule on step {}: a step waits only on steps before it",
                    rule.step
                ));
            }
            if ruled.contains(&rule.step) {
                return invalid(format!("step {at} has two wait rules on step {}", rule.step));
            }
            ruled.push(rule.step);
            item::wait_condition(rule.when.as_ref())?;
        }
        if !step.side_by_side.is_empty() {
            if step.role.is_some() {
                return invalid(format!("step {at} runs side by side in its roles and names no `role` of its own"));
            }
            if step.side_by_side.len() < 2 {
                return invalid(format!("step {at} runs side by side in at least two roles"));
            }
            let mut seen = Vec::new();
            for role in &step.side_by_side {
                if seen.contains(&role) {
                    return invalid(format!("step {at} names the role {role} twice"));
                }
                seen.push(role);
            }
        }
        for role in step.role.iter().chain(step.side_by_side.iter()) {
            let row: Role = ctx.need(role.as_str())?;
            let fits = match (&row.scope, scope) {
                (Scope::Workspace, _) => true,
                (Scope::Project { project: of }, Scope::Project { project }) => of == project,
                (Scope::Project { .. }, Scope::Workspace) => false,
            };
            if !fits {
                return invalid(format!(
                    "the role `{}` is not one this playbook's steps can use",
                    row.name
                ));
            }
        }
    }
    Ok(())
}

/// The playbooks of one scope, found through the index on their scope
/// rather than by reading every playbook of the workspace.
fn in_scope(ctx: &Ctx, scope: &Scope) -> R<Vec<Playbook>> {
    match scope {
        Scope::Project { project } => ctx.list::<Playbook>(
            &format!("{} = ?", crate::schema::SCOPE_PROJECT),
            &[Sql::Text(project.to_string())],
        ),
        Scope::Workspace => {
            ctx.list::<Playbook>(&format!("{} IS NULL", crate::schema::SCOPE_PROJECT), &[])
        }
    }
}

fn same_name(ctx: &Ctx, scope: &Scope, name: &str, not: Option<&PlaybookId>) -> R<()> {
    let norm = |s: &str| {
        s.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    };
    let taken = in_scope(ctx, scope)?
        .into_iter()
        .any(|p| &p.scope == scope && Some(&p.id) != not && norm(&p.name) == norm(name));
    if taken {
        return conflict(format!("a playbook called `{name}` is there already"));
    }
    Ok(())
}

pub(crate) fn create(ctx: &mut Ctx, a: &PlaybookCreate) -> R<Output> {
    named(&a.name, "a playbook's name")?;
    match &a.scope {
        Scope::Project { project } => {
            ctx.need::<Project>(project.as_str())?;
        }
        _ => {
            return invalid(
                "a playbook is a project's: make it in one, and copy it to another with `playbook.copy`",
            )
        }
    }
    check(ctx, &a.scope, &a.steps)?;
    same_name(ctx, &a.scope, &a.name, None)?;
    let mut row = Playbook {
        id: ctx.new_id(RowKind::Playbook, &a.id)?,
        scope: a.scope.clone(),
        name: a.name.trim().to_owned(),
        guidance: a.guidance.clone(),
        steps: a.steps.clone(),
        created_by: Some(ctx.actor.clone()),
        updated_by: None,
        version: 1,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::PlaybookCreated,
        ctx::row_ref(&row),
        json!({ "name": row.name, "steps": row.steps.len() }),
    );
    Ok(created(&row))
}

pub(crate) fn update(ctx: &mut Ctx, a: &PlaybookUpdate) -> R<Output> {
    let mut row: Playbook = ctx.need(a.playbook.as_str())?;
    // The version this change replaces, whole: kept in the event, so no
    // earlier guidance or step is ever lost to an update.
    let previous = json!({
        "name": row.name,
        "guidance": row.guidance,
        "steps": row.steps,
        "updated_by": row.updated_by,
        "version": row.version,
    });
    if let Some(name) = &a.name {
        named(name, "a playbook's name")?;
        same_name(ctx, &row.scope, name, Some(&row.id))?;
        row.name = name.trim().to_owned();
    }
    if let Some(guidance) = &a.guidance {
        row.guidance = guidance.clone();
    }
    if let Some(steps) = &a.steps {
        check(ctx, &row.scope, steps)?;
        row.steps = steps.clone();
    }
    // Playbooks made before versions were kept count as version 1.
    row.version = row.version.max(1) + 1;
    row.updated_by = Some(ctx.actor.clone());
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::PlaybookUpdated,
        ctx::row_ref(&row),
        json!({ "name": a.name, "guidance": a.guidance.is_some(), "steps": a.steps.as_ref().map(Vec::len), "version": row.version, "previous": previous }),
    );
    Ok(Output::Done)
}

pub(crate) fn copy(ctx: &mut Ctx, a: &PlaybookCopy) -> R<Output> {
    let from: Playbook = ctx.need(a.playbook.as_str())?;
    ctx.need::<Project>(a.to_project.as_str())?;
    let scope = Scope::Project {
        project: a.to_project.clone(),
    };
    if from.scope == scope {
        return invalid("the playbook is that project's already");
    }
    check(ctx, &scope, &from.steps)?;
    same_name(ctx, &scope, &from.name, None)?;
    let mut row = Playbook {
        id: ctx.new_id(RowKind::Playbook, &a.id)?,
        scope,
        name: from.name.clone(),
        guidance: from.guidance.clone(),
        steps: from.steps.clone(),
        created_by: Some(ctx.actor.clone()),
        updated_by: None,
        version: 1,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::PlaybookCopied,
        ctx::row_ref(&row),
        json!({ "from": from.id, "to_project": a.to_project }),
    );
    Ok(created(&row))
}

pub(crate) fn remove(ctx: &mut Ctx, a: &OnPlaybook) -> R<Output> {
    let row: Playbook = ctx.need(a.playbook.as_str())?;
    ctx.remove(RowKind::Playbook, row.id.as_str())?;
    ctx.emit(
        EventKind::PlaybookRemoved,
        ctx::row_ref(&row),
        json!({ "name": row.name }),
    );
    Ok(Output::Done)
}

/// Starts an outcome from a playbook: its steps are filed under the
/// outcome, each waiting on the steps it names (the one before, when it
/// names none). A Hive thread of the project or the member does it.
pub(crate) fn file(ctx: &mut Ctx, a: &PlaybookFile) -> R<Output> {
    let book: Playbook = ctx.need(a.playbook.as_str())?;
    let outcome: Outcome = ctx.need(a.outcome.as_str())?;
    if outcome.state != OutcomeState::Open {
        return conflict("the outcome is not open");
    }
    if let Scope::Project { project } = &book.scope {
        if *project != outcome.project {
            return invalid("the playbook is another project's");
        }
    }
    // The playbook it started from is named only to one who sees it: a
    // workspace one from sealed work, one across a wall and one since
    // removed read alike, naming none.
    // Another round of the same playbook (`repeat`) files beside the first.
    if let Some(started) = outcome.playbook.as_ref().filter(|started| !(a.repeat && **started == book.id)) {
        let seen = match &ctx.actor {
            Actor::Member { .. } | Actor::Hub => true,
            Actor::Thread { thread } => match ctx.get::<Thread>(thread.as_str())? {
                Some(row) => super::sight::Viewer::thread(ctx, &row)?.sees_playbook(ctx, started)?,
                None => false,
            },
            _ => false,
        };
        if seen {
            return conflict(format!("the outcome started from {started} already"));
        }
        return conflict("the outcome started from a playbook already");
    }
    match ctx.actor.clone() {
        Actor::Member { .. } => {}
        Actor::Thread { thread } => {
            hub::works_on(ctx, &outcome.id, "starting it from a playbook")?;
            let project: Project = ctx.need(outcome.project.as_str())?;
            let by: Thread = ctx.need(thread.as_str())?;
            if !may::hive(ctx, &project, &by)? {
                return not_allowed(
                    "an outcome is started from a playbook by a Hive thread of its project or the member",
                );
            }
        }
        _ => {
            return not_allowed("an outcome is started from a playbook by a Hive thread of its project or the member")
        }
    }
    let mut filed: Vec<ItemId> = Vec::with_capacity(book.steps.len());
    for (at, step) in book.steps.iter().enumerate() {
        // The steps it names, else the one before; its wait rules add the
        // steps they name, and stand alone when it names none.
        let mut waits: Vec<usize> = match &step.waits_on {
            Some(waits) => waits.clone(),
            None if !step.wait_rules.is_empty() => Vec::new(),
            None if at > 0 => vec![at - 1],
            None => Vec::new(),
        };
        for rule in &step.wait_rules {
            if !waits.contains(&rule.step) {
                waits.push(rule.step);
            }
        }
        let title = match a.title.trim() {
            "" => step.title.clone(),
            what => format!("{what}: {}", step.title),
        };
        let after: Vec<NewWait> = waits
            .iter()
            .map(|&w| {
                let rule = step.wait_rules.iter().find(|rule| rule.step == w);
                NewWait {
                    on: WaitOn::Item {
                        item: filed[w].clone(),
                    },
                    stuck_after: None,
                    when: rule.and_then(|rule| rule.when.clone()),
                    on_skip: rule.map_or_else(OnSkip::default, |rule| rule.on_skip),
                }
            })
            .collect();
        let item_for = |title: String, body: String, role: Option<RoleId>, closes_on: ClosesOn, waits_on: Vec<NewWait>| ItemFile {
            retention_sources: Default::default(),
            target: None,
            id: None,
            project: None,
            outcome: Some(outcome.id.clone()),
            thread: None,
            title,
            body,
            rank: None,
            holder: Some(Holder::Agent { role }),
            closes_on,
            waits_on,
            gate: step.gate.clone(),
            things: Vec::new(),
            source: None,
            claim: None,
            max_runs: step.max_runs,
            place: None,
            paths: Vec::new(),
            repo: None,
            auto_dispatch: Some(step.auto_dispatch),
            lanes: Vec::new(),
            touches: Vec::new(),
        };
        let file_one = |ctx: &mut Ctx, file: &ItemFile| -> R<ItemId> {
            let id = match item::file_item(ctx, file)? {
                Output::Filed { item, .. } => item,
                other => return conflict(format!("a step was not filed: {other:?}")),
            };
            if step.loops {
                let mut row: Item = ctx.need(id.as_str())?;
                row.loops = true;
                ctx.put_item(&mut row)?;
            }
            Ok(id)
        };
        let id = if step.side_by_side.is_empty() {
            file_one(ctx, &item_for(title, String::new(), step.role.clone(), step.closes_on.clone(), after))?
        } else {
            // One item per role, side by side, then the Keep step on all of
            // them: what comes after waits on that.
            let mut sides = Vec::new();
            for role in &step.side_by_side {
                let name = ctx.need::<Role>(role.as_str())?.name;
                let side = file_one(ctx, &item_for(format!("{title} ({name})"), String::new(), Some(role.clone()), step.closes_on.clone(), after.clone()))?;
                sides.push((side, name));
            }
            let body = format!(
                "Compare what each made: {}. Then raise an ask on this item for the member to choose the one to keep.",
                sides.iter().map(|(_, name)| name.as_str()).collect::<Vec<_>>().join(", ")
            );
            let keep = item_for(
                match a.title.trim() {
                    "" => format!("Keep one: {}", step.title),
                    what => format!("{what}: Keep one: {}", step.title),
                },
                body,
                None,
                ClosesOn::Answer { ask: None },
                sides.iter().map(|(id, _)| NewWait { on: WaitOn::Item { item: id.clone() }, stuck_after: None, when: None, on_skip: OnSkip::Satisfy }).collect(),
            );
            // Keep asks the member which to keep: Hive's, never a worker's.
            let keep = ItemFile { max_runs: None, auto_dispatch: Some(false), ..keep };
            match item::file_item(ctx, &keep)? {
                Output::Filed { item, .. } => item,
                other => return conflict(format!("the Keep step was not filed: {other:?}")),
            }
        };
        filed.push(id);
    }
    // Read again: filing its steps made it owed again (`offered` cleared),
    // which the row read before must not write back over.
    let mut outcome: Outcome = ctx.need(a.outcome.as_str())?;
    if outcome.playbook.as_ref() != Some(&book.id) {
        outcome.playbook = Some(book.id.clone());
        ctx.put(&mut outcome)?;
    }
    let mut detail = json!({ "playbook": book.id, "items": filed });
    if a.repeat {
        detail["repeat"] = json!(true);
    }
    ctx.emit(EventKind::PlaybookFiled, ctx::row_ref(&outcome), detail);
    Ok(Output::Done)
}

/// Whether new steps for a playbook loosen a guard its steps have now: a
/// cap on how often a step runs (`max_runs`) taken off or raised, or a
/// side-by-side step (and the Keep that compares them) dropped or given
/// fewer roles. Steps are matched by title, else by place; a capped or
/// side-by-side step with no match is one dropped. Fewer capped steps, or
/// fewer side-by-side steps, loosen it too, whatever they are called now.
pub(crate) fn loosens_guards(before: &[PlaybookStep], after: &[PlaybookStep]) -> bool {
    let capped = |steps: &[PlaybookStep]| steps.iter().filter(|s| s.max_runs.is_some()).count();
    let side = |steps: &[PlaybookStep]| steps.iter().filter(|s| !s.side_by_side.is_empty()).count();
    if capped(after) < capped(before) || side(after) < side(before) {
        return true;
    }
    let norm = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let matched = |at: usize, old: &PlaybookStep| -> Option<&PlaybookStep> {
        after
            .iter()
            .find(|new| norm(&new.title) == norm(&old.title))
            .or_else(|| after.get(at))
    };
    for (at, old) in before.iter().enumerate() {
        if old.max_runs.is_none() && old.side_by_side.is_empty() {
            continue;
        }
        let Some(new) = matched(at, old) else {
            return true;
        };
        if let Some(cap) = old.max_runs {
            if new.max_runs.is_none_or(|now| now > cap) {
                return true;
            }
        }
        if !old.side_by_side.is_empty() && old.side_by_side.iter().any(|role| !new.side_by_side.contains(role)) {
            return true;
        }
    }
    false
}
