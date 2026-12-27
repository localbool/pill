# QPDF: audit

Audited 2026-12-13. Sums computed in a clean cloud sandbox.

| | |
|---|---|
| Upstream | https://github.com/qpdf/qpdf |
| License | `Apache-2.0` |
| Program | `qpdf` (open_source_cli, runtime `cli`) |
| Pin | `brew_fallback` `qpdf` at `12.4.3` or later (Homebrew installs its formula's current release; the node holds the version of the Homebrew keg its program runs from to the pin as the oldest taken), `no_auto_update: true` |
| Auth | `none` |
| Category | `accounting_legal` / `legal` |

## Provenance

qpdf 12.4.3 (GitHub release published 2026-12-05), installed through Homebrew's `qpdf` formula, which builds exactly that release.

| File | SHA-256 |
|---|---|
| `qpdf-12.4.3.tar.gz (source, the Homebrew formula's url)` | `c65364f01a47bdbbe3347288fcb47974138192b780827ef815fc677429733563` |
| `qpdf-12.4.3-bin-macos-arm64.zip` | `037bd95c5ebce1fea87ee4da7e4c03a0fa1dd3aba048965e0fd666280154f7bb` |
| `qpdf-12.4.3-bin-macos-x86_64.zip` | `0cb25c87144b084f4b964c032490c89d4af174cd6fde58204194250726f29778` |
| `qpdf-12.4.3-bin-linux-x86_64.zip` | `03de273657212297dd27d1c7d827e30b181a96dac7f0ce8466f20b38455c1781` |
| `qpdf-12.4.3-bin-linux-aarch64.zip` | `6141a6ab3e94f48de878748981c3a14601f56d504fca972fea642dc17595d67d` |

The source tarball sum was computed in the sandbox job and matches both upstream's signed `qpdf-12.4.3.sha256` and the Homebrew formula. The binary-zip sums are upstream's published values, recorded for provenance.

## Telemetry

None. qpdf is a C++ library and tool with no network code.

`env_overrides`: none needed. pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies.

## Updates

No self-update command exists.

## Network

None.

## Credentials

`none`.

## Blocked subcommands

None needed.

## Checks

- argv only: `runtime.command` is the bare program name; nothing runs through a shell.
- No webhooks: no listener is reachable through allowed commands, `permissions.public_webhook` is absent, and there are no triggers.
- No TLS downgrades: no `*_VERIFY_SSL`, `NODE_TLS_REJECT_UNAUTHORIZED`, `*_INSECURE` or CA-override variable is set.
- No artificial fences: the safety notes ask for confirmation only where the upstream action is destructive or reaches other people.

## Known gaps and design notes

- **Why `brew_fallback` and not `github_release`:** upstream's binary zips put `bin/qpdf` beside a shared `lib/libqpdf` it links against, but the installer stages one program file from an archive, so a staged `qpdf` could not find its library. The Linux AppImages are single files but need FUSE. Homebrew (macOS and Linuxbrew) builds the pinned 12.4.3 and pill refuses any other installed version. There is no checksum pin on this path, as the guide says.
- Homebrew has bottles for Apple silicon macOS and Linux only; Intel Macs build from source, and Linux nodes need Homebrew installed. The setup note says so.

## Levels (`runtime.capability_tiers`)

Standard alone. QPDF writes the outfile named positionally (`qpdf in.pdf out.pdf`), `--split-pages` writes a file per page, `--replace-input` overwrites, `--json-stream-data=file` writes stream files, and an `@argfile` hides any of these from the argv check. Inspection options (`--check`, `--json`, `--show-*`) are flags, which `runtime.tier_subcommands` cannot list, so there is no Read-only level.

## Working folder (`runtime.run_folder`: `thread`)

A call on the thread's own machine starts in the thread's folder, so relative names in the examples work and what the tool writes is kept. It is not confined there, as before: it could always be given any full path. What is new is what it finds where it starts. Traced on 2026-12-26 (`strace -f -e trace=%file`, Linux x86_64, in a folder of its own): `qpdf --empty --pages a.pdf b.pdf -- m.pdf` opened the three PDFs it was given, nothing else there.
