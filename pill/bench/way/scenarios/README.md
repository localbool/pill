# WayBench scenarios

Each track keeps its scenarios in its own folder. The runner ([../runner.mjs](../runner.mjs)) loads every `.mjs` file
here that exports a `SCENARIOS` array. Adding a track's files never touches the runner or another track's folder.

| Folder | Track |
|---|---|
| `matrix/` | A1: catalog matrix probes |
| `chains/` | A2: multi-tool chains |
| `faults/` | A3: fault and safety suites F1–F8 |
| `judgment/` | B: Fire/Hold pairs and quiet scenarios |
| `persona/` | C: Stubborn Expert and Complete Novice scripts |

The scenario shape is documented at the top of `runner.mjs`, and every criterion ID must fall under an ID in
[../CRITERIA.md](../CRITERIA.md). Files ending in `.test.mjs` are tests, not scenarios.
