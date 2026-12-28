# The Sigstore root, and changing it

A `stable` hub, node and desktop app checks two things of each update: the manifest's signature by a release
key, and the update's build provenance (`slsa-provenance.sigstore.json`), which says a run of this repository's
`release.yml`, from the commit the manifest names, attested it. The provenance is checked on the machine itself,
in Rust (`pill/crates/release/src/{sigstore,slsa}.rs`), with no `gh` and no call to GitHub's or Sigstore's API.
An update that fails it is refused, unless Pill was started with `PILL_SLSA_VERIFY=warn`: see
[below](#what-an-update-does-when-it-does-not-check).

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

`PILL_SLSA_VERIFY` says, to the hub, node or app started with it: `enforce` refuses the update, `warn` writes why in the
log and goes on with the release key's signature alone. Any other word is taken as `enforce`. With nothing set it is
`DEFAULT_MODE` in `slsa.rs`: `Enforce`, so the update is refused. `warn` is there for an emergency, and only until
`LOCKED` is set there: then it is always `enforce`, whatever the variable says. `redpill` releases have no provenance
(`release.yml` does not build them), and are never asked for any.

`warn` does not end with the update it was set for. It lasts until Pill is started again without it: the version it
updates to inherits it, and so do any hub and node it starts, so a later update that fails the check goes in too, with
only the log to say so. Each machine checks for itself, and needs its own. Once the update is in, start Pill again
without it.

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
   key: compare that with what Sigstore published before you touch the YubiKey. It does not sign a changed file whose
   `sigstore_version` is not above the one its build pins. It adds each signature to
   `sigstore-trusted-root.json.sig`, and says `"complete": true` once an install would take it.

   If the file names a log or an authority in a form this build does not read, `sign` warns and counts it: a line
   that says `skipped`, and `skipped_unreadable` in its answer. This build passes such an entry over, but a later one
   may read it and trust its key. Find each in what Sigstore published, or do not sign.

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
   `--node-slsa-bundle` checks a local copy first, but never stands in for the published one: machines have only that.

   `mirror.yml`, the backup, copies both files to `releases.pill.dev` too, and refuses a release with only one.

Keep both files in every later release's `--dist`: a machine that was off for a year updates straight to the newest
one. An updater looks for them beside each bundle, takes a higher version signed on two of the `stable` YubiKeys, and
keeps it, with its signatures, in its trust file (`release-trust.json`, the desktop app's `shell-update/trust.json`).

### If a YubiKey was replaced in between

A hub hands the root on to its nodes, and one of them may still hold a release root from before the YubiKey was
replaced. So sign with the old YubiKey as well, if you still have it and it is not revoked: with the retired one, the
one kept and the new one, installs on either side of the change each find two they know. For the retired one, give
`sigstore-root sign` the release root that still names it (`--root <old root.json>`): it signs with no key its root does
not name.

`sigstore-root sign`, and every install that takes the root, keep a good signature by a key they do not know. It never
counts towards their own two. They keep 16 signatures at most, and of two by one key, known or not, the one made with
its PIN.

A signature by a key the release root revokes is left out whenever `sign` writes the file, whenever an install saves
the root, and whenever a hub hands one on to its nodes, from its release folder too. A file already published stays as
it is: a revoked signature may still be in it, and counts for nothing where the key is known to be revoked.

All three signatures also keep older releases mirrorable. `mirror.yml` checks the root a release carries against the
default branch's `keys/root.json`, whatever release it is. Once that no longer names the old YubiKey, it refuses a root
signed only with the old one and the one kept.

## An install more than 16 versions behind

An install takes no root more than 16 versions past its own (`MOST_AHEAD`), so that one bad version number cannot shut
out every later one. If it was off for that long, it says so in its log and cannot update by itself. There are two ways
on, and each is checked against the release keys:

1. **Install a newer release over it** with `install.sh` or `install.ps1`, as for a new machine (for the desktop app,
   its installer). The script checks the manifest's signature against the release keys it carries, and the new build
   pins a newer Sigstore root. This is the usual way, and keeps the install's data.
2. **Step through the roots between**, if the build itself must stay. Every signed root is still beside the release that
   brought it. Take one no more than 16 past the install's, then the next, each with its `.sig` beside it:

   ```sh
   pill-release sigstore-root adopt root-17.json root-20.json --state <data folder>/release-trust.json
   ```

   Each is held to all that an update holds one to: two YubiKeys, no more than 16 at a time, and nothing changed but
   Sigstore's keys. If one is refused, the trust file is left as it was. Stop the hub, node or app first, and run it as
   the user it runs as.

   No release ships `pill-release`: build it from source, as in [reproducible builds](reproducible-builds.md), at the
   tag of the version installed, or of the first one that has `adopt`. One that pins a newer Sigstore root itself keeps
   nothing older, and says so.

   ```sh
   (cd pill && cargo build --release --locked -p pill-release)   # pill/target/release/pill-release
   ```

   The trust file also holds the **release root**, which says whose signature a manifest needs. `adopt` checks the
   Sigstore roots against it. If this `pill-release` pins a later release root, that one takes its place, as it would
   when a build that pins it starts. To keep the one the file holds, give that very one as `--root`, taken from the
   trust file's own `root`: a published `root.json` of the same version may lack a key the install knows is revoked.

   ```sh
   jq .root <data folder>/release-trust.json > held-root.json   # then: adopt … --root held-root.json
   ```

   `--root` never puts another there, because nothing shows who made it: `adopt` refuses any other, or any at all where
   there is no trust file yet, and changes nothing. So does `pill-release verify --accept --state`. If a YubiKey was
   replaced so that the install's release root no longer takes the newer Sigstore roots, use the first way.
