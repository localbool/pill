// The version a build reports, shared by the build scripts of `pill-hub`,
// `pill-node` and `pill` (each `include!`s this file), and, for the version
// its Windows program carries alone (`win_versioninfo.rs`), those of every
// other program Pill ships.
//
// `PILL_BUILD_VERSION` (an optional leading `v` dropped) stamps a build with
// a version of its own, e.g. a Redpill dogfood build `0.1.1-redpill.1`,
// without editing `Cargo.toml`. Unset or empty, the crate's own version, as
// before. Gives the crate:
//
// - `PILL_STAMPED_VERSION`: the version to report, always set.
// - `PILL_BUILD_VERSION_SET`: `1` when `PILL_BUILD_VERSION` gave it, else
//   empty.
//
// A `PILL_BUILD_VERSION` that is no `MAJOR.MINOR.PATCH[-pre]` fails the
// build: a binary never reports a version releases cannot read. Build
// metadata (`+…`) is refused too; the hub adds its commit itself.

#[allow(dead_code)] // for the crates that report it
fn stamp_build_version() {
    println!("cargo:rerun-if-changed=../build_version.rs");
    let version = build_version();
    let given = std::env::var("PILL_BUILD_VERSION").is_ok_and(|raw| !raw.is_empty());
    println!("cargo:rustc-env=PILL_STAMPED_VERSION={version}");
    println!("cargo:rustc-env=PILL_BUILD_VERSION_SET={}", if given { "1" } else { "" });
}

/// The version itself, and no more: built again when `PILL_BUILD_VERSION` changes.
fn build_version() -> String {
    println!("cargo:rerun-if-env-changed=PILL_BUILD_VERSION");
    let raw = std::env::var("PILL_BUILD_VERSION").unwrap_or_default();
    // Unset or empty: the crate's own. Anything else is the whole version,
    // as `build-release.sh` and `pill-deploy` take it: no space around it,
    // a leading `v` dropped (and `v` alone is no version).
    let given = raw.strip_prefix('v').unwrap_or(&raw);
    if raw.is_empty() {
        std::env::var("CARGO_PKG_VERSION").expect("cargo sets CARGO_PKG_VERSION")
    } else {
        if !is_build_version(given) {
            panic!("PILL_BUILD_VERSION `{raw}` is not MAJOR.MINOR.PATCH with an optional -pre (no +build, no spaces, parts within u64)");
        }
        given.to_owned()
    }
}

/// `MAJOR.MINOR.PATCH`, each part digits within u64 (as
/// `pill_release::Version::parse` reads them), and an optional `-pre` of
/// dot-separated identifiers, each non-empty `[0-9A-Za-z-]`, a numeric one
/// with no leading zero (`rc.01`, which releases refuse).
fn is_build_version(text: &str) -> bool {
    let (core, pre) = match text.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (text, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    let core_ok = parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u64>().is_ok());
    let numeric_with_zero = |id: &str| id.len() > 1 && id.starts_with('0') && id.bytes().all(|b| b.is_ascii_digit());
    let pre_ok = pre.is_none_or(|p| !p.is_empty() && p.split('.').all(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') && !numeric_with_zero(id)));
    core_ok && pre_ok
}
