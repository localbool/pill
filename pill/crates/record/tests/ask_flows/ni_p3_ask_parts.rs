//! NI-P3 typed Inbox parts in the record: an outward draft (edited in
//! Inbox, its yes recording an outward action atomically), a pre-flight
//! approval (recording one when it names an `outward_kind`) and a secret's
//! lease (lent only from a vault unlocked, its lease stamped on the yes).
//! All three are the member's alone; their hub-only fields are never a
//! thread's to name; a lease's vault and status are the hub's to move.
//!
//! Run with `cargo test -p pill-record --test ask_flows ni_p3_ask_parts::`.

use crate::common;
use crate::held_conversation_ask_oracles::{contact, helper_of, imessage};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;
use serde_json::{json, Value};

const CONTEXT: &str = "The supplier asked us to confirm the revised terms by Friday; approving sends exactly this reply and logs it, declining sends nothing.";

fn raise_of(thread: &ThreadId, parts: Value) -> AskRaise {
    serde_json::from_value(json!({ "thread": thread, "title": "Approve before it goes out", "context": CONTEXT, "parts": parts, "blocking": false })).unwrap()
}

fn outward(attachments: Value) -> Value {
    json!([{
        "kind": "outward_draft", "channel": "email", "to": ["alex@supplier.example"], "subject": "Revised terms accepted",
        "body": "Hi Alex,\n\nWe accept the revised terms.\n\nThanks", "integration_id": "gmail", "profile": "Work", "attachments": attachments
    }])
}

fn attachments() -> Value {
    json!([
        { "name": "terms.pdf", "attachment": "att_01ARZ3NDEKTSV4RRFFQ69G5FA1", "media_type": "application/pdf" },
        { "name": "quote.xlsx", "attachment": "att_01ARZ3NDEKTSV4RRFFQ69G5FA2" },
        { "name": "notes.txt", "attachment": "att_01ARZ3NDEKTSV4RRFFQ69G5FA3", "media_type": "text/plain" }
    ])
}

fn preflight(outward_kind: Option<&str>) -> Value {
    let mut part = json!({
        "kind": "preflight_approval", "category": "finance", "action": "Post the journal entry", "target": "Xero: Pill Technologies",
        "undo": "Void the entry in Xero.", "integration_id": "xero",
        "line_items": [{ "description": "Hosting", "account": "6100", "debit": 12000 }, { "description": "Bank", "account": "1000", "credit": 12000 }],
        "totals": { "currency": "EUR", "debit_total": 12000, "credit_total": 12000 },
        "chips": [{ "label": "Balanced", "tone": "ok" }]
    });
    if let Some(kind) = outward_kind {
        part["outward_kind"] = json!(kind);
    }
    json!([part])
}

fn lease_parts() -> Value {
    json!([{
        "kind": "secret_lease", "vault_integration": "bitwarden", "item_name": "Cloudflare API token", "target_host": "api.cloudflare.com",
        "ttl_secs": 900, "why": "Purge the cache after the deploy", "env": "CLOUDFLARE_API_TOKEN"
    }])
}

fn raised(w: &mut World, thread: &ThreadId, parts: Value) -> AskId {
    made(&w.ok(World::agent(thread), Command::AskRaise(raise_of(thread, parts))))
}

fn answer(ask: &AskId, value: AnswerValue) -> Command {
    Command::AskAnswer(AskAnswer { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), retention_sources: Vec::new(), ask: ask.clone(), part: "p1".into(), value, note: String::new(), through: "web".into(), expect_rev: None })
}

fn edit(ask: &AskId, patch: Value) -> Command {
    Command::AskEdit(AskEdit { ask: ask.clone(), part: "p1".into(), messages: Vec::new(), patch: Some(serde_json::from_value(patch).unwrap()), expect_rev: None, retention_sources: Vec::new() })
}

fn lease_status(ask: &AskId, vault_state: Option<VaultLockState>, until: Option<Millis>, lease_status: Option<SecretLeaseStatus>, lease_id: Option<String>) -> Command {
    Command::HubAskSecretLeaseStatus(AskSecretLeaseStatus { ask: ask.clone(), part: "p1".into(), vault_state, vault_unlocked_until: until, lease_id, lease_expires_at: None, lease_status, verified_via: None })
}

fn outward_actions(w: &World) -> Vec<OutwardAction> {
    w.store.all::<OutwardAction>().unwrap()
}

/// Each kind raises with its example, is the member's alone (never Hive's),
/// acts, is never taken by "Take all", and a lease takes no `recommended`.
#[test]
fn the_three_parts_are_the_members_alone_and_never_swept() {
    let mut w = World::new();
    let project = w.project("Ops");
    let hive = w.role("ops-drafter", |r| {
        r.scope = Scope::Project { project: project.clone() };
        r.drafts_outward = true;
    });
    let thread = w.thread_in(&project, &hive, "Send and deploy");
    // With the project's Hive there, all the same the member's.
    w.hive(&project);
    for parts in [outward(json!([])), preflight(None), lease_parts()] {
        let ask = raised(&mut w, &thread, parts);
        let row = w.ask(&ask);
        assert!(row.for_hive.is_none(), "the member's, never Hive's: {:?}", row.parts[0].spec.kind());
        assert!(row.outside_or_deleting(), "never taken by Take all");
        assert!(row.parts[0].spec.acts());
    }
    let mut part = lease_parts();
    part[0]["recommended"] = json!("yes");
    let refused = w.refused(World::agent(&thread), Command::AskRaise(raise_of(&thread, part)));
    assert!(matches!(refused, Rejected::AskRefused { .. }), "{refused:?}");
    for kind in [PartKind::OutwardDraft, PartKind::PreflightApproval, PartKind::SecretLease] {
        assert!(PartKind::ALL.contains(&kind));
        let example: NewPart = serde_json::from_value(kind.example()).unwrap();
        assert!(check_parts(&[example]).is_empty(), "{}", kind.as_str());
    }
}

/// An invite, as a thread drafts one.
fn invite() -> Value {
    json!([{
        "kind": "outward_draft", "channel": "calendar_invite", "to": ["alex@supplier.example"], "subject": "Terms review", "body": "Half an hour on the terms.",
        "integration_id": "apple-calendar", "event_meta": [{ "label": "Start", "value": "2027-01-08 10:00" }, { "label": "End", "value": "2027-01-08 10:30" }]
    }])
}

/// A draft that goes out on a channel, as `PartSpec::Draft` says it.
fn channel_draft() -> Value {
    json!([PartKind::Draft.example()])
}

fn role_may_not(refused: Rejected) -> (Option<RoleId>, String) {
    match refused {
        Rejected::RoleMayNot { role, reason } => (role, reason),
        other => panic!("refused for another reason: {other:?}"),
    }
}

/// Every thread that writes raises an email or an invite for the member to
/// send: a thread with no role (Home, the owner's assistant, its helper), a
/// project's Hive and its workhorse, none of whose roles drafts outward.
/// Each is the member's alone, and sends nothing unanswered. A draft on a
/// channel is still refused each of them.
#[test]
fn an_outward_draft_needs_no_role_that_drafts_outward() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let home = w.thread(None, "Errands");
    let project = w.project("Supply");
    let hive = w.hive(&project);
    let workhorse = w.thread(Some(&project), "Answer the supplier");
    for (who, thread, kind) in [
        ("the owner's assistant", &assistant, None),
        ("its helper", &helper, None),
        ("a Home thread", &home, None),
        ("the Hive", &hive, Some(ProjectRole::Hive)),
        ("the workhorse", &workhorse, Some(ProjectRole::Workhorse)),
    ] {
        let role = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().role;
        assert_eq!(role, kind.map(|kind| w.project_role(&project, kind)), "the premise: {who}'s role");
        if let Some(role) = &role {
            assert!(!w.store.find::<Role>(role.as_str()).unwrap().unwrap().drafts_outward, "the premise: {who} as a project starts");
        }
        for (parts, channel) in [(outward(json!([])), OutwardDraftChannel::Email), (invite(), OutwardDraftChannel::CalendarInvite)] {
            let ask = raised(&mut w, thread, parts);
            let row = w.ask(&ask);
            assert!(matches!(&row.parts[0].spec, PartSpec::OutwardDraft { channel: of, .. } if *of == channel), "{who}: {:?}", row.parts[0].spec);
            assert!(row.for_hive.is_none() && row.outside_or_deleting(), "{who}: the member's alone");
        }
        let (refused, why) = role_may_not(w.refused(World::agent(thread), Command::AskRaise(raise_of(thread, channel_draft()))));
        assert_eq!(refused, role, "{who}");
        assert!(why.contains("does not write text that goes outside"), "{who}: {why}");
    }
    assert!(outward_actions(&w).is_empty(), "nothing goes out before a yes");
}

/// A thread that only reads raises no outward draft, whatever else its role
/// may do; nor does a helper, in a role that writes, of one that only
/// reads. Either still asks a question.
#[test]
fn a_thread_that_only_reads_raises_no_outward_draft() {
    let mut w = World::new();
    let project = w.project("Supply");
    let role = |w: &mut World, name: &str, set: fn(&mut RoleCreate)| {
        w.role(name, |r| {
            r.scope = Scope::Project { project: project.clone() };
            set(r);
        })
    };
    let reader = role(&mut w, "reader", |r| r.reads_only = true);
    let reading_drafter = role(&mut w, "reading drafter", |r| (r.reads_only, r.drafts_outward) = (true, true));
    let lead_role = role(&mut w, "lead", |_| {});
    let helper_role = role(&mut w, "helper", |_| {});
    let reads = w.thread_in(&project, &reader, "Reads");
    let reads_and_drafts = w.thread_in(&project, &reading_drafter, "Reads and drafts");
    let lead = w.thread_in(&project, &lead_role, "Lead");
    let helps = |w: &mut World, of: &ThreadId| -> ThreadId {
        let mut create = new_thread(Some(&project), "Helps");
        create.role = Some(helper_role.clone());
        create.parent = Some(ThreadParent { thread: of.clone(), parent_as: ParentAs::Helper });
        made(&w.ok(World::agent(of), Command::ThreadCreate(create)))
    };
    let helper = helps(&mut w, &lead);
    let below = helps(&mut w, &helper);
    for thread in [&helper, &below] {
        raised(&mut w, thread, outward(json!([])));
    }
    // The member makes the lead's role one that only reads.
    w.ok(w.member(), Command::RoleUpdate(serde_json::from_value(json!({ "role": lead_role, "reads_only": true })).unwrap()));
    for (thread, role, says) in [
        (&reads, &reader, "`reader` only reads"),
        (&reads_and_drafts, &reading_drafter, "`reading drafter` only reads"),
        (&lead, &lead_role, "`lead` only reads"),
        (&helper, &helper_role, "helps one that only reads"),
        (&below, &helper_role, "helps one that only reads"),
    ] {
        let question = json!({ "kind": "text", "question": "Which terms?" });
        let mixed = json!([question, outward(json!([]))[0]]);
        for parts in [outward(json!([])), invite(), mixed] {
            let (refused, why) = role_may_not(w.refused(World::agent(thread), Command::AskRaise(raise_of(thread, parts))));
            assert_eq!(refused.as_ref(), Some(role), "{why}");
            assert!(why.contains(says), "{says}: {why}");
        }
        raised(&mut w, thread, json!([question]));
    }
    // A channel draft is held to `drafts_outward` alone, as before.
    raised(&mut w, &reads_and_drafts, channel_draft());
}

/// A thread that writes raises no outward draft for one that only reads,
/// though it may ask anything else for it: the thread an ask is for is the
/// one that sends it. Held for a project's Hive and for the thread that
/// started the reader, and for a helper of a thread that only reads.
#[test]
fn no_outward_draft_is_raised_for_a_thread_that_only_reads() {
    let mut w = World::new();
    let project = w.project("Supply");
    let hive = w.hive(&project);
    let role = |w: &mut World, name: &str, reads_only: bool| {
        w.role(name, |r| {
            r.scope = Scope::Project { project: project.clone() };
            r.reads_only = reads_only;
        })
    };
    let (reader, writer, lead_role) = (role(&mut w, "reader", true), role(&mut w, "writer", false), role(&mut w, "lead", false));
    let starts = |w: &mut World, by: &ThreadId, role: &RoleId, helps: bool| -> ThreadId {
        let mut create = new_thread(Some(&project), "Started");
        create.role = Some(role.clone());
        create.parent = helps.then(|| ThreadParent { thread: by.clone(), parent_as: ParentAs::Helper });
        made(&w.ok(World::agent(by), Command::ThreadCreate(create)))
    };
    let reads = w.thread_in(&project, &reader, "Reads");
    let parent = w.thread_in(&project, &writer, "Starts others");
    let (child_reads, child_writes) = (starts(&mut w, &parent, &reader, false), starts(&mut w, &parent, &writer, false));
    let lead = w.thread_in(&project, &lead_role, "Lead");
    let helper = starts(&mut w, &lead, &writer, true);
    let question = json!([{ "kind": "text", "question": "Which terms?" }]);
    let raises = |w: &mut World, by: &ThreadId, on: &ThreadId, parts: Value| w.send(World::agent(by), Command::AskRaise(raise_of(on, parts)));

    // The premise: each may name the thread, and one that writes takes it.
    for (by, on) in [(&hive, &helper), (&hive, &child_writes), (&parent, &child_writes)] {
        raises(&mut w, by, on, outward(json!([]))).expect("a thread that writes");
    }
    w.ok(w.member(), Command::RoleUpdate(serde_json::from_value(json!({ "role": lead_role, "reads_only": true })).unwrap()));
    let before = w.store.all::<Ask>().unwrap().len();
    for (by, on, role, says) in [
        (&hive, &reads, &reader, "`reader` only reads".to_owned()),
        (&parent, &child_reads, &reader, "`reader` only reads".to_owned()),
        (&hive, &lead, &lead_role, "`lead` only reads".to_owned()),
        (&hive, &helper, &writer, format!("{helper} helps one that only reads")),
    ] {
        let mixed = json!([question[0], outward(json!([]))[0]]);
        for parts in [outward(json!([])), invite(), mixed] {
            let (refused, why) = role_may_not(raises(&mut w, by, on, parts).unwrap_err());
            assert_eq!(refused.as_ref(), Some(role), "{why}");
            assert!(why.contains(&says), "{says}: {why}");
        }
    }
    assert_eq!(w.store.all::<Ask>().unwrap().len(), before, "a refused draft leaves no ask");
    raises(&mut w, &hive, &reads, question.clone()).expect("anything else is asked for it");
    raises(&mut w, &parent, &child_reads, question).expect("anything else is asked for it");
}

/// A Home thread's outward draft for a helper of its own in a sealed
/// project, whose work it does not see, is refused with neither the
/// helper's role nor why it only reads: its own role does, or it helps one
/// that does, in the same words. The helper itself is told its role.
#[test]
fn an_outward_draft_for_a_sealed_reader_never_names_its_role() {
    let mut w = World::new();
    let sealed = w.project("Vault project");
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: sealed.clone(), compartment: Some(vault) }));
    let role = |w: &mut World, name: &str, reads_only: bool| {
        w.role(name, |r| {
            r.scope = Scope::Project { project: sealed.clone() };
            r.reads_only = reads_only;
        })
    };
    let (reader, writer) = (role(&mut w, "merger diligence reader", true), role(&mut w, "merger scribe", false));
    let home = w.thread(None, "Errands");
    let helps = |w: &mut World, of: &ThreadId, role: &RoleId| -> ThreadId {
        let mut create = new_thread(Some(&sealed), "Look up the terms");
        create.role = Some(role.clone());
        create.parent = Some(ThreadParent { thread: of.clone(), parent_as: ParentAs::Helper });
        create.origin = Some(ThreadOrigin::Thread { thread: of.clone() });
        // The hub starts it: a member names no role, and Home sees none of the sealed project's.
        made(&w.hub(Command::ThreadCreate(create)).expect("the hub starts a helper in a role"))
    };
    let reads = helps(&mut w, &home, &reader);
    let below = helps(&mut w, &reads, &writer);
    let writes = helps(&mut w, &home, &writer);
    let before = w.store.all::<Ask>().unwrap().len();
    for (on, role) in [(&reads, &reader), (&below, &writer)] {
        for parts in [outward(json!([])), invite()] {
            let refused = w.refused(World::agent(&home), Command::AskRaise(raise_of(on, parts.clone())));
            let said = format!("{refused} | {refused:?}");
            for kept in ["merger", reader.as_str(), writer.as_str(), sealed.as_str(), reads.as_str(), below.as_str()] {
                assert!(!said.contains(kept), "it tells `{kept}`: {said}");
            }
            let (named, why) = role_may_not(refused);
            assert_eq!((named, why.as_str()), (None, "the thread this ask is for only reads, so it raises and sends no outward draft"));

            let (named, why) = role_may_not(w.refused(World::agent(on), Command::AskRaise(raise_of(on, parts))));
            assert_eq!(named.as_ref(), Some(role), "its own refusal names its role: {why}");
        }
    }
    assert_eq!(w.store.all::<Ask>().unwrap().len(), before, "a refused draft leaves no ask");
    w.ok(World::agent(&home), Command::AskRaise(raise_of(&writes, outward(json!([])))));
    w.ok(World::agent(&home), Command::AskRaise(raise_of(&reads, json!([{ "kind": "text", "question": "Which terms?" }]))));
}

/// The owner's assistant thread never says yes to an outward draft for him,
/// whoever raised it: itself, its helper, or a project's thread (one it may
/// have started). Nothing is recorded to send, and the draft waits for his
/// own yes. It may decline one or answer in words, as it may a lease.
#[test]
fn the_owners_assistant_never_approves_an_outward_draft() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let project = w.project("Supply");
    let worker = w.thread(Some(&project), "Answer the supplier");
    for (who, thread) in [("its own", &assistant), ("its helper's", &helper), ("a project thread's", &worker)] {
        for parts in [outward(json!([])), invite()] {
            let ask = raised(&mut w, thread, parts.clone());
            let refused = w.refused(World::agent(&assistant), answer(&ask, AnswerValue::Yes));
            assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("approved by the member alone, in Inbox")), "{who}: {refused:?}");
            // Nor among several answers at once: it is left as it was.
            let many = json!({ "answers": [{ "ask": ask, "part": "p1", "value": { "kind": "yes" } }], "through": "web" });
            let _ = w.send(World::agent(&assistant), Command::AskAnswerMany(serde_json::from_value(many).unwrap()));
            let row = w.ask(&ask);
            assert!(row.state == AskState::Open && row.parts[0].answer.is_none(), "{who}: waits for the member");
            assert!(outward_actions(&w).is_empty(), "{who}: nothing to send");

            w.ok(World::agent(&assistant), answer(&ask, AnswerValue::No));
            let given = w.ask(&ask).parts[0].answer.clone().unwrap();
            assert_eq!((given.value, given.through.as_str()), (AnswerValue::No, "assistant"), "{who}: declined for him");
            let worded = raised(&mut w, thread, parts);
            w.ok(World::agent(&assistant), answer(&worded, AnswerValue::Text { text: "Say Monday instead".into() }));
            assert!(outward_actions(&w).is_empty(), "{who}: words send nothing");
        }
    }
    // The member's own yes to one it raised is what records it.
    let ask = raised(&mut w, &assistant, outward(json!([])));
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    assert_eq!(outward_actions(&w).len(), 1);
}

/// Told of its helper's outward draft, the owner's assistant is told it is
/// the owner's own to approve, never invited to answer it, also where the
/// ask holds something else too.
#[test]
fn the_owners_assistant_is_told_an_outward_draft_is_not_its_to_answer() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let question = json!({ "kind": "text", "question": "Which terms?" });
    for parts in [outward(json!([])), invite(), json!([question, outward(json!([]))[0]])] {
        let ask = raised(&mut w, &helper, parts);
        let told = told_text(&w, &assistant);
        assert!(told.contains(ask.as_str()), "{told}");
        assert!(told.contains("It is the owner's own to approve") && told.contains("it is not yours to answer"), "{told}");
        assert!(!told.contains("`ask_answer`"), "{told}");
    }
    // A question alone is still its to answer.
    raised(&mut w, &helper, json!([question]));
    assert!(told_text(&w, &assistant).contains("`ask_answer`"));
}

/// The owner's assistant thread never says yes to a pre-flight for him,
/// whoever raised it: itself, its helper, or a project's thread; alone or
/// beside something it may answer, by one answer or several at once, and
/// whatever it says it came through. No outward action is recorded, and the
/// pre-flight waits for his own yes. It may decline one or answer in words.
#[test]
fn the_owners_assistant_never_approves_a_preflight() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let project = w.project("Books");
    let worker = w.thread(Some(&project), "Close the books");
    let refuses = |w: &mut World, command: Command, who: &str| {
        let refused = w.refused(World::agent(&assistant), command);
        assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("a pre-flight approval is approved by the member alone, in Inbox")), "{who}: {refused:?}");
    };
    let many = |answers: Value, through: &str| Command::AskAnswerMany(serde_json::from_value(json!({ "answers": answers, "through": through })).unwrap());
    let yes = json!({ "kind": "yes" });
    for (who, thread) in [("its own", &assistant), ("its helper's", &helper), ("a project thread's", &worker)] {
        for kind in [None, Some("payment"), Some("ledger_entry"), Some("deploy")] {
            let ask = raised(&mut w, thread, preflight(kind));
            for through in ["web", "push", "assistant", "vault_unlock", ""] {
                let Command::AskAnswer(mut one) = answer(&ask, AnswerValue::Yes) else { unreachable!() };
                one.through = through.into();
                refuses(&mut w, Command::AskAnswer(one), &format!("{who}, through `{through}`"));
            }
            // A pre-flight is outside work, so an answer to several leaves
            // it as it is.
            w.ok(World::agent(&assistant), many(json!([{ "ask": ask, "part": "p1", "value": yes }]), "web"));
            // A standing yes is none it takes, whoever gives it.
            for actor in [World::agent(&assistant), w.member()] {
                let refused = w.refused(actor, answer(&ask, AnswerValue::Always { limits: Limits::default() }));
                assert!(matches!(refused, Rejected::Invalid { .. }), "{who}: {refused:?}");
            }
            let row = w.ask(&ask);
            assert!(row.state == AskState::Open && row.parts[0].answer.is_none(), "{who}: waits for the member");

            w.ok(World::agent(&assistant), answer(&ask, AnswerValue::No));
            let given = w.ask(&ask).parts[0].answer.clone().unwrap();
            assert_eq!((given.value, given.through.as_str()), (AnswerValue::No, "assistant"), "{who}: declined for him");
            let worded = raised(&mut w, thread, preflight(kind));
            w.ok(World::agent(&assistant), answer(&worded, AnswerValue::Text { text: "Post it on Monday instead".into() }));
            assert!(outward_actions(&w).is_empty(), "{who}: nothing recorded to go ahead");
        }

        // Beside a question: that is still its to answer, the pre-flight not.
        let mixed = raised(&mut w, thread, json!([{ "kind": "text", "question": "Which month?" }, preflight(Some("payment"))[0]]));
        w.ok(World::agent(&assistant), many(json!([{ "ask": mixed, "part": "p1", "value": { "kind": "text", "text": "December" } }, { "ask": mixed, "part": "p2", "value": yes }]), "web"));
        assert!(w.ask(&mixed).parts.iter().all(|part| part.answer.is_none()), "{who}: neither is taken from several at once");
        w.ok(World::agent(&assistant), answer(&mixed, AnswerValue::Text { text: "December".into() }));
        refuses(&mut w, on_p2(answer(&mixed, AnswerValue::Yes)), who);
        let row = w.ask(&mixed);
        assert!(row.state == AskState::Open && row.parts[1].answer.is_none() && outward_actions(&w).is_empty(), "{who}: waits for the member");
    }
    // The member's own yes to one it raised goes ahead, and is recorded.
    let ask = raised(&mut w, &assistant, preflight(Some("payment")));
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let row = w.ask(&ask);
    let PartSpec::PreflightApproval { outward_action_id: Some(action), .. } = &row.parts[0].spec else { panic!("no outward action: {:?}", row.parts[0].spec) };
    assert_eq!(outward_actions(&w).iter().map(|a| &a.id).collect::<Vec<_>>(), [action]);
    let given = row.parts[0].answer.as_ref().unwrap();
    assert_eq!(pill_record::ask_answer_members_own(given), Some(&w.owner));
}

/// Every kind of part that acts only on the member's own yes
/// (`PartSpec::members_own_acting`), one added later too, refuses the
/// owner's assistant's yes, whoever raised it, by one answer or several at
/// once, and is never swept by "Take all"; it waits for his own. The other
/// kinds that act take the assistant's yes, so the refusal is the part's.
#[test]
fn the_owners_assistant_never_says_yes_to_any_part_that_is_the_members_own() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let worker = drafter(&mut w, "Errands");
    let (mut own, mut others) = (0, 0);
    for kind in PartKind::ALL {
        let spec = serde_json::from_value::<NewPart>(kind.example()).unwrap().spec;
        let name = kind.as_str();
        if spec.members_own_acting() {
            own += 1;
            for (who, thread) in [("its own", &assistant), ("its helper's", &helper), ("a project thread's", &worker)] {
                let ask = raised(&mut w, thread, json!([kind.example()]));
                assert!(w.ask(&ask).outside_or_deleting(), "`{name}`, {who}: never taken by Take all");
                let refused = w.refused(World::agent(&assistant), answer(&ask, AnswerValue::Yes));
                assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("approved by the member alone, in Inbox")), "`{name}`, {who}: {refused:?}");
                // Among several it is refused or left as it was.
                let _ = w.send(World::agent(&assistant), answer_parts(&ask, &[("p1", AnswerValue::Yes)]));
                let row = w.ask(&ask);
                assert!(row.state == AskState::Open && row.parts[0].answer.is_none(), "`{name}`, {who}: waits for the member");
            }
        } else if spec.acts() {
            others += 1;
            // Addressed to him: an approval alone would be its Hive's.
            let mut raise = raise_of(&worker, json!([kind.example()]));
            raise.to = Some(w.owner.clone());
            let ask = made(&w.ok(World::agent(&worker), Command::AskRaise(raise)));
            w.ok(World::agent(&assistant), answer(&ask, AnswerValue::Yes));
            assert_eq!(w.ask(&ask).parts[0].answer.as_ref().unwrap().through, "assistant", "`{name}`: said for him");
        }
    }
    assert!(own > 0 && others > 0, "both sides were tried: {own}, {others}");
    assert!(outward_actions(&w).is_empty(), "nothing recorded to go out");
}

/// Told of its helper's pre-flight or secret's lease, the owner's assistant
/// is told it is the owner's own to approve, never invited to answer it,
/// also where the ask holds something else too.
#[test]
fn the_owners_assistant_is_told_a_preflight_or_a_lease_is_not_its_to_answer() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let question = json!({ "kind": "text", "question": "Which month?" });
    for parts in [preflight(None), preflight(Some("payment")), json!([question, preflight(None)[0]]), lease_parts(), json!([question, lease_parts()[0]])] {
        let ask = raised(&mut w, &helper, parts);
        let told = told_text(&w, &assistant);
        assert!(told.contains(ask.as_str()), "{told}");
        assert!(told.contains("It is the owner's own to approve") && told.contains("it is not yours to answer"), "{told}");
        assert!(!told.contains("`ask_answer`"), "{told}");
    }
}

/// A contact's conversation raises no outward draft, nor does a helper of
/// it, though a thread with no role now may.
#[test]
fn a_contacts_conversation_still_raises_no_outward_draft() {
    let mut w = World::new();
    imessage(&mut w);
    let (_, dana) = contact(&mut w, "Dana", "+1 555 0123", 2);
    let helper = helper_of(&mut w, &dana, "Look up hours");
    // The conversation itself is held first to what a contact's assistant
    // may do at all; its helper here meets the ask's own check.
    for (thread, says) in [(&dana, "only talks with them on their line"), (&helper, "contact's conversation")] {
        for parts in [outward(json!([])), invite()] {
            let refused = w.refused(World::agent(thread), Command::AskRaise(raise_of(thread, parts.clone())));
            assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains(says)), "{refused:?}");
            // Nor does the hub raise one for it.
            let refused = w.hub(Command::AskRaise(raise_of(thread, parts))).unwrap_err();
            assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("contact's conversation")), "{refused:?}");
        }
    }
    assert!(w.store.needs(&w.owner).unwrap().is_empty());
}

/// What the record stamps (an outward action's id) and what the hub keeps
/// of a lease are never named by a thread or a member, raising or updating.
#[test]
fn hub_only_fields_are_refused_from_threads_and_members() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Send");
    let mut stamped = outward(json!([]));
    stamped[0]["outward_action_id"] = json!("oac_01ARZ3NDEKTSV4RRFFQ69G5FAV");
    let mut forged = preflight(Some("payment"));
    forged[0]["outward_action_id"] = json!("oac_01ARZ3NDEKTSV4RRFFQ69G5FAV");
    let mut parts = vec![stamped, forged];
    for (field, value) in [("vault_state", json!("unlocked")), ("vault_unlocked_until", json!(9_999_999_999_999_i64)), ("lease_id", json!("slse_01ARZ3NDEKTSV4RRFFQ69G5FAV")), ("lease_expires_at", json!(1)), ("lease_status", json!("active"))] {
        let mut part = lease_parts();
        part[0][field] = value;
        parts.push(part);
    }
    for part in parts {
        let refused = w.refused(World::agent(&thread), Command::AskRaise(raise_of(&thread, part.clone())));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
        let refused = w.refused(w.member(), Command::AskRaise(raise_of(&thread, part)));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    // A lease raised plainly starts locked, nothing lent.
    let ask = raised(&mut w, &thread, lease_parts());
    let PartSpec::SecretLease { vault_state, lease_status, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
    assert_eq!((*vault_state, *lease_status), (Some(VaultLockState::Locked), Some(SecretLeaseStatus::Pending)));
    // Nor is one written or rewritten by `ask.update`.
    let other = raised(&mut w, &thread, json!([{ "kind": "text", "question": "Anything else?" }]));
    let update: AskUpdate = serde_json::from_value(json!({ "ask": other, "add_parts": outward(json!([])), "reason": "one more" })).unwrap();
    assert!(w.send(World::agent(&thread), Command::AskUpdate(update)).is_err());
}

/// An outward draft is edited in Inbox by the member: each field held to
/// its checks, attachments taken out by place (in bounds, deduplicated,
/// never added), `expect_rev` respected, `edited_by_member` set.
#[test]
fn an_outward_draft_is_edited_in_inbox_within_bounds() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Send");
    let ask = raised(&mut w, &thread, outward(attachments()));
    // Never the asking thread's.
    assert!(w.send(World::agent(&thread), edit(&ask, json!({ "kind": "outward_draft", "subject": "Mine" }))).is_err());
    // Out of bounds, empty, too many, a line break in a subject.
    for bad in [
        json!({ "kind": "outward_draft", "remove_attachments": [3] }),
        json!({ "kind": "outward_draft", "to": [] }),
        json!({ "kind": "outward_draft", "to": vec!["a@b.example"; 33] }),
        json!({ "kind": "outward_draft", "subject": "two\nlines" }),
        json!({ "kind": "outward_draft", "body": "" }),
        json!({ "kind": "outward_draft" }),
    ] {
        let refused = w.refused(w.member(), edit(&ask, bad.clone()));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{bad}: {refused:?}");
    }
    assert!(!w.ask(&ask).parts[0].edited_by_member);
    let done = w.ok(w.member(), edit(&ask, json!({ "kind": "outward_draft", "to": [" sam@supplier.example "], "cc": ["ops@pill.example"], "subject": "Terms accepted", "body": "Hi Sam,\n\nAccepted.", "remove_attachments": [2, 0, 2] })));
    assert!(done.events.iter().any(|e| e.kind == EventKind::AskEdited && e.detail["patch"] == "outward_draft" && e.detail["attachments_removed"] == 2));
    let row = w.ask(&ask);
    assert!(row.parts[0].edited_by_member);
    let PartSpec::OutwardDraft { to, cc, subject, body, attachments, .. } = &row.parts[0].spec else { panic!() };
    assert_eq!((to.as_slice(), cc.as_slice(), subject.as_str(), body.as_str()), (&["sam@supplier.example".to_owned()][..], &["ops@pill.example".to_owned()][..], "Terms accepted", "Hi Sam,\n\nAccepted."));
    assert_eq!(attachments.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["quote.xlsx"]);
    // The same again changes nothing.
    assert!(matches!(w.ok(w.member(), edit(&ask, json!({ "kind": "outward_draft", "subject": "Terms accepted" }))).output, Output::Skipped { .. }));
    // A patch of another kind never edits it, nor this one another kind.
    assert!(w.send(w.member(), edit(&ask, json!({ "kind": "change", "after": "x" }))).is_err());
    let text = raised(&mut w, &thread, json!([{ "kind": "text", "question": "Anything else?" }]));
    assert!(w.send(w.member(), edit(&text, json!({ "kind": "outward_draft", "subject": "x" }))).is_err());
}

/// The member's yes records the outward action in the same step (stamped
/// on the part, of the ask's thread), and the asker is told the final
/// edited payload with its id. Words or a no record nothing; the yes is
/// never taken back.
#[test]
fn a_yes_to_an_outward_draft_records_its_action_atomically() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Send");
    let declined = raised(&mut w, &thread, outward(json!([])));
    w.ok(w.member(), answer(&declined, AnswerValue::No));
    let worded = raised(&mut w, &thread, outward(json!([])));
    w.ok(w.member(), answer(&worded, AnswerValue::Text { text: "Say Monday instead".into() }));
    assert!(outward_actions(&w).is_empty(), "nothing recorded on a no or words");

    let ask = raised(&mut w, &thread, outward(attachments()));
    w.ok(w.member(), edit(&ask, json!({ "kind": "outward_draft", "subject": "Terms accepted", "remove_attachments": [1] })));
    let applied = w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    assert!(applied.events.iter().any(|e| e.kind == EventKind::OutwardActionRecorded));
    assert!(applied.events.iter().any(|e| e.kind == EventKind::AskAnswered));
    let actions = outward_actions(&w);
    assert_eq!(actions.len(), 1);
    let action = &actions[0];
    assert_eq!((action.kind.as_str(), action.counterparty.as_str(), action.summary.as_str(), action.status), ("email", "alex@supplier.example", "Terms accepted", OutwardActionStatus::Open));
    assert_eq!(action.thread.as_ref(), Some(&thread));
    assert!(action.references.contains(&ask.to_string()) && action.references.contains(&"gmail".to_owned()));
    let row = w.ask(&ask);
    let PartSpec::OutwardDraft { outward_action_id, .. } = &row.parts[0].spec else { panic!() };
    assert_eq!(outward_action_id.as_ref(), Some(&action.id));
    // Told the final payload, as edited, with the action's id.
    let told = told_text(&w, &thread);
    assert!(told.contains("as the member edited it") && told.contains("Terms accepted") && told.contains(action.id.as_str()) && told.contains("We accept the revised terms"), "{told}");
    assert!(told.contains("terms.pdf") && !told.contains("quote.xlsx"), "{told}");
    let refused = w.refused(w.member(), Command::AskTakeBack(serde_json::from_value(json!({ "ask": ask, "part": "p1" })).unwrap()));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
}

fn outward_record(change: Value) -> Command {
    Command::OutwardRecord(serde_json::from_value(change).unwrap())
}

/// Whether an approved draft went is the hub's to say, and the member's:
/// no thread settles its action nor rewords it, while its references and
/// item stay a thread's to change. A pre-flight's action, a channel
/// message's (Pill never sends one), and one a thread recorded itself, are
/// that thread's to settle.
#[test]
fn a_drafts_action_is_never_settled_by_a_thread() {
    let mut w = World::new();
    let project = w.project("Supply");
    let role = w.role("supply-drafter", |r| {
        r.scope = Scope::Project { project: project.clone() };
        r.drafts_outward = true;
    });
    let (thread, beside) = (w.thread_in(&project, &role, "Send"), w.thread_in(&project, &role, "Beside"));
    let ask = raised(&mut w, &thread, outward(json!([])));
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let id = outward_actions(&w)[0].id.clone();
    let of = |w: &World| w.store.find::<OutwardAction>(id.as_str()).unwrap().unwrap();
    // Its references first: they are a thread's to change, so they never
    // decide whose it is.
    w.ok(World::agent(&thread), outward_record(json!({ "id": id, "references": ["ticket: 42"] })));
    let before = of(&w);
    for by in [&thread, &beside] {
        for change in [json!({ "status": "resolved" }), json!({ "status": "cancelled" }), json!({ "summary": "Sent" }), json!({ "status": "resolved", "references": ["id: 1"] })] {
            let mut change = change;
            change["id"] = json!(id);
            let refused = w.refused(World::agent(by), outward_record(change.clone()));
            assert!(matches!(refused, Rejected::NotAllowed { .. }), "{change}: {refused:?}");
        }
    }
    assert_eq!(of(&w), before, "a refused change writes nothing of it");
    // What it says already, said again, changes nothing.
    w.ok(World::agent(&thread), outward_record(json!({ "id": id, "status": "open", "summary": before.summary, "references": ["ticket: 43"] })));
    assert_eq!((of(&w).references, of(&w).status), (vec!["ticket: 43".to_owned()], OutwardActionStatus::Open));
    // The hub settles it; a thread never opens it again; the member may.
    w.hub(outward_record(json!({ "id": id, "status": "cancelled", "summary": "Not sent: quota" }))).unwrap();
    assert_eq!((of(&w).status, of(&w).summary.as_str()), (OutwardActionStatus::Cancelled, "Not sent: quota"));
    assert!(matches!(w.refused(World::agent(&thread), outward_record(json!({ "id": id, "status": "open" }))), Rejected::NotAllowed { .. }));
    w.ok(w.member(), outward_record(json!({ "id": id, "status": "resolved", "summary": "Sent by hand" })));
    assert_eq!(of(&w).status, OutwardActionStatus::Resolved);

    // The hub's word that it sends none itself: then the thread that did says.
    w.ok(World::agent(&thread), outward_record(json!({ "id": id, "status": "cancelled", "summary": "Not sent: quota", "thread_settles_draft": true })));
    assert_eq!((of(&w).status, of(&w).summary.as_str()), (OutwardActionStatus::Cancelled, "Not sent: quota"));

    // An invite's is held as an email's is, whatever kind it is said to be.
    let mut part = outward(json!([]));
    part[0]["channel"] = json!("calendar_invite");
    let invite = raised(&mut w, &thread, part);
    w.ok(w.member(), answer(&invite, AnswerValue::Yes));
    let PartSpec::OutwardDraft { outward_action_id: Some(held), .. } = w.ask(&invite).parts[0].spec.clone() else { panic!() };
    w.ok(World::agent(&thread), outward_record(json!({ "id": held, "kind": "message" })));
    assert!(matches!(w.refused(World::agent(&thread), outward_record(json!({ "id": held, "status": "resolved" }))), Rejected::NotAllowed { .. }));

    // A channel message's, a pre-flight's, and its own.
    let mut part = outward(json!([]));
    part[0]["channel"] = json!("message");
    let message = raised(&mut w, &thread, part);
    w.ok(w.member(), answer(&message, AnswerValue::Yes));
    let gone_ahead = raised(&mut w, &thread, preflight(Some("ledger_entry")));
    w.ok(w.member(), answer(&gone_ahead, AnswerValue::Yes));
    w.ok(World::agent(&thread), outward_record(json!({ "kind": "ticket", "counterparty": "Supplier", "summary": "Asked for a quote" })));
    let others: Vec<_> = outward_actions(&w).into_iter().filter(|a| a.id != id && a.id != held).map(|a| a.id).collect();
    assert_eq!(others.len(), 3);
    for other in others {
        w.ok(World::agent(&thread), outward_record(json!({ "id": other, "status": "resolved", "summary": "Done" })));
    }
}

/// A pre-flight records an outward action on its yes only when it names
/// an `outward_kind`; its facts are bounded and its totals name a currency.
#[test]
fn a_preflight_records_an_action_only_when_it_names_its_kind() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Books");
    let plain = raised(&mut w, &thread, preflight(None));
    w.ok(w.member(), answer(&plain, AnswerValue::Yes));
    assert!(outward_actions(&w).is_empty());
    let logged = raised(&mut w, &thread, preflight(Some("ledger_entry")));
    w.ok(w.member(), answer(&logged, AnswerValue::Yes));
    let actions = outward_actions(&w);
    assert_eq!(actions.len(), 1);
    assert_eq!((actions[0].kind.as_str(), actions[0].counterparty.as_str(), actions[0].summary.as_str()), ("ledger_entry", "Xero: Pill Technologies", "Post the journal entry"));
    let PartSpec::PreflightApproval { outward_action_id, .. } = &w.ask(&logged).parts[0].spec else { panic!() };
    assert_eq!(outward_action_id.as_ref(), Some(&actions[0].id));
    for (field, value) in [
        ("totals", json!({ "currency": "" })),
        ("facts", json!(vec![json!({ "label": "a", "value": "b" }); 17])),
        ("line_items", json!([{ "description": "x", "quantity": -1.0 }])),
        ("approve_label", json!("x".repeat(41))),
        ("outward_kind", json!("Two Words")),
        ("target", json!("")),
    ] {
        let mut part = preflight(None);
        part[0][field] = value;
        let refused = w.refused(World::agent(&thread), Command::AskRaise(raise_of(&thread, part)));
        assert!(matches!(refused, Rejected::AskRefused { .. }), "{field}: {refused:?}");
    }
}

/// A lease's yes is refused while its vault is locked, unlocking, in
/// error, or its unlock ran out; unlocked, the yes stamps a `slse_` lease
/// with its expiry, active; a no denies it. Only the hub moves the vault
/// and lease; a lease once ended never comes back. No value anywhere.
#[test]
fn a_lease_is_lent_only_from_an_unlocked_vault() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Deploy");
    let ask = raised(&mut w, &thread, lease_parts());
    let refused = w.refused(w.member(), answer(&ask, AnswerValue::Yes));
    assert!(matches!(refused, Rejected::Conflict { .. }), "locked: {refused:?}");
    for state in [VaultLockState::Unlocking, VaultLockState::Error] {
        w.hub(lease_status(&ask, Some(state), None, None, None)).unwrap();
        assert!(matches!(w.refused(w.member(), answer(&ask, AnswerValue::Yes)), Rejected::Conflict { .. }), "{state:?}");
    }
    // Only the hub, and an unlock says until when, later than now.
    assert!(w.send(World::agent(&thread), lease_status(&ask, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).is_err());
    assert!(w.send(w.member(), lease_status(&ask, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).is_err());
    assert!(w.hub(lease_status(&ask, Some(VaultLockState::Unlocked), Some(w.now), None, None)).is_err());
    assert!(w.hub(lease_status(&ask, Some(VaultLockState::Unlocked), None, Some(SecretLeaseStatus::Active), None)).is_err());
    let unlocked = w.hub(lease_status(&ask, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).unwrap();
    assert!(unlocked.events.iter().any(|e| e.kind == EventKind::AskSecretLeaseStatus));
    // The unlock ran out.
    w.pass(60_000);
    assert!(matches!(w.refused(w.member(), answer(&ask, AnswerValue::Yes)), Rejected::Conflict { .. }), "expired unlock");
    w.hub(lease_status(&ask, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).unwrap();
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let row = w.ask(&ask);
    let PartSpec::SecretLease { lease_id, lease_expires_at, lease_status: status, .. } = &row.parts[0].spec else { panic!() };
    let lease = lease_id.clone().expect("a lease");
    assert!(lease_id_ok(&lease), "{lease}");
    assert_eq!((*lease_expires_at, *status), (Some(w.now + 900_000), Some(SecretLeaseStatus::Active)));
    let told = told_text(&w, &thread);
    assert!(told.contains(&lease) && told.contains("api.cloudflare.com") && told.contains("CLOUDFLARE_API_TOKEN"), "{told}");
    // Another lease's id is refused; used, then nothing brings it back.
    assert!(w.hub(lease_status(&ask, None, None, Some(SecretLeaseStatus::Used), Some("slse_01ARZ3NDEKTSV4RRFFQ69G5FA9".into()))).is_err());
    w.hub(lease_status(&ask, None, None, Some(SecretLeaseStatus::Used), Some(lease.clone()))).unwrap();
    assert!(w.hub(lease_status(&ask, None, None, Some(SecretLeaseStatus::Active), Some(lease.clone()))).is_err());
    assert!(matches!(w.hub(lease_status(&ask, None, None, Some(SecretLeaseStatus::Used), Some(lease))).unwrap().output, Output::Skipped { .. }));

    let denied = raised(&mut w, &thread, lease_parts());
    w.ok(w.member(), answer(&denied, AnswerValue::No));
    let PartSpec::SecretLease { lease_id, lease_status: status, .. } = &w.ask(&denied).parts[0].spec else { panic!() };
    assert_eq!((lease_id.as_deref(), *status), (None, Some(SecretLeaseStatus::Denied)));
}

/// A hosted MCP server's confirmation with a short form, as the hub raises
/// it on `thread` (`pill_hub::remote_mcp_elicit::raise_of`): its approval,
/// then a required field and an optional one, asked once it is approved.
fn elicitation(w: &mut World, thread: &ThreadId) -> AskId {
    let shown = json!({ "equals": { "part": ask::REMOTE_MCP_ELICIT_PART, "value": "yes" } });
    let mut raise = raise_of(
        thread,
        json!([
            approval_named_alike(),
            { "id": "f1", "kind": "text", "question": "Copies", "when": shown },
            { "id": "f2", "kind": "text", "question": "A note to add", "required": false, "when": shown }
        ]),
    );
    raise.to = Some(w.owner.clone());
    raise.together = true;
    made(&w.hub(Command::AskRaise(raise)).unwrap())
}

/// An approval under an elicitation's part id, whoever raises it.
fn approval_named_alike() -> Value {
    json!({
        "id": ask::REMOTE_MCP_ELICIT_PART, "kind": "approve", "action": "Send this email to lee@example.com?", "does": "Send this email to lee@example.com?",
        "where": "Google Workspace \u{00b7} Gmail", "undo": "Not from Pill once approved: answer No to stop it"
    })
}

fn answer_part(ask: &AskId, part: &str, value: &AnswerValue, through: &str) -> Command {
    Command::AskAnswer(serde_json::from_value(json!({ "ask": ask, "part": part, "value": value, "through": through })).unwrap())
}

fn answer_parts(ask: &AskId, answers: &[(&str, AnswerValue)]) -> Command {
    let answers: Vec<Value> = answers.iter().map(|(part, value)| json!({ "ask": ask, "part": part, "value": value })).collect();
    Command::AskAnswerMany(serde_json::from_value(json!({ "answers": answers, "through": "web" })).unwrap())
}

fn words(text: &str) -> AnswerValue {
    AnswerValue::Text { text: text.into() }
}

fn always() -> AnswerValue {
    AnswerValue::Always { limits: Limits::default() }
}

/// The owner's assistant never answers a hosted MCP server's confirmation
/// for him, whose own call it may be: not a yes, a no nor a field's value,
/// by one answer or several at once, whatever it says it came through, and
/// not a field left once he approved. His own answers are taken together.
#[test]
fn the_owners_assistant_never_answers_a_hosted_servers_confirmation() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let project = w.project("Books");
    let worker = w.thread(Some(&project), "Close the books");
    let refuses = |w: &mut World, command: Command, who: &str| {
        let refused = w.refused(World::agent(&assistant), command);
        assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("what a hosted MCP server asks before it goes on is the member's own to answer")), "{who}: {refused:?}");
    };
    let approve = ask::REMOTE_MCP_ELICIT_PART;
    for (who, thread) in [("its own", &assistant), ("its helper's", &helper), ("a project thread's", &worker)] {
        let ask = elicitation(&mut w, thread);
        assert_eq!(w.ask(&ask).for_hive, None, "{who}: never raised to a Hive, the assistant's own helper's neither");
        for (part, value) in [(approve, AnswerValue::Yes), (approve, always()), (approve, AnswerValue::No), ("f1", words("2")), ("f2", words("Thanks"))] {
            for through in ["web", "push", "assistant", ""] {
                refuses(&mut w, answer_part(&ask, part, &value, through), &format!("{who}, `{part}` through `{through}`"));
            }
            refuses(&mut w, answer_parts(&ask, &[(part, value)]), &format!("{who}, `{part}` among several"));
        }
        refuses(&mut w, answer_parts(&ask, &[(approve, AnswerValue::Yes), ("f1", words("2"))]), who);
        let row = w.ask(&ask);
        assert!(row.state == AskState::Open && row.parts.iter().all(|part| part.answer.is_none()), "{who}: waits for the member");
        assert!(!row.outside_or_deleting(), "{who}: the member still answers it whole");

        // Approved by him, its fields are still his to fill in.
        w.ok(w.member(), answer_part(&ask, approve, &AnswerValue::Yes, "web"));
        for part in ["f1", "f2"] {
            refuses(&mut w, answer_part(&ask, part, &words("2"), "web"), &format!("{who}, `{part}` once approved"));
        }
        w.ok(w.member(), answer_part(&ask, "f1", &words("2"), "web"));
        assert_eq!(w.ask(&ask).state, AskState::Answered, "{who}");
        refuses(&mut w, answer_part(&ask, "f2", &words("Thanks"), "web"), &format!("{who}, an optional field late"));

        let whole = elicitation(&mut w, thread);
        w.ok(w.member(), answer_parts(&whole, &[(approve, AnswerValue::Yes), ("f1", words("2")), ("f2", words("Thanks"))]));
        let row = w.ask(&whole);
        assert_eq!(row.state, AskState::Answered, "{who}");
        for part in &row.parts {
            assert_eq!(pill_record::ask_answer_members_own(part.answer.as_ref().unwrap()), Some(&w.owner), "{who}: {}", part.id);
        }
    }
}

/// A yes to a hosted server's confirmation is for that one alone: `always`
/// is kept as a yes, so its fields are asked, and makes no standing
/// approval, given by itself or with the fields.
#[test]
fn an_always_to_a_hosted_servers_confirmation_is_one_yes() {
    let mut w = World::new();
    let thread = w.thread(None, "Write to Lee");
    let approve = ask::REMOTE_MCP_ELICIT_PART;
    let rules = w.store.all::<Rule>().unwrap().len();
    let alone = elicitation(&mut w, &thread);
    w.ok(w.member(), answer_part(&alone, approve, &always(), "web"));
    w.ok(w.member(), answer_part(&alone, "f1", &words("2"), "web"));
    let whole = elicitation(&mut w, &thread);
    w.ok(w.member(), answer_parts(&whole, &[(approve, always()), ("f1", words("2"))]));
    for ask in [&alone, &whole] {
        let row = w.ask(ask);
        assert_eq!((row.state, &row.parts[0].answer.as_ref().unwrap().value), (AskState::Answered, &AnswerValue::Yes));
    }
    assert_eq!(w.store.all::<Rule>().unwrap().len(), rules, "no standing approval");
}

/// An ask a thread raised is no elicitation, though it is the owner's and
/// names its approval alike: his assistant is invited to answer it and may,
/// and an `always` to it is weighed as one, never taken as a yes. Whichever
/// way the assistant answers, it is never read as the owner's own word.
#[test]
fn a_threads_own_ask_named_as_a_confirmation_is_none() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let approve = ask::REMOTE_MCP_ELICIT_PART;
    let owners = |w: &mut World| {
        let mut raise = raise_of(&helper, json!([approval_named_alike()]));
        raise.to = Some(w.owner.clone());
        made(&w.ok(World::agent(&helper), Command::AskRaise(raise)))
    };
    let alone = owners(&mut w);
    assert!(told_text(&w, &assistant).contains("`ask_answer`"), "{}", told_text(&w, &assistant));
    w.ok(World::agent(&assistant), answer_part(&alone, approve, &AnswerValue::Yes, "web"));
    let several = owners(&mut w);
    w.ok(World::agent(&assistant), answer_parts(&several, &[(approve, AnswerValue::Yes)]));
    for ask in [&alone, &several] {
        let given = w.ask(ask).parts[0].answer.clone().unwrap();
        assert_eq!((&given.value, given.through.as_str()), (&AnswerValue::Yes, "assistant"));
        assert_eq!(pill_record::ask_answer_members_own(&given), None);
    }

    let standing = owners(&mut w);
    let refused = w.refused(w.member(), answer_part(&standing, approve, &always(), "web"));
    assert!(refused.to_string().contains("`always` is for a gate, and this ask names none"), "{refused:?}");
    assert!(w.ask(&standing).parts[0].answer.is_none(), "not taken as a yes");

    // Raised to the assistant as its helper's Hive, it answers as that Hive,
    // through what it says: the thread kept beside it tells it from the owner.
    let to_hive = raised(&mut w, &helper, json!([approval_named_alike()]));
    assert_eq!(w.ask(&to_hive).for_hive.as_ref(), Some(&assistant));
    w.ok(World::agent(&assistant), answer_part(&to_hive, approve, &AnswerValue::Yes, "web"));
    let given = w.ask(&to_hive).parts[0].answer.clone().unwrap();
    assert_eq!((given.hive.as_ref(), given.through.as_str()), (Some(&assistant), "web"));
    assert_eq!(pill_record::ask_answer_members_own(&given), None);
}

/// Told of a hosted server's confirmation on its helper, the owner's
/// assistant is told it is the owner's own, never invited to answer it.
#[test]
fn the_owners_assistant_is_told_a_hosted_servers_confirmation_is_not_its_to_answer() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let ask = elicitation(&mut w, &helper);
    let told = told_text(&w, &assistant);
    assert!(told.contains(ask.as_str()), "{told}");
    assert!(told.contains("It is the owner's own to approve") && told.contains("it is not yours to answer"), "{told}");
    assert!(!told.contains("`ask_answer`"), "{told}");
}

/// What the asking thread was last told by the hub, whole.
fn told_text(w: &World, thread: &ThreadId) -> String {
    w.store
        .find::<Thread>(thread.as_str())
        .unwrap()
        .unwrap()
        .queued
        .iter()
        .rev()
        .find(|m| matches!(m.by, Actor::Hub))
        .map(|m| m.text.clone())
        .unwrap_or_default()
}

/// A thread whose role drafts outward: it may raise a channel draft too.
fn drafter(w: &mut World, title: &str) -> ThreadId {
    let project = w.project(&format!("{title} project"));
    let role = w.role(&format!("{title} drafter").to_lowercase().replace(' ', "-"), |r| {
        r.scope = Scope::Project { project: project.clone() };
        r.drafts_outward = true;
    });
    w.thread_in(&project, &role, title)
}

fn take_back(ask: &AskId, part: &str) -> Command {
    Command::AskTakeBack(AskTakeBack { ask: ask.clone(), part: part.into() })
}

/// An acted yes (an outward action recorded, a lease lent) is never
/// cleared by a branch it hangs on being taken back.
#[test]
fn an_acted_yes_is_never_cleared_by_its_branch() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Branches");
    for (kind, follow) in [("draft", outward(json!([]))), ("lease", lease_parts())] {
        let mut part = follow[0].clone();
        part["id"] = json!("p2");
        part["when"] = json!({ "equals": { "part": "p1", "value": "yes" } });
        let parts = json!([{ "id": "p1", "kind": "approve", "action": "Go ahead", "does": "Starts it", "where": "Here", "undo": "Stop it" }, part]);
        let ask = raised(&mut w, &thread, parts);
        w.ok(w.member(), answer(&ask, AnswerValue::Yes));
        if kind == "lease" {
            w.hub(Command::HubAskSecretLeaseStatus(AskSecretLeaseStatus { ask: ask.clone(), part: "p2".into(), vault_state: Some(VaultLockState::Unlocked), vault_unlocked_until: Some(w.now + 60_000), lease_id: None, lease_expires_at: None, lease_status: None, verified_via: Some("face_id".into()) })).unwrap();
        }
        let yes = Command::AskAnswer(AskAnswer { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), retention_sources: Vec::new(), ask: ask.clone(), part: "p2".into(), value: AnswerValue::Yes, note: String::new(), through: "web".into(), expect_rev: None });
        w.ok(w.member(), yes);
        assert!(w.ask(&ask).parts[1].acted_yes(), "{kind}");
        let refused = w.refused(w.member(), take_back(&ask, "p1"));
        assert!(matches!(refused, Rejected::Conflict { .. }), "{kind}: {refused:?}");
        assert!(w.ask(&ask).parts[1].answer.is_some(), "{kind}: kept");
    }
}

/// An approval (`p1`), then an optional part (`p2`) asked on its yes: with
/// `p1` answered either way the ask is answered, `p2` still unanswered.
fn then_optional(follow: &Value) -> Value {
    let mut part = follow[0].clone();
    part["id"] = json!("p2");
    part["required"] = json!(false);
    part["when"] = json!({ "equals": { "part": "p1", "value": "yes" } });
    json!([{ "id": "p1", "kind": "approve", "action": "Go ahead", "does": "Starts it", "where": "Here", "undo": "Stop it" }, part])
}

fn on_p2(command: Command) -> Command {
    match command {
        Command::AskAnswer(a) => Command::AskAnswer(AskAnswer { part: "p2".into(), ..a }),
        Command::AskEdit(e) => Command::AskEdit(AskEdit { part: "p2".into(), ..e }),
        other => other,
    }
}

/// An answered ask's draft is edited while it is asked and unanswered, and
/// its late yes records and tells it as edited; once answered it is not.
#[test]
fn an_answered_asks_waiting_draft_is_edited_and_sent_as_edited() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Late edit");
    let ask = raised(&mut w, &thread, then_optional(&outward(attachments())));
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let row = w.ask(&ask);
    assert!(row.state == AskState::Answered && row.part_is_active("p2") && row.parts[1].answer.is_none());
    let seen = row.own_revision();

    // The member's alone, and held to the same checks, as on an open ask.
    assert!(w.send(World::agent(&thread), on_p2(edit(&ask, json!({ "kind": "outward_draft", "subject": "Mine" })))).is_err());
    assert!(matches!(w.refused(w.member(), on_p2(edit(&ask, json!({ "kind": "outward_draft", "to": [] })))), Rejected::Invalid { .. }));
    let done = w.ok(w.member(), on_p2(edit(&ask, json!({ "kind": "outward_draft", "subject": "Terms accepted", "remove_attachments": [1] }))));
    assert!(done.events.iter().any(|e| e.kind == EventKind::AskEdited && e.detail["part"] == "p2"));
    let row = w.ask(&ask);
    assert!(row.state == AskState::Answered && row.parts[1].edited_by_member, "edited, its ask answered still");
    assert!(outward_actions(&w).is_empty(), "an edit sends nothing");

    // A yes or an edit against the draft before the edit is refused.
    let mut stale = on_p2(answer(&ask, AnswerValue::Yes));
    if let Command::AskAnswer(a) = &mut stale {
        a.expect_rev = Some(seen);
    }
    assert!(matches!(w.refused(w.member(), stale), Rejected::Conflict { .. }));
    let mut again = on_p2(edit(&ask, json!({ "kind": "outward_draft", "subject": "Again" })));
    if let Command::AskEdit(e) = &mut again {
        e.expect_rev = Some(seen);
    }
    assert!(matches!(w.refused(w.member(), again), Rejected::Conflict { .. }));

    w.ok(w.member(), on_p2(answer(&ask, AnswerValue::Yes)));
    let actions = outward_actions(&w);
    assert_eq!(actions.iter().map(|a| a.summary.as_str()).collect::<Vec<_>>(), ["Terms accepted"]);
    let told = told_text(&w, &thread);
    assert!(told.contains("as the member edited it") && told.contains("Terms accepted") && !told.contains("quote.xlsx"), "{told}");

    let refused = w.refused(w.member(), on_p2(edit(&ask, json!({ "kind": "outward_draft", "subject": "Too late" }))));
    assert!(matches!(refused, Rejected::Conflict { .. }), "answered: {refused:?}");
}

/// A draft its answered ask does not ask, or one of a withdrawn ask, is
/// never edited.
#[test]
fn a_draft_not_asked_or_withdrawn_is_never_edited() {
    let mut w = World::new();
    let thread = drafter(&mut w, "No late edit");
    let change = json!({ "kind": "outward_draft", "subject": "Changed" });
    let unasked = raised(&mut w, &thread, then_optional(&outward(json!([]))));
    w.ok(w.member(), answer(&unasked, AnswerValue::No));
    assert!(w.ask(&unasked).state == AskState::Answered && !w.ask(&unasked).part_is_active("p2"));
    let withdrawn = raised(&mut w, &thread, outward(json!([])));
    w.ok(World::agent(&thread), Command::AskWithdraw(serde_json::from_value(json!({ "ask": withdrawn, "note": "no longer needed" })).unwrap()));
    for (ask, command) in [(&unasked, on_p2(edit(&unasked, change.clone()))), (&withdrawn, edit(&withdrawn, change.clone()))] {
        let refused = w.refused(w.member(), command);
        assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
        assert!(w.ask(ask).parts.iter().all(|p| !p.edited_by_member));
    }
}

/// Only an outward draft is edited on an answered ask: a plain draft or a
/// proposal still waiting there is refused, as answered, and stays as it is.
#[test]
fn an_answered_asks_waiting_message_or_proposal_is_never_edited() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Late words");
    for (follow, patch) in [
        (json!([{ "kind": "draft", "recipient": "Dana Reyes", "text": "See you at ten." }]), json!({ "kind": "draft", "messages": ["See you at noon."] })),
        (json!([{ "kind": "change", "of": { "kind": "rule" }, "after": "Book venues a month ahead." }]), json!({ "kind": "change", "after": "Book venues a week ahead." })),
    ] {
        // The member's to answer, not Hive's.
        let mut raise = raise_of(&thread, then_optional(&follow));
        raise.to = Some(w.owner.clone());
        let ask = made(&w.ok(World::agent(&thread), Command::AskRaise(raise)));
        w.ok(w.member(), answer(&ask, AnswerValue::Yes));
        let before = w.ask(&ask);
        assert!(before.state == AskState::Answered && before.part_is_active("p2") && before.parts[1].answer.is_none());
        let refused = w.refused(w.member(), on_p2(edit(&ask, patch.clone())));
        let Rejected::Conflict { reason } = &refused else { panic!("{patch}: {refused:?}") };
        assert!(reason.contains("answered or withdrawn"), "{patch}: {reason}");
        assert_eq!(w.ask(&ask), before, "{patch}");
    }
}

/// On an answered ask, an outward draft's patch fits an outward draft
/// alone, no other kind's patch fits one, and an ask addressed to one
/// member is never another's to edit.
#[test]
fn an_answered_asks_draft_takes_only_its_own_patch_from_its_own_member() {
    let (db, mut w) = on_disk("late-patch");
    let thread = drafter(&mut w, "Late patch");
    let outwards = json!({ "kind": "outward_draft", "subject": "Changed" });
    let other = raised(&mut w, &thread, then_optional(&preflight(None)));
    let mut raise = raise_of(&thread, then_optional(&outward(json!([]))));
    raise.to = Some(w.owner.clone());
    let draft = made(&w.ok(World::agent(&thread), Command::AskRaise(raise)));
    for ask in [&other, &draft] {
        w.ok(w.member(), answer(ask, AnswerValue::Yes));
        assert!(w.ask(ask).state == AskState::Answered && w.ask(ask).part_is_active("p2"));
    }
    let before = (w.ask(&other), w.ask(&draft));

    let refused = w.refused(w.member(), on_p2(edit(&other, outwards.clone())));
    let Rejected::Invalid { reason } = &refused else { panic!("{refused:?}") };
    assert!(reason.contains("only an outward draft"), "{reason}");
    for patch in [json!({ "kind": "draft", "messages": ["Changed"] }), json!({ "kind": "change", "after": "Changed" })] {
        let refused = w.refused(w.member(), on_p2(edit(&draft, patch.clone())));
        assert!(matches!(refused, Rejected::Conflict { .. }), "{patch}: {refused:?}");
    }
    let sam = another_member(&w, &db, "Sam");
    let refused = w.refused(Actor::Member { member: sam }, on_p2(edit(&draft, outwards.clone())));
    let Rejected::NotAllowed { reason } = &refused else { panic!("{refused:?}") };
    assert!(reason.contains("another member"), "{reason}");
    assert_eq!((w.ask(&other), w.ask(&draft)), before, "nothing changed");

    w.ok(w.member(), on_p2(edit(&draft, outwards)));
    assert!(w.ask(&draft).parts[1].edited_by_member, "its own member's");
}

/// The member's own edit moves the draft on: an answer or edit made
/// against the draft before it is refused, as against an asker's rewrite.
#[test]
fn an_answer_against_the_draft_before_an_edit_is_refused() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Edits");
    let ask = raised(&mut w, &thread, outward(json!([])));
    let seen = w.ask(&ask).own_revision();
    w.ok(w.member(), edit(&ask, json!({ "kind": "outward_draft", "subject": "Changed" })));
    let row = w.ask(&ask);
    assert!(row.parts[0].edited_rev.is_some() && row.parts[0].updated_rev == Revision::ZERO, "the asker's rewrite stays its own");
    let stale = Command::AskAnswer(AskAnswer { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), retention_sources: Vec::new(), ask: ask.clone(), part: "p1".into(), value: AnswerValue::Yes, note: String::new(), through: "web".into(), expect_rev: Some(seen) });
    assert!(matches!(w.refused(w.member(), stale), Rejected::Conflict { .. }));
    let mut again = edit(&ask, json!({ "kind": "outward_draft", "subject": "Again" }));
    if let Command::AskEdit(e) = &mut again {
        e.expect_rev = Some(seen);
    }
    assert!(matches!(w.refused(w.member(), again), Rejected::Conflict { .. }));
    let fresh = w.ask(&ask).own_revision();
    let current = Command::AskAnswer(AskAnswer { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), retention_sources: Vec::new(), ask: ask.clone(), part: "p1".into(), value: AnswerValue::Yes, note: String::new(), through: "web".into(), expect_rev: Some(fresh) });
    w.ok(w.member(), current);
}

/// A lease's host is a host (canonical, lowercase), its vault's id
/// lowercase; text that could read otherwise than it is (bidi overrides,
/// zero-width marks) is refused; a lease is a thread's; a Deliverable a
/// thread names is one it sees, and a profile named is there.
#[test]
fn hosts_spoofing_references_and_canonical_ids() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Checks");
    for host in ["*.example.com", "api.example.com/path", "user@api.example.com", "api example.com", "ápi.example.com", "api.example.com:0", "api.example.com:70000", "-api.example.com"] {
        let mut part = lease_parts();
        part[0]["target_host"] = json!(host);
        assert!(matches!(w.refused(World::agent(&thread), Command::AskRaise(raise_of(&thread, part))), Rejected::AskRefused { .. }), "{host}");
    }
    for spoof in ["Pay \u{202E}evil", "pay\u{200B}pal", "\u{FEFF}Invoice"] {
        let text: String = serde_json::from_str(&format!("\"{spoof}\"")).unwrap();
        let mut part = outward(json!([]));
        part[0]["subject"] = json!(text);
        assert!(matches!(w.refused(World::agent(&thread), Command::AskRaise(raise_of(&thread, part))), Rejected::AskRefused { .. }), "{spoof}");
    }
    // A variable no run may be given it as is refused before it is approved.
    for env in ["cloudflare_api_token", "Cloudflare_Api_Token"] {
        let mut part = lease_parts();
        part[0]["env"] = json!(env);
        assert!(matches!(w.refused(World::agent(&thread), Command::AskRaise(raise_of(&thread, part))), Rejected::AskRefused { .. }), "{env}");
    }
    let mut part = lease_parts();
    part[0]["target_host"] = json!("API.Cloudflare.com:443");
    part[0]["vault_integration"] = json!("BitWarden");
    let ask = raised(&mut w, &thread, part);
    let PartSpec::SecretLease { target_host, vault_integration, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
    assert_eq!((target_host.as_str(), vault_integration.as_str()), ("api.cloudflare.com:443", "bitwarden"));
    for host in ["10.0.0.1:8200", "[::1]:8200", "vault.internal"] {
        let mut part = lease_parts();
        part[0]["target_host"] = json!(host);
        raised(&mut w, &thread, part);
    }
    // A lease is a thread's.
    let refused = w.refused(w.member(), Command::AskRaise(serde_json::from_value(json!({ "title": "Lend it?", "context": CONTEXT, "parts": lease_parts(), "blocking": false })).unwrap()));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    // A Deliverable the thread does not see, a profile not there.
    let unseen = outward(json!([{ "name": "x.pdf", "deliverable": "del_01ARZ3NDEKTSV4RRFFQ69G5FA9" }]));
    assert!(w.send(World::agent(&thread), Command::AskRaise(raise_of(&thread, unseen))).is_err());
    let mut missing = preflight(None);
    missing[0]["profile_id"] = json!("ipf_01ARZ3NDEKTSV4RRFFQ69G5FA9");
    assert!(w.send(World::agent(&thread), Command::AskRaise(raise_of(&thread, missing))).is_err());
    // Words are kept trimmed: an edit to the same words is no edit.
    let mut padded = outward(json!([]));
    padded[0]["subject"] = json!("  Revised terms accepted  ");
    let ask = raised(&mut w, &thread, padded);
    assert!(matches!(w.ok(w.member(), edit(&ask, json!({ "kind": "outward_draft", "subject": "Revised terms accepted" }))).output, Output::Skipped { .. }));
    assert!(!w.ask(&ask).parts[0].edited_by_member);
}

/// A lease lent ends with its ask withdrawn; a withdrawn ask's lease may
/// still be marked ended, never unlocked again. A lease's no taken back
/// waits again.
#[test]
fn a_withdrawn_ask_ends_its_lease() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Withdraw");
    // Open still (a second part waits), so it may be withdrawn lent.
    let mut parts = lease_parts();
    parts.as_array_mut().unwrap().push(json!({ "id": "p2", "kind": "text", "question": "Anything else?" }));
    let ask = raised(&mut w, &thread, parts);
    w.hub(lease_status(&ask, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).unwrap();
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let PartSpec::SecretLease { lease_id, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
    let lease = lease_id.clone().unwrap();
    w.ok(World::agent(&thread), Command::AskWithdraw(serde_json::from_value(json!({ "ask": ask, "note": "no longer needed" })).unwrap()));
    let PartSpec::SecretLease { lease_status: status, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
    assert_eq!(*status, Some(SecretLeaseStatus::Revoked));
    assert!(matches!(w.hub(lease_status(&ask, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).unwrap().output, Output::Skipped { .. }));
    assert!(matches!(w.hub(lease_status(&ask, None, None, Some(SecretLeaseStatus::Revoked), Some(lease))).unwrap().output, Output::Skipped { .. }));

    let denied = raised(&mut w, &thread, lease_parts());
    w.ok(w.member(), answer(&denied, AnswerValue::No));
    w.ok(w.member(), take_back(&denied, "p1"));
    let PartSpec::SecretLease { lease_status: status, .. } = &w.ask(&denied).parts[0].spec else { panic!() };
    assert_eq!(*status, Some(SecretLeaseStatus::Pending));
}

// ---- Review 2 residuals (NI-P3-C follow-up) ----

/// A pre-flight that pins a Deliverable's revision pins one of its own: a
/// revision of another Deliverable, or one not there, is refused naming
/// both; its own, or none (the head), is kept.
#[test]
fn a_preflight_pins_only_its_deliverables_own_revision() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Pinned");
    let ours = deliverable(&mut w, "terms.pdf");
    let theirs = deliverable(&mut w, "other.pdf");
    let our_rev = revision(&mut w, &ours, 1);
    let their_rev = revision(&mut w, &theirs, 2);
    let pinned = |deliverable: &DeliverableId, revision: Option<&DeliverableRevisionId>| {
        let mut part = preflight(None);
        part[0]["deliverables"] = json!([{ "deliverable": deliverable, "title": "Terms", "revision": revision }]);
        part
    };
    for (rev, why) in [(their_rev.clone(), "another's"), (DeliverableRevisionId::from_ulid(ulid::Ulid::new()), "not there")] {
        let refused = w.refused(w.member(), Command::AskRaise(raise_of(&thread, pinned(&ours, Some(&rev)))));
        let Rejected::Invalid { reason } = &refused else { panic!("{why}: {refused:?}") };
        assert!(reason.contains(rev.as_str()) && reason.contains(ours.as_str()), "{why}: {reason}");
    }
    for (deliverable, rev) in [(&ours, Some(&our_rev)), (&theirs, Some(&their_rev)), (&ours, None)] {
        let ask = made(&w.ok(w.member(), Command::AskRaise(raise_of(&thread, pinned(deliverable, rev)))));
        let PartSpec::PreflightApproval { deliverables, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
        assert_eq!(deliverables[0].revision.as_ref(), rev);
    }
}

/// The hub holds a pre-flight's pinned Deliverable to what it was when the ask
/// was raised (`created_rev`), so none is ever added to an ask later, nor
/// rewritten in place: not by its asker, and not by the member.
#[test]
fn a_preflight_is_never_appended_to_an_ask_nor_rewritten() {
    let mut w = World::new();
    let thread = w.thread(None, "Books");
    let question = |id: &str| json!({ "id": id, "kind": "text", "question": "Which month?", "required": true });
    let mut late = preflight(None)[0].clone();
    late["id"] = json!("late");
    let update = |ask: &AskId, change: Value| {
        let mut args = json!({ "ask": ask, "reason": "One more thing." });
        args.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        Command::AskUpdate(serde_json::from_value(args).unwrap())
    };
    let asked = raised(&mut w, &thread, json!([question("month")]));
    let posted = raised(&mut w, &thread, preflight(None));
    let mut again = late.clone();
    again["id"] = json!("p1");
    for (ask, change) in [(&asked, json!({ "add_parts": [late] })), (&asked, json!({ "replace_parts": [{ "id": "month", "kind": "text", "question": "Which?" }], "add_parts": [late] })), (&posted, json!({ "replace_parts": [again] })), (&posted, json!({ "replace_parts": [question("p1")] }))] {
        for actor in [World::agent(&thread), w.member()] {
            let before = w.ask(ask);
            let no = w.refused(actor, update(ask, change.clone()));
            assert!(no.to_string().contains("raised in an ask of its own"), "{change}: {no}");
            assert_eq!(w.ask(ask), before, "{change}");
        }
    }
    // A question added beside one leaves when it was asked as it was.
    w.ok(World::agent(&thread), update(&posted, json!({ "add_parts": [question("month")] })));
    let now = w.ask(&posted);
    assert_eq!((now.parts.len(), now.parts[0].updated_rev), (2, Revision::ZERO));
    assert!(now.created_rev < now.rev);
}

/// The same for a thread, which sees only some Deliverables: one it sees,
/// pinned with a revision of one it does not (behind a sealed wall), is
/// refused in the words a revision that is not there is, so nothing of the
/// hidden one is told; and the hidden one itself reads as not there.
#[test]
fn a_threads_preflight_never_pins_a_hidden_deliverables_revision() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Pins");
    let sealed = w.project("Vault project");
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: sealed.clone(), compartment: Some(vault) }));
    let project = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().project;
    let seen = deliverable_in(&mut w, project, "terms.pdf");
    let hidden = deliverable_in(&mut w, Some(sealed), "secret.pdf");
    let seen_rev = revision(&mut w, &seen, 1);
    let hidden_rev = revision(&mut w, &hidden, 2);
    let pinned = |deliverable: &DeliverableId, revision: &DeliverableRevisionId| {
        let mut part = preflight(None);
        part[0]["deliverables"] = json!([{ "deliverable": deliverable, "title": "Terms", "revision": revision }]);
        raise_of(&thread, part)
    };
    let mut reasons = Vec::new();
    for rev in [hidden_rev.clone(), DeliverableRevisionId::from_ulid(ulid::Ulid::new())] {
        let refused = w.refused(World::agent(&thread), Command::AskRaise(pinned(&seen, &rev)));
        let Rejected::Invalid { reason } = &refused else { panic!("{refused:?}") };
        assert!(reason.contains(seen.as_str()) && !reason.contains(hidden.as_str()), "{reason}");
        reasons.push(reason.replace(rev.as_str(), "<revision>"));
    }
    assert_eq!(reasons[0], reasons[1], "a hidden one's reads as one not there");
    let refused = w.refused(World::agent(&thread), Command::AskRaise(pinned(&hidden, &hidden_rev)));
    assert!(matches!(refused, Rejected::NotFound { .. }), "{refused:?}");
    let ask = made(&w.ok(World::agent(&thread), Command::AskRaise(pinned(&seen, &seen_rev))));
    let PartSpec::PreflightApproval { deliverables, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
    assert_eq!(deliverables[0].revision.as_ref(), Some(&seen_rev));
}

/// A lease's no cleared by its branch being taken back waits again
/// (`pending`), as one taken back itself does: nothing was lent on it.
#[test]
fn a_lease_no_cleared_by_its_branch_waits_again() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Branch no");
    let mut lease = lease_parts()[0].clone();
    lease["id"] = json!("p2");
    lease["when"] = json!({ "equals": { "part": "p1", "value": "yes" } });
    let parts = json!([{ "id": "p1", "kind": "approve", "action": "Go ahead", "does": "Starts it", "where": "Here", "undo": "Stop it" }, lease]);
    let ask = raised(&mut w, &thread, parts);
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let no = Command::AskAnswer(AskAnswer { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), retention_sources: Vec::new(), ask: ask.clone(), part: "p2".into(), value: AnswerValue::No, note: String::new(), through: "web".into(), expect_rev: None });
    w.ok(w.member(), no);
    let status = |w: &World| match &w.ask(&ask).parts[1].spec {
        PartSpec::SecretLease { lease_status, lease_id, .. } => (*lease_status, lease_id.clone()),
        _ => panic!(),
    };
    assert_eq!(status(&w), (Some(SecretLeaseStatus::Denied), None));
    w.ok(w.member(), take_back(&ask, "p1"));
    let row = w.ask(&ask);
    assert!(row.parts[1].answer.is_none(), "cleared with its branch");
    assert_eq!(status(&w), (Some(SecretLeaseStatus::Pending), None), "waits again");
    // Asked again, it may be lent: unlocked, the yes lends it.
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    w.hub(Command::HubAskSecretLeaseStatus(AskSecretLeaseStatus { ask: ask.clone(), part: "p2".into(), vault_state: Some(VaultLockState::Unlocked), vault_unlocked_until: Some(w.now + 60_000), lease_id: None, lease_expires_at: None, lease_status: None, verified_via: Some("passkey".into()) })).unwrap();
    let yes = Command::AskAnswer(AskAnswer { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), retention_sources: Vec::new(), ask: ask.clone(), part: "p2".into(), value: AnswerValue::Yes, note: String::new(), through: "web".into(), expect_rev: None });
    w.ok(w.member(), yes);
    let (lease_status, lease_id) = status(&w);
    assert_eq!(lease_status, Some(SecretLeaseStatus::Active));
    assert!(lease_id.is_some_and(|id| lease_id_ok(&id)));
}

/// A yes acted on at once (an outward action recorded, a lease lent) is
/// never asked again by `answer_used`, even when what it was given on
/// moved: it stays answered, and nothing is marked asked again.
#[test]
fn answer_used_never_asks_an_acted_yes_again() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Used");
    let draft = raised(&mut w, &thread, outward(json!([])));
    w.ok(w.member(), answer(&draft, AnswerValue::Yes));
    let logged = raised(&mut w, &thread, preflight(Some("ledger_entry")));
    w.ok(w.member(), answer(&logged, AnswerValue::Yes));
    let lent = raised(&mut w, &thread, lease_parts());
    w.hub(lease_status(&lent, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).unwrap();
    w.ok(w.member(), answer(&lent, AnswerValue::Yes));
    for ask in [&draft, &logged, &lent] {
        let before = w.ask(ask);
        assert!(before.parts[0].acted_yes(), "{ask}");
        let used = w.hub(Command::HubAnswerUsed(AnswerUse { ask: ask.clone(), part: "p1".into(), draft: None, spend: None, last_message: Some("They wrote again".into()), unapplied: None })).unwrap();
        let Output::AnswerNotUsed { reason, asked_again } = &used.output else { panic!("{ask}: {:?}", used.output) };
        assert!(!asked_again && reason.contains("never asked again"), "{ask}: {reason}");
        let after = w.ask(ask);
        assert_eq!(after.parts[0].answer, before.parts[0].answer, "{ask}: the yes stands");
        assert!(after.parts[0].asked_again.is_none() && after.parts[0].acted_yes(), "{ask}");
        assert_eq!(after.state, before.state, "{ask}");
    }
}

/// An ask that lends a secret is addressed to the owner or to no one:
/// another member (who could neither unlock nor revoke it) is refused,
/// naming why; other asks may still be addressed to that member.
#[test]
fn a_lease_is_never_addressed_to_a_member_not_the_owner() {
    let (db, mut w) = on_disk("lease-to");
    let thread = drafter(&mut w, "Addressed");
    let sam = another_member(&w, &db, "Sam");
    let to = |parts: Value, member: &MemberId| -> AskRaise {
        let mut raise = raise_of(&thread, parts);
        raise.to = Some(member.clone());
        raise
    };
    let refused = w.refused(World::agent(&thread), Command::AskRaise(to(lease_parts(), &sam)));
    let Rejected::Invalid { reason } = &refused else { panic!("{refused:?}") };
    assert!(reason.contains("owner") && reason.contains("Sam"), "{reason}");
    // Mixed with other parts, all the same.
    let mut mixed = lease_parts();
    mixed.as_array_mut().unwrap().push(json!({ "id": "p2", "kind": "text", "question": "Anything else?" }));
    assert!(matches!(w.refused(World::agent(&thread), Command::AskRaise(to(mixed, &sam))), Rejected::Invalid { .. }));
    // To the owner, or to no one, it is raised; to Sam, any other ask.
    let owner = w.owner.clone();
    let ask = made(&w.ok(World::agent(&thread), Command::AskRaise(to(lease_parts(), &owner))));
    assert_eq!(w.ask(&ask).to.as_ref(), Some(&owner));
    raised(&mut w, &thread, lease_parts());
    let text = made(&w.ok(World::agent(&thread), Command::AskRaise(to(json!([{ "kind": "text", "question": "Which day?" }]), &sam))));
    assert_eq!(w.ask(&text).to.as_ref(), Some(&sam));
}

/// A lease ask with no `to` is in every member's Inbox, and only the owner
/// lends on it: another member's yes is refused, its vault unlocked or
/// not, in Inbox or on the thread, and changes nothing. The owner's yes
/// lends it, and any member may still say no.
#[test]
fn only_the_owner_lends_a_lease_addressed_to_no_one() {
    let (db, mut w) = on_disk("lease-yes");
    let thread = drafter(&mut w, "Lent");
    let sam = another_member(&w, &db, "Sam");
    let as_sam = Actor::Member { member: sam.clone() };
    let ask = raised(&mut w, &thread, lease_parts());
    assert!(w.ask(&ask).to.is_none(), "the premise: addressed to no one");
    let owners_alone = |refused: Rejected, when: &str| {
        let Rejected::NotAllowed { reason } = &refused else { panic!("{when}: {refused:?}") };
        assert!(reason.contains("owner"), "{when}: {reason}");
    };
    // Locked, the owner's role is what refuses it: the lock is not told.
    owners_alone(w.refused(as_sam.clone(), answer(&ask, AnswerValue::Yes)), "locked");
    w.hub(lease_status(&ask, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).unwrap();
    owners_alone(w.refused(as_sam.clone(), answer(&ask, AnswerValue::Yes)), "unlocked");
    // Nor through the thread it was raised on, answered there.
    let on_thread: Command = serde_json::from_value(json!({ "name": "thread.respond", "args": { "thread": thread, "request": ask, "response": { "kind": "yes" } } })).unwrap();
    owners_alone(w.refused(as_sam.clone(), on_thread), "on its thread");
    let row = w.ask(&ask);
    assert!(row.parts[0].answer.is_none() && row.state == AskState::Open, "nothing given");
    let PartSpec::SecretLease { lease_id, lease_status: status, .. } = &row.parts[0].spec else { panic!() };
    assert_eq!((lease_id.as_deref(), *status), (None, Some(SecretLeaseStatus::Pending)), "nothing lent");
    // What is not a lease is still any member's to approve.
    let other = raised(&mut w, &thread, preflight(None));
    w.ok(as_sam.clone(), answer(&other, AnswerValue::Yes));
    // The owner lends it; another member may decline one.
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let PartSpec::SecretLease { lease_id, lease_status: status, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
    assert!(lease_id.is_some() && *status == Some(SecretLeaseStatus::Active));
    let declined = raised(&mut w, &thread, lease_parts());
    w.ok(as_sam, answer(&declined, AnswerValue::No));
    let PartSpec::SecretLease { lease_id, lease_status: status, .. } = &w.ask(&declined).parts[0].spec else { panic!() };
    assert_eq!((lease_id.as_deref(), *status), (None, Some(SecretLeaseStatus::Denied)));
}

/// Answering several asks at once ("Take all") never lends a lease, to
/// anyone: its ask is left as it was, whoever answers, and what was sent
/// beside it is taken. The owner lends it by its own yes.
#[test]
fn a_lease_is_never_lent_among_several_answers() {
    let (db, mut w) = on_disk("lease-many");
    let thread = drafter(&mut w, "Many");
    let sam = another_member(&w, &db, "Sam");
    let lease = raised(&mut w, &thread, lease_parts());
    w.hub(lease_status(&lease, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).unwrap();
    let lent = |w: &World| match &w.ask(&lease).parts[0].spec {
        PartSpec::SecretLease { lease_id, lease_status, .. } => (lease_id.is_some(), *lease_status),
        _ => panic!(),
    };
    for (n, member) in [sam, w.owner.clone()].into_iter().enumerate() {
        let beside_thread = drafter(&mut w, &format!("Beside {n}"));
        // Theirs to answer, not Hive's.
        let mut raise = raise_of(&beside_thread, json!([{ "kind": "approve", "action": "Go ahead", "does": "Starts it", "where": "Here", "undo": "Stop it" }]));
        raise.to = Some(member.clone());
        let beside = made(&w.ok(World::agent(&beside_thread), Command::AskRaise(raise)));
        let many: Command = serde_json::from_value(json!({ "name": "ask.answer_many", "args": { "through": "web", "answers": [
            { "ask": lease, "part": "p1", "value": { "kind": "yes" } },
            { "ask": beside, "part": "p1", "value": { "kind": "yes" } }
        ] } }))
        .unwrap();
        let done = w.ok(Actor::Member { member }, many);
        let Output::Batch { answered, left, left_asks } = &done.output else { panic!("{:?}", done.output) };
        assert_eq!((*answered, *left, left_asks.as_slice()), (1, 1, std::slice::from_ref(&lease)));
        assert_eq!(w.ask(&beside).state, AskState::Answered);
        let row = w.ask(&lease);
        assert!(row.parts[0].answer.is_none() && row.state == AskState::Open, "nothing given");
        assert_eq!(lent(&w), (false, Some(SecretLeaseStatus::Pending)), "nothing lent");
    }
    w.ok(w.member(), answer(&lease, AnswerValue::Yes));
    assert_eq!(lent(&w), (true, Some(SecretLeaseStatus::Active)));
}

/// An owner whose access was revoked lends nothing. The store turns them
/// away before any ask is read; and the lease's own check holds without
/// it, put here to a row it alone refuses (the store reads the column, the
/// check the row's body).
#[test]
fn a_revoked_owner_lends_no_lease() {
    let (db, mut w) = on_disk("lease-revoked");
    let thread = drafter(&mut w, "Revoked");
    let ask = raised(&mut w, &thread, lease_parts());
    w.hub(lease_status(&ask, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).unwrap();
    let revoke = |w: &World, column: bool| {
        let raw = rusqlite::Connection::open(db.0.join("record.db")).unwrap();
        let rows = raw.execute("UPDATE r_member SET body = json_set(body, '$.revoked', json('true')), revoked = ?2 WHERE id = ?1", rusqlite::params![w.owner.as_str(), column]).unwrap();
        assert_eq!(rows, 1);
    };
    for (column, says) in [(false, "owner"), (true, "no longer has access")] {
        revoke(&w, column);
        let owner = w.store.find::<Member>(w.owner.as_str()).unwrap().unwrap();
        assert!(owner.revoked && owner.role == MemberRole::Owner, "the premise");
        let refused = w.refused(w.member(), answer(&ask, AnswerValue::Yes));
        let Rejected::NotAllowed { reason } = &refused else { panic!("{refused:?}") };
        assert!(reason.contains(says), "{reason}");
        let row = w.ask(&ask);
        assert!(row.parts[0].answer.is_none() && row.state == AskState::Open, "nothing given");
        let PartSpec::SecretLease { lease_id, lease_status: status, .. } = &row.parts[0].spec else { panic!() };
        assert_eq!((lease_id.as_deref(), *status), (None, Some(SecretLeaseStatus::Pending)), "nothing lent");
    }
}

/// An outward draft's subject takes an emoji sequence joined by a
/// zero-width joiner, raised and edited; a joiner anywhere else is
/// refused as spoofing.
#[test]
fn an_outward_subject_takes_emoji_joined_sequences() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Emoji");
    let coder = "Shipped \u{1F469}\u{200D}\u{1F4BB}";
    let mut part = outward(json!([]));
    part[0]["subject"] = json!(coder);
    let ask = raised(&mut w, &thread, part);
    let PartSpec::OutwardDraft { subject, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
    assert_eq!(subject, coder);
    let family = "Family \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}";
    w.ok(w.member(), edit(&ask, json!({ "kind": "outward_draft", "subject": family })));
    let PartSpec::OutwardDraft { subject, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
    assert_eq!(subject, family);
    for bad in ["two\u{2028}lines", "two\u{2029}paragraphs", "pay\u{200D}pal", "\u{200D}\u{1F4BB}", "\u{1F469}\u{200D}", "Pay \u{202E}evil \u{1F469}\u{200D}\u{1F4BB}", "two\nlines \u{1F469}\u{200D}\u{1F4BB}"] {
        let mut part = outward(json!([]));
        part[0]["subject"] = json!(bad);
        assert!(matches!(w.refused(World::agent(&thread), Command::AskRaise(raise_of(&thread, part))), Rejected::AskRefused { .. }), "{bad:?}");
        assert!(matches!(w.refused(w.member(), edit(&ask, json!({ "kind": "outward_draft", "subject": bad }))), Rejected::Invalid { .. }), "{bad:?}");
    }
}

/// A lease's host a resolver reads as IPv4 in a form not canonical is
/// refused at raise; a canonical address is kept.
#[test]
fn a_lease_host_in_a_numeric_form_not_canonical_is_refused() {
    let mut w = World::new();
    let thread = drafter(&mut w, "Numeric");
    for host in ["2130706433", "127.1", "0177.0.0.1", "0x7f.1", "0x7f000001"] {
        let mut part = lease_parts();
        part[0]["target_host"] = json!(host);
        assert!(matches!(w.refused(World::agent(&thread), Command::AskRaise(raise_of(&thread, part))), Rejected::AskRefused { .. }), "{host}");
    }
    let mut part = lease_parts();
    part[0]["target_host"] = json!("127.0.0.1:8200");
    raised(&mut w, &thread, part);
    // An IPv6 address, and its port, are kept in one canonical form.
    let mut part = lease_parts();
    part[0]["target_host"] = json!("[0:0:0:0:0:FFFF:7F00:1]:08200");
    let ask = raised(&mut w, &thread, part);
    let PartSpec::SecretLease { target_host, .. } = &w.ask(&ask).parts[0].spec else { panic!() };
    assert_eq!(target_host, "[::ffff:127.0.0.1]:8200");
}

/// The hub's lease reads (`secret_lease_asks`): by vault (any case), and
/// for the expiry sweep only live asks with a lease active; never an ask
/// without a lease, nor a withdrawn one. Each prefilter is put to a row
/// the rest of the query would take, or leave, by itself.
#[test]
fn lease_reads_find_only_asks_with_a_lease() {
    let (db, mut w) = on_disk("lease-reads");
    let thread = drafter(&mut w, "Reads");
    raised(&mut w, &thread, json!([{ "kind": "text", "question": "Mentions secret_lease in words only?" }]));
    // A part of another kind whose id is the very word: its body holds
    // `"secret_lease"` (the `instr` prefilter takes it), and no lease (the
    // `EXISTS` leaves it).
    let named_so = raised(&mut w, &thread, json!([{ "id": "secret_lease", "kind": "text", "question": "Which one?" }]));
    let pending_thread = drafter(&mut w, "Reads pending");
    let pending = raised(&mut w, &pending_thread, lease_parts());
    let mut parts = lease_parts();
    parts.as_array_mut().unwrap().push(json!({ "id": "p2", "kind": "text", "question": "Anything else?" }));
    let open_thread = drafter(&mut w, "Reads open");
    let open_lent = raised(&mut w, &open_thread, parts.clone());
    let answered_thread = drafter(&mut w, "Reads answered");
    let answered_lent = raised(&mut w, &answered_thread, lease_parts());
    let withdrawn_thread = drafter(&mut w, "Reads withdrawn");
    let withdrawn = raised(&mut w, &withdrawn_thread, parts);
    for ask in [&open_lent, &answered_lent, &withdrawn] {
        w.hub(lease_status(ask, Some(VaultLockState::Unlocked), Some(w.now + 60_000), None, None)).unwrap();
        w.ok(w.member(), answer(ask, AnswerValue::Yes));
    }
    w.ok(World::agent(&withdrawn_thread), Command::AskWithdraw(serde_json::from_value(json!({ "ask": withdrawn, "note": "not needed" })).unwrap()));
    let ids = |asks: Vec<Ask>| -> Vec<AskId> {
        let mut ids: Vec<AskId> = asks.into_iter().map(|a| a.id).collect();
        ids.sort_by(|a, b| a.as_str().cmp(b.as_str()));
        ids
    };
    let sorted = |mut ids: Vec<AskId>| -> Vec<AskId> {
        ids.sort_by(|a, b| a.as_str().cmp(b.as_str()));
        ids
    };
    let raw = rusqlite::Connection::open(db.0.join("record.db")).unwrap();
    let held = |ask: &AskId| -> bool { raw.query_row("SELECT instr(body, '\"secret_lease\"') > 0 FROM r_ask WHERE id = ?1", [ask.as_str()], |r| r.get(0)).unwrap() };
    assert!(held(&named_so), "the premise: the word is in its body");
    // Withdrawing revoked its lease. Kept `active` all the same, its ask's
    // state alone leaves it out of the sweep.
    let kept = raw.execute("UPDATE r_ask SET body = json_set(body, '$.parts[0].spec.lease_status', 'active') WHERE id = ?1 AND state = 'withdrawn'", [withdrawn.as_str()]).unwrap();
    assert_eq!(kept, 1, "the premise: withdrawn, its lease said active");
    let PartSpec::SecretLease { lease_status: status, .. } = &w.ask(&withdrawn).parts[0].spec else { panic!() };
    assert_eq!(*status, Some(SecretLeaseStatus::Active), "the premise");
    assert_eq!(ids(w.store.secret_lease_asks(None, true).unwrap()), sorted(vec![open_lent.clone(), answered_lent.clone()]));
    let every = sorted(vec![pending, open_lent, answered_lent, withdrawn]);
    assert_eq!(ids(w.store.secret_lease_asks(None, false).unwrap()), every);
    assert_eq!(ids(w.store.secret_lease_asks(Some("BitWarden"), false).unwrap()), every);
    assert!(w.store.secret_lease_asks(Some("1password"), false).unwrap().is_empty());
}

fn deliverable(w: &mut World, name: &str) -> DeliverableId {
    deliverable_in(w, None, name)
}

fn deliverable_in(w: &mut World, project: Option<ProjectId>, name: &str) -> DeliverableId {
    let registered = w.ok(
        w.member(),
        Command::DeliverableRegister(DeliverableRegister {
            project,
            name: Some(name.into()),
            media_type: Some("application/pdf".into()),
            source: Some(DeliverableSource::Artifact { attachment: AttachmentId::from_ulid(ulid::Ulid::new()) }),
            ..Default::default()
        }),
    );
    match registered.output {
        Output::Deliverable { deliverable: DeliverableOut::Registered { deliverable, .. } } => deliverable,
        other => panic!("not a registration: {other:?}"),
    }
}

fn revision(w: &mut World, deliverable: &DeliverableId, n: u8) -> DeliverableRevisionId {
    let head = w.store.find::<Deliverable>(deliverable.as_str()).unwrap().unwrap().head_revision;
    let commit = DeliverableCommitRevision {
        deliverable: deliverable.clone(),
        state: None,
        parents: None,
        content_ref: RevisionContentRef::Attachment { attachment: AttachmentId::from_ulid(ulid::Ulid::new()) },
        sha256: format!("{n:02x}").repeat(32),
        byte_size: 1000 + u64::from(n),
        summary: format!("revision {n}"),
        change_set_summary: None,
        expect_head: head,
        external_version: None,
        hold_wake: false,
    };
    match w.ok(w.member(), Command::DeliverableCommitRevision(commit)).output {
        Output::Deliverable { deliverable: DeliverableOut::Revision { revision, .. } } => revision,
        other => panic!("not a revision: {other:?}"),
    }
}

/// A store on disk, so a second member can be added to it: bound as
/// `let (db, w)`, the world is dropped before the folder.
struct TempDb(std::path::PathBuf);

impl Drop for TempDb {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn on_disk(what: &str) -> (TempDb, World) {
    let dir = std::env::temp_dir().join(format!("pill-ni-p3-{what}-{}-{}", std::process::id(), ulid::Ulid::new()));
    std::fs::create_dir_all(&dir).unwrap();
    let w = World::with(pill_record::SqliteStore::open(dir.join("record.db")).expect("the store opens"));
    (TempDb(dir), w)
}

/// A member of the workspace who is not its owner.
fn another_member(w: &World, db: &TempDb, name: &str) -> MemberId {
    let id = MemberId::from_ulid(ulid::Ulid::new());
    let raw = rusqlite::Connection::open(db.0.join("record.db")).unwrap();
    raw.execute(
        "INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) \
         SELECT ?1, rev, created_rev, 0, json_set(body, '$.id', ?1, '$.role', 'member', '$.name', ?3), revoked FROM r_member WHERE id = ?2",
        rusqlite::params![id.as_str(), w.owner.as_str(), name],
    )
    .unwrap();
    assert_eq!(w.store.find::<Member>(id.as_str()).unwrap().map(|m| m.role), Some(MemberRole::Member), "the premise: {name} is a member");
    id
}

/// VP-1: a vault item's unlock is the owner's to give, as a lease is,
/// whether its password is on or was turned off since it was asked:
/// another member's yes is refused in Inbox and on its thread, and any
/// member may say no. With the password on, no plain yes is taken at all.
#[test]
fn only_the_owner_says_yes_to_a_vault_items_unlock() {
    let (db, mut w) = on_disk("unlock-yes");
    let thread = drafter(&mut w, "Unlocks");
    let sam = another_member(&w, &db, "Sam");
    let as_sam = Actor::Member { member: sam };
    let part = json!([{ "kind": "vault_unlock", "secret": "SUPPLIER_LOGIN", "action": "login_fill", "reason": "Sign in to download the invoices" }]);
    let ask = raised(&mut w, &thread, part.clone());
    let owners_alone = |refused: Rejected, when: &str| {
        let Rejected::NotAllowed { reason } = &refused else { panic!("{when}: {refused:?}") };
        assert!(reason.contains("only the workspace's owner"), "{when}: {reason}");
    };
    owners_alone(w.refused(as_sam.clone(), answer(&ask, AnswerValue::Yes)), "in Inbox");
    let on_thread: Command = serde_json::from_value(json!({ "name": "thread.respond", "args": { "thread": thread, "request": ask, "response": { "kind": "yes" } } })).unwrap();
    owners_alone(w.refused(as_sam.clone(), on_thread), "on its thread");
    assert!(w.ask(&ask).parts[0].answer.is_none());

    w.hub(Command::HubVaultLock(vault::VaultLockSettings { enabled: true, channels_may_unlock: true })).unwrap();
    let Rejected::NotAllowed { reason } = w.refused(w.member(), answer(&ask, AnswerValue::Yes)) else { panic!("not refused as locked") };
    assert!(reason.contains("locked with a password"), "{reason}");
    w.hub(Command::HubVaultLock(vault::VaultLockSettings::default())).unwrap();
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let declined = raised(&mut w, &thread, part);
    w.ok(as_sam, answer(&declined, AnswerValue::No));
}

/// The kind a `vault_unlock` part's item is kept as moves on while the part
/// waits, by the hub alone: no newer a question for it, with nothing noted
/// for its reader. Answered, withdrawn or saying so already, it stays; and
/// no other part takes a kind.
#[test]
fn an_unlocks_kind_is_the_hubs_to_move_while_it_waits() {
    use pill_proto::vault::SecretKind;
    let mut w = World::new();
    let thread = drafter(&mut w, "Unlocks");
    let unlock = json!([{ "kind": "vault_unlock", "secret": "DEPLOY_KEY", "action": "secret_env", "reason": "Deploy the site" }]);
    let ask = raised(&mut w, &thread, unlock.clone());
    let says = |ask: &AskId, secret_kind: SecretKind| Command::HubAskUnlockKind(AskUnlockKind { ask: ask.clone(), part: "p1".into(), secret_kind });
    let kind = |w: &World, ask: &AskId| if let PartSpec::VaultUnlock { secret_kind, .. } = &w.ask(ask).parts[0].spec { *secret_kind } else { panic!("an unlock") };
    let skipped = |applied: Applied| matches!(applied.output, Output::Skipped { .. }) && applied.events.is_empty();

    for actor in [w.member(), World::agent(&thread)] {
        let refused = w.refused(actor, says(&ask, SecretKind::Password));
        assert!(matches!(refused, Rejected::HubOnly { .. }), "{refused:?}");
    }
    let before = w.ask(&ask);
    for now in [SecretKind::ApiKey, SecretKind::Password] {
        let moved = w.hub(says(&ask, now)).unwrap();
        assert!(moved.events.iter().any(|e| e.kind == EventKind::AskUpdated && e.row.id == ask.as_str()), "{:?}", moved.events);
        assert_eq!(kind(&w, &ask), Some(now));
        assert!(skipped(w.hub(says(&ask, now)).unwrap()), "says so already");
    }
    let after = w.ask(&ask);
    assert!(after.rev > before.rev, "sent to screens");
    assert_eq!((after.parts[0].changed_rev(), &after.updates), (before.parts[0].changed_rev(), &before.updates));

    w.ok(w.member(), answer(&ask, AnswerValue::No));
    assert!(skipped(w.hub(says(&ask, SecretKind::Card)).unwrap()), "answered");
    assert_eq!(kind(&w, &ask), Some(SecretKind::Password));
    let gone = raised(&mut w, &thread, unlock);
    let withdraw: Command = serde_json::from_value(json!({ "name": "ask.withdraw", "args": { "ask": gone } })).unwrap();
    w.ok(World::agent(&thread), withdraw);
    assert!(skipped(w.hub(says(&gone, SecretKind::Card)).unwrap()), "withdrawn");
    let lease = raised(&mut w, &thread, lease_parts());
    assert!(matches!(w.hub(says(&lease, SecretKind::Card)), Err(Rejected::Invalid { .. })), "no unlock");
}

/// On an answered ask, an unlock its answers rule out waits for nothing: its
/// kind stays, and moves on once it is asked. The hub looks over only the
/// asks with an unlock still unanswered.
#[test]
fn an_unlock_ruled_out_by_its_asks_answers_keeps_its_kind() {
    use pill_proto::vault::SecretKind;
    let mut w = World::new();
    let thread = drafter(&mut w, "Unlocks");
    let unlock = json!([{ "kind": "vault_unlock", "secret": "DEPLOY_KEY", "action": "secret_env", "reason": "Deploy the site" }]);
    let says = |ask: &AskId, secret_kind: SecretKind| Command::HubAskUnlockKind(AskUnlockKind { ask: ask.clone(), part: "p2".into(), secret_kind });
    let kind = |w: &World, ask: &AskId| if let PartSpec::VaultUnlock { secret_kind, .. } = &w.ask(ask).parts[1].spec { *secret_kind } else { panic!("an unlock") };
    let looked_over = |w: &World| w.store.vault_unlock_asks().unwrap().into_iter().map(|ask| ask.id).collect::<Vec<_>>();
    let ask = raised(&mut w, &thread, then_optional(&unlock));
    w.hub(says(&ask, SecretKind::ApiKey)).unwrap();
    assert_eq!(kind(&w, &ask), Some(SecretKind::ApiKey), "open: it may be asked yet");

    w.ok(w.member(), answer(&ask, AnswerValue::No));
    let row = w.ask(&ask);
    assert!(row.state == AskState::Answered && row.parts[1].answer.is_none() && !row.part_is_active("p2"), "the premise: ruled out");
    let applied = w.hub(says(&ask, SecretKind::Password)).unwrap();
    assert!(matches!(&applied.output, Output::Skipped { reason } if reason == "the part is not active") && applied.events.is_empty(), "{:?}", applied.output);
    assert_eq!(kind(&w, &ask), Some(SecretKind::ApiKey));

    w.ok(w.member(), take_back(&ask, "p1"));
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    assert!(w.ask(&ask).state == AskState::Answered && w.ask(&ask).part_is_active("p2"), "the premise: asked, and optional");
    w.hub(says(&ask, SecretKind::Password)).unwrap();
    assert_eq!(kind(&w, &ask), Some(SecretKind::Password));

    assert_eq!(looked_over(&w), std::slice::from_ref(&ask), "answered, its unlock not");
    let approve = raised(&mut w, &thread, json!([{ "id": "p1", "kind": "approve", "action": "Go ahead", "does": "Starts it", "where": "Here", "undo": "Stop it" }]));
    let plain = raised(&mut w, &thread, unlock);
    assert_ne!(approve, plain);
    let mut both = looked_over(&w);
    both.sort();
    let mut waiting = vec![ask.clone(), plain.clone()];
    waiting.sort();
    assert_eq!(both, waiting, "none without an unlock");
    w.ok(w.member(), answer(&plain, AnswerValue::No));
    assert_eq!(looked_over(&w), [ask], "answered: looked over no more");
}

fn card_save(extra: Value) -> Value {
    let mut part = json!({ "kind": "card_save", "card": " TRAVEL_CARD ", "vendor": " Example Cloud ", "purpose": " Keep the workspace running ", "billing_terms": "  " });
    part.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    json!([part])
}

/// A card saved on file is the owner's alone to allow, whether a Vault
/// password is on or not: no other member's yes is taken, in Inbox or on its
/// thread. With the password on, no plain yes is taken at all; a no always
/// is, from any member.
#[test]
fn only_the_owner_says_yes_to_a_card_saved_on_file() {
    let (db, mut w) = on_disk("card-save-yes");
    let thread = drafter(&mut w, "Saves a card");
    let sam = another_member(&w, &db, "Sam");
    let as_sam = Actor::Member { member: sam.clone() };
    let ask = raised(&mut w, &thread, card_save(json!({})));
    let owners_alone = |refused: Rejected, when: &str| {
        let Rejected::NotAllowed { reason } = &refused else { panic!("{when}: {refused:?}") };
        assert!(reason.contains("only the workspace's owner"), "{when}: {reason}");
    };
    owners_alone(w.refused(as_sam.clone(), answer(&ask, AnswerValue::Yes)), "in Inbox");
    let on_thread: Command = serde_json::from_value(json!({ "name": "thread.respond", "args": { "thread": thread, "request": ask, "response": { "kind": "yes" } } })).unwrap();
    owners_alone(w.refused(as_sam.clone(), on_thread), "on its thread");
    assert!(w.ask(&ask).parts[0].answer.is_none());

    w.hub(Command::HubVaultLock(vault::VaultLockSettings { enabled: true, channels_may_unlock: true })).unwrap();
    let Rejected::NotAllowed { reason } = w.refused(w.member(), answer(&ask, AnswerValue::Yes)) else { panic!("not refused as locked") };
    assert!(reason.contains("locked with a password"), "{reason}");
    w.hub(Command::HubVaultLock(vault::VaultLockSettings::default())).unwrap();
    w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let row = w.ask(&ask);
    assert!(row.parts[0].answer.as_ref().unwrap().approved_for.is_none(), "never its project's");
    let told = told_text(&w, &thread);
    assert!(told.contains("Save TRAVEL_CARD on file with Example Cloud") && told.contains("with this ask's id as `ask` and no `amount_minor`"), "{told}");

    let declined = raised(&mut w, &thread, card_save(json!({})));
    w.ok(as_sam, answer(&declined, AnswerValue::No));

    // Addressed to the owner or to no one: never to another member.
    let mut to_sam = raise_of(&thread, card_save(json!({})));
    to_sam.to = Some(sam);
    let refused = w.refused(World::agent(&thread), Command::AskRaise(to_sam));
    assert!(refused.to_string().contains("save on file") && refused.to_string().contains("Sam"), "{refused}");
    let mut to_owner = raise_of(&thread, card_save(json!({})));
    to_owner.to = Some(w.owner.clone());
    w.ok(World::agent(&thread), Command::AskRaise(to_owner));
}

/// Told of its helper's ask to save a card on file, the owner's assistant is
/// told it is the owner's own to approve, never invited to answer it, also
/// where the ask holds something else too.
#[test]
fn the_owners_assistant_is_told_a_card_saved_on_file_is_not_its_to_answer() {
    let mut w = World::new();
    let assistant = imessage(&mut w);
    let helper = helper_of(&mut w, &assistant, "Look up hours");
    let question = json!({ "kind": "text", "question": "Which plan?" });
    for parts in [card_save(json!({})), json!([question, card_save(json!({}))[0]])] {
        let ask = raised(&mut w, &helper, parts);
        let told = told_text(&w, &assistant);
        assert!(told.contains(ask.as_str()), "{told}");
        assert!(told.contains("It is the owner's own to approve") && told.contains("it is not yours to answer"), "{told}");
        assert!(!told.contains("`ask_answer`"), "{told}");
    }
}

/// A card saved on file is raised on a thread, kept trimmed, never Hive's,
/// never swept, and never written into an ask that is there nor rewritten.
#[test]
fn a_card_saved_on_file_is_raised_whole_on_a_thread_and_never_rewritten() {
    let mut w = World::new();
    let project = w.project("Ops");
    let role = w.role("ops", |r| r.scope = Scope::Project { project: project.clone() });
    let thread = w.thread_in(&project, &role, "Save a card");
    w.hive(&project);
    let ask = raised(&mut w, &thread, card_save(json!({})));
    let row = w.ask(&ask);
    assert_eq!(serde_json::to_value(&row.parts[0].spec).unwrap(), json!({ "kind": "card_save", "card": "TRAVEL_CARD", "vendor": "Example Cloud", "purpose": "Keep the workspace running" }), "trimmed, a blank term left out");
    assert!(row.for_hive.is_none() && row.outside_or_deleting(), "the member's, and never taken by Take all");

    // Among several answers it is passed over, the owner's own too.
    let many: Command = serde_json::from_value(json!({ "name": "ask.answer_many", "args": { "answers": [{ "ask": ask, "part": row.parts[0].id, "value": { "kind": "yes" } }], "through": "inbox" } })).unwrap();
    let _ = w.send(w.member(), many);
    assert!(w.ask(&ask).parts[0].answer.is_none(), "left for the owner to answer himself");

    // On no thread, nobody could fill it.
    let mut nobodys = raise_of(&thread, card_save(json!({})));
    nobodys.thread = None;
    let refused = w.refused(w.member(), Command::AskRaise(nobodys));
    assert!(refused.to_string().contains("raise it on a thread"), "{refused}");

    // Neither rewritten, nor written into an ask that is there.
    let part = row.parts[0].id.clone();
    let change = |ask: &AskId, field: &str, part: Value| -> Command { serde_json::from_value(json!({ "name": "ask.update", "args": { "ask": ask, "reason": "Another shop.", field: [part] } })).unwrap() };
    let other = card_save(json!({ "id": part, "vendor": "Another shop" }))[0].clone();
    let question = json!({ "id": part, "kind": "text", "question": "Which card?" });
    let plain = raised(&mut w, &thread, json!([{ "id": "q", "kind": "text", "question": "Which card?" }]));
    for command in [change(&ask, "replace_parts", other), change(&ask, "replace_parts", question), change(&plain, "add_parts", card_save(json!({ "id": "file" }))[0].clone()), change(&plain, "replace_parts", card_save(json!({ "id": "q" }))[0].clone())] {
        let refused = w.refused(World::agent(&thread), command);
        assert!(refused.to_string().contains("raise a new one"), "{refused}");
    }
    assert_eq!(w.ask(&ask).parts[0].spec, row.parts[0].spec);
}
