# Resend: audit

Audited 2026-12-13. Sums computed in a clean cloud sandbox.

| | |
|---|---|
| Upstream | https://github.com/resend/resend-cli |
| License | `MIT` |
| Program | `resend` (open_source_cli, runtime `cli`) |
| Pin | `github_release` at exactly `v2.31.0`, `no_auto_update: true` |
| Auth | `api_key_guided` |
| Category | `marketing_design` / `email` |

## Provenance

GitHub release `v2.31.0` (published 2026-12-01) of resend/resend-cli.

| File | SHA-256 |
|---|---|
| `resend-darwin-arm64.tar.gz` | `ed89b3ad9543c706efb227892b891169974bd96bc7f51b9c4a28babd933c8382` |
| `resend-darwin-x64.tar.gz` | `3d56316d8feae2128a8444db2f9f23931cc45a0444abf7beafd2ec91bd26d0b0` |
| `resend-linux-x64.tar.gz` | `c9ee725e054de5d469a48c69d75d1418c1efb70145d919244c0cb220a4b10c75` |
| `resend-linux-arm64.tar.gz` | `ecdc41b6c4f636254914ba55b9fa823f5cde9448b23a0ac77171678ac586ea5e` |

Each computed in the sandbox job and identical to upstream's `checksums.txt`. Each archive holds a single `resend` binary at its root.

## Telemetry

The CLI sends usage events to PostHog unless turned off (`src/lib/telemetry.ts`). `isDisabled()` honours `DO_NOT_TRACK=1` (pill's baseline) and `RESEND_TELEMETRY_DISABLED=1` (set in `env_overrides`).

`env_overrides`: `RESEND_TELEMETRY_DISABLED=1`, `RESEND_NO_UPDATE_NOTIFIER=1`. pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies on top.

## Updates

An update notifier runs unless `RESEND_NO_UPDATE_NOTIFIER=1` (set). `update` is blocked.

## Network

`api.resend.com`.

## Credentials

`api_key_guided` with `RESEND_API_KEY` (read in `src/lib/config.ts`). Config lives under `XDG_CONFIG_HOME/resend`, so the `xdg_env` isolation keeps profiles apart.

## Blocked subcommands

`update`, and `doctor` (it makes the same GitHub version call); `open` and `docs` (they launch a browser on the node); `login` and `auth login` (they write a key into the OS keychain, shared across profiles); and the whole `webhooks` group: `webhooks listen` opens a local HTTP server for a public tunnel, and `webhooks create/update` would register webhook endpoints, which pill never does.

## Checks

- argv only: `runtime.command` is the bare program name; nothing runs through a shell.
- No webhooks: no listener is reachable through allowed commands, `permissions.public_webhook` is absent, and the only trigger is an outbound stream.
- No TLS downgrades: no `*_VERIFY_SSL`, `NODE_TLS_REJECT_UNAUTHORIZED`, `*_INSECURE` or CA-override variable is set.
- No artificial fences: the safety notes ask for confirmation only where the upstream action is destructive or reaches other people.

## Known gaps and design notes

- Inbound mail comes through the `emails.received` **stream** trigger: `emails receiving listen --json` polls Resend's receiving API (outbound only) and prints one JSON object per new email. It is not a webhook.
- The stream starts from the moment it starts, so mail that arrives while it restarts is not replayed. A routine can backfill with `emails receiving list --after <id>`; the safety notes say so.

## Sign-in sheet (2026-12-14)

The key keeps its keystore name, variable and page. It gains the sheet's own words from the sign-in catalog where it has them: the vendor's name for the key, the step title and where to look on the page (`create_label`, `create_note`), and the vendor's own permission names per level (`permissions`).
