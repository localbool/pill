# glTF Checker (glTF Transform): audit

Audit record for the built-in `dev.pill.gltf-tools` manifest ([pill-plugin.json](pill-plugin.json)), 2026-12-18. Installs and runs below were done in a clean Ubuntu 24.04 cloud sandbox with Node 24.

| | |
|---|---|
| Upstream | https://github.com/donmccurdy/glTF-Transform |
| License | `MIT` (npm `license`, the package's `LICENSE.md`, GitHub all agree) |
| Validator inside | Khronos glTF-Validator, npm `gltf-validator` `2.0.0-dev.3.10`, `Apache-2.0` (https://github.com/KhronosGroup/glTF-Validator) |
| Program | `gltf-transform` (`@gltf-transform/cli`, bin `./bin/cli.js`) |
| Pin | `npm` `@gltf-transform/cli` at exactly `4.5.1`, `no_auto_update: true` |
| Auth | `none` |
| Catalog | `web_media_design` / `design_3d`, read as **glTF Checker** |

## One manifest, both tools

glTF Transform's CLI depends on the Khronos validator itself (`"gltf-validator": "~2.0.0-dev.3.10"`) and runs it in its `validate` command (`import("gltf-validator")` in `dist/cli.mjs`). So one pinned package gives both the inspector and optimizer (MIT) and the reference validator (Apache-2.0); a second manifest for the validator would install the same code twice. The validator is a compiled Dart-to-JavaScript file with no native parts.

## Provenance

| Package | Version | npm integrity |
|---|---|---|
| `@gltf-transform/cli` | `4.5.1` | `sha512-TNPU20U7caqUpyXdbqobQueUjWmrdEhsZeno77MGJJCyiV1EyrC5yOE+aFrpxPli45VSk6aNT0FHAed8LE7ecg==` |
| `@gltf-transform/core` | `4.5.1` | `sha512-OWgBYssKHKoXMIrMb2N20jXqWRnMP9HdtcTFQBEAJtz4P+OOxx5fozl5eAeK7nktIs5uDE/lu4NbkE5VCZaR9g==` |
| `gltf-validator` | `2.0.0-dev.3.10` | `sha512-odJ4k0tRkGXiDGn78yDBg+fBbAIvBnXxh3RwAta0emSxGtyagFE8B4xELB1oYe3S5RD8Ci3uZAsZaascH2LAEQ==` |

npm checks each integrity on install. The CLI needs Node 20 or newer (`engines`). Its dependency ranges are upstream's (`~` and `^`), so transitive patch versions are those current on the day of install, as for every npm built-in.

- **No install scripts needed.** `npm install --ignore-scripts @gltf-transform/cli@4.5.1` added 174 packages and everything ran. Its one native dependency, `sharp` 0.35 (texture resizing and WebP, AVIF, PNG and JPEG encoding), ships prebuilt platform packages (`@img/sharp-linux-x64`, `@img/sharp-libvips-linux-x64`, and their macOS and Windows twins) as optional dependencies and loads without running a script.
- `npm ls --all` lists no update notifier and no analytics or crash-report package.

## Runtime

- argv: `gltf-transform <caller arguments>`. No shell.
- **`--config` is blocked.** `dist/cli.mjs` reads `process.argv` for `--config <path>` and `import()`s that file as a JavaScript module before running any command, so the option runs arbitrary code. A test module that printed a marker ran with `gltf-transform --config ./evil.mjs --version`. `--config` is in `runtime.blocked_flags`, refused at every level and in every spelling the runner checks.
- **Network reads are blocked.** The CLI builds its reader as `NodeIO(global.fetch)` (`dist/cli.mjs`), so it holds an HTTP client, but `NodeIO` fetches an absolute `http(s)` address (a model given by URL, or a `.gltf` whose buffers or images point at one) only after `setAllowNetwork(true)`, which the global `--allow-net` option ("Allows reads from network requests") turns on. `--allow-net`, `--allownet` (matched in any letter case, so `--allowNet` too) and `--allow_net` are in `runtime.blocked_flags`, and `runtime.block_dotted_flags` refuses `--allow.net`. Without the option, a remote address is not read.
- **Residual: option-name spellings.** The CLI's option parser (caporal) folds an option's name to camelCase, dropping punctuation and accents, so a spelling such as `--àllow-net` or `--_allow-net` reaches the same option. The runner refuses the spellings above by name; a call from another machine runs confined to no network by the operating system, and a call on the member's own machine relies on the named blocks.
- **Levels.** `capability_tiers`: `read_only` and `standard`. `read_only` may run `inspect`, `validate` and `help` alone (`runtime.tier_subcommands.read_only`); they read the file and print. Every other command (optimize, copy, merge, prune, draco, meshopt, resize, webp and the rest) writes the output path it is given, so it needs `standard`.
- **One helper program.** The KTX2 commands (`etc1s`, `uastc`, and `optimize --texture-compress ktx2`) start KTX-Software's `ktx` program (`spawn("ktx", …)`) when it is installed; nothing else is started. Without it those commands fail with upstream's message; every other command runs.
- **Post-install check:** `test_args` is `help`, which prints the command list and exits 0. It is `help` rather than `--version` because a `tier_subcommands` list reads the first word as the subcommand, so a sign-in test that leads with a flag would be refused (`7f67bf5789`).

## Telemetry, self-updates and listeners

- No telemetry and no update check: no analytics client in the dependency tree, and the CLI's only network use is the `--allow-net` read above, which is blocked.
- No listener and no browser: `dist/cli.mjs` creates no server and opens nothing.
- No webhook: no `triggers`; `permissions.network` is empty.
- No TLS-weakening variable is set.

## Checks run

Against a cube GLB generated with `@gltf-transform/core` 4.5.1 (8 vertices, 12 triangles, one material, 948 bytes):

| Command | Result |
|---|---|
| `gltf-transform inspect cube.glb --format md` | overview, scenes (render vertex count 36, upload vertex count 8), meshes (`TRIANGLES`, `u16` indices, `POSITION:f32`, 168 bytes of GPU memory) |
| `gltf-transform validate cube.glb` | no errors, warnings, infos or hints; exit 0 |
| `gltf-transform validate broken.glb` (the first 100 bytes) | `Validation detected errors.`, exit 1 |
| `gltf-transform optimize cube.glb cube-opt.glb --compress meshopt` | wrote `cube-opt.glb` (1.41 KB: the meshopt extension costs more than it saves on 8 vertices) |
| `gltf-transform --version` | `4.5.1` |

## Known gaps

- KTX2 texture compression needs the member's own `ktx` install (KTX-Software 4.3 or newer, upstream's note).
- `gltf-validator` is a pre-release (`2.0.0-dev`) line, as upstream depends on it; it is the version the Khronos validator publishes to npm.
