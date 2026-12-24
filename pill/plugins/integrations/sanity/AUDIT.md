# Sanity: audit

Audited 2026-12-13. Sums computed in a clean cloud sandbox.

| | |
|---|---|
| Upstream | https://github.com/sanity-io/cli |
| License | `MIT` |
| Program | `sanity` (open_source_cli, runtime `cli`) |
| Pin | `npm` `@sanity/cli` at exactly `8.40.1`, `no_auto_update: true` |
| Auth | `api_key_guided` |
| Category | `marketing_design` / `cms` |

## Provenance

npm `@sanity/cli` 8.40.1 (published 2026-12-08), from the sanity-io/cli monorepo.

| File | SHA-256 |
|---|---|
| `sanity-cli-8.40.1.tgz` | `84dda263e07c1aba87e7756cececee979f793beeabfb4208f14802720f6649b1` |

npm checks the registry integrity (`sha512-9/wD+Rjx56GzWLsUnbF/bb+Dj5kl1K5iogek8ZwDeOilXpnQcBQG3GSmPEZ6Nrd7IEdY8pu4BD/MEPHcQlc30w==`); the SHA-256 above is of the packed tarball. Install scripts stay off.

## Telemetry

The CLI records usage telemetry (`dist/hooks/prerun/setupTelemetry.js`, `@sanity/telemetry`). Its consent check (`actions/telemetry/resolveConsent.ts`) denies consent when `DO_NOT_TRACK` is set, which pill's baseline always does. `telemetry enable` is blocked so it cannot be switched back on.

`env_overrides`: none needed. pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies.

## Updates

The update check honours `NO_UPDATE_NOTIFIER` (baseline). `upgrade` is blocked.

## Network

`api.sanity.io` and `*.api.sanity.io` (project hosts).

## Credentials

`api_key_guided` with `SANITY_AUTH_TOKEN`, which the CLI reads (`util/cliClient.ts`, `cli-core/executionContext.ts`). `test_args` is `whoami`.

## Blocked subcommands

`dev`, `start`, `preview` and `functions dev` / `functions:dev` (local dev servers and a WebSocket, inbound listeners); `functions add` / `functions:add`, `functions test` / `functions:test` and `blueprints init` / `blueprints:init` (scaffold or run a project's function code and its package installs on the host); `hook`, `hooks` and every `hook:*` and `hooks:*` command (GROQ webhooks); `mcp` / `mcp:configure` (writes MCP entries into `~/.claude.json`, `~/.cursor/mcp.json`, `~/.codex/config.toml` and other agents' config), `skills` / `skills:install` (writes skills into every detected agent) and `init` (runs the same editor MCP and skills setup plus a package manager); `exec` (runs a local script, optionally with the member's token), `install`, `new` and `codemod` (package managers and project rewrites); `telemetry enable`; `login` (a browser flow with a local callback port, and a second unmanaged token). 8.40.1 has no `upgrade` command, so that entry was dropped.

## Checks

- argv only: `runtime.command` is the bare program name; nothing runs through a shell.
- No webhooks: no listener is reachable through allowed commands, `permissions.public_webhook` is absent, and there are no triggers.
- No TLS downgrades: no `*_VERIFY_SSL`, `NODE_TLS_REJECT_UNAUTHORIZED`, `*_INSECURE` or CA-override variable is set.
- No artificial fences: the safety notes ask for confirmation only where the upstream action is destructive or reaches other people.

## Known gaps

- One flow per manifest, either `oauth_pkce` or `api_key_guided`. Sanity publishes no public OAuth client for third parties, so this is `api_key_guided` with a project token.

## Sign-in sheet (2026-12-14)

The key keeps its keystore name, variable and page. It gains the sheet's own words from Pill's sign-in catalog where it has them: the vendor's name for the key, the step title and where to look on the page (`create_label`, `create_note`), and the vendor's own permission names per level (`permissions`).
