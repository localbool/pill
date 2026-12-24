# CadQuery (cq-cli): audit

Audit record for the built-in `dev.pill.cadquery` manifest ([pill-plugin.json](pill-plugin.json)), 2026-12-18. Installs and runs below were done in a clean Ubuntu 24.04 cloud sandbox with Python 3.12 and uv 0.12.0.

| | |
|---|---|
| Upstream | https://github.com/CadQuery/cq-cli (the CLI), https://github.com/CadQuery/cadquery (the library) |
| License | `Apache-2.0`: cq-cli's `LICENSE` and GitHub; CadQuery's PyPI metadata says "Apache Public License 2.0" (GitHub reports `NOASSERTION` for its repository); `cadquery-ocp` (the OpenCascade binding) `Apache-2.0` |
| Program | `cq-cli` (Python package `cadquery-cli`, entry point `cq_cli.main:main`) |
| Pin | `uv` `cadquery-cli` `2.5.0` from git, tag `v2.5.0` = commit `cd91a1b9d1147ffe306e4744cb3620a9c41e2dad`, `no_auto_update: true` |
| Auth | `none` |
| Catalog | `web_media_design` / `design_3d`, beside FreeCAD and OpenSCAD |

## Why this program

Two script-first CAD kernels on OpenCascade were weighed: CadQuery and build123d (both Apache-2.0, both exact B-rep solids, both export STEP). build123d is a library only: it has no command-line program, so running it would mean running a Python interpreter, which Pill never installs as an integration's program. CadQuery has one, `cq-cli`, maintained in the CadQuery organization: it runs a CadQuery script, overrides its parameters, and writes STEP, STL, glTF, GLB, SVG, DXF or three.js JSON (`src/cq_cli/cqcodecs`). That makes `cq-cli` the cleanest headless path from a parametric script to an exact STEP solid.

## Provenance

`cq-cli` is not published on PyPI (`/pypi/cq-cli/json` and `/pypi/cadquery-cli/json` return nothing), and its GitHub releases after `v2.2-beta.3` carry no assets. So it installs from its own repository at one commit:

`uv tool install --no-cache --constraints constraints.txt "cadquery-cli @ git+https://github.com/CadQuery/cq-cli.git@cd91a1b9d1147ffe306e4744cb3620a9c41e2dad"`

- `install.allow_scripts` is `true` only because a git checkout must be built; the build backend is `hatchling` (`pyproject.toml`), which copies `src/cq_cli` into a wheel and runs no project code.
- `pyproject.toml` at that commit: `name = "cadquery-cli"`, `version = "2.5.0"`, `requires-python = ">=3.11"`, dependencies `cadquery` and `cadquery_freecad_import_plugin`.
- `install.constraints` bound what those resolve to:

| Constraint | Why |
|---|---|
| `cadquery==2.8.0` | the release this audit ran; its own pin `cadquery-ocp>=7.9.3.1,<8.0` |
| `cadquery-ocp>=7.9.3.1,<8` | the OpenCascade 7.9 binding CadQuery 2.8 is built for (resolved `7.9.3.1.1`) |
| `cadquery-freecad-import-plugin==1.0.0` | Apache-2.0; reads FreeCAD files into CadQuery |

| File | SHA-256 (PyPI) |
|---|---|
| `cadquery-2.8.0-py3-none-any.whl` | `0acaddf36415551c26c3f8237907980ba86c277e211c32398121c839f719c81f` |

uv checks every downloaded file against the index's hashes.

### Prebuilt packages per platform

Everything but `cadquery-cli` itself resolves to wheels: `uv pip compile --no-build` of `cadquery==2.8.0` with the import plugin gave 45 packages on each of these, for Python 3.12 and 3.13:

| Platform | Result |
|---|---|
| macOS arm64 | OK, `cadquery-ocp 7.9.3.1.1`, `vtk 9.6.2`, `casadi 3.8.2`, `nlopt 2.11.0` |
| macOS x86_64 | OK, the same with `nlopt 2.9.1` |
| Windows x86_64 | OK |
| Linux x86_64 and arm64 | wheels are `manylinux_2_31`: glibc 2.31 or newer (Ubuntu 20.04, Debian 11 and later) |

The real install on Linux x86_64 took 31 seconds and installed `cadquery 2.8.0`, `cadquery-ocp 7.9.3.1.1`, `vtk 9.6.2`, `casadi 3.8.2`, `nlopt 2.11.0` and CadQuery's `trame` viewer packages, about 1 GB in all. `casadi` is `LGPL-3.0-or-later`, used as an unmodified Python package.

## Runtime

- argv: `cq-cli <caller arguments>`. No shell. The program has flags only (`--codec`, `--infile`, `--outfile`, `--errfile`, `--params`, `--outputopts`, `--getparams`, `--validate`, `--expression`), no subcommands.
- **It runs Python.** A CadQuery model is a Python script, and `cq-cli` executes it (`--validate true` and `--getparams` too) with this machine's access. So `capability_tiers` is `["standard"]` alone: there is no way to read a model without running it, and a Read-only grant would promise what the program cannot keep. The safety notes tell agents to run only the member's own scripts.
- `--expression` evaluates a Python expression against the script's names; it is the same trust as the script itself and is left open, as upstream documents it for picking one part from a file.
- **Files it writes:** only `--outfile`, `--errfile` and `--getparams` paths the caller names (each replaced if present). CadQuery itself writes nothing else.
- **Post-install check:** `test_args` is `--help`, which starts the program and loads its codecs.

## Telemetry, self-updates and listeners

- `cq-cli` has no network code: no `requests`, `urllib`, `http` or `socket` use in `src/` at the pinned commit.
- No self-updater; upgrades come only from a new pinned commit here.
- CadQuery ships a `trame` web viewer (`cadquery.vis`), which cq-cli never starts. A script that calls it would start a local viewer, as it would in any Python session; the safety notes keep scripts to the member's own.
- No webhook, no `triggers`; `permissions.network` is empty.

## Checks run

A 40 × 20 × 8 mm block with a 4 mm through hole (`cq.Workplane("XY").box(40, 20, 8).faces(">Z").workplane().hole(4)`, then `show_object(result)`):

| Command | Result |
|---|---|
| `cq-cli --codec step --infile box.py --outfile box.step` | exit 0, 20 KB `ISO-10303-21` file, `AUTOMOTIVE_DESIGN` (AP214) schema, Open CASCADE 7.9 |
| Read back with OCP's `STEPControl_Reader` | 1 solid, volume 6299.469 mm³ (40·20·8 − π·2²·8 = 6299.47), box 40.00 × 20.00 × 8.00 |
| `cq-cli --getparams params.json --infile box.py` | `length 40.0`, `width 20.0`, `height 8.0`, `hole 4.0` |
| `cq-cli … --params "length:60;hole:6"` | 1 solid, volume 9373.805 mm³ (60·20·8 − π·3²·8), box 60.00 × 20.00 × 8.00 |
| `cq-cli --codec stl --infile box.py --outfile box.stl` | 131 KB STL |
| `cq-cli --validate true --infile box.py` | `validation_success` |

## Known gaps

- About 1 GB of prebuilt packages on first install.
- Linux needs glibc 2.31 or newer for the OpenCascade wheels.
- Python 3.11 to 3.14 only: every `cadquery-ocp` release declares `Requires-Python <3.15` and ships no CPython 3.15 wheel, and the install names no Python version, so a machine whose only Python 3.11+ is 3.15 (or where uv would fetch its newest managed Python) cannot resolve it. `setup_note` says so until the install can pin its Python.
