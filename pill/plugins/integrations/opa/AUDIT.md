# Open Policy Agent: audit

Audited 2026-12-13. Sums computed in a clean cloud sandbox.

| | |
|---|---|
| Upstream | https://github.com/open-policy-agent/opa |
| License | `Apache-2.0` |
| Program | `opa` (open_source_cli, runtime `cli`) |
| Pin | `github_release` at exactly `v1.23.2`, `no_auto_update: true` |
| Auth | `none` |
| Category | `accounting_legal` / `compliance` |

## Provenance

GitHub release `v1.23.2` (published 2026-12-09).

| File | SHA-256 |
|---|---|
| `opa_darwin_arm64` | `be2c309fcc165ff6a8b265ff04b5e96be8b7898c9e3f655542d3a40999479088` |
| `opa_darwin_amd64` | `69ba51f90105339b3803f57a855d01f8db1480616cd2a35d5630c3063aac1358` |
| `opa_linux_amd64_static` | `287fd4055e516c612d6beaf04d29413cdea2c3bcbac57d8e0b385f83ec025c5b` |
| `opa_linux_arm64_static` | `180f52928b6463ea98c00888bcc2b099cfe2a0bbe1ba167d30c3fe9a1ea050cb` |

Each computed in the sandbox and identical to upstream's per-file `.sha256`. The files are bare binaries, so there is no `asset_pattern`. The Linux pins use the `_static` builds.

## Telemetry

`opa run` (server mode) reports its version to OPA's telemetry service unless `--skip-version-check` is given; `run` is blocked outright. `opa version --check` (short `-c`) calls the same service only when that flag is passed; `runtime.blocked_flags` refuses both spellings under `version`, and the safety notes forbid it. `eval`, `test`, `check`, `fmt` and `build` make no such call.

`env_overrides`: none needed. pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies.

## Updates

No self-update command exists.

## Network

None for the allowed commands (policies and data are local files).

## Credentials

`none`.

## Blocked subcommands

`run`: it starts the OPA server (an inbound HTTP listener) or an interactive REPL.

## Checks

- argv only: `runtime.command` is the bare program name; nothing runs through a shell.
- No webhooks: no listener is reachable through allowed commands, `permissions.public_webhook` is absent, and there are no triggers.
- No TLS downgrades: no `*_VERIFY_SSL`, `NODE_TLS_REJECT_UNAUTHORIZED`, `*_INSECURE` or CA-override variable is set.
- No artificial fences: the safety notes ask for confirmation only where the upstream action is destructive or reaches other people.

## Known gaps and design notes

- `opa bench --e2e` starts a localhost OPA server (`cmd/bench.go`), with its version check off. `runtime.blocked_flags` refuses it under `bench`, and the safety notes forbid it.
- Category `accounting_legal` / `compliance`, as part of the Legal & Compliance pack.

## Blocked flags (`runtime.blocked_flags`)

The runner refuses these flags when a caller passes them, before anything starts: a one-letter flag inside any short-flag cluster (case-sensitive), a longer flag by its exact name before `=` in any ASCII case, and a scoped flag wherever its subcommand runs, also behind leading flags and after `--`. Pinned `runtime.args` and the runner's profile flag are never refused. A CLI's own aliases, abbreviated long flags, camelCase spellings and `@file` response files are matched only where they are listed here by name. `test_args`, `login_args` and triggers pass (`crates/plugin/tests/builtin_blocked_flags.rs`).

- `--check` under `version`
- `-c` under `version`
- `--e2e` under `bench`

Verified against the pinned opa v1.23.2 binary: `opa version --help` lists `-c, --check`, so the short form is blocked under `version` only (`opa check -c` and `opa bench -c` mean other flags and still run).
