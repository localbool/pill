//! Review blocks on an ask (Asks v2, slice 3): on the ask, on a part, on an
//! option of a choice; kept as raised and read back as written; each kind
//! checked, and their count and size bounded, as the ask is raised; a page
//! one shows seen by the raiser, or no page at all; and a page shown this
//! way told with its open notes when the ask is answered.
//!
//! Run with `cargo test -p pill-record --test asks ask_blocks::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

fn blob(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

fn page_in(w: &mut World, project: Option<&ProjectId>, thread: Option<&ThreadId>, title: &str) -> PageId {
    made(&w.ok(
        w.member(),
        Command::PageCreate(PageCreate { retention_sources: Default::default(), id: None, project: project.cloned(), thread: thread.cloned(), title: title.into(), kind: "markdown".into(), content: None, blob: blob(1), inline: false }),
    ))
}

fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let project = w.project(name);
    let compartment = made::<CompartmentId>(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: format!("{name}'s"), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(compartment) }));
    project
}

fn raise_json(asker: &ThreadId, fields: Value) -> Command {
    let mut v = json!({ "thread": asker, "title": "Pick the hero", "context": "The landing page needs a hero picture before Friday's launch." });
    for (k, x) in fields.as_object().unwrap() {
        v[k] = x.clone();
    }
    Command::AskRaise(serde_json::from_value(v).expect("an ask"))
}

fn approve() -> Value {
    json!({ "kind": "approve", "action": "Publish it", "does": "Puts it live.", "where": "The site", "undo": "Take it down." })
}

fn invalid(r: &Rejected) -> String {
    match r {
        Rejected::Invalid { reason } => reason.clone(),
        other => panic!("not invalid: {other:?}"),
    }
}

/// Every kind, placed on the ask, a part and an option, is kept as raised.
#[test]
fn blocks_on_the_ask_a_part_and_an_option_are_kept_as_raised() {
    let mut w = World::new();
    let asker = w.thread(None, "Design the landing page");
    let page = page_in(&mut w, None, Some(&asker), "hero-brief.md");
    let every = json!([
        { "kind": "media", "src": "shots/hero.png", "title": "Hero", "alt": "The hero picture" },
        { "kind": "gallery", "title": "Takes", "items": [{ "src": "shots/a.png" }, { "src": format!("sha256:{}", "a".repeat(64)) }] },
        { "kind": "html_view", "title": "Live", "html": "<h1>Hello</h1>", "height": 400 },
        { "kind": "diff", "path": "src/hero.css", "before": "a { color: red }", "after": "a { color: black }" },
        { "kind": "compare", "layout": "tabs", "items": [
            { "label": "Before", "block": { "kind": "media", "src": "shots/old.png" } },
            { "label": "After", "note": "Tighter", "block": { "kind": "media", "src": "shots/new.png" } }
        ] },
        { "kind": "quote", "text": "Make it bolder.", "author": "Ana", "source": "Slack", "url": "https://example.com/m/1" },
        { "kind": "chart", "spec": { "kind": "bar", "labels": ["Mon", "Tue"], "series": [{ "name": "Visits", "values": [3.0, 5.0] }] } },
        { "kind": "table", "spec": { "columns": [{ "key": "v", "label": "Version" }], "rows": [{ "v": "1" }] } },
        { "kind": "meta", "items": [{ "label": "Size", "value": "1.2 MB" }] },
        { "kind": "link", "url": "https://example.com/brief", "title": "Brief" },
        { "kind": "page", "page": page, "note": "What the hero should say" }
    ]);
    let raised = w.ok(
        World::agent(&asker),
        raise_json(&asker, json!({
            "blocks": every,
            "parts": [
                { "kind": "choice", "question": "Which hero?", "options": [
                    { "id": "a", "label": "Bold", "consequence": "Ships Friday.", "blocks": [{ "kind": "media", "src": "shots/bold.png" }] },
                    { "id": "b", "label": "Calm", "consequence": "Ships Monday." }
                ] },
                { "id": "go", "kind": "approve", "action": "Publish it", "does": "Puts it live.", "where": "The site", "undo": "Take it down.",
                  "blocks": [{ "kind": "diff", "patch": "@@ -1 +1 @@\n-old\n+new" }] }
            ]
        })),
    );
    let ask: AskId = made(&raised);
    let row = w.ask(&ask);
    assert_eq!(row.blocks.len(), 11);
    assert_eq!(serde_json::to_value(&row.blocks).unwrap(), every, "written back as raised");
    let PartSpec::Choice { options, .. } = &row.parts[0].spec else { panic!("a choice") };
    assert_eq!(options[0].blocks.len(), 1);
    assert!(options[1].blocks.is_empty());
    assert_eq!(row.parts[1].blocks[0].kind(), "diff");
    // An ask without blocks writes none, as before.
    let plain: AskId = made(&w.ok(World::agent(&asker), raise_json(&asker, json!({ "title": "Plain", "parts": [approve()] }))));
    let written = serde_json::to_value(w.ask(&plain)).unwrap();
    assert!(written.get("blocks").is_none() && written["parts"][0].get("blocks").is_none(), "{written}");
}

/// An ask, a part and an option written before blocks read as having none.
#[test]
fn asks_written_before_blocks_read_as_before() {
    let mut w = World::new();
    let asker = w.thread(None, "Design the landing page");
    let ask: AskId = made(&w.ok(World::agent(&asker), raise_json(&asker, json!({ "parts": [{ "kind": "choice", "question": "Which?", "options": [{ "id": "a", "label": "A", "consequence": "Goes with A." }, { "id": "b", "label": "B", "consequence": "Goes with B." }] }] }))));
    let mut old = serde_json::to_value(w.ask(&ask)).unwrap();
    old.as_object_mut().unwrap().remove("blocks");
    let back: Ask = serde_json::from_value(old).expect("an older ask reads");
    assert!(back.blocks.is_empty() && back.parts[0].blocks.is_empty());
    let raise: AskRaise = serde_json::from_value(json!({ "title": "Old", "context": "An ask raised the old way, with no blocks.", "parts": [approve()] })).unwrap();
    assert!(raise.blocks.is_empty());
}

#[test]
fn a_wrong_block_is_refused_with_where_and_why() {
    let mut w = World::new();
    let asker = w.thread(None, "Design the landing page");
    let refused = |w: &mut World, fields: Value| invalid(&w.refused(World::agent(&asker), raise_json(&asker, fields)));
    for (fields, why) in [
        (json!({ "blocks": [{ "kind": "media", "src": "" }], "parts": [approve()] }), "the ask's block 1 (media)"),
        (json!({ "blocks": [{ "kind": "media", "src": "https://example.com/a.png" }], "parts": [approve()] }), "never a web address"),
        (json!({ "blocks": [{ "kind": "html_view", "path": "javascript:alert(1)" }], "parts": [approve()] }), "never a web address"),
        (json!({ "blocks": [{ "kind": "html_view", "html": "<p>x</p>", "path": "v.html" }], "parts": [approve()] }), "not both"),
        (json!({ "blocks": [{ "kind": "link", "url": "javascript:alert(1)" }], "parts": [approve()] }), "web address"),
        (json!({ "blocks": [{ "kind": "quote", "text": "x", "url": "data:text/html,x" }], "parts": [approve()] }), "web address"),
        (json!({ "blocks": [{ "kind": "compare", "items": [
            { "label": "A", "block": { "kind": "compare", "items": [] } },
            { "label": "B", "block": { "kind": "link", "url": "https://a.b" } }
        ] }], "parts": [approve()] }), "another comparison"),
        (json!({ "parts": [{ "kind": "approve", "action": "Go", "does": "x", "where": "y", "undo": "z", "blocks": [{ "kind": "diff" }] }] }), "part 1's block 1 (diff)"),
        (json!({ "parts": [{ "kind": "choice", "question": "Which?", "options": [
            { "id": "a", "label": "A", "consequence": "Goes with A.", "blocks": [{ "kind": "meta", "items": [] }] }, { "id": "b", "label": "B", "consequence": "Goes with B." }
        ] }] }), "part 1's option 1 block 1 (meta)"),
        (json!({ "blocks": (0..13).map(|_| json!({ "kind": "link", "url": "https://a.b" })).collect::<Vec<_>>(), "parts": [approve()] }), "at most 12"),
        (json!({ "blocks": [{ "kind": "html_view", "html": "x".repeat(260 * 1024) }], "parts": [approve()] }), "256 KiB"),
    ] {
        let said = refused(&mut w, fields.clone());
        assert!(said.contains(why), "{why} not in {said}");
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing raised");
}

/// A page shown in a block, anywhere in an ask, is one the raiser sees: a
/// sealed one is no page, as a missing one is.
#[test]
fn a_page_shown_in_a_block_is_seen_by_the_raiser_or_no_page() {
    let mut w = World::new();
    let sealed = sealed_project(&mut w, "Client A");
    let secret = page_in(&mut w, Some(&sealed), None, "secret.md");
    let loose = w.thread(None, "Open, outside projects");
    let missing = PageId::parse(&format!("pag_{}", ulid::Ulid::from_parts(START as u64, 77))).unwrap();
    let not_found = |r: &Rejected| matches!(r, Rejected::NotFound { row } if row.kind == RowKind::Page);
    for page in [&secret, &missing] {
        let shown = json!({ "kind": "page", "page": page });
        let compare = json!({ "kind": "compare", "items": [{ "label": "A", "block": shown }, { "label": "B", "block": { "kind": "link", "url": "https://a.b" } }] });
        for fields in [
            json!({ "blocks": [shown], "parts": [approve()] }),
            json!({ "blocks": [compare], "parts": [approve()] }),
            json!({ "parts": [{ "kind": "approve", "action": "Go", "does": "x", "where": "y", "undo": "z", "blocks": [shown] }] }),
            json!({ "parts": [{ "kind": "choice", "question": "Which?", "options": [{ "id": "a", "label": "A", "consequence": "Goes with A.", "blocks": [shown] }, { "id": "b", "label": "B", "consequence": "Goes with B." }] }] }),
        ] {
            let r = w.refused(World::agent(&loose), raise_json(&loose, fields.clone()));
            assert!(not_found(&r), "{fields}: {r:?}");
        }
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty());
}

/// A page shown in a block is told with its open notes, and its id, when
/// the ask is answered.
#[test]
fn a_page_shown_in_a_block_is_told_with_its_open_notes() {
    let mut w = World::new();
    let member = w.member();
    let asker = w.thread(None, "Write the plan");
    let page = page_in(&mut w, None, Some(&asker), "plan.md");
    let noted: NoteId = made(&w.ok(member.clone(), Command::NoteAdd(NoteAdd { retention_sources: Default::default(), id: None, page: page.clone(), version: None, anchor: String::new(), kind: NoteKind::Text, body: "Name the owner.".into() })));
    let ask: AskId = made(&w.ok(
        World::agent(&asker),
        raise_json(&asker, json!({ "title": "Send the plan", "blocks": [{ "kind": "compare", "items": [
            { "label": "Plan", "block": { "kind": "page", "page": page } },
            { "label": "Brief", "block": { "kind": "link", "url": "https://example.com/brief" } }
        ] }], "parts": [approve()] })),
    ));
    w.ok(member, Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part: "p1".into(), value: AnswerValue::No, note: String::new(), through: "web".into(), expect_rev: None }));
    let told = w
        .store
        .find::<Thread>(asker.as_str())
        .unwrap()
        .unwrap()
        .queued
        .iter()
        .rev()
        .find(|m| m.id.starts_with(pill_record::TOLD))
        .map(|m| m.text.clone())
        .expect("the asker is told");
    assert!(told.contains(&format!("1 open note on the page “plan.md” ({page}):")), "{told}");
    assert!(told.contains(&format!("[{noted}] v1, the whole page: Name the owner.")), "{told}");
    assert_eq!(told.matches("open note on the page").count(), 1, "told once: {told}");
}

/// Two threads that draft to one person, close together, as `drafts.rs`'s desk.
fn draft_desk() -> (World, ThreadId, ThreadId) {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let press = w.role("press", |role| role.drafts_outward = true);
    let writer = w.thread_in(&launch, &press, "The announcement");
    let billing = w.thread_in(&launch, &press, "The invoice");
    (w, writer, billing)
}

fn draft_to_dana(thread: &ThreadId, text: &str, ask_blocks: Value, part_blocks: Value) -> Command {
    raise_json(
        thread,
        json!({
            "title": "To send",
            "blocks": ask_blocks,
            "parts": [{ "kind": "draft", "recipient": "Dana Reyes", "text": text, "blocks": part_blocks }],
        }),
    )
}

fn raised_ask(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("{other:?}"),
    }
}

/// A draft showing blocks on the ask itself is never folded into another
/// draft to the same person, nor another into it: its blocks are never lost.
#[test]
fn a_draft_with_blocks_on_its_ask_is_never_merged() {
    let (mut w, writer, billing) = draft_desk();
    let preview = json!([{ "kind": "html_view", "title": "The email", "html": "<p>The launch is on the 4th.</p>" }]);
    let first = raised_ask(&w.ok(World::agent(&writer), draft_to_dana(&writer, "The launch is on the 4th.", preview.clone(), json!([]))));
    w.pass(60_000);
    let second = raised_ask(&w.ok(World::agent(&billing), draft_to_dana(&billing, "Your invoice is attached.", json!([]), json!([]))));
    assert_ne!(second.id, first.id, "a plain draft does not join an ask showing blocks");
    w.pass(60_000);
    let third = raised_ask(&w.ok(World::agent(&writer), draft_to_dana(&writer, "One more thing.", preview, json!([]))));
    assert_ne!(third.id, second.id, "a draft showing blocks does not join a plain one");
    assert_eq!(third.blocks.len(), 1, "its blocks kept");
    let kept = w.store.all::<Ask>().unwrap().into_iter().find(|a| a.id == first.id).unwrap();
    assert_eq!((kept.parts.len(), kept.blocks.len()), (1, 1), "the first stays as raised");
}

/// Drafts with blocks on their parts merge as before, each part keeping its
/// own; but never when, together, they would show more than one ask may.
#[test]
fn drafts_with_part_blocks_merge_within_the_bounds_and_keep_them() {
    let (mut w, writer, billing) = draft_desk();
    let link = |url: &str| json!([{ "kind": "link", "url": url, "title": "The brief" }]);
    let first = raised_ask(&w.ok(World::agent(&writer), draft_to_dana(&writer, "The launch is on the 4th.", json!([]), link("https://example.com/launch"))));
    w.pass(60_000);
    let joined = raised_ask(&w.ok(World::agent(&billing), draft_to_dana(&billing, "Your invoice is attached.", json!([]), link("https://example.com/invoice"))));
    assert_eq!(joined.id, first.id, "merged");
    assert_eq!(joined.parts.len(), 2);
    let urls: Vec<String> = joined.parts.iter().map(|p| serde_json::to_value(&p.blocks).unwrap()[0]["url"].as_str().unwrap().to_owned()).collect();
    assert_eq!(urls, ["https://example.com/launch", "https://example.com/invoice"], "each part keeps its blocks");

    // 48 pictures on one draft's part; one more on the next would be 49 together.
    let (mut w, writer, billing) = draft_desk();
    let gallery = |at: usize| json!({ "kind": "gallery", "items": (0..12).map(|i| json!({ "src": format!("shots/{at}-{i}.png") })).collect::<Vec<_>>() });
    let full = json!([{ "kind": "compare", "items": (0..4).map(|n| json!({ "label": format!("Take {n}"), "block": gallery(n) })).collect::<Vec<_>>() }]);
    let first = raised_ask(&w.ok(World::agent(&writer), draft_to_dana(&writer, "The launch is on the 4th.", json!([]), full)));
    w.pass(60_000);
    let apart = raised_ask(&w.ok(World::agent(&billing), draft_to_dana(&billing, "Your invoice is attached.", json!([]), json!([{ "kind": "media", "src": "shots/invoice.png" }]))));
    assert_ne!(apart.id, first.id, "too much together: raised on its own");
    let kept = w.store.all::<Ask>().unwrap().into_iter().find(|a| a.id == first.id).unwrap();
    assert_eq!(kept.parts.len(), 1, "the first is as raised");
}
