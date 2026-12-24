// A pin made again on an open ask or notice shows at once (waves/active #36396 Review 1 P2-4): `deliverable.pin` moves
// the subject's own row (`record/src/reduce/deliverable.rs::pin`), which the ask's and the notice's screens read their
// pins again on. A committed V2 pinned over V1, and a proposed V3 (the head unchanged, so no timed read finds it), both
// show without a reload, a focus or a tab switch.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { HUB } from "./deliverables-seed.mjs";

const J = JSON.stringify;

describe("re-pinned on an open ask or notice: shown at once", { skip: !existsSync(HUB) && "needs target/release/pill-hub" }, () => {
  test("V1 pinned, then V2 committed and pinned, then V3 proposed and pinned: each in place, no reload", async (t) => {
    const { openApp } = await import("./browser.mjs");
    const { cmd, seedDeliverables } = await import("./deliverables-seed.mjs");
    const app = await openApp({ width: 1440, height: 900, signal: t.signal });
    try {
      const world = seedDeliverables(app.hub);
      const { project, deliverable, revs } = world;
      assert.ok(world.ask && world.notice, "an ask and a notice pinning the file");
      const pin = (subject, revision) => cmd(app.hub, "deliverable.pin", { ...subject, deliverables: [{ deliverable, revision }] });
      const word = `document.querySelector('.akpin .dlv-rev-word')?.textContent ?? ''`;

      // The ask, open, pinned to V1.
      pin({ ask: world.ask }, revs[0]);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(world.ask)} } })`);
      await app.until(`/Rev 1/.test(${word})`, 30_000);
      // V2 pinned over it: shown well inside a timed read (15 s).
      pin({ ask: world.ask }, revs[1]);
      await app.until(`/Rev 2/.test(${word}) && !/Rev 1/.test(${word})`, 8_000);
      // The proposal (V3) pinned: the head never moved, so only the pin's own change shows it.
      pin({ ask: world.ask }, revs[2]);
      await app.until(`/Proposed rev 3/.test(${word})`, 8_000);

      // The notice, open, pinned to V1, then V2.
      pin({ notice: world.notice }, revs[0]);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", notice: ${J(world.notice)} } })`);
      await app.until(`/Rev 1/.test(${word})`, 30_000);
      pin({ notice: world.notice }, revs[1]);
      await app.until(`/Rev 2/.test(${word}) && !/Rev 1/.test(${word})`, 8_000);
    } finally {
      await app.close();
    }
  });
});
