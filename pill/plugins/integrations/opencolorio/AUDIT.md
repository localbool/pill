# OpenColorIO — integration audit

Audit record for the built-in `dev.pill.opencolorio` manifest ([pill-plugin.json](pill-plugin.json)), 2026-12-18.

## Upstream

|  |  |
|---|---|
| Repository | https://github.com/AcademySoftwareFoundation/OpenColorIO |
| License (SPDX) | `BSD-3-Clause` (an Academy Software Foundation project). The wheel's PyPI license field carries only the copyright line; the repository's `LICENSE` is BSD-3-Clause. |
| Program | `ociocheck` (the wheel also installs `ociobakelut`, `ocioconvert`, `ociowrite`, `ocioarchive` and nine more; only `ociocheck` is run) |
| Pinned version | `2.6.0` (2026-10-01) |
| Why this version | Latest OpenColorIO release: GitHub tag `v2.6.0` and PyPI `opencolorio` 2.6.0, published the same day. |

## Provenance and checksums

Strategy `uv`: Pill installs exactly `opencolorio==2.6.0` from prebuilt wheels only (`--no-build`); uv checks PyPI's per-file hashes at install. Upstream publishes source only on GitHub; the PyPI wheels are built by the project's own release workflow and ship the command-line tools as console scripts.

| PyPI artifact | SHA-256 |
|---|---|
| `opencolorio-2.6.0-cp312-cp312-manylinux2014_x86_64.manylinux_2_17_x86_64.whl` | `d023bb26f0a2e85997ea8e86e3e9a8fa43fd632fe26734732159bc6c3da5915f` |
| `opencolorio-2.6.0-cp312-cp312-macosx_11_0_arm64.whl` | `8cdf54595a1b6d9843aee7b4a5bf58b8e9b16436ef207adfc8677cbe1000ecb1` |

- Read from PyPI's JSON API in a clean cloud sandbox.
- Installed there with `uv tool install --no-cache --no-build opencolorio==2.6.0`: one package, no Python dependencies, 14 programs. `uv tool list` reports `opencolorio v2.6.0`.

## Live run

In the same sandbox:

- `ociocheck --iconfig ocio://default`: exit 0. Reports `OpenColorIO Library Version: 2.6.0`, the default display `sRGB - Display`, default view `ACES 2.0 - SDR 100 nits (Rec.709)` and every display/view pair, then loads each color space and look.
- `ociobakelut --iconfig ocio://default --inputspace "ACES2065-1" --outputspace "sRGB - Texture" --format cinespace --cubesize 17 out.csp`: exit 0, a `CSPLUTV100` 3D LUT (not run by this integration; recorded to confirm the wheel's transforms load end to end).

## Runtime

- argv: `ociocheck <caller arguments>`; no shell; `execution_locality: any_node`; `os_support`: macos, linux, windows.
- Options (from `ociocheck --help`): `--iconfig`/`-i` (input config; default `$OCIO`), `--oconfig` (write a reformatted config), `-v`. `$OCIO` is not a variable a run inherits, so a call names its config, or a built-in one (`ocio://default`, `ocio://cg-config-latest`, `ocio://studio-config-latest`).
- `env_overrides`: none needed; Pill's baseline applies.
- `blocked_subcommands`: none; `ociocheck` has no subcommands.

## Blocked flags (`runtime.blocked_flags`)

- `--oconfig` and `-oconfig` at `read_only`: the only option that writes, and it opens its path with a truncating `std::ofstream` (`src/apps/ociocheck/main.cpp`). OpenColorIO's argument parser deliberately takes one dash for two ("Match even if the user mixes up one dash or two", `ArgParse::find_option` in `src/apputils/argparse.cpp`), so both spellings are listed. It takes no abbreviated names, so no prefix needs listing.

## Telemetry, self-updates and listeners

- No telemetry, no update check, no listener, no network access: `ociocheck` reads the config and the LUT files its search path names.
- No TLS-weakening variable is set anywhere in the manifest.
- No webhook or tunnel: no `triggers`, and `permissions.public_webhook` is absent.

## Network, sign-in and profiles

- `permissions.network`: none.
- `auth.flow: none`.
- Profiles: `xdg_env`, `multi_profile: false`. OpenColorIO keeps no config of its own.

## Known gaps

- Only `ociocheck` is offered. Baking LUTs (`ociobakelut`) and converting images (`ocioconvert`) are installed with it but are other programs, so each would be its own manifest sharing this install.
- A config's `search_path` may point outside its folder; `safety_notes` asks agents to read it before checking a config from elsewhere.
