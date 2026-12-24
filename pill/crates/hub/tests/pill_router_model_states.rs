//! B130: what the hub gives the gateway of the workspace's pill-router, and
//! the model states the gateway works out from it (`pick::model_states`,
//! as `Core::recheck` does at every start and tick), agree with the
//! record's model rows. Antigravity put on pill-router keeps the models the
//! grant broker leases up at the gateway (a fresh gateway, told nothing yet,
//! never turns them off); a row left off comes back up once pill-router
//! says it can serve it, and stays off at the record while it says it
//! cannot, where no view of the gateway's lists it (the leased account
//! pill-router takes the place of is gone, and the broker's view leaves out
//! an off row it cannot serve now), so the gateway never turns it up; a row
//! that is up never goes off for that.

use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, SqliteStore};

const URL: &str = "http://127.0.0.1:8317";
const NOW: Millis = 1_800_000_000_000;

struct World {
    store: SqliteStore,
    owner: MemberId,
    sent: u64,
}

impl World {
    fn new() -> World {
        let mut store = SqliteStore::in_memory().unwrap();
        let owner = store.init("A workspace", "The owner", NOW).unwrap();
        World { store, owner, sent: 0 }
    }

    fn send(&mut self, actor: Actor, command: Command) -> Applied {
        self.sent += 1;
        let name = command.name();
        self.store.apply(&Envelope::new(format!("c{}", self.sent), actor, command), NOW).unwrap_or_else(|why| panic!("`{name}` was refused: {why:?}"))
    }

    fn member(&mut self, command: Command) -> Applied {
        let actor = Actor::Member { member: self.owner.clone() };
        self.send(actor, command)
    }

    fn hub(&mut self, command: Command) -> Applied {
        self.send(Actor::Hub, command)
    }

    fn state(&self, model: &str) -> ModelState {
        self.store.find::<Model>(model).unwrap().unwrap().state
    }

    /// The model states a fresh gateway works out from the views the hub
    /// gives it now.
    fn gateway_states(&self) -> Vec<(String, ModelState)> {
        let views = self.store.accounts().unwrap();
        pill_gateway::pick::model_states(&views, NOW, |_| None)
    }

    fn gateway_state(&self, model: &str) -> Option<ModelState> {
        self.gateway_states().into_iter().find(|(name, _)| name == model).map(|(_, state)| state)
    }

    /// The gateway tells the record what it worked out, as the hub writes it.
    fn gateway_tells(&mut self) {
        for (model, state) in self.gateway_states() {
            let _ = self.store.apply(&Envelope::new(format!("tell-{model}-{}", self.sent), Actor::Hub, Command::HubModelState(ModelStateSet { model, state })), NOW);
            self.sent += 1;
        }
    }
}

fn leased(id: &str, available: bool) -> PillRouterModel {
    PillRouterModel { id: id.into(), aliases: Vec::new(), wires: vec![PillRouterWire::AntigravityGrant], harnesses: vec!["antigravity".into()], available, http_tools_supported: false, enabled: true, efforts: Vec::new(), tier_kinds: Vec::new(), speeds: Vec::new(), default_speed: None, input: None }
}

fn looked(models: Vec<PillRouterModel>) -> Command {
    Command::HubPillRouterSynced(HubPillRouterSynced { url: None, has_key: None, status: PillRouterStatus { ok: true, antigravity_broker: true, ..Default::default() }, models })
}

fn antigravity_on_pill_router() -> World {
    let mut w = World::new();
    w.member(Command::HarnessAdd(HarnessAdd { name: "antigravity".into(), icon: None, version: "1".into(), from: String::new(), settings: Default::default(), available: false }));
    w.hub(Command::HubAntigravityBroker(AntigravityBroker { on: true, models: [("gemini-4-neon".to_owned(), "gemini-4-neon".to_owned())].into(), efforts: Default::default() }));
    w.member(Command::PillRouterConnect(PillRouterConnect { url: URL.into(), enabled: None, verify: false, has_key: false, key: None, secret_ref: None }));
    w.member(Command::HarnessSetAuth(HarnessSetAuth { harness: "antigravity".into(), mode: AuthMode::PillRouter, provider: None }));
    w.hub(looked(vec![leased("gemini-4-neon", true)]));
    w
}

#[test]
fn a_fresh_gateway_keeps_antigravitys_leased_models_up_on_pill_router() {
    let mut w = antigravity_on_pill_router();
    assert_eq!(w.state("gemini-4-neon"), ModelState::Up);
    // What `Core::recheck` tells at its start: up, never off.
    assert_eq!(w.gateway_state("gemini-4-neon"), Some(ModelState::Up));
    w.gateway_tells();
    assert_eq!(w.state("gemini-4-neon"), ModelState::Up, "the gateway never turns it off");
    // Out for a while: up at both.
    w.hub(looked(vec![leased("gemini-4-neon", false)]));
    assert_eq!((w.state("gemini-4-neon"), w.gateway_state("gemini-4-neon")), (ModelState::Up, Some(ModelState::Up)));
    // pill-router leases Antigravity's account itself: the leased account
    // went, and only the broker's view lists the model.
    assert!(w.store.all::<Account>().unwrap().iter().all(|a| !a.leased), "one Antigravity account, pill-router's");
    // Antigravity back on its own account: the hub tells the record of the
    // environment's broker again (`Grants::run`), and it runs on the leased
    // sign-in made again, which keeps them up as before.
    w.member(Command::HarnessSetAuth(HarnessSetAuth { harness: "antigravity".into(), mode: AuthMode::Account, provider: None }));
    w.hub(Command::HubAntigravityBroker(AntigravityBroker { on: true, models: [("gemini-4-neon".to_owned(), "gemini-4-neon".to_owned())].into(), efforts: Default::default() }));
    assert_eq!(w.gateway_state("gemini-4-neon"), Some(ModelState::Up));
}

#[test]
fn a_row_left_off_recovers_at_the_record_and_the_gateway_only_once_available() {
    let mut w = antigravity_on_pill_router();
    // Left off (an earlier gateway, before the broker's view).
    w.hub(Command::HubModelState(ModelStateSet { model: "gemini-4-neon".into(), state: ModelState::Off }));
    // pill-router out of it: off at the record, and a fresh gateway does
    // not turn it up (no view lists it: the leased account pill-router took
    // the place of is gone, and the broker's view leaves out an off row it
    // cannot serve now).
    w.hub(looked(vec![leased("gemini-4-neon", false)]));
    assert_eq!(w.state("gemini-4-neon"), ModelState::Off);
    assert_ne!(w.gateway_state("gemini-4-neon"), Some(ModelState::Up));
    w.gateway_tells();
    assert_eq!(w.state("gemini-4-neon"), ModelState::Off);
    // Available again: up at the record, and at the gateway.
    let applied = w.hub(looked(vec![leased("gemini-4-neon", true)]));
    assert!(applied.events.iter().any(|e| e.kind == EventKind::PillRouterSynced), "the hub re-reads the gateway's views on it");
    assert_eq!(w.state("gemini-4-neon"), ModelState::Up);
    assert_eq!(w.gateway_state("gemini-4-neon"), Some(ModelState::Up));
    w.gateway_tells();
    assert_eq!(w.state("gemini-4-neon"), ModelState::Up);
}

fn anthropic(id: &str, available: bool) -> PillRouterModel {
    PillRouterModel { id: id.into(), aliases: Vec::new(), wires: vec![PillRouterWire::Anthropic], harnesses: Vec::new(), available, http_tools_supported: true, enabled: true, efforts: Vec::new(), tier_kinds: Vec::new(), speeds: Vec::new(), default_speed: None, input: None }
}

/// Over HTTP: Claude Code on pill-router. A fresh gateway keeps a model up;
/// one left off stays off at the record and the gateway while pill-router
/// cannot serve it, and comes back up at both once it can.
#[test]
fn claude_code_on_pill_router_recovers_at_the_record_and_the_gateway_only_once_available() {
    let mut w = World::new();
    w.member(Command::HarnessAdd(HarnessAdd { name: "claude-code".into(), icon: None, version: "1".into(), from: String::new(), settings: Default::default(), available: false }));
    w.member(Command::PillRouterConnect(PillRouterConnect { url: URL.into(), enabled: None, verify: false, has_key: false, key: None, secret_ref: None }));
    w.member(Command::HarnessSetAuth(HarnessSetAuth { harness: "claude-code".into(), mode: AuthMode::PillRouter, provider: None }));
    w.hub(looked(vec![anthropic("claude-opus-5-5", true)]));
    assert_eq!((w.state("claude-opus-5-5"), w.gateway_state("claude-opus-5-5")), (ModelState::Up, Some(ModelState::Up)));
    // Left off; pill-router out of it: off at both, however often the gateway tells.
    w.hub(Command::HubModelState(ModelStateSet { model: "claude-opus-5-5".into(), state: ModelState::Off }));
    w.hub(looked(vec![anthropic("claude-opus-5-5", false)]));
    assert_eq!(w.state("claude-opus-5-5"), ModelState::Off);
    assert_ne!(w.gateway_state("claude-opus-5-5"), Some(ModelState::Up), "a fresh gateway never turns it up");
    w.gateway_tells();
    assert_eq!(w.state("claude-opus-5-5"), ModelState::Off);
    // Available again: up at both.
    w.hub(looked(vec![anthropic("claude-opus-5-5", true)]));
    assert_eq!((w.state("claude-opus-5-5"), w.gateway_state("claude-opus-5-5")), (ModelState::Up, Some(ModelState::Up)));
    w.gateway_tells();
    assert_eq!(w.state("claude-opus-5-5"), ModelState::Up);
    // Up, then out for a while: up at both.
    w.hub(looked(vec![anthropic("claude-opus-5-5", false)]));
    assert_eq!((w.state("claude-opus-5-5"), w.gateway_state("claude-opus-5-5")), (ModelState::Up, Some(ModelState::Up)));
}
