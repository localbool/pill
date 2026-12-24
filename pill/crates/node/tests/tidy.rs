//! The node's file is tidied once the node is up (its log, its engine,
//! what the engine lost put back), off the way to the hub's welcome: what
//! the tidying did is in the node's log, and the file is tidied when it is
//! read after.

mod common;

use std::time::{Duration, Instant};

use common::*;
use pill_node::store::Store;

const SOON: Duration = Duration::from_secs(60);

/// The log as plain text: no colour codes between a field and its value.
fn plain(log: &str) -> String {
    let mut out = String::with_capacity(log.len());
    let mut chars = log.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_tidying_is_in_the_nodes_log_and_the_file_is_tidied() {
    let scratch = Scratch::new("tidy");
    let path = scratch.dir.join("node").join("node.sqlite3");
    // A file as a node from before the tidying left it: a done order's
    // frame kept whole, and a list of tools no thread names.
    {
        let store = Store::open(&path).unwrap();
        store.set_meta("seeded", "1").unwrap();
    }
    {
        let db = rusqlite::Connection::open(&path).unwrap();
        let big = format!("{{\"frame\":\"tools\",\"pad\":\"{}\"}}", "x".repeat(10_000));
        db.execute(
            "INSERT INTO inbox (id, frame, done, ok, at) VALUES ('done-long-ago', ?1, 1, 1, 1)",
            [&big],
        )
        .unwrap();
        db.execute(
            "INSERT INTO tool_catalogs (hash, tools) VALUES ('named-by-nothing', '[]')",
            [],
        )
        .unwrap();
    }

    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    let deadline = Instant::now() + SOON;
    let line = loop {
        let log = plain(&node.log());
        if let Some(line) = log
            .lines()
            .find(|line| line.contains("the node's file was tidied"))
        {
            break line.to_owned();
        }
        assert!(
            Instant::now() < deadline,
            "no tidying in the node's log:\n{}",
            node.log_tail()
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert!(line.contains("blanked=Some(1)"), "{line}");
    assert!(line.contains("forgotten=Some(1)"), "{line}");
    let log = plain(&node.log());
    let starting = log.find("node starting").expect("the node's first line");
    let started = log.find("engine started").expect("the engine's start");
    let tidied = log.find("the node's file was tidied").unwrap();
    assert!(
        starting < tidied,
        "the tidying is logged once the log is up:\n{}",
        node.log_tail()
    );
    assert!(
        started < tidied,
        "the tidying starts only once the node is up:\n{}",
        node.log_tail()
    );
    node.stop();

    let db = rusqlite::Connection::open(&path).unwrap();
    let frame: String = db
        .query_row(
            "SELECT frame FROM inbox WHERE id = 'done-long-ago'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(frame.is_empty());
    let lists: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tool_catalogs WHERE hash = 'named-by-nothing'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(lists, 0);
}
