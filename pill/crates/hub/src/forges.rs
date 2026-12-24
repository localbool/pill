//! The forges' own command-line tools, as data: how each is found, how it
//! says who is signed in, and how it is asked about a pull request. The
//! shapes ship in `pill/forges/`; a hub can be given a folder of its own
//! (`PILL_HUB_FORGES`). Nothing here names a forge.

use std::path::Path;

use pill_proto::wire::ForgeCli;

/// The shapes that ship with pill.dev.
const SHIPPED: &[&str] = &[include_str!("../../../forges/github.json"), include_str!("../../../forges/gitlab.json"), include_str!("../../../forges/forgejo.json")];

/// The shapes this hub uses: each JSON file in `folder` when one is given,
/// else those that ship.
pub fn load(folder: Option<&Path>) -> Result<Vec<ForgeCli>, String> {
    let texts: Vec<(String, String)> = match folder {
        None => SHIPPED.iter().enumerate().map(|(n, text)| (format!("shipped forge {n}"), (*text).to_owned())).collect(),
        Some(folder) => {
            let mut files: Vec<_> = std::fs::read_dir(folder)
                .map_err(|err| format!("{}: {err}", folder.display()))?
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
                .collect();
            files.sort();
            files
                .into_iter()
                .map(|path| std::fs::read_to_string(&path).map(|text| (path.display().to_string(), text)).map_err(|err| format!("{}: {err}", path.display())))
                .collect::<Result<_, _>>()?
        }
    };
    texts.into_iter().map(|(name, text)| serde_json::from_str::<ForgeCli>(&text).map_err(|err| format!("{name}: {err}"))).collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_shipped_shapes_read() {
        let forges = super::load(None).unwrap();
        assert_eq!(forges.len(), 3);
        for forge in &forges {
            assert!(!forge.cli.is_empty() && !forge.accounts.pattern.is_empty(), "{forge:?}");
        }
    }
}
