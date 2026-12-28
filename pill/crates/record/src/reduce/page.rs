//! Pages: something to read in full, in a project or a thread, in versions:
//! a report, a plan, what an ask rests on. The record keeps each version's
//! title, who wrote it and where its content is kept (`blob`, as the hub
//! names it), never the content: the hub takes that out of the command,
//! keeps it, and hands it to clients and threads that read the page.

use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

use super::{created, named};
use crate::ctx::{self, conflict, invalid, not_allowed, Ctx, R};
use rusqlite::types::Value as Sql;

/// The content went to the record instead of the hub.
fn no_content(content: &Option<String>) -> R<()> {
    if content.is_some() {
        return invalid(
            "a page's content is kept by the hub, not the record: send it through the hub's way in",
        );
    }
    Ok(())
}

/// Where a version's content is kept: `sha256:` and the content's hash.
pub(crate) fn blob_ok(blob: &str) -> R<()> {
    let hex = blob.strip_prefix("sha256:").unwrap_or("");
    if hex.len() != 64
        || !hex
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return invalid("a page needs its content (`content`), or where the hub keeps it (`blob`, sha256: and 64 hex digits)");
    }
    Ok(())
}

/// A thread writes pages in its own thread or project; the member anywhere.
/// Only where it sees, too: a page's project must be there and one whose
/// work the thread sees (`sees_thread`, strict: so a straddler, which sees
/// no project's work, writes into none, its own included), and another
/// thread it names must be there, across no sealed wall, and not a
/// conversation the owner's assistant holds from it. A page of its own in
/// no project is always its own to write. A page of a hidden check-in the
/// hub has swept is written as it was while that worker was there: noted,
/// its notes addressed and given a version by its own project's threads
/// (`swept::sees_swept_hidden_worker`); none is ever made in one
/// ([`create`] needs its thread there).
fn may_write(ctx: &Ctx, project: Option<&ProjectId>, thread: Option<&ThreadId>) -> R<()> {
    const OWN_ONLY: &str = "a thread writes pages in its own thread or its own project";
    let Actor::Thread { thread: own } = &ctx.actor else {
        return Ok(());
    };
    let row: Thread = ctx.need(own.as_str())?;
    let mine = super::reach::reaching(ctx, &row)?;
    if let Some(project) = project {
        let seen = ctx.get::<Project>(project.as_str())?.is_some()
            && sees_thread(&mine, &super::reach::of_work(ctx, Some(project))?);
        if !seen {
            return not_allowed(OWN_ONLY);
        }
    }
    if thread == Some(own) {
        return Ok(());
    }
    if let Some(target) = thread {
        let seen = match ctx.get::<Thread>(target.as_str())? {
            Some(other) => {
                sees_thread(&mine, &super::reach::reaching(ctx, &other)?)
                    && !super::assistant::holds_from(ctx.conn, own, &other)?
            }
            None => super::swept::sees_swept_hidden_worker(ctx.conn, Some(own), &mine, target)?.is_some(),
        };
        if !seen {
            return not_allowed(OWN_ONLY);
        }
    }
    match (project, &row.project) {
        (Some(project), Some(own_project)) if project == own_project => Ok(()),
        _ => not_allowed(OWN_ONLY),
    }
}

pub(crate) fn create(ctx: &mut Ctx, a: &PageCreate) -> R<Output> {
    no_content(&a.content)?;
    named(&a.title, "a page's title")?;
    blob_ok(&a.blob)?;
    // A thread's page is in that thread, and its project, unless it says.
    let thread = match (&a.thread, &ctx.actor) {
        (Some(thread), _) => Some(thread.clone()),
        (None, Actor::Thread { thread }) if a.project.is_none() => Some(thread.clone()),
        _ => None,
    };
    // A straddler (`setting::straddles`) writes in no project, its own
    // included: its own project, named or inherited from its thread, reads
    // as one that is not there, not as one it may not write in. (Another
    // thread it names is refused as not there by `setting::guard`.)
    let quarantined = match &ctx.actor {
        Actor::Thread { thread: caller } => match ctx.get::<Thread>(caller.as_str())? {
            Some(me) => super::reach::straddles_at(&me, ctx)?,
            None => false,
        },
        _ => false,
    };
    let mut project = a.project.clone();
    if let Some(thread) = &thread {
        let row: Thread = ctx.need(thread.as_str())?;
        match (&project, &row.project) {
            (None, Some(of)) => project = Some(of.clone()),
            (Some(given), Some(of)) if given != of => {
                return invalid("the page's thread is in another project");
            }
            _ => {}
        }
    }
    if let (true, Some(project)) = (quarantined, &project) {
        return ctx::no(Rejected::NotFound { row: RowRef::new(RowKind::Project, project.as_str()) });
    }
    if let Some(project) = &project {
        ctx.need::<Project>(project.as_str())?;
    }
    if project.is_none() && thread.is_none() {
        return invalid("a page is in a project or a thread");
    }
    may_write(ctx, project.as_ref(), thread.as_ref())?;
    // Where its first version's words came from (the hub's stamp): on the
    // version and on the page, which a purge finds it by.
    let sources = super::retention::sources(&a.retention_sources)?;
    let mut row = Page {
        retention_sources: sources.clone(),
        id: ctx.new_id(RowKind::Page, &a.id)?,
        project,
        thread,
        title: a.title.trim().to_owned(),
        kind: a.kind.trim().to_owned(),
        versions: vec![PageVersion {
            retention_sources: sources,
            number: 1,
            blob: a.blob.clone(),
            by: ctx.actor.clone(),
            at: ctx.now,
        }],
        sign_off: None,
        inline: a.inline,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::PageCreated,
        ctx::row_ref(&row),
        json!({ "title": row.title, "kind": row.kind, "project": row.project, "thread": row.thread, "version": 1, "blob": a.blob, "by": ctx.actor }),
    );
    Ok(created(&row))
}

pub(crate) fn add_version(ctx: &mut Ctx, a: &PageAddVersion) -> R<Output> {
    no_content(&a.content)?;
    blob_ok(&a.blob)?;
    let mut row: Page = ctx.need(a.page.as_str())?;
    // A page the thread does not see is no page to it, as `may_note` has
    // it: never "not allowed", which would tell it is there.
    if !sees_page(ctx, &row)? {
        return ctx::no(Rejected::not_found(RowRef::new(RowKind::Page, a.page.to_string())));
    }
    may_write(ctx, row.project.as_ref(), row.thread.as_ref())?;
    if row.versions.last().is_some_and(|last| last.blob == a.blob) {
        return Ok(Output::Skipped {
            reason: "the latest version holds that already".into(),
        });
    }
    let number = row.versions.last().map_or(1, |last| last.number + 1);
    let sources = super::retention::sources(&a.retention_sources)?;
    row.retention_sources = merge_retention_sources(&row.retention_sources, &sources);
    row.versions.push(PageVersion {
        retention_sources: sources,
        number,
        blob: a.blob.clone(),
        by: ctx.actor.clone(),
        at: ctx.now,
    });
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::PageVersionAdded,
        ctx::row_ref(&row),
        json!({ "version": number, "blob": a.blob, "by": ctx.actor }),
    );
    Ok(Output::Done)
}

/// The member signs off one version. A later version is not signed off by
/// it: the sign-off names its version.
pub(crate) fn sign_off(ctx: &mut Ctx, a: &PageSignOff) -> R<Output> {
    let member = ctx.member("page.sign_off")?;
    let mut row: Page = ctx.need(a.page.as_str())?;
    if !row.versions.iter().any(|v| v.number == a.version) {
        return invalid(format!("the page has no version {}", a.version));
    }
    if row
        .sign_off
        .as_ref()
        .is_some_and(|s| s.version == a.version)
    {
        return Ok(Output::Skipped {
            reason: "that version is signed off already".into(),
        });
    }
    row.sign_off = Some(SignOff {
        by: member.clone(),
        at: ctx.now,
        version: a.version,
    });
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::PageSignedOff,
        ctx::row_ref(&row),
        json!({ "version": a.version, "by": member }),
    );
    Ok(Output::Done)
}

// ------------------------------------------------------------------ notes

/// The most a note's anchor may hold, in bytes (what a note says, and how
/// it was addressed, are of any length); the most open notes a page holds
/// (addressing or dismissing one frees its place), and the most notes it
/// holds at all.
pub(crate) const NOTE_ANCHOR_MOST: usize = 64 * 1024;
pub(crate) const MAX_OPEN_NOTES_PER_PAGE: usize = 200;
pub(crate) const MAX_TOTAL_NOTES_PER_PAGE: usize = 1000;

/// The open notes on one page: through the index on the page.
const OPEN_NOTES_OF_PAGE: &str = "json_extract(body, '$.page') = ? AND json_extract(body, '$.state') = 'open'";

/// Whether the caller sees the page, as `page.read` decides: the member
/// sees every page; a thread one of a thread it sees (that thread still
/// there, or a hidden check-in the hub swept since, across no sealed wall,
/// and not a conversation the owner's assistant holds from it; its own
/// always) and of a project it sees (that project still there), never
/// across a sealed compartment
/// ([`sees_page_as`]).
pub(crate) fn sees_page(ctx: &Ctx, page: &Page) -> R<bool> {
    let Actor::Thread { thread: own } = &ctx.actor else {
        return Ok(true);
    };
    sees_page_as(ctx, own, page)
}

/// Whether a thread sees a page, as `page.read` decides for it: a page of a
/// thread it sees (still there, or a hidden check-in the hub swept since
/// (`swept::sees_swept_hidden_worker`), across no sealed wall, and not a
/// conversation the owner's assistant holds from it; its own always), then
/// of a project it sees (still there); a page of neither is the
/// workspace's, which no thread on a side of a sealed compartment sees. A
/// thread that is not there sees nothing.
pub(crate) fn sees_page_as(ctx: &Ctx, viewer: &ThreadId, page: &Page) -> R<bool> {
    sees_page_on(ctx.conn, viewer, page)
}

/// [`sees_page_as`] on the record's connection, for reads outside a
/// command (Memory's search of pages, `curated::pages`).
pub(crate) fn sees_page_on(conn: &rusqlite::Connection, viewer: &ThreadId, page: &Page) -> R<bool> {
    let look = crate::registry::Look(conn);
    let Some(me) = ctx::get::<Thread>(conn, viewer.as_str())? else {
        return Ok(false);
    };
    let mine = reaching_of(&me, &look)?;
    if let Some(of) = &page.thread {
        if of != viewer {
            let seen = match ctx::get::<Thread>(conn, of.as_str())? {
                Some(other) => sees_thread(&mine, &reaching_of(&other, &look)?) && !super::assistant::holds_from(conn, viewer, &other)?,
                // A removed thread's page is read by the member alone, but
                // for a hidden check-in the hub swept.
                None => super::swept::sees_swept_hidden_worker(conn, Some(viewer), &mine, of)?.is_some(),
            };
            if !seen {
                return Ok(false);
            }
        }
    }
    match (&page.thread, &page.project) {
        (_, Some(project)) => {
            if ctx::get::<Project>(conn, project.as_str())?.is_none() {
                return Ok(false);
            }
            Ok(sees_thread(&mine, &Reaching::work(reach_ctx_of(Some(project), &look)?)))
        }
        (Some(_), None) => Ok(true),
        (None, None) => Ok(!mine.sealed()),
    }
}

/// Who may note a page, or address a note on it: one who sees the page
/// (else, to a thread, there is no such `missing` row) and may write it,
/// while its project is not archived.
fn may_note(ctx: &Ctx, page: &Page, missing: RowRef) -> R<()> {
    if !sees_page(ctx, page)? {
        return ctx::no(Rejected::not_found(missing));
    }
    if let Some(project) = &page.project {
        let row: Project = ctx.need(project.as_str())?;
        if row.state == ProjectState::Archived {
            return conflict("the project is archived");
        }
    }
    may_write(ctx, page.project.as_ref(), page.thread.as_ref())
}

/// The version of a page named, or its newest for none (or 0).
fn version_of(page: &Page, number: Option<u32>) -> R<u32> {
    match number.filter(|n| *n != 0) {
        Some(number) if page.versions.iter().any(|v| v.number == number) => Ok(number),
        Some(number) => invalid(format!("the page has no version {number}")),
        None => match page.versions.last() {
            Some(last) => Ok(last.number),
            None => invalid("the page has no version yet"),
        },
    }
}

pub(crate) fn note_add(ctx: &mut Ctx, a: &NoteAdd) -> R<Output> {
    let page: Page = ctx.need(a.page.as_str())?;
    may_note(ctx, &page, RowRef::new(RowKind::Page, a.page.to_string()))?;
    let version = version_of(&page, a.version)?;
    let body = a.body.trim();
    if a.anchor.len() > NOTE_ANCHOR_MOST {
        return invalid(format!("a note's anchor is at most {} KiB", NOTE_ANCHOR_MOST / 1024));
    }
    let anchored = !a.anchor.trim().is_empty();
    match a.kind {
        NoteKind::Text | NoteKind::Voice | NoteKind::Highlight if body.is_empty() => {
            return invalid("a note needs something to say (`body`)");
        }
        NoteKind::Highlight | NoteKind::Draw if !anchored => {
            return invalid("a highlight or a drawing needs where it is on the page (`anchor`)");
        }
        _ => {}
    }
    let on_page = [Sql::Text(page.id.to_string())];
    let held = ctx.count(RowKind::Note, crate::store::NOTES_OF_PAGE, &on_page)?;
    if held >= MAX_TOTAL_NOTES_PER_PAGE as i64 {
        return invalid(format!(
            "a page holds at most {MAX_TOTAL_NOTES_PER_PAGE} notes in total: put out a new page"
        ));
    }
    let open = ctx.count(RowKind::Note, OPEN_NOTES_OF_PAGE, &on_page)?;
    if open >= MAX_OPEN_NOTES_PER_PAGE as i64 {
        return invalid(format!(
            "a page holds at most {MAX_OPEN_NOTES_PER_PAGE} open notes: address or dismiss some, or put out a new page"
        ));
    }
    let mut row = Note {
        retention_sources: super::retention::sources(&a.retention_sources)?,
        id: ctx.new_id(RowKind::Note, &a.id)?,
        page: page.id.clone(),
        version,
        anchor: a.anchor.clone(),
        kind: a.kind,
        body: body.to_owned(),
        state: NoteState::Open,
        item: None,
        by: Some(ctx.actor.clone()),
        at: ctx.now,
        project: page.project.clone(),
        thread: page.thread.clone(),
        addressed: None,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::NoteAdded,
        ctx::row_ref(&row),
        json!({ "page": row.page, "version": version, "kind": row.kind, "by": ctx.actor, "project": row.project, "thread": row.thread }),
    );
    Ok(created(&row))
}

/// A note is closed once: addressed by a version of its page at least its
/// own, or dismissed as of a version (the newest when none is named).
/// Asked again, it is skipped: the first stands.
pub(crate) fn note_address(ctx: &mut Ctx, a: &NoteAddress) -> R<Output> {
    let missing = RowRef::new(RowKind::Note, a.note.to_string());
    let Some(mut row) = ctx.get::<Note>(a.note.as_str())? else {
        return ctx::no(Rejected::not_found(missing));
    };
    // A note whose page is gone is no note to a caller.
    let Some(page) = ctx.get::<Page>(row.page.as_str())? else {
        return ctx::no(Rejected::not_found(missing));
    };
    may_note(ctx, &page, missing)?;
    match row.state {
        NoteState::Open => {}
        NoteState::Addressed | NoteState::Dismissed => {
            let done = if row.state == NoteState::Dismissed { "dismissed" } else { "addressed" };
            let reason = match &row.addressed {
                Some(at) => format!("the note was {done} in version {} already", at.version),
                None => format!("the note was {done} already"),
            };
            return Ok(Output::Skipped { reason });
        }
    }
    let version = version_of(&page, a.version)?;
    if version < row.version {
        return invalid(format!(
            "version {version} is older than the note, which is on version {}",
            row.version
        ));
    }
    let how = a.how.trim();
    let (state, outcome) = match a.outcome {
        NoteAddressOutcome::Addressed => (NoteState::Addressed, "addressed"),
        NoteAddressOutcome::Dismissed => (NoteState::Dismissed, "dismissed"),
    };
    row.state = state;
    row.retention_sources = merge_retention_sources(&row.retention_sources, &super::retention::sources(&a.retention_sources)?);
    row.addressed = Some(NoteAddressing {
        by: ctx.actor.clone(),
        at: ctx.now,
        version,
        how: how.to_owned(),
    });
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::NoteAddressed,
        ctx::row_ref(&row),
        json!({ "page": row.page, "version": version, "outcome": outcome, "how": how, "by": ctx.actor }),
    );
    Ok(Output::Done)
}

// ------------------------------------------------------ open notes, told

/// The most of a quote or a name, told in one line. A note's own words are
/// told whole ([`told_body`]).
const TOLD_PLACE_MOST: usize = 80;
/// The most open notes told one by one; the rest are counted, to read with
/// `page_read`.
const TOLD_OPEN_NOTES_MOST: usize = 25;

/// Text on one line, cut to at most `most` characters with an ellipsis.
fn one_line(text: &str, most: usize) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= most {
        return text;
    }
    let cut: String = text.chars().take(most.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

/// A note's words as an asker is told them: whole, trimmed at its ends, its
/// paragraphs kept. Each line after the first is indented under its numbered
/// item, so it never reads as an item of its own; a blank line stays blank.
fn told_body(body: &str) -> String {
    let mut out = String::new();
    for (i, line) in body.trim().lines().map(str::trim_end).enumerate() {
        if i > 0 {
            out.push('\n');
            if !line.is_empty() {
                out.push_str("   ");
            }
        }
        out.push_str(line);
    }
    out
}

/// The first tag of some HTML, as `h1`, or none.
fn tag_of(html: &str) -> Option<String> {
    let rest = html.trim_start().strip_prefix('<')?;
    let tag: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    (!tag.is_empty()).then(|| tag.to_ascii_lowercase())
}

/// Whether a plain anchor reads as code (HTML, or a CSS selector), which is
/// never told as it is.
fn reads_as_code(text: &str) -> bool {
    let t = text.trim();
    t.contains('<')
        || t.contains(" > ")
        || t.contains(":nth-")
        || (!t.contains(' ') && t.chars().any(|c| matches!(c, '#' | '.' | '>' | '[' | ':')))
}

/// A few of HTML's named characters, as the words they stand for.
fn decoded(text: &str) -> String {
    text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&nbsp;", " ").replace("&amp;", "&")
}

/// The words of some HTML, its tags taken out.
fn text_of(html: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for c in html.chars() {
        match c {
            '<' => inside = true,
            '>' => {
                inside = false;
                out.push(' ');
            }
            c if !inside => out.push(c),
            _ => {}
        }
    }
    decoded(&out)
}

/// Where on a page a note is, in a few words a person reads: a quote, an
/// element's words or kind, a shape, a page of a PDF. Never a CSS selector,
/// raw HTML or a drawn line's points; an anchor that is not one the app
/// writes is told as its own short text, or not at all.
fn place_of(note: &Note) -> String {
    let anchor = note.anchor.trim();
    if anchor.is_empty() {
        return "the whole page".into();
    }
    if let Some(told) = picture_place(anchor) {
        return told;
    }
    match serde_json::from_str::<pill_proto::attach::Anchor>(anchor) {
        Ok(pill_proto::attach::Anchor::Element { quote, html, .. }) => {
            let quote = quote.as_deref().map(str::trim).filter(|q| !q.is_empty());
            let words = html.as_deref().map(text_of).map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
            match (quote, words, html.as_deref().and_then(tag_of)) {
                (Some(q), _, _) => format!("“{}”", one_line(q, TOLD_PLACE_MOST)),
                (None, Some(w), Some(tag)) => format!("the {tag} “{}”", one_line(&w, TOLD_PLACE_MOST)),
                (None, Some(w), None) => format!("“{}”", one_line(&w, TOLD_PLACE_MOST)),
                (None, None, Some(tag)) => format!("a {tag} element"),
                (None, None, None) => "an element".into(),
            }
        }
        Ok(pill_proto::attach::Anchor::Image { shape, .. }) => match shape {
            Some(pill_proto::attach::Shape::Box { x, y, w, h }) if x <= 0.0 && y <= 0.0 && w >= 1.0 && h >= 1.0 => "the whole page".into(),
            Some(shape) => shape.words(),
            None => "the whole page".into(),
        },
        Ok(pill_proto::attach::Anchor::Pdf { page, shape, quote, .. }) => {
            let mut at = format!("page {page}");
            if let Some(q) = quote.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
                at.push_str(&format!(", “{}”", one_line(q, TOLD_PLACE_MOST)));
            } else if let Some(shape) = shape {
                at.push_str(&format!(", {}", shape.words()));
            }
            at
        }
        Ok(pill_proto::attach::Anchor::Media { at_ms, shape, .. }) => {
            let at = format!("at {}", pill_proto::attach::clock(at_ms));
            match shape {
                Some(shape) => format!("{at}, {}", shape.words()),
                None => at,
            }
        }
        Ok(other @ (pill_proto::attach::Anchor::Diff { .. } | pill_proto::attach::Anchor::Check { .. })) => {
            one_line(&other.words(), TOLD_PLACE_MOST)
        }
        Err(_) if anchor.starts_with('{') || anchor.starts_with('[') => match note.kind {
            NoteKind::Draw => "a drawing on the page".into(),
            NoteKind::Highlight => "a highlight on the page".into(),
            _ => "a place on the page".into(),
        },
        Err(_) if reads_as_code(anchor) => "a place on the page".into(),
        Err(_) => format!("“{}”", one_line(anchor, TOLD_PLACE_MOST)),
    }
}

/// A note on a picture in the page (one opened from the page and noted on
/// it, as the app writes it: `{"on":"image","name":"pill-att://…","shape":…,
/// "title":"…"}`): the picture by its title and where on it, never "the
/// whole page" and never its address. A drawing on the page itself (no
/// title, its name no kept picture's) is none of these.
fn picture_place(anchor: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(anchor).ok()?;
    if v.get("on").and_then(serde_json::Value::as_str) != Some("image") {
        return None;
    }
    let name = v.get("name").and_then(serde_json::Value::as_str).unwrap_or("").trim();
    let title = v
        .get("title")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty() && *t != "Picture");
    let kept = {
        let lower = name.to_ascii_lowercase();
        lower.starts_with("pill-att://") || lower.starts_with("pill-wiki-asset://")
    };
    if title.is_none() && !kept {
        return None;
    }
    let what = title.map_or_else(|| "a picture".to_owned(), |t| format!("the picture “{}”", one_line(t, TOLD_PLACE_MOST)));
    let shape = v.get("shape").cloned().and_then(|s| serde_json::from_value::<pill_proto::attach::Shape>(s).ok());
    let at = match shape {
        Some(pill_proto::attach::Shape::Box { x, y, w, h }) if x <= 0.0 && y <= 0.0 && w >= 1.0 && h >= 1.0 => "whole picture".to_owned(),
        Some(shape) => shape.words(),
        None => "whole picture".to_owned(),
    };
    Some(format!("{what}, {at}"))
}

/// A page's open notes as an asker is told them, oldest first and
/// numbered: each with its id, the version it is on, where, and what it
/// says. None when no note is open.
pub(crate) fn format_open_page_notes(page_title: &str, notes: &[Note]) -> Option<String> {
    let mut open: Vec<&Note> = notes.iter().filter(|n| n.state == NoteState::Open).collect();
    if open.is_empty() {
        return None;
    }
    open.sort_by(|a, b| a.created_rev.cmp(&b.created_rev).then_with(|| a.id.cmp(&b.id)));
    let title = one_line(page_title, TOLD_PLACE_MOST);
    let count = if open.len() == 1 { "1 open note".to_owned() } else { format!("{} open notes", open.len()) };
    // The page's id, for `page_read` and `page_add_version`.
    let mut out = format!("{count} on the page “{title}” ({}):", open[0].page);
    for (n, note) in open.iter().take(TOLD_OPEN_NOTES_MOST).enumerate() {
        let body = told_body(&note.body);
        let said = if body.is_empty() { String::new() } else { format!(": {body}") };
        out.push_str(&format!("\n{}. [{}] v{}, {}{said}", n + 1, note.id, note.version, place_of(note)));
    }
    let rest = open.len().saturating_sub(TOLD_OPEN_NOTES_MOST);
    if rest > 0 {
        let more = if rest == 1 { "1 more open note".to_owned() } else { format!("{rest} more open notes") };
        out.push_str(&format!("\n…and {more}: read them with `page_read`."));
    }
    Some(out)
}

/// A page's open notes as its asker is told them with an answer
/// (`told_asker`): none when the page is gone, is not one the asker sees
/// (never across a sealed compartment), or none is open.
pub(crate) fn open_notes_for(ctx: &Ctx, viewer: &ThreadId, page: &PageId) -> R<Option<String>> {
    let Some(row) = ctx.get::<Page>(page.as_str())? else {
        return Ok(None);
    };
    if !sees_page_as(ctx, viewer, &row)? {
        return Ok(None);
    }
    let notes = ctx.list::<Note>(crate::store::NOTES_OF_PAGE, &[Sql::Text(page.to_string())])?;
    Ok(format_open_page_notes(&row.title, &notes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nid(n: u64) -> NoteId {
        NoteId::parse(&format!("not_{}", ulid::Ulid::from_parts(n, u128::from(n)))).unwrap()
    }

    fn note(n: u64, kind: NoteKind, anchor: &str, body: &str, state: NoteState) -> Note {
        Note {
            retention_sources: Default::default(),
            id: nid(n),
            page: PageId::parse(&format!("pag_{}", ulid::Ulid::from_parts(1, 1))).unwrap(),
            version: 1 + (n % 2) as u32,
            anchor: anchor.into(),
            kind,
            body: body.into(),
            state,
            item: None,
            by: None,
            at: 0,
            project: None,
            thread: None,
            addressed: None,
            rev: Revision(n),
            created_rev: Revision(n),
        }
    }

    #[test]
    fn no_open_note_is_nothing_to_tell() {
        assert_eq!(format_open_page_notes("Plan", &[]), None);
        let done = note(3, NoteKind::Text, "", "Done", NoteState::Addressed);
        let set_aside = note(4, NoteKind::Text, "", "No", NoteState::Dismissed);
        assert_eq!(format_open_page_notes("Plan", &[done, set_aside]), None);
    }

    #[test]
    fn open_notes_are_told_oldest_first_with_where_in_words() {
        let element = r#"{"on":"element","name":"Plan","version":1,"selector":"main > section:nth-of-type(2) > h2","html":"<h2 class=\"t\">Launch week</h2>","styles":{"color":"rgb(0, 0, 0)"}}"#;
        let quoted = r#"{"on":"element","name":"Plan","selector":"main > p:nth-of-type(3)","quote":"  ships   in the spring  "}"#;
        let points: Vec<[f64; 2]> = (0..4000).map(|i| [f64::from(i % 100) / 100.0, 0.5]).collect();
        let drawn = serde_json::json!({ "on": "image", "name": "Plan", "shape": { "shape": "path", "points": points } }).to_string();
        let boxed = r#"{"on":"image","name":"Plan","shape":{"shape":"box","x":0.1,"y":0.2,"w":0.3,"h":0.1}}"#;
        let notes = vec![
            note(9, NoteKind::Draw, &drawn, "", NoteState::Open),
            note(5, NoteKind::Highlight, quoted, "Say which week.", NoteState::Open),
            note(6, NoteKind::Highlight, element, "Too loud", NoteState::Open),
            note(7, NoteKind::Text, "", "Name the owner\nof each step.", NoteState::Open),
            note(8, NoteKind::Draw, boxed, "Move this up", NoteState::Addressed),
            note(10, NoteKind::Draw, r#"{"strokes":[[0,0,1,1]]}"#, "Circle", NoteState::Open),
            note(11, NoteKind::Text, "main > div.hero > p", "Short", NoteState::Open),
        ];
        let told = format_open_page_notes("Launch plan", &notes).unwrap();
        let lines: Vec<&str> = told.lines().collect();
        let page = PageId::parse(&format!("pag_{}", ulid::Ulid::from_parts(1, 1))).unwrap();
        assert_eq!(lines[0], format!("6 open notes on the page “Launch plan” ({page}):"));
        assert_eq!(lines[1], format!("1. [{}] v2, “ships in the spring”: Say which week.", nid(5)));
        assert_eq!(lines[2], format!("2. [{}] v1, the h2 “Launch week”: Too loud", nid(6)));
        // A note's own lines kept, each under its item.
        assert_eq!(lines[3], format!("3. [{}] v2, the whole page: Name the owner", nid(7)));
        assert_eq!(lines[4], "   of each step.");
        assert_eq!(lines[5], format!("4. [{}] v2, a line drawn through 4000 points", nid(9)));
        assert_eq!(lines[6], format!("5. [{}] v1, a drawing on the page: Circle", nid(10)));
        assert_eq!(lines[7], format!("6. [{}] v2, a place on the page: Short", nid(11)));
        assert_eq!(lines.len(), 8, "the addressed note is not told");
        assert!(!told.contains("nth-of-type") && !told.contains("<h2") && !told.contains("rgb(") && !told.contains("div.hero"), "{told}");
        assert!(told.len() < 1200, "a long drawing is told in a few words: {} bytes", told.len());
    }

    #[test]
    fn code_is_never_told_and_html_reads_as_its_words() {
        let tagged = r#"{"on":"element","name":"Plan","selector":"p","html":"<p>Fish &amp; chips &lt;3</p>"}"#;
        let whole = r#"{"on":"image","name":"Plan","shape":{"shape":"box","x":0,"y":0,"w":1,"h":1}}"#;
        let notes = vec![
            note(2, NoteKind::Highlight, tagged, "Menu", NoteState::Open),
            note(3, NoteKind::Text, "<div class=\"x\">raw</div>", "Raw", NoteState::Open),
            note(4, NoteKind::Text, "#intro.lead", "Css", NoteState::Open),
            note(5, NoteKind::Text, "the second paragraph", "Words", NoteState::Open),
            note(6, NoteKind::Draw, whole, "All of it", NoteState::Open),
        ];
        let told = format_open_page_notes("Plan", &notes).unwrap();
        let lines: Vec<&str> = told.lines().collect();
        assert!(lines[1].ends_with("the p “Fish & chips <3”: Menu"), "{told}");
        assert!(lines[2].ends_with("a place on the page: Raw"), "{told}");
        assert!(lines[3].ends_with("a place on the page: Css"), "{told}");
        assert!(lines[4].ends_with("“the second paragraph”: Words"), "{told}");
        assert!(lines[5].ends_with("the whole page: All of it"), "{told}");
    }

    #[test]
    fn format_open_page_notes_tells_a_picture_in_the_page_by_its_title_and_where_on_it() {
        let whole = r#"{"on":"image","name":"pill-att://att_01MAAAAAAAAAAAAAAAAAAAAAAA","shape":{"shape":"box","x":0,"y":0,"w":1,"h":1},"title":"Desktop — Dark"}"#;
        let pin = r#"{"on":"image","name":"pill-att://att_01MAAAAAAAAAAAAAAAAAAAAAAA","shape":{"shape":"pin","x":0.42,"y":0.68},"title":"Desktop — Dark"}"#;
        let boxed = r#"{"on":"image","name":"pill-wiki-asset://was_01MAAAAAAAAAAAAAAAAAAAAAAA","shape":{"shape":"box","x":0.35,"y":0.61,"w":0.29,"h":0.06},"title":"Phone — Light"}"#;
        let untitled = r#"{"on":"image","name":"pill-att://att_01MAAAAAAAAAAAAAAAAAAAAAAA","shape":{"shape":"pin","x":0.5,"y":0.5}}"#;
        let drawing = r#"{"on":"image","name":"Plan","shape":{"shape":"box","x":0.1,"y":0.2,"w":0.3,"h":0.1}}"#;
        let page_whole = r#"{"on":"image","name":"Plan","shape":{"shape":"box","x":0,"y":0,"w":1,"h":1}}"#;
        let notes = vec![
            note(2, NoteKind::Draw, whole, "Too dark", NoteState::Open),
            note(3, NoteKind::Draw, pin, "This icon", NoteState::Open),
            note(4, NoteKind::Draw, boxed, "More room", NoteState::Open),
            note(5, NoteKind::Draw, untitled, "Here", NoteState::Open),
            note(6, NoteKind::Draw, drawing, "Move up", NoteState::Open),
            note(7, NoteKind::Draw, page_whole, "All of it", NoteState::Open),
        ];
        let told = format_open_page_notes("Plan", &notes).unwrap();
        let lines: Vec<&str> = told.lines().collect();
        assert!(lines[1].ends_with("the picture “Desktop — Dark”, whole picture: Too dark"), "{told}");
        assert!(lines[2].ends_with("the picture “Desktop — Dark”, a pin at 42% across, 68% down: This icon"), "{told}");
        assert!(lines[3].ends_with("the picture “Phone — Light”, a box from 35% across, 61% down, 29% wide and 6% high: More room"), "{told}");
        assert!(lines[4].ends_with("a picture, a pin at 50% across, 50% down: Here"), "{told}");
        assert!(lines[5].ends_with("a box from 10% across, 20% down, 30% wide and 10% high: Move up"), "a drawing on the page as before: {told}");
        assert!(lines[6].ends_with("the whole page: All of it"), "{told}");
        assert!(!told.contains("pill-att://") && !told.contains("pill-wiki-asset://") && !told.contains("att_01"), "{told}");
    }

    #[test]
    fn at_most_twenty_five_open_notes_are_told_and_the_rest_counted() {
        let notes: Vec<Note> = (1..=30).map(|n| note(n, NoteKind::Text, "", &format!("Note {n}"), NoteState::Open)).collect();
        let told = format_open_page_notes("Plan", &notes).unwrap();
        let lines: Vec<&str> = told.lines().collect();
        assert!(lines[0].starts_with("30 open notes on the page “Plan” (pag_") && lines[0].ends_with("):"), "{}", lines[0]);
        assert_eq!(lines.iter().filter(|l| l.contains("] v")).count(), 25, "{told}");
        assert!(lines[25].starts_with("25. ") && lines[25].ends_with("Note 25"), "{told}");
        assert_eq!(*lines.last().unwrap(), "…and 5 more open notes: read them with `page_read`.");
        let one: Vec<Note> = (1..=26).map(|n| note(n, NoteKind::Text, "", "x", NoteState::Open)).collect();
        assert!(format_open_page_notes("Plan", &one).unwrap().ends_with("…and 1 more open note: read them with `page_read`."));
        let exact: Vec<Note> = (1..=25).map(|n| note(n, NoteKind::Text, "", "x", NoteState::Open)).collect();
        assert!(!format_open_page_notes("Plan", &exact).unwrap().contains("more open note"));
    }

    #[test]
    fn a_long_title_is_cut_to_a_line_and_a_long_note_told_whole() {
        // A note of many paragraphs past 25,000 characters: every word told, its
        // paragraphs kept and indented under its item; only the title is cut.
        let long = (0..800).map(|n| format!("Paragraph {n}: shorter, please.\nAnd say which week.")).collect::<Vec<_>>().join("\n\n");
        assert!(long.chars().count() > 25_000);
        let told = format_open_page_notes(&"T".repeat(300), &[note(2, NoteKind::Text, "", &format!("  {long}\n "), NoteState::Open)]).unwrap();
        assert!(told.lines().next().unwrap().chars().count() < TOLD_PLACE_MOST + 80, "the title cut, then the page's id");
        assert!(told.lines().nth(1).unwrap().starts_with("1. [") && told.lines().nth(1).unwrap().ends_with(": Paragraph 0: shorter, please."), "{}", told.lines().nth(1).unwrap());
        assert!(told.contains("\n   Paragraph 799: shorter, please.\n   And say which week."), "the last paragraph, indented");
        assert!(!told.split_once('\n').unwrap().1.contains('…'), "the note never cut");
        assert!(told.lines().skip(2).all(|l| l.is_empty() || l.starts_with("   ")), "no line of the note reads as an item of its own");
        let words: String = told.split_once(": Paragraph 0").map(|(_, rest)| format!("Paragraph 0{rest}")).unwrap();
        assert_eq!(words.replace("\n   ", "\n"), long, "word for word");
    }
}
