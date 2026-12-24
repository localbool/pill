//! Where a thread may run when the machine its place names is away. Only a
//! place the hub made for a machine is left this way, and only for another
//! place the thread could have been put at in the first place: one its
//! project offers (when it offers any), its role may use, and whose reach
//! covers it, on a machine that is paired, on, and no provider's sandbox.
//! Nothing here escapes what decides where a thread starts
//! (`hub::start_among`).

use pill_proto::*;
use rusqlite::Connection;

use crate::ctx::{self, R};
use crate::registry::Look;

/// The places, with their nodes, a thread may run at instead of its own,
/// in id order, each with room. None for a thread kept where it is:
/// pinned, run for a contact other than the owner, sent to a target of its
/// own, or at a place a member made.
pub(crate) fn fallback_places(conn: &Connection, thread: &Thread) -> R<Vec<(PlaceId, NodeId)>> {
    if thread.pinned_place.is_some() || thread.runs_at.is_some() {
        return Ok(Vec::new());
    }
    if thread.assistant.as_ref().is_some_and(|session| session.contact_tier != Tier::Owner) {
        return Ok(Vec::new());
    }
    let Some(at) = &thread.place else { return Ok(Vec::new()) };
    if !ctx::get::<Place>(conn, at.as_str())?.is_some_and(|p| p.auto_node) {
        return Ok(Vec::new());
    }
    let reaching = reaching_of(thread, &Look(conn))?;
    let role = match &thread.role {
        Some(id) => ctx::get::<Role>(conn, id.as_str())?,
        None => None,
    };
    let project = match &thread.project {
        Some(id) => ctx::get::<Project>(conn, id.as_str())?,
        None => None,
    };
    let mut covering: Vec<Place> = ctx::list::<Place>(conn, "1", &[])?
        .into_iter()
        .filter(|p| p.kind.takes_threads() && reaching.covers(&p.reach))
        .collect();
    covering.sort_by(|a, b| a.id.cmp(&b.id));
    // Its project's places for threads, when it offers any that reach it;
    // else every place that reaches it, as when it was first placed.
    let listed: Vec<PlaceId> = project
        .iter()
        .flat_map(|p| p.settings.task_places.iter())
        .filter(|s| s.on && covering.iter().any(|c| c.id == s.place))
        .map(|s| s.place.clone())
        .collect();
    if !listed.is_empty() {
        covering.retain(|p| listed.contains(&p.id));
    }
    if let Some(places) = crate::may::confined_to(role.as_ref()) {
        covering.retain(|p| places.contains(&p.id));
    }
    // A top-level assistant main thread takes a place whatever its room, as
    // it would have started there (`hub::start_among`).
    let exempt = crate::hub::is_assistant_main_thread(thread, crate::hub::owners_assistant_in(conn)?.as_ref());
    let mut out = Vec::new();
    for place in covering {
        if &place.id == at || place.state == PlaceState::Off {
            continue;
        }
        let Some(node) = place.node.clone() else { continue };
        let usable = ctx::get::<Node>(conn, node.as_str())?.is_some_and(|n| !n.revoked && n.sandbox.is_none() && n.state.takes_work());
        // Full, it takes no more than it would have: counted as
        // `hub::start_among` counts it, assistant main threads taking none.
        if usable && (exempt || crate::hub::running_on_place_in(conn, &place.id)? < place.at_once as i64) {
            out.push((place.id, node));
        }
    }
    Ok(out)
}
