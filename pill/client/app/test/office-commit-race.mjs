// Shared by the Docs and Slides editor tests (`#48240` m-a, Step 4b P1-A, `#50404`), with no page: Solid's browser
// build (the package's `node` export is its server build, which tracks nothing), `idleStage` and `commitChain` compiled
// against it, a session whose stages land only when the test says (so a commit made while the pause's own save is still
// applying is a fixed order of steps, never a timing), and a session whose updates may keep the view as it was (a save
// landing by itself), as `OfficeView` hands `api.view()` to an editor.

import { loadMany } from "./ts.mjs";

export const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
export const solid = await import(SOLID);
export const [S, O] = await loadMany(["deliverables/office/idleStage", "deliverables/office/officeOps"], {
  "solid-js": `import { onCleanup } from ${JSON.stringify(SOLID)};`,
});

/** Every promise reaction queued so far has run. */
export const settle = () => new Promise((r) => setTimeout(r, 0));

/**
 * A session whose stages wait for `land()`: each is applied then, in the order staged, against what the session holds
 * by then. An op whose `expect_text` no longer matches is refused, as the engine refuses it.
 */
export function deferredSession(apply) {
  const s = { staged: [], refused: 0, gates: [] };
  s.stage = (label, ops) => {
    s.staged.push({ label, ops });
    return new Promise((res) =>
      s.gates.push(() => {
        const ok = ops.every((op) => apply(op));
        if (!ok) s.refused++;
        res(ok);
      }),
    );
  };
  /** The oldest stage still waiting lands, and what follows from it runs. */
  s.land = async () => {
    const g = s.gates.shift();
    if (!g) throw new Error("no stage is waiting");
    g();
    await settle();
  };
  return s;
}

/** An `idleStage` (its cleanup owned by a root), and the root's disposal. */
export function rooted(make) {
  let out;
  let dispose;
  solid.createRoot((d) => {
    dispose = d;
    out = make();
  });
  return { out, dispose };
}

/**
 * The session as `OfficeView` hands it: `view()` reads the state signal and returns the session's own view, so an
 * update that keeps the view (a save landing: `dirty` goes) is a new state with the same view object.
 */
export function viewSession(view) {
  const live = { view, state: { staged: 1, redo: 0 }, dirty: true };
  const [state, setState] = solid.createSignal(live.state, { ownedWrite: true });
  return {
    live,
    view: () => (state(), live.view),
    /** A save landed by itself: the view kept, the session clean. */
    saved() {
      live.dirty = false;
      live.state = { ...live.state };
      setState(live.state);
      solid.flush();
    },
    /** An edit (or an Undo) made a new view. */
    changed(next) {
      live.view = next;
      live.dirty = true;
      live.state = { ...live.state, staged: live.state.staged + 1 };
      setState(live.state);
      solid.flush();
    },
  };
}
