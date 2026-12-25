//! Stories about accounts, sign-ins and harnesses.
//!
//! An account is one sign-in or key with a model provider. Its secret stays
//! in the hub's store: the record holds the name it is kept under and
//! nothing else of it.

use crate::common;

use std::collections::BTreeMap;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, SqliteStore};

fn model(w: &mut World, name: &str, provider_calls_it: Option<&str>) {
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: name.into(),
            names: ModelNames {
                harnesses: Vec::new(),
                providers: provider_calls_it
                    .map(|there| ProviderName {
                        provider: "a provider".into(),
                        name: there.into(),
                    })
                    .into_iter()
                    .collect(),
            },
            efforts: Vec::new(),
            accounts: Vec::new(),
        }),
    );
}

fn new_account(name: &str, kind: AccountKind, credential: &str, models: &[&str]) -> AccountAdd {
    AccountAdd {
        name: name.into(),
        provider: "a provider".into(),
        kind,
        plan: String::new(),
        format: "messages".into(),
        address: "https://models.example".into(),
        credential: credential.into(),
        key_in: None,
        models: models
            .iter()
            .map(|model| ((*model).to_owned(), String::new()))
            .collect(),
        billed_by_use: false,
        serves: Serves::Any,
        key: None,
    }
}

fn account(w: &World, name: &str) -> Account {
    w.store
        .find::<Account>(name)
        .unwrap()
        .expect("the account is in the record")
}

fn sign_in_of(w: &World, name: &str) -> SignIn {
    w.store
        .find::<SignIn>(name)
        .unwrap()
        .expect("the sign-in is in the record")
}

fn model_row(w: &World, name: &str) -> Model {
    w.store.find::<Model>(name).unwrap().unwrap()
}

fn open_asks(w: &World) -> Vec<Ask> {
    w.store
        .all::<Ask>()
        .unwrap()
        .into_iter()
        .filter(|ask| ask.state == AskState::Open)
        .collect()
}

fn on(name: &str) -> OnAccount {
    OnAccount {
        account: name.into(),
    }
}

fn start(name: &str) -> Command {
    Command::AccountSignIn(AccountSignIn {
        account: name.into(),
        shape: None,
        helper: None,
        redirect_port: None,
    })
}

fn pasted(name: &str, value: &str) -> Command {
    Command::AccountFinishSignIn(AccountFinishSignIn {
        account: name.into(),
        pasted: Some(value.into()),
        caught: None,
        ..Default::default()
    })
}

fn caught(name: &str, value: &str) -> Command {
    Command::AccountFinishSignIn(AccountFinishSignIn {
        account: name.into(),
        pasted: None,
        caught: Some(value.into()),
        ..Default::default()
    })
}

fn signed_in(name: &str, credential: &str) -> Command {
    Command::HubSignInResult(SignInResult {
        account: name.into(),
        credential: Some(credential.into()),
        plan: None,
        failed: None,
    })
}

fn learned(name: &str, learned: Learned) -> Command {
    Command::HubAccountLearned(AccountLearned {
        account: name.into(),
        learned,
    })
}

fn refused_credential(name: &str) -> Command {
    learned(
        name,
        Learned::SignIn {
            cause: "the provider refused the credential".into(),
        },
    )
}

fn skipped(applied: &Applied) -> bool {
    matches!(applied.output, Output::Skipped { .. })
}

/// An account is a row a picker can read as it is, and it names its
/// credential without holding it.
///
/// A member adds a key for a provider that serves two models. The row has
/// the address and the format the account speaks, what it calls each model,
/// and the name its key is kept under. The models list the account in
/// turn, and neither side names something that has not been added.
#[test]
fn an_account_names_its_credential_and_the_models_it_serves() {
    let mut w = World::new();
    model(&mut w, "careful", Some("careful-2026"));
    model(&mut w, "quick", None);
    assert_eq!(model_row(&w, "careful").state, ModelState::Off);
    let worker = w.thread(None, "The figures");

    // Accounts are a member's: a thread's is asked of him first.
    let mut team = new_account(
        "the team key",
        AccountKind::Key,
        "keys/team",
        &["careful", "quick"],
    );
    team.models.insert("quick".into(), "small".into());
    team.billed_by_use = true;
    team.key_in = Some(KeyIn::Header("x-api-key".into()));
    let asked = w.ok(World::agent(&worker), Command::AccountAdd(team.clone()));
    assert!(
        matches!(asked.output, Output::Raised { .. }),
        "{:?}",
        asked.output
    );
    assert!(
        w.store.find::<Account>("the team key").unwrap().is_none(),
        "not before his yes"
    );
    // A key account names where its key is kept. The key itself is handed
    // to the hub's store: no command of the record has a place for it.
    let mut no_key = team.clone();
    no_key.credential = String::new();
    assert!(matches!(
        w.refused(w.member(), Command::AccountAdd(no_key)),
        Rejected::Invalid { .. }
    ));
    // A model the record does not have is added with it, in the same step
    // (`upkeep`); one with no name is refused, and nothing of the step is
    // kept: not the account, not the models named beside it.
    let mut unnamed = team.clone();
    unnamed.models.insert("a model nobody added".into(), String::new());
    unnamed.models.insert("\u{3000}".into(), String::new());
    let refused = w.refused(w.member(), Command::AccountAdd(unnamed));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    assert!(w.store.find::<Account>("the team key").unwrap().is_none());
    assert!(w.store.find::<Model>("a model nobody added").unwrap().is_none());

    w.ok(w.member(), Command::AccountAdd(team.clone()));
    let row = account(&w, "the team key");
    assert_eq!(row.state, AccountState::Ok);
    assert_eq!(row.credential, "keys/team");
    assert_eq!(row.format, "messages");
    assert_eq!(row.address, "https://models.example");
    assert_eq!(row.key_in, Some(KeyIn::Header("x-api-key".into())));
    assert!(row.billed_by_use);
    // What it calls each model: the name given, or else what the model's
    // names say its provider calls it.
    assert_eq!(
        row.models,
        BTreeMap::from([
            ("careful".to_owned(), "careful-2026".to_owned()),
            ("quick".to_owned(), "small".to_owned()),
        ])
    );
    // The models list it in turn, and a model that nothing served is up.
    for name in ["careful", "quick"] {
        let model = model_row(&w, name);
        assert_eq!(model.accounts, vec!["the team key".to_owned()]);
        assert_eq!(model.state, ModelState::Up);
    }
    assert!(matches!(
        w.refused(w.member(), Command::AccountAdd(team)),
        Rejected::Exists { .. }
    ));

    // What a picker reads is the row and what is worked out beside it,
    // under the names a picker uses.
    let views = w.store.accounts().unwrap();
    // A key serves the harnesses whose auth it is: here none.
    assert_eq!(views, vec![AccountView { only_harnesses: true, ..row.view(0) }]);
    let json = serde_json::to_value(&views[0]).unwrap();
    let mut fields: Vec<&str> = json
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    fields.sort_unstable();
    assert_eq!(
        fields,
        [
            "address",
            "billed_by_use",
            "cause",
            "created_rev",
            "credential",
            "format",
            "key_in",
            "kind",
            "locks",
            "models",
            "name",
            "only_harnesses",
            "provider",
            "state",
            "threads",
            "until",
            "windows",
        ]
    );

    // An account that is signed in to has no credential until it is, and
    // its order may be empty.
    w.ok(
        w.member(),
        Command::AccountAdd(new_account(
            "the shared plan",
            AccountKind::SignIn,
            "",
            &["careful"],
        )),
    );
    let plan = account(&w, "the shared plan");
    assert_eq!(plan.state, AccountState::SignIn);
    assert_eq!(
        model_row(&w, "careful").accounts,
        vec!["the team key".to_owned(), "the shared plan".to_owned()]
    );

    // A model names only accounts that have been added, and the account
    // then says the same of the model.
    let spare = |accounts: &[&str]| {
        Command::ModelAdd(ModelAdd {
            name: "spare".into(),
            names: ModelNames::default(),
            efforts: Vec::new(),
            accounts: accounts.iter().map(|a| (*a).to_owned()).collect(),
        })
    };
    assert!(matches!(
        w.refused(w.member(), spare(&["an account nobody added"])),
        Rejected::Invalid { .. }
    ));
    w.ok(w.member(), spare(&["the team key"]));
    assert_eq!(
        account(&w, "the team key").models.get("spare"),
        Some(&"spare".to_owned())
    );
    w.ok(
        w.member(),
        Command::ModelUpdate(ModelUpdate {
            model: "spare".into(),
            names: None,
            efforts: None,
            accounts: Some(Vec::new()),
        }),
    );
    assert!(!account(&w, "the team key").models.contains_key("spare"));
    assert_eq!(model_row(&w, "spare").state, ModelState::Off);

    // A thread is put on an account by the hub, and the account's count of
    // threads follows. An archived thread is bound to nothing.
    let bound = |thread: &ThreadId, account: &str| {
        Command::HubThreadBound(ThreadBound {
            thread: thread.clone(),
            account: account.into(),
            from: None,
            why: "its unused share was the closest to being lost".into(),
        })
    };
    assert!(matches!(
        w.refused(w.member(), bound(&worker, "the team key")),
        Rejected::HubOnly { .. }
    ));
    assert!(matches!(
        w.hub(bound(&worker, "an account nobody added"))
            .unwrap_err(),
        Rejected::NotFound { .. }
    ));
    w.hub(bound(&worker, "the team key")).unwrap();
    let thread = w.store.find::<Thread>(worker.as_str()).unwrap().unwrap();
    assert_eq!(
        thread.account,
        Some(BoundAccount {
            name: "the team key".into(),
            since: w.now,
        })
    );
    assert!(skipped(&w.hub(bound(&worker, "the team key")).unwrap()));
    let threads_on = |w: &World, name: &str| {
        let views = w.store.accounts().unwrap();
        views.iter().find(|view| view.name == name).unwrap().threads
    };
    assert_eq!(threads_on(&w, "the team key"), 1);
    assert_eq!(threads_on(&w, "the shared plan"), 0);
    w.ok(
        w.member(),
        Command::ThreadArchive(OnThread {
            thread: worker.clone(),
        }),
    );
    assert_eq!(threads_on(&w, "the team key"), 0);

    // An account that is removed serves nothing. A model nothing serves is
    // off.
    w.ok(w.member(), Command::AccountRemove(on("the team key")));
    assert!(w.store.find::<Account>("the team key").unwrap().is_none());
    assert!(w.store.find::<Model>("quick").unwrap().is_none(), "a model only it served goes with it");
    assert_eq!(
        model_row(&w, "careful").accounts,
        vec!["the shared plan".to_owned()]
    );
}

/// A sign-in is started on one device and finished from another, and what
/// is handed in to finish it is kept nowhere.
///
/// The store is on disk. A member starts a sign-in; the row is the sign-in,
/// so any of the member's devices sees it and may finish it. What the
/// person pastes goes to the provider through the hub, which then says how
/// it ended. Where a helper catches the provider's return, the hub hands in
/// what it caught: a helper is not a caller of its own. At the end, neither
/// what was pasted nor what was caught is in any file the store wrote.
#[test]
fn a_sign_in_is_finished_by_a_member_or_by_the_hub_for_its_helper() {
    const PASTED: &str = "pasted-code-4f7a91c2e8";
    const CAUGHT: &str = "caught-return-b03d6e55f1";
    let dir = std::env::temp_dir().join(format!("pill-sign-in-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let mut w = World::with(SqliteStore::open(dir.join("record.db")).unwrap());
    model(&mut w, "careful", None);
    let plan = "the shared plan";
    w.ok(
        w.member(),
        Command::AccountAdd(new_account(plan, AccountKind::SignIn, "", &["careful"])),
    );
    w.account("the team key");
    let worker = w.thread(None, "The figures");

    // A key has no sign-in. Nothing is finished that was not started.
    assert!(matches!(
        w.refused(w.member(), start("the team key")),
        Rejected::Invalid { .. }
    ));
    assert!(matches!(
        w.refused(w.member(), pasted(plan, PASTED)),
        Rejected::Conflict { .. }
    ));

    // A thread starts it for the member: he is given the link, and nothing
    // is asked. Started again, the one waiting is not cut short.
    let link = w.ok(World::agent(&worker), start(plan));
    assert_eq!(
        link.output,
        Output::SignInLink {
            account: plan.into(),
            link: "pill://sign-in/the%20shared%20plan".into(),
            lapses_at: w.now + 10 * MINUTE,
            code: None,
        }
    );
    assert_eq!(sign_in_of(&w, plan).state, SignInState::Waiting);
    assert!(w.ok(World::agent(&worker), start(plan)).events.is_empty());
    // At the moment it lapses, before the hub's tick, it is started afresh.
    w.pass(10 * MINUTE);
    let again = w.ok(World::agent(&worker), start(plan));
    assert_eq!(events_of(&again.events, EventKind::SignInStarted).len(), 1);
    assert!(
        matches!(again.output, Output::SignInLink { lapses_at, .. } if lapses_at == w.now + 10 * MINUTE),
        "{:?}",
        again.output
    );
    // A member starts it too.
    w.ok(w.member(), start(plan));
    let row = sign_in_of(&w, plan);
    assert_eq!(row.shape, SignInShape::Paste);
    assert_eq!(row.state, SignInState::Waiting);
    assert_eq!(row.lapses_at, w.now + 10 * MINUTE);

    // A thread does not finish it. Neither does the hub: no helper was
    // named, so there is nobody the hub could be sending for.
    assert!(matches!(
        w.refused(World::agent(&worker), pasted(plan, PASTED)),
        Rejected::MembersOnly { .. }
    ));
    assert!(matches!(
        w.hub(caught(plan, CAUGHT)).unwrap_err(),
        Rejected::NotAllowed { .. }
    ));
    // One thing is handed in: what was pasted, or what was caught.
    let both = Command::AccountFinishSignIn(AccountFinishSignIn {
        account: plan.into(),
        pasted: Some(PASTED.into()),
        caught: Some(CAUGHT.into()),
        ..Default::default()
    });
    assert!(matches!(
        w.refused(w.member(), both),
        Rejected::Invalid { .. }
    ));
    assert!(matches!(
        w.refused(w.member(), pasted(plan, "  ")),
        Rejected::Invalid { .. }
    ));

    // The member finishes it from another device. It is then with the
    // provider, and is not handed in twice.
    let handed_in = w.ok(w.member(), pasted(plan, PASTED));
    assert_eq!(sign_in_of(&w, plan).state, SignInState::Checking);
    assert!(matches!(
        w.refused(w.member(), pasted(plan, PASTED)),
        Rejected::Conflict { .. }
    ));
    // Only the hub says how it ended.
    assert!(matches!(
        w.refused(w.member(), signed_in(plan, "sign-ins/shared")),
        Rejected::HubOnly { .. }
    ));
    w.hub(Command::HubSignInResult(SignInResult {
        account: plan.into(),
        credential: Some("sign-ins/shared".into()),
        plan: Some("team".into()),
        failed: None,
    }))
    .unwrap();
    assert_eq!(sign_in_of(&w, plan).state, SignInState::Done);
    let row = account(&w, plan);
    assert_eq!(row.state, AccountState::Ok);
    assert_eq!(row.credential, "sign-ins/shared");
    assert_eq!(row.plan, "team");
    assert!(skipped(&w.hub(signed_in(plan, "sign-ins/other")).unwrap()));
    assert_eq!(account(&w, plan).credential, "sign-ins/shared");

    // A helper catches a local return, and no other shape.
    let helper = SignInHelper::Node {
        node: "nod_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap(),
    };
    let with_helper = |shape: SignInShape| {
        Command::AccountSignIn(AccountSignIn {
            account: plan.into(),
            shape: Some(shape),
            helper: Some(helper.clone()),
            redirect_port: None,
        })
    };
    assert!(matches!(
        w.refused(w.member(), with_helper(SignInShape::Paste)),
        Rejected::Invalid { .. }
    ));
    w.ok(w.member(), with_helper(SignInShape::LocalReturn));
    assert_eq!(sign_in_of(&w, plan).helper, Some(helper.clone()));
    // The hub hands in what the named helper caught, and nothing else.
    assert!(matches!(
        w.hub(pasted(plan, PASTED)).unwrap_err(),
        Rejected::Invalid { .. }
    ));
    let caught_it = w.hub(caught(plan, CAUGHT)).unwrap();
    assert_eq!(sign_in_of(&w, plan).state, SignInState::Checking);
    // The provider refuses it: the sign-in failed and says why, and the
    // account stays as it was.
    w.hub(Command::HubSignInResult(SignInResult {
        account: plan.into(),
        credential: None,
        plan: None,
        failed: Some("the provider refused the code".into()),
    }))
    .unwrap();
    let row = sign_in_of(&w, plan);
    assert_eq!(row.state, SignInState::Failed);
    assert_eq!(row.cause.as_deref(), Some("the provider refused the code"));
    assert_eq!(account(&w, plan).state, AccountState::Ok);
    assert!(matches!(
        w.refused(w.member(), pasted(plan, PASTED)),
        Rejected::Conflict { .. }
    ));

    // Started again and left alone, it lapses.
    w.ok(w.member(), start(plan));
    w.pass(11 * MINUTE);
    assert!(matches!(
        w.refused(w.member(), pasted(plan, PASTED)),
        Rejected::Conflict { .. }
    ));
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::SignInEnded).len(), 1);
    assert_eq!(sign_in_of(&w, plan).state, SignInState::Lapsed);

    // What was pasted and what was caught are in nothing the commands gave
    // back, in no event, and in no file the store wrote.
    let mut told = serde_json::to_string(&handed_in).unwrap();
    told.push_str(&serde_json::to_string(&caught_it).unwrap());
    told.push_str(&serde_json::to_string(&w.store.events_since(Revision::ZERO).unwrap()).unwrap());
    for kind in RowKind::ALL {
        told.push_str(&serde_json::to_string(&w.store.rows(*kind).unwrap()).unwrap());
    }
    assert!(told.contains("sign-ins/shared"), "the ref is in the record");
    let mut files = 0;
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        let bytes = std::fs::read(&path).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        for secret in [PASTED, CAUGHT] {
            assert!(!told.contains(secret), "{secret} was told");
            assert!(!text.contains(secret), "{secret} is in {}", path.display());
        }
        files += 1;
    }
    assert!(files >= 1);
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// An account that needs signing in again raises one ask, not one for each
/// thread on it, and the ask withdraws itself when the account is back.
#[test]
fn an_account_that_needs_signing_in_again_asks_once() {
    let mut w = World::new();
    model(&mut w, "careful", None);
    let plan = "the shared plan";
    w.ok(
        w.member(),
        Command::AccountAdd(new_account(
            plan,
            AccountKind::SignIn,
            "sign-ins/shared",
            &["careful"],
        )),
    );
    assert_eq!(account(&w, plan).state, AccountState::Ok);
    // An account being added needs signing in, not signing in again:
    // nobody is asked.
    assert!(open_asks(&w).is_empty());

    // Only the hub says what an answer showed.
    assert!(matches!(
        w.refused(w.member(), refused_credential(plan)),
        Rejected::HubOnly { .. }
    ));
    // Three threads' requests are refused, one after another. There is one
    // ask.
    assert!(!skipped(&w.hub(refused_credential(plan)).unwrap()));
    assert!(skipped(&w.hub(refused_credential(plan)).unwrap()));
    assert!(skipped(&w.hub(refused_credential(plan)).unwrap()));
    let row = account(&w, plan);
    assert_eq!(row.state, AccountState::SignIn);
    assert_eq!(
        row.cause.as_deref(),
        Some("the provider refused the credential")
    );
    let asks = open_asks(&w);
    assert_eq!(asks.len(), 1);
    let ask = &asks[0];
    assert_eq!(ask.thread, None);
    assert!(!ask.blocking);
    assert!(ask.title.contains("`the shared plan`"), "{}", ask.title);
    assert_eq!(
        ask.parts[0].spec,
        PartSpec::Connect {
            connection: None,
            account: Some(plan.into()),
            integration_id: None,
            integration_profile: None,
        }
    );
    let first = ask.id.clone();

    // The member signs in again. The account is back, and the ask
    // withdraws itself.
    w.ok(w.member(), start(plan));
    w.ok(w.member(), pasted(plan, "a code"));
    assert_eq!(open_asks(&w).len(), 1, "it is not back until it is checked");
    w.hub(signed_in(plan, "sign-ins/shared-2")).unwrap();
    assert_eq!(account(&w, plan).state, AccountState::Ok);
    assert_eq!(account(&w, plan).cause, None);
    assert!(open_asks(&w).is_empty());
    let ask = w.ask(&first);
    assert_eq!(ask.state, AskState::Withdrawn);
    assert_eq!(
        ask.withdrawn.unwrap().note,
        "the account is signed in again"
    );

    // It is refused again later: one new ask. Switching the account off
    // withdraws it, and an account that is off asks nobody.
    w.hub(refused_credential(plan)).unwrap();
    assert_eq!(open_asks(&w).len(), 1);
    w.ok(w.member(), Command::AccountTurnOff(on(plan)));
    assert_eq!(account(&w, plan).state, AccountState::Off);
    assert!(open_asks(&w).is_empty());
    assert!(skipped(&w.hub(refused_credential(plan)).unwrap()));
    assert!(open_asks(&w).is_empty());
    w.ok(w.member(), Command::AccountTurnOn(on(plan)));
    assert_eq!(account(&w, plan).state, AccountState::Ok);

    // Removing the account withdraws its ask and its sign-in.
    w.hub(refused_credential(plan)).unwrap();
    w.ok(w.member(), start(plan));
    assert_eq!(open_asks(&w).len(), 1);
    w.ok(w.member(), Command::AccountRemove(on(plan)));
    assert!(open_asks(&w).is_empty());
    assert!(w.store.find::<SignIn>(plan).unwrap().is_none());

    // A key that is refused asks for a new key, once.
    w.account("the team key");
    w.hub(refused_credential("the team key")).unwrap();
    w.hub(refused_credential("the team key")).unwrap();
    let asks = open_asks(&w);
    assert_eq!(asks.len(), 1);
    assert!(asks[0].title.contains("key"), "{}", asks[0].title);
}

/// A saved reset is spent once however often the command is sent.
///
/// The provider reports two saved resets for the week. A member spends
/// one, and the client, unsure the command arrived, sends it twice more:
/// one is spent. A new command spends the other, and a third finds none.
#[test]
fn a_saved_reset_is_spent_once_however_often_it_is_sent() {
    let mut w = World::new();
    w.account("the team key");
    let key = "the team key";
    let worker = w.thread(None, "The figures");
    let week = |left: u32, usable: bool| SavedReset {
        clears: "week".into(),
        restarts_week: true,
        left,
        expires_at: Some(START + 30 * DAY),
        usable,
        when_best: false,
        ..Default::default()
    };
    let read = |saved: Vec<SavedReset>, now: Millis| {
        Command::HubAccountRead(AccountRead {
            account: key.into(),
            plan: Some("team".into()),
            windows: Some(vec![Window {
                name: "week".into(),
                kind: WindowKind::Week,
                used: 0.97,
                resets_at: Some(START + 3 * DAY),
                read_at: Some(now),
                error: None,
                allowance: None,
            }]),
            saved_resets: Some(saved),
            back: false,
        })
    };
    let spend = || {
        Command::AccountSpendReset(AccountSpendReset {
            account: key.into(),
            clears: "week".into(),
            reset_id: None,
        })
    };
    let left = |w: &World| account(w, key).saved_resets[0].left;
    let spent = |w: &World| {
        let events = w.store.events_since(Revision::ZERO).unwrap();
        events_of(&events, EventKind::AccountResetSpent).len()
    };

    // What the provider reported is the hub's to write.
    assert!(matches!(
        w.refused(w.member(), read(vec![week(2, true)], START)),
        Rejected::HubOnly { .. }
    ));
    w.hub(read(vec![week(2, true)], w.now)).unwrap();
    let row = account(&w, key);
    assert_eq!(row.plan, "team");
    assert_eq!(row.windows[0].used, 0.97);
    assert_eq!(row.saved_resets, vec![week(2, true)]);
    // The same reading again changes nothing.
    assert!(skipped(&w.hub(read(vec![week(2, true)], w.now)).unwrap()));

    // Spending is a member's alone, and names a saved reset the account
    // has: a thread's is asked of him first, and spends nothing yet.
    let asked = w.ok(World::agent(&worker), spend());
    assert!(
        matches!(asked.output, Output::Raised { .. }),
        "{:?}",
        asked.output
    );
    assert!(events_of(&asked.events, EventKind::AccountResetSpent).is_empty());
    let other = Command::AccountSpendReset(AccountSpendReset {
        account: key.into(),
        clears: "short".into(),
        reset_id: None,
    });
    assert!(matches!(
        w.refused(w.member(), other),
        Rejected::Invalid { .. }
    ));

    // One command, sent three times: one is spent.
    let once = w.envelope(w.member(), spend());
    let first = w.store.apply(&once, w.now).unwrap();
    assert!(!first.replayed);
    for _ in 0..2 {
        let again = w.store.apply(&once, w.now).unwrap();
        assert!(again.replayed);
        assert_eq!(again.revision, first.revision);
    }
    assert_eq!(left(&w), 1);
    assert_eq!(spent(&w), 1);

    // A new command spends the other. Then none is left.
    w.ok(w.member(), spend());
    assert_eq!(left(&w), 0);
    assert_eq!(spent(&w), 2);
    assert!(!account(&w, key).saved_resets[0].usable);
    assert!(matches!(
        w.refused(w.member(), spend()),
        Rejected::Conflict { .. }
    ));
    assert_eq!(spent(&w), 2);
    // A reading that says none is left is not spent, whatever else it
    // says.
    w.hub(read(vec![week(0, true)], w.now)).unwrap();
    assert!(matches!(
        w.refused(w.member(), spend()),
        Rejected::Conflict { .. }
    ));
    assert_eq!(left(&w), 0);
    assert_eq!(spent(&w), 2);

    // The provider grants another that cannot be spent yet.
    w.hub(read(vec![week(1, false)], w.now)).unwrap();
    assert!(matches!(
        w.refused(w.member(), spend()),
        Rejected::Conflict { .. }
    ));
    // The member lets the hub spend it at the time it advises. A later
    // reading does not undo that choice.
    let when_best = |on: bool| {
        Command::AccountSpendWhenBest(AccountSpendWhenBest {
            account: key.into(),
            clears: "week".into(),
            on,
            reset_id: None,
        })
    };
    w.ok(w.member(), when_best(true));
    assert!(account(&w, key).saved_resets[0].when_best);
    w.pass(HOUR);
    w.hub(read(vec![week(1, true)], w.now)).unwrap();
    let reset = account(&w, key).saved_resets[0].clone();
    assert!(reset.usable && reset.when_best);
    w.ok(w.member(), when_best(false));
    assert!(!account(&w, key).saved_resets[0].when_best);

    // A saved reset that has expired is not spent.
    w.pass(31 * DAY);
    assert!(matches!(
        w.refused(w.member(), spend()),
        Rejected::Conflict { .. }
    ));
    assert_eq!(left(&w), 1);
}

/// Saved resets with the provider's ids: each is spent by its id, the
/// member's choices on it outlive a reading, the hub spends only one the
/// member armed, and routing is asked to unlock only one that waits on use.
#[test]
fn saved_resets_are_named_by_their_ids_and_the_hub_spends_only_an_armed_one() {
    let mut w = World::new();
    w.account("the team key");
    let key = "the team key";
    let reset = |id: &str, scope: &str, usable: bool| SavedReset {
        id: id.into(),
        label: format!("{scope} reset"),
        clears: "week".into(),
        clears_windows: vec!["week".into()],
        scope: scope.into(),
        left: 1,
        expires_at: Some(START + 3 * DAY),
        usable,
        ineligible_reason: (!usable).then_some(ResetIneligibleReason::UsageBelowThreshold),
        ..Default::default()
    };
    let read = |saved: Vec<SavedReset>, now: Millis| {
        Command::HubAccountRead(AccountRead {
            account: key.into(),
            plan: None,
            windows: Some(vec![Window { name: "week".into(), kind: WindowKind::Week, used: 0.5, resets_at: Some(START + 3 * DAY), read_at: Some(now), error: None, allowance: None }]),
            saved_resets: Some(saved),
            back: false,
        })
    };
    // Two resets clear the same window: only their ids tell them apart.
    w.hub(read(vec![reset("all-1", "all", true), reset("gem-1", "gemini", false)], w.now)).unwrap();
    let by_id = |id: &str| AccountSpendReset { account: key.into(), reset_id: Some(id.into()), clears: String::new() };
    let row = |w: &World| account(w, key);
    // Neither named: refused.
    assert!(matches!(w.refused(w.member(), Command::AccountSpendReset(AccountSpendReset { account: key.into(), reset_id: None, clears: String::new() })), Rejected::Invalid { .. }));
    assert!(matches!(w.refused(w.member(), Command::AccountSpendReset(by_id("nope"))), Rejected::Invalid { .. }));
    // Below its threshold: not spent, and said why.
    assert!(matches!(w.refused(w.member(), Command::AccountSpendReset(by_id("gem-1"))), Rejected::Conflict { .. }));

    // The hub spends only what the member armed.
    let by_hub = |id: &str| Command::HubResetSpend(by_id(id));
    assert!(matches!(w.hub(by_hub("all-1")), Err(Rejected::Conflict { .. })));
    // A thread or the member cannot send the hub's own spend.
    assert!(matches!(w.refused(w.member(), by_hub("all-1")), Rejected::HubOnly { .. }));
    let arm = Command::AccountSpendWhenBest(AccountSpendWhenBest { account: key.into(), reset_id: Some("all-1".into()), clears: String::new(), on: true });
    w.ok(w.member(), arm);
    assert!(row(&w).saved_resets[0].when_best && !row(&w).saved_resets[1].when_best);
    w.hub(by_hub("all-1")).unwrap();
    let spent = w.store.events_since(Revision::ZERO).unwrap();
    let spent = events_of(&spent, EventKind::AccountResetSpent);
    assert_eq!(spent.len(), 1);
    assert_eq!(spent[0].detail["reset_id"], "all-1");
    assert_eq!(spent[0].detail["by_hub"], true);
    let r = &row(&w).saved_resets[0];
    assert_eq!((r.left, r.usable, r.when_best), (0, false, false));
    // The other, by its id, by the member, once a reading says it can be.
    let mut spent_all = reset("all-1", "all", false);
    spent_all.left = 0;
    w.hub(read(vec![spent_all, reset("gem-1", "gemini", true)], w.now)).unwrap();
    w.ok(w.member(), Command::AccountSpendReset(by_id("gem-1")));
    assert_eq!(row(&w).saved_resets[1].left, 0);
}

/// What the hub learns of an account shows in its row, and a limit or a
/// lock that has an end is over when its end has passed.
#[test]
fn a_limit_with_an_end_is_over_when_its_end_has_passed() {
    let mut w = World::new();
    model(&mut w, "careful", None);
    model(&mut w, "quick", None);
    let key = "the team key";
    w.ok(
        w.member(),
        Command::AccountAdd(new_account(
            key,
            AccountKind::Key,
            "keys/team",
            &["careful", "quick"],
        )),
    );
    let locked = |model: &str, until: Millis| {
        learned(
            key,
            Learned::Locked {
                model: model.into(),
                until,
                cause: "too many requests".into(),
            },
        )
    };
    let lock = |model: &str, until: Millis| ModelLock {
        model: model.into(),
        until,
    };

    // It cannot serve one model for a while: a lock, one for each model,
    // the newest in place of the one before. The account itself is fine.
    w.hub(locked("careful", w.now + MINUTE)).unwrap();
    w.hub(locked("careful", w.now + 5 * MINUTE)).unwrap();
    w.hub(locked("quick", w.now + HOUR)).unwrap();
    let row = account(&w, key);
    assert_eq!(row.state, AccountState::Ok);
    assert_eq!(
        row.locks,
        vec![
            lock("careful", w.now + 5 * MINUTE),
            lock("quick", w.now + HOUR)
        ]
    );
    // A lock is gone when its end has passed.
    let until = w.now + HOUR;
    w.pass(6 * MINUTE);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::AccountStateSet).len(), 1);
    assert_eq!(account(&w, key).locks, vec![lock("quick", until)]);
    assert!(w.tick().is_empty(), "nothing more is due");

    // It is limited as a whole until a time: then it is back by itself.
    let limited = |until: Option<Millis>| {
        learned(
            key,
            Learned::Limited {
                until,
                cause: "the week's limit is used".into(),
            },
        )
    };
    w.hub(limited(Some(w.now + HOUR))).unwrap();
    let row = account(&w, key);
    assert_eq!(row.state, AccountState::Limited);
    assert_eq!(row.until, Some(w.now + HOUR));
    assert_eq!(row.cause.as_deref(), Some("the week's limit is used"));
    w.pass(HOUR);
    w.tick();
    let row = account(&w, key);
    assert_eq!(row.state, AccountState::Ok);
    assert_eq!((row.cause, row.until), (None, None));

    // Limited with no end known: a key's is lifted by the next tick, as
    // nothing reads a key's limits to say it is over (only an older
    // gateway set one); reading the provider says it is over at once.
    w.hub(limited(None)).unwrap();
    assert_eq!(account(&w, key).state, AccountState::Limited);
    w.tick();
    let row = account(&w, key);
    assert_eq!(row.state, AccountState::Ok);
    assert_eq!((row.cause, row.until), (None, None));
    w.hub(limited(None)).unwrap();
    assert_eq!(account(&w, key).state, AccountState::Limited);
    w.hub(Command::HubAccountRead(AccountRead {
        account: key.into(),
        plan: None,
        windows: None,
        saved_resets: None,
        back: true,
    }))
    .unwrap();
    assert_eq!(account(&w, key).state, AccountState::Ok);

    // A model's limit may have no end either.
    w.hub(Command::HubModelState(ModelStateSet {
        model: "careful".into(),
        state: ModelState::Limited { until: None },
    }))
    .unwrap();
    assert_eq!(
        model_row(&w, "careful").state,
        ModelState::Limited { until: None }
    );

    // A member switches it off and on, and warms it up. An
    // account that is off takes in nothing about limits.
    w.ok(w.member(), Command::AccountTurnOff(on(key)));
    assert!(skipped(&w.hub(limited(None)).unwrap()));
    assert_eq!(account(&w, key).state, AccountState::Off);
    assert!(skipped(&w.ok(w.member(), Command::AccountTurnOff(on(key)))));
    w.ok(w.member(), Command::AccountTurnOn(on(key)));
    assert_eq!(account(&w, key).state, AccountState::Ok);
    w.ok(
        w.member(),
        Command::AccountWarmUp(AccountWarmUp {
            account: key.into(),
            on: true,
        }),
    );
    assert!(account(&w, key).warm_up);
}

/// A subscription's limit with no end is not lifted by time: reading its
/// usage says when it is over. Only a key's is (an older gateway's, that
/// nothing would ever read as over), and a key's limit with an end still
/// to come stays until then.
#[test]
fn only_a_keys_limit_with_no_end_is_lifted_by_time() {
    let mut w = World::new();
    model(&mut w, "careful", None);
    let plan = "the shared plan";
    let key = "the team key";
    w.ok(w.member(), Command::AccountAdd(new_account(plan, AccountKind::SignIn, "keys/plan", &["careful"])));
    w.ok(w.member(), Command::AccountAdd(new_account(key, AccountKind::Key, "keys/team", &["careful"])));
    let limited = |name: &str, until: Option<Millis>| learned(name, Learned::Limited { until, cause: "the provider answered 402".into() });
    w.hub(limited(plan, None)).unwrap();
    let later = w.now + DAY;
    w.hub(limited(key, Some(later))).unwrap();
    assert_eq!(account(&w, plan).state, AccountState::Limited);
    assert_eq!(account(&w, key).state, AccountState::Limited);
    w.pass(3 * HOUR);
    assert!(w.tick().iter().all(|e| e.kind != EventKind::AccountStateSet), "nothing is due");
    let row = account(&w, plan);
    assert_eq!((row.state, row.until), (AccountState::Limited, None), "a subscription's stays limited");
    let row = account(&w, key);
    assert_eq!((row.state, row.until), (AccountState::Limited, Some(later)), "a key's with an end to come stays");
    // The key's with no end: lifted at the next tick, the subscription's not.
    w.hub(limited(key, None)).unwrap();
    let ticked = w.tick();
    let set = events_of(&ticked, EventKind::AccountStateSet);
    assert_eq!(set.len(), 1, "{set:?}");
    assert_eq!(set[0].row.id, key);
    assert_eq!(account(&w, key).state, AccountState::Ok);
    assert_eq!(account(&w, plan).state, AccountState::Limited);
}

/// A leased account's limit with no end is lifted by time as a key's is:
/// nothing reads a leased account's limits either, so an older gateway's
/// untimed 402 limit would hold for good. A subscription's own stays.
#[test]
fn a_leased_accounts_limit_with_no_end_is_lifted_by_time() {
    let mut w = World::new();
    w.harness("antigravity");
    w.hub(Command::HubAntigravityBroker(AntigravityBroker {
        on: true,
        models: [("gemini-4-neon-high".to_owned(), "gemini-4-neon-high(high)".to_owned())].into(),
        efforts: Default::default(),
    }))
    .unwrap();
    let leased = "pill-router-antigravity";
    let row = account(&w, leased);
    assert!(row.leased && row.kind == AccountKind::SignIn && row.api.is_none(), "{row:?}");
    model(&mut w, "careful", None);
    let plan = "the shared plan";
    w.ok(w.member(), Command::AccountAdd(new_account(plan, AccountKind::SignIn, "keys/plan", &["careful"])));
    for name in [leased, plan] {
        w.hub(learned(name, Learned::Limited { until: None, cause: "the provider answered 402".into() })).unwrap();
        assert_eq!(account(&w, name).state, AccountState::Limited, "{name}");
    }
    let ticked = w.tick();
    let set = events_of(&ticked, EventKind::AccountStateSet);
    assert_eq!(set.len(), 1, "{set:?}");
    assert_eq!(set[0].row.id, leased);
    let row = account(&w, leased);
    assert_eq!((row.state, row.cause, row.until), (AccountState::Ok, None, None));
    let row = account(&w, plan);
    assert_eq!((row.state, row.until), (AccountState::Limited, None), "a subscription's stays limited");
}

/// A harness is added before anything names it, and stays while
/// anything does.
#[test]
fn an_agent_harness_is_added_before_anything_names_it() {
    let mut w = World::new();
    let worker = w.thread(None, "The figures");
    let harness = |w: &World| w.store.find::<Harness>("the first harness").unwrap();
    let add = |version: &str| {
        Command::HarnessAdd(HarnessAdd {
            name: "the first harness".into(),
            icon: Some("pictures/first.png".into()),
            version: version.into(),
            from: "its maker's site".into(),
            settings: BTreeMap::from([("wait".to_owned(), "120".to_owned())]),
            available: false,
        })
    };

    // Harnesses are a member's alone: a thread's is asked of him first.
    let asked = w.ok(World::agent(&worker), add("1.4"));
    assert!(
        matches!(asked.output, Output::Raised { .. }),
        "{:?}",
        asked.output
    );
    assert!(harness(&w).is_none());
    assert!(matches!(
        w.refused(w.member(), add(" ")),
        Rejected::Invalid { .. }
    ));
    w.ok(w.member(), add("1.4"));
    let row = harness(&w).unwrap();
    // The picture is a file the hub keeps: the row holds where.
    assert_eq!(row.icon.as_deref(), Some("pictures/first.png"));
    assert_eq!(row.version, "1.4");
    assert_eq!(row.settings.get("wait").map(String::as_str), Some("120"));
    assert!(matches!(
        w.refused(w.member(), add("1.4")),
        Rejected::Exists { .. }
    ));

    // Its picture and the version every node should have are changed.
    let icon = |icon: Option<&str>| {
        Command::HarnessSetIcon(HarnessSetIcon {
            harness: "the first harness".into(),
            icon: icon.map(str::to_owned),
        })
    };
    w.ok(w.member(), icon(None));
    assert_eq!(harness(&w).unwrap().icon, None);
    w.ok(w.member(), icon(Some("pictures/new.png")));
    assert_eq!(
        harness(&w).unwrap().icon.as_deref(),
        Some("pictures/new.png")
    );
    let version = |version: &str| {
        Command::HarnessSetVersion(HarnessSetVersion {
            harness: "the first harness".into(),
            version: version.into(),
        })
    };
    w.ok(w.member(), version("1.5"));
    assert_eq!(harness(&w).unwrap().version, "1.5");
    assert!(skipped(&w.ok(w.member(), version("1.5"))));

    // A role runs in it: it is not removed, and is told which role. A
    // model that has a name for it, and no other harness, goes with it.
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: "careful".into(),
            names: ModelNames {
                harnesses: vec![HarnessName {
                    harness: "the first harness".into(),
                    name: "careful-large".into(),
                }],
                providers: Vec::new(),
            },
            efforts: Vec::new(),
            accounts: Vec::new(),
        }),
    );
    let drafting = w.role("drafting", |role| {
        role.harness = Some("the first harness".into());
    });
    let checking = w.role("checking", |role| {
        role.model = Some("careful".into());
    });
    let remove = || {
        Command::HarnessRemove(OnHarness {
            harness: "the first harness".into(),
        })
    };
    let refused = w.refused(w.member(), remove());
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    let why = refused.to_string();
    assert!(why.contains("the role `drafting`") && !why.contains("the model"), "{why}");
    w.ok(
        w.member(),
        Command::RoleRemove(OnRole {
            role: drafting.clone(),
        }),
    );
    w.ok(w.member(), remove());
    assert!(harness(&w).is_none());
    // The model only it ran is gone, and the role that ran on it now names
    // no model (it runs on the default): no dead model is left named.
    assert!(w.store.find::<Model>("careful").unwrap().is_none());
    let role = w.store.find::<Role>(checking.as_str()).unwrap().unwrap();
    assert_eq!(role.model, None);
    assert!(matches!(
        w.refused(w.member(), remove()),
        Rejected::NotFound { .. }
    ));
}

/// A harness shipped as a default is only available: setup offers it, and
/// nothing runs in it until a member adds it, which keeps its settings.
#[test]
fn a_harness_shipped_as_a_default_is_available_until_a_member_adds_it() {
    let mut w = World::new();
    let shipped = |w: &World| w.store.find::<Harness>("shipped").unwrap().unwrap();
    let add = |available: bool, settings: &[(&str, &str)]| {
        Command::HarnessAdd(HarnessAdd {
            name: "shipped".into(),
            icon: available.then(|| "pictures/shipped.png".to_owned()),
            version: "2".into(),
            from: if available {
                "its defaults".into()
            } else {
                String::new()
            },
            settings: settings
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
                .collect(),
            available,
        })
    };
    w.ok(
        w.member(),
        add(true, &[("wait", "120"), ("env.QUIET", "1")]),
    );
    let row = shipped(&w);
    assert_eq!(row.state, HarnessStatus::Available);
    // Shipped twice is still one row.
    assert!(matches!(
        w.refused(w.member(), add(true, &[])),
        Rejected::Exists { .. }
    ));

    // Nothing runs in it: no role, no fallback, no thread names it.
    let refused = w.refused(
        Actor::Hub,
        Command::RoleCreate(RoleCreate {
            stuck_if_silent: None,
            id: None,
            scope: Scope::Workspace,
            name: "on the shipped one".into(),
            model: None,
            harness: Some("shipped".into()),
            effort: None,
            fallbacks: Vec::new(),
            picks_up: PicksUp::default(),
            may_decide: Vec::new(),
            may_use: MayUse::default(),
            drafts_outward: false,
            asks_first: None,
            at_once: None,
            compact: Compact::default(),
            text: String::new(),
            auto_dispatch: None,
            reads_only: false,
            target: None,
            context_window: None,
            auto_compact_cold_over: None,
            auto_rotate_over: None,
            prompt_cache_ttl: None,
            speed: None,
            source: None,
        }),
    );
    assert!(
        refused.to_string().contains("available but not added"),
        "{refused}"
    );
    let mut thread = new_thread(None, "On the shipped one");
    thread.harness = Some("shipped".into());
    assert!(matches!(
        w.refused(w.member(), Command::ThreadCreate(thread.clone())),
        Rejected::Invalid { .. }
    ));
    // A model may have a name in it: naming runs nothing.
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: "steady".into(),
            names: ModelNames {
                harnesses: vec![HarnessName {
                    harness: "shipped".into(),
                    name: "steady-1".into(),
                }],
                providers: Vec::new(),
            },
            efforts: Vec::new(),
            accounts: Vec::new(),
        }),
    );

    // A member adds it: the same row, added, its settings beneath his.
    w.ok(w.member(), add(false, &[("wait", "300")]));
    let row = shipped(&w);
    assert_eq!(row.state, HarnessStatus::Added);
    assert_eq!(row.settings.get("wait").map(String::as_str), Some("300"));
    assert_eq!(row.settings.get("env.QUIET").map(String::as_str), Some("1"));
    assert_eq!(row.icon.as_deref(), Some("pictures/shipped.png"));
    assert_eq!(row.from, "its defaults");
    assert!(matches!(
        w.refused(w.member(), add(false, &[])),
        Rejected::Exists { .. }
    ));
    w.ok(w.member(), Command::ThreadCreate(thread));
}

/// A subscription of Antigravity or Gemini goes through the hub like every
/// other account: none is held by a harness on a node.
#[test]
fn an_antigravity_or_gemini_subscription_goes_through_the_hub() {
    let mut w = World::new();
    let laptop: NodeId = made(&w.ok(
        w.member(),
        Command::NodePair(NodePair { id: None, name: "My laptop".into(), public_key: format!("sha256:{}", "7a".repeat(32)) }),
    ));
    let subscription = |name: &str, serves: Serves| {
        Command::AccountAdd(AccountAdd {
            name: name.into(),
            provider: "google".into(),
            kind: AccountKind::SignIn,
            plan: "Pro".into(),
            format: "openai".into(),
            address: "https://cloudcode-pa.googleapis.com".into(),
            credential: String::new(),
            key_in: None,
            models: BTreeMap::new(),
            billed_by_use: false,
            serves,
            key: None,
        })
    };
    let refused = w.refused(w.member(), subscription("On the laptop", Serves::OwnTurns { node: laptop.clone(), harness: "antigravity".into() }));
    assert!(refused.to_string().contains("every account goes through the hub"), "{refused}");
    w.ok(w.member(), subscription("Antigravity Pro", Serves::Any));
    let row = w.store.find::<Account>("Antigravity Pro").unwrap().unwrap();
    assert_eq!(row.serves, Serves::Any);
    // One sign-in per provider: a second is refused, and says which to sign in again.
    let second = w.refused(w.member(), subscription("Gemini Pro", Serves::Any));
    assert!(matches!(second, Rejected::Conflict { .. }) && second.to_string().contains("Antigravity Pro"), "{second}");
}

/// A harness has one account or one API provider: a provider has one
/// sign-in, `harness.set_auth` picks between the two, and an API provider
/// serves exactly the harnesses whose auth it is.
#[test]
fn a_harness_runs_on_one_account_or_one_api_provider() {
    let mut w = World::new();
    model(&mut w, "careful", None);
    let claude = AccountAdd { provider: "claude".into(), ..new_account("claude", AccountKind::SignIn, "", &["careful"]) };
    w.ok(w.member(), Command::AccountAdd(claude.clone()));
    // Another sign-in of the same provider, under another name or an older one of its names: refused.
    let again = AccountAdd { name: "claude two".into(), provider: "anthropic".into(), ..claude.clone() };
    assert!(matches!(w.refused(w.member(), Command::AccountAdd(again)), Rejected::Conflict { .. }));
    // A key with the same provider name is not a sign-in: allowed.
    let key = AccountAdd { name: "router".into(), provider: "claude".into(), ..new_account("router", AccountKind::Key, "keys/router", &["careful"]) };
    w.ok(w.member(), Command::AccountAdd(key));
    let routing = |w: &World| w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().routing;
    let set = |harness: &str, mode: pill_proto::AuthMode, provider: Option<&str>| {
        Command::HarnessSetAuth(HarnessSetAuth { harness: harness.into(), mode, provider: provider.map(str::to_owned) })
    };
    // Claude Code on the router (an Anthropic-wire key), then back on its account.
    w.ok(w.member(), set("Claude Code", pill_proto::AuthMode::Api, Some("router")));
    assert_eq!(routing(&w).harnesses.get("claude-code").and_then(|a| a.provider.as_deref()), Some("router"));
    let view = |w: &World| w.store.accounts().unwrap().into_iter().find(|v| v.name == "router").unwrap();
    assert!(view(&w).only_harnesses && view(&w).harnesses.contains(&"claude-code".to_owned()));
    let signed = |w: &World| w.store.accounts().unwrap().into_iter().find(|v| v.name == "claude").unwrap();
    // Claude Code runs on the router now: no harness runs on the sign-in,
    // so its models are not kept up by it.
    assert!(signed(&w).only_harnesses && signed(&w).harnesses.is_empty(), "{:?}", signed(&w).harnesses);
    // The same again changes nothing.
    assert!(matches!(w.ok(w.member(), set("claude-code", pill_proto::AuthMode::Api, Some("router"))).output, Output::Skipped { .. }));
    w.ok(w.member(), set("claude-code", pill_proto::AuthMode::Account, None));
    assert!(!view(&w).harnesses.contains(&"claude-code".to_owned()));
    // Back on its account: Claude Code runs on the sign-in (the gateway
    // still sends it nothing; `serves_harness` refuses any sign-in).
    assert_eq!(signed(&w).harnesses, vec!["claude-code".to_owned()]);
    assert!(signed(&w).only_harnesses);
    // Refused: an API-only harness (Pi) on an account; a sign-in as a provider; a provider that is not there;
    // a provider of the other wire; Antigravity on a provider that speaks no Gemini. OpenCode is an
    // account harness now: its own sign-in may be chosen.
    for (harness, mode, provider) in [
        ("pi", pill_proto::AuthMode::Account, None),
        ("opencode", pill_proto::AuthMode::Api, Some("claude")),
        ("opencode", pill_proto::AuthMode::Api, Some("nowhere")),
        ("codex", pill_proto::AuthMode::Api, Some("router")),
        ("antigravity", pill_proto::AuthMode::Api, Some("router")),
        ("opencode", pill_proto::AuthMode::Api, None),
    ] {
        assert!(matches!(w.refused(w.member(), set(harness, mode, provider)), Rejected::Invalid { .. }), "{harness} {mode:?} {provider:?}");
    }
    // OpenCode and Claude Code on the router. Removing the router leaves
    // both in API mode with no provider: Claude Code is never moved to its
    // signed-in account behind the member's back.
    w.ok(w.member(), set("opencode", pill_proto::AuthMode::Api, Some("router")));
    w.ok(w.member(), set("claude-code", pill_proto::AuthMode::Api, Some("router")));
    w.ok(w.member(), Command::AccountRemove(OnAccount { account: "router".into() }));
    let unrouted = pill_proto::api::HarnessAuth { mode: pill_proto::AuthMode::Api, provider: None };
    assert_eq!(routing(&w).harnesses.get("opencode"), Some(&unrouted));
    assert_eq!(routing(&w).harnesses.get("claude-code"), Some(&unrouted));
    let accounts: Vec<Account> = w.store.all::<Account>().unwrap();
    assert_eq!(pill_proto::api::harness_auth("claude-code", &routing(&w), &accounts), pill_proto::api::EffectiveAuth::Api { provider: None });
    // Routing between accounts is no command any more.
    for gone in ["account.set_order", "account.set_cap", "account.prioritize_unlock", "workspace.set_routing", "workspace.set_api_routing"] {
        assert!(!pill_proto::COMMAND_NAMES.contains(&gone), "{gone}");
    }
}

/// What was handed in and never answered (the hub went down meanwhile)
/// does not wait for good: it ends as failed, saying so, and a sign-in
/// started again takes its place before or after.
#[test]
fn a_sign_in_never_answered_ends_and_can_be_started_again() {
    let mut w = World::new();
    model(&mut w, "careful", None);
    let plan = "the shared plan";
    w.ok(
        w.member(),
        Command::AccountAdd(new_account(plan, AccountKind::SignIn, "", &["careful"])),
    );
    w.ok(w.member(), start(plan));
    w.ok(w.member(), pasted(plan, "a token"));
    assert_eq!(sign_in_of(&w, plan).state, SignInState::Checking);
    // Started again while it is with the provider: it takes its place.
    w.ok(w.member(), start(plan));
    assert_eq!(sign_in_of(&w, plan).state, SignInState::Waiting);
    w.ok(w.member(), pasted(plan, "a token"));

    w.pass(4 * MINUTE);
    w.tick();
    assert_eq!(sign_in_of(&w, plan).state, SignInState::Checking, "not before its time");
    w.pass(2 * MINUTE);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::SignInEnded).len(), 1);
    let row = sign_in_of(&w, plan);
    assert_eq!(row.state, SignInState::Failed);
    assert!(row.cause.as_deref().is_some_and(|c| c.contains("sign in again")), "{:?}", row.cause);
    // A late answer changes nothing.
    assert!(skipped(&w.hub(signed_in(plan, "sign-ins/late")).unwrap()));
    // And it is signed in again from the start.
    w.ok(w.member(), start(plan));
    w.ok(w.member(), pasted(plan, "a token"));
    w.hub(signed_in(plan, "sign-ins/shared")).unwrap();
    assert_eq!(sign_in_of(&w, plan).state, SignInState::Done);
}
