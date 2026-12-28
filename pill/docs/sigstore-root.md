# The Sigstore root, and changing it

A `stable` hub, node and desktop app holds each update to two things: the manifest's signature by a release
key, and the update's build provenance (`slsa-provenance.sigstore.json`), which says this repository's
`release.yml` built it from the commit the manifest names. The provenance is checked on the machine itself,
in Rust (`pill/crates/release/src/{sigstore,slsa}.rs`), with no `gh` and no call to GitHub's or Sigstore's API.

What it is checked against is the **Sigstore root**, pinned in every build:
[`pill/crates/release/keys/sigstore-trusted-root.json`](../crates/release/keys/sigstore-trusted-root.json).

| Field | What it is |
|---|---|
| `sigstore_version` | Goes up by one with each. An install only ever takes a higher one. |
| `builder` | The repository, workflow and default branch a release is built by. A release may be built on the default branch, on `release/v<version>`, or on its tag `v<version>`, and on no other ref. |
| `instances` | Each Sigstore a bundle may be from, and what is asked of it: the runners it may name, whether its transparency log and certificate log are needed, and its own `trusted_root.json`, unchanged. |

Only Sigstore's public instance is there. GitHub signs a **private** repository's provenance with an instance of its
own, which has no log and changes its certificates about every six months. If this repository were made private
again, its releases would need a root that names that instance (`gh attestation trusted-root`, with
`require_tlog` and `require_sct` false, and the runners it is built on).

## What an update does when it does not check

`PILL_SLSA_VERIFY` says, for one run of the hub, node or app: `enforce` refuses the update, `warn` writes why in the
log and goes on with the release key's signature alone. Any other word is taken as `enforce`. With nothing set it is
`DEFAULT_MODE` in `slsa.rs`: `Warn` for now. Once `LOCKED` is set there, it is always `enforce`, whatever the variable
says. `redpill` releases have no provenance (`release.yml` does not build them), and are never asked for any.

## When Sigstore changes its keys

An install that pins an older root cannot check a release signed under the new keys, so that release brings the new
root with it. Do this **before** the first release made under them:

1. Get the new `trusted_root.json` (`gh attestation trusted-root`, or Sigstore's TUF repository) and compare the two.
   Put it in the file above in place of the old one, **keeping** the old keys and authorities it still lists, as older
   releases are checked against them. Raise `sigstore_version`.
2. Sign it with a YubiKey, and check it:

   ```sh
   cp pill/crates/release/keys/sigstore-trusted-root.json dist/
   pill-release sigstore-root sign dist/sigstore-trusted-root.json --key <handle>
   pill-release sigstore-root verify dist/sigstore-trusted-root.json
   ```

3. Publish the release with both files in `--dist`. `pill-release publish` uploads them beside the bundle, on
   `releases.pill.dev` and GitHub. It checks every file as an install will, and refuses a release that installs
   would refuse, or that lacks the root an older install needs.

Keep both files in every later release's `--dist`: a machine that was off for a year updates straight to the newest
one. An updater looks for them beside each bundle, takes a higher version signed by the `stable` release keys, and
keeps it in its trust file (`release-trust.json`, the desktop app's `shell-update/trust.json`).
