//! The name, maker and version its Windows program carries
//! (`../win_versioninfo.rs`).

include!("../build_version.rs");
include!("../win_versioninfo.rs");

fn main() {
    embed_windows_version(&["pill-sandbox-instabox"]);
}
