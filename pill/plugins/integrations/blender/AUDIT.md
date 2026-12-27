# Blender (Baku) — integration audit

Audit record for the built-in `dev.pill.blender` manifest ([pill-plugin.json](pill-plugin.json)), 2026-12-14. The integration keeps its id and is still read as **Blender**; what runs behind it moves from stock headless Blender to **Baku** (`ba`, the manifest's `name`), which drives an in-process Blender 5.3 for agents.

## Upstream

|  |  |
|---|---|
| Repository | https://github.com/anomalyco/baku |
| License (SPDX) | `GPL-3.0-or-later` — the repository's LICENSE: "Baku links directly against Blender 5.3 in-process via libbaku.so. In accordance with Blender's licensing terms, the entire Baku codebase is licensed under the GNU General Public License, version 3 or (at your option) any later version." GitHub's license API reports `NOASSERTION` because of that preamble; the text is the GPL-3.0 with the "or later" grant. Pill runs it only as an external subprocess. |
| Program | `ba` (with `ba-daemon` beside it in the archive) |
| Pinned version | `0.6.0` (tag `v0.6.0`, published 2026-12-13) |
| Platforms | `darwin_arm64` (macOS on Apple silicon) and `linux_x86_64`. The release also carries `baku-0.6.0-windows-x64.zip` (signed in the same `SHA256SUMS`), but upstream's README and installer support Linux x64 and macOS on Apple silicon only and call Windows a source build (`tools/windows.md`), so Windows is not offered here. |

## Provenance and checksums

Strategy `github_release`: Pill downloads the platform's archive over HTTPS and refuses it unless its SHA-256 matches.

| Platform | Artifact | SHA-256 |
|---|---|---|
| darwin_arm64 | [baku-0.6.0-darwin-arm64.tar.xz](https://github.com/anomalyco/baku/releases/download/v0.6.0/baku-0.6.0-darwin-arm64.tar.xz) | `c510551d3a95f6fda97b01c07eecbf977d87c73f8168226df780b43e6d285a43` |
| linux_x86_64 | [baku-0.6.0-linux-x64.tar.zst](https://github.com/anomalyco/baku/releases/download/v0.6.0/baku-0.6.0-linux-x64.tar.zst) | `22701950539b75bafec0cae99d4ede942c3465693bddd0935493ddf4956de2ff` |

- **Where each sum came from:** the release's own `SHA256SUMS` (https://github.com/anomalyco/baku/releases/download/v0.6.0/SHA256SUMS). Both lines match the SHA-256 digests GitHub reports for the two assets.
- **Signature (ed25519), checked:** `SHA256SUMS` carries the release key's ed25519 signature twice, and both were verified on 2026-12-14 against the key pinned in upstream's own `install.sh` for this tag:
  - `SHA256SUMS.sig` with OpenSSL 3.5 (`pkeyutl -verify -pubin -rawin`), public key `MCowBQYDK2VwAyEAAt8jJobLcHiZpA1WliDab0u/OZu5Zi4y8ojh+4AwpPs=`: "Signature Verified Successfully".
  - `SHA256SUMS.sshsig` with `ssh-keygen -Y verify`, namespace `anomaly.baku`, key `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIALfIyaGy3B4maQNVpYg2m9LvzmbuWYuMvKI4fuAMKT7` (fingerprint `SHA256:Sh1b2FbriGdSYMJXQEqsMVbqM7fLtYanLb/KH1/jgxQ`): "Good "anomaly.baku" signature".
  The signature is checked here, at audit time, because the installer has no signature step: the SHA-256 pins above are what Pill enforces at install, and they are the signed sums.
- **Program inside the archive:** `baku-0.6.0-<platform>/bin/ba`, with `bin/ba-daemon`, `lib/` (the Blender library) and `skills/baku` beside it (upstream `install.sh` checks for exactly these). The archives are 186 MiB (`.tar.xz`) and 320 MiB (`.tar.zst`) and were not downloaded for this audit; their sums are the signed ones.
- **`asset_pattern`:** left out. The program sits under a per-platform folder (`baku-0.6.0-darwin-arm64/bin/ba`, `baku-0.6.0-linux-x64/bin/ba`) and the install contract takes one `asset_pattern` for all platforms, as with the previous Blender manifest. Follow-up: a per-platform `asset_pattern` (or a `{target}` placeholder). The installer also unpacks only uncompressed tar today, so `.tar.xz` and `.tar.zst` wait on the same work.

## Runtime

- argv: `ba <caller arguments>` — no shell, `execution_locality: any_node`, `os_support`: macos, linux.
- **`BAKU_RUNTIME_DIR` hygiene:** `profiles.config_dir_env` is `BAKU_RUNTIME_DIR`, so each profile's sessions, sockets and daemon state live in the profile's own folder, never in the member's `~/.baku`. Upstream documents the variable for exactly this ("In a sandbox where `~/.baku` isn't writable, run `ba` with `BAKU_RUNTIME_DIR=/tmp/baku`"). XDG isolation applies too. One path stays outside it: the GPU slot locks, `~/.baku/gpu-slot-<n>.lock`, which upstream keeps in the user's home "whatever BAKU_RUNTIME_DIR says, because the GPU belongs to the machine" (`default_gpu_slot_prefix` in `crates/ba-supervisor/src/paths.rs`). They are empty lock files shared by every Baku daemon of that user; nothing in them is a profile's.
- `blocked_subcommands`: none. The CLI's commands (read from `crates/ba-cli/src/main.rs` at `v0.6.0`) are `--help`, `--version`, `guide`, `describe`, `commands`, `search`, `daemon`, `session.list`, `mcp`, task words and registry commands. None installs or updates code. `ba daemon` takes only `start`, `stop`, `status`, `restart` and `list` with `--all` or `--kill`: no address, port or listen flag, and its state lives under the runtime directory (`Paths::resolve(runtime_dir)`).
- **Files a script can reach.** `script.run` runs a confined JavaScript program (no network, process or timer access), but its `fs` reads and writes files under a `root` the caller names, any absolute directory, and a `path` without a root may be any readable file (`crates/ba-spec/src/specs/script.rs`). Through Pill, an agent with Standard can therefore read and write the hosting machine's files where the program may, as with the file paths FFmpeg or Pandoc take. What actually confines it is the runner's path confinement, not this manifest.
- `ba mcp --session <name>` is upstream's MCP server over stdio. Pill runs `ba` as a CLI; the MCP form is noted for agents in the skill.
- **Post-install check:** `auth.test_args` is `ba --session pill-setup session.ping`, and `auth.test_cleanup_args` is `ba --session pill-setup session.shutdown`: upstream's own pair (README step 4, "Check it: ba --session setup session.ping, then ba --session setup session.shutdown"). Setup runs the cleanup right after the ping, passed or not, so no warm Blender is left running; agents never run it. Both the hub's probe plan (`plan_probe`) and the node's probe run it.
- **Deferred:** registering the bundled Psychoscript skill (`skills/baku`) and wiring `ba mcp` are follow-up runtime work.
- **Bundled skill:** the archive ships the Psychoscript skill at `skills/baku`. The manifest contract has no key that registers a skill from an install, so registering it is a follow-up for the centralized skills work; `agent_hints` points agents at `ba guide` and `ba describe`, which answer from the same registry.

## Telemetry, self-updates and listeners

- No telemetry: the README and the CLI's entry point name none, and the CLI has no command that phones home.
- No self-updater in `ba`: updates are upstream's `install.sh` swapping a `current` link, which Pill never runs. The release service (`anoma.ly`) is used only by that script.
- No listener, no webhook, no tunnel: the manifest has no `triggers`, and `permissions.public_webhook` is absent. `permissions.network` is empty: Baku renders locally.
- No TLS-weakening variable is set anywhere in the manifest.

## Network, sign-in and profiles

- Nothing to sign in to (`auth.flow: none`).
- One profile per node (`multi_profile: false`), kept apart by XDG and `BAKU_RUNTIME_DIR`.
- Linux needs the X11 and OpenGL client libraries stock Blender needs (`libX11`, `libXext`, `libSM`, `libICE`, `libGL`), even headless. Its `.tar.zst` is decompressed by the node itself (`ruzstd`), so no external `zstd` is needed. GPU rendering needs the NVIDIA driver on Linux, Metal on macOS.

## Catalog

- Read as **Blender** (`display_name`), the product people know; `name` is **Baku**, the tool that runs, so "What runs" says Baku (`ba`), as Your Browser's says BrowserSkill. Category `web_media_design`, shelf `design_3d`.
- Summary "Builds and renders 3D scenes without opening the app" (52 characters).
- Aliases `Psychoscript` and `3D` (from the integration catalog). Baku's own name and its program are in `tags` (`baku`, `ba`), so search finds them too.

## Blocked flags (`runtime.blocked_flags`)

The runner refuses these flags when a caller passes them, before anything starts: a one-letter flag inside any short-flag cluster (case-sensitive), a longer flag by its exact name before `=` in any ASCII case, and a scoped flag wherever its subcommand runs, also behind leading flags and after `--`. Pinned `runtime.args` and the runner's profile flag are never refused. A CLI's own aliases, abbreviated long flags, camelCase spellings and `@file` response files are matched only where they are listed here by name. `test_args`, `login_args` and triggers pass (`crates/plugin/tests/builtin_blocked_flags.rs`).

- `--runtime-dir` (global)
- `--socket` (global)
- `--token` (global)

Verified against baku `ba` 0.6.0 (`crates/ba-cli/src/args.rs`, `main.rs`): global flags are exact `--name v` or `--name=v`, case-sensitive, with no short forms. `--runtime-dir` overrides the profile's `BAKU_RUNTIME_DIR` (and `ba mcp` re-exports it, `main.rs`), `--socket` points at any daemon and skips the protocol check and auto-start, and `--token` would put the daemon's token in argv: all three are blocked. `--session` and `--json` are untouched, so `test_args` (`--session pill-setup session.ping`) runs.

## No Read-only level (2026-12-27)

`runtime.capability_tiers` is Standard alone; Read-only is gone. Before this, a profile kept at Read-only ran `script.run`, which reads and writes files anywhere the machine's user can. Every command the pinned 0.6.0 lists was looked at in its source (`crates/ba-cli/src/args.rs`, `main.rs`, `session.rs`, `crates/ba-spec/src/specs`), and most of those below were run (Linux x86_64, SHA-256 checked). That machine lacks what Blender needs, so its daemon was started and ended at once, and no scene was looked at:

- **Looking at a scene starts Blender.** Every command that reads a session (`session.ping`, `session.info`, `scene.inspect`, `config.get`, `schema.search`) starts its daemon where there is none (`Start::for_command`), and keeps it running. `--no-start` stops that, but a caller has to pass it, and then there is a scene only if someone at Standard left one open.
- **Baku's own "not mutating" mark is about the scene, not the disk.** `asset.export` and `image.save` carry it and write files.
- **The setup check needs a session.** `auth.test_args` is `session.ping`. `--session` may stand after the command as well as before it, so its place is not what rules this out.
- **What neither starts Blender nor writes is too little to call a level**: the manual (`guide`, `describe`, `commands`, `search`, `version`), the names and state of sessions (`session.list`, `daemon list`, `daemon status`), and the progress of renders someone else started (`job.list`, `job.status`, `job.wait`).

`ba mcp` offers the same commands over stdio and opens no port. It takes `--session` and `--no-output-schema`; `--runtime-dir`, `--socket` and `--token` are blocked there as everywhere.

A profile kept at Read-only from before is refused every call until its owner raises it: **Raise to Standard** on the profile's page. A project granted Read-only needs its access set to Standard.
