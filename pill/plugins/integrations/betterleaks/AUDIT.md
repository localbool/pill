# Betterleaks: audit

`dev.pill.betterleaks` · package `0.1.0` · audited 2026-12-18.

| | |
|---|---|
| Upstream | https://github.com/betterleaks/betterleaks |
| License | `MIT` |
| Program | `betterleaks` |
| Pinned | `2.0.3` via `github_release` |
| Catalog | `security_privacy` / `compliance_audits` · tier `open_source_cli` |
| Sign-in | `none` |
| Runs | `any_node` on macos, linux |

## Why Betterleaks, not Gitleaks

Betterleaks is the successor to Gitleaks by Gitleaks' original author, MIT-licensed like it, with the same rule format plus optional credential validation. It was chosen over Gitleaks (`v8.30.1`, March 2026) because its releases meet the bar for a pinned built-in:

- Prebuilt archives for every platform pill runs on (darwin and linux, arm64 and x64), built by GoReleaser with `CGO_ENABLED=0` from `.goreleaser.yml`.
- `v2.0.3` (2026-12-16) is a GitHub **immutable release**: its assets and tag cannot be changed after publishing.
- `checksums.txt` is signed keylessly with Sigstore (`checksums.txt.sigstore.json`, a v0.3 bundle). Its Fulcio certificate names the workflow `https://github.com/betterleaks/betterleaks/.github/workflows/release.yml@refs/tags/v2.0.3`, issuer `https://token.actions.githubusercontent.com`, source commit `bc75d2b1c15aa90276023ec7fd4c61ef5853af76`, a GitHub-hosted runner and a `push` trigger; the signature is in the Rekor transparency log at index 4440258355. Gitleaks' `checksums.txt` carries no signature.

## Provenance

GitHub Releases `betterleaks/betterleaks` tag `v2.0.3` (`betterleaks_2.0.3_<os>_<arch>.tar.gz`); each archive holds `betterleaks` at its root.

Every SHA-256 below was computed from the downloaded file in a clean cloud sandbox and matches both upstream's `checksums.txt` and GitHub's release-asset digest. The bundle was verified against `checksums.txt` with `cosign verify-blob` and the identity above.

| Platform | File | SHA-256 | Upstream sums | GitHub digest |
|---|---|---|---|---|
| `darwin_arm64` | `betterleaks_2.0.3_darwin_arm64.tar.gz` | `66b4ee570aeb0a8183503c89f39c5f619a526756ddc07ceaf67e7903754b7fce` | match | match |
| `darwin_x86_64` | `betterleaks_2.0.3_darwin_x64.tar.gz` | `3a6dd8b2ccef0d6afedb5cffa32b5fcdafd19dda249f4df6a7366ab3f3c364a4` | match | match |
| `linux_x86_64` | `betterleaks_2.0.3_linux_x64.tar.gz` | `08300905d9c526a19712779ba05084a734ed9fdcc633da72a8ec4a708a6ba2ac` | match | match |
| `linux_arm64` | `betterleaks_2.0.3_linux_arm64.tar.gz` | `8790663ed57553f56aa8b750773c745fc900a5bf88055a224317fea37f096927` | match | match |

| Signed file | SHA-256 |
|---|---|
| `checksums.txt` | `f89f2db94e81cb1108c226b7900035b8d12b614361a8aef466b456b7660aa1fe` |
| `checksums.txt.sigstore.json` | `3d5e7ac6552149ee0e0cc0031c099efb47290f249c3ea7ce2849c93ab392e9e5` |

## Telemetry and updates

The source at `v2.0.3` holds no telemetry, analytics or update check, and no command that updates the program. Its network use is the scan sources a call names (`git` on a URL, `url`, `github`, `gitlab`, `huggingface`, `s3`, `container` pulling from a registry) and credential checks with providers. `permissions.network` lists the hosts those sources reach by default: GitHub, GitLab and Hugging Face, Amazon S3 (`*.amazonaws.com`), and the Docker Hub and GitHub container registries; a `url`, a `git` remote or another registry a call names is reached as well, and credential checks reach each provider's own API.

Credential checks send a found secret to its own provider's API (for example `GET https://api.github.com/user` for a GitHub token), as written in each rule's `validate` / `analyze` expression in `config/betterleaks.toml`. Scans do none of it by default (`docs/scanning.md`: "Scan commands detect secrets without credential validation or analysis by default"); `-v`/`--validate`, `-a`/`--analyze` or the variables `BETTERLEAKS_VALIDATE` / `BETTERLEAKS_ANALYZE` turn it on (`cmd/scan_flags.go`). Pill sets both variables to `false` in `env_overrides`, so the host's environment cannot turn checks on, and refuses the flags at read-only.

`no_auto_update` is `true`; pill's baseline also sets `DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1` and `DISABLE_TELEMETRY=1`. No `env_overrides` entry touches TLS, proxies or certificates.

## Levels

- **Read-only** may run only `auto`, `filesystem` / `fs`, `git`, `url`, `github`, `gitlab`, `huggingface` / `hf`, `s3`, `container` / `docker`, `stdin`, `redact`, `fingerprint`, `config` and `version` (`runtime.tier_subcommands`), and never with `-v`, `--validate`, `-a` or `--analyze`: a read-only scan never sends a credential anywhere. A bare path (`betterleaks .`) is upstream's shorthand for `auto`; read-only callers name the command (`betterleaks fs .`).
- **Standard** may also validate and analyze, during a scan or with the `validate` and `analyze` commands, which contact the credential's provider and report whether it is live and what it can reach.

## Blocked subcommands and flags

Commands and flags from `cmd/root.go`, `cmd/scan_flags.go` and `cmd/container.go`:

- `revoke`, at every level: it runs a rule's revoke expression against the provider and invalidates a live credential, which cannot be undone.
- `--provider-env-vars`: names environment variables that provider expressions may read and send, which could carry the host's own tokens to a provider.
- `--diagnostics`: `--diagnostics http` starts a profiling server on `localhost:6060` (`cmd/diagnostics.go` `StartHttpHandler`); the file modes are refused with it.
- `container --daemon` and `--daemon-host`: export images through the local Docker or Podman socket, or any engine address.
- `container --credential-helpers`: runs the Docker credential helper programs configured on the machine.
- `container --plain-http`: registry traffic without TLS.

## Webhooks and listeners

None. The manifest declares no triggers; the one listener upstream has (`--diagnostics http`) is blocked.

## Profiles

Single profile. Betterleaks keeps no state of its own: config files are never loaded from the scan target or the current folder (`--config`, `BETTERLEAKS_CONFIG` or `BETTERLEAKS_CONFIG_TOML` select one; otherwise the embedded default rules), and ignore files are read only when named (`--ignore-file`). `github`, `gitlab` and `huggingface` read `GITHUB_TOKEN`, `GITLAB_TOKEN` and `HUGGINGFACE_TOKEN` / `HF_TOKEN` when set; this integration stores none, so those sources see public resources unless the machine provides a token.

## Advisories

OSV query for `Go:github.com/betterleaks/betterleaks/v2@2.0.3` (and the bare module path) on 2026-12-18: no known vulnerabilities.

## Notes

- Exit code `1` means leaks were found (`--exit-code`, default 1), not a failure.
- The v2 line is new: `v2.0.0-rc.23`, `v2.0.2` and `v2.0.3` were published within two days. The pin is exact, and the immutable release plus the SHA-256 pin keep any later change out.

## Checks

Run on 2026-12-18 in a clean cloud sandbox (Ubuntu 24.04, x86_64):

- All four archives downloaded; each SHA-256 matched the pin, `checksums.txt` and GitHub's digest. `cosign verify-blob` (cosign `v3.1.7`, itself checked against `cosign_checksums.txt`) answered `Verified OK` for `checksums.txt` with the identity above.
- `betterleaks version` and `betterleaks -V` print `2.0.3`.
- A two-commit repository with a GitHub token (deleted in the second commit) and an AWS key pair: `betterleaks git` exits `1` with 2 findings (`github-pat` from history, `aws-access-token`), all with status `none`: nothing was validated, as `env_overrides` holds. `betterleaks fs` on the same folder exits `1` with 3 findings (it also reads loose objects under `.git`). A clean folder exits `0`.
- `betterleaks redact` turns the token on stdin into `[REDACTED]`.
