# ScanCode Toolkit: audit

Audited 2026-12-13. Sums computed in a clean cloud sandbox.

| | |
|---|---|
| Upstream | https://github.com/aboutcode-org/scancode-toolkit |
| License | `Apache-2.0 AND CC-BY-4.0` |
| Program | `scancode` (open_source_cli, runtime `cli`) |
| Pin | `uv` `scancode-toolkit` at exactly `33.0.0`, with `pylibmagic` at exactly `0.5.0`, `no_auto_update: true` |
| Auth | `none` |
| Category | `accounting_legal` / `compliance` |

## Provenance

PyPI `scancode-toolkit` 33.0.0 (published 2026-12-01), installed with `uv tool install --with pylibmagic==0.5.0 scancode-toolkit==33.0.0`, from wheels only.

| File | SHA-256 |
|---|---|
| `scancode_toolkit-33.0.0-py3-none-any.whl` | `c6cfaccc57428c05ef73d45aaec393c219eace21f8fbc7f179244f5d108aa055` |
| `scancode_toolkit-33.0.0.tar.gz` | `f8321f3347e97b33ea1e3956b60742be93ac8d9913859c7a58f0eaee800f1800` |

PyPI's published digests, re-read in the sandbox. Upstream's self-contained GitHub archives (150-270 MB per Python version, with a `configure` step) were not used.

## `libmagic` on Apple silicon and Linux arm64 (`install.with`)

ScanCode types files with `typecode`, which loads `libmagic` as it is imported: without one, every run ends at once with `NoMagicLibError`, `scancode --version` included. The library is meant to come from the `typecode-libmagic` plugin, which `typecode[full]` asks for. Its x86-64 wheels hold one. Its arm64 wheels, read 2026-12-27, are empty placeholders: `typecode_libmagic-5.39.210223-py3-none-macosx_11_0_arm64.whl` and the `manylinux_2_28_aarch64` one hold a zero-byte `typecode-libmagic/__init__.py` and their metadata, nothing else. There `typecode` falls back to a system copy, and a clean Mac has none.

`pylibmagic` 0.5.0 (BSD-3-Clause, no dependencies on Python 3.12) is installed beside it at an exact version (`pylibmagic==0.5.0`). Its wheels hold `libmagic` and its compiled database for macOS and Linux, each on x86-64 and arm64:

| File | SHA-256 |
|---|---|
| `pylibmagic-0.5.0-py3-none-macosx_11_0_arm64.whl` | `f403cf26e530fa45bcb260fed80f1cecc2df777f2d0239078a234b4f2f97dbf7` |
| `pylibmagic-0.5.0-py3-none-macosx_10_9_x86_64.whl` | `6e4aed7e50e7be87c33d7616393ec605be494388576efe3baa300da1d4c99703` |
| `pylibmagic-0.5.0-py3-none-manylinux_2_17_aarch64.manylinux2014_aarch64.whl` | `e8614c1e9d7bb0c6b6989646e385a514acb111fed9ec64f50aaf0e21dcf7b7bb` |
| `pylibmagic-0.5.0-py3-none-manylinux_2_17_x86_64.manylinux2014_x86_64.whl` | `24b5bb791d42653d2668913c7b9a789b5458a2fff09d0ec3c8af33a1204eea6a` |

PyPI's published digests; the two arm64 wheels were downloaded and their sums recomputed. The macOS library is universal and signed for arm64, and loads `/usr/lib` libraries alone.

Nothing in ScanCode imports `pylibmagic`, so once uv is done the node writes one line into the tool's own environment (`pill-pylibmagic.pth`, `crates/node/src/integrations/uv_libmagic.rs`) that sets `TYPECODE_LIBMAGIC_PATH` and `TYPECODE_LIBMAGIC_DB_PATH`, the variables `typecode` reads first, to the two files. It is written only where `typecode_libmagic` (the plugin with a library in it) is absent, so x86-64 machines keep upstream's own copy, and a variable already set is kept.

The line also sets `LC_COLLATE` to `C` for the program. On macOS in a UTF-8 language, `pylibmagic`'s database holds a pattern the system refuses (``regex error 11 for `^[!-?A-~]{1,255}…`, (invalid character range)``), and `typecode` then reports no type for a text file and shows no error. Only the order of characters is changed: `LC_ALL`, which would outrank it, is given to each other category by name.

The other two plugins `extractcode[full]` asks for, `extractcode-libarchive` and `extractcode-7z`, are empty on arm64 in the same way. macOS has a `libarchive` of its own, which `extractcode` finds, saying so in a warning on stderr. See Known gaps for Linux arm64 and for `7z`.

Checked 2026-12-27: `uv pip compile --no-build` for CPython 3.12 resolves to those empty wheels on macOS arm64 and Linux arm64, and to the full ones on x86-64. On Linux x86-64 with the `typecode-libmagic` plugin taken out, as on arm64, `scancode --version` and a scan (`-clpi --json-pp`: MIME types, a license, a copyright) work with the line. On a clean Apple silicon Mac (macOS 26.6.2, no Homebrew `libmagic`), `scancode --version` ends with `NoMagicLibError` without the line and runs with it.

On every version bump, list the arm64 wheels again: once upstream ships a library in them, `pylibmagic` can go.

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

- On arm64, `scancode` has no `7z` of its own (above), so the kinds of archive `extractcode` opens with it alone are not unpacked. `scancode` scans files, and `extractcode` is not the integration's command.
- **Linux arm64 does not start yet.** `extractcode` needs a `libarchive` as it is imported and its arm64 plugin is empty. On Linux it does not find the system's either (it asks for a library named `libarchive`, which the linker lists as `archive`), with `libarchive13` installed too: `undefined symbol: archive_read_new`, reproduced on x86-64 with the plugin taken out. The `libmagic` above is needed there as well, and is not enough alone.
- The first scan builds the license index, which takes several minutes and can outlast the runner's default 120 s call timeout (`runner.rs`). The setup note and safety notes say to give the first scan a long timeout.
- License is `Apache-2.0 AND CC-BY-4.0`: the code is Apache-2.0 and the license and copyright detection data is CC-BY-4.0, as upstream's NOTICE says. An earlier catalog entry listed Apache-2.0 alone.
