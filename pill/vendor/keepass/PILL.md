# keepass, vendored

[`keepass`](https://crates.io/crates/keepass) 0.18.9
([sseemayer/keepass-rs](https://github.com/sseemayer/keepass-rs), MIT, see
`LICENSE`), which `pill-vault-sync` reads and writes KeePassXC databases with.

Copied from the crates.io package
(SHA-256 `e303e46dcd05900df6faee121650bfcdaf993aa8dbcd7eda87096cdcd4b45bbb`):
its `Cargo.toml`, `LICENSE`, `README.md` and `src/`, unchanged but for the fix
below, which is marked `Pill:` where it is made. `pill-vault-sync` names it by
path, so `pill/` and `pill/crates/node` both build this copy.

## The fix: a history version belongs to the entry it is in

`src/format/xml_db/entry.rs`, `Entry::xml_to_db_handle`. Upstream looks up the
entry to read an earlier version into by that version's own `UUID`. KeePassXC
opens a file whose version carries another one, but here:

- a UUID of another entry wrote the version over that entry's history, and
  left its own blank: lost for good at the next save;
- a UUID of no entry panicked.

The version is read into the entry whose `<History>` it is in, its own `UUID`
kept as written. A `<History>` inside a version, which KeePass has no such
thing as, is left out.

Not in a release or on upstream's `master` as of 25 December 2026. Once a
release has it, this folder goes and `pill-vault-sync` names that release.
Tests: `history_versions_*` in `crates/vault-sync/src/providers/keepassxc.rs`.
