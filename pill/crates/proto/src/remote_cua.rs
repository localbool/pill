//! Remote computer use through the hub: a thread on one place (a cloud
//! sandbox, or another paired machine) drives the desktop of a machine
//! that allows it, over the links both already hold to the hub. No port is
//! opened anywhere and nothing calls in: every frame rides the hub's
//! WebSocket links ([`REMOTE_CUA_FEATURE`]).
//!
//! The calling place says what its harness asks ([`CuaRpcReq`]); the hub
//! checks the thread may, picks the machine, puts the thread's own turn on
//! it and passes it on; the machine runs it as one of its own threads' calls
//! (the same desktop lease, the same permissions, the same stop) and answers
//! ([`CuaRpcReply`]). What the call does is said in the calling thread's
//! own list ([`CuaEntryFrame`]), and its live frames reach only the screens
//! that have the calling thread open.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ids::*;
use crate::transcript::EntryBody;

/// The wire feature a hub, a node and a sandbox server say to route
/// computer use from one place to another machine.
pub const REMOTE_CUA_FEATURE: &str = "remote_computer_use";

/// The most bytes one answer of a remote call may take on the wire, the
/// whole frame counted: a bigger one is answered as an error, never sent.
/// Half the links' 16 MiB frame limit, as a tool's answer is held to
/// (`ToolResult`), so an answer never cuts the link it rides.
pub const CUA_RPC_MAX_BYTES: usize = 8 << 20;

/// The argument a harness may add to any `pill_cua` tool to pick the
/// machine it drives: a machine's name (any case), its node id, or its
/// place's id.
pub const MACHINE_ARG: &str = "machine";

/// One machine a thread may drive from elsewhere.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct CuaTargetInfo {
    pub node: NodeId,
    /// The machine's name, as Places shows it.
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub os: String,
    /// The places it is at, by id: a machine may be named by its place.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub places: Vec<PlaceId>,
}

impl CuaTargetInfo {
    /// Whether `asked` names this machine: its node id or a place's id
    /// exactly, or its name in any case.
    pub fn named_by(&self, asked: &str) -> bool {
        let asked = asked.trim();
        !asked.is_empty() && (self.node.as_str() == asked || self.places.iter().any(|p| p.as_str() == asked) || self.name.trim().eq_ignore_ascii_case(asked))
    }

    /// `Name (node id)`, as an error lists it.
    pub fn shown(&self) -> String {
        format!("{} ({})", self.name, self.node)
    }
}

/// The machines a link's threads may drive from elsewhere, sent again
/// whenever that changes. Only to a link that says [`REMOTE_CUA_FEATURE`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct CuaTargets {
    pub targets: Vec<CuaTargetInfo>,
    /// The machine this link is, when it is a paired machine: a call that
    /// names it runs on its own desktop, with no hop.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub this: Option<CuaTargetInfo>,
}

impl CuaTargets {
    /// The machine `asked` names among the targets, if exactly one.
    pub fn find(&self, asked: &str) -> Option<&CuaTargetInfo> {
        let mut found = self.targets.iter().filter(|t| t.named_by(asked));
        let first = found.next()?;
        found.next().is_none().then_some(first)
    }
}

/// What a remote call asks of the machine's driver.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum CuaRpcOp {
    /// The driver's tools, as it lists them.
    ListTools,
    /// One call of the driver's tool `name`.
    Call {
        name: String,
        #[serde(default)]
        arguments: Value,
    },
}

/// A thread's harness asks a machine's computer use for something: from
/// the calling place to the hub ([`crate::wire::NodeFrame::CuaRpcReq`]), and
/// from the hub to the machine ([`crate::wire::HubFrame::CuaRpcReq`]),
/// under an id of the hub's own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CuaRpcReq {
    pub req_id: String,
    pub thread: ThreadId,
    /// The machine asked for ([`MACHINE_ARG`]); none: the one machine the
    /// thread may drive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// The thread's turn the call is of. The hub puts its own in, whatever
    /// the calling place said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_mark: Option<i64>,
    #[serde(flatten)]
    pub op: CuaRpcOp,
}

/// A remote call no longer waited for: the harness cancelled it, or its
/// turn ended.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct CuaRpcCancel {
    pub req_id: String,
    pub thread: ThreadId,
}

/// The answer to a [`CuaRpcReq`], under its id: the tool's result (or the
/// list of tools), or why not.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CuaRpcReply {
    pub req_id: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl CuaRpcReply {
    pub fn done(req_id: impl Into<String>, result: Value) -> CuaRpcReply {
        CuaRpcReply { req_id: req_id.into(), ok: true, result: Some(result), error: None }
    }

    pub fn failed(req_id: impl Into<String>, error: impl Into<String>) -> CuaRpcReply {
        CuaRpcReply { req_id: req_id.into(), ok: false, result: None, error: Some(error.into()) }
    }

    /// Held to [`CUA_RPC_MAX_BYTES`], the whole frame it is sent in
    /// counted: a bigger answer is said as an error.
    pub fn bounded(self) -> CuaRpcReply {
        // The frame's tag and the hub's own envelope, with room to spare.
        const ENVELOPE: usize = 256;
        let size = serde_json::to_vec(&self).map_or(usize::MAX, |b| b.len()).saturating_add(ENVELOPE);
        if size > CUA_RPC_MAX_BYTES {
            return CuaRpcReply::failed(self.req_id, format!("the machine's answer was too big to send ({size} bytes, at most {CUA_RPC_MAX_BYTES})"));
        }
        self
    }
}

/// An entry of the calling thread's list, said by the machine that runs
/// its computer use: from the machine to the hub
/// ([`crate::wire::NodeFrame::CuaEntry`]), and from the hub to the place
/// that runs the thread ([`crate::wire::HubFrame::CuaEntry`]), which writes
/// it under `key` as its own (said again in place). Only
/// [`EntryBody::CuaAction`] and [`EntryBody::CuaLease`] are taken.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CuaEntryFrame {
    pub thread: ThreadId,
    pub key: String,
    #[serde(default)]
    pub open: bool,
    pub entry: EntryBody,
}

impl CuaEntryFrame {
    /// Whether the entry is computer use's own.
    pub fn is_cua(&self) -> bool {
        matches!(self.entry, EntryBody::CuaAction { .. } | EntryBody::CuaLease { .. })
    }
}

/// The calling thread's turn ended (or its place went away): the machine
/// lets go of what it held for it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct CuaRemoteTurnEnded {
    pub thread: ThreadId,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn target(name: &str) -> CuaTargetInfo {
        CuaTargetInfo { node: "nod_01M9ECNYV31QHP2887N7N10837".parse().unwrap(), name: name.into(), os: "macos".into(), places: vec![] }
    }

    #[test]
    fn a_request_reads_and_writes_flat() {
        let thread: ThreadId = "thr_01M9ECNYV31QHP2887N7N10837".parse().unwrap();
        let req = CuaRpcReq { req_id: "1".into(), thread: thread.clone(), target: Some("Mac".into()), turn_mark: Some(5), op: CuaRpcOp::Call { name: "click".into(), arguments: json!({ "x": 1 }) } };
        let wire = serde_json::to_value(&req).unwrap();
        assert_eq!(wire["op"], "call");
        assert_eq!(wire["name"], "click");
        assert_eq!(serde_json::from_value::<CuaRpcReq>(wire).unwrap(), req);
        let list = CuaRpcReq { req_id: "2".into(), thread, target: None, turn_mark: None, op: CuaRpcOp::ListTools };
        let wire = serde_json::to_value(&list).unwrap();
        assert_eq!(wire, json!({ "req_id": "2", "thread": "thr_01M9ECNYV31QHP2887N7N10837", "op": "list_tools" }));
        assert_eq!(serde_json::from_value::<CuaRpcReq>(wire).unwrap(), list);
    }

    #[test]
    fn a_machine_is_named_by_its_id_its_place_or_its_name_in_any_case() {
        let mut mac = target("MacBook Pro");
        mac.places = vec!["plc_01M9ECNYV31QHP2887N7N10837".parse().unwrap()];
        assert!(mac.named_by("macbook pro") && mac.named_by(" MACBOOK PRO ") && mac.named_by(mac.node.as_str()) && mac.named_by("plc_01M9ECNYV31QHP2887N7N10837"));
        assert!(!mac.named_by("MacBook") && !mac.named_by(""));
        let both = CuaTargets { targets: vec![mac.clone(), mac.clone()], this: None };
        assert!(both.find("macbook pro").is_none(), "two of the same name are no answer");
        let one = CuaTargets { targets: vec![mac.clone()], this: None };
        assert_eq!(one.find("MacBook Pro"), Some(&mac));
    }

    #[test]
    fn a_reply_too_big_is_an_error() {
        let big = CuaRpcReply::done("r", json!("x".repeat(CUA_RPC_MAX_BYTES + 1))).bounded();
        assert!(!big.ok && big.error.unwrap().contains("too big"));
        // The whole frame counts: a result just under the cap, with its
        // envelope, is over it.
        let edge = CuaRpcReply::done("r", json!("x".repeat(CUA_RPC_MAX_BYTES - 10))).bounded();
        assert!(!edge.ok, "the frame's own bytes count");
        let error = CuaRpcReply::failed("r", "y".repeat(CUA_RPC_MAX_BYTES)).bounded();
        assert!(!error.ok && error.error.unwrap().len() < 1024, "a too-long error is never sent whole");
        const { assert!(CUA_RPC_MAX_BYTES <= 8 << 20, "well under the links' 16 MiB frames") };
        let small = CuaRpcReply::done("r", json!({ "content": [] })).bounded();
        assert!(small.ok);
    }

    #[test]
    fn only_computer_uses_entries_are_cua() {
        let thread: ThreadId = "thr_01M9ECNYV31QHP2887N7N10837".parse().unwrap();
        let lease = CuaEntryFrame {
            thread: thread.clone(),
            key: "cua_lease:1".into(),
            open: false,
            entry: EntryBody::CuaLease { lease: crate::cua::CuaLeaseEvent { thread_id: thread.clone(), state: crate::cua::CuaLeaseState::Active, at: 1, node: None, machine: None } },
        };
        assert!(lease.is_cua());
        let round: CuaEntryFrame = serde_json::from_value(serde_json::to_value(&lease).unwrap()).unwrap();
        assert_eq!(round, lease);
    }
}
