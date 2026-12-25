//! What threads' file tools reach on the workspace's machines
//! ([`FolderAccessMode`]): the workspace's word, a machine's own, a
//! project's own and a project's on one machine
//! ([`pill_proto::effective_folder_access`]). Each is the member's: a
//! thread's call asks him whatever the turn
//! (`pill_proto::hard_floor_always_asked`), and no one answers for him
//! (`pill_proto::members_own_change`).

use pill_proto::command::{JobStart, NodeSetFolderAccess, ProjectSetFolderAccess, SetFolderAccess};
use pill_proto::targets::{ExecTarget, TargetKind};
use pill_proto::{effective_folder_access, path_within, Command, EventKind, FolderAccessMode, Node, NodeId, Output, Project, ProjectId, ProjectMachineFolderAccess, ProjectSettings, Place, Rejected, RowKind, RowRef, Thread, ThreadAllowPaths, ThreadId, ThreadOrigin, Workspace, WORKSPACE_KEY};
use serde_json::json;

use crate::ctx::{self, invalid, no, not_allowed, Ctx, Stop, R};

fn already() -> R<Output> {
    Ok(Output::Skipped { reason: "it is set that way already".into() })
}

/// `workspace.set_folder_access`.
pub(crate) fn set_workspace(ctx: &mut Ctx, a: &SetFolderAccess) -> R<Output> {
    ctx.member("workspace.set_folder_access")?;
    let mut row: Workspace = ctx.need(WORKSPACE_KEY)?;
    if row.folder_access == a.mode {
        return already();
    }
    row.folder_access = a.mode;
    ctx.put(&mut row)?;
    ctx.emit(EventKind::WorkspaceFolderAccessSet, ctx::row_ref(&row), json!({ "mode": a.mode }));
    Ok(Output::Done)
}

/// `node.set_folder_access`: only a machine of the workspace's has one, as
/// remote commands do. A cloud sandbox and an Agent-Managed server are the
/// agents' own.
pub(crate) fn set_node(ctx: &mut Ctx, a: &NodeSetFolderAccess) -> R<Output> {
    ctx.member("node.set_folder_access")?;
    let mut row: Node = ctx.need(a.node.as_str())?;
    if row.revoked {
        return invalid(format!("{} is revoked", row.name));
    }
    if !row.is_machine() {
        return invalid(format!("{} is not a machine of the workspace: folder access is set only on its machines", row.name));
    }
    if row.folder_access == a.mode {
        return already();
    }
    row.folder_access = a.mode;
    ctx.put(&mut row)?;
    ctx.emit(EventKind::NodeFolderAccessSet, ctx::row_ref(&row), json!({ "mode": a.mode }));
    Ok(Output::Done)
}

/// `project.set_folder_access`: the project's own, or with `node` its own
/// on that machine, kept by machine, each once.
pub(crate) fn set_project(ctx: &mut Ctx, a: &ProjectSetFolderAccess) -> R<Output> {
    ctx.member("project.set_folder_access")?;
    let mut row: Project = ctx.need(a.project.as_str())?;
    match &a.node {
        None => {
            if row.settings.folder_access == a.mode {
                return already();
            }
            row.settings.folder_access = a.mode;
        }
        Some(node) => {
            let had = row.settings.folder_access_machines.clone();
            machine_ok(ctx, &had, node, None)?;
            let mut now: Vec<ProjectMachineFolderAccess> = had.iter().filter(|own| &own.node != node).cloned().collect();
            now.extend(a.mode.map(|mode| ProjectMachineFolderAccess { node: node.clone(), mode }));
            now.sort_by(|a, b| a.node.as_str().cmp(b.node.as_str()));
            if now == had {
                return already();
            }
            row.settings.folder_access_machines = now;
        }
    }
    ctx.put(&mut row)?;
    ctx.emit(EventKind::ProjectFolderAccessSet, ctx::row_ref(&row), json!({ "node": a.node, "mode": a.mode }));
    Ok(Output::Done)
}

/// Whether a project's folder access may name `node`: one of the
/// workspace's machines, or one it is told apart on already (so one revoked
/// since may be cleared), as `project::sent_folder_machines_ok` holds a
/// folder's. For a thread's call (`asker`) also one its work reaches,
/// whatever the project holds: one it does not reach, sealed off, revoked
/// or not there is refused in the same words, so no thread learns of a
/// machine it may not see.
fn machine_ok(ctx: &Ctx, had: &[ProjectMachineFolderAccess], node: &NodeId, asker: Option<&Thread>) -> R<()> {
    let refused = || invalid("that machine is not one of the workspace's: name another, or none for every machine");
    let machine = ctx.get::<Node>(node.as_str())?.is_some_and(|node| node.is_machine());
    let Some(row) = asker else {
        return if machine || had.iter().any(|own| &own.node == node) { Ok(()) } else { refused() };
    };
    if !machine {
        return refused();
    }
    match super::targets::check_for_thread(ctx, &ExecTarget::Node { node: node.clone() }, row) {
        Ok(()) => Ok(()),
        Err(Stop::No(_)) => refused(),
        Err(other) => Err(other),
    }
}

/// What a thread's folder access change, or its asking for more folders
/// (`thread.allow_paths`), must be, before the member is asked and again on
/// his yes: never one in an Isolated VM, nor a change of a contact's
/// conversation's, and naming only a machine its work reaches (checked
/// before anything is asked, in the words of one not there). Any other
/// command: nothing to check.
pub(crate) fn seen(ctx: &Ctx, row: &Thread, command: &Command) -> R<()> {
    let grant = matches!(command, Command::ThreadAllowPaths(_));
    if !grant && !matches!(command, Command::WorkspaceSetFolderAccess(_) | Command::NodeSetFolderAccess(_) | Command::ProjectSetFolderAccess(_)) {
        return Ok(());
    }
    if !grant && row.contact_conversation() {
        return not_allowed("A contact's conversation does not ask for folder access");
    }
    if super::targets::in_isolated_vm(ctx, row)? {
        return not_allowed("This thread runs in an Isolated VM: it asks for nothing on the machine outside it");
    }
    let not_there = |node: &NodeId, checked: R<()>| match checked {
        Err(Stop::No(_)) => no(Rejected::NotFound { row: RowRef::new(RowKind::Node, node.as_str()) }),
        other => other,
    };
    match command {
        Command::NodeSetFolderAccess(a) => not_there(&a.node, machine_ok(ctx, &[], &a.node, Some(row))),
        // Any machine its work reaches, its project's own Agent-Managed
        // server among them.
        Command::ThreadAllowPaths(ThreadAllowPaths { node: Some(node), .. }) => {
            not_there(node, super::targets::check_for_thread(ctx, &ExecTarget::Node { node: node.clone() }, row))
        }
        Command::ProjectSetFolderAccess(ProjectSetFolderAccess { node: Some(node), .. }) => machine_ok(ctx, &[], node, Some(row)),
        _ => Ok(()),
    }
}

fn mode_words(mode: Option<FolderAccessMode>) -> String {
    mode.map_or("Inherited", FolderAccessMode::words).to_owned()
}

/// The ask for a folder access change in plain words: its title, and what
/// it is now and would be. A machine by its name, never its id.
pub(crate) fn words(ctx: &Ctx, command: &Command) -> R<Option<(String, String, String)>> {
    let named = |name: Option<String>, else_said: &str| name.map(|name| name.trim().to_owned()).filter(|name| !name.is_empty()).unwrap_or_else(|| else_said.to_owned());
    let (whose, had, wanted) = match command {
        Command::WorkspaceSetFolderAccess(a) => {
            let had = ctx.get::<Workspace>(WORKSPACE_KEY)?.map(|row| row.folder_access).unwrap_or_default();
            ("folder access on every machine".to_owned(), Some(had), Some(a.mode))
        }
        Command::NodeSetFolderAccess(a) => {
            let row = ctx.get::<Node>(a.node.as_str())?;
            let had = row.as_ref().and_then(|row| row.folder_access);
            (format!("folder access on {}", named(row.map(|row| row.name), "a machine")), had, a.mode)
        }
        Command::ProjectSetFolderAccess(a) => {
            let row = ctx.get::<Project>(a.project.as_str())?;
            let settings = row.as_ref().map(|row| &row.settings);
            let had = match &a.node {
                Some(node) => settings.and_then(|own| own.folder_access_on(node)),
                None => settings.and_then(|own| own.folder_access),
            };
            let on = match &a.node {
                Some(node) => format!(" on {}", super::project::machine_name(ctx, node)?),
                None => String::new(),
            };
            (format!("{}'s folder access{on}", named(row.map(|row| row.name), "a project")), had, a.mode)
        }
        _ => return Ok(None),
    };
    let (had, wanted) = (mode_words(had), mode_words(wanted));
    Ok(Some((format!("Change {whose} to {wanted}"), had, wanted)))
}

/// Whether `thread`, moved to project `to` (none: outside every project),
/// would reach folders on a machine of the workspace's that it is held from
/// where it is: every folder there, or one its new project sends there that
/// it was not allowed already.
pub(crate) fn widened_by_move(ctx: &Ctx, thread: &Thread, to: Option<&ProjectId>) -> R<bool> {
    let to = match to {
        Some(project) => ctx.get::<Project>(project.as_str())?.map(|project| project.settings),
        None => None,
    };
    for node in ctx.list::<Node>("1", &[])?.iter().filter(|node| node.is_machine()) {
        if !held(ctx, thread, Some(&node.id))? {
            continue;
        }
        if !held_in(ctx, to.as_ref(), Some(&node.id))? {
            return Ok(true);
        }
        let sent = to.as_ref().map(|to| pill_proto::sent_folder_paths_on_node(&to.sent.folders, Some(&node.id))).unwrap_or_default();
        if sent.is_empty() {
            continue;
        }
        let has = allowed_there(ctx, thread, &node.id)?;
        if sent.iter().any(|path| !path_within(path, &has)) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The folders `thread` may use on `node` where it is held to them: those
/// the member gave it there ([`pill_proto::folders_granted_on`]), and the
/// folder it works in where it runs on that very machine and was given it
/// ([`trusted_folder`]). The record's side of `hub::folder_access::allowed_on`,
/// by the same rules.
pub(crate) fn allowed_there(ctx: &Ctx, thread: &Thread, node: &NodeId) -> R<Vec<String>> {
    let project = match &thread.project {
        Some(project) => ctx.get::<Project>(project.as_str())?,
        None => None,
    };
    let line = seen_lineage(ctx, thread)?;
    let line: Vec<&str> = line.iter().map(String::as_str).collect();
    let mut out = pill_proto::folders_granted_on(thread, project.as_ref().map(|project| &project.settings), node, &line);
    if !in_cloud(ctx, thread)? && machine_of(ctx, thread)?.as_ref() == Some(node) {
        if let Some(folder) = trusted_folder(ctx, thread, 0)?.filter(|folder| !out.contains(folder)) {
            out.push(folder);
        }
    }
    Ok(out)
}

/// The machine `thread` runs on, else the one its place is on: none yet for
/// one that runs anywhere.
fn machine_of(ctx: &Ctx, thread: &Thread) -> R<Option<NodeId>> {
    Ok(match (&thread.node, &thread.place) {
        (Some(node), _) => Some(node.clone()),
        (None, Some(place)) => ctx.get::<Place>(place.as_str())?.and_then(|place| place.node),
        (None, None) => None,
    })
}

/// Whether the hub places `thread` in a cloud sandbox, whatever machine its
/// row still names from before.
fn in_cloud(ctx: &Ctx, thread: &Thread) -> R<bool> {
    Ok(super::targets::placed_target(ctx, thread)?.is_some_and(|target| target.kind() == TargetKind::Sandbox))
}

/// The threads whose folders in Pill's state `thread` may have been given
/// ([`super::item::workspace_lineage`]), but any it no longer sees across a
/// sealed wall.
fn seen_lineage(ctx: &Ctx, thread: &Thread) -> R<Vec<String>> {
    let mine = super::reach::reaching(ctx, thread)?;
    let mut seen = Vec::new();
    for id in super::item::workspace_lineage(ctx, thread)? {
        let sees = id == thread.id.as_str()
            || match ctx.get::<Thread>(&id)? {
                Some(other) => pill_proto::sees_thread(&mine, &super::reach::reaching(ctx, &other)?),
                None => false,
            };
        if sees {
            seen.push(id);
        }
    }
    Ok(seen)
}

/// The folder `thread` works in, when the member, the hub or its project's
/// Hive gave it, or it lies in one the thread that started it was given:
/// never one a thread named past its own. As `hub::file_write::trusted_folder`
/// reads it, a helper's in its starter's own folder in Pill's state too. What
/// a sandbox job may bring files back into, and what a thread held to folders
/// uses beside those it was allowed.
pub(crate) fn trusted_folder(ctx: &Ctx, thread: &Thread, depth: usize) -> R<Option<String>> {
    let Some(folder) = thread.folder.as_deref().filter(|folder| !folder.trim().is_empty()) else { return Ok(None) };
    let line = seen_lineage(ctx, thread)?;
    let line: Vec<&str> = line.iter().map(String::as_str).collect();
    let Some(folder) = pill_proto::task_paths_ok_of(&[folder.to_owned()], &line).ok().and_then(|mut paths| paths.pop()) else { return Ok(None) };
    if depth >= pill_proto::rows::HELPER_WALK_LIMIT {
        return Ok(None);
    }
    let trusted = match &thread.origin {
        ThreadOrigin::Member { .. } | ThreadOrigin::Hub { .. } => true,
        ThreadOrigin::Thread { thread: starter } => match ctx.get::<Thread>(starter.as_str())? {
            None => false,
            Some(starter) if !pill_proto::sees_thread(&super::reach::reaching(ctx, thread)?, &super::reach::reaching(ctx, &starter)?) => false,
            Some(starter) if starter.project.is_some() && starter.project == thread.project && super::job::is_hive(ctx, &starter)? => true,
            Some(starter) => {
                trusted_folder(ctx, &starter, depth + 1)?.is_some_and(|theirs| path_within(&folder, &[theirs]))
                    || (pill_proto::own_thread_workspace_path(&folder, starter.id.as_str()) && !super::ask::reads_only(ctx, &starter.id)?)
            }
        },
        _ => false,
    };
    Ok(trusted.then_some(folder))
}

/// Whether a job of `target`'s that `caller` starts may take `folder` off
/// the machine it is packed on without asking, as far as folder access
/// goes: where either is held to folders there, only one either was allowed
/// ([`allowed_there`]), or either's own in Pill's state. A thread whose
/// folders are a cloud sandbox's
/// ([`super::job::thread_in_cloud_sandbox`]) takes it off no machine; on no
/// machine yet, it is held to every one it may come to run on. As written:
/// where its links lead is the machine's to say (`hub::folder_access`'s
/// `upload_held`), before it is packed.
pub(crate) fn leaves_unasked(ctx: &Ctx, caller: &Thread, target: &Thread, folder: &str) -> R<bool> {
    if [caller, target].iter().any(|thread| pill_proto::own_thread_workspace_path(folder, thread.id.as_str())) {
        return Ok(true);
    }
    // Where its folders are, never where it is set to run next: one just
    // moved to a sandbox is packed on the machine it ran on until it runs
    // there.
    if super::job::thread_in_cloud_sandbox(ctx, target)? {
        return Ok(true);
    }
    let machines = match machine_of(ctx, target)? {
        Some(node) => vec![node],
        None => ctx.list::<Node>("1", &[])?.into_iter().filter(|node| node.is_machine()).map(|node| node.id).collect(),
    };
    for node in machines {
        if !held(ctx, caller, Some(&node))? && !held(ctx, target, Some(&node))? {
            continue;
        }
        if !path_within(folder, &allowed_there(ctx, caller, &node)?) && !path_within(folder, &allowed_there(ctx, target, &node)?) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Whether `command`, asked for by `asker`, is a job that would take a
/// folder off a machine past those folder access allows
/// ([`leaves_unasked`]): the member's alone to let out.
pub(crate) fn lets_folder_out(ctx: &Ctx, asker: Option<&ThreadId>, command: &Command) -> R<bool> {
    let Command::JobStart(JobStart { thread, sandbox: Some(sandbox), .. }) = command else { return Ok(false) };
    let Some(target) = ctx.get::<Thread>(thread.as_str())? else { return Ok(false) };
    let Some(folder) = super::job::folder_sent(&target, sandbox) else { return Ok(false) };
    let asker = asker.map(|asker| ctx.get::<Thread>(asker.as_str())).transpose()?.flatten();
    Ok(!leaves_unasked(ctx, asker.as_ref().unwrap_or(&target), &target, folder)?)
}

/// Whether `thread` is held to the folders it was allowed
/// ([`FolderAccessMode::FineGrained`]) on `node`, or with none on any
/// machine of the workspace's.
pub(crate) fn held(ctx: &Ctx, thread: &Thread, node: Option<&NodeId>) -> R<bool> {
    let project = match &thread.project {
        Some(project) => ctx.get::<Project>(project.as_str())?,
        None => None,
    };
    held_in(ctx, project.as_ref().map(|project| &project.settings), node)
}

/// [`held`], for the threads of a project (none: outside every project).
pub(crate) fn held_in(ctx: &Ctx, settings: Option<&ProjectSettings>, node: Option<&NodeId>) -> R<bool> {
    let workspace = ctx.get::<Workspace>(WORKSPACE_KEY)?.map(|row| row.folder_access).unwrap_or_default();
    let fine = |node: &Node| node.is_machine() && effective_folder_access(workspace, node, settings) == FolderAccessMode::FineGrained;
    Ok(match node {
        Some(node) => ctx.get::<Node>(node.as_str())?.as_ref().is_some_and(fine),
        None => ctx.list::<Node>("1", &[])?.iter().any(fine),
    })
}
