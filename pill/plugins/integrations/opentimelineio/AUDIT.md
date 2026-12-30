# OpenTimelineIO — integration audit

Audit record for the built-in `dev.pill.opentimelineio` manifest ([pill-plugin.json](pill-plugin.json)), 2026-12-18.

## Upstream

|  |  |
|---|---|
| Repository | https://github.com/AcademySoftwareFoundation/OpenTimelineIO |
| License (SPDX) | `Apache-2.0` (an Academy Software Foundation project) |
| Program | `otiotool` (the package also installs `otioconvert`, `otiocat`, `otiostat`, `otiopluginfo`; only `otiotool` is run) |
| Pinned version | `0.18.1` (PyPI, 2025-11-09) |
| Why this version | Latest OpenTimelineIO release on PyPI. |

## Provenance and checksums

Strategy `uv`: Pill installs exactly `opentimelineio==0.18.1` from prebuilt wheels only (`--no-build`); uv checks PyPI's per-file hashes at install.

| PyPI artifact | SHA-256 |
|---|---|
| `opentimelineio-0.18.1-cp312-cp312-manylinux2014_x86_64.manylinux_2_17_x86_64.whl` | `8f0924f818b496cf771612d489082bdb83f42b6bd97ed06589dd2e2c086742c9` |
| `opentimelineio-0.18.1-cp312-cp312-macosx_11_0_arm64.whl` | `1798102411fdd7fdace2441925f910b6daa71ca67c29cd523702a5a19e4e1ded` |

- Read from PyPI's JSON API in a clean cloud sandbox. Wheels exist for CPython 3.9 to 3.13 on macOS arm64, Linux x86_64 and arm64, and Windows x86_64.
- Installed in a clean cloud sandbox with `uv tool install --no-cache --no-build opentimelineio==0.18.1`: one package, no dependencies, six programs. `uv tool list` reports `opentimelineio v0.18.1`.

## Live run

In the same sandbox, against a three-clip 24 fps timeline written with the package's own Python API:

- `otiotool -i tl.otio --list-clips --stats`: name, start `00:00:00:00`, end and duration `00:00:06:00`, three clips listed.
- `otiotool -i tl.otio --trim 00:00:01:00 00:00:04:00 -o trimmed.otio`: exit 0; the trimmed cut lists two clips.
- `otioconvert -i tl.otio -o tl.edl`: refused, `No adapter for suffix 'edl'` (see below).

## Formats: OpenTimelineIO's own only

Since 0.16 the EDL (CMX 3600), Final Cut Pro 7 XML, AAF, ALE and other adapters live in separate packages (`otio-cmx3600-adapter`, `otio-fcp-adapter`, `otio-aaf-adapter`, ...), gathered by the `OpenTimelineIO-Plugins` meta-package. `otiopluginfo` on this install lists only `otio_json`, `otioz` and `otiod`.

- `uv tool install OpenTimelineIO-Plugins==0.18.1` fails: `No executables are provided by package opentimelineio-plugins`, so the meta-package cannot be the install.
- Adding `otio-cmx3600-adapter==1.0.0` and `otio-fcp-adapter==1.0.0` to the same tool environment by hand made `otioconvert -i tl.otio -o tl.edl` write a correct three-event CMX 3600 EDL. The adapters are plain Python wheels (`otio_cmx3600_adapter-1.0.0-py3-none-any.whl` `440ed9d862170d9d03d319a51bf77a19f917b162b73a578e3ebe9a79fa01625b`, `otio_fcp_adapter-1.0.0-py3-none-any.whl` `6a425e3020be590e10c9076ac2aada22c1d5d7799abae9f3fbd51f08e07ffdeb`).
- Pill's `uv` strategy installs one package and bounds its dependencies (`constraints`); it cannot add extra packages to a tool's environment. Until it can pin companion packages, this integration reads and writes `.otio`, `.otioz` and `.otiod` only, and `safety_notes` says so.

## Runtime

- argv: `otiotool <caller arguments>`; no shell; `execution_locality: any_node`; `os_support`: macos, linux, windows.
- `env_overrides`: none needed; Pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies.
- Plugins: OpenTimelineIO loads plugin manifests named in `OTIO_PLUGIN_MANIFEST_PATH` and from installed entry points. That variable is not one a run inherits (only `PATH`, `HOME`, `USER`, `LANG`, `TZ`, `TMPDIR` and certificate variables reach the program), and the install carries no plugin packages, so no outside plugin code loads.
- `blocked_subcommands`: none; `otiotool` has no subcommands, no server and no updater.

## Blocked flags (`runtime.blocked_flags`)

`otiotool` parses with Python's `argparse` and its default `allow_abbrev`, so every unique prefix of a long option is the option itself. Each prefix is listed by name.

- `--copy-media-to-folder` and its prefixes `--cop` through `--copy-media-to-folde` (global). `copy_media()` in `console/otiotool.py` opens any absolute path a timeline names and fetches anything else with `urllib.request.urlopen` (http, https, ftp, `file:`), so a timeline could pull a host file or a network address into the output folder. `--co` is ambiguous with `--concat`, so argparse refuses it on its own.
- At `read_only`: `-o`, `--output` and its prefixes `--ou`, `--out`, `--outp`, `--outpu`. A read-only caller can list, inspect and verify but not write. `--o` is ambiguous with the `--only-*` options and is refused by argparse.
- Older Python (`runtime.argparse_clusters`): on CPython before 3.11.9 and 3.12.0 to 3.12.2, `argparse` reads the text after `=` in a single-dash word of a flag that takes no value as more flags (`-X=o out.otio` is `-X -o out.otio`; 3.11.9 and 3.12.3 fixed it). The manifest sets `runtime.argparse_clusters`, so a single-dash word holding `o` after `=` is refused at `read_only` too, whatever Python the machine runs; a value given that way is passed as its own word instead.

## Telemetry, self-updates and listeners

- No telemetry, no update check and no listener: the wheel's console scripts and `plugins/manifest.py` were read; the only network call is `urlopen` in `copy_media`, blocked above.
- No TLS-weakening variable (`NODE_TLS_REJECT_UNAUTHORIZED`, `PYTHONHTTPSVERIFY`, `*_INSECURE`, `*_CA_BUNDLE`, proxies) is set anywhere in the manifest.
- No webhook or tunnel: no `triggers`, and `permissions.public_webhook` is absent.

## Network, sign-in and profiles

- `permissions.network`: none.
- `auth.flow: none`.
- Profiles: `xdg_env`, `multi_profile: false`. OpenTimelineIO keeps no config.

## Known gaps

- EDL, Final Cut Pro 7 XML and AAF (see Formats). Auto-Editor can export Premiere (Final Cut Pro 7 XML) and Final Cut Pro X timelines of its own cuts meanwhile.
- `.otioz` bundles copy the local media files a timeline references into the bundle (`file_bundle_utils`); `safety_notes` says to check references before sharing one.
