//! A project's memory, on by default. Off, nothing done in the project is
//! remembered across its threads: its transcripts are not indexed, a
//! question to memory does not find its sessions, and its threads get no
//! memory. Turning it off forgets, so it goes through a change ask that says
//! how much; so does Hive turning it on. The member turns it on at once.

use pill_proto::command::*;
use pill_proto::*;
use rusqlite::types::Value as Sql;
use serde_json::json;

use crate::ctx::{self, conflict, not_allowed, Ctx, R};
use crate::{hub, may};

fn change(spec: &PartSpec) -> Option<(&ProjectId, bool, bool)> {
    match spec {
        PartSpec::Change {
            of:
                Some(ChangeOf::Memory {
                    project,
                    on,
                    from_start,
                    ..
                }),
            ..
        } => Some((project, *on, *from_start)),
        _ => None,
    }
}

/// Whether an ask part is a memory switch.
pub(crate) fn asks(spec: &PartSpec) -> bool {
    change(spec).is_some()
}

/// Whether what the project's threads do is remembered.
pub(crate) fn remembers(ctx: &Ctx, project: &ProjectId) -> R<bool> {
    Ok(ctx
        .get::<Project>(project.as_str())?
        .is_none_or(|p| p.settings.memory.on))
}

/// Whether what a thread does is remembered: outside a project, always.
pub(crate) fn thread_remembers(ctx: &Ctx, thread: &ThreadId) -> R<bool> {
    match ctx.get::<Thread>(thread.as_str())?.and_then(|t| t.project) {
        Some(project) => remembers(ctx, &project),
        None => Ok(true),
    }
}

fn switch(ctx: &mut Ctx, project: &mut Project, on: bool, from_start: bool, forgot: u32) -> R<()> {
    // Its filters stay as they are: switching memory is about whether it
    // remembers, not where it is found.
    project.settings.memory = Memory {
        on,
        since: (on && !from_start).then_some(ctx.now),
        ..project.settings.memory.clone()
    };
    ctx.put(project)?;
    ctx.emit(
        EventKind::ProjectMemorySet,
        ctx::row_ref(&*project),
        json!({ "on": on, "since": project.settings.memory.since, "forgot": forgot, "by": ctx.actor }),
    );
    Ok(())
}

pub(crate) fn set(ctx: &mut Ctx, a: &ProjectSetMemory) -> R<Output> {
    let mut project: Project = ctx.need(a.project.as_str())?;
    if project.settings.memory.on == a.on {
        return Ok(Output::Skipped {
            reason: format!("memory is {} already", if a.on { "on" } else { "off" }),
        });
    }
    // Where the ask is raised: Hive's own thread, or for the member the
    // project's first open discussion, else a new one.
    let thread = match ctx.actor.clone() {
        Actor::Member { .. } if a.on => {
            switch(ctx, &mut project, true, a.from_start, 0)?;
            return Ok(Output::Done);
        }
        Actor::Member { .. } => {
            let mut open: Vec<Thread> = Vec::new();
            for t in ctx.list::<Thread>("project = ?", &[Sql::Text(project.id.to_string())])? {
                if t.state != ThreadState::Archived && may::hive(ctx, &project, &t)? {
                    open.push(t);
                }
            }
            open.sort_by_key(|t| t.created_rev);
            match open.into_iter().next() {
                Some(t) => t.id,
                None => {
                    hub::open_discussion(ctx, &project, &format!("Memory for {}", project.name))?
                }
            }
        }
        Actor::Thread { thread } => {
            let by: Thread = ctx.need(thread.as_str())?;
            if by.project.as_ref() != Some(&project.id) || !may::hive(ctx, &project, &by)? {
                return not_allowed(
                    "a project's memory is switched by the member or the project's Hive",
                );
            }
            thread
        }
        _ => {
            return not_allowed(
                "a project's memory is switched by the member or the project's Hive",
            )
        }
    };
    let (title, part) = asked_part(ctx, &project, a)?;
    let forgets = match &part.spec {
        PartSpec::Change { of: Some(ChangeOf::Memory { forgets, .. }), .. } => *forgets,
        _ => 0,
    };
    let raise = AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(thread),
        to: None,
        title,
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![part],
        together: false,
        brief: Default::default(),
        blocks: Vec::new(),
    };
    let out = super::ask::raise_checked(ctx, &raise)?;
    if let Output::Raised { ask } = &out {
        ctx.emit(
            EventKind::ProjectMemoryAsked,
            ctx::row_ref(&project),
            json!({ "ask": ask.id, "on": a.on, "forgets": forgets }),
        );
    }
    Ok(out)
}

/// A memory switch's part, asked of the member, and the ask's title: what
/// it switches, how many threads it forgets, said as `project.set_memory`
/// asks it (and `settings.propose` bundles it). Refused while a switch of
/// the same project's memory is asked already.
pub(crate) fn asked_part(ctx: &Ctx, project: &Project, a: &ProjectSetMemory) -> R<(String, NewPart)> {
    for ask in ctx.list::<Ask>("1", &[])? {
        let pending = ask.state == AskState::Open
            && ask.parts.iter().any(|p| {
                p.answer.is_none() && change(&p.spec).is_some_and(|(of, ..)| *of == project.id)
            });
        if pending {
            return conflict(format!(
                "switching this project's memory is asked already ({})",
                ask.id
            ));
        }
    }
    let threads = ctx
        .list::<Thread>("project = ?", &[Sql::Text(project.id.to_string())])?
        .len() as u32;
    let forgets = if a.on { 0 } else { threads };
    let after = if a.on {
        format!(
            "Memory on for {}: {}.",
            project.name,
            if a.from_start {
                format!("its {threads} threads so far are indexed, and what comes after")
            } else {
                "what its threads do from now on is remembered".to_owned()
            }
        )
    } else {
        format!(
            "Memory off for {}: what is remembered of its {threads} threads is forgotten, and nothing more is kept across them.",
            project.name
        )
    };
    let title = format!(
        "Memory {} for {}?",
        if a.on { "on" } else { "off" },
        project.name
    );
    let part = NewPart {
        id: None,
        spec: PartSpec::Change {
            of: Some(ChangeOf::Memory {
                project: project.id.clone(),
                on: a.on,
                from_start: a.from_start,
                forgets,
            }),
            before: if a.on {
                "Memory off".into()
            } else {
                "Memory on".into()
            },
            after: after.clone(),
        },
        required: true,
        recommended: None,
        on: None,
        blocks: super::native_ask_blocks::memory(&project.name, a.on, a.from_start, threads, &after),
        when: None,
    };
    Ok((title, part))
}

/// A memory switch is answered: a yes switches it in the same step, and the
/// answer has been used. In an ask whose parts go together (a bundle from
/// `settings.propose`), nothing is switched until every required part is
/// answered, then each switch said yes to is; and none when the bundle's
/// settings will be stopped whole (`setting::together_lapses`).
pub(crate) fn answered(ctx: &mut Ctx, ask: &mut Ask, part: &str, value: &AnswerValue) -> R<()> {
    let Some(at) = ask.parts.iter().position(|p| p.id == part) else {
        return Ok(());
    };
    if ask.together {
        if !super::setting::together_ready(ask) || super::setting::together_lapses(ctx, ask)? {
            return Ok(());
        }
        let yeses: Vec<usize> = ask
            .parts
            .iter()
            .enumerate()
            .filter(|(_, p)| change(&p.spec).is_some() && p.answer.as_ref().is_some_and(|given| given.value == AnswerValue::Yes && given.used.is_none()))
            .map(|(at, _)| at)
            .collect();
        for at in yeses {
            switch_answered(ctx, ask, at)?;
        }
        return Ok(());
    }
    if change(&ask.parts[at].spec).is_none() || *value != AnswerValue::Yes {
        return Ok(());
    }
    switch_answered(ctx, ask, at)
}

/// The memory switch at `at`, said yes to: made, and its answer used.
fn switch_answered(ctx: &mut Ctx, ask: &mut Ask, at: usize) -> R<()> {
    let Some((project, on, from_start)) = change(&ask.parts[at].spec).map(|(project, on, from_start)| (project.clone(), on, from_start)) else {
        return Ok(());
    };
    let forgets = match &ask.parts[at].spec {
        PartSpec::Change {
            of: Some(ChangeOf::Memory { forgets, .. }),
            ..
        } => *forgets,
        _ => 0,
    };
    let mut row: Project = ctx.need(project.as_str())?;
    if let Some(given) = &mut ask.parts[at].answer {
        given.used = Some(ctx.now);
    }
    if row.settings.memory.on != on {
        switch(ctx, &mut row, on, from_start, forgets)?;
    }
    Ok(())
}

/// A project's memory filters: soft defaults, so set at once and never
/// asked. They leave memory on or off as it is.
pub(crate) fn set_filters(ctx: &mut Ctx, a: &ProjectSetMemoryFilters) -> R<Output> {
    let mut project: Project = ctx.need(a.project.as_str())?;
    if a.default_excluded.is_none() && a.interests.is_none() {
        return crate::ctx::invalid("give `default_excluded`, `interests` or both");
    }
    let mut memory = project.settings.memory.clone();
    if let Some(excluded) = a.default_excluded {
        memory.default_excluded = excluded;
    }
    if let Some(asked) = &a.interests {
        // The project itself is always looked in: naming it says nothing.
        let mut projects: Vec<ProjectId> = Vec::new();
        for named in &asked.projects {
            if *named == project.id || projects.contains(named) {
                continue;
            }
            let _: Project = ctx.need(named.as_str())?;
            projects.push(named.clone());
        }
        // `only` with none named is the project alone; `except` with none,
        // everything.
        memory.interests = match asked.mode {
            InterestMode::All => MemoryInterests::default(),
            mode => MemoryInterests { mode, projects, projectless: asked.projectless },
        };
    }
    if memory == project.settings.memory {
        return Ok(Output::Skipped { reason: "it is already so".into() });
    }
    project.settings.memory = memory;
    ctx.put(&mut project)?;
    ctx.emit(
        EventKind::ProjectMemoryFiltersSet,
        ctx::row_ref(&project),
        json!({ "default_excluded": project.settings.memory.default_excluded, "interests": project.settings.memory.interests, "by": ctx.actor }),
    );
    Ok(Output::Done)
}
