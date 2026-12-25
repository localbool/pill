//! View offers end to end on a real hub (Foundations F4-A): a reviewed
//! stock View earned at one of two moments, shown as one card per member
//! and scope, answered privately and compare-and-set across two devices.
//! `Not now` waits thirty days and then still wants new evidence; `Dismiss`
//! holds a family (or a whole workflow) until a deliberate reset; the same
//! evidence burns nothing; a tie stays quiet; a guide-only record never
//! offers a View; one unsolicited impression per scope a week, shared with
//! every proactive path; a card gone stale is let go when read; a browse of
//! the catalog resets nothing; and nothing here is a thread's, a View's or
//! another member's to reach.
//!
//! Run with `cargo test -p pill-hub --test views view_offers::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_hub::stock_views::{StockViewScope, StockViewSpec};
use pill_hub::view_offers::catalog::{FitScope, FitSignals, WorkflowFit};
use pill_hub::{Clock, Config, Hub, ManualClock};
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const DAY: i64 = 24 * 60 * 60 * 1000;

async fn apply(hub: &Hub, id: &str, actor: Actor, command: Command) -> Applied {
    hub.record.apply(Envelope::new(id, actor, command)).await.unwrap_or_else(|why| panic!("{id} was refused: {why:?}"))
}

fn made<T: std::str::FromStr>(applied: &Applied) -> T
where
    T::Err: std::fmt::Debug,
{
    match &applied.output {
        Output::Created { row } => row.id.parse().unwrap(),
        other => panic!("{other:?}"),
    }
}

fn read(client: &mut Client, name: &str, args: Value) -> Value {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    assert_eq!(answer["ok"], true, "{name}: {answer}");
    answer["result"].clone()
}

fn read_refused(client: &mut Client, name: &str, args: Value) -> String {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    assert_eq!(answer["ok"], false, "{name} was not refused: {answer}");
    answer.to_string()
}

fn template(id: &'static str, title: &'static str, icon: &'static str, scope: StockViewScope) -> StockViewSpec {
    StockViewSpec {
        template_id: id,
        template_version: "1.0.0",
        title,
        icon,
        scope,
        layout: SidebarPageLayout::Wide,
        contracts: &[],
        html: "<main class=\"u-page\"><h2>Sample</h2><div id=\"rows\"></div></main><script>pill.ready();</script>",
        sample_json: r#"{"rows":[{"title":"Sample row"}]}"#,
    }
}

fn fit(id: &str, family: &str, candidate: &str, templates: &[&str], contracts: &[&str], terms: &[&str], scope: FitScope) -> WorkflowFit {
    let strings = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    WorkflowFit {
        id: id.into(),
        scope,
        workflow_family: family.into(),
        candidate_family: candidate.into(),
        templates: strings(templates),
        contracts: strings(contracts),
        signals: FitSignals { intent_terms: strings(terms), markers: vec!["ledger_csv".into()], extensions: vec!["csv".into()] },
        exclude: vec!["payroll".into()],
        volume_threshold: 25,
        local_fallback: true,
        guide_id: format!("guide.{candidate}"),
        guide_sha256: "sha256:0000".into(),
        reason: format!("Keeps your {candidate} in one place"),
        sample_summary: format!("Sample {candidate}"),
    }
}

struct World {
    _scratch: Scratch,
    hub: Hub,
    clock: std::sync::Arc<ManualClock>,
    ana: Client,
    ana_phone: Client,
    bea: Client,
    owner: MemberId,
    household: ProjectId,
    studio: ProjectId,
    worker: Client,
}

async fn world(name: &str) -> World {
    let t0 = 1_900_000_000_000;
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = std::sync::Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let bea_id: MemberId = IdGen::new().id(2);
    {
        let row = Member { id: bea_id.clone(), name: "Bea".into(), role: MemberRole::Member, revoked: false, whats_new_seen: None, ui_prefs: None, notification_prefs: None, in_app_read_at: None, rev: Revision(1), created_rev: Revision(1) };
        let db = rusqlite::Connection::open(config.record_path()).unwrap();
        db.execute("INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) VALUES (?1, 1, 1, 0, ?2, 0)", rusqlite::params![bea_id.as_str(), serde_json::to_string(&row).unwrap()]).unwrap();
    }
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let member = |id: &MemberId| json!({ "kind": "member", "member": id.to_string(), "key": hub.keys.local_key() });
    let mut ana = Client::connect(&hub.config.socket, member(&owner));
    let ana_phone = Client::connect(&hub.config.socket, member(&owner));
    let bea = Client::connect(&hub.config.socket, member(&bea_id));
    ana.harness("a-harness");
    let household = ProjectId::parse(&ana.created("project.create", json!({ "name": "Household" }))).unwrap();
    let studio = ProjectId::parse(&ana.created("project.create", json!({ "name": "Studio" }))).unwrap();
    let me = Actor::Member { member: owner.clone() };
    let thread: ThreadId = made(&apply(&hub, "worker", me, Command::ThreadCreate(serde_json::from_value(json!({ "project": household, "title": "Keeps the books" })).unwrap())).await);
    let token = hub.tokens.for_thread(&thread, t0).unwrap();
    let mut worker = Client::connect(&hub.config.socket, json!({ "kind": "thread", "token": token }));
    wait("the thread's token to be good", Duration::from_secs(10), || (worker.ask(json!({ "do": "read", "name": "hub.status", "args": {} }))["ok"] == true).then_some(()));

    // The reviewed catalog and the stock registry this hub weighs against.
    let registry: &'static [StockViewSpec] = Box::leak(
        vec![
            template("finance.budget", "Budget", "wallet", StockViewScope::Project),
            template("finance.invoices", "Invoices", "receipt", StockViewScope::Project),
            template("work.tasks", "Tasks", "kanban", StockViewScope::Project),
            template("personal.habits", "Habits", "check-square", StockViewScope::Home),
        ]
        .into_boxed_slice(),
    );
    let offers = hub.way.view_offers();
    offers.register_stock_registry(registry);
    offers
        .register_catalog(vec![
            fit("budget", "finance", "budget", &["finance.budget"], &["finance.transactions@1"], &["budget", "spending", "bills"], FitScope::Project),
            fit("invoices", "finance", "invoices", &["finance.invoices"], &["finance.invoices@1"], &["invoice", "invoices", "bills"], FitScope::Project),
            fit("tasks", "work", "tasks", &["work.tasks"], &["work.items@1"], &["tasks", "todo"], FitScope::Project),
            fit("habits", "personal", "habits", &["personal.habits"], &[], &["habit", "habits"], FitScope::Home),
            // Zero-View admission: a guide alone, for words no View fits.
            fit("tax-guide", "finance", "tax-guide", &[], &[], &["tax", "taxes"], FitScope::Both),
        ])
        .unwrap();
    World { _scratch: scratch, hub, clock, ana, ana_phone, bea, owner, household, studio, worker }
}

fn project(scope: &ProjectId) -> Value {
    json!({ "project": scope })
}

fn evaluate(client: &mut Client, scope: Value, moment: &str, trigger: Option<&str>, signals: Value) -> Value {
    let mut args = json!({ "scope": scope, "moment": moment, "signals": signals });
    if let Some(trigger) = trigger {
        args["trigger"] = json!(trigger);
    }
    read(client, "view_offer.evaluate", args)
}

/// The card an evaluation showed: panics with the answer where none was.
fn card(answer: &Value) -> Value {
    assert!(answer["offer"].is_object(), "no card: {answer}");
    answer["offer"].clone()
}

fn quiet(answer: &Value) -> &str {
    assert!(answer["offer"].is_null(), "a card was shown: {answer}");
    answer["suppressed_reason"].as_str().unwrap_or("")
}

fn respond(client: &mut Client, scope: Value, card: &Value, action: &str, expected_rev: u64, whole_workflow: bool) -> Value {
    read(
        client,
        "view_offer.respond",
        json!({ "scope": scope, "workflow_family": card["workflow_family"], "candidate_family": card["candidate_family"], "offer_id": card["offer_id"], "action": action, "expected_rev": expected_rev, "whole_workflow": whole_workflow }),
    )
}

fn current(client: &mut Client, scope: Value) -> Value {
    read(client, "view_offer.current", json!({ "scope": scope }))
}

/// A budget need said with intent and a cadence (4 + 2): earned.
fn budget_said() -> Value {
    json!({ "committed": true, "intent": "We want a monthly budget for household spending", "explicit_cadence": true })
}

async fn views_in(hub: &Hub) -> usize {
    hub.record.read(|store| store.all::<SidebarPage>()).await.unwrap().len()
}

/// Moment 1, the one card, the same evidence burning nothing, a preview
/// that makes no View, a browse that resets nothing, and each member's
/// own state.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_committed_framing_earns_one_card_once_and_previewing_it_makes_nothing() {
    let mut w = world("view-offers-moment-one").await;
    let scope = project(&w.household);

    // A draft, an unsent message or a canceled setup: nothing.
    let draft = json!({ "committed": false, "intent": "We want a monthly budget for household spending", "explicit_cadence": true });
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "creation_or_ideation", None, draft)), "not_committed");
    // A name alone: nothing concrete.
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "creation_or_ideation", None, json!({ "committed": true, "intent": "Household" }))), "no_fit");

    let shown = card(&evaluate(&mut w.ana, scope.clone(), "creation_or_ideation", None, budget_said()));
    assert_eq!((shown["template_id"].as_str(), shown["candidate_family"].as_str(), shown["cas_rev"].as_u64()), (Some("finance.budget"), Some("budget"), Some(1)));
    assert_eq!(shown["title"], "Budget");
    assert!(shown["offer_id"].as_str().is_some_and(|id| id.starts_with("vof_")), "{shown}");
    // A card names its catalog entry and template: never a View row.
    assert!(shown.get("html").is_none() && shown.get("id").is_none() && shown.get("page").is_none(), "{shown}");

    // The same evidence again (a repeated event): a no-op.
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "creation_or_ideation", None, budget_said())), "same_evidence");
    // Both of the member's devices read the one card.
    assert_eq!(card(&current(&mut w.ana_phone, scope.clone())), shown);
    // Another member reads none of it, and has her own.
    assert!(current(&mut w.bea, scope.clone())["offer"].is_null());
    let hers = card(&evaluate(&mut w.bea, scope.clone(), "creation_or_ideation", None, budget_said()));
    assert_ne!(hers["offer_id"], shown["offer_id"]);
    let answered = respond(&mut w.bea, scope.clone(), &shown, "dismiss", 1, false);
    assert_eq!(answered["ok"], false, "another member's card is no card of hers: {answered}");
    assert_eq!(answered["code"], "not_found");
    assert_eq!(card(&current(&mut w.ana, scope.clone()))["offer_id"], shown["offer_id"]);

    // A preview reads the stock sample: no View made, pinned or bound,
    // and the card's state and revision unchanged.
    let before = views_in(&w.hub).await;
    let previewed = respond(&mut w.ana, scope.clone(), &shown, "preview", 1, false);
    assert_eq!((previewed["ok"].as_bool(), previewed["state"].as_str(), previewed["cas_rev"].as_u64()), (Some(true), Some("active"), Some(1)), "{previewed}");
    let bundle = read(&mut w.ana, "view_offer.preview_bundle", json!({ "template_id": "finance.budget" }));
    assert_eq!((bundle["template_id"].as_str(), bundle["template_version"].as_str(), bundle["layout"].as_str()), (Some("finance.budget"), Some("1.0.0"), Some("wide")));
    assert!(bundle["html"].as_str().unwrap().contains("pill.ready()") && bundle["sample_json"].as_str().unwrap().contains("Sample row"), "{bundle}");
    assert_eq!(views_in(&w.hub).await, before, "a preview makes no View");
    assert!(read_refused(&mut w.ana, "view_offer.preview_bundle", json!({ "template_id": "finance.nothing" })).contains("no stock View"));
    assert_eq!(card(&current(&mut w.ana, scope.clone()))["cas_rev"], 1);

    // Unresolved scopes are quiet; a project not there is refused.
    assert_eq!(quiet(&evaluate(&mut w.ana, json!({}), "creation_or_ideation", None, budget_said())), "unresolved_scope");
    assert_eq!(quiet(&evaluate(&mut w.ana, json!({ "project": w.household, "home": true }), "creation_or_ideation", None, budget_said())), "unresolved_scope");
    assert!(read_refused(&mut w.ana, "view_offer.evaluate", json!({ "scope": { "project": "prj_01JD0000000000000000000099" }, "moment": "creation_or_ideation", "signals": budget_said() })).contains("no such project"));
}

/// Two devices answer at once: one wins, the other reads a conflict, and
/// the dismissal is never lost. A dismissal holds through new evidence, a
/// browse and time, until the member's deliberate reset.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_devices_never_lose_a_dismissal_and_only_a_deliberate_reset_lifts_it() {
    let mut w = world("view-offers-cas").await;
    let scope = project(&w.household);
    let shown = card(&evaluate(&mut w.ana, scope.clone(), "creation_or_ideation", None, budget_said()));

    let won = respond(&mut w.ana, scope.clone(), &shown, "dismiss", 1, false);
    assert_eq!((won["ok"].as_bool(), won["state"].as_str(), won["cas_rev"].as_u64()), (Some(true), Some("dismissed"), Some(2)), "{won}");
    let lost = respond(&mut w.ana_phone, scope.clone(), &shown, "not_now", 1, false);
    assert_eq!((lost["ok"].as_bool(), lost["code"].as_str(), lost["cas_rev"].as_u64()), (Some(false), Some("conflict"), Some(2)), "{lost}");
    assert!(current(&mut w.ana_phone, scope.clone())["offer"].is_null(), "no card on either device");

    // A browse of the catalog resets nothing; new evidence, a template
    // bump or a reconnect, a year on, never brings a dismissed family back.
    read(&mut w.ana, "view_offer.preview_bundle", json!({ "template_id": "finance.budget" }));
    w.clock.advance(365 * DAY);
    let stronger = json!({ "intent": "a budget for spending", "episodes_30d": 6, "actionable_records": 400, "usable_contracts": ["finance.transactions@1"] });
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("integration_usable"), stronger.clone())), "quieted");

    // The member's deliberate reset lifts it.
    let reset = read(&mut w.ana, "view_offer.respond", json!({ "scope": scope, "workflow_family": "finance", "candidate_family": "budget", "action": "reset", "expected_rev": 2 }));
    assert_eq!((reset["ok"].as_bool(), reset["state"].as_str(), reset["cas_rev"].as_u64()), (Some(true), Some("idle"), Some(3)), "{reset}");
    let again = card(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("integration_usable"), stronger));
    assert_eq!(again["cas_rev"], 4);
    // A stale revision answers a conflict, never a lost write.
    let stale = respond(&mut w.ana_phone, scope.clone(), &again, "dismiss", 3, false);
    assert_eq!(stale["code"], "conflict", "{stale}");
}

/// `Not now` quiets a family for thirty days, and after them only fresh,
/// materially different evidence brings it back.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn not_now_waits_thirty_days_and_then_still_wants_new_evidence() {
    let mut w = world("view-offers-not-now").await;
    let scope = project(&w.household);
    let said = json!({ "intent": "track our spending budget", "episodes_30d": 2 });
    let shown = card(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("second_episode"), said.clone()));
    let answered = respond(&mut w.ana, scope.clone(), &shown, "not_now", shown["cas_rev"].as_u64().unwrap(), false);
    assert_eq!(answered["state"], "not_now", "{answered}");

    let fresh = json!({ "intent": "track our spending budget", "episodes_30d": 5, "actionable_records": 60 });
    w.clock.advance(10 * DAY);
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("volume_crossed"), fresh.clone())), "quieted", "cooling down");
    w.clock.advance(21 * DAY);
    // Expiry alone never redisplays it: the same evidence stays quiet.
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("second_episode"), said)), "quieted");
    // Retried words with the same classes and buckets are the same evidence.
    let reworded = json!({ "intent": "a spending budget, please", "episodes_30d": 3 });
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("second_episode"), reworded)), "quieted");
    let back = card(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("volume_crossed"), fresh));
    assert_eq!((back["candidate_family"].as_str(), back["cas_rev"].as_u64()), (Some("budget"), Some(3)));
}

/// A whole workflow dismissed quiets every candidate in it until the
/// workflow's own reset; another workflow is untouched.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_whole_workflow_dismissal_quiets_every_candidate_in_it() {
    let mut w = world("view-offers-whole-workflow").await;
    let scope = project(&w.household);
    let shown = card(&evaluate(&mut w.ana, scope.clone(), "creation_or_ideation", None, budget_said()));
    let answered = respond(&mut w.ana, scope.clone(), &shown, "dismiss", 1, true);
    assert_eq!(answered["state"], "workflow_dismissed", "{answered}");

    w.clock.advance(8 * DAY);
    let invoices = json!({ "intent": "chase unpaid invoices", "actionable_records": 80 });
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("volume_crossed"), invoices.clone())), "quieted");
    // Another workflow family in the scope is its own.
    let tasks = json!({ "intent": "keep our todo tasks", "episodes_30d": 3 });
    let other = card(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("second_episode"), tasks));
    assert_eq!(other["workflow_family"], "work");
    respond(&mut w.ana, scope.clone(), &other, "not_now", other["cas_rev"].as_u64().unwrap(), false);

    // The candidate reset alone leaves the workflow quiet; the workflow's lifts it.
    let reset = |client: &mut Client, rev: u64, whole: bool| read(client, "view_offer.respond", json!({ "scope": scope, "workflow_family": "finance", "candidate_family": "budget", "action": "reset", "expected_rev": rev, "whole_workflow": whole }));
    assert_eq!(reset(&mut w.ana, 2, false)["ok"], true);
    w.clock.advance(8 * DAY);
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("volume_crossed"), invoices.clone())), "quieted");
    assert_eq!(reset(&mut w.ana, 3, true)["ok"], true);
    let back = card(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("volume_crossed"), invoices));
    assert_eq!(back["candidate_family"], "invoices");
}

/// The score's gates: a tie stays quiet, a connection or a marker or an
/// Outcome alone never qualifies, a guide-only record never offers a View,
/// and every veto beats any score.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ties_lone_signals_guides_and_vetoes_stay_quiet() {
    let mut w = world("view-offers-gates").await;
    let scope = project(&w.household);
    let later = |w: &mut World, trigger: &str, signals: Value| evaluate(&mut w.ana, project(&w.household), "later_pause", Some(trigger), signals);

    // `bills` fits Budget and Invoices alike: a tie says nothing.
    assert_eq!(quiet(&later(&mut w, "second_episode", json!({ "intent": "our bills", "episodes_30d": 3 }))), "ambiguous");
    // A connection, a marker or a new Outcome alone (3 < 6).
    assert_eq!(quiet(&later(&mut w, "integration_usable", json!({ "usable_contracts": ["finance.transactions@1"] }))), "not_earned");
    assert_eq!(quiet(&later(&mut w, "marker_changed", json!({ "markers": ["ledger_csv"] }))), "not_earned");
    assert_eq!(quiet(&later(&mut w, "sub_workflow_changed", json!({ "outcome": "Set a household budget" }))), "not_earned");
    // The Outcome that repeats the intent is one fact, not two.
    assert_eq!(quiet(&later(&mut w, "sub_workflow_changed", json!({ "intent": "Household budget", "outcome": "household  BUDGET", "usable_contracts": ["finance.transactions@1"] }))), "not_earned");
    // Zero-View admission: words only a guide fits never offer a View.
    assert_eq!(quiet(&later(&mut w, "second_episode", json!({ "intent": "file our taxes", "episodes_30d": 4, "actionable_records": 300 }))), "no_fit");
    // Vetoes: an exclusion term, Pill's own answer sufficing, no trigger.
    assert_eq!(quiet(&later(&mut w, "second_episode", json!({ "intent": "a budget for payroll", "episodes_30d": 4 }))), "no_fit");
    assert_eq!(quiet(&later(&mut w, "second_episode", json!({ "intent": "a budget", "episodes_30d": 4, "native_sufficiency": "one_off_lookup" }))), "native_sufficient");
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "later_pause", None, json!({ "intent": "a budget", "episodes_30d": 4 }))), "no_trigger");
    // A Home record never on a project's sidebar, nor a project's on Home.
    assert_eq!(quiet(&later(&mut w, "second_episode", json!({ "intent": "my daily habits", "episodes_30d": 4 }))), "no_fit");
    let home = card(&evaluate(&mut w.ana, json!({ "home": true }), "later_pause", Some("second_episode"), json!({ "intent": "my daily habits", "episodes_30d": 4 })));
    assert_eq!(home["template_id"], "personal.habits");
    assert_eq!(quiet(&evaluate(&mut w.bea, json!({ "home": true }), "later_pause", Some("second_episode"), json!({ "intent": "a budget", "episodes_30d": 4 }))), "no_fit");
    // Nothing earned or vetoed burned the week's impression: a clear
    // budget need still shows.
    let shown = card(&later(&mut w, "second_episode", json!({ "intent": "a budget", "episodes_30d": 4 })));
    assert_eq!(shown["candidate_family"], "budget");
}

/// One card per scope, one unsolicited impression a week, shared with
/// every proactive path (`integration_suggest`, setup, discussion).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_impression_a_week_per_scope_shared_with_every_proactive_path() {
    let mut w = world("view-offers-lease").await;
    let offers = w.hub.way.view_offers().clone();
    let clock = w.clock.clone();
    let now = || clock.now();
    let scope_key = w.household.to_string();
    // Another path showed a suggestion here first.
    assert!(offers.try_claim_proactive_lease(&w.owner, &scope_key, "integration_suggest", now()).unwrap());
    assert!(!offers.try_claim_proactive_lease(&w.owner, &scope_key, "setup", now()).unwrap());
    assert_eq!(quiet(&evaluate(&mut w.ana, project(&w.household), "creation_or_ideation", None, budget_said())), "impression_window");
    // Another scope's lease is its own.
    let studio = card(&evaluate(&mut w.ana, project(&w.studio), "creation_or_ideation", None, json!({ "committed": true, "intent": "plan our todo tasks", "explicit_cadence": true })));
    assert_eq!(studio["template_id"], "work.tasks");
    // A card shown holds the lease for every other path, and the one card
    // holds the scope for every other family.
    assert!(!offers.proactive_lease_open(&w.owner, &w.studio.to_string(), now()).unwrap());
    w.clock.advance(7 * DAY);
    assert_eq!(quiet(&evaluate(&mut w.ana, project(&w.studio), "later_pause", Some("volume_crossed"), json!({ "intent": "a budget", "actionable_records": 90 }))), "card_active");
    // A week on, the first scope's window is open again.
    let shown = card(&evaluate(&mut w.ana, project(&w.household), "creation_or_ideation", None, budget_said()));
    assert_eq!(shown["candidate_family"], "budget");
    assert!(!offers.try_claim_proactive_lease(&w.owner, &scope_key, "discussion", now()).unwrap());
}

/// A card is checked again when read: work already there, a pending
/// `outcome_propose` or an archived project lets it go, and the same
/// evidence never shows it again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stale_card_is_let_go_when_read() {
    let mut w = world("view-offers-stale").await;
    let tasks = json!({ "committed": true, "intent": "plan our todo tasks", "explicit_cadence": true });
    let shown = card(&evaluate(&mut w.ana, project(&w.household), "creation_or_ideation", None, tasks.clone()));
    assert_eq!(shown["template_id"], "work.tasks");

    // The project's agent publishes a View reading the same contract.
    let html = "<main class=\"u-page\"><h2>Tasks</h2><div id=\"rows\"></div></main><script>pill.ready();</script>";
    let published = w.worker.ask(json!({ "do": "command", "name": "sidebar_page.upsert", "args": { "slug": "tasks", "title": "Tasks", "html": html, "contracts": [{ "slot": "tasks", "contract": "work.items@1", "mode": "read_write" }] } }));
    assert_eq!(published["ok"], true, "{published}");
    assert_eq!(quiet(&current(&mut w.ana, project(&w.household))), "already_there");
    assert!(current(&mut w.ana_phone, project(&w.household))["offer"].is_null(), "let go on every device");
    w.clock.advance(8 * DAY);
    assert_eq!(quiet(&evaluate(&mut w.ana, project(&w.household), "creation_or_ideation", None, tasks)), "no_fit", "the equivalent View is there");

    // An archived project earns nothing, and lets its card go.
    let shown = card(&evaluate(&mut w.ana, project(&w.studio), "creation_or_ideation", None, budget_said_project()));
    assert_eq!(shown["template_id"], "finance.budget");
    w.ana.done("project.archive", json!({ "project": w.studio }));
    assert_eq!(quiet(&current(&mut w.ana, project(&w.studio))), "archived");
    assert_eq!(quiet(&evaluate(&mut w.ana, project(&w.studio), "creation_or_ideation", None, budget_said_project())), "archived");
}

fn budget_said_project() -> Value {
    json!({ "committed": true, "intent": "a budget for the studio", "explicit_cadence": true, "actionable_records": 30 })
}

/// Only the member's app reaches `view_offer.*`: never a thread (an
/// agent, a contact's or the assistant's conversation), never a tool,
/// never a View's bridge.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_the_members_app_reaches_view_offers() {
    let mut w = world("view-offers-boundary").await;
    for name in pill_proto::reads::VIEW_OFFER_READS {
        // A thread (an agent's, a contact's or the assistant's conversation) is refused.
        read_refused(&mut w.worker, name, json!({ "scope": { "project": w.household }, "moment": "creation_or_ideation", "template_id": "finance.budget" }));
        assert!(pill_proto::reads::APP_ONLY_READS.contains(name), "{name}");
        assert!(!pill_proto::read_names().contains(name), "{name} is in the list of reads");
        assert!(!pill_hub::tools::WORKER_TOOLS.contains(name) && !pill_hub::tools::WORKER_TOOLS.contains(&pill_hub::tools::tool_name(name).as_str()), "{name} is a tool");
        assert!(pill_hub::sidebar_page_bridge::resolve(name).is_none() && pill_hub::sidebar_page_bridge::read_scope(name).is_none(), "{name} reaches a View's bridge");
    }
    // The private store is beside the record, never inside it.
    let card = card(&evaluate(&mut w.ana, project(&w.household), "creation_or_ideation", None, budget_said()));
    assert!(w.hub.config.data.join(pill_hub::view_offers::store::FILE).exists(), "kept in the hub's private view_offers.db");
    let record = std::fs::read(w.hub.config.record_path()).unwrap();
    let id = card["offer_id"].as_str().unwrap();
    assert!(!record.windows(id.len()).any(|window| window == id.as_bytes()), "an offer never reaches the record");
}

/// Review 1 P2-4: dismissing one of two tied families never makes the
/// other look clear. The tie stays quiet, a week and more on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn dismissing_one_tied_family_never_promotes_its_sibling() {
    let mut w = world("view-offers-tied-sibling").await;
    let scope = project(&w.household);
    let tie = json!({ "intent": "our bills", "episodes_30d": 3 });
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("second_episode"), tie.clone())), "ambiguous");
    // The member is shown Budget on its own evidence, and dismisses it.
    let shown = card(&evaluate(&mut w.ana, scope.clone(), "creation_or_ideation", None, budget_said()));
    assert_eq!(shown["candidate_family"], "budget");
    assert_eq!(respond(&mut w.ana, scope.clone(), &shown, "dismiss", 1, false)["state"], "dismissed");
    w.clock.advance(8 * DAY);
    // Budget and Invoices still tie: Invoices never earns the card.
    assert_eq!(quiet(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("second_episode"), tie)), "ambiguous");
    // Invoices clear on its own evidence still speaks.
    let invoices = card(&evaluate(&mut w.ana, scope.clone(), "later_pause", Some("volume_crossed"), json!({ "intent": "chase unpaid invoices", "actionable_records": 80 })));
    assert_eq!(invoices["candidate_family"], "invoices");
}
