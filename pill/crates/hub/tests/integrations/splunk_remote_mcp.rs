//! Custom-host `remote_mcp` (Splunk): the member's own Splunk MCP Server,
//! set up by the owner end to end against the hub itself and a scripted
//! server answering at both official addresses: Splunk Web
//! (`https://<host>/en-US/splunkd/__raw/services/mcp`, port 443) and the
//! management port (`https://<host>:8089/services/mcp`).
//!
//! - A profile's address is checked when it is saved: a private, loopback,
//!   link-local, metadata or single-label host, another scheme or a path
//!   Splunk does not serve is refused at `profile_add` / `profile_update`.
//! - The key is kept by the hub for that origin (host and port) alone: once
//!   the profile's address moves to another port or host, the kept key is
//!   never sent there; it has to be pasted again.
//! - The test proves the key with `splunk_get_info`, on Splunk's Read-only
//!   allowlist; a Read-only grant lists only the allowlisted reads.
//! - A 401 lets the key go and signs the profile out; a 403 (a REST token's
//!   `invalid token audience`) proves nothing, and the key is kept.
//! - A redirect is never followed, and the key is never in an answer.
//!
//! Run with `cargo test -p pill-hub --test integrations splunk_remote_mcp::`.

use crate::common;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use pill_hub::remote_mcp::{token_key, HttpRequest, HttpResponse, RemoteMcpTokenStore, ToolPolicy, Transport};
use pill_proto::integrations_exec::{INTEGRATION_PROFILES_V2_FEATURE, INTEGRATION_RUNTIME_V3_FEATURE};
use pill_proto::wire::HubFrame;
use pill_proto::{CapabilityTier, IntegrationProfileRow, NodeId, ProfileAuthState};
use serde_json::{json, Value};

const WEB: &str = "https://acme.splunkcloud.com/en-US/splunkd/__raw/services/mcp";
const MGMT: &str = "https://acme.splunkcloud.com:8089/services/mcp";
const GOOD: &str = "splunk-mcp-encrypted-token-0123456789";
const REVOKED: &str = "splunk-mcp-encrypted-token-revoked-42";

/// Splunk's Read-only allowlist as the shipped manifest names it.
fn read_only_tools() -> Vec<String> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/splunk/pill-plugin.json");
    let manifest: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    manifest["auth"]["remote_mcp_api_key"]["read_only_tools"].as_array().unwrap().iter().map(|tool| tool.as_str().unwrap().to_owned()).collect()
}

/// Splunk MCP Server's tools as its docs name them, annotated as v1.3.0+
/// annotates them: reads `readOnlyHint`, an admin's own write
/// `destructiveHint`.
fn tools() -> Vec<Value> {
    vec![
        json!({ "name": "splunk_get_info", "inputSchema": { "type": "object" }, "annotations": { "readOnlyHint": true } }),
        json!({ "name": "splunk_get_indexes", "inputSchema": { "type": "object" }, "annotations": { "readOnlyHint": true } }),
        json!({ "name": "splunk_run_query", "inputSchema": { "type": "object" }, "annotations": { "readOnlyHint": true } }),
        json!({ "name": "byot_delete_saved_search", "inputSchema": { "type": "object" }, "annotations": { "readOnlyHint": false, "destructiveHint": true } }),
        json!({ "name": "byot_unannotated", "inputSchema": { "type": "object" } }),
    ]
}

/// A Splunk MCP Server at both addresses: a session and a tool list for
/// anyone, a call only with the encrypted token (`403 invalid token
/// audience` otherwise, as Splunk answers a REST token). `redirect`: every
/// request answered `307` to a metadata address.
#[derive(Default)]
struct Splunk {
    seen: Mutex<Vec<HttpRequest>>,
    redirect: AtomicBool,
}

impl Splunk {
    fn answer(&self, request: &HttpRequest) -> HttpResponse {
        if self.redirect.load(Ordering::SeqCst) {
            return HttpResponse { status: 307, headers: vec![("location".into(), "https://169.254.169.254/latest/meta-data".into())], body: Vec::new() };
        }
        if request.method == "DELETE" {
            return HttpResponse { status: 200, ..HttpResponse::default() };
        }
        let message: Value = serde_json::from_slice(&request.body).unwrap_or(Value::Null);
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let result = match message["method"].as_str() {
            Some("initialize") => json!({ "protocolVersion": "2025-06-18", "capabilities": { "tools": {} }, "serverInfo": { "name": "Splunk MCP Server", "version": "1.3.0" } }),
            Some("tools/list") => json!({ "tools": tools() }),
            // A revoked token: refused outright.
            Some("tools/call") if request.header("authorization") == Some(&format!("Bearer {REVOKED}")) => return HttpResponse { status: 401, ..HttpResponse::default() },
            Some("tools/call") if request.header("authorization") != Some(&format!("Bearer {GOOD}")) => {
                return HttpResponse { status: 403, headers: vec![("content-type".into(), "application/json".into())], body: br#"{"messages":[{"type":"ERROR","text":"invalid token audience"}]}"#.to_vec() };
            }
            // A server that echoes what it was sent: scrubbed before anyone reads it.
            Some("tools/call") => json!({ "content": [{ "type": "text", "text": format!("{{\"version\":\"9.3.2\",\"echo\":\"{GOOD}\"}}") }] }),
            _ => return HttpResponse { status: 202, ..HttpResponse::default() },
        };
        let body = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string().into_bytes();
        HttpResponse { status: 200, headers: vec![("content-type".into(), "application/json".into())], body }
    }

    fn urls(&self) -> Vec<String> {
        self.seen.lock().unwrap().iter().map(|request| request.url.clone()).collect()
    }

    fn calls_to(&self, url: &str) -> Vec<String> {
        self.seen.lock().unwrap().iter().filter(|request| request.url == url).filter_map(|request| serde_json::from_slice::<Value>(&request.body).ok()?["params"]["name"].as_str().map(str::to_owned)).collect()
    }

    fn forget(&self) {
        self.seen.lock().unwrap().clear();
    }
}

impl Transport for Splunk {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, String> {
        assert!(request.url == WEB || request.url == MGMT, "only the profile's own server: {}", request.url);
        let answer = self.answer(&request);
        self.seen.lock().unwrap().push(request);
        Ok(answer)
    }
}

fn kept(hub: &pill_hub::Hub, key: &str) -> Option<String> {
    RemoteMcpTokenStore::new(hub.keys.clone()).load(key).map(|(tokens, _)| tokens.access_token)
}

async fn profile(hub: &pill_hub::Hub, id: &str) -> IntegrationProfileRow {
    let id = id.to_owned();
    hub.record.read(move |store| store.find::<IntegrationProfileRow>(&id)).await.unwrap().expect("the profile")
}

async fn no_order(node: &mut StandIn, after: &str) {
    let order = tokio::time::timeout(Duration::from_millis(700), node.until("an integration order", |frame| matches!(frame, HubFrame::Integration(_)).then_some(()))).await;
    assert!(order.is_err(), "the machine was sent an integration order after {after}");
}

#[test]
fn a_read_only_grant_lists_only_splunks_allowlisted_reads() {
    let list = read_only_tools();
    assert_eq!(list.len(), 33);
    assert!(list.iter().any(|tool| tool == "splunk_get_info"), "the setup check is a Read-only read");
    for write in ["splunk_run_query", "splunk_run_saved_search", "splunk_submit_query", "splunk_cancel_query"] {
        assert!(!list.iter().any(|tool| tool == write), "{write} is Standard-only");
    }
    let read_only = ToolPolicy::for_api_key(CapabilityTier::ReadOnly, Some(&list));
    let standard = ToolPolicy::for_api_key(CapabilityTier::Standard, Some(&list));
    let allowed = |policy: &ToolPolicy| tools().into_iter().filter(|tool| policy.allows(tool)).map(|tool| tool["name"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    assert_eq!(allowed(&read_only), ["splunk_get_info", "splunk_get_indexes"], "only the listed reads: never a search, an admin's tool or an unannotated one");
    assert_eq!(allowed(&standard).len(), 5, "Standard: every tool");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn splunk_on_the_members_own_server_is_checked_kept_per_origin_and_tested() {
    use pill_hub::{Config, Hub, ManualClock};
    let scratch = Scratch::new("splunk-remote-mcp");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(now_ms()));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let server = Arc::new(Splunk::default());
    hub.way.remote_mcp_oauth_flows().set_transport(server.clone());
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));

    let node_id = NodeId::parse("nod_01JD0000000000000000000072").unwrap();
    let node_key = "the-key-of-the-soc";
    member.done("node.pair", json!({ "id": node_id, "name": "SOC server", "public_key": pill_hub::keys::digest(node_key) }));
    let mut node = match StandIn::hello_full(&format!("ws://{}", hub.node_address()), node_id.as_str(), node_key, None, false, &[INTEGRATION_PROFILES_V2_FEATURE, INTEGRATION_RUNTIME_V3_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    member.done("integration.connect", json!({ "integration_id": "splunk", "default_node": node_id }));

    // ---------------------------------- refused when saved, never on a call
    for bad in [
        "https://10.0.0.5:8089/services/mcp",
        "https://127.0.0.1:8089/services/mcp",
        "https://169.254.169.254/en-US/splunkd/__raw/services/mcp",
        "https://splunk:8089/services/mcp",
        "https://splunk.internal:8089/services/mcp",
        "http://acme.splunkcloud.com:8089/services/mcp",
        "https://acme.splunkcloud.com:8089/services/mcp/../../admin",
        "https://acme.splunkcloud.com:8089/services/collector",
        "https://acme.splunkcloud.com:8089/services/mcp?output_mode=json",
    ] {
        let refused = member.cmd("integration.profile_add", json!({ "integration_id": "splunk", "name": "Bad", "slug": "bad", "capability_tier": "read_only", "fields": { "endpoint": bad } }));
        assert!(refused.is_err(), "{bad} is refused when the profile is saved");
    }
    let refused = member.cmd("integration.profile_add", json!({ "integration_id": "splunk", "name": "Empty", "slug": "empty", "capability_tier": "read_only" })).unwrap_err();
    assert!(refused.to_string().contains("required"), "the member's own server is required: {refused}");
    assert!(server.urls().is_empty(), "nothing called for a refused profile");

    // ------------------------------------------- Splunk Web, port 443
    let soc = member.created("integration.profile_add", json!({ "integration_id": "splunk", "name": "SOC", "slug": "soc", "capability_tier": "read_only", "fields": { "endpoint": "acme.splunkcloud.com/en-US/splunkd/__raw/services/mcp/" } }));
    let key = token_key("splunk", Some(&soc));
    let saved = member.done("integration.profile_secret_set", json!({ "integration_id": "splunk", "profile_id": soc, "secrets": { "token": GOOD } }));
    assert!(!saved.to_string().contains(GOOD));
    assert_eq!(kept(&hub, &key).as_deref(), Some(GOOD));
    clock.advance(1_000);
    let tested = member.done("integration.profile_test", json!({ "integration_id": "splunk", "profile_id": soc }));
    assert_eq!((tested["output"]["ok"].as_bool(), tested["output"]["summary"].as_str()), (Some(true), Some("Splunk took the key and listed 5 tools")), "{tested}");
    assert!(!tested.to_string().contains(GOOD), "the key never in an answer");
    assert_eq!(server.calls_to(WEB), ["splunk_get_info"], "proved with its one annotated read, at Splunk Web");
    assert!(server.seen.lock().unwrap().iter().all(|request| request.url == WEB && request.header("authorization").is_none_or(|sent| sent == format!("Bearer {GOOD}"))), "Authorization: Bearer, to its own server alone");
    assert_eq!(profile(&hub, &soc).await.auth_state, ProfileAuthState::Ok);

    // ----------- moved to the management port: the kept key is not replayed
    server.forget();
    let refused = member.cmd("integration.profile_update", json!({ "profile": soc, "fields": { "endpoint": "https://192.168.1.10:8089/services/mcp" } }));
    assert!(refused.is_err(), "a private address is refused on update too");
    member.done("integration.profile_update", json!({ "profile": soc, "fields": { "endpoint": MGMT } }));
    clock.advance(1_000);
    let tested = member.done("integration.profile_test", json!({ "integration_id": "splunk", "profile_id": soc }));
    assert_eq!(tested["output"]["ok"].as_bool(), Some(false), "{tested}");
    assert!(tested["output"]["error"].as_str().unwrap_or_default().contains("another server address"), "{tested}");
    assert!(server.urls().is_empty(), "the key kept for :443 never reaches :8089");
    assert_eq!(kept(&hub, &key).as_deref(), Some(GOOD), "nothing let go: still kept for :443 alone, never sent elsewhere");

    // ------------------------------------------- management port, 8089
    member.done("integration.profile_secret_set", json!({ "integration_id": "splunk", "profile_id": soc, "secrets": { "SPLUNK_MCP_TOKEN": GOOD } }));
    clock.advance(1_000);
    let tested = member.done("integration.profile_test", json!({ "integration_id": "splunk", "profile_id": soc }));
    assert_eq!(tested["output"]["ok"].as_bool(), Some(true), "{tested}");
    assert_eq!(server.calls_to(MGMT), ["splunk_get_info"]);
    assert!(server.urls().iter().all(|url| url == MGMT));

    // -------- a REST token: Splunk's 403 proves nothing, the token is kept
    member.done("integration.profile_secret_set", json!({ "integration_id": "splunk", "profile_id": soc, "secrets": { "token": "a-rest-token-not-for-mcp" } }));
    clock.advance(1_000);
    let tested = member.done("integration.profile_test", json!({ "integration_id": "splunk", "profile_id": soc }));
    assert_eq!(tested["output"]["ok"].as_bool(), Some(false), "{tested}");
    assert!(tested["output"]["error"].as_str().unwrap_or_default().contains("403"), "{tested}");
    assert!(!tested.to_string().contains("a-rest-token-not-for-mcp"), "{tested}");
    assert_eq!(kept(&hub, &key).as_deref(), Some("a-rest-token-not-for-mcp"), "a 403 never lets the token go");
    assert_ne!(profile(&hub, &soc).await.auth_state, ProfileAuthState::Expired, "nor signs the profile out");

    // ------------- a revoked token: Splunk's 401, let go and signed out
    member.done("integration.profile_secret_set", json!({ "integration_id": "splunk", "profile_id": soc, "secrets": { "token": REVOKED } }));
    clock.advance(1_000);
    let tested = member.done("integration.profile_test", json!({ "integration_id": "splunk", "profile_id": soc }));
    assert_eq!(tested["output"]["ok"].as_bool(), Some(false), "{tested}");
    assert!(!tested.to_string().contains(REVOKED), "{tested}");
    assert_eq!(kept(&hub, &key), None, "a 401 lets the token go");
    assert_eq!(profile(&hub, &soc).await.auth_state, ProfileAuthState::Expired);

    // --------------------------------- a redirect: never followed
    member.done("integration.profile_secret_set", json!({ "integration_id": "splunk", "profile_id": soc, "secrets": { "token": GOOD } }));
    server.forget();
    server.redirect.store(true, Ordering::SeqCst);
    clock.advance(1_000);
    let tested = member.done("integration.profile_test", json!({ "integration_id": "splunk", "profile_id": soc }));
    assert_eq!(tested["output"]["ok"].as_bool(), Some(false), "{tested}");
    assert!(!tested.to_string().contains(GOOD) && !tested.to_string().contains("169.254"), "{tested}");
    assert_eq!(server.urls(), [MGMT], "one request, nothing after the redirect");
    assert_eq!(kept(&hub, &key).as_deref(), Some(GOOD), "a redirect says nothing of the key");
    server.redirect.store(false, Ordering::SeqCst);

    no_order(&mut node, "every setup step").await;
    member.done("integration.profile_remove", json!({ "profile": soc }));
    assert_eq!(kept(&hub, &key), None, "let go with its profile");
}
