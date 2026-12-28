//! Deliverables and agents' pages are in no collection. A client that has a
//! list of them on screen (`deliverables`, watching) is told which changed
//! where it watches: a project, or the whole workspace. A client that does
//! not watch hears nothing, and while nobody does nothing is read.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ClientFrame, DeliverablesChanged, DeliverablesWatch, DELIVERABLES_WATCH_FEATURE};
use pill_proto::command::*;
use pill_proto::deliverable::*;
use pill_proto::*;
use pill_sync::Config;

const SOON: Duration = Duration::from_secs(5);

fn watch(project: Option<&ProjectId>) -> ClientFrame {
    ClientFrame::Deliverables(DeliverablesWatch { watch: true, project: project.cloned() })
}

fn register(hub: &Hub, project: Option<&ProjectId>, name: &str) -> DeliverableId {
    let applied = hub.record.ok(
        hub.record.owner(),
        Command::DeliverableRegister(DeliverableRegister {
            project: project.cloned(),
            name: Some(name.into()),
            media_type: Some("image/png".into()),
            source: Some(DeliverableSource::Artifact { attachment: AttachmentId::from_ulid(ulid::Ulid::new()) }),
            ..Default::default()
        }),
    );
    match applied.output {
        Output::Deliverable { deliverable: DeliverableOut::Registered { deliverable, .. } } => deliverable,
        other => panic!("not a registration: {other:?}"),
    }
}

fn page(hub: &Hub, project: Option<&ProjectId>) {
    hub.record.ok(
        hub.record.owner(),
        Command::PageCreate(PageCreate {
            id: None,
            project: project.cloned(),
            thread: None,
            title: "Brief".into(),
            kind: "markdown".into(),
            content: None,
            blob: format!("sha256:{}", "07".repeat(32)),
            inline: false,
            retention_sources: Vec::new(),
        }),
    );
}

async fn ready(hub: &Hub) -> Client {
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.reach(hub.record.rev()).await;
    client
}

/// Sends a watch, and lets the hub take it.
async fn say(client: &mut Client, frame: ClientFrame) {
    client.send(frame).await;
    client.read_for(Duration::from_millis(200)).await;
}

/// Whether what it was told names the deliverable, in that place.
fn told(client: &Client, project: Option<&ProjectId>, id: &DeliverableId) -> bool {
    client.deliverables.iter().any(|c| c.project.as_ref() == project && c.deliverables.contains(id))
}

/// Reads until everything the record holds has come, and a moment more.
async fn settle(hub: &Hub, client: &mut Client) {
    client.reach(hub.record.rev()).await;
    client.read_for(Duration::from_millis(300)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_hub_says_it_takes_a_watch_to_a_client_that_does() {
    let hub = Hub::start(quick()).await;
    let mut hi = hello("owner");
    hi.features = vec![DELIVERABLES_WATCH_FEATURE.into()];
    let mut client = Client::dial(hub.addr, hi).await;
    client.catch_up().await;
    assert!(client.welcomed.as_ref().unwrap().features.iter().any(|f| f == DELIVERABLES_WATCH_FEATURE));
    let plain = ready(&hub).await;
    assert!(!plain.welcomed.as_ref().unwrap().features.iter().any(|f| f == DELIVERABLES_WATCH_FEATURE));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn nothing_is_read_while_nobody_watches() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let mut client = ready(&hub).await;
    let before = hub.record.deliverables_reads();
    for n in 0..5 {
        register(&hub, Some(&launch), &format!("{n}.png"));
        client.reach(hub.record.rev()).await;
    }
    settle(&hub, &mut client).await;
    assert_eq!(hub.record.deliverables_reads(), before, "nobody watches: nothing is read");
    assert!(client.deliverables.is_empty());

    // Watched, then not: read, then no more.
    say(&mut client, watch(Some(&launch))).await;
    let poster = register(&hub, Some(&launch), "Poster.png");
    assert!(client.until(SOON, |c| told(c, Some(&launch), &poster)).await);
    assert!(hub.record.deliverables_reads() > before);
    say(&mut client, ClientFrame::Deliverables(DeliverablesWatch::default())).await;
    let (reads, heard) = (hub.record.deliverables_reads(), client.deliverables.len());
    register(&hub, Some(&launch), "After.png");
    settle(&hub, &mut client).await;
    assert_eq!((hub.record.deliverables_reads(), client.deliverables.len()), (reads, heard), "off the screen it hears nothing more");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_project_watched_is_told_of_its_own_and_the_workspace_of_every_place() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let taxes = hub.record.project("Taxes");
    let (mut one, mut all, mut none) = (ready(&hub).await, ready(&hub).await, ready(&hub).await);
    say(&mut one, watch(Some(&launch))).await;
    say(&mut all, watch(None)).await;

    let poster = register(&hub, Some(&launch), "Poster.png");
    let receipt = register(&hub, Some(&taxes), "Receipt.png");
    let home = register(&hub, None, "Home.png");
    page(&hub, Some(&launch));
    assert!(one.until(SOON, |c| told(c, Some(&launch), &poster) && c.deliverables.iter().any(|d| d.pages)).await, "{:?}", one.deliverables);
    assert!(all.until(SOON, |c| told(c, Some(&launch), &poster) && told(c, Some(&taxes), &receipt) && told(c, None, &home)).await, "{:?}", all.deliverables);
    settle(&hub, &mut one).await;
    settle(&hub, &mut none).await;
    assert!(one.deliverables.iter().all(|c| c.project.as_ref() == Some(&launch)), "another place's changes never come: {:?}", one.deliverables);
    assert!(none.deliverables.is_empty(), "one that does not watch hears nothing");

    // Another watch takes the first one's place.
    let heard = one.deliverables.len();
    say(&mut one, watch(Some(&taxes))).await;
    register(&hub, Some(&launch), "Banner.png");
    let invoice = register(&hub, Some(&taxes), "Invoice.png");
    assert!(one.until(SOON, |c| told(c, Some(&taxes), &invoice)).await);
    settle(&hub, &mut one).await;
    assert!(one.deliverables[heard..].iter().all(|c| c.project.as_ref() == Some(&taxes)));
}

/// A line that comes back knows nothing of the watch: said again, it is told
/// again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_watch_ends_with_its_line_and_is_taken_again_on_the_next() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let mut client = ready(&hub).await;
    say(&mut client, watch(Some(&launch))).await;
    drop(client);
    let mut back = ready(&hub).await;
    register(&hub, Some(&launch), "Unwatched.png");
    settle(&hub, &mut back).await;
    assert!(back.deliverables.is_empty());
    say(&mut back, watch(Some(&launch))).await;
    let poster = register(&hub, Some(&launch), "Poster.png");
    assert!(back.until(SOON, |c| told(c, Some(&launch), &poster)).await);
}

/// More than a frame names, or more places than are told one by one: one
/// frame that names nothing, so everything watched is read again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn more_than_a_frame_names_is_told_as_anything_may_have_changed() {
    // Slow enough that all of it is one batch.
    let hub = Hub::start(Config { batch: Duration::from_millis(1500), ..quick() }).await;
    let launch = hub.record.project("A launch");
    let places: Vec<ProjectId> = (0..pill_sync::DELIVERABLES_PLACES_MOST).map(|n| hub.record.project(&format!("Project {n}"))).collect();
    let (mut one, mut all) = (ready(&hub).await, ready(&hub).await);
    say(&mut one, watch(Some(&launch))).await;
    say(&mut all, watch(None)).await;
    // The batch begins at the first change after a quiet spell: that one goes at once.
    let first = register(&hub, Some(&launch), "First.png");
    assert!(one.until(SOON, |c| told(c, Some(&launch), &first)).await);
    assert!(all.until(SOON, |c| told(c, Some(&launch), &first)).await);
    let (heard, heard_all) = (one.deliverables.len(), all.deliverables.len());
    for n in 0..=DELIVERABLES_TOUCHED_MOST {
        register(&hub, Some(&launch), &format!("{n}.png"));
    }
    for place in &places {
        register(&hub, Some(place), "Brief.png");
    }
    let rev = hub.record.rev();
    let any = |project: Option<&ProjectId>, c: &DeliverablesChanged| c.project.as_ref() == project && c.deliverables.is_empty() && !c.pages && c.rev >= rev;
    assert!(one.until(SOON, |c| c.deliverables[heard..].iter().any(|d| any(Some(&launch), d))).await, "{:?}", &one.deliverables[heard..]);
    assert!(all.until(SOON, |c| c.deliverables[heard_all..].iter().any(|d| any(None, d))).await, "{:?}", &all.deliverables[heard_all..]);
    settle(&hub, &mut all).await;
    assert_eq!(all.deliverables.len(), heard_all + 1, "one frame for every place");
}

/// Something changed and what cannot be told: the read of it failed, or the
/// record moved too far for changes and was read whole. Each list hears that
/// anything in it may have, one that watches nothing hears nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_cannot_be_read_is_told_as_anything_may_have_changed() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let (mut one, mut all, mut none) = (ready(&hub).await, ready(&hub).await, ready(&hub).await);
    say(&mut one, watch(Some(&launch))).await;
    say(&mut all, watch(None)).await;
    let any = |c: &DeliverablesChanged, project: Option<&ProjectId>, rev: Revision| c.project.as_ref() == project && c.deliverables.is_empty() && !c.pages && c.rev >= rev;

    hub.record.deliverables_fail(true);
    register(&hub, Some(&launch), "Unread.png");
    let rev = hub.record.rev();
    assert!(one.until(SOON, |c| c.deliverables.iter().any(|d| any(d, Some(&launch), rev))).await, "{:?}", one.deliverables);
    assert!(all.until(SOON, |c| c.deliverables.iter().any(|d| any(d, None, rev))).await, "{:?}", all.deliverables);
    hub.record.deliverables_fail(false);
    settle(&hub, &mut one).await;

    // The record keeps no changes at all: every batch is read whole.
    hub.record.keep_only(Some(0));
    let reads = hub.record.deliverables_reads();
    register(&hub, Some(&launch), "Whole.png");
    let rev = hub.record.rev();
    assert!(one.until(SOON, |c| c.deliverables.iter().any(|d| any(d, Some(&launch), rev))).await, "{:?}", one.deliverables);
    assert!(all.until(SOON, |c| c.deliverables.iter().any(|d| any(d, None, rev))).await, "{:?}", all.deliverables);
    assert_eq!(hub.record.deliverables_reads(), reads, "what changed is not asked for");
    hub.record.keep_only(None);

    // And again by name, once it can be.
    let poster = register(&hub, Some(&launch), "Poster.png");
    assert!(one.until(SOON, |c| told(c, Some(&launch), &poster)).await);
    settle(&hub, &mut none).await;
    assert!(none.deliverables.is_empty());
}

/// While what changed cannot be read, a busy record does not have every open
/// list read again and again: they are told at once, then as the wait ends
/// (2 s at first), though nothing changed since, and at once by name when it
/// can be read again, what was not told included.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn while_it_cannot_be_read_lists_are_told_ever_more_rarely_and_at_once_when_it_can() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let mut one = ready(&hub).await;
    say(&mut one, watch(Some(&launch))).await;
    let any = |c: &DeliverablesChanged| c.deliverables.is_empty() && !c.pages;

    hub.record.deliverables_fail(true);
    let began = std::time::Instant::now();
    hub.record.project("The first change");
    assert!(one.until(Duration::from_secs(1), |c| c.deliverables.len() == 1).await, "the first failure is told at once");
    // Changes that have nothing to do with the list, each its own batch.
    let reads = hub.record.deliverables_reads();
    for n in 0..8 {
        hub.record.project(&format!("Unrelated {n}"));
        settle(&hub, &mut one).await;
        if began.elapsed() > Duration::from_millis(1200) {
            break;
        }
    }
    assert!(hub.record.deliverables_reads() >= reads + 3, "each is still asked for, so it is known when it can be read");
    assert_eq!(one.deliverables.len(), 1, "not told again for each: {:?}", one.deliverables);
    // The record is still from here on: those are told as the wait ends, once.
    let rev = hub.record.rev();
    assert!(one.until(SOON, |c| c.deliverables.len() == 2).await, "what was not told is told as the wait ends");
    assert!(began.elapsed() >= Duration::from_secs(2), "{:?}", began.elapsed());
    assert!(one.deliverables.iter().all(any) && one.deliverables[1].rev >= rev, "{:?}", one.deliverables);

    // Not told of this one, in the longer wait; then the read is well again.
    let unread = register(&hub, Some(&launch), "Unread.png");
    settle(&hub, &mut one).await;
    assert_eq!(one.deliverables.len(), 2, "{:?}", one.deliverables);
    hub.record.deliverables_fail(false);
    let poster = register(&hub, Some(&launch), "Poster.png");
    assert!(one.until(Duration::from_secs(1), |c| told(c, Some(&launch), &poster) && told(c, Some(&launch), &unread)).await, "at once, with what was not told: {:?}", one.deliverables);

    // Well again, the next failure is a first one: told at once.
    let heard = one.deliverables.len();
    hub.record.deliverables_fail(true);
    hub.record.project("Another change");
    assert!(one.until(Duration::from_secs(1), |c| c.deliverables[heard..].iter().any(any)).await, "{:?}", one.deliverables);
}
