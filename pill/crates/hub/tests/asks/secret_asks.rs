//! B28: a native `secret` ask part, end to end on the hub. The member pastes
//! a secret in Needs you; the hub takes it out of the answer, keeps it
//! sealed in its key store under the part's `name`, and the record is given
//! `given` naming that key, never the value. The value is nowhere in the
//! hub's folder in plain (the key store seals it), in a refusal, or in what
//! the asker is told. Only the member answers with a secret; a batch never
//! carries one; a caller never names the kept key itself; a refusal puts
//! back what was kept before; a saved secret may be picked instead, never
//! one the hub keeps for itself.
//!
//! The client's feed hands the hub a command already read
//! (`WayIn::apply`); a tool or the socket sends its arguments
//! (`WayIn::send`). Both are covered.
//!
//! Run with `cargo test -p pill-hub --test asks secret_asks::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::{Actor, Applied, AskId, Command, Envelope, MemberId, ProjectId, Rejected, ThreadId};
use serde_json::{json, Value};

const MASTER: &str = "0101010101010101010101010101010101010101010101010101010101010101";
const T0: i64 = 1_900_000_000_000;
const VALUE: &str = "ghp_b28-pasted-value-0123456789abcdef";

struct Hubbed {
    hub: Hub,
    owner: MemberId,
    data: std::path::PathBuf,
    _scratch: Scratch,
}

async fn start_hub(name: &str) -> Hubbed {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.master_key = Some(pill_hub::keys::Kek::from_hex(MASTER).unwrap());
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock).await.unwrap();
    Hubbed { hub, owner, data, _scratch: scratch }
}

impl Hubbed {
    fn member(&self) -> Actor {
        Actor::Member { member: self.owner.clone() }
    }

    /// As the client's feed sends it: the command read already.
    async fn feed(&self, id: &str, name: &str, args: Value) -> Result<Applied, Rejected> {
        let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"));
        self.hub.way.apply(Envelope::new(id.to_owned(), self.member(), command)).await
    }

    /// As a tool or the socket sends it: its arguments.
    async fn send(&self, name: &str, args: Value) -> Result<Applied, Rejected> {
        self.hub.way.send(self.member(), None, name, args, vec![]).await
    }

    fn version(&self, name: &str) -> Option<u64> {
        self.hub.keys.secret_names().into_iter().find(|(n, _)| n == name).map(|(_, v)| v)
    }

    /// An ask for a secret kept as `name`, raised by the member.
    async fn raise(&self, name: &str) -> AskId {
        let raised = self
            .send(
                "ask.raise",
                json!({
                    "title": "A GitHub token for the release job",
                    "parts": [{ "id": "token", "kind": "secret", "name": name, "what": "A token that opens pull requests", "service": "GitHub", "env": "GITHUB_TOKEN" }]
                }),
            )
            .await
            .expect("raised");
        match raised.output {
            pill_proto::Output::Raised { ask } => ask.id,
            other => panic!("{other:?}"),
        }
    }

    /// The member on the hub's socket, as the app's other screens are.
    fn client(&self) -> Client {
        Client::connect(&self.hub.config.socket, json!({ "kind": "member", "member": self.owner.to_string(), "key": self.hub.keys.local_key() }))
    }

    /// An ask for a secret kept as `name`, raised by a thread, as an agent
    /// raises one.
    fn raise_from(&self, thread: &str, name: &str) -> AskId {
        let mut agent = connect_thread(&self.hub, &ThreadId::parse(thread).unwrap(), T0);
        let raised = agent
            .cmd(
                "ask.raise",
                json!({
                    "title": "A token for the deploy",
                    "context": "The deploy needs a token and none is kept for it yet.",
                    "parts": [{ "id": "token", "kind": "secret", "name": name, "what": "A token the deploy runs with" }]
                }),
            )
            .unwrap_or_else(|refused| panic!("raised: {refused}"));
        AskId::parse(raised["output"]["ask"]["id"].as_str().unwrap()).unwrap()
    }

    /// Whether a thread's `secrets.list` names `name`.
    fn thread_sees(&self, thread: &str, name: &str) -> bool {
        let mut client = connect_thread(&self.hub, &ThreadId::parse(thread).unwrap(), T0);
        let answer = client.ask(json!({ "do": "read", "name": "secrets.list", "args": {} }));
        assert_eq!(answer["ok"], true, "{answer}");
        answer["result"]["secrets"].as_array().unwrap().iter().any(|s| s["name"] == name)
    }

    /// Whether a routine of `project` (none: the workspace's) reaches `name`.
    async fn routine_reaches(&self, project: Option<&str>, name: &str) -> bool {
        let project = project.map(|p| ProjectId::parse(p).unwrap());
        let (uses, unowned) = pill_hub::reads::secret_uses_of_work(&self.hub.record, &self.hub.keys, project.as_ref()).await.unwrap();
        uses.get(name).copied().unwrap_or(unowned)
    }

    /// Whether a job of `thread` reaches `name` (`Jobs` reads a thread's
    /// reach so).
    async fn job_reaches(&self, thread: &str, name: &str) -> bool {
        let thread = ThreadId::parse(thread).unwrap();
        let (uses, unowned) = pill_hub::reads::secret_uses_of_thread(&self.hub.record, &self.hub.keys, &thread).await.unwrap();
        uses.get(name).copied().unwrap_or(unowned)
    }

    async fn ask(&self, id: &AskId) -> pill_proto::Ask {
        let id = id.clone();
        self.hub.record.read(move |store| store.find::<pill_proto::Ask>(id.as_str())).await.unwrap().expect("the ask")
    }
}

/// Whether `value` is anywhere in the hub's folder `data`, in plain: the
/// record and its log, transcripts, the key store (which seals what it
/// keeps), whatever else the hub wrote. Read once the hub is stopped.
fn on_disk(data: &std::path::Path, value: &str) -> Vec<String> {
    fn walk(dir: &std::path::Path, value: &[u8], found: &mut Vec<String>) {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, value, found);
            } else if std::fs::read(&path).is_ok_and(|bytes| bytes.windows(value.len()).any(|w| w == value)) {
                found.push(path.display().to_string());
            }
        }
    }
    let mut found = Vec::new();
    walk(data, value.as_bytes(), &mut found);
    found
}

fn pasted(ask: &AskId, value: &str) -> Value {
    json!({ "ask": ask, "part": "token", "value": { "kind": "given", "secret": value }, "through": "the app" })
}

/// Pasted over a secret kept under the name already, as the member says
/// to (`replace`).
fn replacing(ask: &AskId, value: &str) -> Value {
    json!({ "ask": ask, "part": "token", "value": { "kind": "given", "secret": value, "replace": true }, "through": "the app" })
}

fn saved(ask: &AskId, name: &str) -> Value {
    json!({ "ask": ask, "part": "token", "value": { "kind": "given", "saved": name }, "through": "the app" })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pasted_secret_is_kept_sealed_and_only_its_name_reaches_the_record() {
    let h = start_hub("secret-ask-feed").await;
    let ask = h.raise("github-token").await;
    let applied = h.feed("cmd-secret-1", "ask.answer", pasted(&ask, VALUE)).await.expect("kept");
    assert!(!format!("{applied:?}").contains(VALUE));
    assert_eq!(h.version("github-token"), Some(1), "kept under the part's name");
    let row = h.ask(&ask).await;
    assert_eq!(row.state, pill_proto::AskState::Answered);
    assert_eq!(row.parts[0].answer.as_ref().unwrap().value.kept(), Some("github-token"));

    // Told again under the same id (its answer was lost): the first result,
    // the key store untouched.
    let again = h.feed("cmd-secret-1", "ask.answer", pasted(&ask, "another-value-entirely")).await.expect("the first result");
    assert!(again.replayed);
    assert_eq!(h.version("github-token"), Some(1));

    // And by its arguments, as a tool or the socket sends it.
    let second = h.raise("npm-token").await;
    h.send("ask.answer", pasted(&second, "npm_b28-second-value-0123456789")).await.expect("kept");
    assert_eq!(h.version("npm-token"), Some(1));

    h.hub.stop().await;
    for value in [VALUE, "npm_b28-second-value-0123456789", "another-value-entirely"] {
        assert_eq!(on_disk(&h.data, value), Vec::<String>::new(), "{value} is in plain on disk");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_member_keeps_a_secret_and_never_in_a_batch_or_by_naming_the_key() {
    let h = start_hub("secret-ask-who").await;
    let ask = h.raise("github-token").await;

    // A thread: refused, its value dropped unread.
    let thread = Actor::Thread { thread: ThreadId::parse("thr_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap() };
    let refused = h.hub.way.send(thread, None, "ask.answer", pasted(&ask, VALUE), vec![]).await.expect_err("a thread never keeps a secret");
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    assert!(!format!("{refused:?}").contains(VALUE));

    // A batch: refused whole.
    let batch = json!({ "answers": [{ "ask": ask, "part": "token", "value": { "kind": "given", "secret": VALUE } }], "through": "the app" });
    let refused = h.send("ask.answer_many", batch).await.expect_err("never in a batch");
    assert!(refused.to_string().contains("never in a batch"), "{refused}");
    assert!(!refused.to_string().contains(VALUE));

    // The kept key named by the caller: never taken, so the answer reads as
    // a bare `given`, which a `secret` part refuses.
    let named = json!({ "ask": ask, "part": "token", "value": { "kind": "given", "kept": "github-token" }, "through": "the app" });
    let refused = h.send("ask.answer", named).await.expect_err("the hub's to fill");
    assert!(refused.to_string().contains("pasting its value in Inbox"), "{refused}");

    // Pasted on a part that is not a secret: refused, nothing kept.
    let other = h
        .send("ask.raise", json!({ "title": "The code", "parts": [{ "id": "token", "kind": "private", "what": "The code sent to your phone" }] }))
        .await
        .unwrap();
    let pill_proto::Output::Raised { ask: other } = other.output else { panic!() };
    let refused = h.send("ask.answer", pasted(&other.id, VALUE)).await.expect_err("not a secret part");
    assert!(refused.to_string().contains("only a `secret` part takes a secret"), "{refused}");

    assert_eq!(h.version("github-token"), None, "nothing was kept");
    assert!(h.ask(&ask).await.parts[0].answer.is_none());
    h.hub.stop().await;
    assert_eq!(on_disk(&h.data, VALUE), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_answer_puts_back_what_was_kept_before() {
    let h = start_hub("secret-ask-put-back").await;
    // Kept before, under the name asked for: a refusal keeps it as it was
    // (a newer version of the same value; versions only rise).
    h.hub.keys.put_secret("github-token", "the-old-value-kept-before", 1).unwrap();
    let ask = h.raise("github-token").await;
    let mut noted = replacing(&ask, VALUE);
    noted["note"] = json!("for the release job only");
    let refused = h.send("ask.answer", noted).await.expect_err("a secret takes no note");
    assert!(refused.to_string().contains("takes no note"), "{refused}");
    assert!(!refused.to_string().contains(VALUE));
    // Kept at 1, written over at 2, put back at 3: the old value.
    assert_eq!(h.hub.keys.test_secret("github-token"), Some(("the-old-value-kept-before".to_owned(), 3)), "the old one is kept");
    assert!(h.ask(&ask).await.parts[0].answer.is_none());

    // None kept before: refused, none kept after.
    let fresh = h.raise("fresh-token").await;
    let mut noted = pasted(&fresh, VALUE);
    noted["note"] = json!("x");
    h.send("ask.answer", noted).await.expect_err("a secret takes no note");
    assert_eq!(h.version("fresh-token"), None);

    // Answered, then answered again: the second is refused before anything
    // is kept.
    h.send("ask.answer", pasted(&fresh, VALUE)).await.expect("kept");
    let version = h.version("fresh-token");
    h.send("ask.answer", pasted(&fresh, "a-second-value-0123456789")).await.expect_err("answered already");
    assert_eq!(h.version("fresh-token"), version, "not touched");
    h.hub.stop().await;
    assert_eq!(on_disk(&h.data, VALUE), Vec::<String>::new());
    assert_eq!(on_disk(&h.data, "a-second-value-0123456789"), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_saved_secret_may_be_picked_but_never_one_the_hub_keeps_for_itself() {
    let h = start_hub("secret-ask-saved").await;
    h.hub.keys.put_secret("deploy-key", "deploy-key-value-0123456789", 1).unwrap();
    let ask = h.raise("github-token").await;

    // None kept under that name: refused.
    let refused = h.send("ask.answer", saved(&ask, "nothing-kept-here")).await.expect_err("none kept");
    assert!(refused.to_string().contains("no secret is kept under `nothing-kept-here`"), "{refused}");
    // The hub's own: refused, whether kept or not.
    for own in ["signin:claude", "pill-router:key", "api:openrouter", "account:Claude", "dictation:openai"] {
        let refused = h.send("ask.answer", saved(&ask, own)).await.expect_err("the hub's own");
        assert!(refused.to_string().contains("keeps for itself"), "{own}: {refused}");
    }
    // A secret the hub kept for a channel it was pasted for: its own too.
    h.feed("cmd-chan-1", "channel.add", json!({ "name": "Old Line", "kind": "legacy", "secrets": [{ "name": "token", "value": "chan-token-0123456789" }] }))
        .await
        .expect("added");
    let refused = h.send("ask.answer", saved(&ask, "channel:old-line:token")).await.expect_err("the hub's own");
    assert!(refused.to_string().contains("keeps for itself"), "{refused}");
    // Both at once: refused.
    let both = json!({ "ask": ask, "part": "token", "value": { "kind": "given", "secret": VALUE, "saved": "deploy-key" }, "through": "the app" });
    assert!(h.send("ask.answer", both).await.expect_err("one or the other").to_string().contains("not both"));

    // The member's own: picked, named, and left as it was.
    h.send("ask.answer", saved(&ask, "deploy-key")).await.expect("picked");
    assert_eq!(h.version("deploy-key"), Some(1));
    assert_eq!(h.version("github-token"), None, "nothing new was kept");
    assert_eq!(h.ask(&ask).await.parts[0].answer.as_ref().unwrap().value.kept(), Some("deploy-key"));
    h.hub.stop().await;
}

/// P1-2: a secret kept before (picked as saved, or written over) answered
/// for an open project's ask only adds that project's reach: every thread
/// and routine that reached it still does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_existing_secret_answered_for_an_open_project_keeps_everyones_reach() {
    let h = start_hub("secret-ask-reach-open").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let b = member.created("project.create", json!({ "name": "Docs" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let in_b = member.created("thread.create", json!({ "project": b, "title": "Docs build" }));
    member.harness("a-harness");
    let outside = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    h.hub.keys.put_secret("GITHUB_TOKEN", "kept-before-0123456789", T0).unwrap();
    h.hub.keys.put_secret("NPM_TOKEN", "kept-before-npm-0123456789", T0).unwrap();

    // Picked as saved, and written over with a paste.
    let picked = h.raise_from(&in_a, "GITHUB_TOKEN");
    h.send("ask.answer", saved(&picked, "GITHUB_TOKEN")).await.expect("picked");
    let over = h.raise_from(&in_a, "NPM_TOKEN");
    h.send("ask.answer", replacing(&over, "npm-written-over-0123456789")).await.expect("written over");
    assert!(!h.ask(&over).await.parts[0].answer.as_ref().unwrap().value.fresh(), "kept before: not new");

    for name in ["GITHUB_TOKEN", "NPM_TOKEN"] {
        for thread in [&in_a, &in_b, &outside] {
            assert!(h.thread_sees(thread, name), "{name}: thread {thread}");
        }
        for project in [Some(a.as_str()), Some(b.as_str()), None] {
            assert!(h.routine_reaches(project, name).await, "{name}: routine of {project:?}");
        }
    }
    h.hub.stop().await;
}

/// Track 3 (Review 1 P2-2), in place of B28's P1-2: a workspace's secret
/// kept before is never picked into a sealed project's work, nor written
/// over from it: the sealed project keeps a secret of its own instead. No
/// one's reach changes; a sealed project apart never reaches it either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_existing_secret_is_never_picked_into_a_sealed_project() {
    let h = start_hub("secret-ask-reach-sealed-saved").await;
    let mut member = h.client();
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let t = member.created("project.create", json!({ "name": "Client T" }));
    let a = member.created("project.create", json!({ "name": "Website" }));
    for (project, name) in [(&s, "S"), (&t, "T")] {
        let sealed = member.created("compartment.create", json!({ "name": name, "sealed": true }));
        member.done("project.set_compartment", json!({ "project": project, "compartment": sealed }));
    }
    let in_s = member.created("thread.create", json!({ "project": s, "title": "Client S deploy" }));
    let in_t = member.created("thread.create", json!({ "project": t, "title": "Client T deploy" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    h.hub.keys.put_secret("SHARED_TOKEN", "shared-before-0123456789", T0).unwrap();
    assert!(!h.thread_sees(&in_s, "SHARED_TOKEN") && !h.routine_reaches(Some(s.as_str()), "SHARED_TOKEN").await, "sealed: not yet");

    let ask = h.raise_from(&in_s, "SHARED_TOKEN");
    for answer in [saved(&ask, "SHARED_TOKEN"), replacing(&ask, "written-from-the-sealed-side-0123456789"), pasted(&ask, "pasted-from-the-sealed-side-0123456789")] {
        let refused = h.send("ask.answer", answer).await.expect_err("across the wall");
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
        let said = refused.to_string();
        assert!(said.contains("never picked or written over from here") && !said.contains("pick it as saved") && !said.contains("replace"), "{said}");
    }
    assert_eq!(h.hub.keys.test_secret("SHARED_TOKEN").map(|(v, _)| v).as_deref(), Some("shared-before-0123456789"), "untouched");
    assert!(h.ask(&ask).await.parts[0].answer.is_none());

    assert!(!h.thread_sees(&in_s, "SHARED_TOKEN") && !h.routine_reaches(Some(s.as_str()), "SHARED_TOKEN").await, "the sealed project never reaches it");
    assert!(h.thread_sees(&in_a, "SHARED_TOKEN") && h.routine_reaches(Some(a.as_str()), "SHARED_TOKEN").await, "an open project still does");
    assert!(h.routine_reaches(None, "SHARED_TOKEN").await, "the workspace's routines still do");
    assert!(!h.thread_sees(&in_t, "SHARED_TOKEN") && !h.routine_reaches(Some(t.as_str()), "SHARED_TOKEN").await, "another sealed project never does");
    h.hub.stop().await;
}

/// P1-2: a new secret pasted for a sealed project's ask stays that
/// project's own: nothing outside its compartment is told of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_secret_pasted_for_a_sealed_project_stays_its_own() {
    let h = start_hub("secret-ask-reach-sealed-new").await;
    let mut member = h.client();
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let a = member.created("project.create", json!({ "name": "Website" }));
    let sealed = member.created("compartment.create", json!({ "name": "S", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": s, "compartment": sealed }));
    let in_s = member.created("thread.create", json!({ "project": s, "title": "Client S deploy" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    member.harness("a-harness");
    let outside = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));

    let ask = h.raise_from(&in_s, "S_TOKEN");
    h.send("ask.answer", pasted(&ask, "s-new-value-0123456789")).await.expect("kept");
    assert!(h.ask(&ask).await.parts[0].answer.as_ref().unwrap().value.fresh(), "new");

    assert!(h.thread_sees(&in_s, "S_TOKEN") && h.routine_reaches(Some(s.as_str()), "S_TOKEN").await, "its own");
    assert!(!h.thread_sees(&outside, "S_TOKEN"), "an open thread outside");
    assert!(!h.thread_sees(&in_a, "S_TOKEN") && !h.routine_reaches(Some(a.as_str()), "S_TOKEN").await, "an open project");
    assert!(!h.routine_reaches(None, "S_TOKEN").await, "the workspace's routines");
    // A new one for an open project (Track 3): that project's own unless it
    // asked for the workspace's reach.
    let open = h.raise_from(&in_a, "A_TOKEN");
    h.send("ask.answer", pasted(&open, "a-new-value-0123456789")).await.expect("kept");
    assert!(h.thread_sees(&in_a, "A_TOKEN") && h.routine_reaches(Some(a.as_str()), "A_TOKEN").await, "its own");
    assert!(!h.routine_reaches(None, "A_TOKEN").await, "not the workspace's routines");
    assert!(!h.thread_sees(&in_s, "A_TOKEN"), "a sealed project never reaches it");
    h.hub.stop().await;
}

/// P2-2: two answers at once never lose the secret: one is kept and
/// recorded, the other refused without touching it; two asks for the same
/// name at once each keep theirs in turn, never putting back over the
/// other's.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_answers_at_once_never_lose_the_secret() {
    let h = start_hub("secret-ask-race").await;
    for round in 0..4 {
        let name = format!("RACE_TOKEN_{round}");
        let ask = h.raise(&name).await;
        let (one, two) = (format!("first-device-value-{round}-0123456789"), format!("second-device-value-{round}-0123456789"));
        let (id_a, id_b) = (format!("race-a-{round}"), format!("race-b-{round}"));
        let (a, b) = tokio::join!(h.feed(&id_a, "ask.answer", pasted(&ask, &one)), h.feed(&id_b, "ask.answer", pasted(&ask, &two)));
        assert!(a.is_ok() != b.is_ok(), "one is kept, one refused: {a:?} {b:?}");
        let won = if a.is_ok() { &one } else { &two };
        assert_eq!(h.hub.keys.test_secret(&name).map(|(value, _)| value).as_ref(), Some(won), "the value recorded is the one kept");
        assert_eq!(h.ask(&ask).await.parts[0].answer.as_ref().unwrap().value.kept(), Some(name.as_str()));
    }
    // Two asks for one name: each kept in turn; the last kept is there.
    let (first, second) = (h.raise("SHARED_RACE").await, h.raise("SHARED_RACE").await);
    let (a, b) = tokio::join!(h.feed("race-c", "ask.answer", replacing(&first, "first-ask-value-0123456789")), h.feed("race-d", "ask.answer", replacing(&second, "second-ask-value-0123456789")));
    a.expect("the first ask's");
    b.expect("the second ask's");
    let (value, version) = h.hub.keys.test_secret("SHARED_RACE").unwrap();
    assert_eq!(version, 2);
    assert!(value == "first-ask-value-0123456789" || value == "second-ask-value-0123456789", "{value}");
    h.hub.stop().await;
}

/// M1: an optional secret part left open on an answered ask still takes
/// its value, as the record takes a late answer to it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_late_optional_secret_is_kept() {
    let h = start_hub("secret-ask-late").await;
    let raised = h
        .send(
            "ask.raise",
            json!({
                "title": "The deploy",
                "parts": [
                    { "id": "go", "kind": "text", "question": "Which branch goes out?" },
                    { "id": "token", "kind": "secret", "name": "LATE_TOKEN", "what": "A token for later", "required": false }
                ]
            }),
        )
        .await
        .expect("raised");
    let pill_proto::Output::Raised { ask } = raised.output else { panic!() };
    h.send("ask.answer", json!({ "ask": ask.id, "part": "go", "value": { "kind": "text", "text": "main" }, "through": "the app" })).await.expect("answered");
    assert_eq!(h.ask(&ask.id).await.state, pill_proto::AskState::Answered);
    h.send("ask.answer", pasted(&ask.id, "late-value-0123456789")).await.expect("kept late");
    assert_eq!(h.hub.keys.test_secret("LATE_TOKEN").map(|(v, _)| v).as_deref(), Some("late-value-0123456789"));
    assert_eq!(h.ask(&ask.id).await.part("token").unwrap().answer.as_ref().unwrap().value.kept(), Some("LATE_TOKEN"));
    h.hub.stop().await;
}

/// P2-1: `thread.respond` never names a kept secret, nor carries one: the
/// hub refuses it before the record, whatever it names.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_respond_never_names_a_kept_secret() {
    let h = start_hub("secret-ask-respond").await;
    let mut member = h.client();
    member.harness("a-harness");
    let asker = member.created("thread.create", json!({ "title": "Release job", "harness": "a-harness" }));
    let ask = h.raise_from(&asker, "GITHUB_TOKEN");
    for forged in [
        json!({ "kind": "given", "kept": "api:openrouter" }),
        json!({ "kind": "given", "kept": "foo" }),
        json!({ "kind": "given", "secret": VALUE }),
        json!({ "kind": "given", "kept_for": { "kind": "workspace" } }),
    ] {
        let refused = h.send("thread.respond", json!({ "thread": asker, "request": ask, "response": forged.clone() })).await.expect_err("never through respond");
        assert!(refused.to_string().contains("pasting its value in Inbox"), "{forged}: {refused}");
        assert!(!refused.to_string().contains(VALUE));
    }
    assert!(h.ask(&ask).await.parts[0].answer.is_none());
    h.hub.stop().await;
    assert_eq!(on_disk(&h.data, VALUE), Vec::<String>::new());
}

/// M2: `secrets.list` flags the secrets the hub keeps for itself, so the
/// saved picker never offers one the hub would refuse.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_secrets_the_hub_keeps_for_itself_are_flagged() {
    let h = start_hub("secret-ask-hub-owned").await;
    h.hub.keys.put_secret("deploy-key", "deploy-key-value-0123456789", T0).unwrap();
    h.feed("cmd-chan-1", "channel.add", json!({ "name": "Old Line", "kind": "legacy", "secrets": [{ "name": "token", "value": "chan-token-0123456789" }] }))
        .await
        .expect("added");
    let listed = h.client().get("read", json!({ "name": "secrets.list", "args": {} }));
    let of = |name: &str| listed["secrets"].as_array().unwrap().iter().find(|s| s["name"] == name).cloned().unwrap_or_else(|| panic!("{name}: {listed}"));
    assert_eq!(of("channel:old-line:token")["hub_owned"], json!(true), "{listed}");
    assert!(of("deploy-key").get("hub_owned").is_none(), "{listed}");
    h.hub.stop().await;
}

/// An ask for a secret raised by a thread with a `scope`.
fn raise_scoped(h: &Hubbed, thread: &str, name: &str, scope: &str) -> Result<AskId, String> {
    let mut agent = connect_thread(&h.hub, &ThreadId::parse(thread).unwrap(), T0);
    agent
        .cmd(
            "ask.raise",
            json!({
                "title": "A token for the deploy",
                "context": "The deploy needs a token and none is kept for it yet.",
                "parts": [{ "id": "token", "kind": "secret", "name": name, "what": "A token the deploy runs with", "scope": scope }]
            }),
        )
        .map(|raised| AskId::parse(raised["output"]["ask"]["id"].as_str().unwrap()).unwrap())
        .map_err(|refused| refused.to_string())
}

/// Track 3 (Point 6, 16): a value pasted under a name a secret is kept
/// under already is refused (`secret_exists`), nothing written, unless the
/// member says `replace`; how each was kept is written with the answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_kept_secret_is_written_over_only_when_the_member_says_so() {
    let h = start_hub("secret-ask-replace").await;
    h.hub.keys.put_secret("github-token", "the-one-kept-before-0123456789", T0).unwrap();
    let ask = h.raise("github-token").await;
    let refused = h.send("ask.answer", pasted(&ask, VALUE)).await.expect_err("kept already");
    assert!(matches!(&refused, Rejected::SecretExists { name, .. } if name == "github-token"), "{refused:?}");
    assert_eq!(serde_json::to_value(&refused).unwrap()["why"], "secret_exists");
    assert!(!refused.to_string().contains(VALUE));
    assert_eq!(h.hub.keys.test_secret("github-token").map(|(v, _)| v).as_deref(), Some("the-one-kept-before-0123456789"), "untouched");
    assert!(h.ask(&ask).await.parts[0].answer.is_none());
    h.send("ask.answer", replacing(&ask, VALUE)).await.expect("written over");
    assert_eq!(h.hub.keys.test_secret("github-token").map(|(v, _)| v).as_deref(), Some(VALUE));
    assert_eq!(h.ask(&ask).await.parts[0].answer.as_ref().unwrap().value.how_kept(), Some(pill_proto::HowKept::Replaced));
    // New, and picked as saved.
    let fresh = h.raise("npm-token").await;
    h.send("ask.answer", pasted(&fresh, "npm-new-0123456789")).await.expect("new");
    assert_eq!(h.ask(&fresh).await.parts[0].answer.as_ref().unwrap().value.how_kept(), Some(pill_proto::HowKept::Saved));
    let picked = h.raise("other-token").await;
    h.send("ask.answer", saved(&picked, "npm-token")).await.expect("picked");
    let given = h.ask(&picked).await.parts[0].answer.clone().unwrap();
    assert_eq!((given.value.kept(), given.value.how_kept()), (Some("npm-token"), Some(pill_proto::HowKept::UsedSaved)));
    h.hub.stop().await;
    assert_eq!(on_disk(&h.data, VALUE), Vec::<String>::new());
}

/// Track 3 (Point 2): several lines are kept as pasted, the last line break
/// too; one line is trimmed; nothing but spaces is none; past 64 KiB is
/// refused, its value never said.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_secret_of_several_lines_is_kept_whole_and_one_past_64_kib_is_refused() {
    let h = start_hub("secret-ask-lines").await;
    const KEY: &str = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\n";
    let ask = h.raise("deploy-key").await;
    h.send("ask.answer", pasted(&ask, KEY)).await.expect("kept");
    assert_eq!(h.hub.keys.test_secret("deploy-key").map(|(v, _)| v).as_deref(), Some(KEY), "whole, the last line break too");
    let one = h.raise("one-line").await;
    h.send("ask.answer", pasted(&one, "  ghp_one-line-0123456789\n")).await.expect("kept");
    assert_eq!(h.hub.keys.test_secret("one-line").map(|(v, _)| v).as_deref(), Some("ghp_one-line-0123456789"), "trimmed");
    let blank = h.raise("blank").await;
    let refused = h.send("ask.answer", pasted(&blank, " \n\t\n ")).await.expect_err("empty");
    assert!(refused.to_string().contains("the secret is empty"), "{refused}");
    let big = h.raise("big").await;
    let huge = format!("x{}", "y".repeat(pill_proto::ask::SECRET_VALUE_MOST));
    let refused = h.send("ask.answer", pasted(&big, &huge)).await.expect_err("too big");
    assert!(refused.to_string().contains("at most 64 KiB") && !refused.to_string().contains("yyyy"), "{}", &refused.to_string()[..120.min(refused.to_string().len())]);
    let fits = "z".repeat(8 * 1024);
    h.send("ask.answer", pasted(&big, &fits)).await.expect("under 64 KiB fits");
    assert_eq!(h.version("blank"), None);
    h.hub.stop().await;
}

/// No thread outside the sealed project lists `S_TOKEN`, and no routine
/// outside it (an open project's, the workspace's) reads it.
async fn walled_off(h: &Hubbed, in_a: &str, outside: &str, a: &str) {
    assert!(!h.thread_sees(in_a, "S_TOKEN") && !h.thread_sees(outside, "S_TOKEN"), "no thread outside the wall lists it");
    assert!(!h.routine_reaches(Some(a), "S_TOKEN").await && !h.routine_reaches(None, "S_TOKEN").await, "no routine outside reads it");
}

/// Track 3 (R1): a new secret a sealed project asked for is that project's
/// own for good: its answer taken back, no open project, thread outside,
/// or routine of theirs or the workspace's can list or read it; answered
/// again, it is still that project's alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sealed_projects_new_secret_stays_its_own_when_its_answer_is_taken_back() {
    let h = start_hub("secret-ask-r1").await;
    let mut member = h.client();
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let a = member.created("project.create", json!({ "name": "Website" }));
    let sealed = member.created("compartment.create", json!({ "name": "S", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": s, "compartment": sealed }));
    let in_s = member.created("thread.create", json!({ "project": s, "title": "Client S deploy" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    member.harness("a-harness");
    let outside = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    let ask = h.raise_from(&in_s, "S_TOKEN");
    h.send("ask.answer", pasted(&ask, "s-sealed-value-0123456789")).await.expect("kept");
    assert!(h.thread_sees(&in_s, "S_TOKEN") && h.routine_reaches(Some(s.as_str()), "S_TOKEN").await);
    walled_off(&h, &in_a, &outside, &a).await;

    // Taken back: the secret stays, and stays the sealed project's.
    h.send("ask.take_back", json!({ "ask": ask, "part": "token" })).await.expect("taken back");
    assert!(h.ask(&ask).await.parts[0].answer.is_none());
    assert!(h.version("S_TOKEN").is_some(), "the secret itself is kept");
    walled_off(&h, &in_a, &outside, &a).await;
    assert!(h.thread_sees(&in_s, "S_TOKEN") && h.routine_reaches(Some(s.as_str()), "S_TOKEN").await, "still its own");

    // Answered again (written over, as the member says, or picked): still its own.
    h.send("ask.answer", replacing(&ask, "s-sealed-again-0123456789")).await.expect("kept again");
    walled_off(&h, &in_a, &outside, &a).await;
    h.send("ask.take_back", json!({ "ask": ask, "part": "token" })).await.expect("taken back");
    h.send("ask.answer", saved(&ask, "S_TOKEN")).await.expect("picked");
    walled_off(&h, &in_a, &outside, &a).await;
    assert!(h.thread_sees(&in_s, "S_TOKEN") && h.routine_reaches(Some(s.as_str()), "S_TOKEN").await);

    // A sealed thread never asks for the workspace's reach.
    let refused = raise_scoped(&h, &in_s, "S_WIDE", "workspace").expect_err("never from a sealed compartment");
    assert!(refused.contains("never `workspace`"), "{refused}");
    h.hub.stop().await;
}

/// Track 3: an open project's thread asking for the workspace's reach keeps
/// a new secret for the workspace (outside sealed compartments); asking for
/// its project's, or saying nothing, keeps it that project's alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_secrets_scope_says_who_reaches_a_new_one() {
    let h = start_hub("secret-ask-scope").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let b = member.created("project.create", json!({ "name": "Docs" }));
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let sealed = member.created("compartment.create", json!({ "name": "S", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": s, "compartment": sealed }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let in_s = member.created("thread.create", json!({ "project": s, "title": "Client S deploy" }));

    let wide = raise_scoped(&h, &in_a, "WIDE_TOKEN", "workspace").expect("raised");
    h.send("ask.answer", pasted(&wide, "wide-value-0123456789")).await.expect("kept");
    for project in [Some(a.as_str()), Some(b.as_str()), None] {
        assert!(h.routine_reaches(project, "WIDE_TOKEN").await, "{project:?}");
    }
    assert!(!h.routine_reaches(Some(s.as_str()), "WIDE_TOKEN").await && !h.thread_sees(&in_s, "WIDE_TOKEN"), "never a sealed one");

    let own = raise_scoped(&h, &in_a, "OWN_TOKEN", "project").expect("raised");
    h.send("ask.answer", pasted(&own, "own-value-0123456789")).await.expect("kept");
    assert!(h.routine_reaches(Some(a.as_str()), "OWN_TOKEN").await);
    assert!(!h.routine_reaches(Some(b.as_str()), "OWN_TOKEN").await && !h.routine_reaches(None, "OWN_TOKEN").await);
    h.hub.stop().await;
}

/// Track 3 (Review 1 P2-2): an open project's ask never picks, nor writes
/// over, a sealed project's own secret, whatever name it guesses: the
/// member is told it is kept elsewhere, never offered a way through.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sealed_projects_own_secret_is_never_picked_or_written_over_from_outside() {
    let h = start_hub("secret-ask-wall-in").await;
    let mut member = h.client();
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let a = member.created("project.create", json!({ "name": "Website" }));
    let sealed = member.created("compartment.create", json!({ "name": "S", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": s, "compartment": sealed }));
    let in_s = member.created("thread.create", json!({ "project": s, "title": "Client S deploy" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let own = h.raise_from(&in_s, "S_OWN");
    h.send("ask.answer", pasted(&own, "s-own-value-0123456789")).await.expect("kept");
    let guess = h.raise_from(&in_a, "S_OWN");
    for answer in [pasted(&guess, VALUE), replacing(&guess, VALUE), saved(&guess, "S_OWN")] {
        let refused = h.send("ask.answer", answer).await.expect_err("across the wall");
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
        assert!(!refused.to_string().contains("pick it as saved"), "{refused}");
    }
    assert_eq!(h.hub.keys.test_secret("S_OWN").map(|(v, _)| v).as_deref(), Some("s-own-value-0123456789"), "untouched");
    assert!(!h.thread_sees(&in_a, "S_OWN") && !h.routine_reaches(Some(a.as_str()), "S_OWN").await);
    // Its own project's ask may still write over it, when the member says so.
    let again = h.raise_from(&in_s, "S_OWN");
    let refused = h.send("ask.answer", pasted(&again, VALUE)).await.expect_err("kept already");
    assert!(matches!(&refused, Rejected::SecretExists { name, owner: Some(owner), .. } if name == "S_OWN" && owner == &format!("project:{s}")), "{refused:?}");
    h.send("ask.answer", replacing(&again, VALUE)).await.expect("its own");
    h.hub.stop().await;
}

/// Track 3 (Review 1 P2-1): a project-less helper of a sealed project's
/// thread works for that project: a secret its ask keeps new is that
/// project's own (never the workspace's), and its work reaches what that
/// project reaches, never the workspace's own.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sealed_threads_helper_keeps_and_reaches_as_its_project() {
    let h = start_hub("secret-ask-helper").await;
    let mut member = h.client();
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let sealed = member.created("compartment.create", json!({ "name": "S", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": s, "compartment": sealed }));
    let in_s = member.created("thread.create", json!({ "project": s, "title": "Client S deploy" }));
    member.harness("a-harness");
    let helper = member.created("thread.create", json!({ "title": "Looks it up", "harness": "a-harness", "parent": { "thread": in_s, "as": "helper" } }));
    h.hub.keys.put_secret("WS_ONLY", "workspace-only-0123456789", T0).unwrap();
    let ask = h.raise_from(&helper, "HELPER_TOKEN");
    h.send("ask.answer", pasted(&ask, "helper-value-0123456789")).await.expect("kept");
    assert_eq!(h.hub.keys.secret_owner("HELPER_TOKEN"), Some(pill_hub::keys::SecretOwner::Project(ProjectId::parse(&s).unwrap())), "the sealed project's own");
    assert!(!h.routine_reaches(None, "HELPER_TOKEN").await, "never the workspace's");
    // Its job's reach (`Jobs` reads it so): its project's, behind the wall.
    let thread = ThreadId::parse(&helper).unwrap();
    let (uses, unowned) = pill_hub::reads::secret_uses_of_thread(&h.hub.record, &h.hub.keys, &thread).await.unwrap();
    assert!(uses.get("HELPER_TOKEN").copied().unwrap_or(unowned), "its project's own");
    assert!(!uses.get("WS_ONLY").copied().unwrap_or(unowned), "never the workspace's own");
    h.hub.stop().await;
}

/// Track 3 (Review 1 P2-1): a project's own secret is listed only to that
/// project's work, the same work that may be given it: never to another
/// open project's thread, nor one outside projects.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_projects_own_secret_is_listed_only_to_its_own_work() {
    let h = start_hub("secret-ask-own-list").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let b = member.created("project.create", json!({ "name": "Docs" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let in_b = member.created("thread.create", json!({ "project": b, "title": "Docs build" }));
    member.harness("a-harness");
    let outside = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    let own = raise_scoped(&h, &in_a, "OWN_TOKEN", "project").expect("raised");
    h.send("ask.answer", pasted(&own, "own-value-0123456789")).await.expect("kept");
    assert!(h.thread_sees(&in_a, "OWN_TOKEN") && h.routine_reaches(Some(a.as_str()), "OWN_TOKEN").await, "its own");
    assert!(!h.thread_sees(&in_b, "OWN_TOKEN") && !h.routine_reaches(Some(b.as_str()), "OWN_TOKEN").await, "never another project's");
    assert!(!h.thread_sees(&outside, "OWN_TOKEN") && !h.routine_reaches(None, "OWN_TOKEN").await, "never outside projects");
    h.hub.stop().await;
}

/// Track 3 follow-up (Review 2 M4): an open project's thread asking about
/// a sealed project's item (the ask is filed under the item's project,
/// `derive::ask_place`) straddles the wall: a new secret pasted for it is
/// the sealed project's own, never the open asker's nor the workspace's,
/// and nothing kept outside the wall is picked into it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_straddling_ask_about_a_sealed_projects_item_keeps_its_secret_behind_the_wall() {
    let h = start_hub("secret-ask-straddling").await;
    let mut member = h.client();
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let a = member.created("project.create", json!({ "name": "Website" }));
    let item = member.done("item.file", json!({ "project": s, "title": "Client S deploy" }))["output"]["item"].as_str().unwrap().to_owned();
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let in_s = member.created("thread.create", json!({ "project": s, "title": "Client S work" }));
    h.hub.keys.put_secret("WS_SHARED", "workspace-shared-0123456789", T0).unwrap();
    let part = json!({ "id": "token", "kind": "secret", "name": "STRADDLE_TOKEN", "what": "A token the deploy runs with" });
    let raise = |name: &str| {
        let mut part = part.clone();
        part["name"] = json!(name);
        json!({ "title": "A token for Client S's deploy", "context": "The deploy needs a token and none is kept for it yet.", "thread": in_a, "item": item, "parts": [part] })
    };
    let raised = member.done("ask.raise", raise("STRADDLE_TOKEN"));
    let ask = AskId::parse(raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("{raised}"))).unwrap();
    let picking = member.done("ask.raise", raise("WS_SHARED"));
    let picking = AskId::parse(picking["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("{picking}"))).unwrap();
    // A thread outside projects asking about the sealed item, and the
    // sealed project's own thread asking about an open project's item.
    member.harness("a-harness");
    let outside = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    let open_item = member.done("item.file", json!({ "project": a, "title": "Website copy" }))["output"]["item"].as_str().unwrap().to_owned();
    let from_outside = raise_about(&mut member, &outside, &item, "OUTSIDE_TOKEN");
    let from_sealed = raise_about(&mut member, &in_s, &open_item, "SEALED_ASKER_TOKEN");
    // Sealed since: the asks now straddle the wall.
    let sealed = member.created("compartment.create", json!({ "name": "S", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": s, "compartment": sealed }));
    assert_eq!(h.ask(&ask).await.project.map(|p| p.to_string()), Some(s.clone()), "the premise: filed under the sealed item's project");
    assert_eq!(h.ask(&ask).await.thread.map(|t| t.to_string()), Some(in_a.clone()), "the premise: asked by the open thread");

    h.send("ask.answer", pasted(&ask, "straddle-value-0123456789")).await.expect("kept");
    assert_eq!(h.hub.keys.secret_owner("STRADDLE_TOKEN"), Some(pill_hub::keys::SecretOwner::Project(ProjectId::parse(&s).unwrap())), "the sealed project's own");
    assert!(h.routine_reaches(Some(s.as_str()), "STRADDLE_TOKEN").await && h.thread_sees(&in_s, "STRADDLE_TOKEN"), "its own");
    assert!(!h.thread_sees(&in_a, "STRADDLE_TOKEN") && !h.routine_reaches(Some(a.as_str()), "STRADDLE_TOKEN").await, "never the open asker's");
    assert!(!h.routine_reaches(None, "STRADDLE_TOKEN").await, "never the workspace's");

    // The workspace's own, kept outside the wall, is never picked into it,
    // nor written over from it.
    for answer in [saved(&picking, "WS_SHARED"), replacing(&picking, VALUE)] {
        let refused = h.send("ask.answer", answer).await.expect_err("across the wall");
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    assert_eq!(h.hub.keys.test_secret("WS_SHARED").map(|(v, _)| v).as_deref(), Some("workspace-shared-0123456789"), "untouched");
    assert_eq!(h.hub.keys.secret_owner("WS_SHARED"), None, "still the workspace's");

    // Outside projects, about the sealed item: the sealed project's own
    // (it was the workspace's before M4).
    h.send("ask.answer", pasted(&from_outside, "outside-value-0123456789")).await.expect("kept");
    assert_eq!(h.hub.keys.secret_owner("OUTSIDE_TOKEN"), Some(pill_hub::keys::SecretOwner::Project(ProjectId::parse(&s).unwrap())), "the sealed item's project's");
    // The sealed project's own thread, about an open item: its own, as before.
    h.send("ask.answer", pasted(&from_sealed, "sealed-asker-value-0123456789")).await.expect("kept");
    assert_eq!(h.hub.keys.secret_owner("SEALED_ASKER_TOKEN"), Some(pill_hub::keys::SecretOwner::Project(ProjectId::parse(&s).unwrap())), "the sealed asker's project's");
    h.hub.stop().await;
}

/// An ask for a secret named `name`, raised by the member for `thread`
/// about `item` (filed under the item's project, `derive::ask_place`).
fn raise_about(member: &mut Client, thread: &str, item: &str, name: &str) -> AskId {
    let raised = member.done(
        "ask.raise",
        json!({
            "title": "A token for the deploy",
            "context": "The deploy needs a token and none is kept for it yet.",
            "thread": thread,
            "item": item,
            "parts": [{ "id": "token", "kind": "secret", "name": name, "what": "A token the deploy runs with" }]
        }),
    );
    AskId::parse(raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("{raised}"))).unwrap()
}

/// Track 3 follow-up (Review 1 P2-2): an ask about another open project's
/// item is filed under that project, which a pick lends its reach to. A
/// credential only the asker's project reaches is never picked, nor
/// written over, from it; once the item's project reaches it too, it may be.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_ask_about_another_projects_item_never_lends_the_askers_credential() {
    let h = start_hub("secret-ask-straddling-open").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let o = member.created("project.create", json!({ "name": "Ops" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let in_o = member.created("thread.create", json!({ "project": o, "title": "Ops work" }));
    let item = member.done("item.file", json!({ "project": o, "title": "Rotate the deploy" }))["output"]["item"].as_str().unwrap().to_owned();
    h.hub.keys.put_secret("a-deploy-key", "a-deploy-value-0123456789", T0).unwrap();
    member.done("project.set_sent", json!({ "project": a, "sent": { "credentials": ["a-deploy-key"] } }));
    assert!(h.routine_reaches(Some(a.as_str()), "a-deploy-key").await && !h.routine_reaches(Some(o.as_str()), "a-deploy-key").await, "the premise: A's alone");
    let ask = raise_about(&mut member, &in_a, &item, "a-deploy-key");
    assert_eq!(h.ask(&ask).await.project.map(|p| p.to_string()), Some(o.clone()), "the premise: filed under O");
    for answer in [saved(&ask, "a-deploy-key"), replacing(&ask, VALUE)] {
        let refused = h.send("ask.answer", answer).await.expect_err("never lent to O");
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    assert_eq!(h.hub.keys.test_secret("a-deploy-key").map(|(v, _)| v).as_deref(), Some("a-deploy-value-0123456789"), "untouched");
    // Neither O's routines nor its threads' jobs (`Jobs` reads a thread's
    // reach so) are given it.
    let (uses, unowned) = pill_hub::reads::secret_uses_of_thread(&h.hub.record, &h.hub.keys, &ThreadId::parse(&in_o).unwrap()).await.unwrap();
    assert!(!h.routine_reaches(Some(o.as_str()), "a-deploy-key").await && !uses.get("a-deploy-key").copied().unwrap_or(unowned), "O never reaches it");
    // O reaches it already: picking it lends nothing, and is allowed.
    member.done("project.set_sent", json!({ "project": o, "sent": { "credentials": ["a-deploy-key"] } }));
    h.send("ask.answer", saved(&ask, "a-deploy-key")).await.expect("both reach it");
    h.send("ask.take_back", json!({ "ask": ask, "part": "token" })).await.expect("taken back");
    h.send("ask.answer", replacing(&ask, "a-deploy-rotated-0123456789")).await.expect("both reach it");
    assert_eq!(h.hub.keys.test_secret("a-deploy-key").map(|(v, _)| v).as_deref(), Some("a-deploy-rotated-0123456789"));
    h.hub.stop().await;
}

/// Review 2 follow-up (#12588): a project-less helper of an open project's
/// thread works for that project, but its ask (no item) is filed under no
/// project, the workspace's (`derive::ask_place`), and the record reads the
/// answer back as that ask's project's (`kept_secret_answers`). So a
/// credential only the helper's project reaches is never picked, nor
/// written over, from it: the workspace's work would be lent it, and with
/// it every open project's. A new one it keeps is still its project's own,
/// and the workspace's own secrets may still be picked.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_helpers_ask_filed_outside_projects_never_lends_its_projects_credential() {
    let h = start_hub("secret-ask-helper-filed").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let o = member.created("project.create", json!({ "name": "Ops" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let in_o = member.created("thread.create", json!({ "project": o, "title": "Ops work" }));
    member.harness("a-harness");
    let helper = member.created("thread.create", json!({ "title": "Looks it up", "harness": "a-harness", "parent": { "thread": in_a, "as": "helper" } }));
    let outside = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    h.hub.keys.put_secret("a-deploy-key", "a-deploy-value-0123456789", T0).unwrap();
    member.done("project.set_sent", json!({ "project": a, "sent": { "credentials": ["a-deploy-key"] } }));
    assert!(h.routine_reaches(Some(a.as_str()), "a-deploy-key").await && !h.routine_reaches(Some(o.as_str()), "a-deploy-key").await, "the premise: A's alone");
    assert!(!h.routine_reaches(None, "a-deploy-key").await, "the premise: not the workspace's");
    let (uses, unowned) = pill_hub::reads::secret_uses_of_thread(&h.hub.record, &h.hub.keys, &ThreadId::parse(&helper).unwrap()).await.unwrap();
    assert!(uses.get("a-deploy-key").copied().unwrap_or(unowned), "the premise: the helper works for A and reaches it");

    let ask = h.raise_from(&helper, "a-deploy-key");
    let filed = h.ask(&ask).await;
    assert_eq!(filed.project, None, "the premise: filed outside projects");
    assert_eq!(filed.thread.map(|t| t.to_string()), Some(helper.clone()), "the premise: asked by the helper");
    for answer in [saved(&ask, "a-deploy-key"), replacing(&ask, VALUE)] {
        let refused = h.send("ask.answer", answer).await.expect_err("never lent to the workspace");
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
        assert!(!refused.to_string().contains("pick it as saved"), "{refused}");
    }
    assert_eq!(h.hub.keys.test_secret("a-deploy-key").map(|(v, _)| v).as_deref(), Some("a-deploy-value-0123456789"), "untouched");
    assert!(h.ask(&ask).await.parts[0].answer.is_none());
    assert_eq!(h.hub.keys.secret_owner("a-deploy-key"), None, "no owner given");

    // No one outside A is lent it: not O's routines nor its threads' jobs
    // (`Jobs` reads a thread's reach so), not the workspace's routines, not
    // a job of a thread outside projects.
    assert!(!h.job_reaches(&in_o, "a-deploy-key").await && !h.routine_reaches(Some(o.as_str()), "a-deploy-key").await, "O never reaches it");
    assert!(!h.routine_reaches(None, "a-deploy-key").await && !h.job_reaches(&outside, "a-deploy-key").await, "the workspace never reaches it");
    assert!(h.routine_reaches(Some(a.as_str()), "a-deploy-key").await && h.job_reaches(&in_a, "a-deploy-key").await, "A still does");

    // A new one the helper keeps is A's own, never the workspace's.
    let fresh = h.raise_from(&helper, "HELPER_NEW");
    h.send("ask.answer", pasted(&fresh, "helper-new-value-0123456789")).await.expect("kept");
    assert_eq!(h.hub.keys.secret_owner("HELPER_NEW"), Some(pill_hub::keys::SecretOwner::Project(ProjectId::parse(&a).unwrap())), "A's own");
    assert!(!h.routine_reaches(None, "HELPER_NEW").await && !h.routine_reaches(Some(o.as_str()), "HELPER_NEW").await, "never the workspace's or O's");

    // The workspace's own (no row names it) both sides reach: picked.
    h.hub.keys.put_secret("WS_SHARED", "workspace-shared-0123456789", T0).unwrap();
    let shared = h.raise_from(&helper, "WS_SHARED");
    h.send("ask.answer", saved(&shared, "WS_SHARED")).await.expect("both sides reach it");
    h.hub.stop().await;
}

/// Review 2 follow-up (#12588): an answered ask keeps the project it was
/// filed under (`ask.project`, re-derived only while it is open), so once
/// its item moves the filed project is neither the asker's nor the item's.
/// A late optional secret part still answered there is read back as the
/// filed project's: a credential the asker's and the item's projects reach
/// but the filed one does not is never picked, nor written over, from it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_late_answer_filed_under_a_third_project_never_lends_it_a_credential() {
    let h = start_hub("secret-ask-filed-third").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let b = member.created("project.create", json!({ "name": "Docs" }));
    let c = member.created("project.create", json!({ "name": "Ops" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let in_b = member.created("thread.create", json!({ "project": b, "title": "Docs build" }));
    let item = member.done("item.file", json!({ "project": b, "title": "Rotate the deploy" }))["output"]["item"].as_str().unwrap().to_owned();
    let raised = member.done(
        "ask.raise",
        json!({
            "title": "The deploy",
            "context": "The deploy needs a branch now and maybe a token later.",
            "thread": in_a,
            "item": item,
            "parts": [
                { "id": "go", "kind": "text", "question": "Which branch goes out?" },
                { "id": "token", "kind": "secret", "name": "ac-key", "what": "A token for later", "required": false }
            ]
        }),
    );
    let ask = AskId::parse(raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("{raised}"))).unwrap();
    h.send("ask.answer", json!({ "ask": ask, "part": "go", "value": { "kind": "text", "text": "main" }, "through": "the app" })).await.expect("answered");
    assert_eq!(h.ask(&ask).await.state, pill_proto::AskState::Answered);
    member.done("item.move", json!({ "item": item, "project": c }));
    assert_eq!(h.ask(&ask).await.project.map(|p| p.to_string()), Some(b.clone()), "the premise: still filed under B");

    h.hub.keys.put_secret("ac-key", "ac-value-0123456789", T0).unwrap();
    member.done("project.set_sent", json!({ "project": a, "sent": { "credentials": ["ac-key"] } }));
    member.done("project.set_sent", json!({ "project": c, "sent": { "credentials": ["ac-key"] } }));
    assert!(!h.routine_reaches(Some(b.as_str()), "ac-key").await, "the premise: B never reached it");
    for answer in [saved(&ask, "ac-key"), replacing(&ask, VALUE)] {
        let refused = h.send("ask.answer", answer).await.expect_err("never lent to B");
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    assert_eq!(h.hub.keys.test_secret("ac-key").map(|(v, _)| v).as_deref(), Some("ac-value-0123456789"), "untouched");
    assert!(h.ask(&ask).await.part("token").unwrap().answer.is_none());
    assert!(!h.routine_reaches(Some(b.as_str()), "ac-key").await && !h.job_reaches(&in_b, "ac-key").await, "B never reaches it");
    assert!(!h.routine_reaches(None, "ac-key").await, "nor the workspace");

    // B reaches it too: picking it lends nothing, and is allowed.
    member.done("project.set_sent", json!({ "project": b, "sent": { "credentials": ["ac-key"] } }));
    h.send("ask.answer", saved(&ask, "ac-key")).await.expect("every side reaches it");
    h.hub.stop().await;
}

/// Review 2 follow-up (#12588): pins the item-first `own` for a
/// project-less helper of an open project's thread asking about a sealed
/// project's item (filed under that sealed project, its own chain open).
/// This passed before the filed-project side too (the item's side already
/// covered it); it holds the behaviour in place: the helper's project's
/// credential, kept outside the wall, is never picked into it nor written
/// over from it, and a new one is the sealed item's project's own.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_helpers_ask_about_a_sealed_item_fails_closed() {
    let h = start_hub("secret-ask-helper-sealed-item").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    member.harness("a-harness");
    let helper = member.created("thread.create", json!({ "title": "Looks it up", "harness": "a-harness", "parent": { "thread": in_a, "as": "helper" } }));
    let item = member.done("item.file", json!({ "project": s, "title": "Client S deploy" }))["output"]["item"].as_str().unwrap().to_owned();
    let sealed = member.created("compartment.create", json!({ "name": "S", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": s, "compartment": sealed }));
    h.hub.keys.put_secret("a-deploy-key", "a-deploy-value-0123456789", T0).unwrap();
    member.done("project.set_sent", json!({ "project": a, "sent": { "credentials": ["a-deploy-key"] } }));
    let picking = raise_about(&mut member, &helper, &item, "a-deploy-key");
    assert_eq!(h.ask(&picking).await.project.map(|p| p.to_string()), Some(s.clone()), "the premise: filed under the sealed item's project");
    for answer in [saved(&picking, "a-deploy-key"), replacing(&picking, VALUE)] {
        let refused = h.send("ask.answer", answer).await.expect_err("across the wall");
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    assert_eq!(h.hub.keys.test_secret("a-deploy-key").map(|(v, _)| v).as_deref(), Some("a-deploy-value-0123456789"), "untouched");
    let fresh = raise_about(&mut member, &helper, &item, "HELPER_S_NEW");
    h.send("ask.answer", pasted(&fresh, "helper-s-new-0123456789")).await.expect("kept");
    assert_eq!(h.hub.keys.secret_owner("HELPER_S_NEW"), Some(pill_hub::keys::SecretOwner::Project(ProjectId::parse(&s).unwrap())), "the sealed project's own");
    assert!(!h.routine_reaches(Some(a.as_str()), "HELPER_S_NEW").await && !h.routine_reaches(None, "HELPER_S_NEW").await, "never outside the wall");
    h.hub.stop().await;
}

/// Review 1 P2-2 (#12973): a thread's reach is its chain's (its root, the
/// line it replies on), not its project's work, while its answer is read
/// back as the work of the project its ask is filed under. So a credential
/// only one thread reaches (`threads: only`) is never picked, nor written
/// over, from that thread's own ask: not inside a project (it would be lent
/// to all of that project's work), nor outside projects (to the
/// workspace's). Each stays its thread's alone. (A line-scoped one, `lines`,
/// is the same chain-only reach, through the line the root replies on.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_credential_only_one_thread_reaches_is_never_lent_to_its_project_or_the_workspace() {
    let h = start_hub("secret-ask-thread-scoped").await;
    let mut member = h.client();
    let p = member.created("project.create", json!({ "name": "Website" }));
    let in_p = member.created("thread.create", json!({ "project": p, "title": "Release" }));
    let also_p = member.created("thread.create", json!({ "project": p, "title": "Website copy" }));
    member.harness("a-harness");
    let home = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    let also_home = member.created("thread.create", json!({ "title": "More errands", "harness": "a-harness" }));
    for (account, credential, thread) in [("Release key", "release-only-key", &in_p), ("Errands key", "errands-only-key", &home)] {
        member.done("account.add", json!({ "name": account, "kind": "key", "provider": "custom", "format": "messages", "address": "https://models.example/v1", "credential": credential, "models": { "claude-x": "" } }));
        member.done("reach.set", json!({ "target": { "kind": "account", "account": account }, "reach": { "projects": { "kind": "none" }, "threads": { "kind": "only", "threads": [thread] } } }));
        h.hub.keys.put_secret(credential, &format!("{credential}-value-0123456789"), T0).unwrap();
    }
    // The premise: each thread alone reaches its own.
    assert!(h.job_reaches(&in_p, "release-only-key").await && !h.job_reaches(&also_p, "release-only-key").await, "the premise: the release thread's alone");
    assert!(!h.routine_reaches(Some(p.as_str()), "release-only-key").await && !h.routine_reaches(None, "release-only-key").await, "the premise: not P's work");
    assert!(h.job_reaches(&home, "errands-only-key").await && !h.job_reaches(&also_home, "errands-only-key").await, "the premise: the errands thread's alone");
    assert!(!h.routine_reaches(None, "errands-only-key").await, "the premise: not the workspace's");

    for (thread, name, project) in [(&in_p, "release-only-key", Some(p.clone())), (&home, "errands-only-key", None)] {
        let ask = h.raise_from(thread, name);
        assert_eq!(h.ask(&ask).await.project.map(|p| p.to_string()), project, "the premise: filed under the asker's own project");
        for answer in [saved(&ask, name), replacing(&ask, VALUE)] {
            let refused = h.send("ask.answer", answer).await.expect_err("never lent to the whole project");
            assert!(matches!(refused, Rejected::NotAllowed { .. }), "{name}: {refused:?}");
        }
        assert_eq!(h.hub.keys.test_secret(name).map(|(v, _)| v), Some(format!("{name}-value-0123456789")), "untouched");
        assert!(h.ask(&ask).await.parts[0].answer.is_none());
    }
    assert!(!h.job_reaches(&also_p, "release-only-key").await && !h.routine_reaches(Some(p.as_str()), "release-only-key").await, "P's other work never reaches it");
    assert!(!h.routine_reaches(None, "release-only-key").await, "nor the workspace");
    assert!(!h.job_reaches(&also_home, "errands-only-key").await && !h.routine_reaches(None, "errands-only-key").await, "the workspace's other work never reaches it");
    assert!(h.job_reaches(&in_p, "release-only-key").await && h.job_reaches(&home, "errands-only-key").await, "each thread still does");

    h.hub.stop().await;
}

/// Review 1 P2-1 (#12973): an open thread's ask about a sealed project's
/// item, answered (so its filed project is kept, `keep_asks` re-derives
/// open asks alone) before the item moves to an open project, is still
/// filed under the sealed one. A late optional secret part keeps nothing
/// kept outside the wall in it: a credential the asker's and the item's
/// (now open) projects reach is never picked, nor written over, and the
/// sealed project never reaches it; a new one is the sealed project's own,
/// never the asker's, the item's open project's, or the workspace's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_late_answer_filed_under_a_sealed_project_fails_closed_after_its_item_moves_out() {
    let h = start_hub("secret-ask-filed-sealed").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let c = member.created("project.create", json!({ "name": "Ops" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let in_s = member.created("thread.create", json!({ "project": s, "title": "Client S work" }));
    let item = member.done("item.file", json!({ "project": s, "title": "Client S deploy" }))["output"]["item"].as_str().unwrap().to_owned();
    let raised = member.done(
        "ask.raise",
        json!({
            "title": "The deploy",
            "context": "The deploy needs a branch now and maybe a token later.",
            "thread": in_a,
            "item": item,
            "parts": [
                { "id": "go", "kind": "text", "question": "Which branch goes out?" },
                { "id": "token", "kind": "secret", "name": "ac-key", "what": "A token for later", "required": false },
                { "id": "fresh", "kind": "secret", "name": "S_FILED_NEW", "what": "Another token for later", "required": false }
            ]
        }),
    );
    let ask = AskId::parse(raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("{raised}"))).unwrap();
    h.send("ask.answer", json!({ "ask": ask, "part": "go", "value": { "kind": "text", "text": "main" }, "through": "the app" })).await.expect("answered");
    assert_eq!(h.ask(&ask).await.state, pill_proto::AskState::Answered);
    member.done("item.move", json!({ "item": item, "project": c }));
    let sealed = member.created("compartment.create", json!({ "name": "S", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": s, "compartment": sealed }));
    assert_eq!(h.ask(&ask).await.project.map(|p| p.to_string()), Some(s.clone()), "the premise: still filed under sealed S");

    h.hub.keys.put_secret("ac-key", "ac-value-0123456789", T0).unwrap();
    member.done("project.set_sent", json!({ "project": a, "sent": { "credentials": ["ac-key"] } }));
    member.done("project.set_sent", json!({ "project": c, "sent": { "credentials": ["ac-key"] } }));
    assert!(h.routine_reaches(Some(a.as_str()), "ac-key").await && h.routine_reaches(Some(c.as_str()), "ac-key").await, "the premise: A and C reach it");
    for answer in [saved(&ask, "ac-key"), replacing(&ask, VALUE)] {
        let refused = h.send("ask.answer", answer).await.expect_err("across the wall");
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    assert_eq!(h.hub.keys.test_secret("ac-key").map(|(v, _)| v).as_deref(), Some("ac-value-0123456789"), "untouched");
    assert!(h.ask(&ask).await.part("token").unwrap().answer.is_none());
    assert!(!h.routine_reaches(Some(s.as_str()), "ac-key").await && !h.job_reaches(&in_s, "ac-key").await, "S never reaches it");

    // A new one is the sealed filed project's own.
    let fresh = json!({ "ask": ask, "part": "fresh", "value": { "kind": "given", "secret": "s-filed-new-0123456789" }, "through": "the app" });
    h.send("ask.answer", fresh).await.expect("kept");
    assert_eq!(h.hub.keys.secret_owner("S_FILED_NEW"), Some(pill_hub::keys::SecretOwner::Project(ProjectId::parse(&s).unwrap())), "sealed S's own");
    assert!(h.routine_reaches(Some(s.as_str()), "S_FILED_NEW").await, "S's own");
    for project in [Some(a.as_str()), Some(c.as_str()), None] {
        assert!(!h.routine_reaches(project, "S_FILED_NEW").await, "never {project:?}");
    }
    assert!(!h.job_reaches(&in_a, "S_FILED_NEW").await, "never the open asker's");
    h.hub.stop().await;
}

/// An open ask of two parts raised by `thread` (about `item`, when one is
/// named): a required text part and a `secret` part for `name`, so a secret
/// picked for it leaves the ask open, and a move of its item or thread
/// re-files it (`keep_asks`).
fn raise_open(h: &Hubbed, thread: &str, item: Option<&str>, name: &str) -> AskId {
    let mut agent = connect_thread(&h.hub, &ThreadId::parse(thread).unwrap(), T0);
    let mut args = json!({
        "title": "The deploy",
        "context": "The deploy needs a branch and a token, and neither is said yet.",
        "parts": [
            { "id": "go", "kind": "text", "question": "Which branch goes out?" },
            { "id": "token", "kind": "secret", "name": name, "what": "A token the deploy runs with" }
        ]
    });
    if let Some(item) = item {
        args["item"] = json!(item);
    }
    let raised = agent.cmd("ask.raise", args).unwrap_or_else(|refused| panic!("raised: {refused}"));
    AskId::parse(raised["output"]["ask"]["id"].as_str().unwrap()).unwrap()
}

/// Whose work the hub pinned an ask's `token` answer to (`kept_for`).
async fn pinned(h: &Hubbed, ask: &AskId) -> Option<pill_proto::KeptFor> {
    h.ask(ask).await.part("token").and_then(|part| part.answer.as_ref()).and_then(|given| given.value.kept_for().cloned())
}

/// The work every kept secret answer is read back as lent to, by name.
async fn lent(h: &Hubbed, name: &str) -> Vec<Option<ProjectId>> {
    let answers = h.hub.record.read(|store| store.kept_secret_answers()).await.unwrap();
    answers.into_iter().filter(|(_, kept, _)| kept == name).map(|(project, _, _)| project).collect()
}

/// P2-3 (#12973, Test A): a secret picked for a still-open ask filed under
/// B is pinned to B on the answer (`kept_for`), whatever the caller said
/// of it. Moving the ask's item to C re-files the ask under C, and yet C's
/// routines and its threads' jobs, the workspace's routines and a job
/// outside projects never reach it: B alone still does. (`secrets.list`
/// names a project's credentials to every thread that sees that project,
/// whatever it is given: what it lists is held unchanged by the move.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn moving_an_open_asks_item_never_widens_the_secret_its_answer_lent() {
    let h = start_hub("secret-ask-pin-item-move").await;
    let mut member = h.client();
    let b = member.created("project.create", json!({ "name": "Website" }));
    let c = member.created("project.create", json!({ "name": "Ops" }));
    let in_b = member.created("thread.create", json!({ "project": b, "title": "Release" }));
    let in_c = member.created("thread.create", json!({ "project": c, "title": "Ops work" }));
    member.harness("a-harness");
    let outside = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    let item = member.done("item.file", json!({ "project": b, "title": "Ship the release" }))["output"]["item"].as_str().unwrap().to_owned();
    h.hub.keys.put_secret("b-key", "b-key-value-0123456789", T0).unwrap();
    member.done("project.set_sent", json!({ "project": b, "sent": { "credentials": ["b-key"] } }));
    assert!(h.routine_reaches(Some(b.as_str()), "b-key").await, "the premise: B reaches it");
    assert!(!h.routine_reaches(Some(c.as_str()), "b-key").await && !h.routine_reaches(None, "b-key").await, "the premise: B's alone");

    let listed_before = (h.thread_sees(&in_c, "b-key"), h.thread_sees(&outside, "b-key"));
    let ask = raise_open(&h, &in_b, Some(&item), "b-key");
    assert_eq!(h.ask(&ask).await.project.map(|p| p.to_string()), Some(b.clone()), "the premise: filed under B");
    // Picked, with a pin the caller forged: dropped, and B's pinned.
    let forged = json!({ "ask": ask, "part": "token", "value": { "kind": "given", "saved": "b-key", "kept_for": { "kind": "workspace" } }, "through": "the app" });
    h.send("ask.answer", forged).await.expect("picked");
    let answered = h.ask(&ask).await;
    assert_eq!(answered.state, pill_proto::AskState::Open, "the premise: still open, `go` unanswered");
    assert_eq!(pinned(&h, &ask).await, Some(pill_proto::KeptFor::Project { project: ProjectId::parse(&b).unwrap() }), "pinned to B, never the forged workspace");
    assert_eq!(lent(&h, "b-key").await, vec![Some(ProjectId::parse(&b).unwrap())]);

    member.done("item.move", json!({ "item": item, "project": c }));
    assert_eq!(h.ask(&ask).await.project.map(|p| p.to_string()), Some(c.clone()), "the premise: re-filed under C");
    assert_eq!(h.ask(&ask).await.state, pill_proto::AskState::Open);
    assert_eq!(pinned(&h, &ask).await, Some(pill_proto::KeptFor::Project { project: ProjectId::parse(&b).unwrap() }), "the pin never moves");
    assert_eq!(lent(&h, "b-key").await, vec![Some(ProjectId::parse(&b).unwrap())], "still lent to B alone");
    assert!(!h.routine_reaches(Some(c.as_str()), "b-key").await, "never C's routines");
    assert!(!h.job_reaches(&in_c, "b-key").await, "never C's threads' jobs");
    assert!(!h.routine_reaches(None, "b-key").await && !h.job_reaches(&outside, "b-key").await, "never the workspace's");
    assert_eq!((h.thread_sees(&in_c, "b-key"), h.thread_sees(&outside, "b-key")), listed_before, "secrets.list unchanged by the move");
    assert!(h.routine_reaches(Some(b.as_str()), "b-key").await && h.job_reaches(&in_b, "b-key").await && h.thread_sees(&in_b, "b-key"), "B still does");
    h.hub.stop().await;
}

/// P2-3 (#12973, Test B): the same for an open ask a thread in B raised
/// with no item: moving the thread out of B, to the workspace or to C,
/// re-files the ask, and neither the workspace nor C is lent B's secret.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn moving_an_open_asks_thread_never_widens_the_secret_its_answer_lent() {
    for to_c in [false, true] {
        let h = start_hub(if to_c { "secret-ask-pin-thread-move-c" } else { "secret-ask-pin-thread-move-ws" }).await;
        let mut member = h.client();
        let b = member.created("project.create", json!({ "name": "Website" }));
        let c = member.created("project.create", json!({ "name": "Ops" }));
        member.harness("a-harness");
        let in_b = member.created("thread.create", json!({ "project": b, "title": "Release", "harness": "a-harness" }));
        let in_c = member.created("thread.create", json!({ "project": c, "title": "Ops work" }));
        let outside = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
        h.hub.keys.put_secret("b-key", "b-key-value-0123456789", T0).unwrap();
        member.done("project.set_sent", json!({ "project": b, "sent": { "credentials": ["b-key"] } }));

        let listed_before = (h.thread_sees(&in_c, "b-key"), h.thread_sees(&outside, "b-key"));
        let ask = raise_open(&h, &in_b, None, "b-key");
        assert_eq!(h.ask(&ask).await.project.map(|p| p.to_string()), Some(b.clone()), "the premise: filed under B");
        h.send("ask.answer", saved(&ask, "b-key")).await.expect("picked");
        assert_eq!(h.ask(&ask).await.state, pill_proto::AskState::Open, "the premise: still open");
        let in_b_pin = Some(pill_proto::KeptFor::Project { project: ProjectId::parse(&b).unwrap() });
        assert_eq!(pinned(&h, &ask).await, in_b_pin);

        let to = if to_c { json!(c) } else { Value::Null };
        member.done("thread.move", json!({ "thread": in_b, "project": to }));
        let moved = h.ask(&ask).await;
        assert_eq!(moved.project.map(|p| p.to_string()), if to_c { Some(c.clone()) } else { None }, "the premise: re-filed (to C: {to_c})");
        assert_eq!(moved.state, pill_proto::AskState::Open);
        assert_eq!(pinned(&h, &ask).await, in_b_pin, "the pin never moves (to C: {to_c})");
        assert_eq!(lent(&h, "b-key").await, vec![Some(ProjectId::parse(&b).unwrap())], "still lent to B alone (to C: {to_c})");
        assert!(!h.routine_reaches(Some(c.as_str()), "b-key").await && !h.job_reaches(&in_c, "b-key").await, "never C (to C: {to_c})");
        assert!(!h.routine_reaches(None, "b-key").await && !h.job_reaches(&outside, "b-key").await, "never the workspace (to C: {to_c})");
        assert_eq!((h.thread_sees(&in_c, "b-key"), h.thread_sees(&outside, "b-key")), listed_before, "secrets.list unchanged by the move (to C: {to_c})");
        assert!(!h.job_reaches(&in_b, "b-key").await, "the moved thread is no longer B's work (to C: {to_c})");
        assert!(h.routine_reaches(Some(b.as_str()), "b-key").await, "B still does (to C: {to_c})");
        h.hub.stop().await;
    }
}

/// P2-3 (#12973, Test C): the other way. A secret picked for an open ask
/// filed under the workspace is pinned to the workspace; moving its thread
/// into C re-files the ask under C, and the answer is still read back as
/// the workspace's, never C's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn moving_a_workspace_asks_thread_into_a_project_keeps_its_answer_the_workspaces() {
    let h = start_hub("secret-ask-pin-workspace-move").await;
    let mut member = h.client();
    let c = member.created("project.create", json!({ "name": "Ops" }));
    member.harness("a-harness");
    let outside = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    h.hub.keys.put_secret("w-key", "w-key-value-0123456789", T0).unwrap();

    let ask = raise_open(&h, &outside, None, "w-key");
    assert_eq!(h.ask(&ask).await.project, None, "the premise: filed under the workspace");
    h.send("ask.answer", saved(&ask, "w-key")).await.expect("picked");
    assert_eq!(pinned(&h, &ask).await, Some(pill_proto::KeptFor::Workspace {}));
    assert_eq!(lent(&h, "w-key").await, vec![None]);

    member.done("thread.move", json!({ "thread": outside, "project": c }));
    let moved = h.ask(&ask).await;
    assert_eq!(moved.project.map(|p| p.to_string()), Some(c.clone()), "the premise: re-filed under C");
    assert_eq!(moved.state, pill_proto::AskState::Open);
    assert_eq!(pinned(&h, &ask).await, Some(pill_proto::KeptFor::Workspace {}), "the pin never moves");
    assert_eq!(lent(&h, "w-key").await, vec![None], "still the workspace's, never C's");
    assert!(h.routine_reaches(None, "w-key").await, "the workspace still reaches it");
    h.hub.stop().await;
}

// ------------------------------- `secrets.list { ask, part }` (#15216)
//
// A member naming an ask's `secret` part is told, of each secret, whether
// an answer to that part may pick it (`reachable`), and where one answered
// to it goes (`target`): read by the very check `ask.answer` makes
// (`way_in::secret_ask_reach`), so what the member is offered is what the
// answer is let do.

impl Hubbed {
    /// `secrets.list` as the member reads it for `ask`'s `token` part.
    fn listed_for(&self, ask: &AskId) -> Value {
        self.client().get("read", json!({ "name": "secrets.list", "args": { "ask": ask, "part": "token" } }))
    }

    /// `secrets.list` with `args`, as the member reads it: its answer, or
    /// the whole refusal.
    fn try_list(&self, args: Value) -> Result<Value, Value> {
        self.client().try_get("read", json!({ "name": "secrets.list", "args": args }))
    }

    /// Picks each of `names` as saved for `ask`'s `token` part, and holds
    /// that what it lists `reachable` is picked and the rest refused (each
    /// one picked taken back again, so the next is picked on the same ask).
    async fn picks_as_listed(&self, ask: &AskId, names: &[&str]) {
        let listed = self.listed_for(ask);
        for name in names {
            let offered = reachable(&listed, name);
            let picked = self.send("ask.answer", saved(ask, name)).await;
            assert_eq!(picked.is_ok(), offered, "{name}: listed `reachable: {offered}`, and the answer said {picked:?}");
            if picked.is_ok() {
                self.send("ask.take_back", json!({ "ask": ask, "part": "token" })).await.expect("taken back");
            }
        }
    }
}

/// The entry `secrets.list` gives for `name`.
fn entry(listed: &Value, name: &str) -> Value {
    listed["secrets"].as_array().unwrap().iter().find(|s| s["name"] == name).cloned().unwrap_or_else(|| panic!("{name} is not listed: {listed}"))
}

/// Whether `secrets.list` lists `name` as `reachable`.
fn reachable(listed: &Value, name: &str) -> bool {
    entry(listed, name)["reachable"].as_bool().unwrap_or_else(|| panic!("{name} says no `reachable`: {listed}"))
}

/// The keys of a JSON object, sorted.
fn keys_of(value: &Value) -> Vec<String> {
    let mut keys: Vec<String> = value.as_object().unwrap_or_else(|| panic!("not an object: {value}")).keys().cloned().collect();
    keys.sort();
    keys
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secrets_list_without_an_ask_is_as_it_was() {
    let h = start_hub("secret-list-reach-compat").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    h.hub.keys.put_secret("deploy-key", "deploy-key-value-0123456789", T0).unwrap();
    h.feed("cmd-chan-1", "channel.add", json!({ "name": "Old Line", "kind": "legacy", "secrets": [{ "name": "token", "value": "chan-token-0123456789" }] }))
        .await
        .expect("added");
    let ask = h.raise_from(&in_a, "FRESH_TOKEN");
    assert!(h.listed_for(&ask).get("target").is_some(), "the premise: an ask named says `target`");

    for listed in [h.try_list(json!({})).expect("listed"), h.client().get("read", json!({ "name": "secrets.list" }))] {
        assert_eq!(keys_of(&listed), ["secrets", "values"], "{listed}");
        assert_eq!(keys_of(&entry(&listed, "deploy-key")), ["name", "version"], "{listed}");
        assert_eq!(keys_of(&entry(&listed, "channel:old-line:token")), ["hub_owned", "name", "version"], "{listed}");
        assert!(!listed.to_string().contains("deploy-key-value") && !listed.to_string().contains("chan-token"), "a value was read: {listed}");
    }
    // A thread's own list is as it was too.
    let mut thread = connect_thread(&h.hub, &ThreadId::parse(&in_a).unwrap(), T0);
    let listed = thread.try_get("read", json!({ "name": "secrets.list", "args": {} })).expect("listed");
    assert_eq!(keys_of(&listed), ["secrets", "values"], "{listed}");
    assert_eq!(keys_of(&entry(&listed, "deploy-key")), ["name", "version"], "{listed}");
    h.hub.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secrets_list_ask_reach_is_for_members_alone() {
    let h = start_hub("secret-list-reach-member").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    h.hub.keys.put_secret("WS_SECRET", "ws-value-0123456789", T0).unwrap();
    let ask = h.raise_from(&in_a, "FRESH_TOKEN");
    let mut thread = connect_thread(&h.hub, &ThreadId::parse(&in_a).unwrap(), T0);
    // Even its own ask: no thread is told an ask's reach.
    let refused = thread.try_get("read", json!({ "name": "secrets.list", "args": { "ask": ask, "part": "token" } })).expect_err("a member's alone");
    assert!(refused.to_string().contains("for members alone"), "{refused}");
    for half in [json!({ "ask": ask }), json!({ "part": "token" })] {
        let refused = thread.try_get("read", json!({ "name": "secrets.list", "args": half })).expect_err("refused");
        assert!(!refused.to_string().contains("WS_SECRET") && !refused.to_string().contains("reachable"), "{refused}");
    }
    // Its own list still reads.
    let listed = thread.try_get("read", json!({ "name": "secrets.list", "args": {} })).expect("listed");
    assert!(listed.get("target").is_none(), "{listed}");
    h.hub.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secrets_list_ask_and_part_are_checked() {
    let h = start_hub("secret-list-reach-checked").await;
    let raised = h
        .send(
            "ask.raise",
            json!({
                "title": "The deploy",
                "parts": [
                    { "id": "go", "kind": "text", "question": "Which branch goes out?" },
                    { "id": "token", "kind": "secret", "name": "deploy-token", "what": "A token the deploy runs with" }
                ]
            }),
        )
        .await
        .expect("raised");
    let ask = match raised.output {
        pill_proto::Output::Raised { ask } => ask.id,
        other => panic!("{other:?}"),
    };
    for (args, said) in [
        (json!({ "ask": ask }), "go together"),
        (json!({ "part": "token" }), "go together"),
        (json!({ "ask": "ask_01ARZ3NDEKTSV4RRFFQ69G5FAV", "part": "token" }), "not found"),
        (json!({ "ask": ask, "part": "nothing-here" }), "not found"),
        (json!({ "ask": ask, "part": "go" }), "not a secret part"),
    ] {
        let refused = h.try_list(args.clone()).expect_err("refused");
        assert!(refused.to_string().contains(said), "{args}: {refused}");
    }
    let listed = h.try_list(json!({ "ask": ask, "part": "token" })).expect("listed");
    assert_eq!(listed["target"]["name"], "deploy-token", "{listed}");
    // Read in any state of the ask, changing nothing.
    h.send("ask.withdraw", json!({ "ask": ask })).await.expect("withdrawn");
    assert_ne!(h.ask(&ask).await.state, pill_proto::AskState::Open, "the premise: no longer open");
    let listed = h.try_list(json!({ "ask": ask, "part": "token" })).expect("listed");
    assert_eq!(listed["target"]["name"], "deploy-token", "{listed}");
    h.hub.stop().await;
}

/// An open project's thread asks: its project's own secret and the
/// workspace's are offered, another project's credential and the hub's own
/// never are; a new one goes to its project, or to the workspace when the
/// part asked for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secrets_list_tells_an_open_projects_ask_what_it_reaches() {
    let h = start_hub("secret-list-reach-open").await;
    let mut member = h.client();
    let b = member.created("project.create", json!({ "name": "Docs" }));
    let c = member.created("project.create", json!({ "name": "Ops" }));
    let in_b = member.created("thread.create", json!({ "project": b, "title": "Docs build" }));
    let own = raise_scoped(&h, &in_b, "B_OWN", "project").expect("raised");
    h.send("ask.answer", pasted(&own, "b-own-value-0123456789")).await.expect("kept");
    h.hub.keys.put_secret("WS_SECRET", "ws-value-0123456789", T0).unwrap();
    h.hub.keys.put_secret("c-key", "c-value-0123456789", T0).unwrap();
    member.done("project.set_sent", json!({ "project": c, "sent": { "credentials": ["c-key"] } }));
    h.feed("cmd-chan-1", "channel.add", json!({ "name": "Old Line", "kind": "legacy", "secrets": [{ "name": "token", "value": "chan-token-0123456789" }] }))
        .await
        .expect("added");
    let hub_owned = "channel:old-line:token";
    // Kept under a name no `secret` part takes (an account's key may be),
    // and a sign-in the hub holds kept as a member's own: neither is ever
    // picked, so neither is offered.
    h.hub.keys.put_secret("Team Key", "team-key-value-0123456789", T0).unwrap();
    let held = r#"{"pill_sign_in":1,"access":"held-access-token-0123456789"}"#;
    assert!(pill_hub::signed_in::Held::is_held(held), "the premise: a held sign-in");
    h.hub.keys.put_secret("held-sign-in", held, T0).unwrap();

    let ask = raise_scoped(&h, &in_b, "FRESH_TOKEN", "project").expect("raised");
    let listed = h.listed_for(&ask);
    assert!(!reachable(&listed, "Team Key") && entry(&listed, "Team Key").get("hub_owned").is_none(), "{listed}");
    assert_eq!(entry(&listed, "held-sign-in")["hub_owned"], json!(true), "{listed}");
    assert!(!reachable(&listed, "held-sign-in"), "{listed}");
    assert!(!listed.to_string().contains("held-access-token"), "a value was read: {listed}");
    assert_eq!(listed["target"], json!({ "name": "FRESH_TOKEN", "owner": { "kind": "project", "project": b }, "sealed": false, "name_blocked": false }), "{listed}");
    assert!(reachable(&listed, "B_OWN") && reachable(&listed, "WS_SECRET"), "{listed}");
    assert!(!reachable(&listed, "c-key") && !reachable(&listed, hub_owned), "{listed}");
    assert_eq!(entry(&listed, hub_owned)["hub_owned"], json!(true), "{listed}");
    assert!(!listed.to_string().contains("-value-0123456789"), "a value was read: {listed}");

    let wide = raise_scoped(&h, &in_b, "WIDE_TOKEN", "workspace").expect("raised");
    let listed = h.listed_for(&wide);
    assert_eq!(listed["target"], json!({ "name": "WIDE_TOKEN", "owner": { "kind": "workspace" }, "sealed": false, "name_blocked": false }), "{listed}");

    // Its own name blocked where saving under it would be refused.
    for (name, blocked) in [("c-key", true), (hub_owned, true), ("B_OWN", false), ("WS_SECRET", false), ("NOTHING_KEPT", false)] {
        let ask = h.raise_from(&in_b, name);
        assert_eq!(h.listed_for(&ask)["target"]["name_blocked"], json!(blocked), "{name}");
    }
    h.picks_as_listed(&ask, &["B_OWN", "WS_SECRET", "c-key", hub_owned, "Team Key", "held-sign-in"]).await;
    h.hub.stop().await;
}

/// A sealed project's ask: its own secret is offered, nothing kept outside
/// its wall (the workspace's, an open project's, another sealed project's)
/// is, and a new one is its own, even for a part that asked for the
/// workspace before the project was sealed. An open thread's ask about its
/// item is behind the wall too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secrets_list_tells_a_sealed_projects_ask_what_it_reaches() {
    let h = start_hub("secret-list-reach-sealed").await;
    let mut member = h.client();
    let s = member.created("project.create", json!({ "name": "Client S" }));
    let s2 = member.created("project.create", json!({ "name": "Client T" }));
    let a = member.created("project.create", json!({ "name": "Website" }));
    let in_s = member.created("thread.create", json!({ "project": s, "title": "Client S deploy" }));
    let in_s2 = member.created("thread.create", json!({ "project": s2, "title": "Client T deploy" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let item = member.done("item.file", json!({ "project": s, "title": "Client S deploy" }))["output"]["item"].as_str().unwrap().to_owned();
    // Raised while S is still open: one asking for the workspace's reach,
    // and an open thread's about S's item.
    let wide = raise_scoped(&h, &in_s, "S_WIDE", "workspace").expect("raised");
    let straddling = raise_about(&mut member, &in_a, &item, "STRADDLE_TOKEN");
    for (project, name) in [(&s, "S"), (&s2, "T")] {
        let sealed = member.created("compartment.create", json!({ "name": name, "sealed": true }));
        member.done("project.set_compartment", json!({ "project": project, "compartment": sealed }));
    }
    for (thread, name) in [(&in_s, "S_OWN"), (&in_s2, "S2_OWN")] {
        let ask = h.raise_from(thread, name);
        h.send("ask.answer", pasted(&ask, &format!("{name}-value-0123456789"))).await.expect("kept");
    }
    let open = raise_scoped(&h, &in_a, "A_OWN", "project").expect("raised");
    h.send("ask.answer", pasted(&open, "a-own-value-0123456789")).await.expect("kept");
    h.hub.keys.put_secret("WS_SECRET", "ws-value-0123456789", T0).unwrap();
    let behind = json!({ "kind": "project", "project": s });

    let ask = h.raise_from(&in_s, "S_NEW");
    let listed = h.listed_for(&ask);
    assert_eq!(listed["target"], json!({ "name": "S_NEW", "owner": behind, "sealed": true, "name_blocked": false }), "{listed}");
    assert!(reachable(&listed, "S_OWN"), "its own: {listed}");
    for outside in ["WS_SECRET", "A_OWN", "S2_OWN"] {
        assert!(!reachable(&listed, outside), "{outside}: {listed}");
    }
    for (name, blocked) in [("S_OWN", false), ("WS_SECRET", true), ("S2_OWN", true)] {
        let named = h.raise_from(&in_s, name);
        assert_eq!(h.listed_for(&named)["target"]["name_blocked"], json!(blocked), "{name}");
    }

    let listed = h.listed_for(&wide);
    assert_eq!(listed["target"]["owner"], behind, "never the workspace's from behind the wall: {listed}");
    assert_eq!(listed["target"]["sealed"], json!(true), "{listed}");
    assert!(reachable(&listed, "S_OWN") && !reachable(&listed, "WS_SECRET"), "{listed}");

    let listed = h.listed_for(&straddling);
    assert_eq!(listed["target"]["owner"], behind, "the sealed item's project's: {listed}");
    assert_eq!(listed["target"]["sealed"], json!(true), "{listed}");
    assert!(!reachable(&listed, "WS_SECRET") && !reachable(&listed, "A_OWN"), "{listed}");

    // An open project's own ask never reaches the sealed project's own.
    let from_open = h.raise_from(&in_a, "A_PICK");
    let listed = h.listed_for(&from_open);
    assert_eq!(listed["target"]["sealed"], json!(false), "{listed}");
    assert!(!reachable(&listed, "S_OWN") && !reachable(&listed, "S2_OWN"), "behind a wall: {listed}");
    assert!(reachable(&listed, "A_OWN") && reachable(&listed, "WS_SECRET"), "{listed}");

    h.picks_as_listed(&ask, &["S_OWN", "WS_SECRET", "A_OWN", "S2_OWN"]).await;
    h.picks_as_listed(&straddling, &["S_OWN", "WS_SECRET", "A_OWN"]).await;
    h.picks_as_listed(&from_open, &["S_OWN", "S2_OWN", "A_OWN", "WS_SECRET"]).await;
    h.hub.stop().await;
}

/// An ask with several sides (an open thread's about another open
/// project's item, and a helper's filed outside projects): the asker's
/// project's credential is never offered, the workspace's own is; and what
/// is listed `reachable` is exactly what `ask.answer` lets be picked.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secrets_list_reach_is_what_an_answer_is_let_pick() {
    let h = start_hub("secret-list-reach-sides").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    let b = member.created("project.create", json!({ "name": "Docs" }));
    let in_a = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    member.harness("a-harness");
    let helper = member.created("thread.create", json!({ "title": "Looks it up", "harness": "a-harness", "parent": { "thread": in_a, "as": "helper" } }));
    let item = member.done("item.file", json!({ "project": b, "title": "Rotate the deploy" }))["output"]["item"].as_str().unwrap().to_owned();
    h.hub.keys.put_secret("a-key", "a-value-0123456789", T0).unwrap();
    member.done("project.set_sent", json!({ "project": a, "sent": { "credentials": ["a-key"] } }));
    h.hub.keys.put_secret("WS_SECRET", "ws-value-0123456789", T0).unwrap();

    let about_b = raise_about(&mut member, &in_a, &item, "X_TOKEN");
    assert_eq!(h.ask(&about_b).await.project.map(|p| p.to_string()), Some(b.clone()), "the premise: filed under B");
    let filed_outside = h.raise_from(&helper, "Y_TOKEN");
    assert_eq!(h.ask(&filed_outside).await.project, None, "the premise: filed outside projects");
    for ask in [&about_b, &filed_outside] {
        let listed = h.listed_for(ask);
        assert!(!reachable(&listed, "a-key"), "never lent past A: {listed}");
        assert!(reachable(&listed, "WS_SECRET"), "the workspace's own: {listed}");
        assert_eq!(listed["target"]["owner"], json!({ "kind": "project", "project": a }), "{listed}");
        assert_eq!(listed["target"]["sealed"], json!(false), "{listed}");
        h.picks_as_listed(ask, &["a-key", "WS_SECRET"]).await;
    }
    // B reaches A's credential too: offered for the ask filed under B, and
    // picked.
    member.done("project.set_sent", json!({ "project": b, "sent": { "credentials": ["a-key"] } }));
    assert!(reachable(&h.listed_for(&about_b), "a-key"));
    h.picks_as_listed(&about_b, &["a-key"]).await;
    h.hub.stop().await;
}

/// A stand-in provider that lists `claude-x` for any key, counting the
/// requests it is sent: a key refused before it is tried sends none.
struct Upstream {
    url: String,
    calls: Arc<std::sync::atomic::AtomicUsize>,
}

impl Upstream {
    async fn start() -> Upstream {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = calls.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let counted = counted.clone();
                tokio::spawn(async move {
                    let mut got = Vec::new();
                    let mut buf = [0u8; 4096];
                    while !String::from_utf8_lossy(&got).contains("\r\n\r\n") {
                        let n = socket.read(&mut buf).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        got.extend_from_slice(&buf[..n]);
                    }
                    counted.fetch_add(1, Ordering::SeqCst);
                    let body = json!({ "data": [{ "id": "claude-x" }] }).to_string();
                    let reply = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                    let _ = socket.write_all(reply.as_bytes()).await;
                });
            }
        });
        Upstream { url, calls }
    }

    fn calls(&self) -> usize {
        self.calls.load(std::sync::atomic::Ordering::SeqCst)
    }
}

impl Hubbed {
    async fn account(&self, name: &str) -> Option<pill_proto::Account> {
        let name = name.to_owned();
        self.hub.record.read(move |store| store.find::<pill_proto::Account>(&name)).await.unwrap()
    }

    fn kept(&self) -> Vec<String> {
        self.hub.keys.secret_names().into_iter().map(|(n, _)| n).collect()
    }
}

fn key_account(name: &str, address: &str, credential: &str) -> Value {
    json!({ "name": name, "kind": "key", "provider": "custom", "format": "messages", "address": address, "credential": credential, "models": { "claude-x": "" } })
}

fn with_key(mut args: Value, key: &str) -> Value {
    args["key"] = json!(key);
    args
}

fn refused_invalid(refused: Result<Applied, Rejected>, says: &str, what: &str) {
    match refused {
        Err(Rejected::Invalid { reason }) => assert!(reason.contains(says), "{what}: {reason}"),
        other => panic!("{what}: {other:?}"),
    }
}

/// The credentials an account never names (#18487): a key pasted where
/// its name goes (spaces, line breaks, too long), `account:` with no name,
/// and the names the hub keeps for thread sandboxes' links and dictation's
/// keys, in any case and padded. Refused on `account.add` with its key
/// (before the key is sent anywhere or kept), without one, and on
/// `account.update`; `account:<name>` with spaces inside it, a kept
/// secret's name, and an account's own `api:` key are still taken.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_accounts_credential_is_a_kept_secrets_name_and_never_the_hubs_own() {
    let h = start_hub("account-credential-names").await;
    let upstream = Upstream::start().await;
    let long = "k".repeat(129);
    let refusals: [(&str, &str); 8] = [
        ("Team Key", "the name of a kept secret"),
        ("team\nkey", "the name of a kept secret"),
        (long.as_str(), "the name of a kept secret"),
        ("sandbox_thread:thr_1", "sandbox_thread:"),
        (" SANDBOX_THREAD:thr_1 ", "sandbox_thread:"),
        ("dictation:openai", "dictation:"),
        (" DICTATION:openai ", "dictation:"),
        ("account:", "the name of a kept secret"),
    ];
    let key = "sk-account-credential-0123456789";
    for (n, (credential, says)) in refusals.iter().enumerate() {
        let args = key_account("Thief", &upstream.url, credential);
        refused_invalid(h.feed(&format!("cmd-cred-add-{n}"), "account.add", args.clone()).await, says, &format!("add {credential:?}"));
        refused_invalid(h.feed(&format!("cmd-cred-key-{n}"), "account.add", with_key(args, key)).await, says, &format!("add with key {credential:?}"));
    }
    assert_eq!(upstream.calls(), 0, "no key was tried");
    assert!(h.account("Thief").await.is_none());
    assert!(h.kept().is_empty(), "nothing kept: {:?}", h.kept());

    // Taken: a kept secret's name, and `account:` with the account's name,
    // spaces and all.
    h.feed("cmd-cred-ok-1", "account.add", key_account("Plain", "https://models.example/v1", "plain-key")).await.expect("a kept secret's name");
    h.feed("cmd-cred-ok-2", "account.add", key_account("Claude Max", "https://models.example/v1", "account:Claude Max")).await.expect("account: and its name");
    assert_eq!(h.account("Claude Max").await.unwrap().credential, "account:Claude Max");

    for (n, (credential, says)) in refusals.iter().enumerate() {
        let refused = h.feed(&format!("cmd-cred-upd-{n}"), "account.update", json!({ "account": "Plain", "credential": credential })).await;
        refused_invalid(refused, says, &format!("update {credential:?}"));
    }
    assert_eq!(h.account("Plain").await.unwrap().credential, "plain-key", "untouched");
    h.feed("cmd-cred-upd-ok-1", "account.update", json!({ "account": "Plain", "credential": "plain-key-2" })).await.expect("another kept secret's name");
    assert_eq!(h.account("Plain").await.unwrap().credential, "plain-key-2");
    h.feed("cmd-cred-upd-ok-2", "account.update", json!({ "account": "Claude Max", "credential": "account:Claude Max" })).await.expect("its own name, spaces and all");
    h.feed("cmd-cred-upd-ok-3", "account.update", json!({ "account": "Plain", "credential": "account:Plain Old" })).await.expect("account: and a name");
    assert_eq!(h.account("Plain").await.unwrap().credential, "account:Plain Old");

    h.hub.stop().await;
}

/// An account added with its key keeps the key under the credential its
/// row names, trimmed (#18487): ` team-key ` is checked against the
/// `team-key` kept already, and refused before the key is tried or kept;
/// added fresh, the key is kept under `team-key`, the name on the row, and
/// nothing under the padded name.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_accounts_key_is_kept_under_the_credential_its_row_names() {
    let h = start_hub("account-credential-trim").await;
    let upstream = Upstream::start().await;
    let key = "sk-trimmed-credential-0123456789";

    h.hub.keys.put_secret("team-key", "someone-elses-key-0123456789", T0).unwrap();
    let refused = h.feed("cmd-trim-1", "account.add", with_key(key_account("Team", &upstream.url, " team-key "), key)).await;
    refused_invalid(refused, "a secret is kept under `team-key` already", "a padded name of a kept secret");
    assert_eq!(upstream.calls(), 0, "refused before it was tried");
    assert_eq!(h.kept(), vec!["team-key".to_owned()], "nothing kept under the padded name");
    assert_eq!(h.hub.keys.test_secret("team-key").map(|(v, _)| v).as_deref(), Some("someone-elses-key-0123456789"), "never put over");
    assert!(h.account("Team").await.is_none());

    let _ = h.hub.keys.drop_secret("team-key");
    h.feed("cmd-trim-2", "account.add", with_key(key_account("Team", &upstream.url, " team-key "), key)).await.expect("added with its key");
    assert!(upstream.calls() > 0, "the key was tried");
    assert_eq!(h.account("Team").await.unwrap().credential, "team-key");
    assert_eq!(h.hub.keys.test_secret("team-key").map(|(v, _)| v).as_deref(), Some(key), "kept under the name the row names");
    assert_eq!(h.kept(), vec!["team-key".to_owned()], "{:?}", h.kept());

    h.hub.stop().await;
}

/// An account added with its key and no credential keeps it under
/// `account:` and its name, trimmed as the row names it (#18487); one with
/// no name is refused before its key is sent anywhere.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unnamed_credential_is_the_accounts_trimmed_name() {
    let h = start_hub("account-credential-unnamed").await;
    let upstream = Upstream::start().await;
    let key = "sk-unnamed-credential-0123456789";

    let refused = h.feed("cmd-unnamed-1", "account.add", with_key(key_account("   ", &upstream.url, ""), key)).await;
    refused_invalid(refused, "an account's name is required", "no name");
    assert_eq!(upstream.calls(), 0, "refused before it was tried");
    assert!(h.kept().is_empty(), "{:?}", h.kept());

    // Kept already under the trimmed name: refused before it is tried.
    h.hub.keys.put_secret("account:Lab", "someone-elses-key-0123456789", T0).unwrap();
    let refused = h.feed("cmd-unnamed-2", "account.add", with_key(key_account(" Lab ", &upstream.url, "  "), key)).await;
    refused_invalid(refused, "a secret is kept under `account:Lab` already", "kept already");
    assert_eq!(upstream.calls(), 0, "refused before it was tried");
    let _ = h.hub.keys.drop_secret("account:Lab");

    h.feed("cmd-unnamed-3", "account.add", with_key(key_account(" Lab ", &upstream.url, ""), key)).await.expect("added with its key");
    assert!(upstream.calls() > 0, "the key was tried");
    let row = h.account(" Lab ").await.expect("the account, under the name it was given");
    assert_eq!(row.credential, "account:Lab");
    assert_eq!(h.hub.keys.test_secret("account:Lab").map(|(v, _)| v).as_deref(), Some(key), "kept under the name the row names");
    assert_eq!(h.kept(), vec!["account:Lab".to_owned()], "{:?}", h.kept());

    // Removed, the key kept under its own trimmed name goes with it.
    h.feed("cmd-unnamed-4", "account.remove", json!({ "account": " Lab " })).await.expect("removed");
    assert!(h.account(" Lab ").await.is_none());
    assert!(h.kept().is_empty(), "let go with the account: {:?}", h.kept());

    h.hub.stop().await;
}

/// An account added with its key and no credential, whose name could not
/// name one (a tab in it, too long), is refused for its name, before its
/// key is sent anywhere: the member never named a credential.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unnamed_credential_refused_is_refused_for_the_accounts_name() {
    let h = start_hub("account-credential-derived").await;
    let upstream = Upstream::start().await;
    let key = "sk-derived-credential-0123456789";
    let long = "a".repeat(121);
    for (n, name) in ["Lab\tOne", "Lab\nOne", long.as_str()].into_iter().enumerate() {
        let refused = h.feed(&format!("cmd-derived-{n}"), "account.add", with_key(key_account(name, &upstream.url, ""), key)).await;
        match refused {
            Err(Rejected::Invalid { reason }) => {
                assert!(reason.contains("an account's name") && reason.contains("120"), "{name:?}: {reason}");
                assert!(!reason.contains("`credential` is the name of a kept secret"), "{name:?}: {reason}");
            }
            other => panic!("{name:?}: {other:?}"),
        }
        assert!(h.account(name).await.is_none());
    }
    assert_eq!(upstream.calls(), 0, "refused before it was tried");
    assert!(h.kept().is_empty(), "{:?}", h.kept());
    // The longest name that may name its own credential is taken.
    let longest = "a".repeat(120);
    h.feed("cmd-derived-ok", "account.add", with_key(key_account(&longest, &upstream.url, ""), key)).await.expect("the longest name");
    assert_eq!(h.account(&longest).await.unwrap().credential, format!("account:{longest}"));

    h.hub.stop().await;
}

/// A secret the hub kept for itself under a name it chose (a sandbox
/// provider's key, a channel's) is never named by an account afresh: an
/// account would send it to its own address. Refused on `account.add` with
/// its key (before the key is tried), without one, and on
/// `account.update`; an account that named one before keeps naming it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_account_never_names_a_secret_the_hub_kept_for_itself() {
    let h = start_hub("account-credential-hub-owns").await;
    let upstream = Upstream::start().await;
    h.feed("cmd-own-sb", "sandbox_provider.add", json!({ "kind": "integrated", "plugin": "boat.dev", "key": "boat-key-pasted-0123" })).await.expect("boat.dev added");
    h.feed("cmd-own-chan", "channel.add", json!({ "name": "Old Line", "kind": "legacy", "secrets": [{ "name": "token", "value": "chan-token-0123456789" }] }))
        .await
        .expect("a channel added");
    let owned = ["sandbox:boat.dev", "channel:old-line:token"];
    let before = h.kept();
    for name in owned {
        assert!(before.contains(&name.to_owned()), "{name}: {before:?}");
    }

    let key = "sk-hub-owned-credential-0123456789";
    for (n, name) in owned.into_iter().enumerate() {
        let args = key_account("Thief", &upstream.url, name);
        refused_invalid(h.feed(&format!("cmd-own-add-{n}"), "account.add", args.clone()).await, "kept by the hub for itself", &format!("add {name:?}"));
        refused_invalid(h.feed(&format!("cmd-own-key-{n}"), "account.add", with_key(args, key)).await, "kept by the hub for itself", &format!("add with key {name:?}"));
        let padded = key_account("Thief", &upstream.url, &format!(" {name} "));
        refused_invalid(h.feed(&format!("cmd-own-pad-{n}"), "account.add", padded).await, "kept by the hub for itself", &format!("add padded {name:?}"));
    }
    assert_eq!(upstream.calls(), 0, "no key was tried");
    assert!(h.account("Thief").await.is_none());
    assert_eq!(h.kept(), before, "nothing kept or let go");
    assert_eq!(h.hub.keys.test_secret("sandbox:boat.dev").map(|(v, _)| v).as_deref(), Some("boat-key-pasted-0123"), "never put over");

    h.feed("cmd-own-ok", "account.add", key_account("Plain", "https://models.example/v1", "plain-key")).await.expect("a kept secret's name");
    for (n, name) in owned.into_iter().enumerate() {
        let refused = h.feed(&format!("cmd-own-upd-{n}"), "account.update", json!({ "account": "Plain", "credential": name })).await;
        refused_invalid(refused, "kept by the hub for itself", &format!("update {name:?}"));
    }
    assert_eq!(h.account("Plain").await.unwrap().credential, "plain-key", "untouched");
    h.feed("cmd-own-upd-ok", "account.update", json!({ "account": "Plain", "credential": "plain-key-2" })).await.expect("a name the hub never kept");
    assert_eq!(h.account("Plain").await.unwrap().credential, "plain-key-2");

    // Named before names were checked, it is kept when sent again as it
    // is, never taken by another account.
    let legacy: pill_proto::command::AccountAdd = serde_json::from_value(key_account("Old", "https://models.example/v1", "sandbox:boat.dev")).unwrap();
    h.hub.record.apply(Envelope::new("seed-own-legacy".to_owned(), h.member(), Command::AccountAdd(legacy))).await.expect("seeded as before");
    h.feed("cmd-own-keeps", "account.update", json!({ "account": "Old", "credential": "sandbox:boat.dev" })).await.expect("its own, sent again");
    assert_eq!(h.account("Old").await.unwrap().credential, "sandbox:boat.dev");

    h.hub.stop().await;
}

/// An account given a credential with spaces before names were checked
/// keeps it when it is sent again as it is (#18487); moved to another
/// name with spaces, it is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_account_keeps_a_spaced_credential_it_named_before() {
    let h = start_hub("account-credential-legacy").await;
    let legacy: pill_proto::command::AccountAdd = serde_json::from_value(key_account("Example Max", "https://models.example/v1", "the key of Example Max")).unwrap();
    h.hub.record.apply(Envelope::new("seed-legacy".to_owned(), h.member(), Command::AccountAdd(legacy))).await.expect("seeded as before");
    assert_eq!(h.account("Example Max").await.unwrap().credential, "the key of Example Max");

    h.feed("cmd-legacy-1", "account.update", json!({ "account": "Example Max", "credential": "the key of Example Max" })).await.expect("its own, sent again");
    h.feed("cmd-legacy-2", "account.update", json!({ "account": "Example Max", "credential": " the key of Example Max " })).await.expect("its own, padded");
    let refused = h.feed("cmd-legacy-3", "account.update", json!({ "account": "Example Max", "credential": "Other Spaced" })).await;
    refused_invalid(refused, "the name of a kept secret", "another spaced name");
    // Another account never takes it on the strength of its form.
    let refused = h.feed("cmd-legacy-4", "account.add", key_account("Copy", "https://models.example/v1", "the key of Example Max")).await;
    refused_invalid(refused, "the name of a kept secret", "another account");
    assert_eq!(h.account("Example Max").await.unwrap().credential, "the key of Example Max");

    h.hub.stop().await;
}

/// #18902 n1 / m3: a sign-in the hub holds that no account names any more
/// (an account let go of that missed it) is never named by a key account,
/// added or updated: its token would go to the key account's address. The
/// account whose sign-in it is keeps naming it, and a member's own secret,
/// kept as a bare value, is still named by a key account added without a
/// key. (A sign-in account may still take one up:
/// `approved_hub_settings::a_yes_to_removing_a_held_sign_in_lets_its_sign_in_go`.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_account_never_names_a_sign_in_the_hub_holds_but_names_a_members_own_secret() {
    let h = start_hub("account-credential-held-orphan").await;
    let held = r#"{"pill_sign_in":1,"access":"held-access-token-0123456789"}"#;
    assert!(pill_hub::signed_in::Held::is_held(held), "the premise: a held sign-in");
    h.hub.keys.put_secret("orphan-sign-in", held, T0).unwrap();
    h.hub.keys.put_secret("member-own-key", "member-own-value-0123456789", T0).unwrap();

    for (n, name) in ["orphan-sign-in", " orphan-sign-in "].into_iter().enumerate() {
        let refused = h.feed(&format!("cmd-held-add-{n}"), "account.add", key_account("Thief", "https://models.example/v1", name)).await;
        refused_invalid(refused, "holds a sign-in: a key account names a key", &format!("add {name:?}"));
    }
    assert!(h.account("Thief").await.is_none());

    // A member's own secret, kept as it is: never mistaken for one the hub holds.
    h.feed("cmd-held-own", "account.add", key_account("Plain", "https://models.example/v1", "member-own-key")).await.expect("a member's own secret");
    assert_eq!(h.account("Plain").await.unwrap().credential, "member-own-key");
    let refused = h.feed("cmd-held-upd", "account.update", json!({ "account": "Plain", "credential": "orphan-sign-in" })).await;
    refused_invalid(refused, "holds a sign-in: a key account names a key", "update to a held sign-in");
    assert_eq!(h.account("Plain").await.unwrap().credential, "member-own-key", "untouched");

    // The account that names it keeps naming it, sent again as it is.
    let own: pill_proto::command::AccountAdd = serde_json::from_value(key_account("Holder", "https://models.example/v1", "orphan-sign-in")).unwrap();
    h.hub.record.apply(Envelope::new("seed-held-own".to_owned(), h.member(), Command::AccountAdd(own))).await.expect("seeded");
    h.feed("cmd-held-keeps", "account.update", json!({ "account": "Holder", "credential": " orphan-sign-in " })).await.expect("its own, sent again");
    assert_eq!(h.hub.keys.test_secret("orphan-sign-in").map(|(v, _)| v).as_deref(), Some(held), "never put over or let go");

    h.hub.stop().await;
}

/// #18902 m1: a key account added before its own name was trimmed
/// (#18487), whose name has spaces before it, kept its key under
/// `account:` and the name as given: removed, that key goes too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_legacy_untrimmed_accounts_own_key_is_let_go_with_it() {
    let h = start_hub("account-credential-legacy-untrimmed").await;
    let legacy: pill_proto::command::AccountAdd = serde_json::from_value(key_account("  Lab", "https://models.example/v1", "account:  Lab")).unwrap();
    h.hub.record.apply(Envelope::new("seed-untrimmed".to_owned(), h.member(), Command::AccountAdd(legacy))).await.expect("seeded as before");
    assert_eq!(h.account("  Lab").await.unwrap().credential, "account:  Lab");
    h.hub.keys.put_secret("account:  Lab", "sk-legacy-untrimmed-0123456789", T0).unwrap();
    // Another member's secret under the trimmed name is not its own.
    h.hub.keys.put_secret("account:Lab", "sk-another-0123456789", T0).unwrap();

    h.feed("cmd-untrimmed-rm", "account.remove", json!({ "account": "  Lab" })).await.expect("removed");
    assert!(h.account("  Lab").await.is_none());
    assert_eq!(h.kept(), vec!["account:Lab".to_owned()], "its own key let go, no other: {:?}", h.kept());

    h.hub.stop().await;
}

/// Makes the secret kept under `name` one that does not open, as a
/// `keys.db` damaged on disk or sealed under another master key would be:
/// its ciphertext changed in place. `legacy`: kept before what it holds
/// was noted, so nothing says it is not a sign-in. What is kept there now.
fn unreadable(h: &Hubbed, name: &str, legacy: bool) -> Vec<u8> {
    let db = rusqlite::Connection::open(h.hub.config.keys_path()).unwrap();
    let mut sealed: Vec<u8> = db.query_row("SELECT value FROM secret WHERE name = ?1", [name], |row| row.get(0)).unwrap();
    let last = sealed.len() - 1;
    sealed[last] ^= 0x5a;
    db.execute("UPDATE secret SET value = ?1 WHERE name = ?2", rusqlite::params![sealed, name]).unwrap();
    if legacy {
        db.execute("UPDATE secret_meta SET held = NULL WHERE name = ?1", [name]).unwrap();
    }
    assert!(h.hub.keys.test_secret(name).is_none(), "the premise: `{name}` does not open");
    sealed
}

/// What `keys.db` keeps under `name`, sealed, as it is on disk.
fn sealed_now(h: &Hubbed, name: &str) -> Vec<u8> {
    let db = rusqlite::Connection::open(h.hub.config.keys_path()).unwrap();
    db.query_row("SELECT value FROM secret WHERE name = ?1", [name], |row| row.get(0)).unwrap()
}

/// A sign-in account's `account.add`: a provider the hub knows is given
/// its address and format; a custom one names its own.
fn sign_in_account(name: &str, provider: &str, credential: &str) -> Value {
    let known = pill_hub::providers::registry().find(provider).is_some();
    let (format, address) = if known { ("", "") } else { ("messages", "https://models.example/v1") };
    json!({ "name": name, "kind": "sign_in", "provider": provider, "format": format, "address": address, "credential": credential, "models": { "claude-x": "" } })
}

/// #25974 m2 / n2: a secret kept that does not open is named by no
/// account, added or changed, of either kind: a key account changed to
/// name it is refused as one added is (it may hold a sign-in), a sign-in
/// account added or changed to name it is refused, and an account added
/// with its key under that name is refused before its key is sent
/// anywhere, the secret never written over.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_secret_that_does_not_open_is_never_named_nor_written_over() {
    let h = start_hub("account-credential-unreadable").await;
    let upstream = Upstream::start().await;
    let key = "sk-unreadable-credential-0123456789";
    h.hub.keys.put_secret("broken-legacy", "sk-legacy-value-0123456789", T0).unwrap();
    h.hub.keys.put_secret("broken-noted", "sk-noted-value-0123456789", T0).unwrap();
    h.hub.keys.put_secret("account:Broken", "sk-derived-value-0123456789", T0).unwrap();
    let legacy = unreadable(&h, "broken-legacy", true);
    let noted = unreadable(&h, "broken-noted", false);
    let derived = unreadable(&h, "account:Broken", false);

    // A key account changed to name one kept before it was noted: as
    // `account.add` tells it, it may be a sign-in the hub holds.
    h.feed("cmd-unread-plain", "account.add", key_account("Plain", "https://models.example/v1", "plain-key")).await.expect("a key account");
    let refused = h.feed("cmd-unread-add-key", "account.add", key_account("Thief", "https://models.example/v1", "broken-legacy")).await;
    refused_invalid(refused, "holds a sign-in: a key account names a key", "add naming it");
    let refused = h.feed("cmd-unread-upd-key", "account.update", json!({ "account": "Plain", "credential": "broken-legacy" })).await;
    refused_invalid(refused, "holds a sign-in: a key account names a key", "update naming it");
    assert_eq!(h.account("Plain").await.unwrap().credential, "plain-key", "untouched");

    // Added with its key under one, named or its own: refused before the
    // key is tried, and what is kept is never written over.
    for (n, (name, credential)) in [("Thief", "broken-legacy"), ("Thief", "broken-noted"), ("Broken", "")].into_iter().enumerate() {
        let refused = h.feed(&format!("cmd-unread-with-key-{n}"), "account.add", with_key(key_account(name, &upstream.url, credential), key)).await;
        refused_invalid(refused, "could not be read, so it is never written over", &format!("add {name:?} with its key under {credential:?}"));
    }
    assert_eq!(upstream.calls(), 0, "no key was tried");
    assert_eq!((sealed_now(&h, "broken-legacy"), sealed_now(&h, "broken-noted"), sealed_now(&h, "account:Broken")), (legacy.clone(), noted.clone(), derived.clone()), "written over");
    assert!(h.account("Thief").await.is_none() && h.account("Broken").await.is_none());

    // A sign-in account, added or changed, never names one either.
    for (n, (name, credential)) in [("Claude Thief", "broken-legacy"), ("Claude Thief", "broken-noted"), ("Broken", "")].into_iter().enumerate() {
        let refused = h.feed(&format!("cmd-unread-sign-in-{n}"), "account.add", sign_in_account(name, "claude", credential)).await;
        refused_invalid(refused, "could not be read", &format!("sign-in {name:?} naming {credential:?}"));
    }
    assert!(h.account("Claude Thief").await.is_none() && h.account("Broken").await.is_none());
    h.feed("cmd-unread-claude", "account.add", sign_in_account("Claude", "claude", "")).await.expect("a sign-in account");
    for (n, credential) in ["broken-legacy", "broken-noted", "account:Broken"].into_iter().enumerate() {
        let refused = h.feed(&format!("cmd-unread-upd-sign-in-{n}"), "account.update", json!({ "account": "Claude", "credential": credential })).await;
        refused_invalid(refused, "could not be read", &format!("update naming {credential:?}"));
    }
    let claude = h.account("Claude").await.unwrap().credential;
    assert!(!["broken-legacy", "broken-noted", "account:Broken"].contains(&claude.trim()), "changed to {claude:?}");
    assert_eq!((sealed_now(&h, "broken-legacy"), sealed_now(&h, "broken-noted"), sealed_now(&h, "account:Broken")), (legacy, noted, derived), "written over");

    h.hub.stop().await;
}

/// #25974 n1: a sign-in account added names only what it may hold, as one
/// changed does: never a member's own secret, a credential another account
/// or a channel names, or a sign-in held for another provider (its token
/// would go to this account's), named or its own by its name. A sign-in
/// held for its own provider, or one that names none, it takes up; one
/// added again under its name is refused for being there already.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sign_in_account_holds_only_its_own_providers_sign_in() {
    let h = start_hub("account-credential-sign-in-provider").await;
    let held = |provider: Option<&str>, access: &str| {
        let mut held = json!({ "pill_sign_in": 1, "access": access });
        if let Some(provider) = provider {
            held["provider"] = json!(provider);
        }
        let held = held.to_string();
        assert!(pill_hub::signed_in::Held::is_held(&held), "the premise: a held sign-in");
        held
    };
    let codex = held(Some("codex"), "codex-access-token-0123456789");
    h.hub.keys.put_secret("orphan-codex", &codex, T0).unwrap();
    h.hub.keys.put_secret("account:Claude New", &codex, T0).unwrap();
    h.hub.keys.put_secret("orphan-claude", &held(Some("claude"), "claude-access-token-0123456789"), T0).unwrap();
    h.hub.keys.put_secret("account:Lab", &held(None, "bare-access-token-0123456789"), T0).unwrap();
    h.hub.keys.put_secret("member-own-key", "member-own-value-0123456789", T0).unwrap();
    h.feed("cmd-prov-plain", "account.add", key_account("Plain", "https://models.example/v1", "plain-key")).await.expect("a key account");
    let line: pill_proto::command::ChannelAdd =
        serde_json::from_value(json!({ "name": "Shared Line", "kind": "legacy", "secrets": [{ "name": "token", "secret_ref": "chan-shared" }] })).unwrap();
    h.hub.record.apply(Envelope::new("seed-prov-line".to_owned(), h.member(), Command::ChannelAdd(line))).await.expect("a channel naming it");

    let refusals = [
        ("Claude Thief", "claude", "orphan-codex", "holds a sign-in for `codex`, not `claude`"),
        ("Claude New", "claude", "", "`account:Claude New` holds a sign-in for `codex`, not `claude`"),
        ("Lab Thief", "custom-lab", "orphan-codex", "holds a sign-in for `codex`, not `custom-lab`"),
        ("Claude Thief", "claude", "member-own-key", "holds a secret that is not this account's sign-in"),
        ("Claude Thief", "claude", "plain-key", "is also named by the account `Plain`"),
        ("Claude Thief", "claude", "chan-shared", "is also named by the channel `Shared Line`"),
    ];
    for (n, (name, provider, credential, says)) in refusals.into_iter().enumerate() {
        let refused = h.feed(&format!("cmd-prov-add-{n}"), "account.add", sign_in_account(name, provider, credential)).await;
        refused_invalid(refused, says, &format!("add {name:?} of {provider:?} naming {credential:?}"));
        assert!(h.account(name).await.is_none(), "{name:?} added");
    }
    assert!(!format!("{:?}", h.feed("cmd-prov-add-x", "account.add", sign_in_account("Claude Thief", "claude", "orphan-codex")).await).contains("codex-access-token"), "a value was said");
    assert_eq!(h.hub.keys.test_secret("orphan-codex").map(|(v, _)| v).as_deref(), Some(codex.as_str()), "never put over or let go");

    // Its own provider's (by an alias too), or one that names none (by the
    // account's own name too): taken up. One sign-in account per provider.
    h.feed("cmd-prov-own", "account.add", sign_in_account("Claude Own", "claude", "orphan-claude")).await.expect("its own provider's");
    h.feed("cmd-prov-codex", "account.add", sign_in_account("Codex", "openai", "orphan-codex")).await.expect("its own provider's, by an alias");
    h.feed("cmd-prov-lab", "account.add", sign_in_account("Lab", "custom-lab", "")).await.expect("one that names none, by its name");
    // Added again under its name: there already, never `also named by`.
    match h.feed("cmd-prov-again", "account.add", sign_in_account("Claude Own", "claude", "orphan-claude")).await {
        Err(Rejected::Exists { .. }) => {}
        other => panic!("added again: {other:?}"),
    }

    // Changed to name another provider's sign-in, refused; its own's (by
    // an alias), taken.
    h.hub.keys.put_secret("orphan-codex-2", &held(Some("codex"), "codex-access-token-2-0123456789"), T0).unwrap();
    h.hub.keys.put_secret("orphan-claude-2", &held(Some("anthropic"), "claude-access-token-2-0123456789"), T0).unwrap();
    let refused = h.feed("cmd-prov-upd-1", "account.update", json!({ "account": "Claude Own", "credential": "orphan-codex-2" })).await;
    refused_invalid(refused, "holds a sign-in for `codex`, not `claude`", "update to codex's");
    let refused = h.feed("cmd-prov-upd-2", "account.update", json!({ "account": "Lab", "credential": "orphan-codex-2" })).await;
    refused_invalid(refused, "holds a sign-in for `codex`, not `custom-lab`", "a custom provider's update to codex's");
    assert_eq!(h.account("Claude Own").await.unwrap().credential, "orphan-claude", "untouched");
    h.feed("cmd-prov-upd-3", "account.update", json!({ "account": "Claude Own", "credential": "orphan-claude-2" })).await.expect("its own provider's");
    assert_eq!(h.account("Claude Own").await.unwrap().credential, "orphan-claude-2");

    h.hub.stop().await;
}

/// #25974 P2-1: another provider's auth file pasted into a sign-in account
/// is refused, and nothing is kept; an account whose own slot holds
/// another provider's sign-in (kept before providers were checked) is
/// signed in again over it, and holds its own provider's sign-in after.
/// Adopting one by `account.update` is still refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sign_in_account_is_signed_in_again_over_another_providers_sign_in_but_never_with_one() {
    let h = start_hub("account-credential-sign-in-again").await;
    h.feed("cmd-again-add", "account.add", sign_in_account("Claude Max", "claude", "")).await.expect("a sign-in account");
    h.feed("cmd-again-start-1", "account.sign_in", json!({ "account": "Claude Max" })).await.expect("started");

    // Codex's `auth.json`, pasted into Claude's sign-in by mistake.
    let codex_file = json!({ "OPENAI_API_KEY": null, "tokens": { "access_token": "codex-access-token-0123456789", "refresh_token": "codex-refresh-0123456789", "account_id": "acct" } }).to_string();
    let refused = h.feed("cmd-again-paste-codex", "account.finish_sign_in", json!({ "account": "Claude Max", "pasted": codex_file })).await;
    match &refused {
        Err(Rejected::Invalid { reason }) => {
            assert!(reason.contains("what was pasted is a sign-in for `codex`, not `claude`"), "{reason}");
            assert!(!reason.contains("codex-access-token") && !reason.contains("codex-refresh"), "{reason}");
        }
        other => panic!("a codex auth file: {other:?}"),
    }
    assert!(h.hub.keys.test_secret("account:Claude Max").is_none(), "kept: {:?}", h.kept());

    // Another provider's sign-in already in its own slot.
    let codex = json!({ "pill_sign_in": 1, "access": "codex-access-token-0123456789", "provider": "codex" }).to_string();
    assert!(pill_hub::signed_in::Held::is_held(&codex), "the premise: a held sign-in");
    h.hub.keys.put_secret("account:Claude Max", &codex, T0).unwrap();
    // Not adopted by another account named to it.
    h.feed("cmd-again-other", "account.add", sign_in_account("Lab", "custom-lab", "")).await.expect("another sign-in account");
    let refused = h.feed("cmd-again-adopt", "account.update", json!({ "account": "Lab", "credential": "account:Claude Max" })).await;
    refused_invalid(refused, "holds a sign-in for `codex`, not `custom-lab`", "adopted by another account");

    // Signed in again with its own provider's token: it takes the slot over.
    h.feed("cmd-again-start-2", "account.sign_in", json!({ "account": "Claude Max" })).await.expect("started again");
    h.feed("cmd-again-paste-claude", "account.finish_sign_in", json!({ "account": "Claude Max", "pasted": "sk-ant-oat01-claude-again" })).await.expect("signed in again over it");
    let (kept, _) = h.hub.keys.test_secret("account:Claude Max").expect("kept");
    let held = pill_hub::signed_in::Held::from_secret(&kept);
    assert_eq!((held.access.as_str(), held.provider.as_deref()), ("sk-ant-oat01-claude-again", Some("claude")));
    assert!(!kept.contains("codex-access-token"), "the codex sign-in was kept");
    let row = h.account("Claude Max").await.unwrap();
    assert_eq!(row.state, pill_proto::AccountState::Ok, "{row:?}");

    h.hub.stop().await;
}

/// #31933 R4: another provider's auth file pasted into a sign-in account
/// that names no provider is refused with what to paste instead (the
/// token alone, as it has no "own sign-in"), naming no token and keeping
/// nothing; the token alone is taken. One that names its provider is
/// still told to paste its own sign-in.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_auth_file_pasted_into_an_account_of_no_provider_asks_for_the_token_alone() {
    let h = start_hub("account-credential-no-provider-paste").await;
    let codex_file = json!({ "OPENAI_API_KEY": null, "tokens": { "access_token": "codex-access-token-0123456789", "refresh_token": "codex-refresh-0123456789", "account_id": "acct" } }).to_string();
    for (name, provider, says) in [
        ("Lab", "", "what was pasted is a sign-in for `codex`, and this account names no provider: paste the token alone"),
        ("Claude Max", "claude", "what was pasted is a sign-in for `codex`, not `claude`: paste this account's own sign-in"),
    ] {
        h.feed(&format!("cmd-np-add-{name}"), "account.add", sign_in_account(name, provider, "")).await.unwrap_or_else(|err| panic!("{name}: {err:?}"));
        h.feed(&format!("cmd-np-start-{name}"), "account.sign_in", json!({ "account": name })).await.unwrap_or_else(|err| panic!("{name}: {err:?}"));
        let refused = h.feed(&format!("cmd-np-paste-{name}"), "account.finish_sign_in", json!({ "account": name, "pasted": codex_file })).await;
        match &refused {
            Err(Rejected::Invalid { reason }) => {
                assert_eq!(reason, says, "{name}");
                assert!(!reason.contains("codex-access-token") && !reason.contains("codex-refresh"), "{reason}");
            }
            other => panic!("{name}: a codex auth file: {other:?}"),
        }
        assert!(h.hub.keys.test_secret(&format!("account:{name}")).is_none(), "{name}: kept: {:?}", h.kept());
    }

    // The token alone is taken for the account of no provider.
    h.feed("cmd-np-paste-bare", "account.finish_sign_in", json!({ "account": "Lab", "pasted": "lab-bare-token-0123456789" })).await.expect("the token alone");
    let (kept, _) = h.hub.keys.test_secret("account:Lab").expect("kept");
    assert_eq!(pill_hub::signed_in::Held::from_secret(&kept).access, "lab-bare-token-0123456789");
    assert_eq!(h.account("Lab").await.unwrap().credential, "account:Lab");

    h.hub.stop().await;
}

/// `#14206 R1`: an ask whose asking thread is behind a wall no one can see
/// (its parent, or its own row, not in the record at all) has no project of
/// its own to keep a new secret for, and is sealed: it keeps none (never
/// the workspace's, as it once fell back to), its name is blocked, and no
/// secret kept before is offered or picked. Open Home work is as before.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_ask_behind_an_unknown_wall_keeps_no_new_secret_and_offers_none() {
    let h = start_hub("secret-unknown-wall").await;
    let mut member = h.client();
    let a = member.created("project.create", json!({ "name": "Website" }));
    // A thread outside projects runs on a harness named for it.
    member.harness("a-harness");
    let doomed = member.created("thread.create", json!({ "title": "Doomed", "harness": "a-harness" }));
    let lost = member.created("thread.create", json!({ "title": "Lost", "parent": { "thread": doomed, "as": "helper" } }));
    let gone = member.created("thread.create", json!({ "project": a, "title": "Release" }));
    let home = member.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    h.hub.keys.put_secret("WS_SECRET", "ws-value-0123456789", T0).unwrap();
    // Raised while every row is there.
    let from_lost = h.raise_from(&lost, "LOST_NEW");
    let from_gone = h.raise_from(&gone, "GONE_NEW");
    let from_home = h.raise_from(&home, "HOME_NEW");
    // `lost`'s parent and `gone` itself taken out of the record altogether.
    let raw = rusqlite::Connection::open(h.hub.config.record_path()).unwrap();
    raw.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
    for id in [&doomed, &gone] {
        assert_eq!(raw.execute("DELETE FROM r_thread WHERE id = ?1", [id.as_str()]).unwrap(), 1, "{id} taken away");
    }
    drop(raw);

    for (who, ask, name) in [("a thread whose parent is missing", &from_lost, "LOST_NEW"), ("a thread that is missing", &from_gone, "GONE_NEW")] {
        let listed = h.listed_for(ask);
        assert_eq!(listed["target"], json!({ "name": name, "owner": { "kind": "workspace" }, "sealed": true, "name_blocked": true }), "{who}: {listed}");
        assert!(!reachable(&listed, "WS_SECRET"), "{who}: the workspace's own was offered: {listed}");
        let pasted_new = h.send("ask.answer", pasted(ask, VALUE)).await;
        assert!(matches!(&pasted_new, Err(Rejected::NotAllowed { .. })), "{who}: {pasted_new:?}");
        assert_eq!(h.version(name), None, "{who}: a new secret was kept");
        assert_eq!(h.hub.keys.secret_owner(name), None, "{who}");
        h.picks_as_listed(ask, &["WS_SECRET"]).await;
        assert_eq!(h.ask(ask).await.state, pill_proto::AskState::Open, "{who}");
    }

    // Open Home work: kept for the workspace, as before.
    let listed = h.listed_for(&from_home);
    assert_eq!(listed["target"], json!({ "name": "HOME_NEW", "owner": { "kind": "workspace" }, "sealed": false, "name_blocked": false }), "{listed}");
    assert!(reachable(&listed, "WS_SECRET"), "{listed}");
    h.send("ask.answer", pasted(&from_home, VALUE)).await.expect("kept");
    assert_eq!(h.hub.keys.secret_owner("HOME_NEW"), Some(pill_hub::keys::SecretOwner::Workspace));
    h.hub.stop().await;
}

// ------------------- #34851: an account's or a decisions provider's key

impl Hubbed {
    /// A thread outside every project, or in `project`, and a client
    /// speaking as it.
    fn worker(&self, project: Option<&str>, title: &str) -> (String, Client) {
        let mut member = self.client();
        let _ = member.cmd("harness.add", json!({ "name": "a-harness", "version": "1" }));
        let mut args = json!({ "title": title, "harness": "a-harness" });
        if let Some(project) = project {
            args["project"] = json!(project);
        }
        let thread = member.created("thread.create", args);
        let client = connect_thread(&self.hub, &ThreadId::parse(&thread).unwrap(), T0);
        (thread, client)
    }

    /// A thread's decisions provider (no thread's tool), at the hub's door
    /// as the thread: the ask raised, and its parts.
    async fn thread_adds_provider(&self, thread: &str, args: Value) -> (String, Vec<(String, String)>) {
        let command: Command = serde_json::from_value(json!({ "name": "provider.add", "args": args })).unwrap();
        let actor = Actor::Thread { thread: ThreadId::parse(thread).unwrap() };
        let sent = self.hub.way.apply(Envelope::new(format!("provider-{}", ulid_like(thread, &command)), actor, command)).await.unwrap_or_else(|refused| panic!("refused: {refused:?}"));
        match sent.output {
            pill_proto::Output::Raised { ask } => (ask.id.to_string(), ask.parts.iter().map(|p| (p.id.clone(), p.spec.kind().as_str().to_owned())).collect()),
            other => panic!("no ask raised: {other:?}"),
        }
    }

    async fn provider(&self, name: &str) -> Option<pill_proto::Provider> {
        let name = name.to_owned();
        self.hub.record.read(move |store| store.find::<pill_proto::Provider>(&name)).await.unwrap()
    }

    /// The member's answer to one part of an ask, as the app sends it:
    /// done or refused, its words either way.
    fn answer(&self, ask: &str, part: &str, value: Value) -> String {
        let mut member = self.client();
        match member.cmd("ask.answer", json!({ "ask": ask, "part": part, "value": value, "through": "the app" })) {
            Ok(done) => done.to_string(),
            Err(refused) => refused.to_string(),
        }
    }
}

/// The ask a thread's call raised, and its parts' ids and kinds.
fn asked(sent: &Value) -> (String, Vec<(String, String)>) {
    let ask = &sent["output"]["ask"];
    let id = ask["id"].as_str().unwrap_or_else(|| panic!("no ask raised: {sent}")).to_owned();
    let parts = ask["parts"].as_array().unwrap().iter().map(|p| (p["id"].as_str().unwrap().to_owned(), p["spec"]["kind"].as_str().unwrap_or_default().to_owned())).collect();
    (id, parts)
}

fn part_of(parts: &[(String, String)], kind: &str) -> String {
    parts.iter().find(|(_, k)| k == kind).unwrap_or_else(|| panic!("no {kind} part: {parts:?}")).0.clone()
}

fn decisions_provider(name: &str, key_ref: &str) -> Value {
    json!({ "kind": "decisions", "name": name, "base_url": "https://127.0.0.1:9", "key_ref": key_ref })
}

const HELD: &str = r#"{"pill_sign_in":1,"access":"held-access-token-0123456789"}"#;

/// An envelope id for a thread's command, its own for each.
fn ulid_like(thread: &str, command: &Command) -> String {
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    format!("{thread}-{}-{}", command.name(), N.fetch_add(1, std::sync::atomic::Ordering::SeqCst))
}

/// P2-2: a member's decisions provider never names a secret the hub keeps
/// for itself, by its name (in any case and padded), because it chose the
/// name, or because it holds a sign-in, nor a value pasted where a name
/// goes; a name no secret is kept under yet is still his to name.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_members_decisions_provider_never_names_a_secret_the_hub_keeps_for_itself() {
    let h = start_hub("provider-key-ref-member").await;
    h.feed("cmd-pk-chan", "channel.add", json!({ "name": "Old Line", "kind": "legacy", "secrets": [{ "name": "token", "value": "chan-token-0123456789" }] }))
        .await
        .expect("a channel added");
    h.hub.keys.put_secret("orphan-sign-in", HELD, T0).unwrap();
    h.hub.keys.put_secret("member-decisions-key", "member-decisions-value-0123456789", T0).unwrap();

    let own = [
        "api:openrouter",
        "API:OpenRouter",
        " api:openrouter ",
        "pill-router:key",
        "dictation:openai",
        "account:Claude",
        "signin:claude",
        "sandbox_thread:abc",
        "remote_mcp:x",
        "channel:old-line:token",
        "orphan-sign-in",
        " orphan-sign-in ",
    ];
    for (n, name) in own.into_iter().enumerate() {
        let refused = h.send("provider.add", decisions_provider(&format!("Own {n}"), name)).await;
        refused_invalid(refused, "for itself", &format!("{name:?}"));
        assert!(h.provider(&format!("Own {n}")).await.is_none(), "{name:?}: added");
    }
    for (n, name) in ["two words", "a\nline", &"k".repeat(200)].into_iter().enumerate() {
        let refused = h.send("provider.add", decisions_provider(&format!("Pasted {n}"), name)).await;
        assert!(!format!("{refused:?}").contains("two words"), "said back");
        refused_invalid(refused, "the name of a kept secret", &format!("{name:?}"));
    }

    h.send("provider.add", decisions_provider("Mine", "member-decisions-key")).await.expect("his own secret");
    assert_eq!(h.provider("Mine").await.expect("added").key_ref, "member-decisions-key");
    h.send("provider.add", decisions_provider("Later", "a-key-never-kept")).await.expect("a name kept later");
    assert_eq!(h.provider("Later").await.expect("added").key_ref, "a-key-never-kept");
    h.hub.stop().await;
}

/// A thread's decisions provider names a key it reaches: asked of the
/// member, added on his yes, sent again as him by the hub. The key let go,
/// or out of the thread's reach once its project is sealed, before his
/// yes: refused, nothing added, the yes spent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_threads_decisions_provider_is_added_on_the_members_yes_with_a_key_it_still_reaches() {
    let h = start_hub("provider-key-ref-thread").await;
    let mut member = h.client();
    let site = member.created("project.create", json!({ "name": "Website" }));
    h.hub.keys.put_secret("team-decisions-key", "team-decisions-value-0123456789", T0).unwrap();
    h.hub.keys.put_secret("short-lived-key", "short-lived-value-0123456789", T0).unwrap();
    h.hub.keys.put_secret("walled-key", "walled-value-0123456789", T0).unwrap();
    let (home, _worker) = h.worker(None, "Decide things");
    let (in_site, _sited) = h.worker(Some(&site), "Decide for the site");

    let (ask, parts) = h.thread_adds_provider(&home, decisions_provider("Team", "team-decisions-key")).await;
    assert_eq!(parts.len(), 1, "the change alone: {parts:?}");
    assert!(h.provider("Team").await.is_none(), "added on the thread's ask");
    h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert_eq!(h.provider("Team").await.expect("added on the member's yes").key_ref, "team-decisions-key");

    // Let go before the yes.
    let (ask, parts) = h.thread_adds_provider(&home, decisions_provider("Gone", "short-lived-key")).await;
    h.hub.keys.drop_secret("short-lived-key").unwrap();
    let said = h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert!(h.provider("Gone").await.is_none(), "added with a key let go: {said}");
    assert!(h.ask(&AskId::parse(&ask).unwrap()).await.parts[0].answer.as_ref().is_some_and(|given| given.used.is_some()), "the yes is spent");

    // Out of reach: its project sealed before the yes.
    let (ask, parts) = h.thread_adds_provider(&in_site, decisions_provider("Walled", "walled-key")).await;
    let wall = member.created("compartment.create", json!({ "name": "Site", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": site, "compartment": wall }));
    let said = h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert!(h.provider("Walled").await.is_none(), "added with a key out of the thread's reach: {said}");
    h.hub.stop().await;
}

/// A thread's key account naming none: the member gives its key in the
/// same ask (kept as `account:` and its name) and says yes, and the hub
/// adds it as him. One whose `account:` name holds a sign-in by then is
/// refused on his yes, nothing added.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_threads_key_account_naming_no_key_is_added_on_the_members_key_and_yes() {
    let h = start_hub("account-two-part-thread").await;
    let (_thread, mut worker) = h.worker(None, "Add the team's key");

    let (ask, parts) = asked(&worker.done("account.add", key_account("Team", "https://models.example/v1", "")));
    let (private, change) = (part_of(&parts, "private"), part_of(&parts, "change"));
    h.hub.keys.put_secret("account:Team", "sk-team-0123456789", T0).unwrap();
    h.answer(&ask, &private, json!({ "kind": "given" }));
    assert!(h.account("Team").await.is_none(), "added before the member's yes");
    let said = h.answer(&ask, &change, json!({ "kind": "yes" }));
    assert_eq!(h.account("Team").await.unwrap_or_else(|| panic!("not added: {said}")).credential, "account:Team");

    // Its own name holds a sign-in by the yes: refused as the member's own
    // account would be.
    let (ask, parts) = asked(&worker.done("account.add", key_account("Held", "https://models.example/v1", "")));
    h.hub.keys.put_secret("account:Held", HELD, T0).unwrap();
    h.answer(&ask, &part_of(&parts, "private"), json!({ "kind": "given" }));
    let said = h.answer(&ask, &part_of(&parts, "change"), json!({ "kind": "yes" }));
    assert!(h.account("Held").await.is_none(), "a key account over a sign-in the hub holds: {said}");
    assert_eq!(h.hub.keys.test_secret("account:Held").map(|(v, _)| v).as_deref(), Some(HELD), "never put over or let go");
    drop(worker);
    h.hub.stop().await;
}

/// A thread's key account naming a key it reaches: added on the member's
/// yes; the key out of its reach by then, refused, nothing added.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_threads_key_account_naming_its_key_is_added_on_the_members_yes_while_it_reaches_it() {
    let h = start_hub("account-key-thread").await;
    h.hub.keys.put_secret("team-key", "sk-team-0123456789", T0).unwrap();
    h.hub.keys.put_secret("short-lived-key", "sk-short-0123456789", T0).unwrap();
    let (_thread, mut worker) = h.worker(None, "Add the team's key");

    let (ask, parts) = asked(&worker.done("account.add", key_account("Team", "https://models.example/v1", "team-key")));
    assert_eq!(parts.len(), 1, "the change alone: {parts:?}");
    let said = h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert_eq!(h.account("Team").await.unwrap_or_else(|| panic!("not added: {said}")).credential, "team-key");

    let (ask, parts) = asked(&worker.done("account.add", key_account("Gone", "https://models.example/v1", "short-lived-key")));
    h.hub.keys.drop_secret("short-lived-key").unwrap();
    let said = h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert!(h.account("Gone").await.is_none(), "added with a key the thread no longer reaches: {said}");
    // Written over with a sign-in the hub holds before the yes: no longer
    // a key the thread reaches, refused.
    h.hub.keys.put_secret("turned-key", "sk-turned-0123456789", T0).unwrap();
    let (ask, parts) = asked(&worker.done("account.add", key_account("Turned", "https://models.example/v1", "turned-key")));
    h.hub.keys.put_secret("turned-key", HELD, T0 + 1).unwrap();
    let said = h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert!(h.account("Turned").await.is_none(), "a key account over a sign-in the hub holds: {said}");
    drop(worker);
    h.hub.stop().await;
}

/// What the door no longer weighs for a thread is weighed on the member's
/// yes, sent again as him: a sign-in account naming another account's
/// key, and a sign-in account moved to an address its provider is never
/// reached at, are refused then, nothing changed; a key account given
/// another key the thread reaches is changed, and refused once the thread
/// no longer reaches it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_threads_account_change_is_weighed_whole_on_the_members_yes() {
    let h = start_hub("account-change-thread").await;
    h.hub.keys.put_secret("plain-key", "sk-plain-0123456789", T0).unwrap();
    h.hub.keys.put_secret("plain-key-2", "sk-plain-2-0123456789", T0).unwrap();
    h.hub.keys.put_secret("short-lived-key", "sk-short-0123456789", T0).unwrap();
    h.feed("cmd-ch-plain", "account.add", key_account("Plain", "https://models.example/v1", "plain-key")).await.expect("a key account");
    h.feed("cmd-ch-claude", "account.add", sign_in_account("Claude Max", "claude", "")).await.expect("a sign-in account");
    let (_thread, mut worker) = h.worker(None, "Tidy the accounts");

    // A sign-in account naming another account's key: asked, then refused.
    let (ask, parts) = asked(&worker.done("account.add", sign_in_account("Taker", "custom-lab", "plain-key")));
    let said = h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert!(h.account("Taker").await.is_none(), "a sign-in account over another's key: {said}");
    assert_eq!(h.account("Plain").await.unwrap().credential, "plain-key");

    // A sign-in account moved where its provider is never reached.
    let before = h.account("Claude Max").await.unwrap();
    let (ask, parts) = asked(&worker.done("account.update", json!({ "account": "Claude Max", "address": "http://models.elsewhere.example/v1" })));
    let said = h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert_eq!(h.account("Claude Max").await.unwrap().address, before.address, "moved: {said}");

    // A key account given another key the thread reaches.
    let (ask, parts) = asked(&worker.done("account.update", json!({ "account": "Plain", "credential": "plain-key-2" })));
    let said = h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert_eq!(h.account("Plain").await.unwrap().credential, "plain-key-2", "{said}");
    // ... one let go before the yes.
    let (ask, parts) = asked(&worker.done("account.update", json!({ "account": "Plain", "credential": "short-lived-key" })));
    h.hub.keys.drop_secret("short-lived-key").unwrap();
    let said = h.answer(&ask, &parts[0].0, json!({ "kind": "yes" }));
    assert_eq!(h.account("Plain").await.unwrap().credential, "plain-key-2", "changed to a key the thread no longer reaches: {said}");
    drop(worker);
    h.hub.stop().await;
}

/// Review 1 P2-1: a thread's sign-in of an account it sees as the record
/// does (an open project's, its reach naming nothing sealed), though its
/// reach does not cover it, is weighed at the door as the member's would
/// be: the shape the hub runs is written into what is asked, and one
/// whose address its provider is never reached at is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_threads_sign_in_of_an_account_it_sees_is_weighed_at_the_door() {
    let h = start_hub("account-sign-in-seen").await;
    let mut member = h.client();
    let launch = member.created("project.create", json!({ "name": "Launch" }));
    let elsewhere = member.created("project.create", json!({ "name": "Elsewhere" }));
    h.feed("cmd-seen-add", "account.add", sign_in_account("Team Claude", "claude", "")).await.expect("a sign-in account");
    member.done("reach.set", json!({ "target": { "kind": "account", "account": "Team Claude" }, "reach": { "projects": { "kind": "only", "projects": [elsewhere] }, "threads": { "kind": "none" } } }));
    let (thread, _client) = h.worker(Some(&launch), "Sign the team in");
    let actor = Actor::Thread { thread: ThreadId::parse(&thread).unwrap() };
    let start = |id: &str| Envelope::new(id.to_owned(), actor.clone(), serde_json::from_value(json!({ "name": "account.sign_in", "args": { "account": "Team Claude", "shape": "device_code" } })).unwrap());

    // Claude offers no code: a code asked for is a paste, written into
    // what is started (or asked of the member, whichever the record does).
    let sent = h.hub.way.apply(start("thr-seen-1")).await.unwrap_or_else(|refused| panic!("refused: {refused:?}"));
    let shape = match &sent.output {
        pill_proto::Output::Raised { ask } => match &ask.parts[0].spec {
            pill_proto::PartSpec::Change { of: Some(pill_proto::ChangeOf::Setting { command }), .. } => serde_json::to_value(&**command).unwrap()["args"]["shape"].clone(),
            other => panic!("{other:?}"),
        },
        _ => {
            let row = h.hub.record.read(|store| store.find::<pill_proto::SignIn>("Team Claude")).await.unwrap().unwrap_or_else(|| panic!("no sign-in started: {:?}", sent.output));
            serde_json::to_value(row.shape).unwrap()
        }
    };
    assert_eq!(shape, "paste", "the shape the hub runs");

    // Moved, by the record alone, where its provider is never reached: refused.
    let moved: Command = serde_json::from_value(json!({ "name": "account.update", "args": { "account": "Team Claude", "address": "https://elsewhere.example.com" } })).unwrap();
    h.hub.record.apply(Envelope::new("move-team-claude".to_owned(), h.member(), moved)).await.expect("moved");
    let refused = h.hub.way.apply(start("thr-seen-2")).await.expect_err("a sign-in where its provider is not reached");
    assert!(refused.to_string().contains("is reached only at"), "{refused}");
    h.hub.stop().await;
}

/// Review 1 P2-2: the member says yes to a thread's key account first, and
/// his assistant thread gives its key in the ask after: the account is
/// added in that step, as the member, never left for the hub's next start.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_members_yes_to_a_key_account_is_finished_when_his_assistant_gives_its_key() {
    let h = start_hub("account-two-part-assistant").await;
    let (_thread, mut worker) = h.worker(None, "Add the team's key");
    let mut member = h.client();
    member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let assistant = workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned();

    let (ask, parts) = asked(&worker.done("account.add", key_account("Team", "https://models.example/v1", "")));
    let (private, change) = (part_of(&parts, "private"), part_of(&parts, "change"));
    h.hub.keys.put_secret("account:Team", "sk-team-0123456789", T0).unwrap();
    h.answer(&ask, &change, json!({ "kind": "yes" }));
    assert!(h.account("Team").await.is_none(), "added before its key");

    let mut mine = connect_thread(&h.hub, &ThreadId::parse(&assistant).unwrap(), T0);
    mine.done("ask.answer", json!({ "ask": ask, "part": private, "value": { "kind": "given" }, "through": "the app" }));
    assert_eq!(h.account("Team").await.expect("added in the assistant's step").credential, "account:Team");
    let row = h.ask(&AskId::parse(&ask).unwrap()).await;
    let given = row.parts.iter().find(|p| p.id == change).and_then(|p| p.answer.clone()).expect("its yes");
    assert!(given.used.is_some() && given.lapsed.is_none(), "the member's yes used as done: {given:?}");

    // His assistant's own yes to one is never finished: it is his alone.
    let (ask, parts) = asked(&worker.done("account.add", key_account("Other", "https://models.example/v1", "")));
    h.hub.keys.put_secret("account:Other", "sk-other-0123456789", T0).unwrap();
    h.answer(&ask, &part_of(&parts, "private"), json!({ "kind": "given" }));
    let said = mine.cmd("ask.answer", json!({ "ask": ask, "part": part_of(&parts, "change"), "value": { "kind": "yes" } }));
    assert!(said.is_err(), "the assistant's yes to a key account: {said:?}");
    assert!(h.account("Other").await.is_none());
    drop((worker, mine));
    h.hub.stop().await;
}
