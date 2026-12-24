//! The namespaced vault names synced items are kept under: the provider's
//! prefix, the vault for a manager whose vaults are named apart (1Password),
//! and the item's label as a slug (`apw/github`, `1p/work/github`). The
//! prefixes are none a name kept by hand may take
//! (`pill_proto::vault::synced_name`), so a synced item never collides with
//! one. Two items of one name are told apart by their id's short digest
//! ([`vault_key_disambiguated`]); an item keeps its name once given, its
//! label changed or not (the hub maps it by its source and id).

use sha2::{Digest, Sha256};

use crate::VaultProvider;

/// A slug's most characters.
pub const SLUG_MOST: usize = 48;

/// `label` as a slug: lower case ASCII letters and digits, every other run
/// a single `-`, trimmed, at most [`SLUG_MOST`]; `item` when nothing is
/// left.
pub fn slug(label: &str) -> String {
    let mut out = String::with_capacity(label.len().min(SLUG_MOST));
    let mut dash = false;
    for c in label.chars() {
        if c.is_ascii_alphanumeric() {
            let sep = dash && !out.is_empty();
            if out.len() + usize::from(sep) + 1 > SLUG_MOST {
                break;
            }
            if sep {
                out.push('-');
            }
            dash = false;
            out.push(c.to_ascii_lowercase());
        } else {
            dash = true;
        }
    }
    let out = out.trim_matches('-').to_owned();
    if out.is_empty() {
        "item".to_owned()
    } else {
        out
    }
}

/// The name a synced item is kept under: `<prefix>/<slug>`, or
/// `<prefix>/<vault>/<slug>` where the provider's vaults are named apart.
pub fn vault_key(provider: VaultProvider, vault: Option<&str>, label: &str) -> String {
    let prefix = provider.key_prefix();
    match vault.map(str::trim).filter(|v| !v.is_empty()) {
        Some(vault) if provider == VaultProvider::OnePassword => format!("{prefix}/{}/{}", slug(vault), slug(label)),
        _ => format!("{prefix}/{}", slug(label)),
    }
}

/// As [`vault_key`], with the short digest of the source and the item's id
/// after it (`apw/github-3fa2c1`): for a second item of one name.
pub fn vault_key_disambiguated(provider: VaultProvider, vault: Option<&str>, label: &str, source_id: &str, external_id: &str) -> String {
    let digest = Sha256::digest(format!("{source_id}\u{0}{external_id}").as_bytes());
    let short: String = digest.iter().take(3).map(|b| format!("{b:02x}")).collect();
    format!("{}-{short}", vault_key(provider, vault, label))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_namespaced_slugs_never_a_hand_kept_name() {
        assert_eq!(slug("GitHub (Work) — admin"), "github-work-admin");
        assert_eq!(slug("  ✨ "), "item");
        assert_eq!(slug(&"a".repeat(100)).len(), SLUG_MOST);
        assert_eq!(vault_key(VaultProvider::ApplePasswords, None, "GitHub"), "apw/github");
        assert_eq!(vault_key(VaultProvider::OnePassword, Some("Work"), "GitHub"), "1p/work/github");
        assert_eq!(vault_key(VaultProvider::OnePassword, None, "GitHub"), "1p/github");
        assert_eq!(vault_key(VaultProvider::KeePassXc, Some("Root"), "Bank"), "kpx/bank");
        let two = vault_key_disambiguated(VaultProvider::Bitwarden, None, "GitHub", "vs_a", "id-2");
        assert!(two.starts_with("bw/github-") && two.len() == "bw/github-".len() + 6, "{two}");
        assert_ne!(two, vault_key_disambiguated(VaultProvider::Bitwarden, None, "GitHub", "vs_a", "id-3"));
        for provider in VaultProvider::ALL {
            let name = vault_key(provider, Some("Vault Name"), &"Long label ".repeat(20));
            assert!(pill_proto::vault::synced_name(&name), "{name}");
            assert!(pill_proto::ask::secret_name_ok(&name), "{name}");
            assert_eq!(VaultProvider::of_name(&name), Some(provider));
        }
        assert!(!pill_proto::vault::synced_name("GITHUB_TOKEN") && !pill_proto::vault::synced_name("apw/") && !pill_proto::vault::synced_name("xyz/github"));
    }
}
