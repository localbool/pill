# The Sigstore root, and changing it

A `stable` hub, node and desktop app checks two things of each update: the manifest's signature by a release
key, and the update's build provenance (`slsa-provenance.sigstore.json`), which says a run of this repository's
`release.yml`, from the commit the manifest names, attested it. The provenance is checked on the machine itself,
in Rust (`pill/crates/release/src/{sigstore,slsa}.rs`), with no `gh` and no call to GitHub's or Sigstore's API.
For now a failure is only logged: see [below](#what-an-update-does-when-it-does-not-check).

What it is checked against is the **Sigstore root**, pinned in every build:
[`pill/crates/release/keys/sigstore-trusted-root.json`](../crates/release/keys/sigstore-trusted-root.json).

| Field | What it is |
|---|---|
| `sigstore_version` | Goes up by one with each. An install only ever takes a higher one, and none more than 16 past its own. |
| `builder` | The repository, workflow and default branch a release is built by. A release may be built on the default branch, on `release/v<version>`, or on its tag `v<version>`, and on no other ref. |
| `instances` | Each Sigstore a bundle may be from, and what is asked of it: the runners it may name, whether its transparency log and certificate log are needed, and its own `trusted_root.json`, unchanged. |

Only Sigstore's public instance is there. GitHub signs a **private** repository's provenance with an instance of its
own, which has no log and changes its certificates about every six months. If this repository is ever to be private
again, first ship a release, while it is still public, whose build pins that instance (`gh attestation trusted-root`,
with `require_tlog` and `require_sct` false). A signed root cannot add it: it would ask for less.

## What it protects against

| Someone who has | Can they pass both checks? |
|---|---|
| One YubiKey, lost or stolen | No. It signs a manifest, but not a new Sigstore root: that needs both. |
| Control of a `release.yml` run, but no YubiKey | No. The manifest is not signed. |
| Both YubiKeys and their PINs | **Yes.** They can sign a root that names keys of their own as Sigstore's. |

- **Two YubiKeys, not two keys.** Each YubiKey holds an OpenSSH key and a browser (WebAuthn) key. Both keys of one
  YubiKey count once (`RootKey::signer_device`). `keys/root.json` says which YubiKey holds a key with `device`; the
  four keys it began with are known by their ids. A key with neither still signs releases, but counts for nothing
  here: see [adding a YubiKey](#when-a-yubikey-is-added-or-replaced).
- **A signed root changes Sigstore's keys and nothing else.** One that names another repository, workflow, branch or
  issuer, turns off a log, or allows another kind of runner is refused by every install, and `sigstore-root sign`
  does not sign it. Those change only in a new build.
- **A revoked key takes its root with it.** An install keeps the root with its signatures and checks them again each
  time it loads. If a release root it has since taken revokes one of the signers, it goes back to the root its build
  pins. When a YubiKey is lost, revoke **both** of its keys.
- **`github-hosted` is the runner that attested, not every runner that built.** It describes `release.yml`'s `attest`
  job, which signs for the files the run's other jobs built. Some of those run on machines that are not GitHub's: the
  Linux x86_64 build runs on `boat-xlarge`. The [rebuild](reproducible-builds.md) is what checks the build itself.

## When a YubiKey is added or replaced

Every key added to `keys/root.json` says which YubiKey holds it, in `device`: a name for the YubiKey itself, **the same
on both of its keys**, and on no other YubiKey's.

```json
{ "id": "yubikey-primary-2", "key": "sk-ssh-ed25519@openssh.com …", "require_uv": true, "device": "stick-2" },
{ "id": "yubikey-web-primary-2", "key": "webauthn-es256 …", "require_uv": true, "device": "stick-2" }
```

Two names for one YubiKey would let it sign a Sigstore root alone, and nothing can tell: check it by hand. The
enrollment page (`/enroll` of `pill-release-sign`) asks for the name and writes it, and `pill-release root new` takes
it as `--device`, once for each `--key`. A key that says none is refused for a Sigstore root by every install, `root
new` and `root sign` warn of it, and a test fails if this repository's `keys/root.json` ever holds one.

## What an update does when it does not check

`PILL_SLSA_VERIFY` says, for one run of the hub, node or app: `enforce` refuses the update, `warn` writes why in the
log and goes on with the release key's signature alone. Any other word is taken as `enforce`. With nothing set it is
`DEFAULT_MODE` in `slsa.rs`: `Warn` for now. Once `LOCKED` is set there, it is always `enforce`, whatever the variable
says. `redpill` releases have no provenance (`release.yml` does not build them), and are never asked for any.

A fork that builds with a release root of its own (`PILL_RELEASE_ROOT_JSON`) is held to this repository's provenance
unless it says who builds its releases, with `PILL_SIGSTORE_ROOT_JSON`. This repository's own release build refuses
to go on if either was set (`pill-release root as-committed`).

## When Sigstore changes its keys

An install that pins an older root cannot check a release signed under the new keys, so that release brings the new
root with it. Do this **before** the first release made under them:

1. Get the new `trusted_root.json` (`gh attestation trusted-root`, or Sigstore's TUF repository) and compare the two.
   Put it in the file above in place of the old one, **keeping** the old keys and authorities it still lists, as older
   releases are checked against them. Raise `sigstore_version`.
2. Sign it on **both** YubiKeys, one after the other, and check it. `sign` first shows what the file changes, key by
   key: compare that with what Sigstore published before you touch the YubiKey. It adds each signature to
   `sigstore-trusted-root.json.sig`, and says `"complete": true` once an install would take it.

   ```sh
   cp pill/crates/release/keys/sigstore-trusted-root.json dist/
   pill-release sigstore-root sign dist/sigstore-trusted-root.json --key <primary handle>
   pill-release sigstore-root sign dist/sigstore-trusted-root.json --key <backup handle>
   pill-release sigstore-root verify dist/sigstore-trusted-root.json
   ```

   Do this with a `pill-release` built from before the change, or it compares the file with itself.

3. Publish the release with both files in `--dist`. `pill-release publish` uploads them beside the bundle, on
   `releases.pill.dev` and GitHub. It checks every file as an install will, and refuses a release that installs
   would refuse, that lacks the root an older install needs, or that carries another root under the version this
   build pins. If the release updates the hub alone, it also fetches
   the provenance of the node build it names, from that build's own release, and refuses one that is missing or that
   the new root no longer covers. (v1.0.0 was published with none, so no such release can name it.)

Keep both files in every later release's `--dist`: a machine that was off for a year updates straight to the newest
one. An updater looks for them beside each bundle, takes a higher version signed on two of the `stable` YubiKeys, and
keeps it, with its signatures, in its trust file (`release-trust.json`, the desktop app's `shell-update/trust.json`).
