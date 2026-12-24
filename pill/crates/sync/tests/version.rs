//! The version of the frames a client and the hub agree on: the highest
//! both speak, the features both have, what the hub offers unasked, and the
//! app's version said in the welcome. A client from before ranges is welcomed as it was; one whose
//! range the hub's does not meet is refused, saying why.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ByeWhy, Hello, CLIENT_VERSION};

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_client_from_before_ranges_is_welcomed_at_its_one_version() {
    let hub = Hub::start(quick()).await;
    let mut old = Client::dial(hub.addr, hello("owner")).await;
    old.catch_up().await;
    let welcome = old.welcomed.clone().expect("welcomed");
    assert_eq!(welcome.version, Some(1));
    assert!(welcome.features.is_empty(), "it said no features: {:?}", welcome.features);
    assert_eq!(welcome.hub_key, None, "a feed told no key says none");
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn overlapping_ranges_take_the_highest_common_version_and_the_shared_features() {
    let config = pill_sync::Config { app_version: Some("2.0.0+abc".into()), hub_key: Some("hpk_0123456789abcdef0123".into()), ..quick() };
    let hub = Hub::start(config).await;
    let said = Hello {
        token: "owner".into(),
        version: Some(CLIENT_VERSION + 3),
        min_version: Some(1),
        max_version: Some(CLIENT_VERSION + 3),
        features: vec!["app_version".into(), "a_later_feature".into()],
        ..Hello::default()
    };
    let mut client = Client::dial(hub.addr, said).await;
    client.catch_up().await;
    let welcome = client.welcomed.clone().expect("welcomed");
    assert_eq!(welcome.version, Some(CLIENT_VERSION));
    assert_eq!(welcome.features, ["app_version"]);
    assert_eq!(welcome.app_version.as_deref(), Some("2.0.0+abc"));
    assert_eq!(welcome.hub_key.as_deref(), Some("hpk_0123456789abcdef0123"), "which hub this is, in every welcome");
    hub.stop();
}

/// What the hub offers its screens is said to every client, whatever its
/// hello named, after the features both have and each once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_the_hub_offers_is_said_to_every_client_unasked() {
    let offered = vec!["feat:one".to_owned(), "feat:two".to_owned(), "feat:one".to_owned()];
    let hub = Hub::start(pill_sync::Config { advertised_features: offered, ..quick() }).await;
    for (said, welcomed) in [
        // A client from before features, and one that names only the frames'.
        (vec![], vec!["feat:one", "feat:two"]),
        (vec!["app_version", "a_later_feature"], vec!["app_version", "feat:one", "feat:two"]),
        // Naming one gets a client nothing the hub does not offer.
        (vec!["feat:two", "feat:three"], vec!["feat:one", "feat:two"]),
    ] {
        let hello = Hello { token: "owner".into(), features: said.iter().map(|f| (*f).to_owned()).collect(), ..Hello::default() };
        let mut client = Client::dial(hub.addr, hello).await;
        client.catch_up().await;
        assert_eq!(client.welcomed.clone().expect("welcomed").features, welcomed, "said {said:?}");
    }
    hub.stop();
}

/// A feature of the frames is only ever agreed with the client: one put
/// among what the hub offers is not said, and switches nothing on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_feature_of_the_frames_is_never_offered_unasked() {
    use pill_proto::client::{CLIENT_FEATURES, WORKING_SET_FEATURE};
    let mut offered: Vec<String> = CLIENT_FEATURES.iter().map(|f| (*f).to_owned()).collect();
    offered.extend(["feature:one".to_owned(), "feat".to_owned(), "feat:one".to_owned()]);
    let hub = Hub::start(pill_sync::Config { advertised_features: offered, ..quick() }).await;
    for (said, welcomed) in [(vec![], vec!["feat:one"]), (vec![WORKING_SET_FEATURE], vec![WORKING_SET_FEATURE, "feat:one"])] {
        let hello = Hello { token: "owner".into(), features: said.iter().map(|f| (*f).to_owned()).collect(), ..Hello::default() };
        let mut client = Client::dial(hub.addr, hello).await;
        client.read_for(Duration::from_secs(1)).await;
        assert_eq!(client.welcomed.clone().expect("welcomed").features, welcomed, "said {said:?}");
    }
    hub.stop();
}

/// A hub that offers nothing says nothing, even to a client that names it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hub_that_offers_nothing_says_only_what_both_have() {
    assert!(pill_sync::Config::default().advertised_features.is_empty());
    let hub = Hub::start(quick()).await;
    let hello = Hello { token: "owner".into(), features: vec!["feat:one".into(), "app_version".into()], ..Hello::default() };
    let mut client = Client::dial(hub.addr, hello).await;
    client.catch_up().await;
    assert_eq!(client.welcomed.clone().expect("welcomed").features, ["app_version"]);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ranges_that_do_not_meet_are_refused_naming_both() {
    let hub = Hub::start(quick()).await;
    for (min, max, word) in [(CLIENT_VERSION + 1, CLIENT_VERSION + 4, "too new"), (0, 0, "too old")] {
        let said = Hello { token: "owner".into(), version: Some(max), min_version: Some(min), max_version: Some(max), ..Hello::default() };
        let mut client = Client::dial(hub.addr, said).await;
        client.read_for(Duration::from_secs(2)).await;
        let bye = client.bye.clone().unwrap_or_else(|| panic!("no goodbye for {min}-{max}"));
        assert_eq!(bye.why, ByeWhy::Protocol);
        assert!(bye.reason.contains(word) && bye.reason.contains("no version of the frames in common"), "{}", bye.reason);
        assert!(client.welcomed.is_none() && client.closed);
    }
    hub.stop();
}
