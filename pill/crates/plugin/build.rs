//! The version this build reports: `PILL_BUILD_VERSION` when given (a
//! Redpill build's `0.1.1-redpill.1`), else the crate's own
//! (`../build_version.rs`), which its Windows programs carry too
//! (`../win_versioninfo.rs`).

include!("../build_version.rs");
include!("../win_versioninfo.rs");

fn main() {
    stamp_build_version();
    embed_windows_version(&[
        "pill",
        "pill-sendblue",
        "pill-linq",
        "pill-photon",
        "pill-whatsapp",
        "pill-telegram",
        "pill-zoho-cliq",
        "pill-dropbox-sign",
        "pill-quickbooks",
    ]);
}
