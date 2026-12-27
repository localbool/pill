# MediaInfo — integration audit

Audit record for the built-in `dev.pill.mediainfo` manifest ([pill-plugin.json](pill-plugin.json)), 2026-12-18.

## Upstream

|  |  |
|---|---|
| Repository | https://github.com/MediaArea/MediaInfo (the library is https://github.com/MediaArea/MediaInfoLib) |
| License (SPDX) | `BSD-2-Clause` |
| Program | `mediainfo` (the command-line edition) |
| Pinned version | `26.12` (release `v26.12`, 2026-12-17) |
| Why this version | Latest MediaInfo release, and the version Homebrew's `media-info` formula ships. |

## Provenance and checksums

Strategy `brew_fallback`: MediaArea attaches no binaries to its GitHub releases. It publishes its own builds on `mediaarea.net`, but as a macOS disk image and per-distribution Linux packages, neither an archive Pill unpacks, so there is no single pinned download for every platform. Homebrew's `media-info` formula is the fallback the guide allows. Apple silicon Macs get a bottle; there is no Intel Mac bottle, so Homebrew builds it from source there. Linux nodes need Homebrew (Linuxbrew) and get the x86_64 or arm64 bottle.

| Artifact | SHA-256 |
|---|---|
| mediainfo_26.12.tar.xz (upstream source, mediaarea.net) | `d6861f5d30b3d55a57a08b1e194438c4a5e3f057320deaf88667ab78d2f481e2` |
| bottle arm64_golden_gate | `1d9165536a0acaa2e4eb0fc16405d673e9d1cb6cc3ca0aa5cabaefa0b04bffea` |
| bottle arm64_tahoe | `d5393a89302052021afc26b546d61fad3ceecb84c51deb326b555d378f1baeea` |
| bottle arm64_sequoia | `57ba24fe571f18268381fe93c96cc8ab0d11910f53d54923843cf890b5e912a5` |
| bottle x86_64_linux | `b0b12479d86a2c39159fecc1c4c7ea0d14b0c1611e74d3fd2f28dc2d2a1a5f3f` |
| bottle arm64_linux | `100f0a637d616c9744e4a46b650a7ad5cee014b404a86f1f37c9bd65a71f619b` |

- Bottle and source sums are from Homebrew's formula API, read in a clean cloud sandbox after `brew update`.
- Pill refuses the install unless the `mediainfo` that runs is in a Homebrew keg (`<prefix>/Cellar/mediainfo/<version>`) at the pinned version or a later release: homebrew-core installs its formula's current release, so the pin is the oldest taken. There is no Pill-side checksum pin for brew; the sums are recorded here for comparison.

## Live run

In a clean cloud sandbox, in Homebrew's own Linux image (Homebrew 7.0.21, after `brew update`), exactly as Pill installs it:

- `brew install --formula media-info`: poured `media-info--26.12.x86_64_linux.bottle.tar.gz`, 7 files. `mediainfo --version` prints `MediaInfo Command line,` / `MediaInfoLib - v26.12`, which the version check reads as `26.12`.
- `mediainfo --Output=JSON clip.mp4` on a 3.4 s 320 x 240 H.264/AAC test clip: General `MP4` / `Base Media`, 80 frames; Video `AVC` High@1.3, `FrameRate_Mode` `CFR`, 24.000 fps, 8-bit 4:2:0 progressive.
- `mediainfo --Inform="Video;%Format% %Width%x%Height% %FrameRate_Mode% %FrameRate% %colour_primaries% %transfer_characteristics%"`: `AVC 320x240 CFR 24.000 BT.709 BT.709`; the audio template gave `AAC 1 16000`.

## Runtime

- argv: `mediainfo <caller arguments>`; no shell; `execution_locality: any_node`; `os_support`: macos, linux.
- `env_overrides`: none needed; Pill's baseline applies.
- `blocked_subcommands`: none; `mediainfo` has no subcommands, no updater and no listener.
- It never writes to the file it reads, and the report goes to stdout. The two options that would write files are blocked (below).

## Blocked flags (`runtime.blocked_flags`)

MediaInfo lower-cases each option's name before `=` and matches it as `--name=` (`CLI_Main.cpp`, `CommandLine_Parser.cpp`); any other `--Name=Value` goes on to MediaInfoLib as a library option. Long flags are blocked in any ASCII case, so each name below covers every spelling the program reads. All hold at every level.

Writes:

- `--LogFile` writes the report to any path, truncating it (`CommandLine_Parser.cpp`); with `--Inform=` the text is the caller's own. stdout already carries the report.
- `--File_Duplicate` turns on MediaInfoLib's duplicate writer (`MediaInfo_Config_MediaInfo.cpp`, `Duplicate/File__Duplicate__Writer.cpp`), which appends stream bytes to `file://` targets or to a caller-given `memory://` address, and is compiled in by default.

Remote reading. MediaInfo reads remote inputs through libcurl (`http`, `https`, `ftp`, `sftp`, and more) and takes libcurl's security settings as options. Each that weakens a check or swaps trust material is blocked by name, on every call (long options match in any ASCII case, as MediaInfo reads them):

- `--Ssl_IgnoreSecurity` (turns off TLS certificate and host-name checks)
- `--Ssh_IgnoreSecurity` and `--Ssh_KnownHostsFileName` (turn off or replace SFTP host-key checks)
- `--Ssl_CertificateAuthorityFileName`, `--Ssl_CertificateAuthorityPath` and `--Ssl_CertificateRevocationListFileName` (replace the trusted roots and revocation list)
- `--Ssl_CertificateFileName` and `--Ssl_PrivateKeyFileName` (present a client certificate from a path the caller names)
- `--Ssh_PrivateKeyFileName` and `--Ssh_PublicKeyFileName` (sign in to an SFTP host with a key from a path the caller names)

## Blocked inputs (`runtime.blocked_arg_prefixes`)

`http://`, `https://`, `ftp://`, `ftps://`, `sftp://`, `scp://`, `file://`, `rtmp://`, `rtsp://`, `mms://`, `gopher://` and `dict://`. libcurl would fetch any of them, and an `sftp://` input signs in with `$HOME/.ssh/id_rsa` by itself for any host already in `known_hosts` (`Reader_libcurl.cpp`). So URL arguments are refused; a local playlist or reference file (HLS, DASH and the like) can still name URLs that MediaInfo opens, which no argument check can see.

The names are MediaInfoLib's own (`Source/MediaInfo/Reader/Reader_libcurl.cpp`), and the pinned build took `--Ssl_IgnoreSecurity=1` with exit 0, so they are blocked by name rather than left to fail.

## Coder paths from another machine (`runtime.block_coder_paths`)

MediaInfo opens URLs through libcurl (`sftp://host/x`, `ftp://`, `rtsp://` and the rest). `blocked_arg_prefixes` refuses the schemes it knows at a word's start; the manifest now also sets `"block_coder_paths": true`, so a call from another machine or a sandbox is refused any `scheme://` address anywhere in a word (`--Inform=ftp://host/x`), any single-colon scheme aimed at a host path, and any `:` or quote before one, on the hub before it is sent and on the node again. The manifest names no network host, so none of them could fetch anyway.

Its templates still pass: `--Inform="Video;%Width%x%Height% %FrameRate_Mode% %FrameRate% %colour_primaries% %transfer_characteristics%"` and `--Output=JSON` were checked against the rule. A run on the member's own machine is not held to it. The manifest declares no `triggers`.

## Telemetry, self-updates and listeners

- No telemetry and no update check in the command-line edition.
- No TLS-weakening variable is set anywhere in the manifest, and the options that would weaken TLS or SSH host checks are blocked (above).
- No webhook or tunnel: no `triggers`, and `permissions.public_webhook` is absent.

## Network, sign-in and profiles

- `permissions.network`: none. URL arguments are refused (above); a local playlist or reference file can still name URLs that MediaInfo opens.
- `auth.flow: none`.
- Profiles: `xdg_env`, `multi_profile: false`.

## Known gaps

- `brew_fallback` pins the version string, not the bytes.
- URL arguments are refused, but a local playlist or reference file (HLS, DASH and the like) can still name URLs that MediaInfo opens; argument checks cannot see inside a file.
- Tags describe what a file declares, not what decodes: `safety_notes` points to FFmpeg to prove frames.

## Working folder (`runtime.run_folder`: `thread`)

A call on the thread's own machine starts in the thread's folder, so relative names in the examples work and what the tool writes is kept. It is not confined there, as before: it could always be given any full path. What is new is what it finds where it starts. Traced on 2026-12-26 (`strace -f -e trace=%file`, Linux x86_64, in a folder of its own): `mediainfo --Output=JSON in.mp4` opened `in.mp4`, nothing else there.
