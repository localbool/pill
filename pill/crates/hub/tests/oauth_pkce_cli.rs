//! A program's own OAuth sign-in run by the hub (`oauth_pkce` with a
//! `token_env`), end to end through the owner's own commands, the hub's
//! callback and a machine that keeps the profile, against a scripted Zoho
//! token endpoint: Zoho Cliq in its EU data center.
//!
//! - Started, polled, finished and called off through the very commands a
//!   hosted server's sign-in uses (`integration.remote_mcp_oauth_*`), its
//!   flow ids `opk_`; the browser's return only stages, nothing is traded
//!   until the owner's poll; a pasted return finishes as the callback's does.
//! - The redirect: the hub's own callback on a public `https://` name, the
//!   loopback address pasted back on a tailnet's.
//! - The sign-in kept sealed on the hub (the refresh token and the client's
//!   secret never in a row, never on the machine); the machine handed the
//!   access token alone, once per token.
//! - Renewed when it runs out, its refresh token rotated; two calls at once
//!   renew it once; a renewal reaching past reading, or one Zoho refuses for
//!   good (`invalid_code`), signs the profile out and takes the machine's
//!   token back; a signed-out profile is refused, its token taken back
//!   again; a hosted server's sign-in kept before, or kept while a renewal
//!   is in flight, is never handed over (nor let go), whether that renewal
//!   worked, reached past reading or was refused for good; a program's kept
//!   while one is in flight is the one handed over, never let go by a
//!   renewal of the sign-in before it; one let go while a renewal is in
//!   flight is never marked signed out by it.
//! - The hub's own refresher renews and hands over, and waits after a
//!   failure, and leaves a hosted server's sign-in alone; a lowered level
//!   lets the sign-in go on the machine too.
//! - A renewal that answers `"scope": null` is kept, as one that leaves it
//!   out; one refused for its scopes (`invalid_scope`) says the profile needs
//!   a new sign-in and keeps the one it has, good again once it renews.
//! - Zendesk, whose token endpoint grants `read write` where a token
//!   request names no scope: the level's own scopes are sent there, for the
//!   code and for each renewal, and a grant (or a renewal) past them, or one
//!   the answer does not say, is refused at Standard as at Read-only. Zoho
//!   Cliq's token requests name none, as before.
//! - A profile kept at a level its manifest has since dropped signs in at
//!   the nearest offered under it, as a hosted server's does; that level
//!   asked for outright is refused.
//!
//! Every name, address and secret here is synthetic.
//!
//! Run with `cargo test -p pill-hub --test oauth_pkce_cli`.

mod common;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use common::*;
use pill_hub::remote_mcp::{token_key, DynTransport, HttpRequest, HttpResponse, RemoteMcpTokenStore, RemoteMcpTokens, Transport};
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::integrations_exec::{IntegrationAnswer, IntegrationOp, IntegrationOrder, IntegrationResult, INTEGRATION_EXEC_FEATURE, INTEGRATION_PROFILES_V2_FEATURE};
use pill_proto::wire::{HubFrame, NodeFrame};
use pill_proto::{IntegrationProfileRow, ProfileAuthState};
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
/// How long the studio waits for an order it should be sent.
const QUICK: std::time::Duration = std::time::Duration::from_secs(20);
const TOKEN: &str = "https://accounts.zoho.eu/oauth/v2/token";
const CLIENT: &str = "1000.ABCDEFGHIJKLMNOPQRSTUVWX";
const SECRET: &str = "zoho-client-secret-0123456789";
const ORIGIN: &str = "https://hub.example.com";
const CALLBACK: &str = "https://hub.example.com/oauth/remote-mcp/callback";
const PASTE: &str = "http://127.0.0.1:51180/";
const ENV: &str = "ZOHO_CLIQ_ACCESS_TOKEN";

fn plugins() -> &'static PathBuf {
    static PLUGINS: OnceLock<PathBuf> = OnceLock::new();
    PLUGINS.get_or_init(|| {
        let root = std::env::temp_dir().join(format!("pill-oauth-pkce-plugins-{}", std::process::id()));
        // Each path whole and literal: the merge train's drift guard reads
        // them here, for RUNTIME_READS (pill-merge-train.mjs).
        for (name, manifest) in [
            ("zoho-cliq", Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/zoho-cliq/pill-plugin.json")),
            ("zendesk", Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/zendesk/pill-plugin.json")),
        ] {
            let to = root.join("integrations").join(name);
            std::fs::create_dir_all(&to).unwrap();
            std::fs::copy(manifest, to.join("pill-plugin.json")).unwrap();
        }
        // SAFETY (edition 2021: safe): set once, before any hub of this
        // process reads its catalog; the test drives the refresher itself.
        std::env::set_var("PILL_HUB_PLUGINS", &root);
        std::env::set_var("PILL_HUB_NO_OAUTH_REFRESHER", "1");
        root
    })
}

/// Zoho's token endpoint, scripted: a code traded for a first sign-in, a
/// refresh token rotated on each renewal; what it was sent is kept.
#[derive(Default)]
struct Zoho {
    seen: Mutex<Vec<String>>,
    minted: AtomicU32,
    /// The scope a renewal says it granted (none: says none).
    refresh_scope: Mutex<Option<Value>>,
    /// A renewal is refused with this `error` (Zoho: HTTP 200), or answered
    /// 503 where it is `"503"`.
    refuse_refresh: Mutex<Option<String>>,
    /// Run once, inside the next renewal's request: a sign-in kept while a
    /// renewal is in flight (after it read what is kept, before it saves).
    on_refresh: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl Zoho {
    fn bodies(&self) -> Vec<String> {
        self.seen.lock().unwrap().clone()
    }

    fn refreshes(&self) -> usize {
        self.bodies().iter().filter(|body| body.contains("grant_type=refresh_token")).count()
    }

    fn answer(&self, request: &HttpRequest) -> HttpResponse {
        let body = String::from_utf8_lossy(&request.body).into_owned();
        let json = |status: u16, value: Value| HttpResponse { status, headers: vec![("content-type".into(), "application/json".into())], body: value.to_string().into_bytes() };
        if request.method != "POST" || request.url != TOKEN {
            return HttpResponse { status: 404, ..HttpResponse::default() };
        }
        if body.contains("grant_type=refresh_token") {
            match self.refuse_refresh.lock().unwrap().clone() {
                Some(code) if code == "503" => return HttpResponse { status: 503, ..HttpResponse::default() },
                Some(code) => return json(200, json!({ "error": code })),
                None => {}
            }
        }
        let n = self.minted.fetch_add(1, Ordering::SeqCst) + 1;
        let mut answer = json!({ "access_token": format!("1000.at-{n}-0123456789"), "token_type": "Bearer", "expires_in": 3600, "api_domain": "https://www.zohoapis.eu" });
        // Zoho sends a refresh token on the first trade; this one rotates it
        // on every renewal, as a server may.
        answer["refresh_token"] = json!(format!("1000.rt-{n}-0123456789"));
        if body.contains("grant_type=refresh_token") {
            if let Some(scope) = self.refresh_scope.lock().unwrap().clone() {
                answer["scope"] = scope;
            }
        }
        json(200, answer)
    }
}

impl Transport for Zoho {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, String> {
        if String::from_utf8_lossy(&request.body).contains("grant_type=refresh_token") {
            let meanwhile = self.on_refresh.lock().unwrap().take();
            if let Some(meanwhile) = meanwhile {
                meanwhile();
            }
        }
        let answer = self.answer(&request);
        self.seen.lock().unwrap().push(String::from_utf8_lossy(&request.body).into_owned());
        Ok(answer)
    }
}

/// A query parameter of an address, percent-decoded as the tests need.
fn param(url: &str, name: &str) -> String {
    let query = url.split_once('?').map(|(_, q)| q).unwrap_or_default();
    query
        .split('&')
        .find_map(|pair| pair.split_once('=').filter(|(k, _)| *k == name).map(|(_, v)| v.replace("%3A", ":").replace("%2F", "/").replace("%2C", ",").replace("%20", " ")))
        .unwrap_or_default()
}

fn order_of(frame: &HubFrame) -> Option<IntegrationOrder> {
    match frame {
        HubFrame::Integration(order) => Some(order.clone()),
        _ => None,
    }
}

const STUDIO: &str = "nod_01JD0000000000000000000001";
const STUDIO_KEY: &str = "the-key-of-the-studio";

/// The studio on its line, saying what it runs.
async fn studio_on(hub: &Hub) -> StandIn {
    let address = format!("ws://{}", hub.node_address());
    match StandIn::hello_full(&address, STUDIO, STUDIO_KEY, None, false, &[INTEGRATION_EXEC_FEATURE, INTEGRATION_PROFILES_V2_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

struct World {
    _scratch: Scratch,
    hub: Hub,
    member: Client,
    who: Value,
    clock: Arc<ManualClock>,
    /// The machine that keeps the profile, while it is on its line.
    studio: Option<StandIn>,
    zoho: Arc<Zoho>,
    work: String,
    key: String,
}

impl World {
    async fn open(name: &str) -> World {
        let zoho = Arc::new(Zoho::default());
        World::open_on(name, zoho.clone(), zoho).await
    }

    /// As [`World::open`], every vendor reached through `transport`.
    async fn open_on(name: &str, zoho: Arc<Zoho>, transport: Arc<dyn DynTransport>) -> World {
        plugins();
        let scratch = Scratch::new(name);
        let data = scratch.dir.join("hub");
        std::fs::create_dir_all(&data).unwrap();
        let clock = Arc::new(ManualClock::at(T0));
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        // Background health checks (each renewing a sign-in it finds due)
        // never come due here: the test drives every renewal itself, as it
        // keeps the refresher off.
        config.integration_health_ms = Some(10 * 365 * 24 * 3_600_000);
        let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
        let hub = Hub::start(config, clock.clone()).await.unwrap();
        let who = json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() });
        let mut member = Client::connect(&hub.config.socket, who.clone());
        hub.way.remote_mcp_oauth_flows().set_transport(transport);
        let (id, key) = (STUDIO, STUDIO_KEY);
        member.done("node.pair", json!({ "id": id, "name": "studio", "public_key": pill_hub::keys::digest(key) }));
        let studio = Some(studio_on(&hub).await);
        member.done("integration.connect", json!({ "integration_id": "zoho-cliq", "default_node": id }));
        let work = member.created("integration.profile_add", json!({ "integration_id": "zoho-cliq", "name": "Work", "slug": "work", "capability_tier": "read_only", "fields": { "region": "eu", "client_id": CLIENT } }));
        let key = token_key("zoho-cliq", Some(&work));
        World { _scratch: scratch, hub, member, who, clock, studio, zoho, work, key }
    }

    fn node(&mut self) -> &mut StandIn {
        self.studio.as_mut().expect("the studio is on its line")
    }

    /// The studio's line goes.
    async fn away(&mut self) {
        if let Some(node) = self.studio.take() {
            node.close().await;
        }
    }

    /// The studio comes back on its line.
    async fn back(&mut self) {
        self.studio = Some(studio_on(&self.hub).await);
    }

    /// The owner's command, sent from a line of its own while the studio
    /// answers meanwhile.
    fn later(&self, name: &'static str, args: Value) -> tokio::task::JoinHandle<Result<Value, Value>> {
        let (socket, who) = (self.hub.config.socket.clone(), self.who.clone());
        tokio::task::spawn_blocking(move || Client::connect(&socket, who).cmd(name, args))
    }

    /// The studio answers its next order with `result`.
    async fn answers(&mut self, result: IntegrationResult) -> IntegrationOrder {
        let order = tokio::time::timeout(QUICK, self.node().until("the studio's order", order_of)).await.expect("the studio is asked");
        self.node().send(&NodeFrame::IntegrationAnswer(IntegrationAnswer { id: order.id.clone(), result })).await;
        order
    }

    /// The studio keeps the token it is handed: which one.
    async fn keeps(&mut self) -> String {
        let order = self.answers(IntegrationResult::SecretsSaved { saved: vec![ENV.into()] }).await;
        let IntegrationOp::ProfileSecretSet { integration_id, profile, secrets } = &order.op else { panic!("not a token handed over: {:?}", order.op) };
        assert_eq!((integration_id.as_str(), profile.as_str()), ("zoho-cliq", "work"));
        assert_eq!(secrets.0.keys().collect::<Vec<_>>(), [ENV], "the access token alone, never the client's secret or the refresh token");
        secrets.0[ENV].clone()
    }

    /// The studio says its token is gone.
    async fn clears(&mut self) {
        let order = self.answers(IntegrationResult::SecretsCleared { cleared: vec![ENV.into()] }).await;
        assert!(matches!(&order.op, IntegrationOp::ProfileSecretClear { keys, .. } if keys == &vec![ENV.to_owned()]), "{:?}", order.op);
    }

    /// The studio's test passes.
    async fn probed(&mut self) {
        let order = self.answers(IntegrationResult::Probed { found: true, ok: true, reason: None }).await;
        assert!(matches!(&order.op, IntegrationOp::Probe { .. }), "{:?}", order.op);
    }

    fn kept(&self) -> Option<RemoteMcpTokens> {
        RemoteMcpTokenStore::new(self.hub.keys.clone()).load(&self.key).map(|(tokens, _)| tokens)
    }

    async fn profile(&self) -> IntegrationProfileRow {
        let id = self.work.clone();
        self.hub.record.read(move |store| store.find::<IntegrationProfileRow>(&id)).await.unwrap().unwrap()
    }

    /// A sign-in started at `tier`, its return pasted back, the studio
    /// handed its first token: that token.
    async fn sign_in(&mut self, tier: &str) -> String {
        let started = self.member.done("integration.remote_mcp_oauth_start", json!({ "integration_id": "zoho-cliq", "profile_id": self.work, "tier": tier, "secrets": { "client_secret": SECRET } }))["output"].clone();
        let (flow, state) = (started["flow_id"].as_str().unwrap().to_owned(), param(started["authorize_url"].as_str().unwrap(), "state"));
        let done = self.later("integration.remote_mcp_oauth_finish", json!({ "flow_id": flow, "returned_url": format!("{PASTE}?state={state}&code=1000.code-{tier}&location=eu") }));
        let token = self.keeps().await;
        assert_eq!(done.await.unwrap().unwrap()["output"]["state"], "done");
        // The sheet's test that follows a sign-in, staged as it would pass: a
        // profile no check has found good is never signed in on the token
        // alone (`itm_01MA7KBN3MNKNZXSTJW38FBPSA`).
        common::signed_in(&self.hub, &self.work).await;
        token
    }

    /// `integration.profile_test`, the studio answering what it is sent
    /// until its test; the test's answer.
    async fn tested(&mut self, handed: Option<&str>) -> Value {
        let asked = self.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": self.work }));
        if let Some(want) = handed {
            assert_eq!(self.keeps().await, want);
        }
        self.probed().await;
        asked.await.unwrap().unwrap()["output"].clone()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_programs_sign_in_is_run_kept_renewed_and_let_go_by_the_hub() {
    let mut w = World::open("oauth-pkce-cli").await;
    let flows = w.hub.way.remote_mcp_oauth_flows().clone();

    // ---------------------------------------- started on a public https name
    let started = w.member.done("integration.remote_mcp_oauth_start", json!({ "integration_id": "zoho-cliq", "profile_id": w.work, "secrets": { "client_secret": SECRET }, "callback_origin": ORIGIN }))["output"].clone();
    assert_eq!((started["kind"].as_str(), started["callback_mode"].as_str(), started["redirect_uri"].as_str()), (Some("integration_remote_mcp_oauth_started"), Some("hub"), Some(CALLBACK)), "{started}");
    let flow = started["flow_id"].as_str().unwrap().to_owned();
    assert!(flow.starts_with("opk_"), "{flow}");
    let authorize = started["authorize_url"].as_str().unwrap().to_owned();
    assert!(authorize.starts_with("https://accounts.zoho.eu/oauth/v2/auth?response_type=code&client_id=1000.ABCDEFGHIJKLMNOPQRSTUVWX&"), "the profile's own data center: {authorize}");
    assert_eq!(param(&authorize, "scope"), "ZohoCliq.Chats.READ,ZohoCliq.Channels.READ,ZohoCliq.Messages.READ,ZohoCliq.Users.READ,ZohoCliq.Attachments.READ", "Read-only's scopes alone, joined as Zoho takes them");
    assert_eq!((param(&authorize, "access_type"), param(&authorize, "code_challenge_method"), param(&authorize, "redirect_uri")), ("offline".into(), "S256".into(), CALLBACK.into()));
    assert!(!authorize.contains(SECRET) && !authorize.contains("resource="), "{authorize}");
    let state = param(&authorize, "state");

    // P1-1: polled, called back once, finished on the owner's poll.
    assert_eq!(w.member.done("integration.remote_mcp_oauth_poll", json!({ "flow_id": flow }))["output"]["state"], "pending");
    let (status, _) = pill_hub::remote_mcp_oauth::callback_answer(Some(&flows), &format!("/oauth/remote-mcp/callback?state={state}&code=1000.code-one&location=eu"));
    assert_eq!(status, 200);
    let (again, _) = pill_hub::remote_mcp_oauth::callback_answer(Some(&flows), &format!("/oauth/remote-mcp/callback?state={state}&code=1000.code-evil"));
    assert_eq!(again, 400, "a return is kept once");
    assert!(w.zoho.bodies().is_empty(), "nothing traded on the callback's GET");
    let polled = w.later("integration.remote_mcp_oauth_poll", json!({ "flow_id": flow }));
    assert_eq!(w.keeps().await, "1000.at-1-0123456789");
    let done = polled.await.unwrap().unwrap()["output"].clone();
    assert_eq!((done["state"].as_str(), done["profile"].as_str(), done["integration"].as_str()), (Some("done"), Some(w.work.as_str()), Some("zoho-cliq")), "{done}");
    let traded = w.zoho.bodies()[0].clone();
    for part in ["grant_type=authorization_code", "code=1000.code-one", "code_verifier=", "client_id=1000.ABCDEFGHIJKLMNOPQRSTUVWX", &format!("client_secret={SECRET}"), "redirect_uri=https%3A%2F%2Fhub.example.com%2Foauth%2Fremote-mcp%2Fcallback"] {
        assert!(traded.contains(part), "{part} in {traded}");
    }
    assert!(!traded.contains("resource=") && !traded.contains("code-evil"), "{traded}");
    assert!(!traded.contains("scope="), "no `scope_in_token_request`, no scope there: {traded}");
    let kept = w.kept().expect("kept sealed on the hub");
    assert_eq!((kept.access_token.as_str(), kept.refresh_token.as_deref(), kept.client_secret.as_deref()), ("1000.at-1-0123456789", Some("1000.rt-1-0123456789"), Some(SECRET)));
    assert_eq!(kept.expires_at_ms, Some(T0 + 3_600_000));
    // itm_01MA7KBN3MNKNZXSTJW38FBPSA: a new profile (unchecked) whose way in
    // has a test of its own (`check`) is never signed in on the token alone:
    // the sheet's test that follows signs it in, staged here as it would.
    assert_eq!(w.profile().await.auth_state, ProfileAuthState::Unchecked, "never signed in before its test passes");
    common::signed_in(&w.hub, &w.work).await;
    assert_eq!(w.profile().await.auth_state, ProfileAuthState::Ok);
    let row = w.member.get("row", json!({ "kind": "integration_profile", "id": w.work })).to_string();
    assert!(!row.contains("rt-1") && !row.contains(SECRET) && !row.contains("at-1"), "no token or secret in the record: {row}");
    assert_eq!(w.member.done("integration.remote_mcp_oauth_poll", json!({ "flow_id": flow }))["output"]["state"], "done", "told again");

    // ------------------- a tailnet's name: the loopback address, pasted; a cancel
    let tail = w.member.done("integration.remote_mcp_oauth_start", json!({ "integration_id": "zoho-cliq", "profile_id": w.work, "callback_origin": "https://hub.tail" }))["output"].clone();
    assert_eq!((tail["callback_mode"].as_str(), tail["redirect_uri"].as_str()), (Some("paste"), Some(PASTE)), "no vendor takes a .tail name: {tail}");
    let tail_flow = tail["flow_id"].as_str().unwrap().to_owned();
    let wrong = w.member.cmd("integration.remote_mcp_oauth_finish", json!({ "flow_id": tail_flow, "returned_url": format!("{PASTE}?state=another&code=x") })).unwrap_err();
    assert!(wrong.to_string().contains("another sign-in"), "{wrong}");
    let cancelled = w.member.done("integration.remote_mcp_oauth_cancel", json!({ "flow_id": tail_flow }))["output"].clone();
    assert_eq!(cancelled["cancelled"], true, "{cancelled}");
    assert!(w.member.cmd("integration.remote_mcp_oauth_poll", json!({ "flow_id": tail_flow })).is_err(), "gone once called off");
    assert_eq!(w.zoho.bodies().len(), 1, "nothing traded for either");

    // ----------------------------------------- fresh: tested, nothing handed again
    assert_eq!(w.tested(None).await["ok"], true);

    // ------------------------ run out: renewed, its refresh token rotated, handed over
    w.clock.advance(3_600_000);
    assert_eq!(w.tested(Some("1000.at-2-0123456789")).await["ok"], true);
    assert!(w.zoho.bodies()[1].contains("grant_type=refresh_token&refresh_token=1000.rt-1-0123456789"), "{}", w.zoho.bodies()[1]);
    assert!(!w.zoho.bodies()[1].contains("scope="), "nor in a renewal: {}", w.zoho.bodies()[1]);
    assert_eq!(w.kept().unwrap().refresh_token.as_deref(), Some("1000.rt-2-0123456789"), "rotated");

    // ------------------------------- two calls at once: renewed once, handed once
    w.clock.advance(3_600_000);
    let (one, two) = (w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work })), w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work })));
    let (mut handed, mut probes) = (0, 0);
    while probes < 2 {
        let order = tokio::time::timeout(QUICK, w.node().until("the studio's order", order_of)).await.expect("asked");
        let result = match &order.op {
            IntegrationOp::ProfileSecretSet { .. } => {
                handed += 1;
                IntegrationResult::SecretsSaved { saved: vec![ENV.into()] }
            }
            IntegrationOp::Probe { .. } => {
                probes += 1;
                IntegrationResult::Probed { found: true, ok: true, reason: None }
            }
            other => panic!("{other:?}"),
        };
        w.node().send(&NodeFrame::IntegrationAnswer(IntegrationAnswer { id: order.id.clone(), result })).await;
    }
    assert!(one.await.unwrap().is_ok() && two.await.unwrap().is_ok());
    assert_eq!((w.zoho.refreshes(), handed), (2, 1), "one renewal and one handing over for both");

    // --------------------- a renewal reaching past reading: signed out, taken back
    w.clock.advance(3_600_000);
    *w.zoho.refresh_scope.lock().unwrap() = Some(json!("ZohoCliq.Chats.READ,ZohoCliq.Messages.CREATE"));
    let asked = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work }));
    w.clears().await;
    let said = asked.await.unwrap().unwrap()["output"].clone();
    assert_eq!(said["ok"], false, "{said}");
    assert!(said["error"].as_str().unwrap().contains("reaches past reading"), "{said}");
    assert!(w.kept().is_none(), "let go");
    let row = w.profile().await;
    assert_eq!((row.auth_state, row.auth_reason.as_deref()), (ProfileAuthState::Expired, Some("Sign-in ended, sign in again")));
    *w.zoho.refresh_scope.lock().unwrap() = None;

    // P2-2: signed out, it is refused, and the machine's token taken back again.
    let asked = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work }));
    w.clears().await;
    let said = asked.await.unwrap().unwrap()["output"].clone();
    assert!(said["ok"] == false && said["error"].as_str().unwrap().contains("not signed in"), "{said}");

    // ---------------------- signed in again; Zoho refuses its renewal for good
    w.sign_in("read_only").await;
    assert_eq!(w.profile().await.auth_state, ProfileAuthState::Ok);
    w.clock.advance(3_600_000);
    *w.zoho.refuse_refresh.lock().unwrap() = Some("invalid_code".into());
    let asked = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work }));
    w.clears().await;
    let said = asked.await.unwrap().unwrap()["output"].clone();
    assert!(said["ok"] == false && said["error"].as_str().unwrap().contains("invalid_code"), "{said}");
    assert!(w.kept().is_none() && w.profile().await.auth_state == ProfileAuthState::Expired);
    *w.zoho.refuse_refresh.lock().unwrap() = None;

    // ------------------- a hosted server's sign-in kept before: never handed over
    let hosted = RemoteMcpTokens { resource: "https://cliq.zohomcp.eu/mcp/message".into(), ..w.sign_in_tokens() };
    RemoteMcpTokenStore::new(w.hub.keys.clone()).save(&w.key, &hosted, w.clock.advance(0)).unwrap();
    let said = w.member.done("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work }))["output"].clone();
    assert!(said["ok"] == false && said["error"].as_str().unwrap().contains("needs you to sign in again"), "{said}");
    let _ = w.hub.keys.drop_secret(&w.key);

    // -------------------- the hub's refresher: renews, hands over, waits after a failure
    let token = w.sign_in("read_only").await;
    assert!(token.starts_with("1000.at-"));
    w.clock.advance(3_600_000);
    let before = w.zoho.refreshes();
    let way = w.hub.way.clone();
    let all = tokio::spawn(async move { pill_hub::integrations::oauth_pkce::refresh_all(&way).await });
    let renewed = w.keeps().await;
    all.await.unwrap();
    assert_eq!(w.zoho.refreshes(), before + 1);
    assert_eq!(w.kept().unwrap().access_token, renewed);
    // R2-P2-1: renewed while the studio is away. Its token cannot be handed
    // over, but that is never a failed renewal: nothing waits longer, and
    // the next tick after it is back hands the very token over, renewing
    // nothing again.
    w.clock.advance(3_600_000);
    w.away().await;
    let before = w.zoho.refreshes();
    pill_hub::integrations::oauth_pkce::refresh_all(&w.hub.way).await;
    assert_eq!(w.zoho.refreshes(), before + 1, "renewed with the machine away");
    let renewed = w.kept().unwrap().access_token;
    w.back().await;
    let way = w.hub.way.clone();
    let all = tokio::spawn(async move { pill_hub::integrations::oauth_pkce::refresh_all(&way).await });
    assert_eq!(w.keeps().await, renewed, "handed over on the next tick, not held back");
    all.await.unwrap();
    assert_eq!(w.zoho.refreshes(), before + 1, "nothing renewed again");

    w.clock.advance(3_600_000);
    *w.zoho.refuse_refresh.lock().unwrap() = Some("503".into());
    pill_hub::integrations::oauth_pkce::refresh_all(&w.hub.way).await;
    pill_hub::integrations::oauth_pkce::refresh_all(&w.hub.way).await;
    assert_eq!(w.zoho.refreshes(), before + 2, "a failed renewal is not tried again at once");
    assert!(w.kept().is_some(), "a server that fails for now signs nothing out");
    *w.zoho.refuse_refresh.lock().unwrap() = None;

    // ------------------- a raise kept, then lowered: let go on the machine too
    w.sign_in("standard").await;
    assert_eq!(w.profile().await.capability_tier, pill_proto::CapabilityTier::Standard, "raised with the sign-in");
    let lowered = w.later("integration.profile_update", json!({ "profile": w.work, "capability_tier": "read_only" }));
    w.clears().await;
    assert!(lowered.await.unwrap().is_ok());
    assert!(w.kept().is_none());
    let row = w.profile().await;
    assert_eq!((row.auth_state, row.auth_reason.as_deref()), (ProfileAuthState::Expired, Some("Level lowered, sign in again")));
}

/// A renewal that says `"scope": null` is kept, and one refused with
/// `invalid_scope` (the client's allowed scopes narrowed after the sign-in)
/// tells the profile it needs a new sign-in without letting this one go: told
/// once, nothing taken back, and good again once the scopes are allowed.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_renewal_refused_for_its_scopes_asks_for_a_sign_in_and_keeps_the_one_it_has() {
    let mut w = World::open("oauth-pkce-invalid-scope").await;
    w.sign_in("read_only").await;

    w.clock.advance(3_600_000);
    *w.zoho.refresh_scope.lock().unwrap() = Some(Value::Null);
    let asked = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work }));
    let renewed = w.keeps().await;
    w.probed().await;
    assert_eq!(asked.await.unwrap().unwrap()["output"]["ok"], true, "`null` is as left out");
    assert_eq!(w.kept().unwrap().access_token, renewed);
    *w.zoho.refresh_scope.lock().unwrap() = None;

    w.clock.advance(3_600_000);
    let (before, good) = (w.kept().unwrap(), w.profile().await);
    assert_eq!(good.auth_state, ProfileAuthState::Ok);
    *w.zoho.refuse_refresh.lock().unwrap() = Some("invalid_scope".into());
    pill_hub::integrations::oauth_pkce::refresh_all(&w.hub.way).await;
    let told = w.profile().await;
    assert_eq!((told.auth_state, told.auth_reason.as_deref()), (ProfileAuthState::Expired, Some(pill_hub::integrations::oauth_pkce::SIGNED_OUT_REASON)));
    assert_eq!(told.health_incident_epoch, good.health_incident_epoch + 1, "an incident, so the owner's assistant is told");

    // Asked again: refused, saying why; the sign-in still kept as it was, the
    // profile told nothing new.
    let said = w.member.done("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work }))["output"].clone();
    let error = said["error"].as_str().unwrap();
    assert!(said["ok"] == false && error.contains("invalid_scope") && error.contains("Sign in again"), "{said}");
    let kept = w.kept().expect("the sign-in is never let go");
    assert_eq!((kept.access_token, kept.refresh_token), (before.access_token, before.refresh_token));
    assert_eq!(w.profile().await.rev, told.rev, "told once");

    // The scopes allowed again: renewed with the sign-in it kept. The first
    // order the studio is sent since is the new token: none was taken back.
    *w.zoho.refuse_refresh.lock().unwrap() = None;
    let asked = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work }));
    let renewed = w.keeps().await;
    w.probed().await;
    assert_eq!(asked.await.unwrap().unwrap()["output"]["ok"], true);
    assert_eq!(w.kept().unwrap().access_token, renewed);
    let row = w.profile().await;
    assert_eq!((row.auth_state, row.auth_reason), (ProfileAuthState::Ok, None), "good again by its own check");
}

/// A program's sign-in takes its return as the browser gives it, too: traded
/// for the redirect address it was started with, a paste for anywhere else
/// refused first with nothing traded.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_programs_return_is_pasted_as_the_browser_gives_it() {
    let mut w = World::open("oauth-pkce-cli-pasted").await;
    for (n, shape) in ["127.0.0.1:51180?{q}", "\"https://127.0.0.1:51180/?{q}\"", "{q}"].into_iter().enumerate() {
        let started = w.member.done("integration.remote_mcp_oauth_start", json!({ "integration_id": "zoho-cliq", "profile_id": w.work, "secrets": { "client_secret": SECRET } }))["output"].clone();
        assert_eq!(started["redirect_uri"].as_str(), Some(PASTE), "{started}");
        let (flow, state) = (started["flow_id"].as_str().unwrap().to_owned(), param(started["authorize_url"].as_str().unwrap(), "state"));
        let query = format!("state={state}&code=4/1000.code-pasted-{n}&location=eu");
        for wrong in ["127.0.0.1:9999/?{q}", "evil.example/?{q}", "ftp://127.0.0.1:51180/?{q}", "user@127.0.0.1:51180/?{q}", "/wrong?{q}"] {
            let pasted = wrong.replace("{q}", &query);
            let said = w.member.cmd("integration.remote_mcp_oauth_finish", json!({ "flow_id": flow, "returned_url": pasted })).unwrap_err().to_string();
            assert!(said.contains("not the address this sign-in sends you back to"), "{pasted}: {said}");
        }
        assert_eq!(w.member.done("integration.remote_mcp_oauth_poll", json!({ "flow_id": flow }))["output"]["state"], "pending", "still waiting");
        assert_eq!(w.zoho.bodies().len(), n, "nothing traded for a refused paste");
        let done = w.later("integration.remote_mcp_oauth_finish", json!({ "flow_id": flow, "returned_url": shape.replace("{q}", &query) }));
        w.keeps().await;
        assert_eq!(done.await.unwrap().unwrap()["output"]["state"], "done", "{shape}");
        let traded = w.zoho.bodies().pop().unwrap();
        assert!(traded.contains(&format!("code=4%2F1000.code-pasted-{n}")) && traded.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A51180%2F"), "{shape}: {traded}");
    }
}

/// A sign-in kept while a renewal is in flight (the renewal's write refused
/// as stale, what is kept read again): a hosted MCP server's is refused,
/// never handed to the machine and never let go; a program's is the one
/// handed over, not the renewal's own.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_kept_while_a_renewal_is_in_flight_is_checked_again() {
    let mut w = World::open("oauth-pkce-cas").await;
    w.sign_in("read_only").await;

    // ------------- a hosted server's sign-in lands mid-renewal: refused, kept
    w.clock.advance(3_600_000);
    let hosted = RemoteMcpTokens { resource: "https://cliq.zohomcp.eu/mcp/message".into(), ..w.sign_in_tokens() };
    w.meanwhile(hosted.clone());
    let before = w.zoho.refreshes();
    let said = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work })).await.unwrap().unwrap()["output"].clone();
    assert_eq!(w.zoho.refreshes(), before + 1, "renewed, its write refused as stale: what is kept read again");
    assert!(said["ok"] == false && said["error"].as_str().unwrap().contains("needs you to sign in again"), "{said}");
    let kept = w.kept().expect("the hosted sign-in is never let go");
    assert_eq!((kept.access_token.as_str(), kept.resource.as_str()), (hosted.access_token.as_str(), hosted.resource.as_str()));
    assert_eq!(w.profile().await.auth_state, ProfileAuthState::Ok, "never signed out");
    // Nothing was sent to the studio for it: the first order it is sent
    // after is the one this asks for (a token taken back, nothing kept).
    let _ = w.hub.keys.drop_secret(&w.key);
    let asked = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work }));
    w.clears().await;
    let said = asked.await.unwrap().unwrap()["output"].clone();
    assert!(said["ok"] == false && said["error"].as_str().unwrap().contains("not signed in"), "{said}");

    // ---------- a program's sign-in lands mid-renewal: the one handed over
    w.sign_in("read_only").await;
    w.clock.advance(3_600_000);
    let landed = RemoteMcpTokens { access_token: "1000.at-landed-0123456789".into(), refresh_token: Some("1000.rt-landed-0123456789".into()), expires_at_ms: Some(w.clock.advance(0) + 3_600_000), ..w.kept().unwrap() };
    assert!(landed.resource.is_empty());
    w.meanwhile(landed.clone());
    let before = w.zoho.refreshes();
    assert_eq!(w.tested(Some("1000.at-landed-0123456789")).await["ok"], true, "the newer sign-in, not the renewal's discarded token");
    assert_eq!(w.zoho.refreshes(), before + 1);
    let kept = w.kept().unwrap();
    assert_eq!((kept.access_token.as_str(), kept.refresh_token.as_deref(), kept.resource.as_str()), ("1000.at-landed-0123456789", Some("1000.rt-landed-0123456789"), ""), "the newer sign-in kept");
}

/// A renewal that would sign the profile out (reaching past reading, or
/// refused for good) lets go only the sign-in it read: one kept or let go
/// while it is in flight is left as it is, nothing is taken back from the
/// machine, the profile is never marked signed out, and the call fails all
/// the same. The hub's refresher leaves a hosted server's sign-in alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_out_lets_go_only_the_sign_in_it_read() {
    let mut w = World::open("oauth-pkce-sign-out-cas").await;
    w.sign_in("read_only").await;
    let past_reading = || Some(json!("ZohoCliq.Chats.READ,ZohoCliq.Messages.CREATE"));

    // ------------------------------ the refresher leaves a hosted sign-in alone
    // First, before any failed renewal puts the next one off: nothing else
    // holds the refresher back here.
    let _ = w.hub.keys.drop_secret(&w.key);
    let hosted = RemoteMcpTokens { resource: "https://cliq.zohomcp.eu/mcp/message".into(), ..w.sign_in_tokens() };
    RemoteMcpTokenStore::new(w.hub.keys.clone()).save(&w.key, &hosted, w.clock.advance(0)).unwrap();
    w.clock.advance(3_600_000);
    let before = w.zoho.refreshes();
    pill_hub::integrations::oauth_pkce::refresh_all(&w.hub.way).await;
    pill_hub::integrations::oauth_pkce::refresh_all(&w.hub.way).await;
    assert_eq!(w.zoho.refreshes(), before, "never renewed");
    let kept = w.kept().expect("the hosted sign-in is never let go");
    assert_eq!((kept.access_token.as_str(), kept.resource.as_str()), (hosted.access_token.as_str(), hosted.resource.as_str()));
    assert_eq!(w.profile().await.auth_state, ProfileAuthState::Ok);
    let _ = w.hub.keys.drop_secret(&w.key);
    w.sign_in("read_only").await;

    // ------- a hosted server's sign-in lands mid-renewal that would sign out
    for (scope, refusal) in [(past_reading(), None), (None, Some("invalid_code".to_owned()))] {
        w.clock.advance(3_600_000);
        *w.zoho.refresh_scope.lock().unwrap() = scope;
        *w.zoho.refuse_refresh.lock().unwrap() = refusal;
        let hosted = RemoteMcpTokens { resource: "https://cliq.zohomcp.eu/mcp/message".into(), ..w.sign_in_tokens() };
        w.meanwhile(hosted.clone());
        let before = w.zoho.refreshes();
        let said = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work })).await.unwrap().unwrap()["output"].clone();
        assert_eq!(w.zoho.refreshes(), before + 1);
        assert!(said["ok"] == false && said["error"].as_str().unwrap().contains("needs you to sign in again"), "{said}");
        let kept = w.kept().expect("the hosted sign-in is never let go");
        assert_eq!((kept.access_token.as_str(), kept.resource.as_str()), (hosted.access_token.as_str(), hosted.resource.as_str()));
        assert_eq!(w.profile().await.auth_state, ProfileAuthState::Ok, "never signed out");
        *w.zoho.refresh_scope.lock().unwrap() = None;
        *w.zoho.refuse_refresh.lock().unwrap() = None;
        // Nothing was sent to the studio for it: the first order after is
        // the next sign-in's token, never a token taken back.
        let _ = w.hub.keys.drop_secret(&w.key);
        w.sign_in("read_only").await;
    }

    // -------- a program's newer sign-in lands mid-renewal that would sign out
    for (n, (scope, refusal)) in [(past_reading(), None), (None, Some("invalid_code".to_owned()))].into_iter().enumerate() {
        w.clock.advance(3_600_000);
        *w.zoho.refresh_scope.lock().unwrap() = scope;
        *w.zoho.refuse_refresh.lock().unwrap() = refusal;
        let access = format!("1000.at-newer-{n}-0123456789");
        let newer = RemoteMcpTokens { access_token: access.clone(), refresh_token: Some(format!("1000.rt-newer-{n}-0123456789")), expires_at_ms: Some(w.clock.advance(0) + 3_600_000), ..w.kept().unwrap() };
        assert!(newer.resource.is_empty());
        w.meanwhile(newer.clone());
        let before = w.zoho.refreshes();
        let said = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work })).await.unwrap().unwrap()["output"].clone();
        assert_eq!(w.zoho.refreshes(), before + 1);
        assert!(said["ok"] == false && said["error"].as_str().unwrap().contains("a newer sign-in was kept meanwhile"), "fails, handing nothing over: {said}");
        let kept = w.kept().expect("the newer sign-in is never let go");
        assert_eq!((kept.access_token.as_str(), kept.refresh_token.as_deref()), (access.as_str(), newer.refresh_token.as_deref()));
        assert_eq!(w.profile().await.auth_state, ProfileAuthState::Ok, "never signed out");
        *w.zoho.refresh_scope.lock().unwrap() = None;
        *w.zoho.refuse_refresh.lock().unwrap() = None;
        // Nothing was taken back from the studio: the first order after is
        // the newer token, handed over.
        let before = w.zoho.refreshes();
        assert_eq!(w.tested(Some(&access)).await["ok"], true);
        assert_eq!(w.zoho.refreshes(), before, "the newer sign-in needs no renewal");
    }

    // ---------------- let go mid-renewal refused for good: never marked again
    w.clock.advance(3_600_000);
    *w.zoho.refuse_refresh.lock().unwrap() = Some("invalid_code".into());
    let (keys, key) = (w.hub.keys.clone(), w.key.clone());
    *w.zoho.on_refresh.lock().unwrap() = Some(Box::new(move || {
        keys.drop_secret(&key).unwrap();
    }));
    let before = w.zoho.refreshes();
    let said = w.later("integration.profile_test", json!({ "integration_id": "zoho-cliq", "profile_id": w.work })).await.unwrap().unwrap()["output"].clone();
    assert_eq!(w.zoho.refreshes(), before + 1);
    assert!(said["ok"] == false && said["error"].as_str().unwrap().contains("was signed out meanwhile"), "{said}");
    assert!(w.kept().is_none());
    let row = w.profile().await;
    assert_eq!(row.auth_state, ProfileAuthState::Ok, "never marked signed out by the renewal");
    assert_ne!(row.auth_reason.as_deref(), Some("Sign-in ended, sign in again"));
    *w.zoho.refuse_refresh.lock().unwrap() = None;
    w.sign_in("read_only").await;

}

impl World {
    /// `tokens` kept under the profile's key inside the next renewal.
    fn meanwhile(&self, tokens: RemoteMcpTokens) {
        let (keys, key, now) = (self.hub.keys.clone(), self.key.clone(), self.clock.advance(0));
        *self.zoho.on_refresh.lock().unwrap() = Some(Box::new(move || {
            RemoteMcpTokenStore::new(keys).save(&key, &tokens, now).unwrap();
        }));
    }

    /// A kept sign-in's shape, for one written by hand.
    fn sign_in_tokens(&self) -> RemoteMcpTokens {
        RemoteMcpTokens {
            access_token: "1000.at-hosted-0123456789".into(),
            refresh_token: Some("1000.rt-hosted-0123456789".into()),
            expires_at_ms: Some(self.clock.advance(0) + 3_600_000),
            token_type: "Bearer".into(),
            granted_scope: Default::default(),
            signed_in_scopes: Vec::new(),
            issuer: "https://cliq.zohomcp.eu".into(),
            token_endpoint: TOKEN.into(),
            client_id: "dcr-client".into(),
            client_secret: None,
            auth_method: pill_plugin::integration::TokenEndpointAuthMethod::None,
            resource: String::new(),
            token_audiences: Vec::new(),
            registered_redirect: None,
            registered_scopes: Vec::new(),
            bundle_resources: Vec::new(),
            confidential: None,
        }
    }
}

const DESK_TOKEN: &str = "https://acme.zendesk.com/oauth/tokens";
const DESK_ENV: &str = "ZENDESK_ACCESS_TOKEN";

/// Zendesk's token endpoint, scripted to the strictest reading of its guide:
/// a code or a renewal is granted the scopes its request names, or `read
/// write` where it names none.
#[derive(Default)]
struct Zendesk {
    seen: Mutex<Vec<String>>,
    minted: AtomicU32,
    /// The `scope` it answers whatever it is asked: the inner `None` leaves
    /// it out of the answer.
    says: Mutex<Option<Option<Value>>>,
}

impl Zendesk {
    fn last(&self) -> String {
        self.seen.lock().unwrap().last().cloned().unwrap_or_default()
    }
}

impl Transport for Zendesk {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, String> {
        assert_eq!((request.method, request.url.as_str()), ("POST", DESK_TOKEN));
        let body = String::from_utf8(request.body.clone()).unwrap();
        self.seen.lock().unwrap().push(body.clone());
        let asked = param(&format!("?{body}"), "scope").replace("%3A", ":");
        let scope = self.says.lock().unwrap().clone().unwrap_or_else(|| Some(json!(if asked.is_empty() { "read write".to_owned() } else { asked })));
        let n = self.minted.fetch_add(1, Ordering::SeqCst) + 1;
        let mut answer = json!({ "access_token": format!("zd-at-{n}-0123456789"), "refresh_token": format!("zd-rt-{n}-0123456789"), "token_type": "bearer", "expires_in": 1800, "refresh_token_expires_in": 2_592_000 });
        if let Some(scope) = scope {
            answer["scope"] = scope;
        }
        Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "application/json".into())], body: answer.to_string().into_bytes() })
    }
}

/// Zendesk (`scope_in_token_request`): the token request names the level's
/// own scopes, so neither level is given Zendesk's default `read write`; a
/// server that grants it all the same is refused at both levels, and so is
/// a renewal that reaches past what was asked for.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn zendesk_is_asked_for_a_levels_own_scopes_and_held_to_them_at_every_level() {
    let desk = Arc::new(Zendesk::default());
    let mut w = World::open_on("oauth-pkce-zendesk", Arc::default(), desk.clone()).await;
    w.member.done("integration.connect", json!({ "integration_id": "zendesk", "default_node": STUDIO }));
    let levels = [("read_only", "read", "scope=read&client_id=pill"), ("standard", "read tickets:write users:write organizations:write", "scope=read%20tickets%3Awrite%20users%3Awrite%20organizations%3Awrite&client_id=pill")];
    for (tier, scopes, sent) in levels {
        let profile = w.member.created("integration.profile_add", json!({ "integration_id": "zendesk", "name": tier, "slug": tier.replace('_', "-"), "capability_tier": tier, "fields": { "subdomain": "acme", "client_id": "pill" } }));
        let kept = |w: &World| RemoteMcpTokenStore::new(w.hub.keys.clone()).load(&token_key("zendesk", Some(&profile))).map(|(tokens, _)| tokens);
        let finish = |w: &mut World| {
            let started = w.member.done("integration.remote_mcp_oauth_start", json!({ "integration_id": "zendesk", "profile_id": profile }))["output"].clone();
            let authorize = started["authorize_url"].as_str().unwrap().to_owned();
            assert!(authorize.starts_with("https://acme.zendesk.com/oauth/authorizations/new?"), "{authorize}");
            assert_eq!(param(&authorize, "scope").replace("%3A", ":"), scopes, "{tier}: {authorize}");
            w.later("integration.remote_mcp_oauth_finish", json!({ "flow_id": started["flow_id"], "returned_url": format!("{PASTE}?state={}&code=c0de", param(&authorize, "state")) }))
        };

        // Granted more than was asked for, or an answer that does not say:
        // refused, nothing kept, and no token handed to the machine.
        let past = if tier == "read_only" { "granted more than reading" } else { "granted more than was asked for" };
        let unclear = "did not say what it granted";
        let silent = [None, Some(Value::Null), Some(json!(["read"])), Some(json!("")), Some(json!("  ")), Some(json!(",,"))];
        for (says, why) in std::iter::once((Some(json!("read write")), past)).chain(silent.iter().cloned().map(|says| (says, unclear))) {
            *desk.says.lock().unwrap() = Some(says.clone());
            let refused = finish(&mut w).await.unwrap().unwrap_err().to_string();
            assert!(refused.contains(why), "{tier}, {says:?}: {refused}");
            assert!(desk.last().contains(sent), "{tier}: {}", desk.last());
            assert!(kept(&w).is_none(), "{tier}, {says:?}: nothing kept");
        }
        *desk.says.lock().unwrap() = None;

        // A renewal names the scopes again: granted them, kept. One that
        // reaches past them, or does not say, signs the profile out and
        // takes the machine's token back.
        let past = if tier == "read_only" { "reaches past reading" } else { "reaches past what was asked for" };
        for (says, why) in std::iter::once((Some(json!("read write")), past)).chain(silent.iter().cloned().map(|says| (says, "does not say what it reaches"))) {
            // As Zendesk answers: the level's scopes sent, granted and kept.
            // The first order the studio is sent is this sign-in's token.
            let done = finish(&mut w);
            let order = w.answers(IntegrationResult::SecretsSaved { saved: vec![DESK_ENV.into()] }).await;
            let IntegrationOp::ProfileSecretSet { integration_id, secrets, .. } = &order.op else { panic!("not a token handed over: {:?}", order.op) };
            assert_eq!((integration_id.as_str(), secrets.0.keys().map(String::as_str).collect::<Vec<_>>()), ("zendesk", vec![DESK_ENV]));
            assert_eq!(done.await.unwrap().unwrap()["output"]["state"], "done", "{tier}");
            let traded = desk.last();
            assert!(traded.contains(sent) && traded.contains("code_verifier=") && !traded.contains("client_secret"), "{tier}: {traded}");
            assert_eq!(kept(&w).unwrap().access_token, secrets.0[DESK_ENV]);
            common::signed_in(&w.hub, &profile).await;

            for _ in 0..2 {
                w.clock.advance(1_800_000);
                let asked = w.later("integration.profile_test", json!({ "integration_id": "zendesk", "profile_id": profile }));
                w.answers(IntegrationResult::SecretsSaved { saved: vec![DESK_ENV.into()] }).await;
                w.probed().await;
                assert_eq!(asked.await.unwrap().unwrap()["output"]["ok"], true, "{tier}");
                assert!(desk.last().contains("grant_type=refresh_token") && desk.last().contains(sent), "{tier}: {}", desk.last());
            }

            w.clock.advance(1_800_000);
            *desk.says.lock().unwrap() = Some(says.clone());
            let asked = w.later("integration.profile_test", json!({ "integration_id": "zendesk", "profile_id": profile }));
            let order = w.answers(IntegrationResult::SecretsCleared { cleared: vec![DESK_ENV.into()] }).await;
            assert!(matches!(&order.op, IntegrationOp::ProfileSecretClear { keys, .. } if keys == &vec![DESK_ENV.to_owned()]), "{tier}: {:?}", order.op);
            let said = asked.await.unwrap().unwrap()["output"].clone();
            assert!(said["ok"] == false && said["error"].as_str().unwrap().contains(why), "{tier}, {says:?}: {said}");
            assert!(kept(&w).is_none(), "{tier}: let go");
            *desk.says.lock().unwrap() = None;
        }
    }
}

/// A profile an earlier manifest let be made at `admin`, which Zendesk's
/// does not offer: signed in again with no level said, it is asked for
/// `standard`'s scopes and kept there; `admin` said outright is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_program_profile_at_a_level_no_longer_offered_signs_in_at_the_nearest_under_it() {
    use pill_proto::CapabilityTier;
    let mut w = World::open_on("oauth-pkce-stale-level", Arc::default(), Arc::new(Zendesk::default())).await;
    // Straight to the record, past the manifest's checks.
    let owner = pill_proto::Actor::Member { member: w.who["member"].as_str().unwrap().parse().unwrap() };
    let mut made = Vec::new();
    for (name, args) in [
        ("integration.connect", json!({ "integration_id": "zendesk", "default_node": STUDIO })),
        ("integration.profile_add", json!({ "integration_id": "zendesk", "name": "Desk", "slug": "desk", "capability_tier": "admin", "fields": { "subdomain": "acme", "client_id": "pill" } })),
    ] {
        let command: pill_proto::Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap();
        let applied = w.hub.record.apply(pill_proto::Envelope::new(format!("before-{name}"), owner.clone(), command)).await.unwrap_or_else(|why| panic!("{name}: {why:?}"));
        let pill_proto::Output::Created { row } = applied.output else { panic!("{name} made nothing: {:?}", applied.output) };
        made.push(row.id);
    }
    w.work = made.pop().unwrap();
    assert_eq!(w.profile().await.capability_tier, CapabilityTier::Admin);

    let refused = w.member.cmd("integration.remote_mcp_oauth_start", json!({ "integration_id": "zendesk", "profile_id": w.work, "tier": "admin" })).unwrap_err().to_string();
    assert!(refused.contains("offers no admin level"), "{refused}");
    assert_eq!(w.profile().await.capability_tier, CapabilityTier::Admin, "as it was");

    let started = w.member.done("integration.remote_mcp_oauth_start", json!({ "integration_id": "zendesk", "profile_id": w.work }))["output"].clone();
    let authorize = started["authorize_url"].as_str().unwrap().to_owned();
    assert_eq!(param(&authorize, "scope"), "read tickets:write users:write organizations:write", "standard's scopes: {authorize}");
    let done = w.later("integration.remote_mcp_oauth_finish", json!({ "flow_id": started["flow_id"], "returned_url": format!("{PASTE}?state={}&code=c0de", param(&authorize, "state")) }));
    let order = w.answers(IntegrationResult::SecretsSaved { saved: vec![DESK_ENV.into()] }).await;
    assert!(matches!(&order.op, IntegrationOp::ProfileSecretSet { .. }), "{:?}", order.op);
    assert_eq!(done.await.unwrap().unwrap()["output"]["state"], "done");
    assert_eq!(w.profile().await.capability_tier, CapabilityTier::Standard, "kept at the level it signed in at");
}
