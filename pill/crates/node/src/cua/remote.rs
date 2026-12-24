//! Remote computer use through the hub (`pill_proto::remote_cua`), both
//! ways round.
//!
//! As the calling place (a cloud sandbox, or a machine whose own computer
//! use is off or that names another machine), a thread's `pill_cua` calls
//! go to the hub as [`NodeFrame::CuaRpcReq`] and come back as the hub's
//! [`pill_proto::wire::HubFrame::CuaRpcReply`]; a call the harness gives up
//! on is cancelled there too ([`NodeFrame::CuaRpcCancel`]). The machines it
//! may drive are what the hub last said ([`CuaTargets`]).
//!
//! As the machine driven, each calling thread's turn is kept by the hub's
//! own mark, so the desktop lease, the member's stop for the turn and the
//! sweep of ended turns treat it as one of the machine's own threads.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use pill_proto::remote_cua::{CuaRpcCancel, CuaRpcOp, CuaRpcReply, CuaRpcReq, CuaTargets, MACHINE_ARG};
use pill_proto::wire::NodeFrame;
use pill_proto::ThreadId;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::CuaHost;

fn locked<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// What remote computer use keeps on a node.
#[derive(Default)]
pub struct RemoteCua {
    /// What the hub last said this node's threads may drive: none until a
    /// hub that speaks remote computer use says it.
    targets: Mutex<Option<CuaTargets>>,
    /// Calls this node waits on, by its own id.
    pending: Mutex<HashMap<String, oneshot::Sender<CuaRpcReply>>>,
    next: AtomicU64,
    /// The machines' tools, as one of them listed them, for the targets
    /// they were listed under.
    tools: Mutex<Option<(CuaTargets, Vec<Value>)>>,
    /// As the machine driven: each calling thread's turn, by the hub's mark.
    turns: Mutex<HashMap<ThreadId, i64>>,
    /// Threads that ever drove this machine from elsewhere: what is said of
    /// them goes to the hub, never into a list of this node's.
    seen: Mutex<HashSet<ThreadId>>,
    /// Calls run for other places, by the hub's id.
    tasks: Mutex<HashMap<String, tokio::task::AbortHandle>>,
}

/// One remote call waited on: given up (dropped) before its answer, it is
/// cancelled at the hub.
struct Waiting<'a> {
    remote: &'a RemoteCua,
    host: &'a dyn CuaHost,
    req_id: String,
    thread: ThreadId,
    answered: bool,
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        if locked(&self.remote.pending).remove(&self.req_id).is_some() && !self.answered {
            self.host.send_frame(NodeFrame::CuaRpcCancel(CuaRpcCancel { req_id: self.req_id.clone(), thread: self.thread.clone() }));
        }
    }
}

impl RemoteCua {
    // --- as the calling place ----------------------------------------------

    /// Whether the hub said which machines may be driven from here (it
    /// speaks remote computer use), even none.
    pub fn told(&self) -> bool {
        locked(&self.targets).is_some()
    }

    /// Whether any machine may be driven from here.
    pub fn has_targets(&self) -> bool {
        locked(&self.targets).as_ref().is_some_and(|t| !t.targets.is_empty())
    }

    pub fn targets(&self) -> Option<CuaTargets> {
        locked(&self.targets).clone()
    }

    /// The hub's word of the machines: whether it changed.
    pub fn set_targets(&self, targets: CuaTargets) -> bool {
        let mut now = locked(&self.targets);
        if now.as_ref() == Some(&targets) {
            return false;
        }
        *now = Some(targets);
        *locked(&self.tools) = None;
        true
    }

    /// A new connection to the hub: what the last one said is forgotten,
    /// and every call waited on fails. Whether there were machines to drive.
    pub fn reset(&self) -> bool {
        let had = self.has_targets();
        *locked(&self.targets) = None;
        *locked(&self.tools) = None;
        for (req_id, waiting) in locked(&self.pending).drain() {
            let _ = waiting.send(CuaRpcReply::failed(req_id, "the link to the hub went away before the machine answered"));
        }
        had
    }

    /// Whether `asked` names this very machine.
    pub fn is_this(&self, asked: &str) -> bool {
        locked(&self.targets).as_ref().and_then(|t| t.this.as_ref()).is_some_and(|this| this.named_by(asked))
    }

    /// Whether `asked` names a machine the hub said may be driven from here
    /// (another than this one).
    pub fn names_another(&self, asked: &str) -> bool {
        locked(&self.targets).as_ref().is_some_and(|t| t.targets.iter().any(|other| other.named_by(asked)))
    }

    /// The hub's answer to a call of this node's.
    pub fn answered(&self, reply: CuaRpcReply) {
        if let Some(waiting) = locked(&self.pending).remove(&reply.req_id) {
            let _ = waiting.send(reply);
        }
    }

    /// Asks the hub to run `op` for `thread` on `target` (or the one
    /// machine it may drive), and waits at most `wait` for the answer.
    pub async fn rpc(&self, host: &dyn CuaHost, thread: &ThreadId, target: Option<String>, op: CuaRpcOp, wait: Duration) -> Result<Value, String> {
        let req_id = format!("cua-rpc-{}", self.next.fetch_add(1, Ordering::Relaxed) + 1);
        let (tx, rx) = oneshot::channel();
        locked(&self.pending).insert(req_id.clone(), tx);
        let mut waiting = Waiting { remote: self, host, req_id: req_id.clone(), thread: thread.clone(), answered: false };
        let req = CuaRpcReq { req_id, thread: thread.clone(), target, turn_mark: host.turn_mark(thread), op };
        if !host.send_frame(NodeFrame::CuaRpcReq(req)) {
            return Err("the link to the hub is down: computer use on another machine can't be reached now".into());
        }
        let reply = match tokio::time::timeout(wait, rx).await {
            Ok(Ok(reply)) => reply,
            Ok(Err(_)) => return Err("the link to the hub went away before the machine answered".into()),
            Err(_) => return Err("the machine took too long to answer".into()),
        };
        waiting.answered = true;
        match (reply.ok, reply.result) {
            (true, Some(result)) => Ok(result),
            (true, None) => Ok(json!({})),
            (false, _) => Err(reply.error.unwrap_or_else(|| "the machine did not say why".into())),
        }
    }

    /// The tools listed for the targets now, when they were listed.
    pub fn cached_tools(&self) -> Option<Vec<Value>> {
        let targets = locked(&self.targets).clone()?;
        locked(&self.tools).as_ref().filter(|(of, _)| *of == targets).map(|(_, tools)| tools.clone())
    }

    pub fn keep_tools(&self, tools: &[Value]) {
        if let Some(targets) = locked(&self.targets).clone() {
            *locked(&self.tools) = Some((targets, tools.to_vec()));
        }
    }

    /// The machines that may be driven from here, in words for an agent.
    pub fn described(&self) -> Option<String> {
        let targets = locked(&self.targets);
        let targets = targets.as_ref().filter(|t| !t.targets.is_empty())?;
        let names: Vec<String> = targets.targets.iter().map(|t| t.shown()).collect();
        Some(format!(
            "Machines you can drive from here through the hub: {}. Pass `{MACHINE_ARG}` (a machine's name or id) to pick one; with one machine it may be left out.",
            names.join(", ")
        ))
    }

    // --- as the machine driven ---------------------------------------------

    /// `thread`'s turn, as the hub marked it, while it drives this machine.
    pub fn turn_mark(&self, thread: &ThreadId) -> Option<i64> {
        locked(&self.turns).get(thread).copied()
    }

    /// Whether what is said of `thread` goes to the hub: it drives, or
    /// drove, this machine from elsewhere.
    pub fn hosts(&self, thread: &ThreadId) -> bool {
        locked(&self.seen).contains(thread)
    }

    /// A call of `thread`'s turn `mark` came.
    pub fn begin(&self, thread: &ThreadId, mark: i64) {
        locked(&self.seen).insert(thread.clone());
        locked(&self.turns).insert(thread.clone(), mark);
    }

    /// `thread`'s turn ended: whether it was one of the threads driving.
    pub fn end(&self, thread: &ThreadId) -> bool {
        locked(&self.turns).remove(thread).is_some()
    }

    /// What is said of `thread` goes to its own place again.
    pub fn forget(&self, thread: &ThreadId) {
        locked(&self.seen).remove(thread);
    }

    /// Every thread driving from elsewhere now, taken.
    pub fn take_turns(&self) -> Vec<ThreadId> {
        locked(&self.turns).drain().map(|(thread, _)| thread).collect()
    }

    pub fn track(&self, req_id: String, task: tokio::task::AbortHandle) {
        locked(&self.tasks).insert(req_id, task);
    }

    pub fn untrack(&self, req_id: &str) {
        locked(&self.tasks).remove(req_id);
    }

    /// The hub no longer waits for `req_id`: it is stopped.
    pub fn cancel(&self, req_id: &str) {
        if let Some(task) = locked(&self.tasks).remove(req_id) {
            task.abort();
        }
    }
}

/// `arguments` without the machine picked, and that machine: none when it
/// is left out, null or blank; refused when it is not text.
pub fn take_machine(params: &mut Value) -> Result<Option<String>, String> {
    let Some(taken) = params.get_mut("arguments").and_then(Value::as_object_mut).and_then(|args| args.remove(MACHINE_ARG)) else { return Ok(None) };
    match taken {
        Value::Null => Ok(None),
        Value::String(name) => Ok(Some(name.trim().to_owned()).filter(|m| !m.is_empty())),
        _ => Err(format!("`{MACHINE_ARG}` is a machine's name or id, as text")),
    }
}

/// Each tool's schema, with the optional machine to drive added.
pub fn with_machine_arg(mut tools: Vec<Value>) -> Vec<Value> {
    for tool in &mut tools {
        let Some(tool) = tool.as_object_mut() else { continue };
        let schema = tool.entry("inputSchema").or_insert_with(|| json!({ "type": "object" }));
        let Some(schema) = schema.as_object_mut() else { continue };
        let properties = schema.entry("properties").or_insert_with(|| json!({}));
        if let Some(properties) = properties.as_object_mut() {
            properties.entry(MACHINE_ARG).or_insert_with(|| {
                json!({ "type": "string", "description": "The machine whose desktop to drive: its name or id. Left out: this machine, or the one machine you can drive from here." })
            });
        }
    }
    tools
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_machine_is_taken_out_of_the_arguments() {
        let mut params = json!({ "name": "click", "arguments": { "x": 1, "machine": " Mac mini " } });
        assert_eq!(take_machine(&mut params), Ok(Some("Mac mini".to_owned())));
        assert_eq!(params, json!({ "name": "click", "arguments": { "x": 1 } }));
        let mut none = json!({ "name": "click", "arguments": { "x": 1 } });
        assert_eq!(take_machine(&mut none), Ok(None));
        let mut empty = json!({ "name": "click", "arguments": { "machine": "" } });
        assert_eq!(take_machine(&mut empty), Ok(None));
        assert_eq!(empty, json!({ "name": "click", "arguments": {} }));
        let mut null = json!({ "name": "click", "arguments": { "machine": null } });
        assert_eq!(take_machine(&mut null), Ok(None));
        for odd in [json!(7), json!(["Mac"]), json!({ "name": "Mac" }), json!(true)] {
            let mut params = json!({ "name": "click", "arguments": { "machine": odd } });
            assert!(take_machine(&mut params).unwrap_err().contains("as text"), "{odd} is never dropped quietly");
        }
    }

    #[test]
    fn every_tool_may_name_a_machine() {
        let tools = with_machine_arg(vec![json!({ "name": "click", "inputSchema": { "type": "object", "properties": { "x": { "type": "number" } } } }), json!({ "name": "list_apps" })]);
        assert_eq!(tools[0]["inputSchema"]["properties"]["machine"]["type"], "string");
        assert_eq!(tools[0]["inputSchema"]["properties"]["x"]["type"], "number");
        assert_eq!(tools[1]["inputSchema"]["properties"]["machine"]["type"], "string");
    }

    #[test]
    fn the_hubs_word_of_the_machines_is_kept_until_the_next_connection() {
        let remote = RemoteCua::default();
        assert!(!remote.told() && !remote.has_targets());
        let mac: pill_proto::remote_cua::CuaTargetInfo = serde_json::from_value(json!({ "node": "nod_01JD0000000000000000000001", "name": "Mac" })).unwrap();
        let this: pill_proto::remote_cua::CuaTargetInfo = serde_json::from_value(json!({ "node": "nod_01JD0000000000000000000002", "name": "Mini" })).unwrap();
        assert!(remote.set_targets(CuaTargets { targets: vec![mac.clone()], this: Some(this) }));
        assert!(!remote.set_targets(CuaTargets { targets: vec![mac.clone()], this: remote.targets().unwrap().this }), "the same word is no change");
        assert!(remote.has_targets() && remote.is_this("mini") && !remote.is_this("mac"));
        assert!(remote.names_another("mac") && !remote.names_another("mini"));
        remote.keep_tools(&[json!({ "name": "click" })]);
        assert_eq!(remote.cached_tools().unwrap().len(), 1);
        assert!(remote.described().unwrap().contains("Mac (nod_01JD0000000000000000000001)"));
        assert!(remote.reset());
        assert!(!remote.told() && remote.cached_tools().is_none());
    }

    #[test]
    fn a_driving_thread_is_kept_by_the_hubs_mark() {
        let remote = RemoteCua::default();
        let thread: ThreadId = "thr_01JD0000000000000000000003".parse().unwrap();
        assert!(!remote.hosts(&thread));
        remote.begin(&thread, 7);
        assert_eq!(remote.turn_mark(&thread), Some(7));
        assert!(remote.end(&thread) && !remote.end(&thread));
        assert!(remote.hosts(&thread), "what it said later still goes to the hub");
        assert_eq!(remote.turn_mark(&thread), None);
        remote.forget(&thread);
        assert!(!remote.hosts(&thread), "forgotten once it let go");
    }
}
