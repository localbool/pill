//! The version this build reports: `PILL_BUILD_VERSION` when given (a
//! Redpill build's `0.1.1-redpill.1`), else the crate's own
//! (`../build_version.rs`).

include!("../build_version.rs");

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    stamp_build_version();
}
