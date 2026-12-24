//! TEAR-W11: the hub's orchestration as the record keeps it, driven through
//! the real `pill-record` reducers (wiki `engineering/tear-testing`):
//!
//! - `orch-waits` ([`waits`]): an item waits on items that wait on items
//!   (`reduce/wait.rs`, `hub::item_done`), and a thread's wakes on an ask's
//!   answer with a timeout (`run::wake_set`, `hub::fire_due_wakes`), while
//!   its thread is settled under them (`reduce/cascade.rs`).
//! - `channel-outbox` ([`channel`]): a thread's sends on a line, said
//!   delivered by the hub across crashes and restarts, and what the line
//!   hears, said again by its provider, steered into a running turn or
//!   queued for the next (`reduce/channel.rs`).
//! - `board-cas` ([`board`]): posts naming the newest they read (`after`),
//!   deletes, watches and task claims on a project's board
//!   (`reduce/board.rs`).
//!
//! Each builds on [`crate::sim`]: `WaitGraphOracle` and `ObligationLedger`
//! for waits and wakes, `CrashInjector` and `ObligationLedger` for the
//! outbox, `EpochFence` for board claims. Nothing here re-implements a
//! reducer: the hosts say a command and read what the record says.

pub mod board;
pub mod channel;
pub mod waits;

use pill_proto::command::Command;
use pill_proto::*;
use pill_record::RecordStore;
use tear_host::Failure;

use crate::world::Rec;

/// A command as the hub reads one from a tool call: its name and its
/// arguments, as JSON (`Command` is tagged `name`/`args`).
pub fn command(name: &str, args: serde_json::Value) -> Result<Command, String> {
    serde_json::from_value(serde_json::json!({ "name": name, "args": args })).map_err(|e| format!("`{name}`: {e}"))
}

/// A command applied under an envelope id of the caller's own making, as
/// the hub does for a thread's tool call or a provider's message: the same
/// id said again is answered as the first time (`replayed`). Then the clock
/// moves on by a millisecond, as `Rec::send` does.
pub fn apply_as(rec: &mut Rec, id: String, actor: Actor, command: Command) -> Result<Applied, Rejected> {
    let envelope = Envelope::new(id, actor, command);
    let applied = rec.store.apply(&envelope, rec.now);
    rec.now += 1;
    applied
}

/// The events of one kind, in order.
pub fn of_kind(events: &[Event], kind: EventKind) -> impl Iterator<Item = &Event> {
    events.iter().filter(move |e| e.kind == kind)
}

/// The command's output, as JSON (to read an id or a board result).
pub fn output(applied: &Applied) -> serde_json::Value {
    serde_json::to_value(&applied.output).unwrap_or(serde_json::Value::Null)
}

/// A refusal while setting the scene: the trial cannot start.
pub fn scene<T>(result: Result<T, String>) -> Result<T, Failure> {
    result.map_err(|e| Failure::assert("scene", scrub(&e)))
}

/// The hub's tick failing: said without the record's ids.
pub fn tick_failed(error: String) -> Failure {
    Failure::assert("hub-tick", scrub(&error))
}

/// What a step found broken: an assertion's name and what broke.
pub type Broken = Option<(String, String)>;

/// Keeps the first thing a step found broken. The record's ids carry
/// random bits, so they are taken out of the message: a replay must say it
/// word for word.
pub fn breaks(broken: &mut Broken, name: &str, message: String) {
    if broken.is_none() {
        *broken = Some((name.to_owned(), scrub(&message)));
    }
}

/// `message` with every record id (`itm_01…`, `thr_01…`: a short lowercase
/// kind, `_`, then 26 characters of Crockford base32) said as `<id>`.
pub fn scrub(message: &str) -> String {
    let chars: Vec<char> = message.chars().collect();
    let mut out = String::with_capacity(message.len());
    let mut i = 0;
    while i < chars.len() {
        let kind = chars[i..].iter().take_while(|c| c.is_ascii_lowercase()).count();
        let starts_word = i == 0 || !chars[i - 1].is_ascii_alphanumeric();
        let at = i + kind;
        if starts_word && (2..=4).contains(&kind) && chars.get(at) == Some(&'_') {
            let body = chars[at + 1..].iter().take_while(|c| c.is_ascii_digit() || c.is_ascii_uppercase()).count();
            if body == 26 {
                out.push_str("<id>");
                i = at + 1 + body;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::scrub;

    #[test]
    fn scrub_says_record_ids_as_id() {
        assert_eq!(scrub("itm_01ARZ3NDEKTSV4RRFFQ69G5FAV waits on thr_01ARZ3NDEKTSV4RRFFQ69G5FAV."), "<id> waits on <id>.");
        assert_eq!(scrub("w1 and seq 4, turn2"), "w1 and seq 4, turn2");
        assert_eq!(scrub("tools_01ARZ3NDEKTSV4RRFFQ69G5FAV and itm_01ARZ"), "tools_01ARZ3NDEKTSV4RRFFQ69G5FAV and itm_01ARZ", "a kind of five letters, or a short id, is no record id");
    }
}
