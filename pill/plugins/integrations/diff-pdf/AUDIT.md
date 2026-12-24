# diff-pdf: audit

Audited 2026-12-13. Sums computed in a clean cloud sandbox.

| | |
|---|---|
| Upstream | https://github.com/vslavik/diff-pdf |
| License | `GPL-2.0-or-later` |
| Program | `diff-pdf` (open_source_cli, runtime `cli`) |
| Pin | `brew_fallback` `diff-pdf` at `0.5.3` or later (the node holds the version of the Homebrew keg its program runs from to the pin as the oldest taken), `no_auto_update: true` |
| Auth | `none` |
| Category | `accounting_legal` / `legal` |

## Provenance

diff-pdf 0.5.3, installed through Homebrew's `diff-pdf` formula (the version Homebrew ships today).

| File | SHA-256 |
|---|---|
| `diff-pdf-0.5.3.tar.gz (source, the Homebrew formula's url)` | `dc4004fe1199eebf381b5e0f2a60b6b59ff73434730e4f0aae1e0d02fa171b98` |

Computed in the sandbox; matches the Homebrew formula's `sha256`.

## Telemetry

None. A local wxWidgets/Poppler/Cairo program with no network code.

`env_overrides`: none needed. pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies.

## Updates

No self-update command exists.

## Network

None.

## Credentials

`none`.

## Blocked subcommands

None: it has no subcommands.

## Checks

- argv only: `runtime.command` is the bare program name; nothing runs through a shell.
- No webhooks: no listener is reachable through allowed commands, `permissions.public_webhook` is absent, and there are no triggers.
- No TLS downgrades: no `*_VERIFY_SSL`, `NODE_TLS_REJECT_UNAUTHORIZED`, `*_INSECURE` or CA-override variable is set.
- No artificial fences: the safety notes ask for confirmation only where the upstream action is destructive or reaches other people.

## Known gaps and design notes

- **Why `brew_fallback`:** upstream publishes only a source tarball and a Windows zip (0.6.0, 2026-12-02); there is no macOS or Linux binary to pin. Homebrew-core is still on 0.5.3, so 0.5.3 is the pin; a reviewed manifest bump to 0.6.0 follows once Homebrew ships it.
- **Version check:** Homebrew ships `0.5.3` as revision 1 (`0.5.3_1`), and diff-pdf has no `--version` option (`diff-pdf.cpp` options list). The installed version can only be read from Homebrew's own record (`brew list --versions diff-pdf`), compared without the `_1` revision suffix, which the manifest's version syntax cannot hold. The node reads the same record from the keg the linked `diff-pdf` resolves to (`<prefix>/Cellar/diff-pdf/0.5.3_1/bin/diff-pdf`), never the program's `--version`, and `0.5.3_1` counts as `0.5.3`.
- Homebrew has bottles for Apple silicon macOS and Linux only; Intel Macs build from source (wxWidgets, Poppler, Cairo), and Linux nodes need Homebrew. The setup note says so.
- License is `GPL-2.0-or-later` (as upstream's COPYING and the Homebrew formula say), more precise than the earlier catalog entry's `GPL-2.0`.
- `--view` opens a GUI window; `runtime.blocked_flags` refuses it and the safety notes say never to pass it. `-v` is `--verbose` and is not blocked.

## Blocked flags (`runtime.blocked_flags`)

The runner refuses these flags when a caller passes them, before anything starts: a one-letter flag inside any short-flag cluster (case-sensitive), a longer flag by its exact name before `=` in any ASCII case, and a scoped flag wherever its subcommand runs, also behind leading flags and after `--`. Pinned `runtime.args` and the runner's profile flag are never refused. A CLI's own aliases, abbreviated long flags, camelCase spellings and `@file` response files are matched only where they are listed here by name. `test_args`, `login_args` and triggers pass (`crates/plugin/tests/builtin_blocked_flags.rs`).

- `--view` (global)
