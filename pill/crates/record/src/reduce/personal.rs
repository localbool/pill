//! How close together drafts to one person are merged. (Part 13's
//! personal channel is a channel row now: `channel::move_personal_channel`.)

use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

use crate::ctx::{self, invalid, Ctx, R};

/// The most a drafts window may be: a day.
const WINDOW_MOST: Millis = 24 * 60 * 60_000;

pub(crate) fn set_drafts_window(ctx: &mut Ctx, a: &SetDraftsWindow) -> R<Output> {
    if !(0..=WINDOW_MOST).contains(&a.window) {
        return invalid("drafts are merged within a day at most; zero never merges them");
    }
    let mut workspace: Workspace = ctx.need(WORKSPACE_KEY)?;
    if workspace.drafts_window == a.window {
        return Ok(Output::Skipped {
            reason: "it is that already".into(),
        });
    }
    workspace.drafts_window = a.window;
    ctx.put(&mut workspace)?;
    ctx.emit(
        EventKind::WorkspaceDraftsWindowSet,
        ctx::row_ref(&workspace),
        json!({ "window": a.window }),
    );
    Ok(Output::Done)
}
