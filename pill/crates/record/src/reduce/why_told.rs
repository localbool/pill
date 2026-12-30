//! Why a thread's last turn failed or was interrupted (`TurnOver::reason`),
//! as another thread is told it by the record: a parent of its helper, a
//! project's Hive of a worker or a claim. The words are the hub's, a node's
//! or a program's, and may name the machine, the place or the sandbox
//! provider the turn ran at, which that reader may not be told of. Weighed as
//! the hub's reads weigh the same words of a thread's row
//! (`pill_hub::reads`, `Seer::scrub_last_turn`), before they are cut.
//!
//! What is kept where readers differ (an item's `fenced`, an event) says that
//! a turn failed and never why: who may read why reads it on the thread.

use pill_proto::targets::ExecTarget;
use pill_proto::*;

use super::plain::{machine_seen, Sight};
use super::targets;
use crate::ctx::{Ctx, R};

/// What a thread reads in place of why another thread's last turn failed or
/// was interrupted, where that turn ran, or was to run, on a machine, at a
/// place or with a sandbox provider the reader is not told of.
pub const UNTOLD_TURN: &str = "it ran, or was to run, where this thread is not told of";

/// Whether `name` stands in `words` as words of its own, not within another.
pub fn stands_in(words: &str, name: &str) -> bool {
    let name = name.trim();
    let within = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    !name.is_empty() && words.match_indices(name).any(|(at, _)| !within(words[..at].chars().next_back()) && !within(words[at + name.len()..].chars().next()))
}

/// Who is told why a turn ended.
pub(crate) struct Reader {
    sight: Sight,
    /// Inside an Isolated VM: told of no machine but by its VM's own reach.
    in_vm: bool,
}

impl Reader {
    /// The thread `row`, as itself.
    pub(crate) fn thread(ctx: &Ctx, row: &Thread) -> R<Reader> {
        Ok(Reader { sight: Sight::of_thread(ctx, row)?, in_vm: targets::caller_in_vm(ctx, row)? })
    }

    /// The Hive of `project`, whichever of its threads hears it, one not open
    /// yet too: by the project's work, inside a VM where its role runs in one.
    pub(crate) fn hive(ctx: &Ctx, project: &ProjectId) -> R<Reader> {
        let in_vm = match crate::may::project_role(ctx, project, ProjectRole::Hive)? {
            Some(hive) => targets::role_in_isolated_vm(ctx, project, &hive.id)?,
            None => false,
        };
        Ok(Reader { sight: Sight::of_work(ctx, Some(project))?, in_vm })
    }

    /// `words`, why `of`'s last turn ended, as this reader is told them:
    /// [`UNTOLD_TURN`] in their place where `of` runs, or is to run, on what
    /// it is not told of, or where they name any such thing.
    fn told(&self, ctx: &Ctx, of: &Thread, words: &str) -> R<String> {
        for target in runs_at(ctx, of)? {
            if !self.told_target(ctx, &target)? {
                return Ok(UNTOLD_TURN.to_owned());
            }
        }
        Ok(if self.names_untold(ctx, words)? { UNTOLD_TURN.to_owned() } else { words.to_owned() })
    }

    fn told_machine(&self, ctx: &Ctx, node: &NodeId, isolated: bool) -> R<bool> {
        let bare = !self.in_vm && machine_seen(ctx, node.as_str(), false, Some(&self.sight))?.is_some();
        Ok(bare || (isolated && machine_seen(ctx, node.as_str(), true, Some(&self.sight))?.is_some()))
    }

    fn told_target(&self, ctx: &Ctx, target: &ExecTarget) -> R<bool> {
        match target {
            ExecTarget::Node { node } => self.told_machine(ctx, node, false),
            ExecTarget::Vm { node } => self.told_machine(ctx, node, true),
            ExecTarget::Sandbox { .. } | ExecTarget::SandboxChain { .. } => targets::providers_told(ctx, target, self.sight.told_providers_by()),
            ExecTarget::SandboxAuto => Ok(true),
        }
    }

    /// Whether `words` name a machine, a place or a sandbox provider this
    /// reader is not told of, by the letters alone ([`stands_in`]): so an
    /// ordinary word that is also such a name withholds them whole.
    fn names_untold(&self, ctx: &Ctx, words: &str) -> R<bool> {
        for node in ctx.list::<Node>("1", &[])? {
            if stands_in(words, &node.name) && !self.told_machine(ctx, &node.id, true)? {
                return Ok(true);
            }
        }
        for place in ctx.list::<Place>("1", &[])? {
            if !stands_in(words, &place.name) {
                continue;
            }
            let machine = match &place.node {
                Some(node) => self.told_machine(ctx, node, false)?,
                None => true,
            };
            if !machine || !self.sight.covers(&place.reach) {
                return Ok(true);
            }
        }
        let providers = ctx.get::<Workspace>(WORKSPACE_KEY)?.map(|ws| ws.sandbox_providers).unwrap_or_default();
        for provider in providers {
            if stands_in(words, &provider.name) && !self.told_target(ctx, &ExecTarget::Sandbox { provider: provider.id })? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

/// Where a thread's turns run: what places them, whoever set it, and the
/// machine it lives on, a provider's sandbox told of by its provider.
fn runs_at(ctx: &Ctx, thread: &Thread) -> R<Vec<ExecTarget>> {
    let mut at: Vec<ExecTarget> = targets::placed_target(ctx, thread)?.into_iter().collect();
    if let Some(node) = &thread.node {
        at.push(match ctx.get::<Node>(node.as_str())?.and_then(|row| row.sandbox) {
            Some(provider) => ExecTarget::Sandbox { provider },
            None => ExecTarget::Node { node: node.clone() },
        });
    }
    Ok(at)
}

/// `words`, why `of`'s turn ended, as `reader` is told them. Failing closed:
/// what cannot be weighed is not told, and never refuses the change that
/// tells it.
pub(crate) fn words(ctx: &Ctx, reader: &R<Reader>, of: &Thread, words: &str) -> String {
    let told = reader.as_ref().ok().and_then(|reader| reader.told(ctx, of, words).ok());
    told.unwrap_or_else(|| UNTOLD_TURN.to_owned())
}

/// [`words`], of `of`'s last turn; none where it said no reason.
pub(crate) fn last_turn(ctx: &Ctx, reader: &R<Reader>, of: &Thread) -> Option<String> {
    let said = of.last_turn.as_ref()?.reason.as_deref().filter(|said| !said.trim().is_empty())?;
    Some(words(ctx, reader, of, said))
}

/// [`last_turn`], as `reader`, a thread by its id, is told it: one that is
/// not there is told no reason.
pub(crate) fn last_turn_to(ctx: &Ctx, reader: Option<&ThreadId>, of: &Thread) -> Option<String> {
    let row = ctx.get::<Thread>(reader?.as_str()).ok().flatten()?;
    last_turn(ctx, &Reader::thread(ctx, &row), of)
}
