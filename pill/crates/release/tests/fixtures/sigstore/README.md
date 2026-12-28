Real Sigstore bundles, so `src/sigstore.rs` is held to what others write, not only to what its own tests make.

| File | What it is |
|---|---|
| `v1.0.1.*`, `v1.0.2.*` | Pill's own releases, as published: `slsa-provenance.sigstore.json` (made by `actions/attest-build-provenance` v4.2.2) and `manifest.json`. v1.0.1 was built on `main`, v1.0.2 on `release/v1.0.2`, both started by hand. Checked against the root this build pins, `keys/sigstore-trusted-root.json`. |
| `github-instance.*` | GitHub's own attestation of the GitHub CLI's v2.108.0 release: GitHub's own Sigstore, which private repositories sign with. RFC 3161 timestamps and no log. Its trusted root is `https://tuf-repo.github.com`'s, cut to the authorities in use when it was signed. |
| `rekor-v2.*` | `rekor2-dsse-happy-path` of [sigstore-conformance](https://github.com/sigstore/sigstore-conformance) (Apache-2.0): the log Sigstore is moving to, whose entries have no signed time, with an RFC 3161 timestamp in its place. |
