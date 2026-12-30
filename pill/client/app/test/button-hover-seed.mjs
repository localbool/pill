// The two chips a badge stands in, and the palettes drawn over a page: button-hover-ui.test.mjs and its pictures.

import { load } from "./appearance-lib.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { addChain } from "./failover-world.mjs";

/** A project, a plain discussion, one in an Isolated VM ("VM") and one behind a chain of sandboxes ("+N"). `close` stops what the chain needs. */
export async function seedChips(app) {
  const project = app.world.projects[0] ?? null;
  const studio = rows(app.hub, "node").find((n) => n.name === "Studio server")?.id;
  const chain = addChain(app.hub);
  const made = (title, target) => {
    const a = cmd(app.hub, "thread.create", { title, project: null, harness: "claude-code" });
    const id = a.result?.output?.row?.id ?? a.output?.row?.id ?? a.result?.row?.id ?? a.row?.id;
    if (!id) throw new Error(`thread.create: ${JSON.stringify(a)}`);
    if (target) cmd(app.hub, "thread.set_target", { thread: id, target });
    return { project: null, id };
  };
  return { project, thread: made("Where the chips stand"), vm: made("In an Isolated VM", `vm:${studio}`), count: made("Behind a chain of sandboxes", "sandbox:auto"), chain };
}

/** `""` Pill Default, a palette's id, or `+` and an accent over Pill Default, as the app's own sheet. */
export async function looksOf(names) {
  const P = await load("appearance/palettes.ts"), S = await load("appearance/sheet.ts");
  return names.map((n) => ({ name: n || "pill", css: n.startsWith("+") ? S.sheetCss(S.lookOf(P.PILL, n.slice(1))) : n ? S.sheetCss(S.lookOf(P.presetOf(n), null)) : "" }));
}
