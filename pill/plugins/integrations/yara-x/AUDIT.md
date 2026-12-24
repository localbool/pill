# YARA-X: audit

`dev.pill.yara-x` · package `0.1.0` · audited 2026-12-18.

| | |
|---|---|
| Upstream | https://github.com/VirusTotal/yara-x |
| License | `BSD-3-Clause` |
| Program | `yr` |
| Pinned | `1.25.0` via `github_release` |
| Catalog | `security_privacy` / `compliance_audits` · tier `open_source_cli` |
| Sign-in | `none` |
| Runs | `any_node` on macos, linux · levels `read_only`, `standard` |

## Provenance

GitHub Releases `VirusTotal/yara-x` tag `v1.25.0`, published 2026-11-26 (`yara-x-v1.25.0-<target>.tar.gz`); each archive holds the single program `yr`. The `yara-x-capi-*` archives (the C library) are not used.

Upstream publishes no checksum file or signature for these archives, and the release is not marked immutable. Every SHA-256 below is GitHub's own asset digest, computed again from the downloaded file in a clean cloud sandbox; the pin keeps any re-upload out.

| Platform | File | SHA-256 | GitHub digest |
|---|---|---|---|
| `darwin_arm64` | `yara-x-v1.25.0-aarch64-apple-darwin.tar.gz` | `67d44ab94d746a1f493315764a60b1c17f5aeb2bd0bc2ad7848545a572a3f099` | match |
| `darwin_x86_64` | `yara-x-v1.25.0-x86_64-apple-darwin.tar.gz` | `a18674b2412a332a86fd3821a63a99f067d84ecb73d39a4d7965d9b6d86d8b08` | match |
| `linux_x86_64` | `yara-x-v1.25.0-x86_64-unknown-linux-gnu.tar.gz` | `d41f47bf8f22fd68c70ca4d72c1d26276a81b247b23afb48acc19944ac2a3cd8` | match |
| `linux_arm64` | `yara-x-v1.25.0-aarch64-unknown-linux-gnu.tar.gz` | `06d73202cfccaa842c883083988812fe1e484241f563f41a2c0bfcd2d33a51c4` | match |

## Telemetry and updates

None, and no network at all: the command-line crate (`cli/Cargo.toml`) depends on no HTTP or socket library, and `yr` never checks for or installs updates. Rules and scanned files stay on the machine. `no_auto_update` is `true`; pill's baseline also sets `DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1` and `DISABLE_TELEMETRY=1`. The manifest sets no `env_overrides` and declares no network hosts.

## Levels

`runtime.tier_subcommands` allow-lists read-only runs (clap, subcommands as named in `cli/src/commands/mod.rs`; no aliases):

- **Read-only**: `scan`, `check`, `dump`, `deps`, `completion`. They read rules and files and print results.
- **Standard** runs everything: also `compile` (writes a compiled rules file, `-o`), `fmt` (rewrites rule files in place unless `--check`) and `fix` (rewrites rule sources unless `--dry-run`).

`debug` is built only with upstream's `debug-cmd` feature, which release builds leave out.

## Blocked subcommands

None: no subcommand reaches the network, opens a listener or changes anything outside the files it is pointed at.

## Webhooks and listeners

None. The manifest declares no triggers.

## Profiles

Single profile. `yr` reads an optional `~/.yara-x.toml` (formatting and check settings, `cli/src/main.rs`); on Linux that is the profile's own home, on macOS the machine user's own file. It holds no secrets.

## Advisories

OSV queries for `crates.io:yara-x@1.25.0` and `crates.io:yara-x-cli@1.25.0` on 2026-12-18: no known vulnerabilities.

## Checks

In a clean cloud sandbox (Ubuntu 24.04, x86_64), with the pinned Linux build:

- all four downloads matched their SHA-256, and the Linux archive held `yr` alone;
- `yr --version` reported `1.25.0`;
- `yr check` accepted a test rule and reported an error for a rule naming an undefined string;
- `yr scan -r` matched the rule on a file holding its text marker and on one starting with the `MZ` header bytes, and not on a clean file; `--output-format=ndjson` gave the same match as JSON;
- `yr compile` wrote a compiled rule file that `yr scan -C` then matched with.

## Notes

- Samples handed to `scan` may be live malware: agents are told to scan them, never run them.
