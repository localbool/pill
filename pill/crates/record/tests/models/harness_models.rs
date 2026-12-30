//! A harness signed in on a node's own machine lists its models
//! (`hub.harness_models_discovered`: Muse Code, Codex or Claude Code, with
//! Muse Code standing for them here): new ones are added up and marked as
//! the harness's own, their efforts and limits follow the list, ones it
//! stops listing go; a row a member, an account or pill-router keeps is
//! never taken over, a bare one from before only has what it lacks filled in
//! and comes up from off where it fits the harness (never one a member
//! turned off), and an empty or repeated list changes nothing.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::wire::DiscoveredHarnessModel;
use pill_proto::*;

const ALL: &[&str] = &["minimal", "low", "medium", "high", "xhigh", "max"];

fn efforts(list: &[&str]) -> Vec<String> {
    list.iter().map(|e| (*e).to_owned()).collect()
}

fn listed(id: &str, list: &[&str]) -> DiscoveredHarnessModel {
    DiscoveredHarnessModel { id: id.into(), efforts: efforts(list), ..DiscoveredHarnessModel::default() }
}

/// Muse Code 1.4.28's `model/list`, as a node sends it.
fn muse_list() -> Vec<DiscoveredHarnessModel> {
    vec![
        DiscoveredHarnessModel {
            id: "muse-wonder-1.0".into(),
            efforts: efforts(ALL),
            is_default: true,
            default_effort: Some("high".into()),
            context_window: Some(1_007_997),
            max_output_tokens: Some(128_000),
            speeds: Vec::new(),
        },
        listed("muse-wonder-full-1.0", ALL),
        listed("muse-ember-1.1", ALL),
        listed("muse-ember-1.0", ALL),
        listed("muse-spark-1.3", ALL),
        listed("muse-spark-1.2", &["minimal", "low", "medium", "high", "xhigh"]),
    ]
}

fn discovered(harness: &str, models: Vec<DiscoveredHarnessModel>) -> Command {
    Command::HubHarnessModelsDiscovered(HarnessModelsDiscovered { harness: harness.into(), models, keep_unlisted: false, none_listed: false })
}

/// As the hub says it before every node is back since it started.
fn discovered_keeping(harness: &str, models: Vec<DiscoveredHarnessModel>) -> Command {
    Command::HubHarnessModelsDiscovered(HarnessModelsDiscovered { harness: harness.into(), models, keep_unlisted: true, none_listed: false })
}

/// A row as a member, an account or pill-router keeps it: all but which
/// harnesses list it ([`Model::listed_by`]) and its revision.
fn kept(row: Model) -> Model {
    Model { listed_by: Vec::new(), rev: Revision::ZERO, ..row }
}

fn row(w: &World, name: &str) -> Model {
    w.store.find::<Model>(name).unwrap().unwrap_or_else(|| panic!("no row for {name}"))
}

fn rows(w: &World) -> Vec<String> {
    let mut names: Vec<String> = w.store.all::<Model>().unwrap().into_iter().map(|m| m.name).collect();
    names.sort();
    names
}

fn skipped(applied: &Applied) -> Option<&str> {
    match &applied.output {
        Output::Skipped { reason } => Some(reason.as_str()),
        _ => None,
    }
}

fn add_model(w: &mut World, name: &str, list: &[&str], accounts: &[&str]) {
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd { name: name.into(), names: ModelNames::default(), efforts: efforts(list), accounts: accounts.iter().map(|a| (*a).to_owned()).collect() }),
    );
}

#[test]
fn muse_codes_list_adds_every_model_up_as_its_own_with_efforts_and_limits() {
    let mut w = World::new();
    w.harness("muse");
    let applied = w.hub(discovered("Muse Code", muse_list())).unwrap();
    assert!(skipped(&applied).is_none(), "{:?}", applied.output);
    assert_eq!(rows(&w), ["muse-ember-1.0", "muse-ember-1.1", "muse-spark-1.2", "muse-spark-1.3", "muse-wonder-1.0", "muse-wonder-full-1.0"]);
    let wonder = row(&w, "muse-wonder-1.0");
    assert_eq!(wonder.state, ModelState::Up);
    assert_eq!(wonder.from_harness.as_deref(), Some("muse"));
    assert_eq!(wonder.efforts, efforts(ALL));
    assert_eq!((wonder.context_window, wonder.max_output_tokens), (Some(1_007_997), Some(128_000)));
    assert!(wonder.accounts.is_empty() && !wonder.from_pill_router && !wonder.member_off);
    // Muse's own family runs by its own ids: named for no harness.
    assert!(wonder.names.harnesses.is_empty(), "{:?}", wonder.names);
    assert!(wonder.fits_harness("muse"));
    assert_eq!(row(&w, "muse-spark-1.2").efforts, efforts(&["minimal", "low", "medium", "high", "xhigh"]));
    assert_eq!(events_of(&applied.events, EventKind::ModelAdded).len(), 6);
}

#[test]
fn the_same_list_again_changes_nothing() {
    let mut w = World::new();
    w.harness("muse");
    w.hub(discovered("muse", muse_list())).unwrap();
    let before = w.store.all::<Model>().unwrap();
    let again = w.hub(discovered("muse", muse_list())).unwrap();
    assert_eq!(skipped(&again), Some("harness models unchanged"));
    assert!(again.events.is_empty(), "{:?}", again.events);
    assert_eq!(w.store.all::<Model>().unwrap(), before, "no row's revision moves");
}

#[test]
fn an_empty_or_unreadable_list_never_removes_a_model() {
    let mut w = World::new();
    w.harness("muse");
    w.hub(discovered("muse", muse_list())).unwrap();
    for models in [Vec::new(), vec![listed("", ALL), listed("has space", ALL), listed("   ", &[])]] {
        let applied = w.hub(discovered("muse", models)).unwrap();
        assert_eq!(skipped(&applied), Some("it listed no models"));
    }
    assert_eq!(rows(&w).len(), 6);
}

#[test]
fn only_a_harness_on_its_own_sign_in_that_is_added_may_list() {
    let mut w = World::new();
    // Not added at all.
    let applied = w.hub(discovered("muse", muse_list())).unwrap();
    assert!(skipped(&applied).is_some());
    // Only available.
    w.ok(
        w.member(),
        Command::HarnessAdd(HarnessAdd { name: "muse".into(), icon: None, version: "1".into(), from: String::new(), settings: Default::default(), available: true }),
    );
    assert!(skipped(&w.hub(discovered("muse", muse_list())).unwrap()).is_some());
    // A harness that lists none from a node's machine is let be.
    w.harness("opencode");
    assert!(skipped(&w.hub(discovered("opencode", vec![listed("glm-5.3", &[])])).unwrap()).is_some());
    assert!(rows(&w).is_empty());
}

#[test]
fn ids_are_checked_deduped_and_limits_bounded() {
    let mut w = World::new();
    w.harness("muse");
    let models = vec![
        DiscoveredHarnessModel { id: "  muse-ember-1.1 ".into(), efforts: efforts(&["HIGH", "turbo", "low", "low"]), context_window: Some(200_000), max_output_tokens: Some(300_000), ..Default::default() },
        listed("muse-ember-1.1", ALL),
        DiscoveredHarnessModel { id: "muse-ember-1.0".into(), context_window: Some(0), max_output_tokens: Some(pill_proto::catalog::CONTEXT_WINDOW_MOST + 1), ..Default::default() },
        listed("bad id", ALL),
    ];
    w.hub(discovered("muse", models)).unwrap();
    assert_eq!(rows(&w), ["muse-ember-1.0", "muse-ember-1.1"]);
    let ember = row(&w, "muse-ember-1.1");
    assert_eq!(ember.efforts, efforts(&["low", "high"]), "known efforts alone, in order, the first listing kept");
    assert_eq!((ember.context_window, ember.max_output_tokens), (Some(200_000), None), "an output ceiling above its window is dropped");
    let old = row(&w, "muse-ember-1.0");
    assert_eq!((old.context_window, old.max_output_tokens), (None, None));
}

#[test]
fn its_own_rows_follow_the_list_and_go_when_no_longer_listed() {
    let mut w = World::new();
    w.harness("muse");
    w.hub(discovered("muse", muse_list())).unwrap();
    // Off by the hub: listed again, it comes back up.
    w.hub(Command::HubModelState(ModelStateSet { model: "muse-ember-1.1".into(), state: ModelState::Off })).unwrap();
    let mut next = muse_list();
    next.retain(|m| m.id != "muse-spark-1.2");
    next[0].efforts = efforts(&["low", "high"]);
    next[0].context_window = Some(2_000_000);
    let applied = w.hub(discovered("muse", next)).unwrap();
    assert!(!rows(&w).contains(&"muse-spark-1.2".to_owned()), "no longer listed: gone");
    let removed = events_of(&applied.events, EventKind::ModelRemoved);
    assert_eq!(removed.len(), 1);
    assert_eq!(removed[0].detail["from_harness"], "muse");
    let wonder = row(&w, "muse-wonder-1.0");
    assert_eq!(wonder.efforts, efforts(&["low", "high"]));
    assert_eq!(wonder.context_window, Some(2_000_000));
    assert_eq!(row(&w, "muse-ember-1.1").state, ModelState::Up);
    assert!(row(&w, "muse-ember-1.1").off_since.is_none());
}

#[test]
fn a_bare_row_from_before_is_filled_in_never_taken_over() {
    let mut w = World::new();
    w.harness("muse");
    // The live hub's `muse-spark-1.3`, with no efforts: added by hand with
    // no account, so off.
    add_model(&mut w, "muse-spark-1.3", &[], &[]);
    let before = row(&w, "muse-spark-1.3");
    assert_eq!((before.state, before.member_off, before.from_harness.as_deref()), (ModelState::Off, false, None));
    let applied = w.hub(discovered("muse", muse_list())).unwrap();
    let spark = row(&w, "muse-spark-1.3");
    assert_eq!(spark.efforts, efforts(ALL), "its efforts filled in");
    assert_eq!(spark.from_harness, None, "never the harness's own");
    assert_eq!((spark.names, spark.accounts), (before.names, before.accounts));
    assert_eq!((spark.state, spark.off_since), (ModelState::Up, None), "listed by a harness it fits: up");
    let raised: Vec<_> = events_of(&applied.events, EventKind::ModelStateSet).into_iter().filter(|e| e.row.id == "muse-spark-1.3").collect();
    assert_eq!(raised.len(), 1, "its coming up is said");
    // Not listed any more: it stays.
    w.hub(discovered("muse", vec![listed("muse-wonder-1.0", ALL)])).unwrap();
    assert!(rows(&w).contains(&"muse-spark-1.3".to_owned()));
    // Its efforts, once it has some, are never overwritten.
    w.hub(discovered("muse", vec![listed("muse-spark-1.3", &["low"])])).unwrap();
    assert_eq!(row(&w, "muse-spark-1.3").efforts, efforts(ALL));
}

#[test]
fn a_bare_row_a_member_turned_off_or_named_for_another_harness_stays_off() {
    let mut w = World::new();
    w.harness("muse");
    w.harness("opencode");
    // Turned off by a member: stays off, listed or not.
    add_model(&mut w, "muse-ember-1.0", &[], &[]);
    w.ok(w.member(), Command::ModelUpdate(ModelUpdate { model: "muse-ember-1.0".into(), names: None, efforts: None, accounts: Some(Vec::new()) }));
    assert!(row(&w, "muse-ember-1.0").member_off);
    // Named for another harness alone: Muse's list never raises it.
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: "muse-spark-1.3".into(),
            names: ModelNames { harnesses: vec![HarnessName { harness: "opencode".into(), name: "muse-spark-1.3".into() }], providers: Vec::new() },
            efforts: Vec::new(),
            accounts: Vec::new(),
        }),
    );
    let scoped = row(&w, "muse-spark-1.3");
    assert!(!scoped.fits_harness("muse") && !scoped.member_off && scoped.state == ModelState::Off);
    let applied = w.hub(discovered("muse", muse_list())).unwrap();
    assert_eq!(row(&w, "muse-ember-1.0").state, ModelState::Off, "a member's off stays");
    assert_eq!(row(&w, "muse-spark-1.3").state, ModelState::Off, "another harness's row stays off");
    assert_eq!(row(&w, "muse-spark-1.3").from_harness, None);
    let raised: Vec<_> = events_of(&applied.events, EventKind::ModelStateSet).into_iter().filter(|e| e.row.id == "muse-ember-1.0" || e.row.id == "muse-spark-1.3").collect();
    assert!(raised.is_empty(), "{raised:?}");
}

#[test]
fn a_members_an_accounts_or_pill_routers_row_is_never_touched() {
    let mut w = World::new();
    w.harness("muse");
    w.account("acct");
    add_model(&mut w, "muse-ember-1.1", &[], &["acct"]);
    add_model(&mut w, "muse-ember-1.0", &[], &[]);
    // Turned off by a member: no account, `member_off`.
    w.ok(w.member(), Command::ModelUpdate(ModelUpdate { model: "muse-ember-1.0".into(), names: None, efforts: None, accounts: Some(Vec::new()) }));
    let served = row(&w, "muse-ember-1.1");
    let off = row(&w, "muse-ember-1.0");
    assert!(off.member_off);
    w.hub(discovered("muse", muse_list())).unwrap();
    assert_eq!(row(&w, "muse-ember-1.1").efforts, served.efforts);
    assert_eq!(row(&w, "muse-ember-1.1").from_harness, None);
    assert_eq!(kept(row(&w, "muse-ember-1.0")), kept(off), "a row a member turned off is left as it is");
    assert_eq!(row(&w, "muse-ember-1.0").listed_by, ["muse"], "but known as one Muse lists");
    // A member's edit takes the harness's own row over: never removed by it.
    w.ok(w.member(), Command::ModelUpdate(ModelUpdate { model: "muse-wonder-1.0".into(), names: None, efforts: Some(efforts(&["high"])), accounts: None }));
    assert_eq!(row(&w, "muse-wonder-1.0").from_harness, None);
    w.hub(discovered("muse", vec![listed("muse-spark-1.3", ALL)])).unwrap();
    assert!(rows(&w).contains(&"muse-wonder-1.0".to_owned()));
    assert_eq!(row(&w, "muse-wonder-1.0").efforts, efforts(&["high"]));
}

#[test]
fn removing_the_harness_takes_its_own_rows_with_it() {
    let mut w = World::new();
    w.harness("muse");
    add_model(&mut w, "muse-spark-1.3", &[], &[]);
    w.hub(discovered("muse", muse_list())).unwrap();
    w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "muse".into() }));
    assert_eq!(rows(&w), ["muse-spark-1.3"], "only the row from before stays");
}

#[test]
fn a_row_pill_router_keeps_is_never_touched() {
    let mut w = World::new();
    w.harness("muse");
    w.harness("opencode");
    w.ok(w.member(), Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: None }));
    let routed = PillRouterModel { id: "muse-ember-1.1".into(), aliases: Vec::new(), wires: vec![PillRouterWire::OpenaiChat], harnesses: vec!["opencode".into()], available: true, http_tools_supported: true, enabled: true, efforts: Vec::new(), tier_kinds: Vec::new(), speeds: Vec::new(), default_speed: None, input: None };
    w.hub(Command::HubPillRouterSynced(HubPillRouterSynced { url: None, has_key: None, status: PillRouterStatus { ok: true, ..Default::default() }, models: vec![routed] })).unwrap();
    let before = row(&w, "muse-ember-1.1");
    assert!(before.from_pill_router);
    w.hub(discovered("muse", muse_list())).unwrap();
    assert_eq!(kept(row(&w, "muse-ember-1.1")), kept(before.clone()), "pill-router's row is left as it is");
    assert_eq!(row(&w, "muse-ember-1.1").listed_by, ["muse"], "but known as one Muse lists");
    w.hub(discovered("muse", vec![listed("muse-wonder-1.0", ALL)])).unwrap();
    assert_eq!(kept(row(&w, "muse-ember-1.1")), kept(before), "and never removed by Muse's list");
    assert!(row(&w, "muse-ember-1.1").listed_by.is_empty(), "nor one Muse lists any more");
}

#[test]
fn limits_a_list_leaves_out_are_kept_and_a_ceiling_above_a_smaller_window_goes() {
    let mut w = World::new();
    w.harness("muse");
    w.hub(discovered("muse", muse_list())).unwrap();
    // A window alone, smaller than the ceiling kept: the ceiling goes.
    let smaller = DiscoveredHarnessModel { context_window: Some(100_000), ..listed("muse-wonder-1.0", ALL) };
    w.hub(discovered("muse", vec![smaller.clone()])).unwrap();
    let wonder = row(&w, "muse-wonder-1.0");
    assert_eq!((wonder.context_window, wonder.max_output_tokens), (Some(100_000), None));
    // The same again moves nothing.
    assert_eq!(skipped(&w.hub(discovered("muse", vec![smaller])).unwrap()), Some("harness models unchanged"));
    // A ceiling alone, under the window kept: kept beside it.
    let ceiling = DiscoveredHarnessModel { max_output_tokens: Some(32_000), ..listed("muse-wonder-1.0", ALL) };
    w.hub(discovered("muse", vec![ceiling.clone()])).unwrap();
    let wonder = row(&w, "muse-wonder-1.0");
    assert_eq!((wonder.context_window, wonder.max_output_tokens), (Some(100_000), Some(32_000)));
    // A ceiling alone, above the window kept: never kept, and no churn.
    let above = DiscoveredHarnessModel { max_output_tokens: Some(200_000), ..listed("muse-wonder-1.0", ALL) };
    w.hub(discovered("muse", vec![above.clone()])).unwrap();
    assert_eq!(row(&w, "muse-wonder-1.0").max_output_tokens, None);
    assert_eq!(skipped(&w.hub(discovered("muse", vec![above])).unwrap()), Some("harness models unchanged"));
}

#[test]
fn at_most_catalog_most_models_are_kept() {
    let mut w = World::new();
    w.harness("muse");
    let most = pill_proto::catalog::CATALOG_MOST;
    let models: Vec<DiscoveredHarnessModel> = (0..most + 5).map(|i| listed(&format!("muse-x-{i}"), &[])).collect();
    w.hub(discovered("muse", models)).unwrap();
    assert_eq!(rows(&w).len(), most);
    assert!(w.store.find::<Model>(&format!("muse-x-{most}")).unwrap().is_none(), "those past the bound are left out");
}

#[test]
fn a_model_of_no_family_of_muses_is_named_for_muse_alone() {
    let mut w = World::new();
    w.harness("muse");
    w.harness("opencode");
    w.hub(discovered("muse", vec![listed("glm-5.3", &["high"])])).unwrap();
    let glm = row(&w, "glm-5.3");
    assert_eq!(glm.names.harnesses, vec![HarnessName { harness: "muse".into(), name: "glm-5.3".into() }]);
    assert!(glm.fits_harness("muse"));
    assert!(!glm.fits_harness("opencode"), "it runs where Muse lists it alone");
}

#[test]
fn a_model_a_member_removed_comes_back_when_listed_again() {
    let mut w = World::new();
    w.harness("muse");
    w.hub(discovered("muse", muse_list())).unwrap();
    w.ok(w.member(), Command::ModelRemove(OnModel { model: "muse-ember-1.0".into() }));
    assert!(w.store.find::<Model>("muse-ember-1.0").unwrap().is_none());
    w.hub(discovered("muse", muse_list())).unwrap();
    let ember = row(&w, "muse-ember-1.0");
    assert_eq!((ember.from_harness.as_deref(), &ember.state), (Some("muse"), &ModelState::Up));
}

#[test]
fn a_list_the_hub_asks_to_keep_the_rest_beside_removes_nothing() {
    let mut w = World::new();
    w.harness("muse");
    w.hub(discovered("muse", muse_list())).unwrap();
    // A node back before the others: its list adds and updates, removes none.
    let mut one = vec![listed("muse-wonder-1.0", &["low"]), listed("muse-new-2.0", ALL)];
    one[0].context_window = Some(500_000);
    let applied = w.hub(discovered_keeping("muse", one.clone())).unwrap();
    assert!(events_of(&applied.events, EventKind::ModelRemoved).is_empty());
    assert_eq!(rows(&w).len(), 7);
    assert_eq!(row(&w, "muse-wonder-1.0").efforts, efforts(&["low"]));
    // Settled: what no node lists goes.
    w.hub(discovered("muse", one)).unwrap();
    assert_eq!(rows(&w), ["muse-new-2.0", "muse-wonder-1.0"]);
}


/// No node lists any of a harness's models any more, and the hub says so:
/// its own rows go, one a member or an account keeps stays and is no longer
/// one of its own, and another harness's are untouched. Said again, nothing
/// changes; a list after it brings them back.
#[test]
fn a_harness_no_node_lists_any_more_has_no_models_of_its_own() {
    let mut w = World::new();
    for harness in ["muse", "codex"] {
        w.harness(harness);
    }
    add_model(&mut w, "gpt-kept", &[], &[]);
    w.hub(discovered("codex", vec![listed("gpt-a", &["low"]), listed("gpt-kept", &["low"])])).unwrap();
    w.hub(discovered("muse", muse_list())).unwrap();
    let muses = muse_list().len();
    assert_eq!(rows(&w).len(), muses + 2);
    assert_eq!(row(&w, "gpt-kept").listed_by, ["codex"]);

    let none = |harness: &str| Command::HubHarnessModelsDiscovered(HarnessModelsDiscovered { harness: harness.into(), models: Vec::new(), keep_unlisted: false, none_listed: true });
    w.hub(none("codex")).unwrap();
    assert_eq!(rows(&w).len(), muses + 1);
    assert!(!rows(&w).contains(&"gpt-a".to_owned()));
    assert!(row(&w, "gpt-kept").listed_by.is_empty());
    let models = w.store.all::<Model>().unwrap();
    assert_eq!(api::harness_native_models("codex", &models, &[]), None, "nothing bounds it");
    assert!(api::harness_native_models("muse", &models, &[]).is_some());
    assert_eq!(skipped(&w.hub(none("codex")).unwrap()), Some("harness models unchanged"));

    w.hub(discovered("codex", vec![listed("gpt-a", &["low"])])).unwrap();
    assert!(rows(&w).contains(&"gpt-a".to_owned()));
}

/// A row the harness brought that pill-router or an account supplies too
/// stays once no node lists the harness, and is no longer the harness's:
/// nothing of it is held for a harness that lists nothing.
#[test]
fn a_row_kept_once_no_node_lists_its_harness_is_no_longer_its_own() {
    let mut w = World::new();
    w.harness("muse");
    w.harness("opencode");
    w.account("acct");
    w.hub(discovered("muse", muse_list())).unwrap();
    let served = [("muse-ember-1.0".to_owned(), String::new())].into();
    w.ok(w.member(), Command::AccountUpdate(AccountUpdate { account: "acct".into(), plan: None, format: None, address: None, credential: None, models: Some(served), billed_by_use: None }));
    w.ok(w.member(), Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: None }));
    let routed = PillRouterModel { id: "muse-ember-1.1".into(), aliases: Vec::new(), wires: vec![PillRouterWire::OpenaiChat], harnesses: vec!["opencode".into()], available: true, http_tools_supported: true, enabled: true, efforts: Vec::new(), tier_kinds: Vec::new(), speeds: Vec::new(), default_speed: None, input: None };
    w.hub(Command::HubPillRouterSynced(HubPillRouterSynced { url: None, has_key: None, status: PillRouterStatus { ok: true, ..Default::default() }, models: vec![routed] })).unwrap();
    for both in ["muse-ember-1.0", "muse-ember-1.1"] {
        assert_eq!((row(&w, both).from_pill_router, row(&w, both).from_harness.as_deref()), (false, Some("muse")), "{both}");
    }
    // Left out of a list alone, the account's is still the one Muse brought.
    w.hub(discovered("muse", vec![listed("muse-wonder-1.0", ALL), listed("muse-ember-1.1", ALL)])).unwrap();
    let left_out = row(&w, "muse-ember-1.0");
    assert_eq!((left_out.from_harness.as_deref(), left_out.listed_by), (Some("muse"), Vec::<String>::new()));

    let none = || Command::HubHarnessModelsDiscovered(HarnessModelsDiscovered { harness: "muse".into(), models: Vec::new(), keep_unlisted: false, none_listed: true });
    w.hub(none()).unwrap();
    assert_eq!(rows(&w), ["muse-ember-1.0", "muse-ember-1.1"]);
    for name in ["muse-ember-1.0", "muse-ember-1.1"] {
        let kept = row(&w, name);
        assert_eq!((kept.from_harness, kept.listed_by, kept.state), (None, Vec::<String>::new(), ModelState::Up), "{name}");
        // pill-router's own from here; one an account serves is the account's.
        assert_eq!(kept.from_pill_router, name == "muse-ember-1.1", "{name}");
    }
    assert_eq!(skipped(&w.hub(none()).unwrap()), Some("harness models unchanged"));
}
