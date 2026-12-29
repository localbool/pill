//! The skills and MCP servers the hub keeps for the workspace
//! (`skill.*`, `mcp_server.*`; `architecture/centralized-skills-and-mcp`).
//!
//! The record keeps what they are and who may use them where; never a
//! skill's bytes (the hub keeps them by their hash and fills in `kept`)
//! nor an MCP server's secret values (the hub keeps them under
//! `mcp/<id>/` and the row names them). A command that still carries
//! either is refused here: it did not come through the hub.

use pill_proto::*;
use rusqlite::types::Value as Sql;
use serde_json::json;

use crate::ctx::{self, invalid, Ctx, R};

fn skipped(reason: &str) -> R<Output> {
    Ok(Output::Skipped { reason: reason.into() })
}

fn created<T: ctx::Stored>(row: &T) -> Output {
    Output::Created { row: ctx::row_ref(row) }
}

/// A policy as kept: its projects and nodes each once, in order. Each one
/// it adds to `before` (what is kept now; none for a new row) must be one
/// the record has: a project, a node paired and not revoked that is a
/// machine of its own (a node in a provider's sandbox is reached as that
/// sandbox, by `sandboxes`). Anything unknown it adds is refused rather
/// than kept, so a policy never names what it cannot be held to; one it
/// keeps from before (a node revoked since) is no reason to refuse it, so
/// the same policy sent again with `on: false` always turns it off.
fn access_checked(ctx: &Ctx, policy: AccessPolicy, before: Option<&AccessPolicy>) -> R<AccessPolicy> {
    let policy = policy.normalized();
    for project in policy.projects().iter().filter(|p| !before.is_some_and(|b| b.projects().contains(p))) {
        if ctx.get::<Project>(project.as_str())?.is_none() {
            return invalid(format!("no project {project}"));
        }
    }
    for node in policy.nodes().iter().filter(|n| !before.is_some_and(|b| b.nodes().contains(n))) {
        match ctx.get::<Node>(node.as_str())? {
            Some(row) if row.revoked => return invalid(format!("the node {node} is revoked")),
            Some(row) if row.sandbox.is_some() => return invalid(format!("{node} runs in a sandbox: a sandbox is reached by `sandboxes`, not by naming its node")),
            Some(_) => {}
            None => return invalid(format!("no node {node}")),
        }
    }
    Ok(policy)
}

// ------------------------------------------------------------------ skills

fn need_skill(ctx: &Ctx, id: &SkillId) -> R<SkillRow> {
    ctx.need::<SkillRow>(id.as_str())
}

/// A slug no other live skill has.
fn free_slug(ctx: &Ctx, slug: &str, except: Option<&SkillId>) -> R<()> {
    let params = [Sql::Text(slug.to_owned()), Sql::Text(except.map(|id| id.to_string()).unwrap_or_default())];
    if ctx.count(RowKind::Skill, "slug = ? AND id <> ?", &params)? > 0 {
        return invalid(format!("a skill named `{slug}` is kept already"));
    }
    Ok(())
}

/// The files the hub kept, in path order, and their total: refused when
/// they are no whole bundle (`skill_bundle_check`).
fn bundle(mut files: Vec<SkillFileEntry>) -> R<(Vec<SkillFileEntry>, u64)> {
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let total = skill_bundle_check(&files).or_else(invalid)?;
    Ok((files, total))
}

/// Refused when a command still carries files' bytes: only the hub keeps
/// them, and fills in `kept`.
fn not_carried(files: &[SkillFileInput]) -> R<()> {
    if !files.is_empty() {
        return invalid("a skill's files are kept by the hub: send them through it");
    }
    Ok(())
}

pub(crate) fn skill_create(ctx: &mut Ctx, a: &SkillCreate) -> R<Output> {
    not_carried(&a.files)?;
    let slug = skill_slug_check(&a.slug).or_else(invalid)?;
    let name = skill_name_check(&a.name).or_else(invalid)?;
    let description = skill_description_check(a.description.as_deref().unwrap_or_default()).or_else(invalid)?;
    if a.kept.is_empty() {
        return invalid(format!("send the skill's files, `{SKILL_MD}` among them"));
    }
    let (files, total_bytes) = bundle(a.kept.clone())?;
    free_slug(ctx, &slug, None)?;
    if ctx.count(RowKind::Skill, "1 = 1", &[])? >= SKILLS_MOST as i64 {
        return invalid(format!("the workspace keeps at most {SKILLS_MOST} skills"));
    }
    let access = access_checked(ctx, a.access.clone().unwrap_or_else(AccessPolicy::open), None)?;
    let mut row = SkillRow {
        id: ctx.new_id(RowKind::Skill, &a.id)?,
        slug,
        name,
        description,
        on: a.on.unwrap_or(true),
        access,
        bundle_hash: skill_bundle_hash(&files),
        files,
        total_bytes,
        version: 1,
        updated_at: ctx.now,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::SkillCreated,
        ctx::row_ref(&row),
        json!({ "skill": row.id, "slug": row.slug, "version": row.version, "files": row.files.len(), "total_bytes": row.total_bytes, "by": ctx.actor }),
    );
    Ok(created(&row))
}

pub(crate) fn skill_update(ctx: &mut Ctx, a: &SkillUpdate) -> R<Output> {
    let mut row = need_skill(ctx, &a.id)?;
    let mut changed = Vec::new();
    if let Some(slug) = &a.slug {
        let slug = skill_slug_check(slug).or_else(invalid)?;
        if slug != row.slug {
            free_slug(ctx, &slug, Some(&row.id))?;
            row.slug = slug;
            changed.push("slug");
        }
    }
    if let Some(name) = &a.name {
        let name = skill_name_check(name).or_else(invalid)?;
        if name != row.name {
            row.name = name;
            changed.push("name");
        }
    }
    if let Some(description) = &a.description {
        let description = skill_description_check(description).or_else(invalid)?;
        if description != row.description {
            row.description = description;
            changed.push("description");
        }
    }
    if let Some(on) = a.on.filter(|on| *on != row.on) {
        row.on = on;
        changed.push("on");
    }
    if let Some(access) = &a.access {
        let access = access_checked(ctx, access.clone(), Some(&row.access))?;
        if access != row.access {
            row.access = access;
            changed.push("access");
        }
    }
    skill_changed(ctx, row, changed)
}

pub(crate) fn skill_set_access(ctx: &mut Ctx, a: &SkillSetAccess) -> R<Output> {
    skill_update(ctx, &SkillUpdate { id: a.id.clone(), slug: None, name: None, description: None, on: a.on, access: Some(a.access.clone()) })
}

fn skill_changed(ctx: &mut Ctx, mut row: SkillRow, changed: Vec<&str>) -> R<Output> {
    if changed.is_empty() {
        return skipped("the skill is that already");
    }
    row.version = row.version.saturating_add(1);
    ctx.put(&mut row)?;
    ctx.emit(EventKind::SkillUpdated, ctx::row_ref(&row), json!({ "skill": row.id, "slug": row.slug, "version": row.version, "changed": changed, "by": ctx.actor }));
    Ok(Output::Done)
}

pub(crate) fn skill_put_files(ctx: &mut Ctx, a: &SkillPutFiles) -> R<Output> {
    not_carried(&a.upserts)?;
    let mut row = need_skill(ctx, &a.id)?;
    // The description anew, from the `SKILL.md` sent (the hub's to fill):
    // left out, it stays as it is.
    let description = match a.description.as_deref() {
        Some(said) => Some(skill_description_check(said).or_else(invalid)?).filter(|said| *said != row.description),
        None => None,
    };
    let files = skill_files_merged(&row.files, &a.kept, &a.deletes, a.replace_all).or_else(invalid)?;
    let (files, total_bytes) = bundle(files)?;
    let bundle_hash = skill_bundle_hash(&files);
    if bundle_hash == row.bundle_hash && description.is_none() {
        return skipped("the skill holds those files already");
    }
    // What changed, as `skill.updated` says it.
    let mut changed = Vec::new();
    if bundle_hash != row.bundle_hash {
        changed.push("files");
    }
    if let Some(description) = description {
        row.description = description;
        changed.push("description");
    }
    row.files = files;
    row.total_bytes = total_bytes;
    row.bundle_hash = bundle_hash;
    row.version = row.version.saturating_add(1);
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::SkillFilesPut,
        ctx::row_ref(&row),
        json!({ "skill": row.id, "version": row.version, "bundle_hash": row.bundle_hash, "files": row.files.len(), "total_bytes": row.total_bytes, "changed": changed, "by": ctx.actor }),
    );
    Ok(Output::Done)
}

pub(crate) fn skill_delete(ctx: &mut Ctx, a: &SkillDelete) -> R<Output> {
    let row = need_skill(ctx, &a.id)?;
    ctx.remove(RowKind::Skill, row.id.as_str())?;
    ctx.emit(EventKind::SkillDeleted, ctx::row_ref(&row), json!({ "skill": row.id, "slug": row.slug, "by": ctx.actor }));
    Ok(Output::Done)
}

// ------------------------------------------------------------- MCP servers
//
// The owner's alone: a server is a command run on one of the workspace's
// machines, or an address reached from there, with the secrets kept for it.

fn need_server(ctx: &Ctx, id: &McpServerId) -> R<McpServerRow> {
    ctx.need::<McpServerRow>(id.as_str())
}

/// A name no other live MCP server has.
fn free_name(ctx: &Ctx, name: &str, except: Option<&McpServerId>) -> R<()> {
    let params = [Sql::Text(name.to_owned()), Sql::Text(except.map(|id| id.to_string()).unwrap_or_default())];
    if ctx.count(RowKind::McpServer, "name = ? AND id <> ?", &params)? > 0 {
        return invalid(format!("an MCP server named `{name}` is kept already"));
    }
    Ok(())
}

/// A node that hosts MCP servers: one of the workspace's own machines,
/// paired and not revoked, never a cloud sandbox's.
fn host_checked(ctx: &Ctx, node: &NodeId) -> R<()> {
    match ctx.get::<Node>(node.as_str())? {
        Some(row) if row.revoked => invalid(format!("the node {node} is revoked")),
        Some(row) if row.sandbox.is_some() => invalid("an MCP server runs on one of the workspace's own machines, not in a sandbox"),
        Some(row) if row.agent_managed.is_some() => invalid("an MCP server runs on one of the workspace's own machines, never on an Agent-Managed server"),
        Some(_) => Ok(()),
        None => invalid(format!("no node {node}")),
    }
}

/// The secrets as kept: by name and kept secret alone, each its server's
/// own (`mcp_secrets_check`). One still carrying its value did not come
/// through the hub.
fn secrets_checked(id: &McpServerId, transport: &McpTransport, secrets: &[SecretName]) -> R<Vec<SecretName>> {
    if secrets.iter().any(|secret| secret.value.is_some()) {
        return invalid("a secret's value is kept by the hub: paste it through it");
    }
    mcp_secrets_check(id, transport, secrets).or_else(invalid)?;
    Ok(secrets.iter().map(|secret| SecretName { name: secret.name.trim().to_owned(), secret_ref: secret.secret_ref.clone(), value: None }).collect())
}

/// Whether `new` lets in nothing `old` does not. Everywhere is not all
/// there is: `AudienceScope::All` leaves out sealed projects, and every node
/// leaves out Agent-Managed servers, so naming one of those is wider.
fn access_within(ctx: &Ctx, new: &AccessPolicy, old: &AccessPolicy) -> R<bool> {
    let audience = match (&new.audience, &old.audience) {
        (AudienceScope::All, AudienceScope::All) => true,
        (AudienceScope::All, AudienceScope::Scoped { .. }) => false,
        (AudienceScope::Scoped { projects, .. }, AudienceScope::All) => {
            // Each one is there (`access_checked`): none was named before.
            let mut open = true;
            for project in projects {
                open &= super::assistant::open_work_on(ctx.conn, Some(project))?;
            }
            open
        }
        (AudienceScope::Scoped { projects, assistant }, AudienceScope::Scoped { projects: before, assistant: assistant_before }) => {
            projects.iter().all(|p| before.contains(p)) && (!assistant || *assistant_before)
        }
    };
    let (nodes, sandboxes, vms) = runtime_parts(&new.runtime);
    let (nodes_before, sandboxes_before, vms_before) = runtime_parts(&old.runtime);
    let nodes = match (nodes, nodes_before) {
        (NodeScope::None, _) | (NodeScope::All, NodeScope::All) => true,
        (NodeScope::All, NodeScope::None | NodeScope::Specific { .. }) => false,
        (NodeScope::Specific { nodes }, NodeScope::None) => nodes.is_empty(),
        (NodeScope::Specific { nodes }, NodeScope::Specific { nodes: before }) => nodes.iter().all(|n| before.contains(n)),
        (NodeScope::Specific { nodes }, NodeScope::All) => {
            let mut own = true;
            for node in nodes {
                own &= ctx.get::<Node>(node.as_str())?.is_some_and(|row| row.agent_managed.is_none());
            }
            own
        }
    };
    Ok(audience && nodes && (!sandboxes || sandboxes_before) && (!vms || vms_before))
}

/// Its nodes, sandboxes and VMs: everywhere is every one of them, as
/// `AccessPolicy::runtime_allows` reads it.
fn runtime_parts(runtime: &RuntimeScope) -> (&NodeScope, bool, bool) {
    match runtime {
        RuntimeScope::All => (&NodeScope::All, true, true),
        RuntimeScope::Scoped { nodes, sandboxes, vms } => (nodes, *sandboxes, *vms),
    }
}

fn secret_names(secrets: &[SecretName]) -> Vec<&str> {
    secrets.iter().map(|secret| secret.name.as_str()).collect()
}

fn transport_kind(transport: &McpTransport) -> &'static str {
    match transport {
        McpTransport::Stdio { .. } => "stdio",
        McpTransport::Http { .. } => "http",
    }
}

pub(crate) fn mcp_server_add(ctx: &mut Ctx, a: &McpServerAdd) -> R<Output> {
    ctx.owner("mcp_server.add", "adds an MCP server")?;
    let name = mcp_server_name_check(&a.name).or_else(invalid)?;
    free_name(ctx, &name, None)?;
    if ctx.count(RowKind::McpServer, "1 = 1", &[])? >= MCP_SERVERS_MOST as i64 {
        return invalid(format!("the workspace keeps at most {MCP_SERVERS_MOST} MCP servers"));
    }
    host_checked(ctx, &a.host_node)?;
    let transport = mcp_transport_check(&a.transport).or_else(invalid)?;
    let id: McpServerId = ctx.new_id(RowKind::McpServer, &a.id)?;
    let secrets = secrets_checked(&id, &transport, &a.secrets)?;
    let access = access_checked(ctx, a.access.clone().unwrap_or_else(|| AccessPolicy::host_only(&a.host_node)), None)?;
    let mut row = McpServerRow {
        id,
        name,
        host_node: a.host_node.clone(),
        transport,
        secrets,
        on: a.on.unwrap_or(true),
        access,
        status: McpServerStatus::Unchecked,
        last_checked: None,
        tool_count: None,
        error: None,
        updated_at: ctx.now,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::McpServerAdded,
        ctx::row_ref(&row),
        json!({ "server": row.id, "name": row.name, "host_node": row.host_node, "transport": transport_kind(&row.transport), "secrets": secret_names(&row.secrets), "by": ctx.actor }),
    );
    Ok(created(&row))
}

pub(crate) fn mcp_server_update(ctx: &mut Ctx, a: &McpServerUpdate) -> R<Output> {
    ctx.owner("mcp_server.update", "changes an MCP server")?;
    let mut row = need_server(ctx, &a.id)?;
    let was_on = row.on;
    let mut changed = Vec::new();
    if let Some(name) = &a.name {
        let name = mcp_server_name_check(name).or_else(invalid)?;
        if name != row.name {
            free_name(ctx, &name, Some(&row.id))?;
            row.name = name;
            changed.push("name");
        }
    }
    if let Some(host) = a.host_node.as_ref().filter(|host| **host != row.host_node) {
        host_checked(ctx, host)?;
        // Left at its default (its host alone), it follows its host.
        if a.access.is_none() && row.access == AccessPolicy::host_only(&row.host_node) {
            row.access = AccessPolicy::host_only(host);
            changed.push("access");
        }
        row.host_node = host.clone();
        changed.push("host_node");
    }
    if let Some(transport) = &a.transport {
        let transport = mcp_transport_check(transport).or_else(invalid)?;
        if transport != row.transport {
            row.transport = transport;
            changed.push("transport");
        }
    }
    // Checked against the transport as it is now, given or not: a secret
    // named as a variable is no header's.
    if a.transport.is_some() || a.secrets.is_some() {
        let secrets = secrets_checked(&row.id, &row.transport, a.secrets.as_deref().unwrap_or(&row.secrets))?;
        if secrets != row.secrets {
            row.secrets = secrets;
            changed.push("secrets");
        }
    }
    if let Some(on) = a.on.filter(|on| *on != row.on) {
        row.on = on;
        changed.push("on");
    }
    let mut widened = false;
    if let Some(access) = &a.access {
        let access = access_checked(ctx, access.clone(), Some(&row.access))?;
        if access != row.access {
            widened = !access_within(ctx, &access, &row.access)?;
            row.access = access;
            changed.push("access");
        }
    }
    // One kept from before a check was made stricter is still turned off,
    // renamed or narrowed. It is checked whole, as it is now, before it is
    // edited, turned on, moved, or on for more than it was.
    let turned_on = row.on && !was_on;
    if a.transport.is_some() || a.secrets.is_some() || turned_on || changed.contains(&"host_node") || (row.on && widened) {
        mcp_transport_check(&row.transport).or_else(invalid)?;
        secrets_checked(&row.id, &row.transport, &row.secrets)?;
    }
    if changed.is_empty() {
        return skipped("the MCP server is that already");
    }
    // What was found of it no longer holds once it runs elsewhere or
    // otherwise.
    if changed.iter().any(|c| matches!(*c, "host_node" | "transport" | "secrets")) {
        row.status = McpServerStatus::Unchecked;
        row.last_checked = None;
        row.tool_count = None;
        row.error = None;
    }
    ctx.put(&mut row)?;
    ctx.emit(EventKind::McpServerUpdated, ctx::row_ref(&row), json!({ "server": row.id, "name": row.name, "changed": changed, "by": ctx.actor }));
    Ok(Output::Done)
}

pub(crate) fn mcp_server_set_access(ctx: &mut Ctx, a: &McpServerSetAccess) -> R<Output> {
    ctx.owner("mcp_server.set_access", "says who gets an MCP server")?;
    mcp_server_update(ctx, &McpServerUpdate { id: a.id.clone(), name: None, host_node: None, transport: None, secrets: None, on: a.on, access: Some(a.access.clone()) })
}

/// `mcp_server.test`: tried by the hub on the server's host node, and what
/// it found kept here (`result`, filled by the hub alone: the hub refuses a
/// caller's own). Without one, nothing was tried: refused. Its status, tool
/// count and error are kept as found, and when.
pub(crate) fn mcp_server_test(ctx: &mut Ctx, a: &McpServerTest) -> R<Output> {
    ctx.owner("mcp_server.test", "tries an MCP server")?;
    let Some(found) = &a.result else {
        return invalid("an MCP server is tried by the hub on its host node");
    };
    let mut row = need_server(ctx, &a.id)?;
    // Read by every screen the row reaches: no control character but a
    // line break or a tab, and no longer than any text of a server's.
    let error = found
        .error
        .as_deref()
        .map(|error| error.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).take(MCP_TEXT_MOST).collect::<String>())
        .map(|error| error.trim().to_owned())
        .filter(|error| !error.is_empty());
    // Only a ready server says how many tools it has.
    let tool_count = if found.status == McpServerStatus::Ok { found.tool_count } else { None };
    row.status = found.status;
    row.tool_count = tool_count;
    row.error = error;
    row.last_checked = Some(ctx.now);
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::McpServerUpdated,
        ctx::row_ref(&row),
        json!({ "server": row.id, "name": row.name, "changed": ["status"], "status": row.status, "tool_count": row.tool_count, "by": ctx.actor }),
    );
    Ok(Output::Done)
}

pub(crate) fn mcp_server_remove(ctx: &mut Ctx, a: &McpServerRemove) -> R<Output> {
    ctx.owner("mcp_server.remove", "removes an MCP server")?;
    let row = need_server(ctx, &a.id)?;
    ctx.remove(RowKind::McpServer, row.id.as_str())?;
    ctx.emit(EventKind::McpServerRemoved, ctx::row_ref(&row), json!({ "server": row.id, "name": row.name, "by": ctx.actor }));
    Ok(Output::Done)
}
