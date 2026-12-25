//! `snippet.save` and `snippet.remove` (C12): the prompt snippets the
//! composer's `/` list puts in. Who may touch which is `crate::snippet`'s
//! rule; a snippet kept from its caller is refused as one that is not
//! there.

use pill_proto::*;
use rusqlite::types::Value as Sql;
use serde_json::json;

use crate::ctx::{self, conflict, invalid, no, not_allowed, Ctx, R};
use crate::snippet::{live, may_touch, scope_for, writer_of, Caller};

/// Whether a live snippet of a place has a slug, another than one: read
/// along `idx_snippet_scope_slug`, whose terms it says.
const SLUG_TAKEN: &str = "COALESCE(project, '') = ?1 AND slug = ?2 AND slug != '' AND id != ?3";

/// The snippet `id` as `caller` may change it, else refused as not there.
fn seen(ctx: &Ctx, caller: &Caller, id: &SnippetId) -> R<SnippetRow> {
    let found = match ctx.get::<SnippetRow>(id.as_str())? {
        Some(found) if may_touch(ctx.conn, caller, &found)? => found,
        _ => return no(Rejected::not_found(RowRef::new(RowKind::Snippet, id.to_string()))),
    };
    if let Some(project) = &found.project {
        if let Some(project) = ctx.get::<Project>(project.as_str())? {
            live(&project)?;
        }
    }
    Ok(found)
}

/// Refuses a slug another live snippet of the same place answers to.
fn slug_free(ctx: &Ctx, project: Option<&ProjectId>, slug: &str, id: &str) -> R<()> {
    if slug.is_empty() {
        return Ok(());
    }
    let scope = project.map(|p| p.to_string()).unwrap_or_default();
    if ctx.count(RowKind::Snippet, SLUG_TAKEN, &[Sql::Text(scope), Sql::Text(slug.to_owned()), Sql::Text(id.to_owned())])? > 0 {
        return conflict(format!("another snippet here answers to `/{slug}` already: choose another `slug`"));
    }
    Ok(())
}

/// Refuses one snippet more where a place, or the workspace, is full.
fn room(ctx: &Ctx, project: Option<&ProjectId>) -> R<()> {
    let here = match project {
        Some(project) => ctx.count(RowKind::Snippet, "project = ?", &[Sql::Text(project.to_string())])?,
        None => ctx.count(RowKind::Snippet, "project IS NULL", &[])?,
    };
    if here >= SNIPPETS_PER_SCOPE_MOST {
        return invalid(format!("at most {SNIPPETS_PER_SCOPE_MOST} snippets are kept in one place: remove one first"));
    }
    if ctx.count(RowKind::Snippet, "1", &[])? >= SNIPPETS_MOST {
        return invalid(format!("the workspace keeps at most {SNIPPETS_MOST} snippets: remove one first"));
    }
    Ok(())
}

pub(crate) fn save(ctx: &mut Ctx, a: &SnippetSave) -> R<Output> {
    let caller = writer_of(ctx.conn, &ctx.actor)?;
    let title = snippet_title(&a.title).or_else(invalid)?;
    let body = snippet_body(&a.body).or_else(invalid)?;
    let slug = a.slug.as_deref().map(snippet_slug).transpose().or_else(invalid)?;
    let sources = super::retention::sources(&a.retention_sources)?;
    let Some(id) = &a.id else {
        let project = scope_for(ctx.conn, &caller, a.project.as_ref())?;
        let slug = slug.unwrap_or_default();
        slug_free(ctx, project.as_ref(), &slug, "")?;
        room(ctx, project.as_ref())?;
        let mut row = SnippetRow {
            id: ctx.id(),
            project,
            title,
            slug,
            body,
            created_at: ctx.now,
            updated_at: ctx.now,
            updated_by: ctx.actor.clone(),
            retention_sources: sources,
            rev: Revision::ZERO,
            created_rev: Revision::ZERO,
        };
        put(ctx, &mut row, true)?;
        return Ok(super::created(&row));
    };
    if let (Caller::Project { own, .. }, Some(named)) = (&caller, &a.project) {
        // As for a new one: another project is refused before anything is
        // looked for.
        if named != own {
            return not_allowed("a project's thread keeps its own project's snippets alone");
        }
    }
    let mut row = seen(ctx, &caller, id)?;
    if a.project.is_some() && a.project != row.project {
        return invalid("a snippet stays where it was saved: save a new one there, and remove this one");
    }
    let slug = slug.unwrap_or_else(|| row.slug.clone());
    if (&title, &slug, &body) == (&row.title, &row.slug, &row.body) {
        return Ok(Output::Skipped { reason: "it is already so".into() });
    }
    slug_free(ctx, row.project.as_ref(), &slug, row.id.as_str())?;
    // Whoever writes it anew, some of what it said may stand: it keeps
    // where it came from, and takes on where the new words did.
    row.retention_sources = merge_retention_sources(&row.retention_sources, &sources);
    (row.title, row.slug, row.body) = (title, slug, body);
    row.updated_at = ctx.now;
    row.updated_by = ctx.actor.clone();
    put(ctx, &mut row, false)?;
    Ok(Output::Done)
}

fn put(ctx: &mut Ctx, row: &mut SnippetRow, created: bool) -> R<()> {
    ctx.put(row)?;
    ctx.emit(EventKind::SnippetSaved, ctx::row_ref(&*row), json!({ "snippet": row.id, "project": row.project, "created": created, "by": ctx.actor }));
    Ok(())
}

pub(crate) fn remove(ctx: &mut Ctx, a: &SnippetRemove) -> R<Output> {
    let caller = writer_of(ctx.conn, &ctx.actor)?;
    let row = seen(ctx, &caller, &a.id)?;
    gone(ctx, row)?;
    Ok(Output::Done)
}

/// Lets a snippet go, its words first: a removed row stays as a marker with
/// its JSON, which no purge reaches.
fn gone(ctx: &mut Ctx, mut row: SnippetRow) -> R<()> {
    row.title.clear();
    row.slug.clear();
    row.body.clear();
    row.retention_sources.clear();
    row.updated_at = ctx.now;
    ctx.put(&mut row)?;
    ctx.remove(RowKind::Snippet, row.id.as_str())?;
    ctx.emit(EventKind::SnippetRemoved, ctx::row_ref(&row), json!({ "snippet": row.id, "project": row.project, "by": ctx.actor }));
    Ok(())
}

/// A snippet whose words came from a retention-bound integration, purged
/// (`hub.retention_purge`): removed as any is, its words first. Whether it
/// was there.
pub(crate) fn retention_purge(ctx: &mut Ctx, id: &str) -> R<bool> {
    let Some(row) = ctx.get::<SnippetRow>(id)? else { return Ok(false) };
    gone(ctx, row)?;
    Ok(true)
}
