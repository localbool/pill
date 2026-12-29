//! Review 1 P2-9 (i): a standalone terminal is the workspace's owner's
//! alone, through the hub's real rows (`RecordRows`) as the feed asks them.
//! A member who is not the owner, and an owner whose access was revoked,
//! are refused all nine asks: the six that wait (open, list, subscribe,
//! status, close, the machine's clipboard) with the owner-only reason before any machine is asked,
//! and the three taken at once (input, resize, unsubscribe) because their
//! line never subscribed (an unsubscribe of a terminal never watched only
//! lets go of nothing). The owner passes the gate and is told what the
//! machine's state says.
//!
//! Run with `cargo test -p pill-hub --test nodes terminal_owner_gate::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::client::{FeedFrame, Wanted};
use pill_proto::terminal::TERMINAL_MACHINE_OFFLINE;
use pill_proto::{IdGen, Member, MemberId, MemberRole, NodeId, Revision};

const STUDIO: &str = "nod_01JD0000000000000000000001";

fn member_row(id: &MemberId, name: &str, role: MemberRole, revoked: bool) -> Member {
    Member { id: id.clone(), name: name.into(), role, revoked, whats_new_seen: None, ui_prefs: None, notification_prefs: None, in_app_read_at: None, rev: Revision(1), created_rev: Revision(1) }
}

/// The nine asks of a terminal on `node`, by name.
fn asks(node: &NodeId) -> Vec<(&'static str, Wanted)> {
    let id = || "pty-1".to_owned();
    vec![
        ("open", Wanted::TerminalOpen { node: node.clone(), cwd: None, cols: 80, rows: 24, shell: None }),
        ("list", Wanted::TerminalList { node: Some(node.clone()) }),
        ("subscribe", Wanted::TerminalSubscribe { node: node.clone(), terminal_id: id(), after_seq: None }),
        ("status", Wanted::TerminalStatus { node: node.clone(), terminal_id: id() }),
        ("close", Wanted::TerminalClose { node: node.clone(), terminal_id: id() }),
        ("clipboard", Wanted::TerminalClipboardRead { node: node.clone() }),
        ("input", Wanted::TerminalInput { node: node.clone(), terminal_id: id(), viewer_id: "tab".into(), seq: 1, data_b64: "bHM=".into() }),
        ("resize", Wanted::TerminalResize { node: node.clone(), terminal_id: id(), cols: 80, rows: 24 }),
        ("unsubscribe", Wanted::TerminalUnsubscribe { node: node.clone(), terminal_id: id() }),
    ]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn every_terminal_ask_is_the_owners_alone() {
    let scratch = Scratch::new("terminal-owner-gate");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let config = Config::at(&data);
    let owner: MemberId = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    // Members written in before the hub opens the record (no command makes
    // one yet): one who is not the owner, one who was and is revoked, one
    // member revoked.
    let mut ids = IdGen::new();
    let (bea, cy, dee): (MemberId, MemberId, MemberId) = (ids.id(2), ids.id(3), ids.id(4));
    {
        let db = rusqlite::Connection::open(config.record_path()).unwrap();
        for row in [member_row(&bea, "Bea", MemberRole::Member, false), member_row(&cy, "Cy", MemberRole::Owner, true), member_row(&dee, "Dee", MemberRole::Member, true)] {
            db.execute(
                "INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) VALUES (?1, 1, 1, 0, ?2, ?3)",
                rusqlite::params![row.id.as_str(), serde_json::to_string(&row).unwrap(), row.revoked as i64],
            )
            .unwrap();
        }
    }
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let needs = hub.needs();
    let studio = NodeId::parse(STUDIO).unwrap();
    let mut req = 100u64;

    for (who, member) in [("a member", &bea), ("a revoked owner", &cy), ("a revoked member", &dee)] {
        let line = req;
        for (name, wanted) in asks(&studio) {
            req += 1;
            let taken_at_once = matches!(wanted, Wanted::TerminalInput { .. } | Wanted::TerminalResize { .. } | Wanted::TerminalUnsubscribe { .. });
            needs.rows.arrived(line, member, req, &wanted);
            let now = needs.rows.ask_now(line, member, req, &wanted);
            let answer = needs.rows.ask_on(line, member.clone(), req, wanted).await;
            if taken_at_once {
                let now = now.unwrap_or_else(|| panic!("{name} is not taken at once"));
                match name {
                    // Lets go of nothing: the line watches nothing.
                    "unsubscribe" => {
                        assert!(matches!(now, Ok(FeedFrame::TerminalAck(_))), "{who} {name}: {now:?}");
                        assert!(matches!(answer, Ok(FeedFrame::TerminalAck(_))), "{who} {name}: {answer:?}");
                    }
                    _ => {
                        assert_eq!(now.unwrap_err(), pill_hub::terminals::NOT_SUBSCRIBED, "{who} {name}");
                        assert_eq!(answer.unwrap_err(), pill_hub::terminals::NOT_SUBSCRIBED, "{who} {name}");
                    }
                }
            } else {
                assert!(now.is_none(), "{who} {name} was taken at once");
                assert_eq!(answer.unwrap_err(), pill_hub::clients::TERMINAL_OWNER_ONLY, "{who} {name}");
            }
        }
        req += 100;
    }

    // The owner passes the gate: told the machine is not connected.
    let line = req;
    for (name, wanted) in asks(&studio).into_iter().take(6) {
        req += 1;
        needs.rows.arrived(line, &owner, req, &wanted);
        let answer = needs.rows.ask_on(line, owner.clone(), req, wanted).await;
        assert_eq!(answer.unwrap_err(), TERMINAL_MACHINE_OFFLINE, "the owner's {name}");
    }
}
