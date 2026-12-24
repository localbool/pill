# VHS — integration audit

Audit record for the built-in `dev.pill.vhs` manifest ([pill-plugin.json](pill-plugin.json)), 2026-12-18.

## Upstream

|  |  |
|---|---|
| Repository | https://github.com/charmbracelet/vhs |
| License (SPDX) | `MIT` |
| Program | `vhs` |
| Pinned version | `2.0.1` (release `v2.0.1`, 2026-12-16) |
| Why this version | Latest VHS release. `vhs --version` reports `vhs version v2.0.1 (7952ba1)`. |

## Provenance and checksums

Strategy `github_release`: Pill downloads the platform's archive over HTTPS and refuses it unless its SHA-256 matches.

| Platform | Artifact | SHA-256 |
|---|---|---|
| darwin_arm64 | [vhs_2.0.1_Darwin_arm64.tar.gz](https://github.com/charmbracelet/vhs/releases/download/v2.0.1/vhs_2.0.1_Darwin_arm64.tar.gz) | `fd6ebdca9c4d824926c6eaf1d52c3ab164d47b122bcd155dbcb5bb8d0c5d0438` |
| darwin_x86_64 | [vhs_2.0.1_Darwin_x86_64.tar.gz](https://github.com/charmbracelet/vhs/releases/download/v2.0.1/vhs_2.0.1_Darwin_x86_64.tar.gz) | `f83030b8caec560ba00635207e807b189b716eba6a2835374d557a93ec97dab1` |
| linux_x86_64 | [vhs_2.0.1_Linux_x86_64.tar.gz](https://github.com/charmbracelet/vhs/releases/download/v2.0.1/vhs_2.0.1_Linux_x86_64.tar.gz) | `3924d3e9fc9ae84704171475c4bc3d139a22b292025ed9d1c26dca1bd73ae9f2` |
| linux_arm64 | [vhs_2.0.1_Linux_arm64.tar.gz](https://github.com/charmbracelet/vhs/releases/download/v2.0.1/vhs_2.0.1_Linux_arm64.tar.gz) | `40dd3f91461e95c20193bbec9b76089d1c164638a883e1cc9c83b588036f77a0` |
| windows_x86_64 | [vhs_2.0.1_Windows_x86_64.zip](https://github.com/charmbracelet/vhs/releases/download/v2.0.1/vhs_2.0.1_Windows_x86_64.zip) | `b2177702508861425704e7ee8d1bc815f6f4dbd98267030ad06fa0491cedd077` |

- Each archive was downloaded in a clean cloud sandbox and its SHA-256 recomputed with `sha256sum`. Every sum matches both the release's `checksums.txt` (signed with Sigstore, `checksums.txt.sigstore.json`) and GitHub's own asset digest.
- The program sits at `vhs_2.0.1_<Os>_<arch>/vhs` (`vhs.exe` on Windows). `asset_pattern` is left out: the folder name uses `Darwin`/`Linux`, which no placeholder spells, and each archive holds one `vhs`, which the installer finds by name.

## Live run

On Linux x86_64 in a clean cloud sandbox with `ffmpeg` and `bash` on `PATH` and no `ttyd` (the image also had Chrome, which VHS 2 has no code to start):

- `vhs validate demo.tape`: exit 0. `vhs themes`: lists the themes (`3024 Day`, `3024 Night`, ...).
- `vhs demo.tape` (`Output demo.gif`, `Set Width 640`, `Set Height 300`, `Type "echo hello from a tape"`, `Enter`, `Sleep 1s`): exit 0, a 640 x 300 GIF. A second tape at 600 x 260 rendered the same way.

## Dependencies

VHS 2 draws the terminal itself: it runs the shell in a pseudo-terminal (`creack/pty`, `charmbracelet/x/xpty`) and renders cells with its own typesetter (`go-text/typesetting`). Earlier releases drove `ttyd` in a headless Chrome; 2.0.1 uses neither (no `go-rod` in `go.mod`, and the sandbox had no `ttyd`). `ensureDependencies()` in `main.go` checks only for `ffmpeg` and the default shell. `setup_note` says ffmpeg is needed.

## Runtime

- argv: `vhs <caller arguments>`; no shell around it; `execution_locality: any_node`; `os_support`: macos, linux, windows.
- **A tape is a program.** Every `Type` line is typed into a real shell (bash by default, or the tape's `Set Shell`) running as the member. Running a tape runs its commands. `safety_notes` says to read a tape before running it, and, like every connected integration, threads on other machines or in sandboxes may call it through the hub by default once their project has an access grant. A call from elsewhere runs on the host in a scratch folder of its own, may run only VHS's own programs (so a tape's shell is refused there), and the owner can turn such calls off with the "Other machines and sandboxes" switch in Settings.
- `tier_subcommands`: at `read_only`, only `validate` (parses tapes without running them) and `themes`.
- `blocked_subcommands`:
  - `publish`: uploads a GIF to `vhs.charm.sh` (a public share host) over SSH with a key it makes.
  - `serve`: starts VHS's SSH server, a listener.
  - `record`: interactive; reads keystrokes from the terminal until stopped, so a one-shot call never returns.
- `env_overrides`: none needed; Pill's baseline applies.

## Blocked flags (`runtime.blocked_flags`)

- `--publish` and `-p` (global): publish after rendering. VHS uses cobra, which takes no abbreviated long flags.

`VHS_PUBLISH=true` also publishes (`main.go`). A run inherits only `PATH`, `HOME`, `USER`, `LANG`, `TZ`, `TMPDIR` and certificate variables, so a call cannot set it; a tape's `Env` line sets variables for the recorded shell, not for VHS.

## Telemetry, self-updates and listeners

- No telemetry and no update check: the only network code is `publish` (SSH to `vhs.charm.sh`) and `serve` (an SSH listener), both blocked.
- No TLS-weakening variable is set anywhere in the manifest.
- No webhook or tunnel: no `triggers`, and `permissions.public_webhook` is absent.

## Network, sign-in and profiles

- `permissions.network`: none. A tape's own commands reach whatever they reach, as they would typed by hand.
- `auth.flow: none`.
- Profiles: `xdg_env`, `multi_profile: false`.

## Known gaps

- A tape's `Output` and `Screenshot` lines write wherever they point, and `Source` reads other tapes. `safety_notes` asks agents to keep outputs in the working folder.
