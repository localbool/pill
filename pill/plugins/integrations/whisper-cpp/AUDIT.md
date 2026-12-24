# whisper.cpp — integration audit

Audit record for the built-in `dev.pill.whisper-cpp` manifest ([pill-plugin.json](pill-plugin.json)), 2026-12-18.

## Upstream

|  |  |
|---|---|
| Repository | https://github.com/ggml-org/whisper.cpp |
| License (SPDX) | `MIT` |
| Program | `whisper-cli` (the formula also installs `whisper-server`, `whisper-bench` and others; only `whisper-cli` is run) |
| Pinned version | `1.9.6` (release `v1.9.6`, 2026-11-23) |
| Why this version | Latest whisper.cpp release, and the version Homebrew's `whisper.cpp` formula ships. |

## Provenance and checksums

Strategy `brew_fallback`: the `v1.9.6` GitHub release carries no binaries at all (source only), so there is no upstream binary to pin by checksum. Homebrew's `whisper.cpp` formula (the formula was renamed from `whisper-cpp`; `package_spec` uses the current name) is the fallback the guide allows where nothing else ships the tool. Apple silicon Macs get a bottle; there is no Intel Mac bottle, so Homebrew builds it from source there. Linux nodes need Homebrew (Linuxbrew) and get the x86_64 or arm64 bottle.

| Artifact | SHA-256 |
|---|---|
| whisper.cpp v1.9.6 source tarball (GitHub tag) | `7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445` |
| bottle arm64_golden_gate | `d117c2ce6d54f7c47dcb8bd245165bb0df3a1434ac126d5d7ba12f3fb8dc641b` |
| bottle arm64_tahoe | `8399aa3bbc282efe6b063cc3c97952b41ff117e309f79b5cf0f9e6f40944f46a` |
| bottle arm64_sequoia | `0e028d24f8e0a5d7bf7f8167d81d6034458228dbe75fc17e1a1ed1e07390efa4` |
| bottle x86_64_linux | `6792fe5f842d493a0e86edeee2b865baa276299a9edeaa8fc1ddcbb4d132bf03` |
| bottle arm64_linux | `424d67446e4fd2f0a7ae331ccdc8e002f93ca9f7c643e44995d1e6f3f282e798` |

- Bottle and source sums are from Homebrew's formula API, read in a clean cloud sandbox after `brew update`.
- Pill refuses the install unless the `whisper-cli` that runs is in a Homebrew keg (`<prefix>/Cellar/<formula>/<version>`) at the pinned version or a later release: homebrew-core installs its formula's current release, so the pin is the oldest taken. There is no Pill-side checksum pin for brew; the sums are recorded here for comparison.

## Live run

In a clean cloud sandbox, in Homebrew's own Linux image (Homebrew 7.0.21, after `brew update`), exactly as Pill installs it:

- `brew install --formula whisper.cpp`: installed 1.9.6 (`brew list --versions`). `whisper-cli --version` prints `whisper.cpp version: 1.9.6`; the version check reads `1.9.6` from the keg `whisper-cli` runs from. The formula installs `whisper-cli`, `whisper-server`, `whisper-stream`, `whisper-bench`, `whisper-command`, `whisper-lsp`, `whisper-quantize`, `whisper-talk-llama` and `whisper-vad-speech-segments`; only `whisper-cli` is run.
- `whisper-cli -m ggml-tiny.en.bin -f speech16.wav -ml 1 -sow -oj -osrt -of speech -np` on 3.4 s of synthesized speech (16 kHz mono WAV): exit 0, one cue per word in both files (`Hello` 0.26 to 0.37 s, `from` 0.37 to 0.67 s, ... `timing.` 2.68 to 3.36 s), with millisecond `offsets` in the JSON. The tiny model heard "Pill" as "Peel", which is why `safety_notes` treats transcripts as drafts.
- `whisper-cli --help` lists `-ml`/`--max-len`, `-sow`/`--split-on-word`, `-osrt`, `-ovtt`, `-oj`, `-ojf`, `-np`/`--no-prints`, `-l`/`--language` (`auto` to detect) and `-dtw` (token-level timestamps).

## Models

`whisper-cli` downloads nothing: the caller names a ggml model file with `-m`. The models are published in the `ggerganov/whisper.cpp` repository on Hugging Face (the upstream's own `models/download-ggml-model.sh` fetches from there). `ggml-tiny.en.bin` used above: 77,704,715 bytes, SHA-256 `921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f`. `safety_notes` asks agents to check a model's checksum before use; the Hugging Face integration can fetch one.

## Runtime

- argv: `whisper-cli --no-prints <caller arguments>`; no shell; `execution_locality: any_node`; `os_support`: macos, linux.
- Fixed `runtime.args`: `--no-prints` keeps model-loading and timing logs off stderr, so a run returns the transcript and the files it wrote.
- Input: 16 kHz WAV is what the live run used and what upstream's examples use; `safety_notes` gives the FFmpeg conversion for anything else.
- Output: with `--no-prints` the timed transcript goes to stdout. `-osrt`, `-ovtt`, `-otxt`, `-olrc`, `-ocsv`, `-oj` (`-ojf` full, with token timings) write `<-of path or input>.<ext>`, truncating it (`examples/cli/cli.cpp`). `-ml 1 -sow` gives one word per segment, which is word-level timing.

## Blocked flags (`runtime.blocked_flags`)

`whisper-cli` matches option names exactly (`cli.cpp`), so each short and long name is listed once and no prefixes are needed.

- At every level: `-owts`, `--output-words`. It writes a shell script that holds the input's path unescaped and is meant to be `source`d, plus `<input>.filters` beside the input. `-ojf -ml 1 -sow` gives the same word timings as data.
- At `read_only`: every option that writes a file, `-of`/`--output-file`, `-otxt`/`--output-txt`, `-ovtt`/`--output-vtt`, `-osrt`/`--output-srt`, `-olrc`/`--output-lrc`, `-ocsv`/`--output-csv`, `-oj`/`--output-json`, `-ojf`/`--output-json-full` and `-ls`/`--log-score` (it writes token scores to `<input>.score.txt` through the same truncating writer). A Read-only caller still gets the timed transcript on stdout.
- `env_overrides`: none needed; Pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies.
- `blocked_subcommands`: none; `whisper-cli` has no subcommands. The HTTP server is a separate program (`whisper-server`) that this manifest never runs.

## Telemetry, self-updates and listeners

- No telemetry, no update check, no network access, no listener in `whisper-cli`.
- No TLS-weakening variable is set anywhere in the manifest.
- No webhook or tunnel: no `triggers`, and `permissions.public_webhook` is absent.

## Network, sign-in and profiles

- `permissions.network`: none. Audio never leaves the machine.
- `auth.flow: none`.
- Profiles: `xdg_env`, `multi_profile: false`.

## Known gaps

- `brew_fallback` pins the version string, not the bytes (a rebuilt bottle `1.9.6_1` still reports `1.9.6`). If upstream ships macOS and Linux binaries, switch to `github_release`.
- Transcripts are drafts: `safety_notes` asks for a human check of names, numbers and overlapping speech.
