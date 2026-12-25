//! Pages through the hub: a page's content is sent with `page.create` or
//! `page.add_version`, the hub keeps it and gives the record only where it
//! is kept, and a client reads a page and any version's content back over
//! sync.
//!
//! Run with `cargo test -p pill-hub --test memory pages::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::pages::Pages;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::client::{ClientFrame, GetRequest, Wanted};
use pill_proto::{Page, PageId};
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pages_content_is_kept_by_the_hub_and_read_over_sync() {
    let scratch = Scratch::new("pages");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(now_ms()));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let needs = hub.needs();
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    let project = client.created("project.create", json!({ "name": "CI capacity" }));

    let first = "# Capacity report\n\nOver the last 11 runs the 182 jobs used 34,864 s.";
    let id = client.created("page.create", json!({ "project": project, "title": "capacity-report.md", "kind": "markdown", "content": first }));
    let id = PageId::parse(&id).unwrap();
    // The record holds where the content is, not the content.
    let row: Page = hub.record.read({ let id = id.clone(); move |store| store.find::<Page>(id.as_str()) }).await.unwrap().unwrap();
    assert_eq!(row.versions[0].blob, Pages::blob_of(first));
    let log = std::fs::read(hub.config.record_path()).unwrap();
    assert!(!String::from_utf8_lossy(&log).contains("34,864"), "the content never reaches the record's file");

    let second = "# Capacity report\n\nOver the last 12 runs the 182 jobs used 35,010 s.";
    client.done("page.add_version", json!({ "page": id, "content": second }));
    let latest = needs.rows.page(id.clone(), None).await.unwrap().expect("the page");
    assert_eq!((latest.version, latest.content.as_str()), (2, second));
    assert_eq!(latest.page.versions.len(), 2);
    let earlier = needs.rows.page(id.clone(), Some(1)).await.unwrap().expect("version 1");
    assert_eq!(earlier.content, first);
    assert!(needs.rows.page(id.clone(), Some(9)).await.unwrap().is_none(), "no such version");

    // A blob this hub does not keep, an empty content, and a content and a
    // blob that differ are refused; the same blob as a kept content is not.
    assert!(client.cmd("page.add_version", json!({ "page": id, "blob": Pages::blob_of("never sent") })).is_err());
    assert!(client.cmd("page.add_version", json!({ "page": id, "content": "  " })).is_err());
    assert!(client.cmd("page.add_version", json!({ "page": id, "content": "a third", "blob": Pages::blob_of("other") })).is_err());
    let again = client.done("page.add_version", json!({ "page": id, "blob": Pages::blob_of(first) }));
    assert_eq!(again["output"]["kind"], "done", "{again}");
    assert_eq!(needs.rows.page(id.clone(), None).await.unwrap().unwrap().content, first);

    // How a client asks for it.
    let frame: ClientFrame = serde_json::from_value(json!({ "t": "get", "req": 7, "what": "page", "page": id, "version": 2 })).unwrap();
    assert_eq!(frame, ClientFrame::Get(GetRequest { req: 7, what: Wanted::Page { page: id.clone(), version: Some(2) } }));
}
