// Category 5: warm bases, when the plugin declares fields.warm_bases.
// `warm save` (answers once ready), `warm list` followed through its pages,
// a name saved again replacing the base, `create --from` booting from it,
// `warm delete` while a sandbox made from it keeps running, and a delete of
// a base no longer there answering not_found. Every base is named with the
// run's prefix and noted in the ledger, so the sweep deletes what a failure
// leaves.

import { skip } from "../lib/scorecard.mjs";
import { box, drop, needCreate, needField, needLifecycle } from "./common.mjs";

export const id = 5;

export async function run(ctx, cat) {
  const p = ctx.plugin;
  const names = { a: ctx.tag("c5-base"), b: ctx.tag("c5-base-b"), c: ctx.tag("c5-base-c") };
  const pre = async () => {
    needLifecycle(ctx);
    needField(ctx, "warm_bases");
  };
  let src = null;
  let child = null;
  const save = async (name, from) => {
    ctx.ledger.noteWarm(name);
    const a = await p.ok(["warm", "save", "--name", name, "--", from], { extraEnv: { PILL_SANDBOX_TIMEOUT_S: "600" } });
    if (a.name !== name) throw new Error(`warm save answered name ${a.name}`);
    return a;
  };
  const write = (sid, text) => p.call(["exec", "--", sid, "sh", "-c", `mkdir -p warm && echo ${text} > warm/marker.txt`]);
  try {
    await cat.check("warm-save", async () => {
      await pre();
      src = (await box(ctx, "c5-src")).id;
      await write(src, "v1");
      const a = await save(names.a, src);
      return `saved ${a.name}${a.id ? ` (id ${a.id})` : ""}${a.gb !== undefined ? `, ${a.gb} GB` : ""}`;
    });

    await cat.check("warm-list-pages", async () => {
      await pre();
      if (!src) skip("needs_warm_save", "no base saved");
      await save(names.b, src);
      await save(names.c, src);
      const { items, pages } = await p.follow(["warm", "list"], "bases");
      const ours = items.filter((b) => Object.values(names).includes(b.name));
      if (ours.length !== 3) throw new Error(`warm list shows ${ours.length} of the run's 3 bases`);
      const dup = items.map((b) => b.name).filter((n, i, all) => all.indexOf(n) !== i);
      if (dup.length) throw new Error(`warm list repeats ${dup.join(", ")} across pages`);
      const notReady = ours.filter((b) => b.state && b.state !== "ready");
      if (notReady.length) throw new Error(`warm save answered before ${notReady.map((b) => b.name).join(", ")} was ready`);
      cat.metric("warmListPages", pages);
      return `${items.length} base(s) in ${pages} page(s); the run's 3 each listed once, ready`;
    });

    await cat.check("warm-overwrite", async () => {
      await pre();
      if (!src) skip("needs_warm_save", "no base saved");
      const before = (await p.follow(["warm", "list"], "bases")).items.find((b) => b.name === names.a);
      await write(src, "v2");
      const a = await save(names.a, src);
      const after = (await p.follow(["warm", "list"], "bases")).items.filter((b) => b.name === names.a);
      if (after.length !== 1) throw new Error(`${after.length} bases named ${names.a} after saving it again`);
      if (before?.id && a.id && before.id === a.id) throw new Error("saving a name again kept the old base's id");
      return `${names.a} saved again: one base under the name${a.id ? `, new id ${a.id}` : ""}`;
    });

    await cat.check("create-from", async () => {
      await pre();
      needCreate(ctx, "from");
      if (!src) skip("needs_warm_save", "no base saved");
      child = (await box(ctx, "c5-child", ["--from", names.a])).id;
      const r = await p.call(["exec", "--", child, "cat", "warm/marker.txt"]);
      if (r.stdout.trim() !== "v2") throw new Error(`the sandbox made from ${names.a} holds ${JSON.stringify(r.stdout.trim())}, not the overwritten base's v2`);
      return `create --from ${names.a} → running with the base's latest work (v2)`;
    });

    await cat.check("warm-delete-child-keeps-running", async () => {
      await pre();
      if (!src) skip("needs_warm_save", "no base saved");
      for (const n of Object.values(names)) {
        const d = await p.ok(["warm", "delete", "--name", n]);
        if (d.deleted !== true) throw new Error(`warm delete ${n}: deleted is not true`);
        ctx.ledger.forgetWarm(n);
      }
      const left = (await p.follow(["warm", "list"], "bases")).items.filter((b) => Object.values(names).includes(b.name));
      if (left.length) throw new Error(`still listed after delete: ${left.map((b) => b.name).join(", ")}`);
      const again = await p.call(["warm", "delete", "--name", names.a]);
      if (p.errorCode(again) !== "not_found") throw new Error(`deleting a base no longer there: ${p.errorCode(again) ?? `exit ${again.code}`}, not not_found`);
      let kept = "no child (create --from not declared)";
      if (child) {
        const s = await p.ok(["status", "--", child]);
        const r = await p.call(["exec", "--", child, "sh", "-c", "echo still"]);
        if (s.state !== "running" || r.stdout.trim() !== "still") throw new Error("the sandbox made from the base stopped when the base was deleted");
        kept = "the child made from it keeps running";
      }
      return `3 bases deleted and gone from warm list; a second delete → not_found; ${kept}`;
    });
  } finally {
    await drop(ctx, child);
    await drop(ctx, src);
  }
}
