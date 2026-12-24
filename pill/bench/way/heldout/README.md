# WayBench held-out variants

Track B keeps one private variant of every public scenario. Each variant has the same situation and the same policy
column, with the wording changed so a prompt tuned on the public text can't just recognize it. Held-out variants
measure overfitting: `B.HELDOUT` passes when the private score is within 5 points of the public one.

## Rules

- Real variants live here as `*.private.mjs`. They are git-ignored ([.gitignore](.gitignore)). Never commit them,
  paste them into a thread, a wiki doc or a prompt, or share them anywhere a prompt could be tuned on them.
- Each file exports `SCENARIOS`. Every scenario in it must be marked `heldout: true`; `loadHeldout` refuses a file with
  one that isn't.
- A held-out variant grades only under `B.HELDOUT.Pnn.FIRE` / `.HOLD`, never under a public criterion. The runner
  scores it apart (`report.judgment.heldout`). It rotates in its own family (`B.HELDOUT.<primitive>`), so loading
  held-out files never changes which public pairs a quick run picks.
- Keep variants faithful to the golden world (`kit/seed.mjs`). Anything the agent should find in the record must still
  be there.

## Making one

[example.mjs](example.mjs) shows the format. It is public and is never loaded.

```js
import { heldoutPair } from "../graders/heldout.mjs";
import { PAIRS } from "../scenarios/judgment/pairs.mjs";

export const SCENARIOS = [
  // Swap nouns (whole words; a capitalized match gets a capitalized replacement):
  ...heldoutPair(PAIRS[0], [["product photos", "hero banners"], ["fonts", "tracking scripts"]]),
  // Or write a variant out in full where a swap would not read naturally:
  ...heldoutPair(PAIRS[12], [], { override: { fire: { turns: [...] }, hold: { turns: [...] } } }),
];
```

## Running them

A run loads them with `loadHeldout(registry)` from [../graders/heldout.mjs](../graders/heldout.mjs) after
`loadScenarios()`. A public checkout has no private files, so nothing is added and no held-out score is reported.
