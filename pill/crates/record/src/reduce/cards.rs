//! `pill.link` cards as the record keeps them: only the blanket approval
//! for public card shares, a project's (on its settings) or the member's
//! own Assistant's (on the workspace's assistant settings). The cards
//! themselves are the hub's (`pill-hub`'s `cards`), never rows: a card
//! carries a bearer token and a password's hash, which no client's change
//! feed may carry.

use pill_proto::cards::CardSetPublicLinks;
use pill_proto::*;
use serde_json::json;

use crate::ctx::{self, Ctx, R};

/// A project's, or with no project the Assistant's, blanket approval for
/// public `pill.link` card shares, by the member. Unchanged: nothing is
/// written.
pub(crate) fn set_public_links(ctx: &mut Ctx, a: &CardSetPublicLinks) -> R<Output> {
    ctx.member("card.set_public_links")?;
    match &a.project {
        Some(project) => {
            let mut row: Project = ctx.need(project.as_str())?;
            if row.settings.allow_public_pill_links == a.allow {
                return Ok(Output::Skipped { reason: "the project is already so".into() });
            }
            row.settings.allow_public_pill_links = a.allow;
            ctx.put(&mut row)?;
            ctx.emit(EventKind::CardPublicLinksSet, ctx::row_ref(&row), json!({ "project": project, "allow": a.allow }));
        }
        None => {
            let mut workspace: Workspace = ctx.need(WORKSPACE_KEY)?;
            if workspace.assistant.allow_public_pill_links == a.allow {
                return Ok(Output::Skipped { reason: "the Assistant is already so".into() });
            }
            workspace.assistant.allow_public_pill_links = a.allow;
            ctx.put(&mut workspace)?;
            ctx.emit(EventKind::CardPublicLinksSet, ctx::row_ref(&workspace), json!({ "assistant": true, "allow": a.allow }));
        }
    }
    Ok(Output::Done)
}
