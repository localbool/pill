//! Notes on a page: added to a version by the member or a thread that may
//! write the page, open until a later version addresses them, and read
//! back with who, when, which version and how.
//!
//! Run with `cargo test -p pill-record --test deliverables page_notes::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, SqliteStore};

fn blob(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

fn page_in(w: &mut World, actor: Actor, project: Option<&ProjectId>, thread: Option<&ThreadId>) -> PageId {
    made(&w.ok(
        actor,
        Command::PageCreate(PageCreate {
            retention_sources: Default::default(),
            id: None,
            project: project.cloned(),
            thread: thread.cloned(),
            title: "launch-plan.md".into(),
            kind: "markdown".into(),
            content: None,
            blob: blob(1),
            inline: false,
        }),
    ))
}

fn add_version(w: &mut World, actor: Actor, page: &PageId, n: u8) {
    w.ok(
        actor,
        Command::PageAddVersion(PageAddVersion {
            retention_sources: Default::default(),
            page: page.clone(),
            content: None,
            blob: blob(n),
        }),
    );
}

fn note(page: &PageId, version: u32, kind: NoteKind, anchor: &str, body: &str) -> Command {
    Command::NoteAdd(NoteAdd {
        retention_sources: Default::default(),
        id: None,
        page: page.clone(),
        version: (version != 0).then_some(version),
        anchor: anchor.into(),
        kind,
        body: body.into(),
    })
}

fn address(note: &NoteId, version: Option<u32>, how: &str) -> Command {
    Command::NoteAddress(NoteAddress {
        retention_sources: Default::default(),
        note: note.clone(),
        version,
        how: how.into(),
        outcome: NoteAddressOutcome::Addressed,
    })
}

fn dismiss(note: &NoteId, version: Option<u32>, how: &str) -> Command {
    Command::NoteAddress(NoteAddress {
        retention_sources: Default::default(),
        note: note.clone(),
        version,
        how: how.into(),
        outcome: NoteAddressOutcome::Dismissed,
    })
}

fn is_not_found(rejected: &Rejected) -> bool {
    matches!(rejected, Rejected::NotFound { .. })
}

fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let project = w.project(name);
    let compartment = made::<CompartmentId>(&w.ok(
        w.member(),
        Command::CompartmentCreate(CompartmentCreate { id: None, name: format!("{name}'s"), sealed: true }),
    ));
    w.ok(
        w.member(),
        Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(compartment) }),
    );
    project
}

/// A helper of `root`, started by the member, in `project` or outside any.
fn helper_of(w: &mut World, root: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

fn note_row(w: &World, id: &NoteId) -> Note {
    w.store.find::<Note>(id.as_str()).unwrap().expect("the note")
}

fn is_invalid(rejected: &Rejected) -> bool {
    matches!(rejected, Rejected::Invalid { .. })
}

fn is_not_allowed(rejected: &Rejected) -> bool {
    matches!(rejected, Rejected::NotAllowed { .. })
}

#[test]
fn note_commands_are_built() {
    let built = pill_record::built();
    assert!(built.contains(&"note.add") && built.contains(&"note.address"));
    assert!(!pill_record::NOT_YET.contains(&"note.add"));
    assert!(!pill_record::NOT_YET.contains(&"note.address"));
}

#[test]
fn the_member_and_a_thread_note_a_page_and_a_later_version_addresses_it() {
    let mut w = World::new();
    let project = w.project("Launch");
    let writer = w.thread(Some(&project), "Write the plan");
    let page = page_in(&mut w, World::agent(&writer), None, None);
    let row: Page = w.store.find(page.as_str()).unwrap().unwrap();
    assert_eq!((row.project.as_ref(), row.thread.as_ref()), (Some(&project), Some(&writer)));

    // The member highlights a line on version 1.
    w.pass(MINUTE);
    let applied = w.ok(w.member(), note(&page, 1, NoteKind::Highlight, r#"{"from":12,"to":40}"#, "  Say which week.  "));
    assert_eq!(events_of(&applied.events, EventKind::NoteAdded).len(), 1);
    let by_member: NoteId = made(&applied);
    let n = note_row(&w, &by_member);
    assert_eq!(n.page, page);
    assert_eq!(n.version, 1);
    assert_eq!(n.kind, NoteKind::Highlight);
    assert_eq!(n.anchor, r#"{"from":12,"to":40}"#, "the anchor is kept as given");
    assert_eq!(n.body, "Say which week.", "the body is trimmed");
    assert_eq!(n.state, NoteState::Open);
    assert_eq!(n.by, Some(w.member()));
    assert_eq!(n.at, w.now);
    assert_eq!((n.project.as_ref(), n.thread.as_ref()), (Some(&project), Some(&writer)));
    assert!(n.addressed.is_none() && n.item.is_none());

    // Another thread of the project notes it too; version 0 is the newest.
    let reviewer = w.thread(Some(&project), "Review the plan");
    let by_thread: NoteId = made(&w.ok(World::agent(&reviewer), note(&page, 0, NoteKind::Text, "", "Name the owner of each step.")));
    let n = note_row(&w, &by_thread);
    assert_eq!((n.version, n.by.clone()), (1, Some(World::agent(&reviewer))));

    // A drawing needs only where it is.
    let drawn: NoteId = made(&w.ok(w.member(), note(&page, 1, NoteKind::Draw, r#"{"path":"M0 0L10 10"}"#, "")));
    assert_eq!(note_row(&w, &drawn).body, "");

    // The writer puts out version 2 and addresses the notes in it.
    w.pass(MINUTE);
    add_version(&mut w, World::agent(&writer), &page, 2);
    let applied = w.ok(World::agent(&writer), address(&by_member, Some(2), "  Week 3, in the first line.  "));
    assert_eq!(applied.output, Output::Done);
    assert_eq!(events_of(&applied.events, EventKind::NoteAddressed).len(), 1);
    let n = note_row(&w, &by_member);
    assert_eq!(n.state, NoteState::Addressed);
    assert_eq!(n.version, 1, "a note stays on the version it was added to");
    assert_eq!(
        n.addressed,
        Some(NoteAddressing {
            by: World::agent(&writer),
            at: w.now,
            version: 2,
            how: "Week 3, in the first line.".into(),
        })
    );

    // Left out, the version that addresses it is the newest.
    w.ok(w.member(), address(&by_thread, None, ""));
    let n = note_row(&w, &by_thread);
    assert_eq!(n.addressed.as_ref().map(|a| (a.version, a.how.as_str())), Some((2, "")));
    assert_eq!(note_row(&w, &drawn).state, NoteState::Open, "an unaddressed note stays open");
}

#[test]
fn a_note_is_refused_on_no_page_no_version_or_with_nothing_to_say() {
    let mut w = World::new();
    let member = w.member();
    let project = w.project("Launch");
    let page = page_in(&mut w, member.clone(), Some(&project), None);

    let missing = PageId::parse(&format!("pag_{}", ulid::Ulid::from_parts(START as u64, 7))).unwrap();
    assert!(matches!(w.refused(w.member(), note(&missing, 1, NoteKind::Text, "", "Hello")), Rejected::NotFound { .. }));
    assert!(is_invalid(&w.refused(w.member(), note(&page, 2, NoteKind::Text, "", "On a version not there"))));
    assert!(is_invalid(&w.refused(w.member(), note(&page, 1, NoteKind::Text, "", ""))));
    assert!(is_invalid(&w.refused(w.member(), note(&page, 1, NoteKind::Voice, "", " \n\t "))));
    assert!(is_invalid(&w.refused(w.member(), note(&page, 1, NoteKind::Highlight, "", "Where?"))), "a highlight needs its anchor");
    assert!(is_invalid(&w.refused(w.member(), note(&page, 1, NoteKind::Highlight, "{\"from\":1}", "  "))));
    assert!(is_invalid(&w.refused(w.member(), note(&page, 1, NoteKind::Draw, "  ", ""))), "a drawing needs its anchor");
    assert!(w.store.all::<Note>().unwrap().is_empty(), "nothing refused was kept");
    // What a note says is as long as the member makes it: many paragraphs
    // past 25,000 characters, kept whole.
    let long = (0..1_000).map(|n| format!("Paragraph {n}: shorter, please.")).collect::<Vec<_>>().join("\n\n");
    assert!(long.len() > 25_000);
    let kept: NoteId = made(&w.ok(w.member(), note(&page, 1, NoteKind::Text, "", &long)));
    assert_eq!(note_row(&w, &kept).body, long);
}

#[test]
fn a_thread_notes_and_addresses_only_pages_it_may_write() {
    let mut w = World::new();
    let launch = w.project("Launch");
    let billing = w.project("Billing");
    let writer = w.thread(Some(&launch), "Write the plan");
    let outsider = w.thread(Some(&billing), "Fix invoices");
    let loose = w.thread(None, "On its own");
    let page = page_in(&mut w, World::agent(&writer), None, None);

    assert!(is_not_allowed(&w.refused(World::agent(&outsider), note(&page, 1, NoteKind::Text, "", "From another project"))));
    assert!(is_not_allowed(&w.refused(World::agent(&loose), note(&page, 1, NoteKind::Text, "", "From no project"))));

    let open: NoteId = made(&w.ok(w.member(), note(&page, 1, NoteKind::Text, "", "Shorter, please.")));
    add_version(&mut w, World::agent(&writer), &page, 2);
    assert!(is_not_allowed(&w.refused(World::agent(&outsider), address(&open, Some(2), "Done"))));
    assert_eq!(note_row(&w, &open).state, NoteState::Open);

    // A thread outside any project notes its own thread's page.
    let own = page_in(&mut w, World::agent(&loose), None, None);
    w.ok(World::agent(&loose), note(&own, 1, NoteKind::Text, "", "A note to itself."));
}

#[test]
fn addressing_needs_a_version_at_least_the_notes_and_is_done_once() {
    let mut w = World::new();
    let member = w.member();
    let project = w.project("Launch");
    let page = page_in(&mut w, member.clone(), Some(&project), None);
    add_version(&mut w, member.clone(), &page, 2);
    let on_two: NoteId = made(&w.ok(w.member(), note(&page, 2, NoteKind::Text, "", "Add the dates.")));

    let missing = NoteId::parse(&format!("not_{}", ulid::Ulid::from_parts(START as u64, 9))).unwrap();
    assert!(matches!(w.refused(w.member(), address(&missing, None, "")), Rejected::NotFound { .. }));
    assert!(is_invalid(&w.refused(w.member(), address(&on_two, Some(1), "Older than the note"))));
    assert!(is_invalid(&w.refused(w.member(), address(&on_two, Some(3), "No such version"))));
    assert_eq!(note_row(&w, &on_two).state, NoteState::Open);

    add_version(&mut w, member.clone(), &page, 3);
    // How it was addressed is of any length too: kept whole.
    let how = (0..400).map(|n| format!("Step {n}: added the dates.")).collect::<Vec<_>>().join("\n");
    assert!(how.len() > 8 * 1024);
    let long_one: NoteId = made(&w.ok(w.member(), note(&page, 2, NoteKind::Text, "", "And the venues.")));
    w.ok(w.member(), address(&long_one, Some(3), &how));
    assert_eq!(note_row(&w, &long_one).addressed.as_ref().map(|a| a.how.as_str()), Some(how.as_str()));
    w.ok(w.member(), address(&on_two, Some(3), "Dates added."));
    let first = note_row(&w, &on_two);
    let rev = w.store.revision();

    // Asked again, however it is asked, the first addressing stands.
    w.pass(MINUTE);
    for again in [address(&on_two, Some(3), "Dates added."), address(&on_two, None, "Something else")] {
        let applied = w.ok(w.member(), again);
        assert!(matches!(applied.output, Output::Skipped { .. }), "{:?}", applied.output);
        assert!(events_of(&applied.events, EventKind::NoteAddressed).is_empty());
    }
    assert_eq!(note_row(&w, &on_two), first);
    assert_eq!(w.store.revision(), rev, "a skipped addressing changes nothing");
}

#[test]
fn a_note_command_told_twice_is_answered_once() {
    let mut w = World::new();
    let member = w.member();
    let project = w.project("Launch");
    let page = page_in(&mut w, member.clone(), Some(&project), None);
    let envelope = w.envelope(w.member(), note(&page, 1, NoteKind::Text, "", "Once."));
    let first = w.store.apply(&envelope, w.now).unwrap();
    let again = w.store.apply(&envelope, w.now + MINUTE).unwrap();
    assert!(!first.replayed && again.replayed);
    assert_eq!(first.output, again.output);
    assert_eq!(w.store.all::<Note>().unwrap().len(), 1);

    let id: NoteId = made(&first);
    add_version(&mut w, member.clone(), &page, 2);
    let envelope = w.envelope(w.member(), address(&id, None, "Twice told"));
    let first = w.store.apply(&envelope, w.now).unwrap();
    let rev = w.store.revision();
    let again = w.store.apply(&envelope, w.now + MINUTE).unwrap();
    assert!(again.replayed && first.output == again.output);
    assert_eq!(w.store.revision(), rev);
}

#[test]
fn the_same_commands_on_two_stores_give_the_same_notes() {
    // Every id is given, so two records told the same commands at the same
    // times hold the same notes.
    fn run() -> Vec<Note> {
        let mut w = World::with(SqliteStore::in_memory().unwrap());
        let member = w.member();
        let project = w.project("Launch");
        let page = PageId::parse(&format!("pag_{}", ulid::Ulid::from_parts(START as u64, 1))).unwrap();
        w.ok(
            w.member(),
            Command::PageCreate(PageCreate {
                retention_sources: Default::default(),
                id: Some(page.clone()),
                project: Some(project),
                thread: None,
                title: "plan.md".into(),
                kind: "markdown".into(),
                content: None,
                blob: blob(1),
                inline: false,
            }),
        );
        let mut ids = Vec::new();
        for n in 0..3u128 {
            let id = NoteId::parse(&format!("not_{}", ulid::Ulid::from_parts(START as u64, 100 + n))).unwrap();
            w.pass(MINUTE);
            w.ok(
                w.member(),
                Command::NoteAdd(NoteAdd { retention_sources: Default::default(), id: Some(id.clone()), page: page.clone(), version: Some(1), anchor: format!("line {n}"), kind: NoteKind::Text, body: format!("Note {n}") }),
            );
            ids.push(id);
        }
        add_version(&mut w, member.clone(), &page, 2);
        w.ok(w.member(), address(&ids[1], None, "Fixed"));
        let mut notes = w.store.all::<Note>().unwrap();
        notes.sort_by(|a, b| a.id.cmp(&b.id));
        notes
    }
    let (one, two) = (run(), run());
    // The owner's and the project's ids are made fresh by each store:
    // compare the notes without them.
    let strip = |notes: Vec<Note>| {
        notes
            .into_iter()
            .map(|n| Note {
                project: None,
                by: n.by.map(|_| Actor::Hub),
                addressed: n.addressed.map(|a| NoteAddressing { by: Actor::Hub, ..a }),
                ..n
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(strip(one), strip(two));
}

#[test]
fn a_note_kept_before_who_and_when_were_kept_still_reads() {
    // A row as an older record wrote it: no `by`, `at`, `project`,
    // `thread` or `addressed`.
    let page = format!("pag_{}", ulid::Ulid::from_parts(START as u64, 1));
    let id = format!("not_{}", ulid::Ulid::from_parts(START as u64, 2));
    let old = serde_json::json!({
        "id": id, "page": page, "version": 1, "anchor": "", "kind": "text", "body": "Old",
        "state": "addressed", "item": null, "rev": 4, "created_rev": 3
    });
    let row: Note = serde_json::from_value(old).expect("an older note reads");
    assert_eq!((row.by.clone(), row.at, row.addressed.clone()), (None, 0, None));
    // And one written now leaves out what it does not have.
    let written = serde_json::to_value(Note { body: "New".into(), ..row }).unwrap();
    for gone in ["by", "project", "thread", "addressed"] {
        assert!(written.get(gone).is_none(), "{gone} is left out");
    }
}

#[test]
fn a_note_is_seen_added_and_addressed_where_its_page_is_seen() {
    let mut w = World::new();
    let member = w.member();
    let sealed = sealed_project(&mut w, "Client A");
    let open = w.project("Engineering");
    let root = w.thread(Some(&sealed), "Client A audit");
    let helper = helper_of(&mut w, &root, None, "Looks a thing up");
    let eng = w.thread(Some(&open), "Gateway work");
    let straddler = helper_of(&mut w, &root, Some(&open), "Straddles");
    let loose = w.thread(None, "Open, outside projects");

    let helpers_page = page_in(&mut w, member.clone(), None, Some(&helper));
    let sealed_page = page_in(&mut w, member.clone(), Some(&sealed), None);
    let open_page = page_in(&mut w, member.clone(), Some(&open), None);
    let eng_page = page_in(&mut w, member.clone(), Some(&open), Some(&eng));

    // An open thread does not see the sealed helper's page: no such page.
    assert!(is_not_found(&w.refused(World::agent(&loose), note(&helpers_page, 0, NoteKind::Text, "", "Peek"))));
    assert!(is_not_found(&w.refused(World::agent(&eng), note(&sealed_page, 0, NoteKind::Text, "", "Peek"))));
    // Inside the compartment: the helper notes its own page, the root its
    // project's, and each addresses its note.
    let own: NoteId = made(&w.ok(World::agent(&helper), note(&helpers_page, 0, NoteKind::Text, "", "Check the totals.")));
    let audit: NoteId = made(&w.ok(World::agent(&root), note(&sealed_page, 0, NoteKind::Text, "", "Cite the invoice.")));
    w.ok(World::agent(&helper), dismiss(&own, None, "Totals match."));
    add_version(&mut w, member.clone(), &sealed_page, 2);
    w.ok(World::agent(&root), address(&audit, None, "Cited."));
    // A straddler sees neither side: an open project's page, with a thread
    // or without, is no page to it.
    assert!(is_not_found(&w.refused(World::agent(&straddler), note(&open_page, 0, NoteKind::Text, "", "Here?"))));
    assert!(is_not_found(&w.refused(World::agent(&straddler), note(&eng_page, 0, NoteKind::Text, "", "Here?"))));
    assert!(is_not_found(&w.refused(World::agent(&straddler), note(&sealed_page, 0, NoteKind::Text, "", "Here?"))));
    // An open thread notes the open project's pages; its note is no note
    // to a sealed thread.
    let open_note: NoteId = made(&w.ok(World::agent(&eng), note(&open_page, 0, NoteKind::Text, "", "Fine")));
    w.ok(World::agent(&eng), note(&eng_page, 0, NoteKind::Text, "", "Fine too"));
    assert!(is_not_found(&w.refused(World::agent(&root), address(&open_note, None, ""))));
    assert!(is_not_found(&w.refused(World::agent(&straddler), dismiss(&open_note, None, ""))));
    assert_eq!(note_row(&w, &open_note).state, NoteState::Open);
}

#[test]
fn a_removed_threads_page_is_no_page_to_another_thread() {
    let mut w = World::new();
    let member = w.member();
    let project = w.project("Launch");
    let writer = w.thread(Some(&project), "Write the plan");
    let reviewer = w.thread(Some(&project), "Review the plan");
    let page = page_in(&mut w, World::agent(&writer), None, None);
    let open: NoteId = made(&w.ok(World::agent(&reviewer), note(&page, 0, NoteKind::Text, "", "Before it went")));
    w.ok(member.clone(), Command::ThreadRemove(OnThread { thread: writer.clone() }.into()));
    assert!(is_not_found(&w.refused(World::agent(&reviewer), note(&page, 0, NoteKind::Text, "", "After it went"))));
    assert!(is_not_found(&w.refused(World::agent(&reviewer), address(&open, None, ""))));
    // The member still reaches it.
    w.ok(member, dismiss(&open, None, "Its writer is gone."));
    assert_eq!(note_row(&w, &open).state, NoteState::Dismissed);
}

#[test]
fn an_archived_projects_page_takes_no_note() {
    let mut w = World::new();
    let member = w.member();
    let project = w.project("Launch");
    let page = page_in(&mut w, member.clone(), Some(&project), None);
    let open: NoteId = made(&w.ok(member.clone(), note(&page, 0, NoteKind::Text, "", "Before the archive")));
    w.ok(member.clone(), Command::ProjectArchive(OnProject { project: project.clone() }));
    assert!(matches!(w.refused(member.clone(), note(&page, 0, NoteKind::Text, "", "After")), Rejected::Conflict { .. }));
    assert!(matches!(w.refused(member.clone(), address(&open, None, "")), Rejected::Conflict { .. }));
    assert!(matches!(w.refused(member, dismiss(&open, None, "")), Rejected::Conflict { .. }));
    assert_eq!(note_row(&w, &open).state, NoteState::Open);
}

#[test]
fn an_anchor_and_a_page_have_their_limits() {
    let mut w = World::new();
    let member = w.member();
    let project = w.project("Launch");
    let page = page_in(&mut w, member.clone(), Some(&project), None);
    let at_most = "a".repeat(64 * 1024);
    let first: NoteId = made(&w.ok(member.clone(), note(&page, 0, NoteKind::Draw, &at_most, "")));
    assert!(is_invalid(&w.refused(member.clone(), note(&page, 0, NoteKind::Draw, &format!("{at_most}a"), ""))));
    for n in 1..200 {
        w.ok(member.clone(), note(&page, 0, NoteKind::Text, "", &format!("Note {n}")));
    }
    assert_eq!(w.store.notes_of(page.as_str()).unwrap().len(), 200);
    // Two hundred open: one more is refused, as its words say.
    let full = w.refused(member.clone(), note(&page, 0, NoteKind::Text, "", "One too many"));
    assert!(is_invalid(&full), "{full:?}");
    assert!(full.to_string().contains("200 open notes: address or dismiss some"), "{full}");
    // Addressing one frees its place, in the next version's loop.
    add_version(&mut w, member.clone(), &page, 2);
    w.ok(member.clone(), address(&first, None, "Redrawn"));
    w.ok(member.clone(), note(&page, 0, NoteKind::Text, "", "On version 2"));
    assert!(is_invalid(&w.refused(member.clone(), note(&page, 0, NoteKind::Text, "", "Full again"))));
    // Another page is not full.
    let other = page_in(&mut w, member.clone(), Some(&project), None);
    w.ok(member, note(&other, 0, NoteKind::Text, "", "Room here"));
    assert_eq!(w.store.notes_of(other.as_str()).unwrap().len(), 1);
}

#[test]
fn a_page_holds_at_most_a_thousand_notes_in_all() {
    let mut w = World::new();
    let member = w.member();
    let project = w.project("Launch");
    let page = page_in(&mut w, member.clone(), Some(&project), None);
    // Five rounds of two hundred, each dismissed before the next.
    for round in 0..5 {
        let mut ids: Vec<NoteId> = Vec::new();
        for n in 0..200 {
            ids.push(made(&w.ok(member.clone(), note(&page, 0, NoteKind::Text, "", &format!("Round {round}, note {n}")))));
        }
        if round < 4 {
            for id in &ids {
                w.ok(member.clone(), dismiss(id, None, ""));
            }
        }
    }
    assert_eq!(w.store.notes_of(page.as_str()).unwrap().len(), 1000);
    // Room for open ones would not help: the page is full for good.
    let open: Vec<NoteId> = w.store.notes_of(page.as_str()).unwrap().into_iter().filter(|n| n.state == NoteState::Open).map(|n| n.id).collect();
    w.ok(member.clone(), dismiss(&open[0], None, ""));
    let full = w.refused(member, note(&page, 0, NoteKind::Text, "", "The thousand and first"));
    assert!(is_invalid(&full), "{full:?}");
    assert!(full.to_string().contains("1000 notes in total: put out a new page"), "{full}");
}

#[test]
fn a_pages_notes_are_found_through_the_index_on_their_page() {
    let dir = std::env::temp_dir().join(format!("pill-page-notes-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let member = w.member();
    let project = w.project("Launch");
    let page = page_in(&mut w, member.clone(), Some(&project), None);
    w.ok(member, note(&page, 0, NoteKind::Text, "", "Indexed"));
    assert_eq!(w.store.notes_of(page.as_str()).unwrap().len(), 1);
    // The text `store.notes_of` and `note.add`'s counts make, read through the index.
    let planned = |conn: &rusqlite::Connection| {
        for cond in ["json_extract(body, '$.page') = ?1", "json_extract(body, '$.page') = ?1 AND json_extract(body, '$.state') = 'open'"] {
            let sql = format!("EXPLAIN QUERY PLAN SELECT body FROM r_note WHERE gone = 0 AND ({cond})");
            let mut stmt = conn.prepare(&sql).unwrap();
            let plan: Vec<String> = stmt.query_map([page.as_str()], |row| row.get::<_, String>(3)).unwrap().collect::<Result<_, _>>().unwrap();
            let plan = plan.join("; ");
            assert!(plan.contains("USING INDEX r_note_j0"), "{cond}: {plan}");
        }
    };
    let conn = rusqlite::Connection::open(&path).unwrap();
    planned(&conn);
    // A record from before the index: opened again, it has it, with no table changed.
    conn.execute_batch("DROP INDEX r_note_j0").unwrap();
    let gone: i64 = conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'r_note_j0'", [], |r| r.get(0)).unwrap();
    assert_eq!(gone, 0);
    drop(conn);
    drop(w);
    let again = SqliteStore::open(&path).unwrap();
    assert_eq!(again.notes_of(page.as_str()).unwrap().len(), 1, "every note still there");
    let conn = rusqlite::Connection::open(&path).unwrap();
    planned(&conn);
    drop(conn);
    drop(again);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_note_is_dismissed_without_a_new_version_and_once() {
    let mut w = World::new();
    let member = w.member();
    let project = w.project("Launch");
    let writer = w.thread(Some(&project), "Write the plan");
    let page = page_in(&mut w, World::agent(&writer), None, None);
    let wontfix: NoteId = made(&w.ok(member.clone(), note(&page, 1, NoteKind::Text, "", "Use another font.")));
    let open: NoteId = made(&w.ok(member.clone(), note(&page, 1, NoteKind::Text, "", "Fix the date.")));

    // Dismissed on version 1, the only one: no new version needed.
    w.pass(MINUTE);
    let applied = w.ok(World::agent(&writer), dismiss(&wontfix, Some(0), "  The brand font stays.  "));
    assert_eq!(applied.output, Output::Done);
    let told = events_of(&applied.events, EventKind::NoteAddressed);
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].detail["outcome"], "dismissed", "{:?}", told[0].detail);
    let n = note_row(&w, &wontfix);
    assert_eq!(n.state, NoteState::Dismissed);
    assert_eq!(
        n.addressed,
        Some(NoteAddressing { by: World::agent(&writer), at: w.now, version: 1, how: "The brand font stays.".into() })
    );
    assert_eq!(note_row(&w, &open).state, NoteState::Open);
    let open_count = w.store.notes_of(page.as_str()).unwrap().iter().filter(|n| n.state == NoteState::Open).count();
    assert_eq!(open_count, 1, "a dismissed note is not open");

    // Re-dismissed or addressed after, it is skipped and stands.
    let rev = w.store.revision();
    add_version(&mut w, World::agent(&writer), &page, 2);
    let rev_after_version = w.store.revision();
    assert!(rev_after_version > rev);
    for again in [dismiss(&wontfix, None, "Again"), address(&wontfix, Some(2), "Changed my mind")] {
        let applied = w.ok(member.clone(), again);
        assert!(matches!(&applied.output, Output::Skipped { reason } if reason.contains("dismissed")), "{:?}", applied.output);
    }
    assert_eq!(note_row(&w, &wontfix), n);
    assert_eq!(w.store.revision(), rev_after_version);

    // An explicit version must be there and not older than the note.
    let on_two: NoteId = made(&w.ok(member.clone(), note(&page, 2, NoteKind::Text, "", "Shorter.")));
    assert!(is_invalid(&w.refused(member.clone(), dismiss(&on_two, Some(1), ""))));
    assert!(is_invalid(&w.refused(member.clone(), dismiss(&on_two, Some(9), ""))));
    w.ok(member.clone(), dismiss(&on_two, Some(2), ""));
    // The event carries no note's words, and `addressed` is the default.
    let added = w.ok(member.clone(), note(&page, 0, NoteKind::Highlight, "{\"line\":1}", "A secret of the body"));
    let data = &events_of(&added.events, EventKind::NoteAdded)[0].detail;
    assert!(data.get("body").is_none() && data.get("anchor").is_none(), "{data}");
    assert_eq!(data["version"], 2);
    let id: NoteId = made(&added);
    let addressed: NoteAddress = serde_json::from_value(serde_json::json!({ "note": id })).unwrap();
    assert_eq!(addressed.outcome, NoteAddressOutcome::Addressed);
    let applied = w.ok(member, Command::NoteAddress(addressed));
    assert_eq!(events_of(&applied.events, EventKind::NoteAddressed)[0].detail["outcome"], "addressed");
}

// -------------------------------------------- the asker told open notes

/// What the hub last queued on a thread to tell it, if anything.
fn told(w: &World, thread: &ThreadId) -> Option<String> {
    w.store
        .find::<Thread>(thread.as_str())
        .unwrap()
        .unwrap()
        .queued
        .iter()
        .rev()
        .find(|m| m.id.starts_with(pill_record::TOLD) && matches!(m.by, Actor::Hub))
        .map(|m| m.text.clone())
}

/// One ask's part of what a thread is told: the hub puts every tell waiting
/// on the thread in one message ("What happened:"), one entry each.
fn told_about<'a>(message: &'a str, title: &str) -> &'a str {
    let start = message.rfind(&format!("your ask \u{201c}{title}\u{201d}")).unwrap_or_else(|| panic!("nothing told of {title}: {message}"));
    let rest = &message[start..];
    match rest.find("\n- ") {
        Some(end) => &rest[..end],
        None => rest,
    }
}

/// An ask a thread raises, from JSON: `parts` and `attachments` as the tool takes them.
fn raise(w: &mut World, asker: &ThreadId, title: &str, parts: serde_json::Value, attachments: serde_json::Value) -> AskId {
    let raise: AskRaise = serde_json::from_value(serde_json::json!({
        "thread": asker,
        "title": title,
        "context": "The launch plan is ready to read before it goes to the team.",
        "parts": parts,
        "attachments": attachments,
    }))
    .unwrap();
    made(&w.ok(World::agent(asker), Command::AskRaise(raise)))
}

fn answer_with(ask: &AskId, part: &str, value: AnswerValue, note: &str) -> Command {
    Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part: part.into(), value, note: note.into(), through: "web".into(), expect_rev: None })
}

/// A page in a thread's project, with three open notes (a highlighted
/// element, the whole page, a drawing) and one addressed.
fn noted_page(w: &mut World) -> (ThreadId, PageId, Vec<NoteId>, NoteId) {
    let member = w.member();
    // A thread outside any project: its asks are the member's to answer (a project's go to its Hive).
    let asker = w.thread(None, "Write the plan");
    let page = page_in(w, World::agent(&asker), None, None);
    let element = serde_json::json!({ "on": "element", "name": "plan.md", "page": page, "version": 1, "selector": "div > p:nth-of-type(2)", "html": "<p class=\"lede\">We ship in the spring</p>", "styles": { "color": "rgb(0, 0, 0)" }, "quote": "We ship in the spring" }).to_string();
    let drawing = serde_json::json!({ "on": "image", "name": "plan.md", "shape": { "shape": "path", "points": [[0.1, 0.1], [0.2, 0.2], [0.3, 0.25]] } }).to_string();
    let hi: NoteId = made(&w.ok(member.clone(), note(&page, 1, NoteKind::Highlight, &element, "Say which week.")));
    let whole: NoteId = made(&w.ok(member.clone(), note(&page, 1, NoteKind::Text, "", "Name the owner of each step.")));
    let drawn: NoteId = made(&w.ok(member.clone(), note(&page, 1, NoteKind::Draw, &drawing, "Circle this.")));
    let done: NoteId = made(&w.ok(member.clone(), note(&page, 1, NoteKind::Text, "", "Already fixed long ago.")));
    w.ok(member, address(&done, Some(1), "Fixed"));
    (asker, page, vec![hi, whole, drawn], done)
}

/// The open notes' block, as the asker reads it: each note once, in words.
fn assert_told_notes(told: &str, open: &[NoteId], done: &NoteId) {
    for id in open {
        assert_eq!(told.matches(&format!("[{id}] v1")).count(), 1, "{id} told once: {told}");
    }
    // With the page's id, to read it with `page_read`.
    assert!(told.contains("3 open notes on the page “launch-plan.md” (pag_"), "{told}");
    assert!(told.contains("“We ship in the spring”: Say which week."), "{told}");
    assert!(told.contains("the whole page: Name the owner of each step."), "{told}");
    assert!(told.contains("a line drawn through 3 points: Circle this."), "{told}");
    assert!(!told.contains(done.as_str()) && !told.contains("Already fixed"), "an addressed note is not told: {told}");
    for raw in ["nth-of-type", "<p", "rgb(", "0.25", "lede"] {
        assert!(!told.contains(raw), "no {raw:?} in what the asker is told: {told}");
    }
    assert_eq!(told.matches("To address open page notes, publish a new version with `page_add_version` and mark each resolved note with `note_address` using its id.").count(), 1, "{told}");
}

#[test]
fn a_page_sent_back_tells_its_asker_the_open_notes_and_how_to_answer_them() {
    let mut w = World::new();
    let member = w.member();
    let (asker, page, open, done) = noted_page(&mut w);
    let ask = raise(&mut w, &asker, "Sign off the plan", serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([]));
    w.ok(member.clone(), answer_with(&ask, "p1", AnswerValue::No, ""));
    let whole = told(&w, &asker).expect("the asker is told");
    let message = told_about(&whole, "Sign off the plan");
    assert!(message.contains("The page: no"), "{message}");
    assert_told_notes(message, &open, &done);
    // The notes sit under the answer, before the closing line.
    let notes_at = message.find("3 open notes").unwrap();
    assert!(message.find("The page: no").unwrap() < notes_at && notes_at < message.find("If you still need something").unwrap(), "{message}");

    step_v2(&mut w, &asker, &page, &open);
    // The next version, with every note addressed, is approved: nothing stale is told.
    let again = raise(&mut w, &asker, "Sign off the plan, version 2", serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([]));
    w.ok(member, answer_with(&again, "p1", AnswerValue::Yes, ""));
    let whole = told(&w, &asker).expect("the asker is told");
    let message = told_about(&whole, "Sign off the plan, version 2");
    assert!(message.contains("The page: yes"), "{message}");
    assert!(!message.contains("open note") && !message.contains("page_add_version"), "no stale open notes: {message}");
}

/// The asker's next version, addressing every open note.
fn step_v2(w: &mut World, asker: &ThreadId, page: &PageId, open: &[NoteId]) {
    add_version(w, World::agent(asker), page, 2);
    for id in open {
        w.ok(World::agent(asker), address(id, Some(2), "Done in v2"));
    }
    assert!(w.store.notes_of(page.as_str()).unwrap().iter().all(|n| n.state != NoteState::Open));
}

#[test]
fn with_no_open_notes_what_the_asker_is_told_is_as_before() {
    let mut w = World::new();
    let member = w.member();
    let asker = w.thread(None, "Write the plan");
    let page = page_in(&mut w, World::agent(&asker), None, None);
    let ask = raise(&mut w, &asker, "Sign off the plan", serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([]));
    w.ok(member, answer_with(&ask, "p1", AnswerValue::No, ""));
    let message = told(&w, &asker).unwrap();
    assert!(
        message.ends_with("The member answered your ask \u{201c}Sign off the plan\u{201d}:\n  - The page: no\n  If you still need something from them, raise a new ask."),
        "{message}",
    );
    assert!(!message.contains("open note") && !message.contains("page_add_version"), "{message}");
}

#[test]
fn a_page_the_ask_brought_is_told_once_even_when_it_is_asked_about_too() {
    let mut w = World::new();
    let member = w.member();
    let (asker, page, open, done) = noted_page(&mut w);
    // Brought as evidence beside an approval.
    let ask = raise(
        &mut w,
        &asker,
        "Send the plan to the team",
        serde_json::json!([{ "kind": "approve", "action": "Send the plan", "does": "Posts it in the team channel.", "where": "The team channel", "undo": "Delete the post." }]),
        serde_json::json!([{ "kind": "page", "page": page }]),
    );
    w.ok(member.clone(), answer_with(&ask, "p1", AnswerValue::No, ""));
    let whole = told(&w, &asker).unwrap();
    let message = told_about(&whole, "Send the plan to the team");
    assert!(message.contains("Send the plan: no"), "{message}");
    assert_told_notes(message, &open, &done);
    // Asked about and brought: still once.
    let both = raise(&mut w, &asker, "Sign off the plan", serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([{ "kind": "page", "page": page }]));
    w.ok(member, answer_with(&both, "p1", AnswerValue::No, ""));
    let whole = told(&w, &asker).unwrap();
    let message = told_about(&whole, "Sign off the plan");
    assert_eq!(message.matches("open notes on the page").count(), 1, "{message}");
    assert_told_notes(message, &open, &done);
}

#[test]
fn answered_with_others_the_page_still_tells_its_open_notes() {
    let mut w = World::new();
    let member = w.member();
    let (asker, page, open, done) = noted_page(&mut w);
    let ask = raise(&mut w, &asker, "Sign off the plan", serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([]));
    w.ok(
        member,
        Command::AskAnswerMany(AskAnswerMany { retention_sources: Default::default(), kept_files: Vec::new(), answers: vec![OneAnswer { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), ask: ask.clone(), part: "p1".into(), value: AnswerValue::No, note: String::new(), expect_rev: None }], through: "web".into() }),
    );
    let whole = told(&w, &asker).expect("the asker is told");
    let message = told_about(&whole, "Sign off the plan");
    assert!(message.contains("The page: no"), "{message}");
    assert_told_notes(message, &open, &done);
}

#[test]
fn a_comment_and_the_open_notes_are_both_told_once() {
    let mut w = World::new();
    let member = w.member();
    let (asker, page, open, done) = noted_page(&mut w);
    let ask = raise(&mut w, &asker, "Sign off the plan", serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([]));
    w.ok(member, answer_with(&ask, "p1", AnswerValue::No, "Shorter, please, and keep the tone."));
    let whole = told(&w, &asker).unwrap();
    let message = told_about(&whole, "Sign off the plan");
    assert_eq!(message.matches("Shorter, please, and keep the tone.").count(), 1, "{message}");
    assert_told_notes(message, &open, &done);
    assert!(message.find("Shorter, please").unwrap() < message.find("3 open notes").unwrap(), "the comment with its answer, then the notes: {message}");
}

#[test]
fn a_thread_cannot_ask_about_or_bring_a_page_it_does_not_see() {
    let mut w = World::new();
    let member = w.member();
    let sealed = sealed_project(&mut w, "Client A");
    let secret = page_in(&mut w, member.clone(), Some(&sealed), None);
    let loose = w.thread(None, "Open, outside projects");
    let missing = PageId::parse(&format!("pag_{}", ulid::Ulid::from_parts(START as u64, 77))).unwrap();
    let refused = |w: &mut World, parts: serde_json::Value, attachments: serde_json::Value| {
        let raise: AskRaise = serde_json::from_value(serde_json::json!({ "thread": loose, "title": "Look at this", "context": "A page to read before Friday's call.", "parts": parts, "attachments": attachments })).unwrap();
        w.refused(World::agent(&loose), Command::AskRaise(raise))
    };
    let approve = serde_json::json!([{ "kind": "approve", "action": "Send it", "does": "Posts it.", "where": "The channel", "undo": "Delete it." }]);
    let kinds = |r: &Rejected| match r {
        Rejected::NotFound { row } => Some(row.kind),
        _ => None,
    };
    // Sealed off, or not there at all: the same answer.
    for page in [&secret, &missing] {
        let as_part = refused(&mut w, serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([]));
        assert_eq!(kinds(&as_part), Some(RowKind::Page), "{as_part:?}");
        let brought = refused(&mut w, approve.clone(), serde_json::json!([{ "kind": "page", "page": page }]));
        assert_eq!(kinds(&brought), Some(RowKind::Page), "{brought:?}");
    }
    assert!(w.store.all::<Ask>().unwrap().iter().all(|a| a.title != "Look at this"), "nothing raised");
}

#[test]
fn a_page_sealed_off_after_it_was_asked_about_is_never_told() {
    let mut w = World::new();
    let member = w.member();
    let project = w.project("Client A");
    let asker = w.thread(None, "Open, outside projects");
    let page = page_in(&mut w, member.clone(), Some(&project), None);
    w.ok(member.clone(), note(&page, 1, NoteKind::Text, "", "The secret figure is wrong."));
    let ask = raise(&mut w, &asker, "Sign off the plan", serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([{ "kind": "page", "page": page }]));
    // Sealed since: the asker no longer sees the page.
    let compartment = made::<CompartmentId>(&w.ok(member.clone(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Client A's".into(), sealed: true })));
    w.ok(member.clone(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(compartment) }));
    w.ok(member, answer_with(&ask, "p1", AnswerValue::No, ""));
    let whole = told(&w, &asker).expect("the asker is told its answer");
    let message = told_about(&whole, "Sign off the plan");
    assert!(message.contains("The page: no"), "{message}");
    for leaked in ["launch-plan.md", "secret figure", "not_", "open note", "page_add_version", "note_address"] {
        assert!(!message.contains(leaked), "{leaked:?} leaked across the seal: {message}");
    }
}

#[test]
fn a_page_approved_with_notes_open_asks_for_no_new_version() {
    let mut w = World::new();
    let member = w.member();
    let (asker, page, open, done) = noted_page(&mut w);
    let ask = raise(&mut w, &asker, "Sign off the plan", serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([]));
    w.ok(member, answer_with(&ask, "p1", AnswerValue::Yes, ""));
    let whole = told(&w, &asker).unwrap();
    let message = told_about(&whole, "Sign off the plan");
    assert!(message.contains("The page: yes"), "{message}");
    for id in &open {
        assert!(message.contains(id.as_str()), "{message}");
    }
    assert!(!message.contains(done.as_str()));
    assert!(message.contains("Notes are still open on the page: address or dismiss them with `note_address` if needed."), "{message}");
    assert!(!message.contains("publish a new version"), "{message}");
}

#[test]
fn a_long_page_note_reaches_its_asker_whole() {
    let mut w = World::new();
    let member = w.member();
    let asker = w.thread(None, "Write the plan");
    let page = page_in(&mut w, World::agent(&asker), None, None);
    // A note of many paragraphs past 25,000 characters, with words beyond ASCII.
    let paragraphs: Vec<String> = (0..700).map(|n| format!("Paragraph {n} — say which week, café ✓.\nName the owner.")).collect();
    let long = paragraphs.join("\n\n");
    assert!(long.chars().count() > 25_000);
    let id: NoteId = made(&w.ok(member.clone(), note(&page, 1, NoteKind::Text, "", &format!("\n  {long}  \n"))));
    assert_eq!(note_row(&w, &id).body.trim(), long, "kept whole");
    let ask = raise(&mut w, &asker, "Sign off the plan", serde_json::json!([{ "kind": "page", "page": page }]), serde_json::json!([]));
    w.ok(member, answer_with(&ask, "p1", AnswerValue::No, ""));
    let whole = told(&w, &asker).expect("the asker is told");
    let message = told_about(&whole, "Sign off the plan");
    assert!(message.contains(&format!("[{id}] v1, the whole page: Paragraph 0 — say which week, café ✓.")), "{}", &message[..message.len().min(600)]);
    assert!(!message.contains('…'), "never cut");
    // Every paragraph, in order, word for word; the last one whole.
    let lines: Vec<&str> = message.lines().map(str::trim).collect();
    let mut at = 0;
    for p in &paragraphs {
        for line in p.lines() {
            let found = lines[at..].iter().position(|l| l.ends_with(line)).unwrap_or_else(|| panic!("{line:?} not told after line {at}"));
            at += found + 1;
        }
    }
    assert!(message.contains("Paragraph 699 — say which week, café ✓.\n") && lines.contains(&"Name the owner."));
    // The note's lines sit under its item: none reads as an item or an entry of its own.
    assert!(!message.contains("\n- Paragraph") && !message.contains("\nParagraph"), "indented under its item");
    assert!(message.find("Paragraph 699").unwrap() < message.find("If you still need something").unwrap());
}
