//! Notices: what a person should know that needs no answer.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

fn post(text: &str, key: Option<&str>) -> Command {
    Command::NoticePost(NoticePost {
        deliverables: Vec::new(),
        id: None,
        text: text.into(),
        key: key.map(str::to_owned),
        project: None,
        thread: None,
        supersedes: Vec::new(),
        links: Vec::new(),
    })
}

/// The notices a client holds, by what the change feed has said so far.
fn held(w: &World, since: Revision) -> (Vec<NoticeId>, Vec<String>) {
    let mut put = Vec::new();
    let mut gone = Vec::new();
    for change in w.store.changes_since(SyncCollection::Open, since).unwrap() {
        match change {
            Change::Put {
                row: AnyRow::Notice(notice),
            } => put.push(notice.id),
            Change::Gone { row, .. } if row.kind == RowKind::Notice => gone.push(row.id),
            _ => {}
        }
    }
    (put, gone)
}

/// A client holds the hub's own notices for seven days; anyone else's
/// until it is dismissed, withdrawn or superseded.
///
/// The hub says a thread is stuck; a thread tells the member the print run
/// has shipped. Six days on the hub says the invoice check failed. A day
/// later the hub's first notice is seven days old: on its tick the hub
/// marks it, and a client that syncs is told to drop it. The thread's
/// stays, however old, and the hub's second stays. The old notice is still
/// in the record, and a repeat with its key is still dropped.
#[test]
fn hub_notices_age_after_seven_days_and_others_stay() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let agent = w.thread(Some(&launch), "The print run");

    let stuck: NoticeId = made(&w.hub(post("A thread is stuck.", Some("stuck-print-run"))).unwrap());
    let shipped: NoticeId = made(&w.ok(
        World::agent(&agent),
        post("The print run has shipped.", Some("print-run-shipped")),
    ));
    assert_eq!(held(&w, Revision::ZERO).0, vec![stuck.clone(), shipped.clone()]);

    // Six days on, nothing has aged.
    w.pass(6 * DAY);
    assert!(w.tick().is_empty());
    let invoice: NoticeId = made(&w.hub(post("The invoice check failed.", None)).unwrap());
    let synced = w.store.revision();
    assert_eq!(held(&w, Revision::ZERO).0.len(), 3);

    // A minute short of seven days it is still held.
    w.pass(DAY - MINUTE);
    assert!(w.tick().is_empty());
    assert_eq!(w.store.revision(), synced);

    // Seven days old: the hub's own leaves what clients hold; the
    // thread's, as old, stays.
    w.pass(MINUTE);
    let events = w.tick();
    let aged = events_of(&events, EventKind::NoticeAged);
    assert_eq!(aged.len(), 1);
    assert_eq!(aged[0].row.id, stuck.to_string());
    // A client that had them is told to drop the old one.
    assert_eq!(held(&w, synced), (vec![], vec![stuck.to_string()]));
    // A client that starts from nothing gets the rest.
    assert_eq!(held(&w, Revision::ZERO).0, vec![shipped.clone(), invoice.clone()]);

    // The row is still in the record, and its key still counts.
    let old: Notice = w.store.find(stuck.as_str()).unwrap().unwrap();
    assert!(old.past);
    let repeat = w.hub(post("A thread is stuck.", Some("stuck-print-run"))).unwrap();
    assert!(events_of(&repeat.events, EventKind::NoticePosted).is_empty());

    // A member's notice, posted now, outlives a week too.
    let members: NoticeId = made(&w.ok(w.member(), post("Remember the printer's deadline.", None)));

    // A month on, the thread's and the member's notices are still active;
    // the hub's second has aged.
    w.pass(30 * DAY);
    w.tick();
    assert_eq!(held(&w, Revision::ZERO).0, vec![shipped.clone(), members.clone()]);
    assert!(!w.store.find::<Notice>(shipped.as_str()).unwrap().unwrap().past);
    assert!(!w.store.find::<Notice>(members.as_str()).unwrap().unwrap().past);

    // The tick does it once.
    let after = w.store.revision();
    assert!(w.tick().is_empty());
    assert_eq!(w.store.revision(), after);

    // Withdrawn by the thread that posted it, it leaves.
    w.ok(
        World::agent(&agent),
        Command::NoticeWithdraw(NoticeWithdraw { notice: shipped.clone(), note: String::new() }),
    );
    assert_eq!(held(&w, Revision::ZERO).0, vec![members.clone()]);
}

/// *Can notify you* off on a project: no notice but the hub's reaches the
/// member from it, whichever way the project is involved. The project's
/// own thread posting, another project's thread naming it, or naming a
/// thread in it, are each skipped, writing nothing and retiring nothing
/// they supersede. The hub's own still post; turned on again, the
/// project's threads post as before.
#[test]
fn a_project_that_cannot_notify_posts_no_notice_but_the_hubs() {
    let mut w = World::new();
    let quiet = w.project("Client A");
    let open = w.project("Spring launch");
    let inside = w.thread(Some(&quiet), "Clause 9");
    let outside = w.thread(Some(&open), "The print run");
    let earlier: NoticeId = made(&w.ok(World::agent(&outside), post("The proofs are back.", None)));
    let set = |on: bool| {
        Command::ProjectSetNotifications(pill_proto::notifications::ProjectSetNotifications {
            project: quiet.clone(),
            can_notify: Some(on),
            agent_pings_enabled: None,
        })
    };
    w.ok(w.member(), set(false));
    let notices = |w: &World| w.store.all::<Notice>().unwrap().len();
    let before = notices(&w);

    let skipped = |applied: &Applied| matches!(&applied.output, Output::Skipped { reason } if reason == "notices are turned off for this project");
    let with = |text: &str, project: Option<&ProjectId>, thread: Option<&ThreadId>, supersedes: Vec<NoticeId>| {
        Command::NoticePost(NoticePost { deliverables: Vec::new(), links: Vec::new(), id: None, text: text.into(), key: None, project: project.cloned(), thread: thread.cloned(), supersedes })
    };
    // Its own thread, naming nothing: the poster's project.
    let own = w.ok(World::agent(&inside), post("Clause 9 is signed.", None));
    assert!(skipped(&own), "{:?}", own.output);
    // Another project's thread naming it, or a thread in it, superseding
    // its own earlier notice: skipped whole.
    let named = w.ok(World::agent(&outside), with("Client A is done.", Some(&quiet), None, vec![earlier.clone()]));
    assert!(skipped(&named), "{:?}", named.output);
    let about = w.ok(World::agent(&outside), with("Clause 9 is done.", None, Some(&inside), vec![earlier.clone()]));
    assert!(skipped(&about), "{:?}", about.output);
    // Its own thread naming the open project, or a thread in it: still
    // the poster's project, skipped.
    let elsewhere = w.ok(World::agent(&inside), with("Clause 9 is signed.", Some(&open), None, Vec::new()));
    assert!(skipped(&elsewhere), "{:?}", elsewhere.output);
    let at_open = w.ok(World::agent(&inside), with("Clause 9 is signed.", None, Some(&outside), Vec::new()));
    assert!(skipped(&at_open), "{:?}", at_open.output);
    // A helper outside projects under its thread is its project's work:
    // skipped too, posting or named.
    let mut create = new_thread(None, "Check clause 9");
    create.parent = Some(ThreadParent { thread: inside.clone(), parent_as: ParentAs::Helper });
    let helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    assert_eq!(w.store.find::<Thread>(helper.as_str()).unwrap().unwrap().project, None, "a helper outside projects");
    let helpers = w.ok(World::agent(&helper), post("Clause 9 checks out.", None));
    assert!(skipped(&helpers), "{:?}", helpers.output);
    let of_helper = w.ok(World::agent(&outside), with("Clause 9 checks out.", None, Some(&helper), Vec::new()));
    assert!(skipped(&of_helper), "{:?}", of_helper.output);
    assert_eq!(notices(&w), before, "nothing written");
    assert!(!w.store.find::<Notice>(earlier.as_str()).unwrap().unwrap().past, "nothing superseded");

    // The hub's own still reach the member.
    let hubs = w.hub(with("Clause 9 cannot start.", Some(&quiet), Some(&inside), Vec::new())).unwrap();
    assert!(matches!(hubs.output, Output::Created { .. }), "{:?}", hubs.output);
    // The open project's thread, about its own work, still posts.
    let fine = w.ok(World::agent(&outside), post("The print run has shipped.", None));
    assert!(matches!(fine.output, Output::Created { .. }), "{:?}", fine.output);

    // On again: the project's own thread posts.
    w.ok(w.member(), set(true));
    let again = w.ok(World::agent(&inside), post("Clause 9 is signed.", None));
    assert!(matches!(again.output, Output::Created { .. }), "{:?}", again.output);
}

fn link(url: &str, title: &str, note: &str) -> ReviewLink {
    ReviewLink { url: url.into(), title: title.into(), note: note.into() }
}

fn post_links(text: &str, links: Vec<ReviewLink>) -> Command {
    let Command::NoticePost(mut post) = post(text, None) else { unreachable!() };
    post.links = links;
    Command::NoticePost(post)
}

/// A notice carries up to 12 web links, trimmed and in the order posted,
/// on its row as a client holds it. One posted without links keeps none,
/// and its row says nothing of them.
#[test]
fn a_notice_carries_its_links_trimmed_and_in_order() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let agent = w.thread(Some(&launch), "The print run");

    let links = vec![
        link("  https://example.com/proof.pdf  ", "  The proof  ", " Page 3 has the fix "),
        link("http://staging.example.com", "", ""),
        link("HTTPS://Example.com/a?b=c#d", "Mixed case", ""),
    ];
    let posted: NoticeId = made(&w.ok(World::agent(&agent), post_links("The print run has shipped.", links)));
    let row = w.store.find::<Notice>(posted.as_str()).unwrap().unwrap();
    assert_eq!(
        row.links,
        vec![
            link("https://example.com/proof.pdf", "The proof", "Page 3 has the fix"),
            link("http://staging.example.com", "", ""),
            link("HTTPS://Example.com/a?b=c#d", "Mixed case", ""),
        ]
    );
    // A client is sent them as they are kept.
    let (put, _) = held(&w, Revision::ZERO);
    assert_eq!(put, vec![posted.clone()]);
    let json = serde_json::to_value(&row).unwrap();
    assert_eq!(json["links"][0]["url"], "https://example.com/proof.pdf");
    assert!(json["links"][1].get("title").is_none(), "an empty title is left out");

    // Twelve is the most, and a notice of none says nothing of links.
    let twelve: Vec<ReviewLink> = (0..NOTICE_LINKS_MOST).map(|n| link(&format!("https://example.com/{n}"), "", "")).collect();
    let full: NoticeId = made(&w.ok(World::agent(&agent), post_links("Twelve links.", twelve)));
    assert_eq!(w.store.find::<Notice>(full.as_str()).unwrap().unwrap().links.len(), NOTICE_LINKS_MOST);
    let plain: NoticeId = made(&w.ok(World::agent(&agent), post("No links.", None)));
    let plain = w.store.find::<Notice>(plain.as_str()).unwrap().unwrap();
    assert!(plain.links.is_empty());
    assert!(serde_json::to_value(&plain).unwrap().get("links").is_none());
}

/// A link that is not a web address within its bounds refuses the post
/// whole: nothing is posted and nothing superseded.
#[test]
fn a_notices_links_are_web_addresses_within_bounds() {
    let mut w = World::new();
    let agent = w.thread(None, "The print run");
    let earlier: NoticeId = made(&w.ok(World::agent(&agent), post("The draft is out.", None)));
    let notices = |w: &World| w.store.all::<Notice>().unwrap().len();
    let before = notices(&w);

    let too_many: Vec<ReviewLink> = (0..=NOTICE_LINKS_MOST).map(|n| link(&format!("https://example.com/{n}"), "", "")).collect();
    let refused: Vec<(&str, Vec<ReviewLink>)> = vec![
        ("thirteen links", too_many),
        ("a script", vec![link("javascript:alert(1)", "Click", "")]),
        ("a data address", vec![link("data:text/html,<script>alert(1)</script>", "", "")]),
        ("another scheme", vec![link("ftp://example.com/file", "", "")]),
        ("no address", vec![link("   ", "A title", "")]),
        ("a scheme alone", vec![link("https://", "", "")]),
        ("a space inside", vec![link("https://example.com/a b", "", "")]),
        ("a control character", vec![link("https://example.com/\u{7}bell", "", "")]),
        ("a newline", vec![link("https://example.com/\nnext", "", "")]),
        ("a long address", vec![link(&format!("https://example.com/{}", "a".repeat(2048)), "", "")]),
        ("a long title", vec![link("https://example.com", &"t".repeat(201), "")]),
        ("a long note", vec![link("https://example.com", "", &"n".repeat(501))]),
        ("one bad among good", vec![link("https://example.com", "", ""), link("javascript:void(0)", "", "")]),
    ];
    for (what, links) in refused {
        let Command::NoticePost(mut post) = post_links("The draft went out.", links) else { unreachable!() };
        post.supersedes = vec![earlier.clone()];
        let rejected = w.refused(World::agent(&agent), Command::NoticePost(post));
        assert!(matches!(rejected, Rejected::Invalid { .. }), "{what}: {rejected:?}");
        assert_eq!(notices(&w), before, "{what}: nothing posted");
        assert!(!w.store.find::<Notice>(earlier.as_str()).unwrap().unwrap().past, "{what}: nothing superseded");
    }
    // At the bounds, it is taken.
    let at_bounds = vec![link(&format!("https://example.com/{}", "a".repeat(2048 - "https://example.com/".len())), &"t".repeat(200), &"n".repeat(500))];
    w.ok(World::agent(&agent), post_links("At the bounds.", at_bounds));
}

/// A link's title and note keep no control character: each run of them
/// (a newline, a tab, a bell, an escape) is one space, the words either
/// side kept apart, and bounds are judged on what is kept.
#[test]
fn a_links_title_and_note_keep_no_control_character() {
    let mut w = World::new();
    let agent = w.thread(None, "The print run");
    let links = vec![
        link("https://example.com/a", "\u{7}The\tproof\u{1b}", " Line one\nline two\r\n "),
        link("https://example.com/b", "\n\t", "\u{0}"),
        // 200 characters kept once the escapes are out, though 210 were sent.
        link("https://example.com/c", &format!("{}{}", "t".repeat(200), "\u{1b}".repeat(10)), ""),
    ];
    let posted: NoticeId = made(&w.ok(World::agent(&agent), post_links("Controls.", links)));
    let row = w.store.find::<Notice>(posted.as_str()).unwrap().unwrap();
    assert_eq!(row.links[0], link("https://example.com/a", "The proof", "Line one line two"));
    assert_eq!(row.links[1], link("https://example.com/b", "", ""));
    assert_eq!(row.links[2].title.chars().count(), 200);
    for l in &row.links {
        assert!(!l.title.chars().chain(l.note.chars()).any(char::is_control), "{l:?}");
    }
}

/// A notice kept before links were (no `links`, or `links: null`) reads as
/// one with none: no migration, and a row written now reads back whole.
#[test]
fn a_notice_kept_before_links_reads_with_none() {
    let mut w = World::new();
    let agent = w.thread(None, "The print run");
    let id: NoticeId = made(&w.ok(World::agent(&agent), post_links("Shipped.", vec![link("https://example.com", "", "")])));
    let row = w.store.find::<Notice>(id.as_str()).unwrap().unwrap();
    let mut legacy = serde_json::to_value(&row).unwrap();
    legacy.as_object_mut().unwrap().remove("links");
    let read: Notice = serde_json::from_value(legacy.clone()).unwrap();
    assert!(read.links.is_empty());
    legacy["links"] = serde_json::Value::Null;
    let read: Notice = serde_json::from_value(legacy).unwrap();
    assert!(read.links.is_empty());
    let again: Notice = serde_json::from_value(serde_json::to_value(&row).unwrap()).unwrap();
    assert_eq!(again, row);
    // `notice.post` without `links`, or with `links: null`, as an older caller sends it.
    for args in [serde_json::json!({ "text": "Older caller." }), serde_json::json!({ "text": "Null links.", "links": null })] {
        let command: Command = serde_json::from_value(serde_json::json!({ "name": "notice.post", "args": args })).unwrap();
        let Command::NoticePost(post) = &command else { panic!("{command:?}") };
        assert!(post.links.is_empty());
        w.ok(World::agent(&agent), command);
    }
}

#[test]
fn project_thread_notice_post_defaults_project_while_home_stays_none() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let proj_thread = w.thread(Some(&launch), "Launch report");
    let home_thread = w.thread(None, "Home check-in");

    let proj_notice: NoticeId = made(&w.ok(World::agent(&proj_thread), post("Report ready.", None)));
    let home_notice: NoticeId = made(&w.ok(World::agent(&home_thread), post("Workspace note.", None)));

    assert_eq!(w.store.find::<Notice>(proj_notice.as_str()).unwrap().unwrap().project, Some(launch));
    assert_eq!(w.store.find::<Notice>(home_notice.as_str()).unwrap().unwrap().project, None);
}

/// A helper outside projects posts in the project it counts as in: that of
/// the nearest thread over it that is in one. One under a thread in none
/// posts in none.
#[test]
fn a_projectless_helpers_notice_is_its_parents_projects() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let inside = w.thread(Some(&launch), "Launch report");
    let outside = w.thread(None, "Home check-in");
    for (parent, project) in [(&inside, Some(launch.clone())), (&outside, None)] {
        let mut create = new_thread(None, "Check the numbers");
        create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
        let helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
        assert_eq!(w.store.find::<Thread>(helper.as_str()).unwrap().unwrap().project, None, "a helper outside projects");
        let posted: NoticeId = made(&w.ok(World::agent(&helper), post("The numbers add up.", None)));
        assert_eq!(w.store.find::<Notice>(posted.as_str()).unwrap().unwrap().project, project);
    }
}
