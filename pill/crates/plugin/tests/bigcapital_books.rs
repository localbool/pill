//! Bigcapital (`dev.pill.bigcapital`, INT-4C-2): Pill's own Apache-2.0
//! client for a self-hosted Bigcapital, `pill-bigcapital` 0.1.0 from PyPI.
//! Reads run at read-only, drafts at standard; no level runs a delete,
//! edit, void or reopen, because the client has none.

use std::collections::BTreeMap;
use std::path::Path;

use pill_plugin::installer::{build_package_install_argv, check_install_spec, InstallPlan, InstallStrategy, PlatformTarget};
use pill_plugin::integration::{self as integ, CapabilityTier, IntegrationCategory, IntegrationManifest};
use pill_plugin::runner::check_blocked_subcommands;

const INSTALL_DIR: &str = "/opt/pill/installs/dev.pill.bigcapital/0.1.0";

fn strings(words: &[&str]) -> Vec<String> {
    words.iter().map(|w| w.to_string()).collect()
}

fn load() -> IntegrationManifest {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/bigcapital/pill-plugin.json");
    let text = std::fs::read_to_string(&path).unwrap();
    IntegrationManifest::from_json(&text).unwrap_or_else(|err| panic!("bigcapital: {err}"))
}

const READS: &[&[&str]] = &[
    &["whoami"],
    &["accounts", "list"],
    &["accounts", "get", "1000"],
    &["reports", "trial-balance", "--from", "2026-01-01", "--to", "2026-12-31", "--basis", "accrual"],
    &["reports", "balance-sheet", "--to", "2026-12-31"],
    &["reports", "profit-loss", "--from", "2026-01-01", "--to", "2026-12-31"],
    &["reports", "general-ledger", "--account", "1000"],
    &["reports", "journal"],
    &["journals", "list", "--page", "1", "--page-size", "20"],
    &["journals", "get", "7"],
    &["invoices", "list"],
    &["invoices", "get", "3"],
    &["bills", "list"],
    &["bills", "get", "4"],
    &["customers", "list"],
    &["customers", "get", "5"],
    &["vendors", "list"],
    &["vendors", "get", "6"],
];

const DRAFTS: &[&[&str]] = &[
    &["journals", "create", "--date", "2026-12-01", "--entry", "12:250.00:", "--entry", "45::250.00", "--dry-run"],
    &["journals", "publish", "8"],
    &["invoices", "create", "--data", "{\"customerId\": 1}"],
    &["bills", "create", "--data", "{\"vendorId\": 1}"],
];

#[test]
fn bigcapital_installs_the_published_client_alone() {
    let bigcapital = load();
    assert_eq!(bigcapital.check(None, true), Ok(()));
    assert_eq!((bigcapital.id.as_str(), bigcapital.name.as_str(), bigcapital.display()), ("dev.pill.bigcapital", "Bigcapital", "Bigcapital"));
    assert_eq!((bigcapital.category, bigcapital.subcategory.as_deref()), (IntegrationCategory::BusinessFinance, Some("accounting_finance")));
    let summary = bigcapital.summary.as_deref().unwrap();
    assert!(summary.chars().count() <= integ::BUILT_IN_SUMMARY_MOST, "{summary}");
    // Pill's own client: no Bigcapital (AGPL) code, published from its repository's tags.
    assert_eq!((bigcapital.upstream_repo.as_deref(), bigcapital.binary_name.as_deref(), bigcapital.license.as_str()), (Some("https://github.com/pill-tech/pill-bigcapital"), Some("bigcapital"), "Apache-2.0"));
    let install = bigcapital.install.as_ref().unwrap();
    assert_eq!((install.strategy, install.package_spec.as_deref(), install.version.as_deref(), install.no_auto_update), (InstallStrategy::Uv, Some("pill-bigcapital"), Some("0.1.0"), true));
    assert!(install.constraints.is_empty() && !install.allow_scripts && install.git_url.is_none(), "no dependencies to bound, wheels only, PyPI only");
    assert_eq!(check_install_spec(install), Vec::<String>::new());
    let InstallPlan::Command { argv, files, .. } = build_package_install_argv(install, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
    assert_eq!(argv, strings(&["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build", "pill-bigcapital==0.1.0"]));
    assert!(files.is_empty());
}

#[test]
fn bigcapital_reads_at_read_only_and_drafts_only_at_standard() {
    let bigcapital = load();
    let runtime = &bigcapital.runtime;
    assert_eq!(runtime.mode, integ::RuntimeMode::Cli);
    assert_eq!(runtime.command(), "bigcapital");
    assert!(runtime.args.is_empty());
    assert_eq!(runtime.capability_tiers, vec![CapabilityTier::ReadOnly, CapabilityTier::Standard]);
    assert_eq!(runtime.execution_locality, integ::ExecutionLocality::AnyNode);
    // The member's books: other machines reach it only by the owner's switch.
    assert_eq!(runtime.proxy_allowed, None);
    for argv in READS {
        let argv = strings(argv);
        assert!(runtime.tier_allows(CapabilityTier::ReadOnly, &argv), "{argv:?} at read-only");
        assert!(runtime.tier_allows(CapabilityTier::Standard, &argv), "{argv:?} at standard");
        assert!(check_blocked_subcommands(&bigcapital, &argv).is_ok(), "{argv:?}");
    }
    for argv in DRAFTS {
        let argv = strings(argv);
        assert!(!runtime.tier_allows(CapabilityTier::ReadOnly, &argv), "{argv:?} is refused at read-only");
        assert!(runtime.tier_allows(CapabilityTier::Standard, &argv), "{argv:?} at standard");
    }
    // Nothing the client lacks is granted at any level, nor a subcommand
    // reached past a flag that takes a value.
    for argv in [
        &["journals", "delete", "7"][..],
        &["journals", "edit", "7"],
        &["invoices", "void", "3"],
        &["accounts", "create"],
        &["--compact", "journals", "create"],
        &["reports"],
        &["help"],
    ] {
        let argv = strings(argv);
        assert!(!runtime.tier_allows(CapabilityTier::ReadOnly, &argv), "{argv:?} at read-only");
        assert!(!runtime.tier_allows(CapabilityTier::Standard, &argv), "{argv:?} at standard");
    }
}

#[test]
fn bigcapital_signs_in_with_an_address_and_a_sealed_key() {
    let bigcapital = load();
    assert_eq!(bigcapital.auth.flow, Some(integ::AuthFlow::ApiKeyGuided));
    assert_eq!(bigcapital.auth.test_args, strings(&["whoami"]), "setup reads the organization: a wrong address or key shows at once");
    assert_eq!(bigcapital.secret_envs(), std::collections::BTreeSet::from(["BIGCAPITAL_API_KEY".to_string()]));
    assert_eq!(bigcapital.field_envs(), std::collections::BTreeSet::from(["BIGCAPITAL_URL".to_string(), "BIGCAPITAL_ORGANIZATION_ID".to_string()]));
    assert!(bigcapital.profile_spec().multi_profile, "one profile per Bigcapital organization");
    // The address is the member's own: no vendor host is named ahead of time.
    assert!(bigcapital.permissions.network.is_empty());
    let hints = &bigcapital.agent_hints;
    let notes = hints.safety_notes.join("\n");
    for words in ["--dry-run", "drafts", "debits and credits differ", "no delete", "numeric id from accounts list"] {
        assert!(notes.to_lowercase().contains(&words.to_lowercase()), "a safety note says {words:?}: {notes}");
    }
    for example in &hints.quick_examples {
        let argv: Vec<String> = example.split_whitespace().skip(1).map(str::to_string).collect();
        assert!(bigcapital.runtime.tier_allows(CapabilityTier::Standard, &argv), "{example}");
    }
}

/// The address is Pill's `url` field, held to `https://` by the profile
/// check the hub and the app run: the copy says so, and points a
/// plain-http server (the Docker guide's `http://<IP-ADDRESS>:8000`) to a
/// reverse proxy or `tailscale serve`.
#[test]
fn bigcapital_takes_an_https_address_alone() {
    let bigcapital = load();
    let field = bigcapital.auth.fields.iter().find(|field| field.env.as_deref() == Some("BIGCAPITAL_URL")).expect("the address field");
    assert_eq!(field.name, "server");
    let with = |url: &str| BTreeMap::from([(field.name.clone(), url.to_string())]);
    for url in ["https://books.example.com", "https://books.tail.ts.net", "https://books.your-tailnet.ts.net:8443", "https://100.101.102.103"] {
        assert_eq!(bigcapital.check_profile_fields(None, &with(url)), Ok(()), "{url}");
    }
    for url in ["http://100.64.0.1:8000", "http://127.0.0.1:8000", "http://localhost:8000", "http://books.tail.ts.net", "ftp://books.example.com", "https://user@books.example.com"] {
        assert!(bigcapital.check_profile_fields(None, &with(url)).is_err(), "{url} is refused");
    }
    assert!(bigcapital.check_profile_fields(None, &BTreeMap::new()).is_err(), "the address is required");
    // What the member reads says https, and never promises plain http.
    let tips: Vec<&str> = bigcapital.tips.iter().map(|tip| tip.text.as_str()).collect();
    let copy = [bigcapital.setup_note.as_deref().unwrap_or(""), field.hint.as_deref().unwrap_or(""), &tips.join(" ")].join(" ");
    assert!(copy.contains("https://") && copy.contains("tailscale serve"), "{copy}");
    assert!(!copy.contains("plain http is also accepted"), "{copy}");
}
