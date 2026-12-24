# Lean 4 — integration audit

Audit record for the built-in `dev.pill.lean4` manifest ([pill-plugin.json](pill-plugin.json)), 2026-12-13.

## Upstream

|  |  |
|---|---|
| Repository | https://github.com/leanprover/lean4 |
| License (SPDX) | `Apache-2.0` |
| Program | `lean` |
| Pinned version | `4.36.0` (upstream release 2026-11-16) |
| Why this version | Latest stable Lean 4 toolchain (`v4.36.0`). Installed directly from the release, not through `elan`, which updates toolchains by itself. |

## Provenance and checksums

Strategy `github_release`: Pill downloads the platform's file over HTTPS and refuses it unless its SHA-256 matches.

| Platform | Artifact | SHA-256 |
|---|---|---|
| darwin_arm64 | [lean-4.36.0-darwin_aarch64.tar.zst](https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-darwin_aarch64.tar.zst) | `49acada8749ad1343eff1224a3d2510ac61ed53363d37b5e738e8c587e7deabd` |
| darwin_x86_64 | [lean-4.36.0-darwin.tar.zst](https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-darwin.tar.zst) | `476f9dcf7bee6a070e39a6b15cab7ada48b0086bd91d6e61aa1a454d3da409ce` |
| linux_x86_64 | [lean-4.36.0-linux.tar.zst](https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-linux.tar.zst) | `2b7ab1ed8b92d2e6abfaf41344823b510064dbc9c0260cac73eb496ab2dea6eb` |
| linux_arm64 | [lean-4.36.0-linux_aarch64.tar.zst](https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-linux_aarch64.tar.zst) | `35471998152191ef809418ce5bf61f8fc5f209e5e3be05b48bdc4949fdb3e726` |
| windows_x86_64 | [lean-4.36.0-windows.tar.zst](https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-windows.tar.zst) | `8b910f5395fe13b70f2f662831e3fdbd523686e4ec999919927b1c18b505b696` |

- **Where each sum came from:** the release's own asset digest as GitHub publishes it (`digest: sha256:…` on each release asset of the upstream repository).
- **Recomputed, not copied:** every artifact above was downloaded again in a clean cloud sandbox and its SHA-256 recomputed with `sha256sum`; all matched.
- **Program inside the archive** (listed in the same sandbox):
  - `darwin_arm64`: `lean-4.36.0-darwin_aarch64/bin/lean`
  - `darwin_x86_64`: `lean-4.36.0-darwin/bin/lean`
  - `linux_x86_64`: `lean-4.36.0-linux/bin/lean`
  - `linux_arm64`: `lean-4.36.0-linux_aarch64/bin/lean`
  - `windows_x86_64`: `lean-4.36.0-windows/bin/lean.exe`
- **`asset_pattern`:** left out. The program sits at a different path on each platform (see above); with no pattern pinned, the node takes the one `lean` in the unpacked archive. Per-platform `asset_patterns` could pin each path instead.

## Runtime

- argv: `lean <caller arguments>` — no shell, `execution_locality: any_node`, `os_support`: macos, linux, windows.
- `env_overrides`: none needed (see Telemetry); Pill's baseline still applies.
- `blocked_subcommands`: none. `lean` has no subcommands, no self-update and no server mode (`--server` is the language server over stdio, not a network listener).

## Telemetry, self-updates and listeners

- Lean has no telemetry and no update check. `elan` (the toolchain manager that auto-updates) is deliberately not used.
- **Checking a file runs code.** Type-checking runs `#eval`, and `#eval` can start programs: `IO.Process.run {cmd := "id"}` printed the uid in testing. `--run` runs a file's `main`. `--plugin` and `--load-dynlib` load native libraries. All are named in `safety_notes`; the two flags are refused by `runtime.blocked_flags`. `--run` and `#eval` are not flags it can refuse and stay in `safety_notes`.
- Scope: the pinned build was checksum-verified and its `--help`/`--version` run in the sandbox. Its source was not re-audited line by line, so the telemetry findings rest on the upstream source and documentation for this release.
- No TLS-weakening variable (`NODE_TLS_REJECT_UNAUTHORIZED`, `PYTHONHTTPSVERIFY`, `*_INSECURE`, `*_CA_BUNDLE`, proxies) is set anywhere in the manifest.
- No webhook or tunnel is declared: the manifest has no `triggers`, and `permissions.public_webhook` is absent. Listener subcommands are blocked where the tool has them (see Runtime).

## Network, sign-in and profiles

- `permissions.network`: none. None. `lake` (which can fetch git dependencies) is not this integration's program.
- `auth.flow: none`. Nothing to sign in to.
- Profiles: `xdg_env`, `multi_profile: false`. One profile.

## Validation

Run in a sandbox on a `git archive` of the commit that carries this file:
- JSON Schema (python-jsonschema 4.23.0, Draft 2020-12): 0 errors against the manifest schema, including its revision at `288b34b56`.
- `IntegrationManifest::from_json` + `check(None, allow_built_in = true)` (`pill-plugin` crate): pass.
- Runner `check_blocked_subcommands`: no blocked entries; a normal call runs.

## Known gaps and follow-ups

- Each toolchain archive is 607.6–647.7 MB packed and **3.20–3.39 GB unpacked**, holding `bin/`, `lib/` and `include/`; `lean` fails without its `lib/`. The installer unpacks the whole verified archive, `.tar.zst` included, into the version's own folder and finds `lean` inside it, so `lib/` and `include/` stay beside it (the node's `InstallStep::Download` in `crates/node/src/integrations.rs`, which takes the one `lean` in the archive when no `asset_pattern` is pinned).
- Archives are `.tar.zst`. The node decompresses zstd itself (`ruzstd`, pure Rust; no external `zstd`). Each archive is past a node's default download (512 MiB) and unpack (1 GiB) caps, so this audited built-in raises them for itself alone (per-manifest overrides for audited built-ins only, ceilings 2 GiB / 4 GiB):
  - `install.max_download_bytes` **671088640** (640 MiB). Measured 4.36.0 downloads: 607,649,028 (linux), 609,060,873 (linux_aarch64), 615,922,273 (windows), 637,952,376 (darwin_aarch64), 647,745,019 B (darwin).
  - `install.max_unpacked_bytes` **3758096384** (3.5 GiB). Measured unpacked totals: 3,200,967,097 (darwin_aarch64), 3,216,410,722 (linux), 3,239,322,293 (darwin), 3,278,082,437 (linux_aarch64), 3,392,016,247 B (windows).
  - Unchanged and within the node's own caps: at most 18,901 tar entries (cap 20,000) and the largest file 349,611,978 B (`lib/lean/libLean.a`, cap 512 MiB); zstd window 8 MiB (cap 128 MiB). Measured in a clean cloud sandbox.
- A separate `lake` integration (or a second program per integration) could follow if projects need builds with dependencies.

## Blocked flags (`runtime.blocked_flags`)

The runner refuses these flags when a caller passes them, before anything starts: a one-letter flag inside any short-flag cluster (case-sensitive), a longer flag by its exact name before `=` in any ASCII case, and a scoped flag wherever its subcommand runs, also behind leading flags and after `--`. Pinned `runtime.args` and the runner's profile flag are never refused. A CLI's own aliases, abbreviated long flags, camelCase spellings and `@file` response files are matched only where they are listed here by name. `test_args`, `login_args` and triggers pass (`crates/plugin/tests/builtin_blocked_flags.rs`).

- `--plugin` (global)
- `-p` (global)
- `--pl` (global)
- `--plu` (global)
- `--plug` (global)
- `--plugi` (global)
- `--load-dynlib` (global)
- `--l` (global)
- `--lo` (global)
- `--loa` (global)
- `--load` (global)
- `--load-` (global)
- `--load-d` (global)
- `--load-dy` (global)
- `--load-dyn` (global)
- `--load-dynl` (global)
- `--load-dynli` (global)

Verified against Lean v4.36.0 `src/util/shell.cpp` (`g_long_options`, `g_opt_str`): `-p` is `--plugin`'s short form, and libc `getopt_long` takes any unique prefix of a long option. `--p` is ambiguous (`--profile`, `--print-prefix`, `--print-libdir`), so `--pl` through `--plugi` are blocked; `--load-dynlib` is the only long option starting with `l`, so `--l` through `--load-dynli` are blocked. Cost of one-letter `-p`: any single-dash word holding `p` is refused, so `-Dpp.all=true` or `-DautoImplicit=false` must be written as `-D pp.all=true`. Residual: `--run` and `#eval` in the checked file still run code (see above).
