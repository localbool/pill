//! A Mac's Spotlight (`pill_proto::spotlight`): which folders the member
//! keeps out of it, on its row, which the hub sends the Mac with its
//! settings; a fresh look, which the hub passes on (`pill_hub::places`);
//! and how the Mac says they stand.

use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

use crate::ctx::{self, invalid, Ctx, R};

fn skipped(reason: &str) -> R<Output> {
    Ok(Output::Skipped { reason: reason.into() })
}

/// A Mac of the member's whose Spotlight may be set: paired, not revoked,
/// not a provider's sandbox nor an Agent-Managed server, and one that said
/// it runs macOS.
fn mac(ctx: &Ctx, node: &NodeId) -> R<Node> {
    let row: Node = ctx.need(node.as_str())?;
    if row.revoked {
        return invalid(format!("{} is revoked", row.name));
    }
    if row.sandbox.is_some() {
        return invalid(format!("{} runs in a cloud sandbox: only a Mac has Spotlight", row.name));
    }
    if !row.is_machine() {
        return invalid(format!("{} is an Agent-Managed server: only a Mac of the workspace's own has its Spotlight set", row.name));
    }
    if row.os.trim().is_empty() {
        return invalid(format!("{} has not said what system it runs: only a Mac has Spotlight", row.name));
    }
    if !row.is_mac() {
        return invalid(format!("{} runs {}: only a Mac has Spotlight", row.name, row.os.trim()));
    }
    Ok(row)
}

/// What a change would make of a Mac's settings, or why it cannot: the same
/// whether the member sends it or is asked it (`setting::proposal_checked`).
fn wanted(ctx: &Ctx, a: &NodeSpotlightConfigure) -> R<(Node, spotlight::NodeSpotlightSettings)> {
    let row = mac(ctx, &a.node)?;
    match a.applied_to(&row.spotlight, row.spotlight_status.as_ref()) {
        Ok(want) => Ok((row, want)),
        Err(why) => invalid(why),
    }
}

/// Whether a thread's proposed change could be made and would change
/// anything: refused where it could not, so the member is never asked what
/// his yes would refuse.
pub(crate) fn changes(ctx: &Ctx, a: &NodeSpotlightConfigure) -> R<bool> {
    let (row, want) = wanted(ctx, a)?;
    Ok(want != row.spotlight)
}

/// A fresh look a thread proposes: refused of what is no Mac.
pub(crate) fn refresh_checked(ctx: &Ctx, a: &OnNode) -> R<()> {
    mac(ctx, &a.node).map(drop)
}

pub(crate) fn node_spotlight_configure(ctx: &mut Ctx, a: &NodeSpotlightConfigure) -> R<Output> {
    ctx.owner("node.spotlight_configure", "changes a Mac's Spotlight exclusions")?;
    let (mut row, want) = wanted(ctx, a)?;
    if want == row.spotlight {
        return skipped("it is set that way already");
    }
    row.spotlight = want.clone();
    ctx.put(&mut row)?;
    // The hub sends the Mac its settings again on this (its tools changed,
    // `pill_hub::settings::tools_of`). The folders are counted, not named:
    // an event is read more widely than the row.
    ctx.emit(
        EventKind::NodeSpotlightConfigured,
        ctx::row_ref(&row),
        json!({ "enabled": want.enabled, "rev": want.rev, "extra_paths": want.extra_paths.len(), "keep_indexed_paths": want.keep_indexed_paths.len() }),
    );
    Ok(Output::Done)
}

/// The home a Mac last said its user has.
pub(crate) fn home_of(row: &Node) -> Option<&str> {
    row.spotlight_status.as_ref().and_then(|status| status.home.as_deref())
}

/// A fresh look: the hub tells the Mac once the record took it, and refuses
/// it first for one that is away or runs a Pill without it
/// (`pill_hub::places`).
pub(crate) fn node_spotlight_refresh(ctx: &mut Ctx, a: &OnNode) -> R<Output> {
    ctx.owner("node.spotlight_refresh", "looks again at a Mac's Spotlight exclusions")?;
    mac(ctx, &a.node)?;
    Ok(Output::Done)
}

pub(crate) fn node_spotlight_reported(ctx: &mut Ctx, a: &NodeSpotlightReported) -> R<Output> {
    let mut row: Node = ctx.need(a.node.as_str())?;
    if row.revoked {
        return skipped("it is revoked");
    }
    if !row.is_machine() {
        return skipped("it is no machine of the workspace's own");
    }
    // One whose system is not on its row yet may be a Mac: its hello and
    // this come by lines of their own.
    if !row.os.trim().is_empty() && !row.is_mac() {
        return skipped("it is not a Mac");
    }
    let report = a.report.kept();
    if row.spotlight_status.as_ref() == Some(&report) {
        return skipped("it said that already");
    }
    let detail = json!({ "available": report.available, "enabled": report.enabled, "managed_count": report.managed_count, "error_count": report.error_count });
    row.spotlight_status = Some(report);
    ctx.put(&mut row)?;
    ctx.emit(EventKind::NodeSpotlightReported, ctx::row_ref(&row), detail);
    Ok(Output::Done)
}
