//! A harness's own sign-in and its CLI on the member's machines, and the
//! member's own sign-ins for Views, as a thread's tools: `harness_sign_in`,
//! `harness_updates` and `sidebar_page_auth`. Each is one tool for one
//! capability (`pill_proto::SENT_THROUGH_HUB_TOOLS`):
//!
//! - **Reads, answered here.** How a harness's sign-in stands on each
//!   machine (never a waiting sign-in's address or code: only a start the
//!   member asked for in his own turn answers with them), how its CLI stands or a look for its newest release, and how
//!   the member's sign-ins for Views stand (never a value: what `keys.db`
//!   keeps beside the sealed one).
//! - **Changes, asked first.** A sign-in started, called off or signed out
//!   (`harness.sign_in`), an update applied or called off
//!   (`harness.update`), a View's sign-in let go
//!   (`sidebar_page.auth_disconnect`): each sent to the record as the
//!   thread, a member's setting, which the record applies on a turn that
//!   took his own message (a sign-in alone) and otherwise asks of him; his
//!   yes is sent again as him, and the hub does it then
//!   (`pill_proto::hub_finishes`, [`finish`]). A harness's update is done
//!   only on the workspace's owner's yes
//!   ([`crate::clients::HARNESS_UPDATES_OWNER_ONLY`]), and a sign-in never on
//!   another member's ([`crate::clients::HARNESS_SIGN_IN_OWNER_ONLY`]).
//! - **Never connected here.** A View's sign-in is connected by the member
//!   alone, in the View: no tool takes a bundle or a secret's value.
//! - **Walls.** The owner's assistant, Home's threads and, lazily since
//!   TP-4 (`hive_full_lazy`), a project's Hive (`tools::allowed`), never a
//!   project's worker, never a contact's conversation, never a thread with
//!   a side in a sealed compartment, and a change never from a thread that
//!   only reads ([`caller`]); a harness's sign-in and updates, read or
//!   changed, never from a thread in an Isolated VM, since each has a
//!   machine outside it asked (`tools::VM_HELD`, [`reads::held_from_vm`]),
//!   while a View's sign-ins, which the hub alone keeps, stay; a View the thread does not see is refused as
//!   not there, and a machine it is not told of
//!   (`crate::files::nodes_seen`) as not paired, its row left out of a
//!   read. A thread acts for the member whose own turn it runs, else the
//!   workspace's owner.

use std::collections::HashSet;

use pill_proto::command::{Command, HarnessSignInChange, HarnessSignInStep, HarnessUpdateChange, HarnessUpdateStep, SidebarPageAuthDisconnect};
use pill_proto::wire::{HarnessSignInAction, HarnessUpdatesAction, ToolSpec};
use pill_proto::{Actor, MemberId, MemberRole, NodeId, PageAuthClientAction, PageAuthScope, Rejected, SidebarPageId, ThreadId};
use pill_record::{SqliteStore, StoreError};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::reads;
use crate::record::Record;
use crate::way_in::WayIn;

pub const HARNESS_SIGN_IN: &str = "harness_sign_in";
pub const HARNESS_UPDATES: &str = "harness_updates";
pub const SIDEBAR_PAGE_AUTH: &str = "sidebar_page_auth";
/// The tools, as a thread is offered them.
pub const TOOLS: [&str; 3] = [HARNESS_SIGN_IN, HARNESS_UPDATES, SIDEBAR_PAGE_AUTH];

/// Why a thread is refused a View's sign-in connected: the member's alone.
pub const CONNECT_REFUSED: &str = "a View's sign-in is connected by the member alone, in the View: no thread connects one or sees its values";
/// Why a contact's conversation is refused.
pub const CONTACT_REFUSED: &str = "a contact's conversation reaches no harness's or View's sign-in";
/// Why a thread with a side in a sealed compartment is refused.
pub const SEALED_REFUSED: &str = "a thread with work in a sealed compartment reaches no harness's or View's sign-in: ask the member";
/// Why a thread that only reads is refused a change.
pub const READS_ONLY_REFUSED: &str = "this thread only reads: it changes no harness's or View's sign-in";
/// Why a call is refused when the workspace has no owner to act for.
const NO_MEMBER: &str = "this workspace has no owner to act for";
/// Why a call is refused on a hub that reaches no machines.
const NO_MACHINES: &str = "this hub reaches no machines";

/// Whether a tool is one of these.
pub fn is_tool(tool: &str) -> bool {
    TOOLS.contains(&tool)
}

/// The name a hub's configuration names a tool by (`harness.sign_in`,
/// `harness.updates`, `sidebar_page.auth`; `harness.*` or `sidebar_page.*`
/// too).
pub fn configured_name(tool: &str) -> &'static str {
    match tool {
        HARNESS_SIGN_IN => "harness.sign_in",
        HARNESS_UPDATES => "harness.updates",
        SIDEBAR_PAGE_AUTH => "sidebar_page.auth",
        _ => "",
    }
}

/// The three tools, as a thread is offered them: none core (each found with
/// `tool_find`), none a read, since each may change something.
pub fn specs() -> Vec<ToolSpec> {
    let text = |description: &str| json!({ "type": "string", "description": description });
    let words = |words: &[&str], description: &str| json!({ "type": "string", "enum": words, "description": description });
    let node = text("The machine, `nod_…`. Needed for a change; left out, a read covers every machine.");
    vec![
        ToolSpec {
            name: HARNESS_SIGN_IN.to_owned(),
            description: "A harness's own account on the member's machines (Muse). `status` reads how it stands on each, never a waiting sign-in's code. `start`, `cancel` or `logout` on one `node` is asked of the member first, unless he asked for it this turn: then a start answers with its address and code, for the member alone, never a contact or a channel.".to_owned(),
            input: crate::tools::compact_schema(json!({
                "type": "object",
                "properties": {
                    "action": words(&["status", "start", "cancel", "logout"], "What to do: read, or start, call off or sign out a sign-in."),
                    "harness": text("The harness, by its id (`muse`)."),
                    "node": node.clone(),
                },
                "required": ["action", "harness"],
            })),
            label: Some("Sign a harness in on a machine".to_owned()),
            reads: false,
        },
        ToolSpec {
            name: HARNESS_UPDATES.to_owned(),
            description: "An installed harness's CLI on the member's machines. `status` reads how it stands as last checked, `check` looks for its newest release now. `apply` or `cancel` an update on one `node` is always asked of the member, and only the workspace owner's yes does it.".to_owned(),
            input: crate::tools::compact_schema(json!({
                "type": "object",
                "properties": {
                    "action": words(&["status", "check", "apply", "cancel"], "What to do: read, look for a release, or update or call an update off."),
                    "harness": text("The harness, by its id (`claude-code`)."),
                    "node": node,
                },
                "required": ["action", "harness"],
            })),
            label: Some("Update a harness on a machine".to_owned()),
            reads: false,
        },
        ToolSpec {
            name: SIDEBAR_PAGE_AUTH.to_owned(),
            description: "The member's own sign-ins for Views, never a value. `status` reads one provider's (a View's own with `page`, or every View's with `scope: workspace`); `list` every one a `page` may use; `disconnect` lets one go once the member says yes. Connecting one is the member's alone, in the View.".to_owned(),
            input: crate::tools::compact_schema(json!({
                "type": "object",
                "properties": {
                    "action": words(&["status", "list", "disconnect"], "What to do: read one, list a View's, or let one go."),
                    "page": text("The View, `spg_…`: needed for its own sign-ins and for `list`."),
                    "scope": words(&["page", "workspace"], "A View's own (`page`, the default) or every View's (`workspace`)."),
                    "provider": text("The provider (`github`): needed for `status` and `disconnect`."),
                },
                "required": ["action"],
            })),
            label: Some("Check a View's sign-ins".to_owned()),
            reads: false,
        },
    ]
}

// ------------------------------------------------------------------ calls

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum SignInAsked {
    Status,
    Start,
    Cancel,
    Logout,
}

#[derive(Debug, Deserialize)]
struct SignInArgs {
    action: SignInAsked,
    harness: String,
    #[serde(default)]
    node: Option<NodeId>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum UpdatesAsked {
    Status,
    Check,
    Apply,
    Cancel,
}

#[derive(Debug, Deserialize)]
struct UpdatesArgs {
    action: UpdatesAsked,
    harness: String,
    #[serde(default)]
    node: Option<NodeId>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum AuthAsked {
    Status,
    List,
    Disconnect,
}

#[derive(Debug, Deserialize)]
struct AuthArgs {
    action: AuthAsked,
    #[serde(default)]
    page: Option<SidebarPageId>,
    #[serde(default)]
    scope: PageAuthScope,
    #[serde(default)]
    provider: Option<String>,
}

fn shaped(tool: &str) -> impl Fn(serde_json::Error) -> String + '_ {
    move |err| format!("the arguments of `{tool}`: {err}")
}

/// One call of one of [`TOOLS`] by `thread`: its answer, or why not.
/// `call` names the call, so a change it sends is done once.
pub async fn call(way: &WayIn, thread: &ThreadId, call: &str, tool: &str, args: &Value) -> (String, Option<String>) {
    let args = if args.is_null() { json!({}) } else { args.clone() };
    let done = match tool {
        HARNESS_SIGN_IN => harness_sign_in(way, thread, call, args).await,
        HARNESS_UPDATES => harness_updates(way, thread, call, args).await,
        SIDEBAR_PAGE_AUTH => sidebar_page_auth(way, thread, call, args).await,
        other => Err(format!("`{other}` is not a harness's or a View's sign-in tool")),
    };
    match done {
        Ok(value) => (value.to_string(), None),
        Err(why) => (String::new(), Some(why)),
    }
}

async fn harness_sign_in(way: &WayIn, thread: &ThreadId, call: &str, args: Value) -> Result<Value, String> {
    reads::held_from_vm(&way.record, &Actor::Thread { thread: thread.clone() }, HARNESS_SIGN_IN).await?;
    let asked: SignInArgs = crate::tool_args::from_args(args).map_err(shaped(HARNESS_SIGN_IN))?;
    let step = match asked.action {
        SignInAsked::Status => None,
        SignInAsked::Start => Some(HarnessSignInStep::Start),
        SignInAsked::Cancel => Some(HarnessSignInStep::Cancel),
        SignInAsked::Logout => Some(HarnessSignInStep::Logout),
    };
    caller(&way.record, thread, step.is_some()).await?;
    let Some(step) = step else {
        return sign_in_status(way, thread, &asked.harness, asked.node.as_ref(), false).await;
    };
    let node = asked.node.ok_or("name the machine (`node`) to sign in on, call a sign-in off on, or sign out of")?;
    told_of(&way.record, thread, Some(&node)).await?;
    let change = HarnessSignInChange { harness: asked.harness.clone(), node: node.clone(), action: step };
    let args = serde_json::to_value(&change).map_err(|err| err.to_string())?;
    let applied = send(way, thread, call, "harness.sign_in", args).await?;
    let mut answer = crate::tools::command_answer(&applied);
    match &applied.output {
        // Done as the member said this turn: how it stands now, and for a
        // start he asked for, a waiting sign-in's address and code for him.
        pill_proto::Output::Done => match sign_in_status(way, thread, &asked.harness, Some(&node), step == HarnessSignInStep::Start).await {
            Ok(now) => answer["now"] = now,
            Err(why) => answer["now_error"] = json!(why),
        },
        pill_proto::Output::Raised { .. } => answer["next"] = json!("asked of the member: once he says yes it is done on the machine; read how it stands with `status`"),
        _ => {}
    }
    Ok(answer)
}

async fn harness_updates(way: &WayIn, thread: &ThreadId, call: &str, args: Value) -> Result<Value, String> {
    reads::held_from_vm(&way.record, &Actor::Thread { thread: thread.clone() }, HARNESS_UPDATES).await?;
    let asked: UpdatesArgs = crate::tool_args::from_args(args).map_err(shaped(HARNESS_UPDATES))?;
    let step = match asked.action {
        UpdatesAsked::Status | UpdatesAsked::Check => None,
        UpdatesAsked::Apply => Some(HarnessUpdateStep::Apply),
        UpdatesAsked::Cancel => Some(HarnessUpdateStep::Cancel),
    };
    caller(&way.record, thread, step.is_some()).await?;
    let Some(step) = step else {
        let action = if asked.action == UpdatesAsked::Check { HarnessUpdatesAction::Check } else { HarnessUpdatesAction::Status };
        let files = way.files().ok_or(NO_MACHINES)?;
        let seen = told_of(&way.record, thread, asked.node.as_ref()).await?;
        // Only the machines the thread is told of are asked (Review 2 R3);
        // the rows are held to them again all the same.
        let (harness, mut nodes) = files.harness_updates(&asked.harness, asked.node.as_ref(), action, seen.as_ref()).await?;
        nodes.retain(|row| crate::files::node_told(seen.as_ref(), &row.node));
        return Ok(json!({ "harness": harness, "nodes": nodes }));
    };
    let node = asked.node.ok_or("name the machine (`node`) to update the harness on, or call its update off on")?;
    told_of(&way.record, thread, Some(&node)).await?;
    let change = HarnessUpdateChange { harness: asked.harness, node, action: step };
    let args = serde_json::to_value(&change).map_err(|err| err.to_string())?;
    let applied = send(way, thread, call, "harness.update", args).await?;
    let mut answer = crate::tools::command_answer(&applied);
    if matches!(applied.output, pill_proto::Output::Raised { .. }) {
        answer["next"] = json!("asked of the member: only the workspace owner's yes updates it; read how it stands with `status`");
    }
    Ok(answer)
}

async fn sidebar_page_auth(way: &WayIn, thread: &ThreadId, call: &str, args: Value) -> Result<Value, String> {
    // Connecting is the member's alone: told so, never read as anything
    // else, whatever else the call says.
    if args.get("bundle").is_some() || args.get("action").and_then(Value::as_str).is_some_and(|action| action.trim() == "connect") {
        return Err(CONNECT_REFUSED.into());
    }
    let asked: AuthArgs = crate::tool_args::from_args(args).map_err(shaped(SIDEBAR_PAGE_AUTH))?;
    let changes = asked.action == AuthAsked::Disconnect;
    let member = caller(&way.record, thread, changes).await?;
    // A View the thread does not see is refused as not there.
    if let Some(page) = &asked.page {
        thread_sees_page(way, thread, page).await?;
    }
    match asked.action {
        AuthAsked::Status | AuthAsked::List => {
            let member = member.ok_or(NO_MEMBER)?;
            let action = if asked.action == AuthAsked::List { PageAuthClientAction::List } else { PageAuthClientAction::Status };
            let provider = asked.provider.as_deref().unwrap_or_default();
            let got = way.page_auth(&member, asked.page, asked.scope, provider, action).await?;
            Ok(json!({ "status": got.status, "items": got.items }))
        }
        AuthAsked::Disconnect => {
            let provider = asked.provider.ok_or("name the provider (`provider`) whose sign-in to let go")?;
            pill_proto::page_auth_provider(&provider)?;
            asked.scope.key(asked.page.as_ref())?;
            let change = SidebarPageAuthDisconnect { page: asked.page, scope: asked.scope, provider };
            let args = serde_json::to_value(&change).map_err(|err| err.to_string())?;
            let applied = send(way, thread, call, "sidebar_page.auth_disconnect", args).await?;
            let mut answer = crate::tools::command_answer(&applied);
            if matches!(applied.output, pill_proto::Output::Raised { .. }) {
                answer["next"] = json!("asked of the member: once he says yes the sign-in is let go");
            }
            Ok(answer)
        }
    }
}

/// A change sent to the record as the thread, under an id the call names.
async fn send(way: &WayIn, thread: &ThreadId, call: &str, command: &str, args: Value) -> Result<pill_proto::Applied, String> {
    let id = crate::tools::command_id(thread, call, command, None);
    Box::pin(way.send(Actor::Thread { thread: thread.clone() }, Some(id), command, args, Vec::new())).await.map_err(|rejected| crate::tools::refusal(&rejected))
}

/// How a harness's sign-in stands on every machine `thread` is told of,
/// or the one named. A waiting sign-in's address and code (whoever holds
/// them may sign the machine in to their own account) are said only with
/// `with_code`: a start the member asked for in his own turn. A thread's
/// `status` never carries them ([`without_codes`]).
async fn sign_in_status(way: &WayIn, thread: &ThreadId, harness: &str, node: Option<&NodeId>, with_code: bool) -> Result<Value, String> {
    let files = way.files().ok_or(NO_MACHINES)?;
    let seen = told_of(&way.record, thread, node).await?;
    let hub_holds = hub_holds(way, harness).await?;
    let (harness, mut nodes) = files.harness_sign_in(harness, node, HarnessSignInAction::Status, hub_holds, seen.as_ref()).await?;
    nodes.retain(|row| crate::files::node_told(seen.as_ref(), &row.node));
    if !with_code {
        without_codes(&mut nodes);
    }
    Ok(json!({ "harness": harness, "nodes": nodes }))
}

/// Rows of a harness's sign-in with no waiting sign-in's address or code.
pub(crate) fn without_codes(nodes: &mut [pill_proto::client::NodeHarnessSignIn]) {
    for row in nodes {
        row.verification_url = None;
        row.user_code = None;
    }
}

/// Why a machine is refused that is not paired, or not one the caller is
/// told of: the same words, so neither tells the other apart.
fn not_paired(node: &NodeId) -> String {
    format!("no machine is paired as {node}")
}

/// The machines `thread` is told of (`crate::files::nodes_seen`), for a
/// read to leave the rest out: a named one it is not told of is refused
/// as one not paired is.
async fn told_of(record: &Record, thread: &ThreadId, node: Option<&NodeId>) -> Result<Option<HashSet<NodeId>>, String> {
    let seen = crate::files::nodes_seen(record, &Actor::Thread { thread: thread.clone() }).await?;
    match node {
        Some(node) if !crate::files::node_told(seen.as_ref(), node) => Err(not_paired(node)),
        _ => Ok(seen),
    }
}

/// Whether the hub holds a signed-in account of the harness: its machines
/// then run on the hub's grants, and a sign-in on one is refused.
async fn hub_holds(way: &WayIn, harness: &str) -> Result<bool, String> {
    let id = pill_proto::api::harness_id(harness);
    let accounts = way.record.read(|store| store.all::<pill_proto::Account>()).await.map_err(|err| format!("the record could not be read: {err}"))?;
    Ok(crate::files::hub_holds_sign_in(&id, &accounts))
}

/// Whether `thread` may call these tools, and the member it acts for: the
/// one whose own turn it runs, else the workspace's owner (none: no owner).
/// Refused for a thread the record does not have, a contact's
/// conversation, a thread with a side in a sealed compartment, and, for a
/// change, a thread that only reads.
async fn caller(record: &Record, thread: &ThreadId, changes: bool) -> Result<Option<MemberId>, String> {
    let id = thread.clone();
    let read = record
        .read(move |store| match store.find::<pill_proto::Thread>(id.as_str())? {
            Some(row) => caller_in(store, &row, changes),
            None => Ok(Err("this thread has ended")),
        })
        .await
        .map_err(|err| format!("the record could not be read: {err}"))?;
    read.map_err(str::to_owned)
}

/// [`caller`], of the thread's row as the record holds it: the member it
/// acts for, or why it is refused.
fn caller_in(store: &SqliteStore, row: &pill_proto::Thread, changes: bool) -> Result<Result<Option<MemberId>, &'static str>, StoreError> {
    if row.contact_conversation() {
        return Ok(Err(CONTACT_REFUSED));
    }
    if crate::reach::reaching(store, row)?.sides().any(|side| side.sealed) {
        return Ok(Err(SEALED_REFUSED));
    }
    if changes && crate::runner::reads_only_of(store, row)? {
        return Ok(Err(READS_ONLY_REFUSED));
    }
    let member = match &row.turn_by {
        Some(Actor::Member { member }) => Some(member.clone()),
        _ => store.all::<pill_proto::Member>()?.into_iter().find(|m| m.role == MemberRole::Owner && !m.revoked).map(|m| m.id),
    };
    Ok(Ok(member))
}

/// A View `thread` sees, as `sidebar_page.read` holds it: refused as not
/// there otherwise, a sealed project's alike.
async fn thread_sees_page(way: &WayIn, thread: &ThreadId, page: &SidebarPageId) -> Result<(), String> {
    let who = Actor::Thread { thread: thread.clone() };
    let read = pill_proto::SidebarPageReadArgs { page: Some(page.clone()), ..Default::default() };
    let now = way.clock.now();
    way.record.read(move |store| Ok(store.sidebar_page_read(&who, &read, now))).await.map_err(|err| err.to_string())?.map_err(|err| err.to_string())?;
    Ok(())
}

// ------------------------------------------------------------ the way in

/// Whether a command is one of the settings these tools send.
pub(crate) fn ours(command: &Command) -> bool {
    matches!(command, Command::HarnessSignIn(_) | Command::HarnessUpdate(_) | Command::SidebarPageAuthDisconnect(_))
}

/// Before the record takes one of these settings, or asks the member about
/// it (`WayIn::apply_now`): what the hub would refuse is refused now, so no
/// ask is raised for what a yes could not do. A thread's is held to
/// [`caller`], and a harness's never taken from one in an Isolated VM; a
/// harness's sign-in to one that signs in on a machine, while
/// the hub holds none of its accounts; a machine to one still paired (and,
/// for a thread, one it is told of); a harness's sign-in or update, sent
/// by a member, to the workspace's owner; a View's
/// sign-in let go to a provider named as one is, and a thread's to a View
/// it sees.
pub(crate) async fn check(way: &WayIn, actor: &Actor, command: &Command) -> Result<(), Rejected> {
    if !ours(command) {
        return Ok(());
    }
    // A machine outside its VM would do either: refused before any ask.
    match command {
        Command::HarnessSignIn(_) => reads::held_from_vm(&way.record, actor, "harness.sign_in").await.map_err(Rejected::not_allowed)?,
        Command::HarnessUpdate(_) => reads::held_from_vm(&way.record, actor, "harness.update").await.map_err(Rejected::not_allowed)?,
        _ => {}
    }
    if let Actor::Thread { thread } = actor {
        caller(&way.record, thread, true).await.map_err(Rejected::not_allowed)?;
    }
    match command {
        Command::HarnessSignIn(a) => {
            let id = pill_proto::api::harness_id(&a.harness);
            if !crate::files::SIGNS_IN_ON_NODES.contains(&id.as_str()) {
                return Err(Rejected::invalid(format!("{id} does not sign in on a machine from here")));
            }
            paired(way, actor, &a.node).await?;
            if let Actor::Member { member } = actor {
                owner_only(way, member, crate::clients::HARNESS_SIGN_IN_OWNER_ONLY).await?;
            }
            if hub_holds(way, &a.harness).await.map_err(|error| Rejected::Failed { error })? {
                return Err(Rejected::invalid(crate::files::HUB_HOLDS_MUSE));
            }
        }
        Command::HarnessUpdate(a) => {
            if pill_proto::api::harness_id(&a.harness).is_empty() {
                return Err(Rejected::invalid("name the harness"));
            }
            paired(way, actor, &a.node).await?;
            if let Actor::Member { member } = actor {
                owner_only(way, member, crate::clients::HARNESS_UPDATES_OWNER_ONLY).await?;
            }
        }
        Command::SidebarPageAuthDisconnect(a) => {
            pill_proto::page_auth_provider(&a.provider).map_err(Rejected::invalid)?;
            a.scope.key(a.page.as_ref()).map_err(Rejected::invalid)?;
            if let (Actor::Thread { thread }, Some(page)) = (actor, &a.page) {
                thread_sees_page(way, thread, page).await.map_err(Rejected::invalid)?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// Once the record took one of these settings (`WayIn::beside`): done on
/// the machine, or in what the hub keeps sealed. Sent as the member (his
/// yes, or his own command), or as a thread on a turn that took his own
/// message (a sign-in alone). A machine away, from before, or failing is a
/// refusal, with why. Of the members, a harness's sign-in and its update are
/// the workspace owner's alone.
pub(crate) async fn finish(way: &WayIn, actor: &Actor, command: &Command) -> Result<(), Rejected> {
    match command {
        Command::HarnessSignIn(a) => {
            if let Actor::Member { member } = actor {
                owner_only(way, member, crate::clients::HARNESS_SIGN_IN_OWNER_ONLY).await?;
            }
            let files = way.files().ok_or_else(|| Rejected::conflict(NO_MACHINES))?;
            let hub_holds = hub_holds(way, &a.harness).await.map_err(|error| Rejected::Failed { error })?;
            let action = match a.action {
                HarnessSignInStep::Start => HarnessSignInAction::Start,
                HarnessSignInStep::Cancel => HarnessSignInAction::Cancel,
                HarnessSignInStep::Logout => HarnessSignInAction::Logout,
            };
            let (_, rows) = files.harness_sign_in(&a.harness, Some(&a.node), action, hub_holds, None).await.map_err(Rejected::invalid)?;
            told(rows.iter().map(|row| row.error.as_deref()))
        }
        Command::HarnessUpdate(a) => {
            let Actor::Member { member } = actor else {
                return Err(Rejected::not_allowed(crate::clients::HARNESS_UPDATES_OWNER_ONLY));
            };
            owner_only(way, member, crate::clients::HARNESS_UPDATES_OWNER_ONLY).await?;
            let files = way.files().ok_or_else(|| Rejected::conflict(NO_MACHINES))?;
            let action = match a.action {
                HarnessUpdateStep::Apply => HarnessUpdatesAction::Apply,
                HarnessUpdateStep::Cancel => HarnessUpdatesAction::Cancel,
            };
            let (_, rows) = files.harness_updates(&a.harness, Some(&a.node), action, None).await.map_err(Rejected::invalid)?;
            told(rows.iter().map(|row| row.error.as_deref()))
        }
        Command::SidebarPageAuthDisconnect(a) => {
            let member = match actor {
                Actor::Member { member } => member.clone(),
                Actor::Thread { thread } => caller(&way.record, thread, true).await.map_err(Rejected::not_allowed)?.ok_or_else(|| Rejected::not_allowed(NO_MEMBER))?,
                _ => return Err(Rejected::not_allowed("a View's sign-in is let go by the member, or as he said")),
            };
            way.page_auth(&member, a.page.clone(), a.scope, &a.provider, PageAuthClientAction::Disconnect).await.map_err(Rejected::invalid)?;
            Ok(())
        }
        _ => Ok(()),
    }
}

/// A machine paired and not revoked, and for a thread one it is told of
/// ([`told_of`]): refused alike otherwise.
async fn paired(way: &WayIn, actor: &Actor, node: &NodeId) -> Result<(), Rejected> {
    if !way.keys.nodes().iter().any(|known| &known.id == node && !known.revoked) {
        return Err(Rejected::invalid(not_paired(node)));
    }
    if let Actor::Thread { thread } = actor {
        told_of(&way.record, thread, Some(node)).await.map_err(Rejected::invalid)?;
    }
    Ok(())
}

/// Refused with `why` unless `member` is the workspace's owner, not revoked:
/// who signs a harness in on a machine, and who updates one.
async fn owner_only(way: &WayIn, member: &MemberId, why: &str) -> Result<(), Rejected> {
    let id = member.clone();
    let row = way.record.read(move |store| store.find::<pill_proto::Member>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
    if row.is_some_and(|row| row.role == MemberRole::Owner && !row.revoked) {
        Ok(())
    } else {
        Err(Rejected::not_allowed(why))
    }
}

/// What a machine said, as one change's answer: its first error refuses it.
fn told<'a>(mut errors: impl Iterator<Item = Option<&'a str>>) -> Result<(), Rejected> {
    match errors.find_map(|error| error) {
        Some(why) => Err(Rejected::conflict(why)),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The three are the hub's, each named once, its description and fields
    /// within their caps, none a read, and none takes a bundle, a secret's
    /// value or a way to connect a View's sign-in.
    #[test]
    fn the_three_tools_say_what_they_do_and_take_no_secret() {
        let specs = specs();
        assert_eq!(specs.iter().map(|tool| tool.name.as_str()).collect::<Vec<_>>(), TOOLS);
        for tool in &specs {
            assert!(is_tool(&tool.name) && !configured_name(&tool.name).is_empty(), "{}", tool.name);
            assert!(!tool.reads, "{}: a change may be sent", tool.name);
            assert!(tool.description.chars().count() <= crate::tools::TOOL_DESCRIPTION_CHARS && !tool.description.contains('\n'), "{}", tool.name);
            assert!(tool.label.as_deref().is_some_and(|label| !label.ends_with('.') && label.chars().count() <= crate::tools::LABEL_CHARS), "{}", tool.name);
            let properties = tool.input["properties"].as_object().unwrap_or_else(|| panic!("{} has fields", tool.name));
            for (field, schema) in properties {
                assert!(!pill_proto::SECRET_FIELDS.contains(&field.as_str()) && field != "bundle" && field != "key", "{} takes `{field}`", tool.name);
                let said = schema["description"].as_str().unwrap_or_default();
                assert!(said.chars().count() <= crate::tools::FIELD_DESCRIPTION_CHARS && !said.contains('\n'), "{}.{field}", tool.name);
            }
            assert_eq!(tool.input["required"][0], "action", "{}", tool.name);
        }
        let auth = specs.iter().find(|tool| tool.name == SIDEBAR_PAGE_AUTH).unwrap();
        let actions: Vec<&str> = auth.input["properties"]["action"]["enum"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
        assert_eq!(actions, ["status", "list", "disconnect"], "no `connect` action");
        assert!(auth.input["properties"].get("bundle").is_none());
        // Each change goes through its command, which no tool of its own
        // offers.
        for (command, tool) in pill_proto::SENT_THROUGH_HUB_TOOLS {
            assert!(is_tool(tool), "{tool}");
            assert!(!pill_proto::offered_to_threads(command, pill_proto::Caller::Member), "{command}");
        }
    }

    /// What each action reads as: a change named by its words alone, and a
    /// View's sign-in never connected through the tool.
    #[test]
    fn each_action_reads_as_a_read_or_a_change_and_connect_is_no_action() {
        let sign_in: SignInArgs = serde_json::from_value(json!({ "action": "start", "harness": "muse", "node": "nod_01ARZ3NDEKTSV4RRFFQ69G5F01" })).unwrap();
        assert_eq!(sign_in.action, SignInAsked::Start);
        assert!(sign_in.node.is_some());
        let status: SignInArgs = serde_json::from_value(json!({ "action": "status", "harness": "muse" })).unwrap();
        assert_eq!(status.action, SignInAsked::Status);
        assert!(status.node.is_none());
        let check: UpdatesArgs = serde_json::from_value(json!({ "action": "check", "harness": "claude-code" })).unwrap();
        assert_eq!(check.action, UpdatesAsked::Check);
        let auth: AuthArgs = serde_json::from_value(json!({ "action": "list", "page": "spg_01JD0000000000000000000019" })).unwrap();
        assert_eq!((auth.action, auth.scope), (AuthAsked::List, PageAuthScope::Page));
        assert!(serde_json::from_value::<AuthArgs>(json!({ "action": "connect", "provider": "github" })).is_err());
        assert!(serde_json::from_value::<SignInArgs>(json!({ "action": "steal", "harness": "muse" })).is_err());
        assert!(told([None, Some("Office is away")].into_iter()).is_err());
        assert!(told([None, None].into_iter()).is_ok());
    }

    /// The tool says a status never carries a waiting sign-in's code, and
    /// where a start's address and code go: to the member alone. And a
    /// status row is given with neither (TP-2 A1).
    #[test]
    fn a_sign_ins_code_is_for_the_member_alone() {
        let specs = specs();
        let sign_in = specs.iter().find(|tool| tool.name == HARNESS_SIGN_IN).unwrap();
        assert!(sign_in.description.contains("never a waiting sign-in's code"), "{}", sign_in.description);
        assert!(sign_in.description.contains("for the member alone, never a contact or a channel"), "{}", sign_in.description);
        let mut rows = vec![pill_proto::client::NodeHarnessSignIn {
            node: "nod_01JD0000000000000000000001".parse().unwrap(),
            name: "Laptop".into(),
            online: true,
            supported: true,
            state: "waiting".into(),
            label: None,
            avatar_url: None,
            verification_url: Some("https://muse.invalid/device".into()),
            user_code: Some("ABCD-1234".into()),
            usage: None,
            error: None,
        }];
        without_codes(&mut rows);
        assert_eq!((rows[0].verification_url.as_deref(), rows[0].user_code.as_deref(), rows[0].state.as_str()), (None, None, "waiting"));
    }

    /// A change a call sends goes under an id of that call alone: the same
    /// call sent again is the same command (replayed, never a second ask),
    /// another call another.
    #[test]
    fn a_change_goes_under_its_calls_id() {
        let thread: ThreadId = pill_proto::IdGen::new().id(1);
        let once = crate::tools::command_id(&thread, "call-7", "harness.sign_in", None);
        assert_eq!(once, crate::tools::command_id(&thread, "call-7", "harness.sign_in", None));
        assert_ne!(once, crate::tools::command_id(&thread, "call-8", "harness.sign_in", None));
    }

    /// Never a project's worker's or a reader's: the owner's assistant's,
    /// Home's and, lazily since TP-4 (`hive_full_lazy`), a project's Hive's
    /// (in no core list).
    #[test]
    fn a_worker_is_never_offered_them_and_a_hive_finds_them() {
        use crate::tools::AssistantCaller;
        for name in TOOLS {
            for caller in [AssistantCaller::Worker { drafts_outward: false }, AssistantCaller::Worker { drafts_outward: true }] {
                assert!(!crate::tools::allowed(name, &caller), "{name}: {caller:?}");
            }
            assert!(crate::tools::allowed(name, &AssistantCaller::Hive) && !crate::tools::listed(name, &AssistantCaller::Hive), "{name}");
            for caller in [AssistantCaller::Owner, AssistantCaller::Work] {
                assert!(crate::tools::allowed(name, &caller), "{name}: {caller:?}");
            }
        }
    }

    /// Who may call them ([`caller_in`]): the owner's own thread, for a
    /// read or a change, acting for the owner; never a contact's
    /// conversation, never a thread with a side in a sealed compartment,
    /// and a thread that only reads, a read alone.
    #[test]
    fn a_contacts_conversation_a_sealed_side_and_a_reader_asking_a_change_are_refused() {
        use pill_record::RecordStore as _;
        let mut store = SqliteStore::in_memory().unwrap();
        let now = 1_800_000_000_000;
        let owner: MemberId = store.init("A workspace", "The owner", now).unwrap();
        let me = Actor::Member { member: owner.clone() };
        let mut n = 0;
        let mut made = |store: &mut SqliteStore, by: &Actor, name: &str, args: Value| -> String {
            n += 1;
            let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap();
            match store.apply(&pill_proto::Envelope::new(format!("c{n}"), by.clone(), command), now) {
                Ok(applied) => match applied.output {
                    pill_proto::Output::Created { row } => row.id,
                    other => format!("{other:?}"),
                },
                Err(rejected) => panic!("{name} refused: {rejected:?}"),
            }
        };
        let row = |store: &SqliteStore, id: &str| store.find::<pill_proto::Thread>(id).unwrap().unwrap();

        // The owner's own thread, outside projects: for the owner.
        let own = made(&mut store, &me, "thread.create", json!({ "title": "Errands" }));
        for changes in [false, true] {
            assert_eq!(caller_in(&store, &row(&store, &own), changes).unwrap(), Ok(Some(owner.clone())), "changes: {changes}");
        }

        // A contact's conversation, as the record tags one: neither.
        let mut contact = row(&store, &own);
        contact.assistant = Some(pill_proto::AssistantSession {
            session_context: pill_proto::SessionContext::MessageAssistant,
            contact_id: pill_proto::IdGen::new().id(3),
            contact_name: "Noor".into(),
            contact_tier: pill_proto::Tier::Trusted,
            line: "iMessage".into(),
            agent: false,
            stored: false,
            reads: false,
        });
        for changes in [false, true] {
            assert_eq!(caller_in(&store, &contact, changes).unwrap(), Err(CONTACT_REFUSED), "changes: {changes}");
        }

        // A thread of a project in a sealed compartment: neither.
        let books = made(&mut store, &me, "project.create", json!({ "name": "Client books" }));
        let client = made(&mut store, &me, "compartment.create", json!({ "name": "Client", "sealed": true }));
        made(&mut store, &me, "project.set_compartment", json!({ "project": books, "compartment": client }));
        let walled = made(&mut store, &me, "thread.create", json!({ "project": books, "title": "Ledger" }));
        for changes in [false, true] {
            assert_eq!(caller_in(&store, &row(&store, &walled), changes).unwrap(), Err(SEALED_REFUSED), "changes: {changes}");
        }

        // A thread whose role only reads: a read, never a change.
        let film = made(&mut store, &me, "project.create", json!({ "name": "Film" }));
        let hive = made(&mut store, &me, "thread.create", json!({ "project": film, "title": "Film" }));
        let reviewer = made(&mut store, &me, "role.create", json!({ "scope": { "kind": "project", "project": film }, "name": "reviewer", "reads_only": true }));
        let reader = made(&mut store, &Actor::Thread { thread: hive.parse().unwrap() }, "thread.create", json!({ "project": film, "title": "Review", "role": reviewer }));
        assert_eq!(caller_in(&store, &row(&store, &reader), true).unwrap(), Err(READS_ONLY_REFUSED));
        assert_eq!(caller_in(&store, &row(&store, &reader), false).unwrap(), Ok(Some(owner)));
    }

    /// P2-4: a thread is told only of the machines it may see
    /// (`crate::files::nodes_seen`): a machine whose place reaches nothing
    /// but a sealed project is left out of its reads, and named, refused
    /// word for word as a machine not paired. The member is told of every
    /// one.
    #[tokio::test]
    async fn a_machine_the_thread_is_not_told_of_is_refused_as_not_paired() {
        async fn made(record: &Record, by: &Actor, id: &str, name: &str, args: Value) -> String {
            let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap();
            match record.apply(pill_proto::Envelope::new(id, by.clone(), command)).await {
                Ok(applied) => match applied.output {
                    pill_proto::Output::Created { row } => row.id,
                    other => format!("{other:?}"),
                },
                Err(rejected) => panic!("{name} refused: {rejected:?}"),
            }
        }
        let dir = crate::nodes::door_tests::scratch("sign-in-told-of");
        let (record, owner, studio, _transcripts) = crate::nodes::door_tests::with_a_node(&dir).await;
        let me = Actor::Member { member: owner.clone() };
        let vault: NodeId = made(&record, &me, "told-pair", "node.pair", json!({ "name": "Vault", "public_key": crate::keys::digest("the vault machine's own key, long enough") })).await.parse().unwrap();
        // The vault's place reaches a sealed project's threads alone.
        let books = made(&record, &me, "told-project", "project.create", json!({ "name": "Client books" })).await;
        let client = made(&record, &me, "told-compartment", "compartment.create", json!({ "name": "Client", "sealed": true })).await;
        made(&record, &me, "told-seal", "project.set_compartment", json!({ "project": books, "compartment": client })).await;
        let of = vault.clone();
        let place = record
            .read(move |store| store.all::<pill_proto::Place>())
            .await
            .unwrap()
            .into_iter()
            .find(|place| place.node.as_ref() == Some(&of))
            .expect("a paired machine has a place")
            .id;
        let reach = json!({ "projects": { "kind": "only", "projects": [books] }, "threads": { "kind": "none" } });
        made(&record, &me, "told-reach", "reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": reach })).await;
        let thread: ThreadId = made(&record, &me, "told-thread", "thread.create", json!({ "title": "Errands" })).await.parse().unwrap();

        let seen = told_of(&record, &thread, None).await.unwrap().expect("a thread is told of some");
        assert!(seen.contains(&studio) && !seen.contains(&vault), "{seen:?}");
        assert_eq!(told_of(&record, &thread, Some(&studio)).await.unwrap(), Some(seen.clone()));
        let refused = told_of(&record, &thread, Some(&vault)).await.unwrap_err();
        assert_eq!(refused, format!("no machine is paired as {vault}"), "as a machine not paired");
        assert_eq!(refused, not_paired(&vault));
        // A read's rows: the machine it is not told of left out.
        let mut rows = vec![studio.clone(), vault.clone()];
        rows.retain(|node| crate::files::node_told(Some(&seen), node));
        assert_eq!(rows, std::slice::from_ref(&studio));
        // The member: every machine.
        assert_eq!(crate::files::nodes_seen(&record, &me).await.unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
