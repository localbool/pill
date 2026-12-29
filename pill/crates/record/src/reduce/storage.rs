//! A node's disk (`pill_proto::storage`): the member's retention settings
//! on its row, which the hub sends the node with its settings; a fresh look
//! at its folder and a cleanup now, which the hub passes on to the node
//! (`pill_hub::places`); and what the node says its folder holds.

use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

use crate::ctx::{self, invalid, Ctx, R};

fn skipped(reason: &str) -> R<Output> {
    Ok(Output::Skipped { reason: reason.into() })
}

/// A node whose disk the member may look at or clean: paired, not revoked,
/// not a provider's sandbox (whose disk is the provider's, gone with it).
fn machine(ctx: &Ctx, node: &NodeId) -> R<Node> {
    let row: Node = ctx.need(node.as_str())?;
    if row.revoked {
        return invalid(format!("{} is revoked", row.name));
    }
    if row.sandbox.is_some() {
        return invalid(format!("{} runs in a cloud sandbox: its disk goes with the sandbox", row.name));
    }
    Ok(row)
}

pub(crate) fn node_retention_configure(ctx: &mut Ctx, a: &NodeRetentionConfigure) -> R<Output> {
    ctx.owner("node.retention_configure", "says what a machine keeps on its disk")?;
    let mut row = machine(ctx, &a.node)?;
    let want = match a.applied_to(&row.retention) {
        Ok(want) => want,
        Err(why) => return invalid(why),
    };
    if want == row.retention {
        return skipped("it is set that way already");
    }
    row.retention = want.clone();
    ctx.put(&mut row)?;
    // The hub sends the node its settings again on this (its tools
    // changed, `pill_hub::settings::tools_of`).
    ctx.emit(EventKind::NodeRetentionConfigured, ctx::row_ref(&row), json!({ "retention": want }));
    Ok(Output::Done)
}

/// A fresh look at a node's folder: the hub tells the node once the record
/// took it, and refuses it first for a node that is away or runs a
/// pill.dev without it (`pill_hub::places`).
pub(crate) fn node_storage_refresh(ctx: &mut Ctx, a: &OnNode) -> R<Output> {
    ctx.member("node.storage_refresh")?;
    machine(ctx, &a.node)?;
    Ok(Output::Done)
}

/// A cleanup now, as [`node_storage_refresh`] is passed on.
pub(crate) fn node_gc_run(ctx: &mut Ctx, a: &NodeGcRun) -> R<Output> {
    ctx.owner("node.gc_run", "cleans up a machine's disk")?;
    machine(ctx, &a.node)?;
    Ok(Output::Done)
}

pub(crate) fn node_storage_reported(ctx: &mut Ctx, a: &NodeStorageReported) -> R<Output> {
    let mut row: Node = ctx.need(a.node.as_str())?;
    if row.revoked {
        return skipped("it is revoked");
    }
    if row.sandbox.is_some() {
        return skipped("it runs in a cloud sandbox");
    }
    let report = a.report.kept();
    if row.storage.as_ref() == Some(&report) {
        return skipped("it said that already");
    }
    let (total, reclaimable, automatic) = (report.total_bytes, report.reclaimable_bytes, report.automatic_enabled);
    row.storage = Some(report);
    ctx.put(&mut row)?;
    ctx.emit(EventKind::NodeStorageReported, ctx::row_ref(&row), json!({ "total_bytes": total, "reclaimable_bytes": reclaimable, "automatic_enabled": automatic }));
    Ok(Output::Done)
}
