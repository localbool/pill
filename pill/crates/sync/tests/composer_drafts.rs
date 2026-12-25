//! A member's drafts not sent (`composer_draft`, C13) are their own: each of
//! their screens is given every one, put and gone, and no other member's is
//! given any, nor told that one went. So on every way a row reaches a
//! screen: live, a catch-up from nothing (whole or in parts, with a working
//! set or without, whoever dialled first), and one from a revision, answered
//! from the copy or from the record.

mod common;
mod synth;

use std::time::Duration;

use common::*;
use synth::*;
use pill_proto::client::{Have, Hello, WORKING_SET_FEATURE};
use pill_proto::*;
use pill_sync::Config;
use serde_json::json;

/// How a screen takes its catch-up: in parts, and with a working set.
const SHAPES: [(bool, bool); 4] = [(false, false), (true, false), (false, true), (true, true)];

fn hello(token: &str, have: Have, (parts, ws): (bool, bool)) -> Hello {
    let mut features: Vec<String> = Vec::new();
    if parts {
        features.push("catch_up_parts".into());
    }
    if ws {
        features.push(WORKING_SET_FEATURE.into());
    }
    Hello { token: token.into(), have, parts, features, ..Hello::default() }
}

fn draft(member: &MemberId, target: &str, words: &str) -> serde_json::Value {
    json!({ "__kind": RowKind::ComposerDraft, "id": format!("{member}:{target}"), "member": member, "target": target, "words": words, "updated_at": 1, "client_updated_at": 1, "rev": 0, "created_rev": 0 })
}

fn key(member: &MemberId, target: &str) -> RowRef {
    RowRef::new(RowKind::ComposerDraft, format!("{member}:{target}"))
}

/// The drafts a screen was told of, each as `id` and its words, or that it
/// went, in order of id.
fn told(client: &Client) -> Vec<(String, Option<String>)> {
    let mut told: Vec<(String, Option<String>)> = client
        .changes
        .iter()
        .filter_map(|change| match change {
            Change::Put { row: AnyRow::ComposerDraft(draft) } => Some((draft.id.clone(), Some(draft.words.clone()))),
            Change::Gone { row, .. } if row.kind == RowKind::ComposerDraft => Some((row.id.clone(), None)),
            _ => None,
        })
        .collect();
    told.sort();
    told
}

fn put(member: &MemberId, target: &str, words: &str) -> (String, Option<String>) {
    (key(member, target).id, Some(words.into()))
}

fn went(member: &MemberId, target: &str) -> (String, Option<String>) {
    (key(member, target).id, None)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_members_drafts_reach_their_own_screens_and_no_other_members() {
    let (ann, ben) = (MemberId::from_ulid(ulid(4_000_001)), MemberId::from_ulid(ulid(4_000_002)));
    // Changes a returning screen missed, told from the copy's markers, and
    // (one marker kept) from the record.
    for markers_kept in [quick().markers_kept, 1] {
        for shape in SHAPES {
            for ann_first in [true, false] {
                let case = format!("markers {markers_kept}, (parts, working set) {shape:?}, ann first {ann_first}");
                let synth = Synth::new();
                synth.put_all(vec![
                    project_row(1, "active"),
                    thread(1, Some(&project_id(1)), "asleep", Opener::Member, false, START, &ann),
                    draft(&ann, "new:home", "ann-home"),
                    draft(&ann, "new:prj_a", "ann-project"),
                    draft(&ben, "new:home", "ben-home"),
                ]);
                let hub = SynthHub::start(synth.clone(), &ann, Config { markers_kept, ..quick() }, None).await;
                hub.tokens.pair("ben", &ben);
                hub.level().await;

                // From nothing, in either order, and a second screen each,
                // sent what was made for the first.
                let mut ann_told = vec![put(&ann, "new:home", "ann-home"), put(&ann, "new:prj_a", "ann-project")];
                let mut ben_told = vec![put(&ben, "new:home", "ben-home")];
                ann_told.sort();
                let order = if ann_first { ["owner", "ben", "owner", "ben"] } else { ["ben", "owner", "ben", "owner"] };
                let mut screens = Vec::new();
                for token in order {
                    let mut client = Client::dial(hub.addr, hello(token, Have::default(), shape)).await;
                    client.catch_up().await;
                    assert_eq!(told(&client), *if token == "ben" { &ben_told } else { &ann_told }, "from nothing, {token}: {case}");
                    screens.push((token, client));
                }

                // Live: one put, one written again, one gone, of each's.
                for (_, client) in &mut screens {
                    client.changes.clear();
                }
                synth.put_all(vec![draft(&ann, "new:prj_b", "ann-live"), draft(&ben, "new:home", "ben-live")]);
                synth.gone(key(&ann, "new:home"));
                let rev = synth.rev();
                ann_told = vec![put(&ann, "new:prj_b", "ann-live"), went(&ann, "new:home")];
                ben_told = vec![put(&ben, "new:home", "ben-live")];
                ann_told.sort();
                let mut held = Vec::new();
                for (token, mut client) in screens {
                    client.reach(rev).await;
                    assert_eq!(told(&client), *if token == "ben" { &ben_told } else { &ann_told }, "live, {token}: {case}");
                    assert!(client.broken.is_empty(), "{:?}", client.broken);
                    held.push((token, client.have, client.rows.clone()));
                }

                // Away: each's go and come, with enough else gone that one
                // marker kept tells none of it.
                synth.put_all(vec![draft(&ann, "new:home", "ann-away"), draft(&ben, "new:prj_c", "ben-away")]);
                synth.gone(key(&ben, "new:home"));
                synth.gone(key(&ann, "new:prj_a"));
                for k in 0..3 {
                    synth.gone(RowRef::new(RowKind::Wake, format!("wak_away_{k}")));
                }
                hub.level().await;
                ann_told = vec![put(&ann, "new:home", "ann-away"), went(&ann, "new:prj_a")];
                ben_told = vec![put(&ben, "new:prj_c", "ben-away"), went(&ben, "new:home")];
                ann_told.sort();
                ben_told.sort();
                let reads = hub.feed.stats().record_reads;
                for (token, have, rows) in held.into_iter().take(2) {
                    let mut back = Client::dial(hub.addr, hello(token, have, shape)).await;
                    back.rows = rows;
                    back.catch_up().await;
                    assert!(back.broken.is_empty() && back.resets.is_empty(), "{:?} {:?}", back.broken, back.resets);
                    assert_eq!(told(&back), *if token == "ben" { &ben_told } else { &ann_told }, "back, {token}: {case}");
                }
                assert_eq!(hub.feed.stats().record_reads > reads, markers_kept == 1, "the premise, which of the two answered: {case}");
                hub.stop();
            }
        }
    }
}

/// Members with no draft are sent the one snapshot of open made for all;
/// one with a draft is sent their own.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn members_with_no_draft_share_what_was_made_once() {
    let members: Vec<MemberId> = (0..3).map(|n| MemberId::from_ulid(ulid(4_000_001 + n))).collect();
    let synth = Synth::new();
    synth.put_all(vec![project_row(1, "active"), draft(&members[0], "new:home", "private")]);
    let hub = SynthHub::start(synth, &members[0], quick(), None).await;
    hub.tokens.pair("ben", &members[1]);
    hub.tokens.pair("cat", &members[2]);
    hub.level().await;
    let mut made = Vec::new();
    for token in ["owner", "ben", "cat", "owner"] {
        let before = hub.feed.stats().snapshot_misses;
        let mut client = Client::dial(hub.addr, hello(token, Have::default(), (false, false))).await;
        client.catch_up().await;
        assert_eq!(told(&client).len(), usize::from(token == "owner"), "{token}");
        made.push(hub.feed.stats().snapshot_misses - before);
    }
    assert_eq!(made, [3, 1, 0, 0], "every collection; then open with none of the drafts; then nothing more");
    hub.stop();
}

/// A screen that takes nothing for a while is caught up from where it fell
/// behind with its own member's drafts alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn batches_held_behind_a_catch_up_are_each_members_own() {
    let (ann, ben) = (MemberId::from_ulid(ulid(4_000_001)), MemberId::from_ulid(ulid(4_000_002)));
    let synth = Synth::new();
    synth.put_all((1..3_001).map(|n| thread(n, None, "asleep", Opener::Member, false, START + n as i64, &ann)).collect());
    let hub = SynthHub::start(synth.clone(), &ann, quick(), Some(4_096)).await;
    hub.tokens.pair("ben", &ben);
    hub.level().await;
    let mut screens = Vec::new();
    for token in ["owner", "ben"] {
        screens.push((token, Client::dial_with(hub.addr, hello(token, Have::default(), (false, false)), Some(4_096)).await));
    }
    // While neither has read its catch-up.
    for n in 0..20 {
        synth.put_all(vec![draft(&ann, "new:home", &format!("ann-{n}")), draft(&ben, "new:home", &format!("ben-{n}"))]);
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    synth.gone(key(&ann, "new:home"));
    let rev = synth.rev();
    for (token, mut client) in screens {
        client.reach(rev).await;
        let own = if token == "ben" { &ben } else { &ann };
        assert!(told(&client).iter().all(|(id, _)| id.starts_with(own.as_str())), "{token}: {:?}", told(&client));
        let last: Vec<String> = client.rows[1].values().filter_map(|row| if let AnyRow::ComposerDraft(d) = row { Some(d.words.clone()) } else { None }).collect();
        assert_eq!(last, if token == "ben" { vec!["ben-19".to_owned()] } else { Vec::new() }, "{token}");
    }
    hub.stop();
}
