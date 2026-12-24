# ScanCode Toolkit: audit

Audited 2026-12-13. Sums computed in a clean cloud sandbox.

| | |
|---|---|
| Upstream | https://github.com/aboutcode-org/scancode-toolkit |
| License | `Apache-2.0 AND CC-BY-4.0` |
| Program | `scancode` (open_source_cli, runtime `cli`) |
| Pin | `uv` `scancode-toolkit` at exactly `33.0.0`, `no_auto_update: true` |
| Auth | `none` |
| Category | `accounting_legal` / `compliance` |

## Provenance

PyPI `scancode-toolkit` 33.0.0 (published 2026-12-01), installed with `uv tool install scancode-toolkit==33.0.0`.

| File | SHA-256 |
|---|---|
| `scancode_toolkit-33.0.0-py3-none-any.whl` | `c6cfaccc57428c05ef73d45aaec393c219eace21f8fbc7f179244f5d108aa055` |
| `scancode_toolkit-33.0.0.tar.gz` | `f8321f3347e97b33ea1e3956b60742be93ac8d9913859c7a58f0eaee800f1800` |

PyPI's published digests, re-read in the sandbox. Upstream's self-contained GitHub archives (150-270 MB per Python version, with a `configure` step) were not used.

## Telemetry

None. Scans run fully offline against a bundled license index.

`env_overrides`: none needed. pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies.

## Updates

No self-update command exists. The `scancode-reindex-*` helpers ship as separate scripts and are not the integration's command.

## Network

None.

## Credentials

`none`.

## Blocked subcommands

None needed: `scancode` has no subcommands, server or updater.

## Checks

- argv only: `runtime.command` is the bare program name; nothing runs through a shell.
- No webhooks: no listener is reachable through allowed commands, `permissions.public_webhook` is absent, and there are no triggers.
- No TLS downgrades: no `*_VERIFY_SSL`, `NODE_TLS_REJECT_UNAUTHORIZED`, `*_INSECURE` or CA-override variable is set.
- No artificial fences: the safety notes ask for confirmation only where the upstream action is destructive or reaches other people.

## Known gaps and design notes

- The first scan builds the license index, which takes several minutes and can outlast the runner's default 120 s call timeout (`runner.rs`). The setup note and safety notes say to give the first scan a long timeout.
- License is `Apache-2.0 AND CC-BY-4.0`: the code is Apache-2.0 and the license and copyright detection data is CC-BY-4.0, as upstream's NOTICE says. An earlier catalog entry listed Apache-2.0 alone.
