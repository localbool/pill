//! A model's efforts as its provider or pill-router says them, else its
//! family's: Codex's `supported_reasoning_levels` (up to `ultra` and
//! `persistent`) land on the model rows its sign-in serves, pill-router's
//! `/v1/capabilities` efforts on its own rows, and a model either names
//! none of takes its family's; a member's own efforts are never changed.

use crate::common;

use common::*;
use pill_proto::catalog::FoundModel;
use pill_proto::command::*;
use pill_proto::*;

const ASTRA: [&str; 7] = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

fn world() -> World {
    let mut w = World::new();
    w.place("The machine", 6);
    w.harness("codex");
    w
}

fn codex_sign_in(w: &mut World) {
    w.ok(
        w.member(),
        Command::AccountAdd(AccountAdd {
            name: "Codex".into(),
            provider: "codex".into(),
            kind: AccountKind::SignIn,
            plan: "Pro".into(),
            format: "responses".into(),
            address: "https://chatgpt.com/backend-api/codex".into(),
            credential: String::new(),
            key_in: None,
            models: Default::default(),
            billed_by_use: false,
            serves: Serves::Any,
            key: None,
        }),
    );
}

fn found(name: &str, efforts: &[&str]) -> FoundModel {
    FoundModel { name: name.into(), efforts: efforts.iter().map(|e| (*e).to_owned()).collect(), ..FoundModel::default() }
}

fn discovered(w: &mut World, models: Vec<FoundModel>) {
    w.hub(Command::HubModelsDiscovered(ModelsDiscovered { account: "Codex".into(), models, error: None, hidden: Vec::new() })).unwrap();
}

fn model_row(w: &World, name: &str) -> Model {
    w.store.find::<Model>(name).unwrap().unwrap_or_else(|| panic!("no row for {name}"))
}

/// Codex's listed efforts go on the rows its sign-in serves, `persistent`
/// among them; a model it lists none for takes its family's; a later
/// listing moves the rows the catalog keeps, never a member's own.
#[test]
fn codexs_listed_efforts_go_on_the_model_rows_it_serves() {
    let mut w = world();
    codex_sign_in(&mut w);
    discovered(&mut w, vec![found("gpt-6.3-astra", &["persistent", "low", "medium", "high", "xhigh", "max", "ultra"]), found("gpt-6-sol", &[]), found("mystery-model", &[])]);
    assert_eq!(model_row(&w, "gpt-6.3-astra").efforts, ASTRA, "as Codex lists them, in order");
    assert_eq!(model_row(&w, "gpt-6-sol").efforts, ["low", "medium", "high", "xhigh"], "none listed: its family's");
    assert!(model_row(&w, "mystery-model").efforts.is_empty(), "no family: none");
    let catalog = w.store.find::<Account>("Codex").unwrap().unwrap().catalog;
    assert_eq!(catalog.models["gpt-6.3-astra"].efforts, ASTRA);

    // A thread may run gpt-6.3-astra at `persistent`.
    let mut create = new_thread(None, "Keep going");
    create.model = Some("gpt-6.3-astra".into());
    create.harness = Some("codex".into());
    create.effort = Some("persistent".into());
    let id: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    assert_eq!(w.store.find::<Thread>(id.as_str()).unwrap().unwrap().effort.as_deref(), Some("persistent"));

    // A later listing: the catalog's rows follow, the family's too.
    discovered(&mut w, vec![found("gpt-6.3-astra", &["low", "high", "persistent"]), found("gpt-6-sol", &["low", "medium", "high", "xhigh", "max", "ultra"]), found("mystery-model", &[])]);
    assert_eq!(model_row(&w, "gpt-6.3-astra").efforts, ["low", "high", "persistent"]);
    assert_eq!(model_row(&w, "gpt-6-sol").efforts, ["low", "medium", "high", "xhigh", "max", "ultra"]);

    // A member's own efforts are kept through every later listing.
    w.ok(w.member(), Command::ModelUpdate(serde_json::from_value(serde_json::json!({ "model": "gpt-6.3-astra", "efforts": ["medium"] })).unwrap()));
    discovered(&mut w, vec![found("gpt-6.3-astra", &ASTRA), found("gpt-6-sol", &[]), found("mystery-model", &[])]);
    assert_eq!(model_row(&w, "gpt-6.3-astra").efforts, ["medium"]);
}

fn routed(id: &str, efforts: &[&str]) -> PillRouterModel {
    PillRouterModel {
        id: id.into(),
        aliases: Vec::new(),
        wires: vec![PillRouterWire::OpenaiChat],
        harnesses: Vec::new(),
        available: true,
        http_tools_supported: true,
        enabled: true,
        efforts: efforts.iter().map(|e| (*e).to_owned()).collect(),
        speeds: Vec::new(),
        default_speed: None,
        input: None,
        tier_kinds: Vec::new(),
    }
}

fn synced_with(models: Vec<PillRouterModel>) -> Command {
    Command::HubPillRouterSynced(HubPillRouterSynced { url: None, has_key: None, status: PillRouterStatus { ok: true, ..Default::default() }, models })
}

/// pill-router's own rows take the efforts `/v1/capabilities` names; where
/// it names none (an older pill-router), the model's family's; a model
/// whose name says it never thinks takes none.
#[test]
fn pill_routers_rows_take_its_efforts_else_their_familys() {
    let mut w = World::new();
    w.ok(w.member(), Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: None }));
    w.hub(synced_with(vec![
        routed("gpt-6.3-astra", &ASTRA),
        routed("kimi-k3", &[]),
        routed("glm-5.3", &[]),
        routed("deepseek-v4.1-flash", &[]),
        routed("grok-4-fast-non-reasoning", &[]),
        routed("plain-model", &[]),
    ]))
    .unwrap();
    assert_eq!(model_row(&w, "gpt-6.3-astra").efforts, ASTRA);
    for id in ["kimi-k3", "glm-5.3", "deepseek-v4.1-flash"] {
        let row = model_row(&w, id);
        assert!(row.from_pill_router, "{id}");
        assert_eq!(row.efforts, ["low", "medium", "high"], "{id}: its family's");
    }
    assert!(model_row(&w, "grok-4-fast-non-reasoning").efforts.is_empty());
    assert!(model_row(&w, "plain-model").efforts.is_empty());
    // pill-router naming them later: its word over the family's.
    w.hub(synced_with(vec![routed("gpt-6.3-astra", &ASTRA), routed("kimi-k3", &["low", "high"]), routed("glm-5.3", &[]), routed("deepseek-v4.1-flash", &[])])).unwrap();
    assert_eq!(model_row(&w, "kimi-k3").efforts, ["low", "high"]);
    // Naming none again leaves them as they are.
    w.hub(synced_with(vec![routed("gpt-6.3-astra", &ASTRA), routed("kimi-k3", &[]), routed("glm-5.3", &[]), routed("deepseek-v4.1-flash", &[])])).unwrap();
    assert_eq!(model_row(&w, "kimi-k3").efforts, ["low", "high"]);
}

fn model_with(w: &mut World, name: &str, efforts: &[&str]) {
    w.ok(w.member(), Command::ModelAdd(ModelAdd { name: name.into(), names: ModelNames::default(), efforts: efforts.iter().map(|e| (*e).to_owned()).collect(), accounts: Vec::new() }));
}

/// A record on disk, whose model rows can be made as they were before whose
/// word their levels are was kept ([`OnDisk::forget_sources`]).
struct OnDisk(std::path::PathBuf);

impl OnDisk {
    fn world(name: &str) -> (World, OnDisk) {
        let dir = std::env::temp_dir().join(format!("pill-model-levels-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut w = World::with(pill_record::SqliteStore::open(dir.join("record.db")).unwrap());
        w.place("The machine", 6);
        w.harness("codex");
        (w, OnDisk(dir))
    }

    fn forget_sources(&self, w: &World) {
        let raw = rusqlite::Connection::open(self.0.join("record.db")).unwrap();
        assert!(raw.execute("UPDATE r_model SET body = json_remove(body, '$.efforts_by', '$.speeds_by')", []).unwrap() > 0);
        assert!(w.store.all::<Model>().unwrap().iter().all(|row| row.efforts_by.is_none() && row.speeds_by.is_none()));
    }
}

impl Drop for OnDisk {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A GPT-6.3 row from before, still holding the GPT family's `low` to
/// `xhigh` it was seeded with before GPT-6.3 had a family of its own, is the
/// catalog's: the listing's efforts reach it. Any other list a member set is
/// kept, and a family fallback is said as the family's.
#[test]
fn a_gpt_6_3_row_seeded_with_the_old_gpt_family_is_upgraded() {
    let (mut w, disk) = OnDisk::world("gpt-6-3");
    model_with(&mut w, "gpt-6.3-astra", &["low", "medium", "high", "xhigh"]);
    model_with(&mut w, "gpt-6.3-codex-max", &["low", "medium"]);
    model_with(&mut w, "gpt-6.1-terra", &["low", "medium"]);
    disk.forget_sources(&w);
    codex_sign_in(&mut w);
    let applied = w
        .hub(Command::HubModelsDiscovered(ModelsDiscovered {
            account: "Codex".into(),
            models: vec![found("gpt-6.3-astra", &ASTRA), found("gpt-6.3-codex-max", &ASTRA), found("gpt-6.1-terra", &ASTRA), found("gpt-6-sol", &[])],
            error: None,
            hidden: Vec::new(),
        }))
        .unwrap();
    assert_eq!(model_row(&w, "gpt-6.3-astra").efforts, ASTRA, "the old GPT family's: the catalog's");
    assert_eq!(model_row(&w, "gpt-6.3-codex-max").efforts, ["low", "medium"], "a member's own: kept");
    assert_eq!(model_row(&w, "gpt-6.1-terra").efforts, ["low", "medium"], "a member's own: kept");
    let why = |name: &str| {
        events_of(&applied.events, EventKind::ModelUpdated)
            .into_iter()
            .find(|e| e.detail.get("efforts").is_some() && e.row.id == name)
            .map(|e| e.detail["why"].as_str().unwrap_or_default().to_owned())
    };
    assert_eq!(why("gpt-6.3-astra").as_deref(), Some("as Codex's provider lists it"));
    assert_eq!(why("gpt-6-sol").as_deref(), Some("its family's"));
}

fn claude_sign_in(w: &mut World) {
    w.ok(
        w.member(),
        Command::AccountAdd(AccountAdd {
            name: "Claude".into(),
            provider: "claude".into(),
            kind: AccountKind::SignIn,
            plan: "Max".into(),
            format: "messages".into(),
            address: "https://api.anthropic.com".into(),
            credential: String::new(),
            key_in: None,
            models: Default::default(),
            billed_by_use: false,
            serves: Serves::Any,
            key: None,
        }),
    );
}

fn listed_by(w: &mut World, account: &str, models: Vec<FoundModel>) -> Applied {
    w.hub(Command::HubModelsDiscovered(ModelsDiscovered { account: account.into(), models, error: None, hidden: Vec::new() })).unwrap()
}

/// A model its provider says takes no effort.
fn no_efforts(name: &str) -> FoundModel {
    FoundModel { no_efforts: true, ..found(name, &[]) }
}

/// A Claude sign-in's model said to take no effort (`effort.supported:
/// false`) offers none, not its family's, and one that had its family's or
/// its listed ones loses them; one it says nothing of still takes its
/// family's. A member's own are kept.
#[test]
fn a_sign_ins_model_said_to_take_no_effort_offers_none() {
    let family = pill_proto::catalog::family_efforts("claude-opus-5-6");
    let mut w = World::new();
    model_with(&mut w, "claude-mythos-5", &["medium"]);
    claude_sign_in(&mut w);
    listed_by(&mut w, "Claude", vec![no_efforts("claude-opus-5-6"), found("claude-sonnet-5-6", &[]), found("claude-haiku-5-5", &["low", "high"]), no_efforts("claude-mythos-5")]);
    assert!(model_row(&w, "claude-opus-5-6").efforts.is_empty(), "said to take none");
    assert_eq!(model_row(&w, "claude-sonnet-5-6").efforts, family, "not said: its family's");
    assert_eq!(model_row(&w, "claude-haiku-5-5").efforts, ["low", "high"]);
    assert_eq!(model_row(&w, "claude-mythos-5").efforts, ["medium"], "a member's own: kept");

    // Said later of models that had their family's, or their listed ones.
    let applied = listed_by(&mut w, "Claude", vec![found("claude-opus-5-6", &[]), no_efforts("claude-sonnet-5-6"), no_efforts("claude-haiku-5-5"), no_efforts("claude-mythos-5")]);
    assert_eq!(model_row(&w, "claude-opus-5-6").efforts, family, "not said any more: its family's");
    assert!(model_row(&w, "claude-sonnet-5-6").efforts.is_empty(), "its family's, cleared");
    assert!(model_row(&w, "claude-haiku-5-5").efforts.is_empty(), "its listed ones, cleared");
    assert_eq!(model_row(&w, "claude-mythos-5").efforts, ["medium"]);
    let said = events_of(&applied.events, EventKind::ModelUpdated).into_iter().find(|e| e.row.id == "claude-sonnet-5-6" && e.detail.get("efforts").is_some()).expect("said").detail.clone();
    assert_eq!((said["efforts"].clone(), said["why"].as_str()), (serde_json::json!([]), Some("as Claude's provider lists it")));

    // Said again: nothing more to change.
    let again = listed_by(&mut w, "Claude", vec![found("claude-opus-5-6", &[]), no_efforts("claude-sonnet-5-6"), no_efforts("claude-haiku-5-5"), no_efforts("claude-mythos-5")]);
    assert!(events_of(&again.events, EventKind::ModelUpdated).is_empty());
}

/// An API provider on OpenCode Zen's preset, serving `model`.
fn api_provider(w: &mut World, name: &str, model: &str) -> Applied {
    w.ok(
        w.member(),
        Command::ApiProviderAdd(ApiProviderAdd {
            name: name.into(),
            preset: pill_proto::api::ApiPreset::Opencode,
            label: None,
            base_url: None,
            wire: None,
            models: [(model.to_owned(), String::new())].into(),
            caps: Default::default(),
            harnesses: None,
            verify: false,
            credential: format!("keys/{name}"),
            key: None,
            secret_ref: None,
        }),
    )
}

/// Turns `model` on at an API provider, under `id` there (empty: its name).
fn turn_on(w: &mut World, provider: &str, model: &str, id: &str) {
    w.ok(w.member(), Command::ApiProviderSetModel(serde_json::from_value(serde_json::json!({ "name": provider, "model": model, "id": id })).unwrap()));
}

/// An API provider's models are listed off, and take their efforts as each
/// is turned on: the ones it listed, none where it said the model takes
/// none, its family's where it said nothing. One already on follows the
/// listing, as a sign-in's does.
#[test]
fn an_api_providers_model_takes_its_listed_efforts_as_it_is_turned_on() {
    let family = pill_proto::catalog::family_efforts("claude-opus-5-6");
    let mut w = World::new();
    api_provider(&mut w, "Zen", "claude-sonnet-5-6");
    assert_eq!(model_row(&w, "claude-sonnet-5-6").efforts, family, "not asked yet: its family's");
    listed_by(&mut w, "Zen", vec![no_efforts("claude-sonnet-5-6"), no_efforts("claude-opus-5-6"), found("claude-opus-5-5", &[]), found("deepseek-v4.1-flash-free", &["low", "high", "max"])]);
    assert!(model_row(&w, "claude-sonnet-5-6").efforts.is_empty(), "on already: its family's, cleared");

    for model in ["claude-opus-5-6", "claude-opus-5-5", "deepseek-v4.1-flash-free"] {
        turn_on(&mut w, "Zen", model, "");
    }
    assert!(model_row(&w, "claude-opus-5-6").efforts.is_empty(), "said to take none");
    assert_eq!(model_row(&w, "claude-opus-5-5").efforts, family, "not said: its family's");
    assert_eq!(model_row(&w, "deepseek-v4.1-flash-free").efforts, ["low", "high", "max"], "as listed, not its family's `low` to `high`");
}

const SHARED: &str = "claude-haiku-4-5";

fn efforts_events(applied: &Applied, model: &str) -> usize {
    events_of(&applied.events, EventKind::ModelUpdated).into_iter().filter(|e| e.row.id == model && e.detail.get("efforts").is_some()).count()
}

/// Two accounts serve one model: Claude says it takes no effort, Zen says
/// nothing of it. Whichever lists last, the row offers none, and once it
/// does no listing changes it. Zen's silence is its family's again only
/// once no account says otherwise.
#[test]
fn an_account_saying_nothing_never_undoes_anothers_no_effort() {
    let family = pill_proto::catalog::family_efforts(SHARED);
    assert!(!family.is_empty());
    let mut w = World::new();
    api_provider(&mut w, "Zen", SHARED);
    claude_sign_in(&mut w);
    listed_by(&mut w, "Zen", vec![found(SHARED, &[])]);
    assert_eq!(model_row(&w, SHARED).efforts, family, "no account said: its family's");

    assert_eq!(efforts_events(&listed_by(&mut w, "Claude", vec![no_efforts(SHARED)]), SHARED), 1);
    assert!(model_row(&w, SHARED).efforts.is_empty());
    for _ in 0..3 {
        for (account, said) in [("Zen", found(SHARED, &[])), ("Claude", no_efforts(SHARED))] {
            let applied = listed_by(&mut w, account, vec![said]);
            assert!(model_row(&w, SHARED).efforts.is_empty(), "{account} listed it");
            assert_eq!(efforts_events(&applied, SHARED), 0, "{account} listed it");
        }
    }

    // Levels Zen does list stand over Claude's none, and going back to
    // saying nothing leaves Claude's.
    listed_by(&mut w, "Zen", vec![found(SHARED, &["low"])]);
    listed_by(&mut w, "Claude", vec![no_efforts(SHARED)]);
    assert_eq!(model_row(&w, SHARED).efforts, ["low"]);

    listed_by(&mut w, "Claude", vec![found(SHARED, &[])]);
    assert_eq!(model_row(&w, SHARED).efforts, ["low"], "Claude's silence leaves Zen's levels");
}

/// Adding an API provider that serves a model another account said takes no
/// effort does not give the row its family's.
#[test]
fn adding_a_provider_never_undoes_anothers_no_effort() {
    let mut w = World::new();
    claude_sign_in(&mut w);
    listed_by(&mut w, "Claude", vec![no_efforts(SHARED), found("claude-sonnet-5-6", &[])]);
    let applied = api_provider(&mut w, "Zen", SHARED);
    assert_eq!(model_row(&w, SHARED).accounts.len(), 2);
    assert!(model_row(&w, SHARED).efforts.is_empty());
    assert_eq!(efforts_events(&applied, SHARED), 0);
    // An account that no longer serves it has no say.
    listed_by(&mut w, "Claude", vec![found("claude-sonnet-5-6", &[])]);
    listed_by(&mut w, "Zen", vec![found(SHARED, &[])]);
    assert_eq!(model_row(&w, SHARED).efforts, pill_proto::catalog::family_efforts(SHARED));
}

/// Levels one account lists are kept as another says the model takes none:
/// the same as its family's, or the same as the other listed before.
#[test]
fn an_accounts_no_effort_never_clears_levels_another_lists() {
    let family = pill_proto::catalog::family_efforts(SHARED);
    let family: Vec<&str> = family.iter().map(String::as_str).collect();
    for levels in [family.as_slice(), &["low"]] {
        let mut w = World::new();
        api_provider(&mut w, "Zen", SHARED);
        claude_sign_in(&mut w);
        listed_by(&mut w, "Zen", vec![found(SHARED, levels)]);
        listed_by(&mut w, "Claude", vec![found(SHARED, levels)]);
        for _ in 0..2 {
            let applied = listed_by(&mut w, "Claude", vec![no_efforts(SHARED)]);
            assert_eq!(model_row(&w, SHARED).efforts, levels);
            assert_eq!(efforts_events(&applied, SHARED), 0);
        }
        // Zen says nothing any more: Claude's none is all that is said.
        listed_by(&mut w, "Zen", vec![no_efforts(SHARED)]);
        assert!(model_row(&w, SHARED).efforts.is_empty(), "{levels:?}");
    }
}

/// A listed model turned on under another id takes that id's efforts, not
/// the ones listed for the id it had.
#[test]
fn a_model_turned_on_under_another_id_takes_that_ids_efforts() {
    let family = pill_proto::catalog::family_efforts("claude-opus-5-6");
    let mut w = World::new();
    api_provider(&mut w, "Zen", "claude-sonnet-5-6");
    listed_by(&mut w, "Zen", vec![found("claude-sonnet-5-6", &[]), found("alias", &["low"]), no_efforts("other")]);
    for model in ["alias", "other"] {
        turn_on(&mut w, "Zen", model, "claude-opus-5-6");
        let entry = w.store.find::<Account>("Zen").unwrap().unwrap().catalog.models[model].clone();
        assert_eq!((entry.id.as_str(), entry.efforts.len(), entry.no_efforts), ("claude-opus-5-6", 0, false), "{model}");
        assert_eq!(model_row(&w, model).efforts, family, "{model}");
    }
}

/// A model already on and given another id, by the member's list or by
/// itself: the catalog and the row both let go of what was listed for the
/// old id, so later listings still reach the row. A member's own efforts
/// are kept.
#[test]
fn a_served_model_given_another_id_lets_go_of_the_old_ones_efforts() {
    let family = pill_proto::catalog::family_efforts("claude-opus-5-6");
    for by_list in [true, false] {
        let rename = |w: &mut World| {
            if by_list {
                let update = serde_json::json!({ "name": "Zen", "models": { "alias": "claude-opus-5-6" } });
                w.ok(w.member(), Command::ApiProviderUpdate(serde_json::from_value(update).unwrap()));
            } else {
                turn_on(w, "Zen", "alias", "claude-opus-5-6");
            }
        };
        let speeds = |speeds: &[&str]| speeds.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        for said in [FoundModel { speeds: speeds(&["standard", "fast"]), ..found("alias", &["low"]) }, no_efforts("alias")] {
            let mut w = World::new();
            api_provider(&mut w, "Zen", "alias");
            listed_by(&mut w, "Zen", vec![said.clone()]);
            assert_eq!((model_row(&w, "alias").efforts, model_row(&w, "alias").speeds), (said.efforts, said.speeds));
            rename(&mut w);
            let entry = w.store.find::<Account>("Zen").unwrap().unwrap().catalog.models["alias"].clone();
            assert_eq!((entry.id.as_str(), entry.efforts.len(), entry.no_efforts), ("claude-opus-5-6", 0, false));
            assert_eq!((model_row(&w, "alias").efforts, model_row(&w, "alias").speeds), (family.clone(), Vec::new()));
            listed_by(&mut w, "Zen", vec![FoundModel { id: "claude-opus-5-6".into(), speeds: speeds(&["standard"]), ..found("alias", &["high"]) }]);
            assert_eq!((model_row(&w, "alias").efforts, model_row(&w, "alias").speeds), (speeds(&["high"]), speeds(&["standard"])), "a later listing reaches it");
        }

        let mut w = World::new();
        api_provider(&mut w, "Zen", "alias");
        listed_by(&mut w, "Zen", vec![found("alias", &["low"])]);
        w.ok(w.member(), Command::ModelUpdate(serde_json::from_value(serde_json::json!({ "model": "alias", "efforts": ["medium"] })).unwrap()));
        rename(&mut w);
        assert_eq!(model_row(&w, "alias").efforts, ["medium"], "a member's own: kept");
    }
}

/// `account.set_model`: `model` of `account` given `id`, turned on or off
/// where `enabled` says.
fn set_model(w: &mut World, account: &str, model: &str, id: Option<&str>, enabled: Option<bool>) -> Applied {
    w.ok(w.member(), Command::AccountSetModel(serde_json::from_value(serde_json::json!({ "account": account, "model": model, "id": id, "enabled": enabled })).unwrap()))
}

fn own_efforts(w: &mut World, model: &str, efforts: &[&str]) {
    w.ok(w.member(), Command::ModelUpdate(serde_json::from_value(serde_json::json!({ "model": model, "efforts": efforts })).unwrap()));
}

fn catalog_id(w: &World, account: &str, model: &str) -> String {
    w.store.find::<Account>(account).unwrap().unwrap().catalog.models[model].id.clone()
}

/// A listed model that is on, given another id by a member, has that id's
/// family's efforts; its provider listing it again puts back its own id,
/// and the efforts it lists reach the row. A member's own are kept.
#[test]
fn a_listing_that_puts_back_a_models_id_puts_back_its_efforts() {
    type SignIn = fn(&mut World);
    let cases: [(&str, SignIn, &str, &str, &[&str]); 2] = [
        ("Codex", codex_sign_in, "gpt-6-sol", "gpt-6.3-astra", &["low", "medium", "high", "xhigh"]),
        ("Claude", claude_sign_in, "claude-opus-4-5", "claude-opus-5-6", &["high"]),
    ];
    for (account, sign_in, model, id, listed) in cases {
        let family = pill_proto::catalog::family_efforts(id);
        assert_ne!(family, listed);
        for own in [false, true] {
            let mut w = world();
            sign_in(&mut w);
            listed_by(&mut w, account, vec![found(model, listed)]);
            assert_eq!(model_row(&w, model).efforts, listed);
            set_model(&mut w, account, model, Some(id), None);
            assert_eq!((catalog_id(&w, account, model).as_str(), model_row(&w, model).efforts), (id, family.clone()));
            if own {
                own_efforts(&mut w, model, &["medium"]);
            }
            listed_by(&mut w, account, vec![found(model, listed)]);
            assert_eq!(catalog_id(&w, account, model), model, "the provider's own id again");
            assert_eq!(model_row(&w, model).efforts, if own { &["medium"] } else { listed }, "{model}, a member's own: {own}");
        }
    }
}

/// A listed model given another id while it is off, or as it is turned off,
/// lets go of what was listed for the old one: turned on again, the next
/// listing reaches its row. A member's own efforts are kept.
#[test]
fn a_model_given_another_id_while_off_lets_go_of_the_old_ones_efforts() {
    for id in ["claude-opus-5-6", "another-model"] {
        for off_first in [true, false] {
            for own in [false, true] {
                let mut w = World::new();
                api_provider(&mut w, "Zen", "claude-sonnet-5-6");
                listed_by(&mut w, "Zen", vec![found("claude-sonnet-5-6", &[]), found("alias", &["low"])]);
                turn_on(&mut w, "Zen", "alias", "");
                assert_eq!(model_row(&w, "alias").efforts, ["low"]);
                if own {
                    own_efforts(&mut w, "alias", &["medium"]);
                }
                if off_first {
                    set_model(&mut w, "Zen", "alias", None, Some(false));
                    set_model(&mut w, "Zen", "alias", Some(id), None);
                } else {
                    set_model(&mut w, "Zen", "alias", Some(id), Some(false));
                }
                let row = model_row(&w, "alias");
                assert!(row.accounts.is_empty());
                assert_eq!(row.efforts, if own { vec!["medium".to_owned()] } else { Vec::new() }, "nothing keeps it: cleared; {id}, off first: {off_first}");

                set_model(&mut w, "Zen", "alias", None, Some(true));
                assert_eq!(model_row(&w, "alias").efforts, if own { vec!["medium".to_owned()] } else { pill_proto::catalog::family_efforts(id) }, "on: its id's family's; {id}, off first: {off_first}");
                listed_by(&mut w, "Zen", vec![found("claude-sonnet-5-6", &[]), found("alias", &["low", "max"])]);
                let expected: &[&str] = if own { &["medium"] } else { &["low", "max"] };
                assert_eq!(model_row(&w, "alias").efforts, expected, "{id}, off first: {off_first}, a member's own: {own}");
            }
        }
    }
}

/// A model given another id where it is off changes nothing on the row
/// while another account serves it: what the row says is that one's.
#[test]
fn a_model_given_another_id_while_off_leaves_the_row_another_account_serves() {
    let mut w = World::new();
    claude_sign_in(&mut w);
    listed_by(&mut w, "Claude", vec![found(SHARED, &["low"])]);
    api_provider(&mut w, "Zen", "claude-sonnet-5-6");
    listed_by(&mut w, "Zen", vec![found("claude-sonnet-5-6", &[]), found(SHARED, &["low"])]);
    let applied = set_model(&mut w, "Zen", SHARED, Some("claude-opus-5-6"), None);
    assert_eq!(catalog_id(&w, "Zen", SHARED), "claude-opus-5-6");
    let row = model_row(&w, SHARED);
    assert_eq!((row.accounts, row.efforts), (vec!["Claude".to_owned()], vec!["low".to_owned()]));
    assert_eq!(efforts_events(&applied, SHARED), 0);
}

/// The same while another account serves the model: the levels this one
/// listed give way to what that one says (its family's, or none), and once
/// this one serves it again its next listing reaches the row. A member's
/// own efforts are kept.
#[test]
fn a_model_given_another_id_while_off_lets_go_of_its_efforts_beside_another_account() {
    let family = pill_proto::catalog::family_efforts(SHARED);
    for (claudes, said) in [(found(SHARED, &[]), family), (no_efforts(SHARED), Vec::new())] {
        for off_first in [true, false] {
            for own in [false, true] {
                let zens = |efforts: &[&str]| vec![found("claude-sonnet-5-6", &[]), found(SHARED, efforts)];
                let mut w = World::new();
                claude_sign_in(&mut w);
                listed_by(&mut w, "Claude", vec![claudes.clone()]);
                api_provider(&mut w, "Zen", "claude-sonnet-5-6");
                listed_by(&mut w, "Zen", zens(&["low"]));
                turn_on(&mut w, "Zen", SHARED, "");
                listed_by(&mut w, "Zen", zens(&["low"]));
                assert_eq!(model_row(&w, SHARED).efforts, ["low"], "Zen's levels, over Claude's word");
                if own {
                    own_efforts(&mut w, SHARED, &["medium"]);
                }
                if off_first {
                    set_model(&mut w, "Zen", SHARED, None, Some(false));
                    set_model(&mut w, "Zen", SHARED, Some("claude-opus-5-6"), None);
                } else {
                    set_model(&mut w, "Zen", SHARED, Some("claude-opus-5-6"), Some(false));
                }
                let row = model_row(&w, SHARED);
                assert_eq!(row.accounts, ["Claude"]);
                assert_eq!(row.efforts, if own { vec!["medium".to_owned()] } else { said.clone() }, "off first: {off_first}");

                set_model(&mut w, "Zen", SHARED, None, Some(true));
                listed_by(&mut w, "Zen", zens(&["low", "max"]));
                let expected: &[&str] = if own { &["medium"] } else { &["low", "max"] };
                assert_eq!(model_row(&w, SHARED).efforts, expected, "off first: {off_first}, a member's own: {own}");
            }
        }
    }
}

fn with_speeds(name: &str, speeds: &[&str]) -> FoundModel {
    FoundModel { speeds: speeds.iter().map(|s| (*s).to_owned()).collect(), ..found(name, &[]) }
}

/// A model's speeds follow its provider as its efforts do: given another id
/// by a member it has that id's family's, and its provider listing it again
/// puts back its own.
#[test]
fn a_listing_that_puts_back_a_models_id_puts_back_its_speeds() {
    let mut w = World::new();
    claude_sign_in(&mut w);
    listed_by(&mut w, "Claude", vec![with_speeds(SHARED, &["standard"])]);
    assert_eq!(model_row(&w, SHARED).speeds, ["standard"]);
    set_model(&mut w, "Claude", SHARED, Some("claude-opus-5-5"), None);
    assert_eq!(model_row(&w, SHARED).speeds, ["standard", "fast"], "its new id's family's");
    listed_by(&mut w, "Claude", vec![with_speeds(SHARED, &["standard"])]);
    assert_eq!(catalog_id(&w, "Claude", SHARED), SHARED, "the provider's own id again");
    assert_eq!(model_row(&w, SHARED).speeds, ["standard"]);
}

/// A model given another id while it is off lets go of the speeds this
/// account listed, where another account serves it: its next listing here
/// reaches the row.
#[test]
fn a_model_given_another_id_while_off_lets_go_of_its_speeds_beside_another_account() {
    let model = "gpt-6-sol";
    let zens = |speeds: &[&str]| vec![found("other", &[]), with_speeds(model, speeds)];
    for off_first in [true, false] {
        let mut w = world();
        codex_sign_in(&mut w);
        listed_by(&mut w, "Codex", vec![found(model, &[])]);
        api_provider(&mut w, "Zen", "other");
        listed_by(&mut w, "Zen", zens(&["standard", "fast"]));
        turn_on(&mut w, "Zen", model, "");
        listed_by(&mut w, "Zen", zens(&["standard", "fast"]));
        assert_eq!(model_row(&w, model).speeds, ["standard", "fast"]);
        if off_first {
            set_model(&mut w, "Zen", model, None, Some(false));
            set_model(&mut w, "Zen", model, Some("gpt-6.3-astra"), None);
        } else {
            set_model(&mut w, "Zen", model, Some("gpt-6.3-astra"), Some(false));
        }
        let row = model_row(&w, model);
        assert_eq!((row.accounts, row.speeds), (vec!["Codex".to_owned()], Vec::new()), "Codex says none, off first: {off_first}");

        set_model(&mut w, "Zen", model, None, Some(true));
        listed_by(&mut w, "Zen", zens(&["standard"]));
        assert_eq!(model_row(&w, model).speeds, ["standard"], "off first: {off_first}");
    }
}

/// `model` as its provider lists it, throughout the tests below.
fn listed_as(model: &str) -> FoundModel {
    FoundModel { speeds: vec!["standard".to_owned()], ..found(model, &["high"]) }
}

fn offers(w: &World, model: &str) -> (Vec<String>, Vec<String>) {
    let row = model_row(w, model);
    (row.efforts, row.speeds)
}

fn as_listed() -> (Vec<String>, Vec<String>) {
    (vec!["high".to_owned()], vec!["standard".to_owned()])
}

/// A Claude sign-in serving `claude-opus-4-5`, and an API provider serving
/// `alias` beside another model: each with its account's name, its model,
/// and what the provider lists.
fn serving_one_listed_model() -> Vec<(World, &'static str, &'static str, Vec<FoundModel>)> {
    let mut claude = World::new();
    claude_sign_in(&mut claude);
    let mut zen = World::new();
    api_provider(&mut zen, "Zen", "claude-sonnet-5-6");
    let mut out = vec![
        (claude, "Claude", "claude-opus-4-5", vec![listed_as("claude-opus-4-5")]),
        (zen, "Zen", "alias", vec![found("claude-sonnet-5-6", &[]), listed_as("alias")]),
    ];
    for (w, account, model, list) in &mut out {
        listed_by(w, account, list.clone());
        set_model(w, account, model, None, Some(true));
        listed_by(w, account, list.clone());
        assert_eq!(offers(w, model), as_listed(), "{account}");
    }
    out
}

/// An id whose family has other efforts, and on Claude other speeds, than
/// [`listed_as`] says.
const WRONG_ID: &str = "claude-opus-5-5";

/// Turned on after a listing, `model` has the efforts and speeds listed for
/// it at once, never its family's `fast` where `standard` alone is listed.
fn turned_on_as_listed(w: &mut World, account: &str, model: &str, list: &[FoundModel]) {
    set_model(w, account, model, None, Some(true));
    assert_eq!(offers(w, model), as_listed(), "{account}: as it is turned on");
    listed_by(w, account, list.to_vec());
    assert_eq!(offers(w, model), as_listed(), "{account}: listed again");
}

/// A model given another id while it is off, or as it is turned off, and
/// listed again by its provider before it is turned on: the listing puts
/// its own id back, and the row has what the provider lists, not what the
/// other id's family has.
#[test]
fn a_listing_while_a_renamed_model_is_off_leaves_its_row_to_the_provider() {
    for off_first in [true, false] {
        for (mut w, account, model, list) in serving_one_listed_model() {
            if off_first {
                set_model(&mut w, account, model, None, Some(false));
                set_model(&mut w, account, model, Some(WRONG_ID), None);
            } else {
                set_model(&mut w, account, model, Some(WRONG_ID), Some(false));
            }
            assert_eq!(offers(&w, model), (Vec::new(), Vec::new()), "{account}: nothing keeps it, off first: {off_first}");
            listed_by(&mut w, account, list.clone());
            assert_eq!(catalog_id(&w, account, model), model);
            turned_on_as_listed(&mut w, account, model, &list);
        }
    }
}

/// A model given a wrong id and then its own again follows its provider's
/// next listing. A member's own efforts are kept through both.
#[test]
fn a_model_given_a_wrong_id_then_its_own_follows_its_provider() {
    for own in [false, true] {
        for (mut w, account, model, list) in serving_one_listed_model() {
            set_model(&mut w, account, model, Some(WRONG_ID), None);
            assert_eq!(model_row(&w, model).efforts, pill_proto::catalog::family_efforts(WRONG_ID), "{account}");
            if own {
                own_efforts(&mut w, model, &["medium"]);
            }
            set_model(&mut w, account, model, Some(model), None);
            listed_by(&mut w, account, list.clone());
            let (efforts, speeds) = as_listed();
            assert_eq!(offers(&w, model), (if own { vec!["medium".to_owned()] } else { efforts }, speeds), "{account}, a member's own: {own}");
        }
    }
}

/// As the app does it: a model given another id while on, then switched
/// off, listed, and switched on.
#[test]
fn a_renamed_model_switched_off_listed_and_on_follows_its_provider() {
    for (mut w, account, model, list) in serving_one_listed_model() {
        set_model(&mut w, account, model, Some(WRONG_ID), Some(true));
        set_model(&mut w, account, model, None, Some(false));
        listed_by(&mut w, account, list.clone());
        assert_eq!(catalog_id(&w, account, model), model);
        turned_on_as_listed(&mut w, account, model, &list);
    }
}

fn strings(of: &[&str]) -> Vec<String> {
    of.iter().map(|s| (*s).to_owned()).collect()
}

/// `account.update` naming every model `account` serves: `models`, each by
/// its own name there.
fn serves_only(w: &mut World, account: &str, models: &[&str]) -> Applied {
    let models: std::collections::BTreeMap<&str, &str> = models.iter().map(|m| (*m, "")).collect();
    w.ok(w.member(), Command::AccountUpdate(serde_json::from_value(serde_json::json!({ "account": account, "models": models })).unwrap()))
}

/// Codex's listed speeds are on a model's row as soon as it is switched on,
/// not at the next listing.
#[test]
fn a_codex_model_switched_on_has_its_listed_speeds_at_once() {
    let mut w = world();
    codex_sign_in(&mut w);
    let list = vec![with_speeds("gpt-6-sol", &["standard", "fast"]), found("gpt-6.1-terra", &[])];
    listed_by(&mut w, "Codex", list.clone());
    set_model(&mut w, "Codex", "gpt-6-sol", Some("gpt-6.3-astra"), Some(false));
    assert_eq!(offers(&w, "gpt-6-sol"), (Vec::new(), Vec::new()));
    listed_by(&mut w, "Codex", list);
    set_model(&mut w, "Codex", "gpt-6-sol", None, Some(true));
    assert_eq!(offers(&w, "gpt-6-sol"), (pill_proto::catalog::family_efforts("gpt-6-sol"), strings(&["standard", "fast"])));
}

/// Two accounts serve one model and neither lists its efforts: one of them
/// giving it another id leaves the row at what the other still offers,
/// whether that id's family has others, or is not known.
#[test]
fn another_id_at_one_silent_account_never_overrides_another() {
    let model = "claude-opus-5-5";
    let family = (pill_proto::catalog::family_efforts(model), strings(&["standard", "fast"]));
    for id in ["claude-opus-4-5", "mystery-model"] {
        for enabled in [None, Some(false)] {
            let mut w = World::new();
            claude_sign_in(&mut w);
            listed_by(&mut w, "Claude", vec![found(model, &[])]);
            api_provider(&mut w, "Zen", model);
            listed_by(&mut w, "Zen", vec![found(model, &[])]);
            assert_eq!(offers(&w, model), family);
            assert_ne!(pill_proto::catalog::family_efforts(id), family.0);
            let applied = set_model(&mut w, "Zen", model, Some(id), enabled);
            assert_eq!((offers(&w, model), efforts_events(&applied, model)), (family.clone(), 0), "{id}, {enabled:?}");
            for account in ["Claude", "Zen"] {
                let applied = listed_by(&mut w, account, vec![found(model, &[])]);
                assert_eq!((offers(&w, model), efforts_events(&applied, model)), (family.clone(), 0), "{id}, {enabled:?}, {account} listed");
            }
        }
    }
}

/// The account whose listed levels a shared row has stops serving the
/// model, whichever way: the row goes to what the other account says at
/// once, and follows its next listing. A member's own efforts are kept.
#[test]
fn an_account_that_stops_serving_a_model_takes_its_levels_with_it() {
    type Stops = fn(&mut World);
    let ways: [(&str, Stops); 5] = [
        ("the model turned off", |w| drop(set_model(w, "Claude", SHARED, None, Some(false)))),
        ("left out of the account's models", |w| drop(serves_only(w, "Claude", &["claude-sonnet-5-6"]))),
        ("no longer listed", |w| drop(listed_by(w, "Claude", vec![found("claude-sonnet-5-6", &[])]))),
        ("the account switched off", |w| drop(w.ok(w.member(), Command::AccountTurnOff(OnAccount { account: "Claude".into() })))),
        ("the account removed", |w| drop(w.ok(w.member(), Command::AccountRemove(OnAccount { account: "Claude".into() })))),
    ];
    for (way, stops) in ways {
        for own in [false, true] {
            let mut w = World::new();
            claude_sign_in(&mut w);
            listed_by(&mut w, "Claude", vec![found("claude-sonnet-5-6", &[]), FoundModel { speeds: strings(&["standard"]), ..found(SHARED, &["low"]) }]);
            api_provider(&mut w, "Zen", SHARED);
            listed_by(&mut w, "Zen", vec![found(SHARED, &[])]);
            assert_eq!(offers(&w, SHARED), (strings(&["low"]), strings(&["standard"])));
            if own {
                own_efforts(&mut w, SHARED, &["medium"]);
            }
            let kept = |otherwise: Vec<String>| if own { strings(&["medium"]) } else { otherwise };
            stops(&mut w);
            assert_eq!(offers(&w, SHARED), (kept(pill_proto::catalog::family_efforts(SHARED)), Vec::new()), "{way}, a member's own: {own}");
            for levels in [&["low", "max"][..], &["high"]] {
                listed_by(&mut w, "Zen", vec![found(SHARED, levels)]);
                assert_eq!(model_row(&w, SHARED).efforts, kept(strings(levels)), "{way}, a member's own: {own}");
            }
        }
    }
}

/// An account switched off and on again has its word back at once; while it
/// is off, what it listed counts for nothing beside an account that is on.
/// A model it alone serves is left as it was.
#[test]
fn an_account_switched_on_again_has_its_word_back() {
    let switch = |w: &mut World, on: bool| {
        let account = OnAccount { account: "Claude".into() };
        w.ok(w.member(), if on { Command::AccountTurnOn(account) } else { Command::AccountTurnOff(account) })
    };
    let mut w = World::new();
    claude_sign_in(&mut w);
    let alone = "claude-sonnet-5-6";
    listed_by(&mut w, "Claude", vec![found(alone, &["high"]), found(SHARED, &["low"])]);
    api_provider(&mut w, "Zen", SHARED);
    let off = switch(&mut w, false);
    assert_eq!((model_row(&w, alone).efforts, efforts_events(&off, alone)), (strings(&["high"]), 0));
    listed_by(&mut w, "Zen", vec![found(SHARED, &[])]);
    assert_eq!(model_row(&w, SHARED).efforts, pill_proto::catalog::family_efforts(SHARED), "Zen's alone");
    let on = switch(&mut w, true);
    assert_eq!(model_row(&w, SHARED).efforts, ["low"]);
    assert_eq!((model_row(&w, alone).efforts, efforts_events(&on, alone)), (strings(&["high"]), 0));
}

/// A model whose row was cleared (given another id while off), switched
/// back on by the account's list of models (`account.update`), has its
/// efforts and speeds at once, as with the switch.
#[test]
fn a_cleared_model_switched_on_by_the_accounts_list_has_its_efforts_at_once() {
    for (mut w, account, model, list) in serving_one_listed_model() {
        let beside = "claude-sonnet-5-6";
        let list = if account == "Claude" { [list, vec![found(beside, &[])]].concat() } else { list };
        listed_by(&mut w, account, list.clone());
        set_model(&mut w, account, model, Some(WRONG_ID), Some(false));
        listed_by(&mut w, account, list);
        assert_eq!(offers(&w, model), (Vec::new(), Vec::new()), "{account}");
        serves_only(&mut w, account, &[beside, model]);
        assert_eq!(model_row(&w, model).accounts, [account]);
        assert_eq!(offers(&w, model), as_listed(), "{account}");
    }
}

/// The levels Antigravity's grant broker says are the leased account's word
/// on a model: another account saying it takes none, or nothing, never
/// undoes them, so the row no longer flips at every update. Once the
/// broker is gone, the other's word is the row's.
#[test]
fn the_grant_brokers_levels_stand_over_anothers_none_or_silence() {
    let model = "gemini-4-neon";
    let family = pill_proto::catalog::family_efforts(model);
    let broker = |on: bool, levels: &[String]| {
        let models = if on { [(model.to_owned(), String::new())].into() } else { Default::default() };
        Command::HubAntigravityBroker(AntigravityBroker { on, models, efforts: [(model.to_owned(), levels.to_vec())].into() })
    };
    for levels in [family.clone(), strings(&["low", "high"])] {
        for (zens, after) in [(no_efforts(model), Vec::new()), (found(model, &[]), family.clone())] {
            let mut w = World::new();
            w.harness("antigravity");
            api_provider(&mut w, "Zen", model);
            listed_by(&mut w, "Zen", vec![zens.clone()]);
            w.hub(broker(true, &levels)).unwrap();
            assert_eq!(model_row(&w, model).efforts, levels);
            for _ in 0..2 {
                let applied = listed_by(&mut w, "Zen", vec![zens.clone()]);
                assert_eq!((model_row(&w, model).efforts, efforts_events(&applied, model)), (levels.clone(), 0));
                assert!(matches!(w.hub(broker(true, &levels)).unwrap().output, Output::Skipped { .. }), "as it was");
            }
            w.hub(broker(false, &[])).unwrap();
            assert_eq!(model_row(&w, model).efforts, after);
        }
    }
}

/// A harness's own row (Muse Code lists it from a machine) that an account
/// served too: off there and given another id, it lets go of the account's
/// levels, and takes the next word on it, the harness's list or the
/// account's as it is turned on again.
#[test]
fn a_harnesss_own_row_lets_go_of_an_accounts_levels() {
    let model = "muse-spark-1.3";
    let muse = |efforts: &[&str]| {
        let listed = pill_proto::wire::DiscoveredHarnessModel { id: model.into(), efforts: strings(efforts), ..Default::default() };
        Command::HubHarnessModelsDiscovered(HarnessModelsDiscovered { harness: "muse".into(), models: vec![listed], keep_unlisted: false, none_listed: false })
    };
    for harness_next in [true, false] {
        let mut w = World::new();
        w.harness("muse");
        w.hub(muse(&[])).unwrap();
        let zens = |efforts: &[&str]| vec![found("other", &[]), found(model, efforts)];
        api_provider(&mut w, "Zen", "other");
        listed_by(&mut w, "Zen", zens(&["low"]));
        turn_on(&mut w, "Zen", model, "");
        let row = model_row(&w, model);
        assert_eq!((row.from_harness.as_deref(), row.efforts), (Some("muse"), strings(&["low"])));
        set_model(&mut w, "Zen", model, Some("another-model"), Some(false));
        assert!(model_row(&w, model).efforts.is_empty());
        if harness_next {
            w.hub(muse(&["low", "high"])).unwrap();
            assert_eq!(model_row(&w, model).efforts, ["low", "high"], "as Muse Code lists it");
        } else {
            listed_by(&mut w, "Zen", zens(&["low", "max"]));
            set_model(&mut w, "Zen", model, None, Some(true));
            assert_eq!(model_row(&w, model).efforts, ["low", "max"], "as Zen lists it");
        }
    }
}

/// A model off at Codex that pill-router still carries, given another id
/// there: its row has pill-router's word on it, never nothing, and follows
/// Codex's listing again once it is back on there.
#[test]
fn a_model_pill_router_still_carries_has_its_word_after_an_id_change() {
    let model = "gpt-6.1-terra";
    for (routes, words) in [(strings(&["low", "high"]), strings(&["low", "high"])), (Vec::new(), pill_proto::catalog::family_efforts(model))] {
        let mut w = world();
        codex_sign_in(&mut w);
        let codexs = vec![found("gpt-6-sol", &[]), FoundModel { speeds: strings(&["standard", "fast"]), ..found(model, &["low", "persistent"]) }];
        listed_by(&mut w, "Codex", codexs.clone());
        w.ok(w.member(), Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: None }));
        w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: "opencode".into(), mode: AuthMode::PillRouter, provider: None }));
        w.hub(synced_with(vec![PillRouterModel { efforts: routes, speeds: strings(&["standard"]), ..routed(model, &[]) }])).unwrap();
        let codexs_word = (strings(&["low", "persistent"]), strings(&["standard", "fast"]));
        assert_eq!(offers(&w, model), codexs_word);

        set_model(&mut w, "Codex", model, None, Some(false));
        assert_eq!(offers(&w, model), codexs_word, "only turned off: as it was");
        set_model(&mut w, "Codex", model, Some("gpt-6.3-astra"), None);
        let row = model_row(&w, model);
        assert_eq!((row.state, row.accounts, row.from_pill_router), (ModelState::Up, Vec::new(), false));
        assert_eq!(offers(&w, model), (words, strings(&["standard"])));

        listed_by(&mut w, "Codex", codexs);
        set_model(&mut w, "Codex", model, None, Some(true));
        assert_eq!(offers(&w, model), codexs_word, "as soon as it is on there");
    }
}

fn switch(w: &mut World, account: &str, on: bool) -> Applied {
    let account = OnAccount { account: account.into() };
    w.ok(w.member(), if on { Command::AccountTurnOn(account) } else { Command::AccountTurnOff(account) })
}

fn remove(w: &mut World, account: &str) {
    w.ok(w.member(), Command::AccountRemove(OnAccount { account: account.into() }));
}

/// Claude and Zen, each listing [`SHARED`] at the levels given, beside a
/// model of its own; the shared one is on at Zen where `zen_on` says.
fn sharing(claudes: &[&str], zens: &[&str], zen_on: bool) -> World {
    let mut w = World::new();
    claude_sign_in(&mut w);
    claude_lists(&mut w, claudes);
    api_provider(&mut w, "Zen", "other");
    zen_lists(&mut w, zens);
    if zen_on {
        turn_on(&mut w, "Zen", SHARED, "");
    }
    w
}

fn claude_lists(w: &mut World, efforts: &[&str]) -> Applied {
    listed_by(w, "Claude", vec![found("claude-sonnet-5-6", &[]), found(SHARED, efforts)])
}

fn zen_lists(w: &mut World, efforts: &[&str]) -> Applied {
    listed_by(w, "Zen", vec![found("other", &[]), found(SHARED, efforts)])
}

/// The levels of an account that is off, or has the model off, are left on
/// the row by nobody: the account that comes to serve the model, or serves
/// it still, has the last word, before and after the other is removed.
#[test]
fn levels_left_by_an_account_with_no_say_give_way() {
    type Steps = fn() -> World;
    let cases: [(&str, Steps); 4] = [
        ("Claude off, then Zen added", || {
            let mut w = World::new();
            claude_sign_in(&mut w);
            claude_lists(&mut w, &["low"]);
            switch(&mut w, "Claude", false);
            api_provider(&mut w, "Zen", SHARED);
            w
        }),
        ("the model off at Claude, then on at Zen", || {
            let mut w = sharing(&["low"], &[], false);
            set_model(&mut w, "Claude", SHARED, None, Some(false));
            turn_on(&mut w, "Zen", SHARED, "");
            w
        }),
        ("Claude off, Zen off, Zen on", || {
            let mut w = sharing(&["low"], &[], true);
            switch(&mut w, "Claude", false);
            switch(&mut w, "Zen", false);
            switch(&mut w, "Zen", true);
            w
        }),
        ("Claude off, the model off and on at Zen", || {
            let mut w = sharing(&["low"], &[], true);
            switch(&mut w, "Claude", false);
            set_model(&mut w, "Zen", SHARED, None, Some(false));
            set_model(&mut w, "Zen", SHARED, None, Some(true));
            w
        }),
    ];
    for (case, steps) in cases {
        for removed in [false, true] {
            let mut w = steps();
            assert_eq!(model_row(&w, SHARED).efforts, pill_proto::catalog::family_efforts(SHARED), "{case}: Zen says nothing yet");
            if removed {
                remove(&mut w, "Claude");
            }
            zen_lists(&mut w, &["low", "max"]);
            assert_eq!(model_row(&w, SHARED).efforts, ["low", "max"], "{case}, Claude removed: {removed}");
        }
    }
}

/// An account that is switched off changes no row another account serves:
/// not as it is listed again, nor as the model is turned on there.
#[test]
fn an_account_switched_off_says_nothing_beside_one_that_is_on() {
    let mut w = sharing(&[], &["low"], true);
    zen_lists(&mut w, &["low"]);
    assert_eq!(model_row(&w, SHARED).efforts, ["low"]);
    switch(&mut w, "Zen", false);
    let applied = zen_lists(&mut w, &["low"]);
    assert_eq!((model_row(&w, SHARED).efforts, efforts_events(&applied, SHARED)), (pill_proto::catalog::family_efforts(SHARED), 0));
    claude_lists(&mut w, &["high"]);
    assert_eq!(model_row(&w, SHARED).efforts, ["high"]);

    // Turned on there, each way, where the other said it takes none.
    for by_list in [true, false] {
        let mut w = World::new();
        api_provider(&mut w, "Zen", SHARED);
        listed_by(&mut w, "Zen", vec![no_efforts(SHARED)]);
        claude_sign_in(&mut w);
        claude_lists(&mut w, &["low"]);
        set_model(&mut w, "Claude", SHARED, None, Some(false));
        assert!(model_row(&w, SHARED).efforts.is_empty());
        switch(&mut w, "Claude", false);
        if by_list {
            serves_only(&mut w, "Claude", &["claude-sonnet-5-6", SHARED]);
        } else {
            set_model(&mut w, "Claude", SHARED, None, Some(true));
        }
        let row = model_row(&w, SHARED);
        assert_eq!((row.accounts.len(), row.efforts), (2, Vec::new()), "by its list: {by_list}");
        // On again, its levels count.
        switch(&mut w, "Claude", true);
        assert_eq!(model_row(&w, SHARED).efforts, ["low"], "by its list: {by_list}");
    }
}

/// Antigravity's leased account switched off: the hub telling the record of
/// the broker again, at its next start, does not put its levels back over
/// those of the account that serves the model.
#[test]
fn the_grant_broker_says_nothing_while_its_account_is_off() {
    let model = "gemini-4-neon";
    let broker = Command::HubAntigravityBroker(AntigravityBroker { on: true, models: [(model.to_owned(), String::new())].into(), efforts: [(model.to_owned(), strings(&["low", "high"]))].into() });
    let mut w = World::new();
    w.harness("antigravity");
    api_provider(&mut w, "Zen", model);
    listed_by(&mut w, "Zen", vec![found(model, &[])]);
    w.hub(broker.clone()).unwrap();
    assert_eq!(model_row(&w, model).efforts, ["low", "high"]);
    let leased = w.store.all::<Account>().unwrap().into_iter().find(|a| a.leased).unwrap().name;
    switch(&mut w, &leased, false);
    let family = pill_proto::catalog::family_efforts(model);
    assert_eq!(model_row(&w, model).efforts, family);
    w.hub(broker.clone()).unwrap();
    assert_eq!(model_row(&w, model).efforts, family);
    listed_by(&mut w, "Zen", vec![found(model, &["low", "max"])]);
    assert_eq!(model_row(&w, model).efforts, ["low", "max"]);
    w.hub(broker).unwrap();
    assert_eq!(model_row(&w, model).efforts, ["low", "max"]);
}

const TERRA: &str = "gpt-6.1-terra";

fn router_says(w: &mut World, efforts: &[&str], speeds: &[&str]) {
    w.hub(synced_with(vec![PillRouterModel { speeds: strings(speeds), ..routed(TERRA, efforts) }, routed("another", &[])])).unwrap();
}

fn codex_lists_terra(w: &mut World) {
    listed_by(w, "Codex", vec![found("gpt-6-sol", &[]), FoundModel { speeds: strings(&["standard", "fast"]), ..found(TERRA, &["low", "persistent"]) }]);
}

/// Codex listing [`TERRA`], which pill-router routes too, at `low` and
/// `high`, with OpenCode on it.
fn codex_beside_pill_router() -> World {
    beside_pill_router(codex_lists_terra)
}

/// The same, Codex listing what `codex_lists` has it say.
fn beside_pill_router(codex_lists: impl FnOnce(&mut World)) -> World {
    let mut w = world();
    codex_sign_in(&mut w);
    codex_lists(&mut w);
    w.ok(w.member(), Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: None }));
    w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: "opencode".into(), mode: AuthMode::PillRouter, provider: None }));
    router_says(&mut w, &["low", "high"], &["standard"]);
    w
}

/// A row that has pill-router's word, no account serving the model, follows
/// it as it changes and lets go of it as pill-router stops carrying the
/// model, whichever way; back on at Codex, it has Codex's.
#[test]
fn a_row_with_pill_routers_word_follows_it_and_lets_go_of_it() {
    type Change = fn(&mut World);
    type Says = (&'static [&'static str], &'static [&'static str]);
    let none: Says = (&[], &[]);
    let changes: [(&str, Change, Says); 6] = [
        ("unchanged", |w| router_says(w, &["low", "high"], &["standard"]), (&["low", "high"], &["standard"])),
        ("says others", |w| router_says(w, &["low", "max"], &["standard", "fast"]), (&["low", "max"], &["standard", "fast"])),
        ("no longer routes it", |w| drop(w.hub(synced_with(vec![routed("another", &[])])).unwrap()), none),
        ("off there", |w| drop(w.ok(w.member(), Command::PillRouterSetModel(PillRouterSetModel { model: TERRA.into(), enabled: false }))), none),
        ("disconnected", |w| drop(w.ok(w.member(), Command::PillRouterDisconnect(PillRouterDisconnect {}))), none),
        ("no harness on it", |w| drop(w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: "opencode".into(), mode: AuthMode::Account, provider: None }))), none),
    ];
    for (change, does, (efforts, speeds)) in changes {
        for listed_first in [true, false] {
            let mut w = codex_beside_pill_router();
            set_model(&mut w, "Codex", TERRA, Some("gpt-6.3-astra"), Some(false));
            assert_eq!(offers(&w, TERRA), (strings(&["low", "high"]), strings(&["standard"])), "pill-router's word");
            does(&mut w);
            assert_eq!(offers(&w, TERRA), (strings(efforts), strings(speeds)), "{change}");
            if listed_first {
                codex_lists_terra(&mut w);
            }
            set_model(&mut w, "Codex", TERRA, None, Some(true));
            codex_lists_terra(&mut w);
            assert_eq!(offers(&w, TERRA), (strings(&["low", "persistent"]), strings(&["standard", "fast"])), "{change}, listed before it is on: {listed_first}");
        }
    }
}

/// Efforts a member set are theirs though pill-router names the same: no
/// listing changes them, whether the model is on at pill-router or off, nor
/// does pill-router naming others.
#[test]
fn a_members_efforts_that_match_pill_routers_are_kept_through_listings() {
    for (on, harness_on_it) in [(true, true), (true, false), (false, true)] {
        let mut w = codex_beside_pill_router();
        if !harness_on_it {
            w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: "opencode".into(), mode: AuthMode::Account, provider: None }));
        }
        if !on {
            w.ok(w.member(), Command::PillRouterSetModel(PillRouterSetModel { model: TERRA.into(), enabled: false }));
        }
        own_efforts(&mut w, TERRA, &["low", "high"]);
        for _ in 0..2 {
            codex_lists_terra(&mut w);
            assert_eq!(model_row(&w, TERRA).efforts, ["low", "high"], "on there: {on}, a harness on it: {harness_on_it}");
        }
        router_says(&mut w, &["low", "max"], &["standard"]);
        codex_lists_terra(&mut w);
        assert_eq!(model_row(&w, TERRA).efforts, ["low", "high"], "on there: {on}, a harness on it: {harness_on_it}");
    }
}

/// The accounts left say nothing of a model, one of them by an id of no
/// known family: the row has the known family's, whatever they are named.
#[test]
fn the_familys_efforts_do_not_hang_on_the_order_of_silent_accounts() {
    for unknown in ["Anthropic", "Z-Anthropic"] {
        let mut w = sharing(&["low"], &[], true);
        api_provider(&mut w, unknown, "other");
        turn_on(&mut w, unknown, SHARED, "mystery-model");
        assert_eq!(model_row(&w, SHARED).efforts, ["low"]);
        remove(&mut w, "Claude");
        assert_eq!(model_row(&w, SHARED).efforts, pill_proto::catalog::family_efforts(SHARED), "{unknown}");
    }
}

fn accounts_named(w: &mut World, model: &str, accounts: &[&str], efforts: Option<&[&str]>) {
    let update = serde_json::json!({ "model": model, "accounts": accounts, "efforts": efforts });
    w.ok(w.member(), Command::ModelUpdate(serde_json::from_value(update).unwrap()));
}

/// `model.update` naming a model's accounts: one taken away takes its
/// levels with it, and its catalog has the model off; one given is on in
/// its catalog, by its id there, and has its say; efforts named in the same
/// command are the member's.
#[test]
fn accounts_named_by_a_model_update_count_as_turned_on_and_off_there() {
    let enabled = |w: &World, account: &str| w.store.find::<Account>(account).unwrap().unwrap().catalog.models[SHARED].enabled;
    let mut w = sharing(&["low"], &["high"], false);
    accounts_named(&mut w, SHARED, &["Zen"], None);
    assert_eq!((enabled(&w, "Claude"), enabled(&w, "Zen")), (false, true));
    assert_eq!(model_row(&w, SHARED).efforts, ["high"], "Claude's gone, Zen's in their place");
    zen_lists(&mut w, &["low", "max"]);
    assert_eq!(model_row(&w, SHARED).efforts, ["low", "max"]);
    claude_lists(&mut w, &["low"]);
    assert_eq!(model_row(&w, SHARED).accounts, ["Zen"], "a listing never turns it on again");
    accounts_named(&mut w, SHARED, &["Zen", "Claude"], None);
    set_model(&mut w, "Zen", SHARED, None, Some(false));
    assert_eq!((model_row(&w, SHARED).accounts, model_row(&w, SHARED).efforts), (strings(&["Claude"]), strings(&["low"])));

    // One its catalog did not have: by hand, and let go of as any other.
    let mut w = sharing(&["low"], &[], false);
    api_provider(&mut w, "Third", "other");
    accounts_named(&mut w, SHARED, &["Claude", "Third"], None);
    assert!(enabled(&w, "Third"));
    set_model(&mut w, "Claude", SHARED, None, Some(false));
    assert_eq!(model_row(&w, SHARED).efforts, pill_proto::catalog::family_efforts(SHARED));

    // The member's own, though they are what the account taken away listed.
    let mut w = sharing(&["low"], &["high"], false);
    accounts_named(&mut w, SHARED, &["Zen"], Some(&["low"]));
    assert_eq!(model_row(&w, SHARED).efforts, ["low"]);
}

/// A model its one account lists with other levels while it is off there,
/// or while the account is: on again, and listed again, it has them.
#[test]
fn levels_that_change_while_a_model_is_off_are_there_when_it_is_on_again() {
    let list = |w: &mut World, efforts: &[&str], speeds: &[&str]| drop(listed_by(w, "Claude", vec![found("claude-sonnet-5-6", &[]), FoundModel { speeds: strings(speeds), ..found(SHARED, efforts) }]));
    for account_off in [false, true] {
        for own in [false, true] {
            let mut w = World::new();
            claude_sign_in(&mut w);
            list(&mut w, &["low"], &["standard"]);
            if own {
                own_efforts(&mut w, SHARED, &["medium"]);
            }
            let turn = |w: &mut World, on: bool| drop(if account_off { switch(w, "Claude", on) } else { set_model(w, "Claude", SHARED, None, Some(on)) });
            turn(&mut w, false);
            list(&mut w, &["low", "max"], &["standard", "fast"]);
            turn(&mut w, true);
            let expected = (if own { strings(&["medium"]) } else { strings(&["low", "max"]) }, strings(&["standard", "fast"]));
            assert_eq!(offers(&w, SHARED), expected, "account off: {account_off}");
            list(&mut w, &["low", "max"], &["standard", "fast"]);
            assert_eq!(offers(&w, SHARED), expected, "account off: {account_off}");
        }
    }
}

/// A harness's own row that is up is the harness's: a model an account has
/// off, and never served, changing there (its id, its levels, or gone)
/// leaves it alone, though it offered just the same.
#[test]
fn a_live_harness_row_is_not_touched_by_an_account_that_never_served_it() {
    let model = "muse-spark-1.3";
    let mut w = World::new();
    w.harness("muse");
    let listed = pill_proto::wire::DiscoveredHarnessModel { id: model.into(), efforts: strings(&["low", "high"]), ..Default::default() };
    w.hub(Command::HubHarnessModelsDiscovered(HarnessModelsDiscovered { harness: "muse".into(), models: vec![listed], keep_unlisted: false, none_listed: false })).unwrap();
    api_provider(&mut w, "Zen", "other");
    let same = vec![found("other", &[]), found(model, &["low", "high"])];
    listed_by(&mut w, "Zen", same.clone());
    let row = model_row(&w, model);
    assert_eq!((&row.state, row.efforts.clone()), (&ModelState::Up, strings(&["low", "high"])));
    set_model(&mut w, "Zen", model, Some("another-model"), None);
    assert_eq!(model_row(&w, model), row, "another id");
    listed_by(&mut w, "Zen", same);
    listed_by(&mut w, "Zen", vec![found("other", &[]), found(model, &["low"])]);
    assert_eq!(model_row(&w, model), row, "other levels");
    listed_by(&mut w, "Zen", vec![found("other", &[])]);
    assert_eq!(model_row(&w, model), row, "gone");
}

/// A model turned on for one harness alone has its efforts and speeds at
/// once, as one turned on for every harness; and why says whose they are.
#[test]
fn a_model_turned_on_for_one_harness_alone_has_its_efforts_at_once() {
    let mut w = world();
    codex_sign_in(&mut w);
    codex_lists_terra(&mut w);
    set_model(&mut w, "Codex", TERRA, Some("gpt-6.3-astra"), Some(false));
    codex_lists_terra(&mut w);
    assert_eq!(offers(&w, TERRA), (Vec::new(), Vec::new()));
    let on = serde_json::json!({ "harness": "codex", "source": "account", "model": TERRA, "enabled": true });
    w.ok(w.member(), Command::HarnessSetModel(serde_json::from_value(on).unwrap()));
    assert_eq!(model_row(&w, TERRA).accounts, ["Codex"]);
    assert_eq!(offers(&w, TERRA), (strings(&["low", "persistent"]), strings(&["standard", "fast"])));

    // Only its speeds taken, a member's own efforts kept: said as listed.
    let mut w = world();
    codex_sign_in(&mut w);
    codex_lists_terra(&mut w);
    own_efforts(&mut w, TERRA, &["medium"]);
    set_model(&mut w, "Codex", TERRA, Some("gpt-6.3-astra"), Some(false));
    codex_lists_terra(&mut w);
    let applied = set_model(&mut w, "Codex", TERRA, None, Some(true));
    let said = events_of(&applied.events, EventKind::ModelUpdated).into_iter().find(|e| e.detail.get("speeds").is_some()).expect("said").detail.clone();
    assert_eq!((said["why"].as_str(), said.get("efforts")), (Some("as Codex lists it"), None));
}

/// Codex stops listing a model that pill-router carries, and lists it again:
/// the row has pill-router's word meanwhile, then Codex's.
#[test]
fn a_model_its_account_no_longer_lists_has_its_levels_as_it_is_listed_again() {
    let mut w = codex_beside_pill_router();
    listed_by(&mut w, "Codex", vec![found("gpt-6-sol", &[])]);
    assert_eq!(offers(&w, TERRA), (strings(&["low", "high"]), strings(&["standard"])));
    codex_lists_terra(&mut w);
    assert_eq!(offers(&w, TERRA), (strings(&["low", "persistent"]), strings(&["standard", "fast"])));
}

/// Codex and pill-router, which carries [`TERRA`] to OpenCode, each saying
/// the efforts and speeds given of it; the model is off at Codex.
fn off_at_codex_beside_pill_router(codexs: (&[&str], &[&str]), routers: (&[&str], &[&str])) -> World {
    let mut w = beside_pill_router(|w| codex_says(w, codexs));
    router_says(&mut w, routers.0, routers.1);
    set_model(&mut w, "Codex", TERRA, None, Some(false));
    let row = model_row(&w, TERRA);
    assert_eq!((row.accounts, row.from_pill_router, row.state), (Vec::new(), false, ModelState::Up), "pill-router carries it");
    w
}

fn codex_says(w: &mut World, (efforts, speeds): (&[&str], &[&str])) {
    listed_by(w, "Codex", vec![found("gpt-6-sol", &[]), FoundModel { speeds: strings(speeds), ..found(TERRA, efforts) }]);
}

/// pill-router goes away and comes back, whichever way: a model only it
/// serves has its efforts and speeds after, named or its family's. Where the
/// account that has it off offers the same, they are there meanwhile too;
/// where none does, they go and come back.
#[test]
fn a_model_pill_router_carries_has_its_efforts_after_pill_router_comes_back() {
    type Step = fn(&mut World);
    let enabled = |w: &mut World, on: bool| drop(w.ok(w.member(), Command::PillRouterUpdate(serde_json::from_value(serde_json::json!({ "enabled": on })).unwrap())));
    let there = |w: &mut World, on: bool| drop(w.ok(w.member(), Command::PillRouterSetModel(PillRouterSetModel { model: TERRA.into(), enabled: on })));
    let opencode_on = |w: &mut World, mode: AuthMode| drop(w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: "opencode".into(), mode, provider: None })));
    let gone: Step = |w| drop(w.hub(synced_with(vec![routed("another", &[])])).unwrap());
    let levels: [&[&str]; 2] = [&["low", "high"], &[]];
    for named in levels {
        let speeds: &[&str] = if named.is_empty() { &[] } else { &["standard", "fast"] };
        let efforts = if named.is_empty() { pill_proto::catalog::family_efforts(TERRA) } else { strings(named) };
        let whole = (efforts, strings(speeds));
        for way in 0..4 {
            for codex_the_same in [true, false] {
                let mut w = off_at_codex_beside_pill_router((named, speeds), (named, speeds));
                if !codex_the_same {
                    set_model(&mut w, "Codex", TERRA, Some("mystery-model"), None);
                }
                assert_eq!(offers(&w, TERRA), whole);
                match way {
                    0 => enabled(&mut w, false),
                    1 => there(&mut w, false),
                    2 => gone(&mut w),
                    _ => opencode_on(&mut w, AuthMode::Account),
                }
                let meanwhile = if codex_the_same { whole.clone() } else { (Vec::new(), Vec::new()) };
                assert_eq!(offers(&w, TERRA), meanwhile, "{named:?}, way {way}, away, Codex offers the same: {codex_the_same}");
                match way {
                    0 => enabled(&mut w, true),
                    1 => there(&mut w, true),
                    2 => router_says(&mut w, named, speeds),
                    _ => opencode_on(&mut w, AuthMode::PillRouter),
                }
                assert_eq!(offers(&w, TERRA), whole, "{named:?}, way {way}, back, Codex offers the same: {codex_the_same}");
                // And it follows pill-router from there.
                router_says(&mut w, &["low", "max"], &["standard"]);
                assert_eq!(offers(&w, TERRA), (strings(&["low", "max"]), strings(&["standard"])), "{named:?}, way {way}, Codex offers the same: {codex_the_same}");
            }
        }
    }
}

/// pill-router's word on a model it carries stands over what an account
/// that has it off lists for it later, and over what another lists it at,
/// off too, once the account that had it on gives it another id.
#[test]
fn pill_routers_word_stands_over_what_accounts_with_the_model_off_list() {
    let word: (&[&str], &[&str]) = (&["low", "high"], &["standard"]);
    let mut w = off_at_codex_beside_pill_router(word, word);
    for later in [(&["low", "high", "max"][..], &["standard", "fast"][..]), (&["low"], &[])] {
        codex_says(&mut w, later);
        assert_eq!(offers(&w, TERRA), (strings(word.0), strings(word.1)), "Codex lists {later:?}");
    }
    router_says(&mut w, &["low", "max"], &["standard", "fast"]);
    assert_eq!(offers(&w, TERRA), (strings(&["low", "max"]), strings(&["standard", "fast"])), "it follows pill-router still");

    let mut w = off_at_codex_beside_pill_router((&[], &["standard", "fast"]), word);
    api_provider(&mut w, "Zen", "other");
    listed_by(&mut w, "Zen", vec![found("other", &[]), with_speeds(TERRA, &["standard", "fast"])]);
    assert_eq!(offers(&w, TERRA), (pill_proto::catalog::family_efforts(TERRA), strings(&["standard", "fast"])), "only turned off: as it was");
    set_model(&mut w, "Codex", TERRA, Some("gpt-6.3-astra"), None);
    assert_eq!(offers(&w, TERRA), (strings(word.0), strings(word.1)));
}

/// A provider that serves as many models as one may is given no other by
/// `model.update`, though its catalog has it, off: its next listing is
/// taken.
#[test]
fn a_model_update_never_turns_on_more_than_a_provider_may_serve() {
    let most = pill_proto::api::API_MODELS_MOST;
    let mut w = World::new();
    api_provider(&mut w, "Zen", "model-0");
    let list: Vec<FoundModel> = (0..=most).map(|n| found(&format!("model-{n}"), &[])).collect();
    listed_by(&mut w, "Zen", list.clone());
    let names: Vec<String> = (0..most).map(|n| format!("model-{n}")).collect();
    serves_only(&mut w, "Zen", &names.iter().map(String::as_str).collect::<Vec<_>>());
    let on = |w: &World| w.store.find::<Account>("Zen").unwrap().unwrap().catalog.enabled().len();
    assert_eq!(on(&w), most);
    let last = format!("model-{most}");
    model_with(&mut w, &last, &[]);
    accounts_named(&mut w, &last, &["Zen"], None);
    assert_eq!(on(&w), most, "its catalog has it off still");
    listed_by(&mut w, "Zen", list.clone());
    assert_eq!(on(&w), most);
    // One of them off: there is room.
    set_model(&mut w, "Zen", "model-0", None, Some(false));
    accounts_named(&mut w, &last, &[], None);
    accounts_named(&mut w, &last, &["Zen"], None);
    assert!(w.store.find::<Account>("Zen").unwrap().unwrap().catalog.models[&last].enabled);
    listed_by(&mut w, "Zen", list);
    assert_eq!(model_row(&w, &last).accounts, ["Zen"]);
}

use ModelLevelsBy::{Family, Harness as ByHarness, Member as ByMember, PillRouter as ByPillRouter};
const BY_ACCOUNT: ModelLevelsBy = ModelLevelsBy::Account;

fn sources(w: &World, model: &str) -> (Option<ModelLevelsBy>, Option<ModelLevelsBy>) {
    let row = model_row(w, model);
    (row.efforts_by, row.speeds_by)
}

fn router_connects(w: &mut World) {
    w.ok(w.member(), Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: None }));
}

fn router_goes(w: &mut World) {
    w.ok(w.member(), Command::PillRouterDisconnect(PillRouterDisconnect {}));
}

fn router_drops_it(w: &mut World) {
    w.hub(synced_with(vec![routed("another", &[])])).unwrap();
}

fn opencode_on(w: &mut World, mode: AuthMode) {
    w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: "opencode".into(), mode, provider: None }));
}

/// Muse Code listing `model` from a node's machine.
fn muse_lists(w: &mut World, model: &str, efforts: &[&str]) {
    let listed = pill_proto::wire::DiscoveredHarnessModel { id: model.into(), efforts: strings(efforts), speeds: strings(&["standard"]), ..Default::default() };
    w.hub(Command::HubHarnessModelsDiscovered(HarnessModelsDiscovered { harness: "muse".into(), models: vec![listed], keep_unlisted: false, none_listed: false })).unwrap();
}

const CODEXS: (&[&str], &[&str]) = (&["low", "persistent"], &["standard", "fast"]);
const ROUTERS: (&[&str], &[&str]) = (&["low", "high"], &["standard"]);

fn whole((efforts, speeds): (&[&str], &[&str])) -> (Vec<String>, Vec<String>) {
    (strings(efforts), strings(speeds))
}

/// A row says whose word its efforts and its speeds are, and a row from
/// before that was kept is read, and written again, as it was.
#[test]
fn a_row_says_whose_word_its_levels_are() {
    let mut w = codex_beside_pill_router();
    w.harness("muse");
    muse_lists(&mut w, "muse-spark-1.3", &["low", "high"]);
    model_with(&mut w, "mine", &["low"]);
    model_with(&mut w, "bare", &[]);
    router_says(&mut w, ROUTERS.0, ROUTERS.1);
    assert_eq!(sources(&w, TERRA), (Some(BY_ACCOUNT), Some(BY_ACCOUNT)), "listed by Codex");
    assert_eq!(sources(&w, "gpt-6-sol"), (Some(Family), None), "Codex names none, and no speeds are known");
    assert_eq!(sources(&w, "muse-spark-1.3"), (Some(ByHarness), Some(ByHarness)));
    assert_eq!((sources(&w, "mine"), sources(&w, "bare")), ((Some(ByMember), None), (Some(ByMember), None)));
    assert_eq!(sources(&w, "another"), (None, None), "no family is known for it: nothing is said");
    remove(&mut w, "Codex");
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), (whole(ROUTERS), (Some(ByPillRouter), Some(ByPillRouter))));

    let written = serde_json::to_value(model_row(&w, TERRA)).unwrap();
    assert_eq!((written["efforts_by"].as_str(), written["speeds_by"].as_str()), (Some("pill_router"), Some("pill_router")));
    let mut before = written.clone();
    before.as_object_mut().unwrap().retain(|key, _| key != "efforts_by" && key != "speeds_by");
    let read: Model = serde_json::from_value(before.clone()).unwrap();
    assert_eq!((read.efforts_by, read.speeds_by), (None, None));
    assert_eq!(serde_json::to_value(&read).unwrap(), before, "nothing is written for none");
}

/// Efforts a member named are never changed by an account, pill-router, a
/// harness's list or the grant broker, though they are just what that one
/// offers, whatever comes and goes.
#[test]
fn a_members_efforts_are_kept_whatever_offers_the_same() {
    let later: (&[&str], &[&str]) = (&["low", "max"], &["standard", "fast"]);
    for own in [CODEXS.0, ROUTERS.0, &["high"], later.0] {
        let mut w = beside_pill_router(|w| codex_says(w, CODEXS));
        api_provider(&mut w, "Zen", "other");
        let zen = |w: &mut World, efforts: &[&str]| drop(listed_by(w, "Zen", vec![found("other", &[]), found(TERRA, efforts)]));
        zen(&mut w, &["high"]);
        own_efforts(&mut w, TERRA, own);
        let kept = |w: &World, when: &str| {
            let row = model_row(w, TERRA);
            assert_eq!((row.efforts, row.efforts_by), (strings(own), Some(ByMember)), "{own:?}, {when}");
        };
        type Step<'a> = (&'a str, &'a dyn Fn(&mut World));
        let steps: [Step; 22] = [
            ("Codex lists it again", &|w| codex_says(w, CODEXS)),
            ("Codex lists others", &|w| codex_says(w, later)),
            ("said to take none", &|w| drop(listed_by(w, "Codex", vec![no_efforts(TERRA)]))),
            ("Codex off", &|w| drop(switch(w, "Codex", false))),
            ("Codex on", &|w| drop(switch(w, "Codex", true))),
            ("on at Zen", &|w| turn_on(w, "Zen", TERRA, "")),
            ("off at Codex", &|w| drop(set_model(w, "Codex", TERRA, None, Some(false)))),
            ("Zen lists others", &|w| zen(w, &["medium"])),
            ("off at Zen", &|w| drop(set_model(w, "Zen", TERRA, None, Some(false)))),
            ("pill-router says others", &|w| router_says(w, later.0, later.1)),
            ("another id at Codex", &|w| drop(set_model(w, "Codex", TERRA, Some("gpt-6.3-astra"), None))),
            ("Codex no longer lists it", &|w| drop(listed_by(w, "Codex", vec![found("gpt-6-sol", &[])]))),
            ("pill-router drops it", &router_drops_it),
            ("pill-router has it again", &|w| router_says(w, ROUTERS.0, ROUTERS.1)),
            ("no harness on pill-router", &|w| opencode_on(w, AuthMode::Account)),
            ("a harness on it again", &|w| opencode_on(w, AuthMode::PillRouter)),
            ("Codex removed", &|w| remove(w, "Codex")),
            ("pill-router disconnected", &router_goes),
            ("pill-router back", &|w| {
                router_connects(w);
                opencode_on(w, AuthMode::PillRouter);
                router_says(w, later.0, later.1);
            }),
            ("Codex back", &|w| {
                codex_sign_in(w);
                codex_says(w, CODEXS);
            }),
            ("Muse Code lists it", &|w| {
                w.harness("muse");
                muse_lists(w, TERRA, &["medium", "max"]);
            }),
            ("the grant broker serves it", &|w| {
                let broker = AntigravityBroker { on: true, models: [(TERRA.to_owned(), String::new())].into(), efforts: [(TERRA.to_owned(), strings(&["low", "medium"]))].into() };
                w.hub(Command::HubAntigravityBroker(broker)).unwrap();
            }),
        ];
        for (when, does) in steps {
            does(&mut w);
            kept(&w, when);
        }
    }
}

/// Efforts a member named on a model the leased account alone brought are
/// theirs still once pill-router takes that account's place: the model is
/// carried there, never made pill-router's own.
#[test]
fn a_members_efforts_outlive_the_leased_account() {
    let model = "gemini-4-neon";
    let mut w = World::new();
    w.harness("antigravity");
    w.hub(Command::HubAntigravityBroker(AntigravityBroker { on: true, models: [(model.to_owned(), String::new())].into(), efforts: [(model.to_owned(), strings(&["low", "high"]))].into() })).unwrap();
    assert_eq!(sources(&w, model).0, Some(BY_ACCOUNT));
    own_efforts(&mut w, model, &["high"]);
    router_connects(&mut w);
    w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: "antigravity".into(), mode: AuthMode::PillRouter, provider: None }));
    let grant = PillRouterModel { wires: vec![PillRouterWire::AntigravityGrant], ..routed(model, &["low", "medium", "high"]) };
    w.hub(Command::HubPillRouterSynced(HubPillRouterSynced { url: None, has_key: None, status: PillRouterStatus { ok: true, antigravity_broker: true, ..Default::default() }, models: vec![grant] })).unwrap();
    let row = model_row(&w, model);
    assert_eq!((row.accounts, row.from_pill_router, row.state), (Vec::new(), false, ModelState::Up));
    assert_eq!((row.efforts, row.efforts_by), (strings(&["high"]), Some(ByMember)));
}

/// `model.update` naming no efforts at all leaves the row the member's with
/// none: the account that serves it fills them in at its next listing, never
/// pill-router.
#[test]
fn a_member_who_clears_the_efforts_has_the_accounts_again() {
    let mut w = codex_beside_pill_router();
    own_efforts(&mut w, TERRA, &["medium"]);
    own_efforts(&mut w, TERRA, &[]);
    router_says(&mut w, &["low", "max"], &["standard"]);
    assert_eq!((model_row(&w, TERRA).efforts, sources(&w, TERRA).0), (Vec::new(), Some(ByMember)));
    codex_lists_terra(&mut w);
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA).0), (whole(CODEXS), Some(BY_ACCOUNT)));
}

/// pill-router made the row, and an account that lists other levels comes to
/// serve the model, by signing in or by `model.update`: the row has the
/// account's, follows it from then on and never pill-router; once the
/// account has it no more it is pill-router's again.
#[test]
fn a_row_pill_router_made_has_the_levels_of_the_account_that_serves_it() {
    for by_update in [false, true] {
        let mut w = world();
        router_connects(&mut w);
        opencode_on(&mut w, AuthMode::PillRouter);
        router_says(&mut w, ROUTERS.0, ROUTERS.1);
        let row = model_row(&w, TERRA);
        assert_eq!((row.from_pill_router, offers(&w, TERRA), sources(&w, TERRA)), (true, whole(ROUTERS), (Some(ByPillRouter), Some(ByPillRouter))));
        let lists = |w: &mut World, says: (&[&str], &[&str])| {
            let models = vec![found("other", &[]), FoundModel { speeds: strings(says.1), ..found(TERRA, says.0) }];
            listed_by(w, if by_update { "Zen" } else { "Codex" }, models);
        };
        if by_update {
            api_provider(&mut w, "Zen", "other");
            lists(&mut w, CODEXS);
            assert_eq!(offers(&w, TERRA), whole(ROUTERS), "only listed there, off");
            accounts_named(&mut w, TERRA, &["Zen"], None);
        } else {
            codex_sign_in(&mut w);
            lists(&mut w, CODEXS);
        }
        assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), (whole(CODEXS), (Some(BY_ACCOUNT), Some(BY_ACCOUNT))), "by an update: {by_update}");
        router_says(&mut w, &["low", "max"], &["standard"]);
        assert_eq!(offers(&w, TERRA), whole(CODEXS), "by an update: {by_update}");
        lists(&mut w, (&["low", "medium"], &["standard", "ultrafast"]));
        assert_eq!(offers(&w, TERRA), whole((&["low", "medium"], &["standard", "ultrafast"])), "by an update: {by_update}");
        remove(&mut w, if by_update { "Zen" } else { "Codex" });
        assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), (whole((&["low", "max"], &["standard"])), (Some(ByPillRouter), Some(ByPillRouter))), "by an update: {by_update}");
    }
}

/// No account serves the model, pill-router changes or goes, and an account
/// serves it again, the one before or another: the row has that one's.
#[test]
fn a_model_every_account_lost_has_the_levels_of_the_next_to_serve_it() {
    type Step = fn(&mut World);
    let lost: [Step; 3] = [
        |w| drop(listed_by(w, "Codex", vec![found("gpt-6-sol", &[])])),
        |w| drop(set_model(w, "Codex", TERRA, Some("gpt-6.3-astra"), Some(false))),
        |w| remove(w, "Codex"),
    ];
    let changes: [Step; 4] = [|w| router_says(w, &["low", "max"], &["standard"]), router_drops_it, router_goes, |w| opencode_on(w, AuthMode::Account)];
    for (l, lose) in lost.iter().enumerate() {
        for (c, change) in changes.iter().enumerate() {
            for zen in [false, true] {
                let mut w = codex_beside_pill_router();
                api_provider(&mut w, "Zen", "other");
                let zens: (&[&str], &[&str]) = (&["medium"], &["standard", "ultrafast"]);
                listed_by(&mut w, "Zen", vec![found("other", &[]), FoundModel { speeds: strings(zens.1), ..found(TERRA, zens.0) }]);
                lose(&mut w);
                change(&mut w);
                if zen {
                    turn_on(&mut w, "Zen", TERRA, "");
                } else {
                    if l == 2 {
                        codex_sign_in(&mut w);
                    }
                    codex_lists_terra(&mut w);
                    set_model(&mut w, "Codex", TERRA, None, Some(true));
                }
                assert_eq!(offers(&w, TERRA), whole(if zen { zens } else { CODEXS }), "lost {l}, change {c}, to Zen: {zen}");
            }
        }
    }
}

/// A harness's own row that is up is the harness's, though an account lists
/// the model, off, and pill-router routes it: it neither follows
/// pill-router's word, the same as the harness's or not, nor goes blank as
/// pill-router goes.
#[test]
fn a_live_harness_row_follows_neither_pill_router_nor_an_account_that_has_it_off() {
    let model = "muse-spark-1.3";
    let says = |w: &mut World, efforts: &[&str]| drop(w.hub(synced_with(vec![PillRouterModel { speeds: strings(&["standard"]), ..routed(model, efforts) }, routed("another", &[])])).unwrap());
    for on_router in [false, true] {
        for same in [false, true] {
            let mut w = World::new();
            w.harness("muse");
            w.harness("opencode");
            muse_lists(&mut w, model, &["low", "high"]);
            api_provider(&mut w, "Zen", "other");
            listed_by(&mut w, "Zen", vec![found("other", &[]), found(model, &["medium"])]);
            router_connects(&mut w);
            if on_router {
                opencode_on(&mut w, AuthMode::PillRouter);
            }
            says(&mut w, if same { &["low", "high"] } else { &["low"] });
            let row = model_row(&w, model);
            assert_eq!((row.efforts.clone(), row.speeds.clone(), row.efforts_by), (strings(&["low", "high"]), strings(&["standard"]), Some(ByHarness)));
            type Step<'a> = (&'a str, &'a dyn Fn(&mut World));
            let steps: [Step; 6] = [
                ("others", &|w| says(w, &["low", "max"])),
                ("the same again", &|w| says(w, &["low", "high"])),
                ("switched off", &|w| drop(w.ok(w.member(), Command::PillRouterUpdate(serde_json::from_value(serde_json::json!({ "enabled": false })).unwrap())))),
                ("switched on", &|w| drop(w.ok(w.member(), Command::PillRouterUpdate(serde_json::from_value(serde_json::json!({ "enabled": true })).unwrap())))),
                ("Zen lists others", &|w| drop(listed_by(w, "Zen", vec![found("other", &[]), found(model, &["low"])]))),
                ("disconnected", &router_goes),
            ];
            for (when, does) in steps {
                does(&mut w);
                assert_eq!(model_row(&w, model), row, "{when}, OpenCode on it: {on_router}, the same: {same}");
            }
            muse_lists(&mut w, model, &["low"]);
            assert_eq!(model_row(&w, model).efforts, ["low"], "Muse Code's next list");
        }
    }

    // One a member added with none, that Muse Code's list filled in.
    let mut w = World::new();
    w.harness("muse");
    model_with(&mut w, model, &[]);
    muse_lists(&mut w, model, &["low", "high"]);
    let row = model_row(&w, model);
    assert_eq!((row.from_harness.as_deref(), row.efforts_by, &row.state), (None, Some(ByHarness), &ModelState::Up));
    router_connects(&mut w);
    opencode_on(&mut w, AuthMode::PillRouter);
    says(&mut w, &["low", "max"]);
    router_goes(&mut w);
    assert_eq!(model_row(&w, model), row);
}

/// pill-router made the row and Codex serves the model: turned off at Codex
/// it is pill-router's own again at once, whatever Codex lists of it then.
#[test]
fn a_row_pill_router_made_is_its_own_again_once_no_account_serves_it() {
    let mut w = world();
    router_connects(&mut w);
    opencode_on(&mut w, AuthMode::PillRouter);
    router_says(&mut w, ROUTERS.0, ROUTERS.1);
    codex_sign_in(&mut w);
    codex_lists_terra(&mut w);
    assert_eq!(offers(&w, TERRA), whole(CODEXS));
    set_model(&mut w, "Codex", TERRA, None, Some(false));
    let routers = (whole(ROUTERS), (Some(ByPillRouter), Some(ByPillRouter)));
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), routers);
    codex_says(&mut w, (&["medium"], &["standard", "fast"]));
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), routers);
    // On again where Codex names nothing: its family's, and no speeds.
    codex_says(&mut w, (&[], &[]));
    set_model(&mut w, "Codex", TERRA, None, Some(true));
    assert_eq!(offers(&w, TERRA), (pill_proto::catalog::family_efforts(TERRA), Vec::new()));
}

/// A model of no known family.
const MYSTERY: &str = "mystery-model";

/// How an account stops serving `model`.
fn leaves(w: &mut World, account: &str, model: &str, way: usize) {
    match way {
        0 => remove(w, account),
        1 => drop(switch(w, account, false)),
        _ => drop(set_model(w, account, model, None, Some(false))),
    }
}

/// pill-router made the row of a model of no known family, and accounts that
/// name nothing of it serve it: its efforts stay pill-router's as one of them
/// leaves, whichever way, and through the other's listings.
#[test]
fn a_silent_account_that_leaves_never_blanks_pill_routers_efforts() {
    let looks = |w: &mut World, efforts: &[&str]| drop(w.hub(synced_with(vec![routed(MYSTERY, efforts), routed("another", &[])])).unwrap());
    for way in 0..3 {
        let mut w = world();
        router_connects(&mut w);
        opencode_on(&mut w, AuthMode::PillRouter);
        looks(&mut w, &["low", "high"]);
        let silent = || vec![found("other", &[]), found(MYSTERY, &[])];
        for account in ["Zen", "Lab"] {
            api_provider(&mut w, account, "other");
            listed_by(&mut w, account, silent());
            turn_on(&mut w, account, MYSTERY, "");
        }
        let kept = |w: &World, when: &str| {
            let row = model_row(w, MYSTERY);
            assert_eq!((row.from_pill_router, row.efforts, row.efforts_by), (true, strings(&["low", "high"]), Some(ByPillRouter)), "way {way}, {when}");
        };
        kept(&w, "both serve it");
        leaves(&mut w, "Zen", MYSTERY, way);
        kept(&w, "Zen left");
        listed_by(&mut w, "Lab", silent());
        looks(&mut w, &["low", "high"]);
        kept(&w, "listed and looked at again");
        // Both gone, it is pill-router's alone, and follows it. (Switched off
        // alone, Zen would serve it still.)
        if way == 1 {
            remove(&mut w, "Zen");
        }
        leaves(&mut w, "Lab", MYSTERY, 2);
        looks(&mut w, &["low", "max"]);
        assert_eq!(model_row(&w, MYSTERY).efforts, ["low", "max"], "way {way}");
    }
}

/// What Codex named and no longer does stays while it serves the model, as
/// another account that never named any leaves: its speeds, and its efforts
/// where no family is known. What the one that leaves still names goes.
#[test]
fn a_silent_account_that_leaves_never_blanks_what_another_named() {
    let codex = |w: &mut World, model: &str, efforts: &[&str], speeds: &[&str]| drop(listed_by(w, "Codex", vec![found("gpt-6-sol", &[]), FoundModel { speeds: strings(speeds), ..found(model, efforts) }]));
    for way in 0..3 {
        for model in [TERRA, MYSTERY] {
            let mut w = world();
            codex_sign_in(&mut w);
            codex(&mut w, model, &["low", "high"], &["standard", "fast"]);
            api_provider(&mut w, "Zen", "other");
            listed_by(&mut w, "Zen", vec![found("other", &[]), found(model, &[])]);
            turn_on(&mut w, "Zen", model, "");
            codex(&mut w, model, &[], &["standard", "fast"]);
            codex(&mut w, model, &[], &[]);
            let family = pill_proto::catalog::family_efforts(model);
            let has = (if family.is_empty() { strings(&["low", "high"]) } else { family }, strings(&["standard", "fast"]));
            assert_eq!(offers(&w, model), has, "{model}: neither names any now");
            leaves(&mut w, "Zen", model, way);
            assert_eq!(offers(&w, model), has, "{model}, way {way}: Zen left");
            codex(&mut w, model, &[], &[]);
            assert_eq!(offers(&w, model), has, "{model}, way {way}: listed again");
        }

        let mut w = world();
        codex_sign_in(&mut w);
        codex(&mut w, MYSTERY, &["low", "high"], &["standard", "fast"]);
        api_provider(&mut w, "Zen", "other");
        listed_by(&mut w, "Zen", vec![found("other", &[]), found(MYSTERY, &[])]);
        turn_on(&mut w, "Zen", MYSTERY, "");
        leaves(&mut w, "Codex", MYSTERY, way);
        assert_eq!(offers(&w, MYSTERY), (Vec::new(), Vec::new()), "way {way}: Codex took its own with it");
    }
}

/// An account that names nothing any more, switched off and on again: the
/// levels it named are there still.
#[test]
fn an_account_switched_on_again_keeps_what_it_once_named() {
    let mut w = world();
    codex_sign_in(&mut w);
    for (efforts, speeds) in [(&["low", "high"][..], &["standard", "fast"][..]), (&[], &[])] {
        listed_by(&mut w, "Codex", vec![FoundModel { speeds: strings(speeds), ..found(MYSTERY, efforts) }]);
    }
    let has = (strings(&["low", "high"]), strings(&["standard", "fast"]));
    assert_eq!(offers(&w, MYSTERY), has);
    for on in [false, true] {
        switch(&mut w, "Codex", on);
        assert_eq!(offers(&w, MYSTERY), has, "on: {on}");
    }
}

/// A harness on a machine whose list gave the row its speeds alone holds
/// those, never the efforts pill-router gave it: they follow pill-router, go
/// with it, and are then the harness's to fill in.
#[test]
fn speeds_from_a_harness_never_hold_pill_routers_efforts() {
    let machine = |w: &mut World| {
        let listed = pill_proto::wire::DiscoveredHarnessModel { id: TERRA.into(), efforts: strings(&["medium", "persistent"]), speeds: strings(&["standard", "fast"]), ..Default::default() };
        w.hub(Command::HubHarnessModelsDiscovered(HarnessModelsDiscovered { harness: "codex".into(), models: vec![listed], keep_unlisted: false, none_listed: false })).unwrap();
    };
    let mut w = world();
    codex_sign_in(&mut w);
    codex_says(&mut w, (&["low", "persistent"], &[]));
    api_provider(&mut w, "Zen", "other");
    listed_by(&mut w, "Zen", vec![found("other", &[]), found(TERRA, &["high"])]);
    router_connects(&mut w);
    opencode_on(&mut w, AuthMode::PillRouter);
    router_says(&mut w, &["low", "high"], &[]);
    listed_by(&mut w, "Codex", vec![found("gpt-6-sol", &[])]);
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA).0), ((strings(&["low", "high"]), Vec::new()), Some(ByPillRouter)));
    machine(&mut w);
    let speeds = strings(&["standard", "fast"]);
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), ((strings(&["low", "high"]), speeds.clone()), (Some(ByPillRouter), Some(ByHarness))));
    router_says(&mut w, &["low", "max"], &["standard"]);
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), ((strings(&["low", "max"]), speeds.clone()), (Some(ByPillRouter), Some(ByHarness))), "its efforts alone follow pill-router");
    router_goes(&mut w);
    assert_eq!(offers(&w, TERRA), (Vec::new(), speeds.clone()));
    machine(&mut w);
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), ((strings(&["medium", "persistent"]), speeds), (Some(ByHarness), Some(ByHarness))));
}

/// A row whose efforts a harness's list filled in stays the harness's though
/// pill-router has the model at just the same, as an account that served it
/// too turns it off: it neither follows pill-router then nor goes blank.
#[test]
fn a_harnesss_levels_are_never_taken_for_pill_routers() {
    let model = "muse-spark-1.3";
    let looks = |w: &mut World, efforts: &[&str]| drop(w.hub(synced_with(vec![PillRouterModel { speeds: strings(&["standard"]), ..routed(model, efforts) }, routed("another", &[])])).unwrap());
    let mut w = World::new();
    w.harness("muse");
    model_with(&mut w, model, &[]);
    muse_lists(&mut w, model, &["low", "high"]);
    router_connects(&mut w);
    opencode_on(&mut w, AuthMode::PillRouter);
    looks(&mut w, &["low", "high"]);
    api_provider(&mut w, "Zen", "other");
    listed_by(&mut w, "Zen", vec![found("other", &[]), found(model, &[])]);
    let has = ((strings(&["low", "high"]), strings(&["standard"])), (Some(ByHarness), Some(ByHarness)));
    for on in [true, false] {
        set_model(&mut w, "Zen", model, None, Some(on));
        assert_eq!((offers(&w, model), sources(&w, model)), has, "on at Zen: {on}");
    }
    looks(&mut w, &["low", "max"]);
    assert_eq!((offers(&w, model), sources(&w, model)), has, "pill-router says others");
    router_goes(&mut w);
    assert_eq!((offers(&w, model), sources(&w, model)), has, "pill-router gone");
}

/// Once a harness is removed nothing is held for its list: a row it filled in
/// for a member, and one of its own whose names a member changed, follow
/// pill-router from then on.
#[test]
fn a_harness_removed_holds_no_levels_any_more() {
    let (filled, renamed) = ("muse-spark-1.3", "muse-wonder-1.0");
    let looks = |w: &mut World, efforts: &[&str]| {
        let models = [filled, renamed].iter().map(|id| PillRouterModel { speeds: strings(&["standard", "fast"]), ..routed(id, efforts) }).collect();
        w.hub(synced_with(models)).unwrap();
    };
    let mut w = World::new();
    w.harness("muse");
    w.harness("opencode");
    model_with(&mut w, filled, &[]);
    let listed = |id: &str| pill_proto::wire::DiscoveredHarnessModel { id: id.into(), efforts: strings(&["low", "high"]), speeds: strings(&["standard"]), ..Default::default() };
    w.hub(Command::HubHarnessModelsDiscovered(HarnessModelsDiscovered { harness: "muse".into(), models: vec![listed(filled), listed(renamed)], keep_unlisted: false, none_listed: false })).unwrap();
    w.ok(w.member(), Command::ModelUpdate(serde_json::from_value(serde_json::json!({ "model": renamed, "names": { "harnesses": [], "providers": [] } })).unwrap()));
    for model in [filled, renamed] {
        let row = model_row(&w, model);
        assert_eq!((row.from_harness, row.listed_by, row.efforts_by), (None, strings(&["muse"]), Some(ByHarness)), "{model}");
    }
    router_connects(&mut w);
    opencode_on(&mut w, AuthMode::PillRouter);
    looks(&mut w, &["low", "max"]);
    for model in [filled, renamed] {
        assert_eq!(model_row(&w, model).efforts, ["low", "high"], "{model}: Muse Code's while it lists it");
    }
    w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "muse".into() }));
    looks(&mut w, &["low", "medium"]);
    for model in [filled, renamed] {
        let row = model_row(&w, model);
        assert!(row.listed_by.is_empty(), "{model}: {:?}", row.listed_by);
        assert_eq!((row.efforts, row.efforts_by), (strings(&["low", "medium"]), Some(ByPillRouter)), "{model}");
    }
}

/// Rows from before whose word was kept, on models the grant broker serves:
/// efforts a member set of their own are left as they were as the broker is
/// told again, though it says others; what the broker or the family gave a
/// row, or none, is known for the broker's.
#[test]
fn the_grant_broker_leaves_a_members_efforts_from_before() {
    let models = ["gemini-4-neon", "gemini-4-flash", "gemini-4-argon"];
    let broker = |levels: &[&str]| Command::HubAntigravityBroker(AntigravityBroker { on: true, models: models.iter().map(|m| ((*m).to_owned(), String::new())).collect(), efforts: models.iter().map(|m| ((*m).to_owned(), strings(levels))).collect() });
    let (mut w, disk) = OnDisk::world("broker");
    w.harness("antigravity");
    w.hub(broker(&["low", "high"])).unwrap();
    own_efforts(&mut w, models[0], &["medium"]);
    own_efforts(&mut w, models[2], &[]);
    disk.forget_sources(&w);
    for levels in [&["low", "high"][..], &["low", "max"], &["high"]] {
        w.hub(broker(levels)).unwrap();
        assert_eq!((model_row(&w, models[0]).efforts, sources(&w, models[0]).0), (strings(&["medium"]), None), "the broker says {levels:?}");
        for model in &models[1..] {
            assert_eq!((model_row(&w, model).efforts, sources(&w, model).0), (strings(levels), Some(BY_ACCOUNT)), "{model}, the broker says {levels:?}");
        }
    }
}

/// Speeds one account no longer names give way to those another serving the
/// model names; with the model off there, to pill-router's.
#[test]
fn speeds_no_longer_named_give_way_to_those_another_names() {
    for zen_serves in [true, false] {
        let mut w = codex_beside_pill_router();
        api_provider(&mut w, "Zen", "other");
        listed_by(&mut w, "Zen", vec![found("other", &[]), with_speeds(TERRA, &["standard", "ultrafast"])]);
        if zen_serves {
            turn_on(&mut w, "Zen", TERRA, "");
        }
        assert_eq!(model_row(&w, TERRA).speeds, CODEXS.1);
        codex_says(&mut w, (CODEXS.0, &[]));
        if zen_serves {
            assert_eq!(offers(&w, TERRA), whole((CODEXS.0, &["standard", "ultrafast"])));
        } else {
            assert_eq!(offers(&w, TERRA), whole(CODEXS), "nobody else serves it: as they were");
            set_model(&mut w, "Codex", TERRA, None, Some(false));
            assert_eq!(model_row(&w, TERRA).speeds, ROUTERS.1);
        }
    }
}

/// Accounts that name no speeds never hold a row at none: another that names
/// some has them on it as soon as the model is on there, whichever came
/// first; and once the last account goes, pill-router's are on it.
#[test]
fn a_row_with_no_speeds_takes_the_first_that_are_named() {
    let zen = |w: &mut World, speeds: &[&str]| drop(listed_by(w, "Zen", vec![found("other", &[]), with_speeds(TERRA, speeds)]));
    for codex_names in [true, false] {
        let mut w = world();
        codex_sign_in(&mut w);
        api_provider(&mut w, "Zen", "other");
        let names: &[&str] = &["standard", "fast"];
        codex_says(&mut w, (&["low"], if codex_names { names } else { &[] }));
        zen(&mut w, if codex_names { &[] } else { names });
        let (silent, naming) = if codex_names { ("Zen", "Codex") } else { ("Codex", "Zen") };
        set_model(&mut w, "Codex", TERRA, Some("gpt-6.3-astra"), Some(false));
        codex_says(&mut w, (&["low"], if codex_names { names } else { &[] }));
        set_model(&mut w, silent, TERRA, None, Some(true));
        assert!(model_row(&w, TERRA).speeds.is_empty(), "{silent} names none");
        set_model(&mut w, naming, TERRA, None, Some(true));
        assert_eq!(model_row(&w, TERRA).speeds, names, "{naming} names them");
    }

    let mut w = world();
    codex_sign_in(&mut w);
    codex_says(&mut w, (&["low"], &[]));
    assert_eq!((model_row(&w, TERRA).speeds, sources(&w, TERRA).1), (Vec::new(), None));
    router_connects(&mut w);
    opencode_on(&mut w, AuthMode::PillRouter);
    router_says(&mut w, ROUTERS.0, ROUTERS.1);
    assert!(model_row(&w, TERRA).speeds.is_empty(), "Codex's still");
    remove(&mut w, "Codex");
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), (whole(ROUTERS), (Some(ByPillRouter), Some(ByPillRouter))));
}

/// A provider that names speeds, then none, then others: the row keeps the
/// first while none are named, and takes the next.
#[test]
fn speeds_named_again_after_none_reach_the_row() {
    let mut w = world();
    codex_sign_in(&mut w);
    for (names, has) in [(&["standard"][..], &["standard"][..]), (&[], &["standard"]), (&[], &["standard"]), (&["standard", "fast"], &["standard", "fast"]), (&["standard"], &["standard"])] {
        codex_says(&mut w, (&["low"], names));
        assert_eq!(model_row(&w, TERRA).speeds, has, "Codex names {names:?}");
    }
}

/// pill-router drops a model that is off at Codex and has it again at other
/// levels: the row has those. Where it names none itself, Codex's stand.
#[test]
fn a_model_off_at_its_account_follows_pill_router_as_it_comes_back() {
    let mut w = off_at_codex_beside_pill_router(CODEXS, ROUTERS);
    assert_eq!(offers(&w, TERRA), whole(CODEXS), "only turned off: as it was");
    router_drops_it(&mut w);
    assert_eq!(offers(&w, TERRA), whole(CODEXS), "Codex's still");
    router_says(&mut w, &[], &[]);
    assert_eq!(offers(&w, TERRA), whole(CODEXS), "pill-router names none");
    router_drops_it(&mut w);
    for says in [(&["low", "max"][..], &["standard"][..]), (&["high"], &["standard", "fast"])] {
        router_says(&mut w, says.0, says.1);
        assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), (whole(says), (Some(ByPillRouter), Some(ByPillRouter))));
    }
    set_model(&mut w, "Codex", TERRA, None, Some(true));
    assert_eq!(offers(&w, TERRA), whole(CODEXS));
}

/// Codex says the model takes no effort, and has it off: the row has the
/// efforts pill-router names while it carries the model, before the switch
/// or only after, and Codex's none again once it is on there.
#[test]
fn a_model_that_took_no_effort_at_its_account_has_pill_routers_once_it_is_off_there() {
    for carried_first in [true, false] {
        let mut w = codex_beside_pill_router();
        if !carried_first {
            router_drops_it(&mut w);
        }
        let none = || vec![found("gpt-6-sol", &[]), no_efforts(TERRA)];
        listed_by(&mut w, "Codex", none());
        assert!(model_row(&w, TERRA).efforts.is_empty());
        set_model(&mut w, "Codex", TERRA, None, Some(false));
        if !carried_first {
            router_says(&mut w, ROUTERS.0, ROUTERS.1);
        }
        assert_eq!(model_row(&w, TERRA).efforts, ROUTERS.0, "carried first: {carried_first}");
        router_says(&mut w, &["low", "max"], &["standard"]);
        assert_eq!(model_row(&w, TERRA).efforts, ["low", "max"], "carried first: {carried_first}");
        set_model(&mut w, "Codex", TERRA, None, Some(true));
        listed_by(&mut w, "Codex", none());
        assert!(model_row(&w, TERRA).efforts.is_empty(), "carried first: {carried_first}");
    }
}

/// Codex stays signed in but lists the model no more while pill-router is
/// away: the row, that nothing serves, has pill-router's levels once it is
/// back.
#[test]
fn a_model_dropped_while_pill_router_was_away_has_its_levels_once_it_is_back() {
    type Step = fn(&mut World);
    let ways: [(Step, Step); 3] = [
        (router_drops_it, |w| router_says(w, ROUTERS.0, ROUTERS.1)),
        (|w| opencode_on(w, AuthMode::Account), |w| opencode_on(w, AuthMode::PillRouter)),
        (router_goes, |w| {
            router_connects(w);
            opencode_on(w, AuthMode::PillRouter);
            router_says(w, ROUTERS.0, ROUTERS.1);
        }),
    ];
    for (n, (away, back)) in ways.iter().enumerate() {
        let mut w = codex_beside_pill_router();
        away(&mut w);
        listed_by(&mut w, "Codex", vec![found("gpt-6-sol", &[])]);
        back(&mut w);
        assert_eq!(offers(&w, TERRA), whole(ROUTERS), "way {n}");
    }
}

/// Rows from before whose word was kept: a member's own are left through
/// listings and pill-router's changes as ever; one that has what its account
/// lists is known for the account's from its next listing, and follows it
/// through anything after; pill-router's own row is known for pill-router's.
#[test]
fn rows_from_before_are_told_apart_by_what_they_have() {
    let (mut w, disk) = OnDisk::world("before");
    let lists = |w: &mut World, efforts: &[&str]| drop(listed_by(w, "Codex", vec![FoundModel { speeds: strings(&["standard", "fast"]), ..found(TERRA, efforts) }, found("gpt-6-sol", &["low", "high"])]));
    codex_sign_in(&mut w);
    lists(&mut w, &["low", "persistent"]);
    own_efforts(&mut w, "gpt-6-sol", &["medium"]);
    router_connects(&mut w);
    opencode_on(&mut w, AuthMode::PillRouter);
    router_says(&mut w, ROUTERS.0, ROUTERS.1);
    w.hub(synced_with(vec![PillRouterModel { speeds: strings(ROUTERS.1), ..routed(TERRA, ROUTERS.0) }, routed("kimi-k3", &["low", "high"]), routed("gpt-6-sol", &["low", "max"])])).unwrap();
    disk.forget_sources(&w);

    for efforts in [&["low", "persistent"][..], &["low", "max"], &["high"]] {
        lists(&mut w, efforts);
        assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), ((strings(efforts), strings(&["standard", "fast"])), (Some(BY_ACCOUNT), Some(BY_ACCOUNT))));
        assert_eq!((model_row(&w, "gpt-6-sol").efforts, sources(&w, "gpt-6-sol").0), (strings(&["medium"]), None), "a member's own from before: left, and not claimed");
    }
    set_model(&mut w, "Codex", "gpt-6-sol", None, Some(false));
    w.hub(synced_with(vec![routed(TERRA, &["low"]), routed("kimi-k3", &["low", "medium"]), routed("gpt-6-sol", &["low", "high"])])).unwrap();
    assert_eq!(model_row(&w, "gpt-6-sol").efforts, ["medium"]);
    router_goes(&mut w);
    assert_eq!(model_row(&w, "gpt-6-sol").efforts, ["medium"]);
}

/// pill-router's own row from before, stuck at its levels though Codex came
/// to serve it since: Codex's next listing reaches it.
#[test]
fn pill_routers_own_row_from_before_has_its_accounts_levels_at_the_next_listing() {
    let (mut w, disk) = OnDisk::world("own");
    router_connects(&mut w);
    opencode_on(&mut w, AuthMode::PillRouter);
    codex_sign_in(&mut w);
    listed_by(&mut w, "Codex", vec![found("gpt-6-sol", &[])]);
    router_says(&mut w, ROUTERS.0, ROUTERS.1);
    assert!(model_row(&w, TERRA).from_pill_router);
    disk.forget_sources(&w);
    router_says(&mut w, &["low", "max"], &["standard"]);
    assert_eq!((offers(&w, TERRA), sources(&w, TERRA)), (whole((&["low", "max"], &["standard"])), (Some(ByPillRouter), Some(ByPillRouter))));
    disk.forget_sources(&w);
    codex_lists_terra(&mut w);
    assert_eq!(offers(&w, TERRA), whole(CODEXS));
}
