// Who uses a resource (something only so many threads may hold at once), against a real hub: General lists each
// resource, how much of it is held (low stock said in words) and who uses it ("Used by Everywhere" for one with no
// reach of its own, "Used by Vault" for a sealed compartment's). Its row opens the sheet that sets that (`reach.set`,
// `ReachTarget::Resource`) under the resource's own row (no button), the focus on its first control. Narrowed away from the
// work that holds it, the hub refuses it as a `conflict`: the sheet says so by name, never an id, offers no "Unbind
// them and save", and nothing changes; Cancel puts the focus back on the row. Given back, a compartment picked saves on
// the hub and the row says so, the focus back on it. On a phone (390 wide, light, a finger) nothing spills sideways
// and every row and control is 44 high at least.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const step = (what) => console.log(`step: ${what}`);
const J = JSON.stringify;
const RAW_ID = /\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{20,}\b/;

const section = `[...document.querySelectorAll('.us-page section')].find((s) => s.querySelector('h2')?.textContent.trim() === 'Resources')`;
const rowOf = (name) => `[...(${section}?.querySelectorAll('.us-rows > li') ?? [])].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === ${J(name)})`;
const said = (name) => `(() => { const li = ${rowOf(name)}; return li ? { line: li.querySelector('.us-row-s')?.textContent.trim() ?? '', used: li.querySelector('.us-row-v')?.textContent.trim().replace(/\\s+/g, ' ') ?? '' } : null; })()`;
const formOf = (name) => `document.querySelector('form[aria-label=${J(`Who uses ${name}`)}]')`;
/** Where the focus is: on the row's own button, or inside the sheet. */
const focusOnRow = (name) => `document.activeElement === ${rowOf(name)}?.querySelector('button.us-row')`;
const focusIn = (form) => `!!${form} && ${form}.contains(document.activeElement) && document.activeElement.matches('select, input, button')`;
/** A sheet's select, by the label of its row, set as the member sets it. */
const choose = (form, label, value) => `(() => {
  const row = [...${form}.querySelectorAll('.stfr')].find((r) => r.querySelector('.kl')?.textContent === ${J(label)});
  const s = row.querySelector('select');
  s.value = ${J(value)};
  s.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;
const button = (within, words) => `[...${within}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${J(words)})`;

/** A sealed compartment, an open project with a thread in it, and three resources: one everywhere, one low, one the compartment's. */
function seed(hub) {
  assert.equal(cmd(hub, "compartment.create", { name: "Vault", sealed: true }).ok, true);
  const vault = rows(hub, "compartment").find((c) => c.name === "Vault").id;
  const ops = madeId(cmd(hub, "project.create", { name: "Ops" }));
  assert.ok(ops, "the open project");
  const held = madeId(cmd(hub, "thread.create", { title: "Held work", project: ops }));
  assert.ok(held, "the thread that holds it");
  const gpu = madeId(cmd(hub, "resource.add", { name: "GPU box", at_once: 2 }));
  assert.ok(gpu, "the resource");
  const disk = madeId(cmd(hub, "resource.add", { name: "Scratch disk", at_once: 1, stock: { amount: 5, unit: "GB", low: 10 } }));
  assert.ok(disk, "the low resource");
  const farm = madeId(cmd(hub, "resource.add", { name: "Render farm", at_once: 1, reach: { projects: { kind: "compartments", compartments: [vault] }, threads: { kind: "none" } } }));
  assert.ok(farm, "the compartment's resource");
  return { vault, ops, held, gpu, disk, farm };
}

test("a resource's Used by on General, a conflict with nothing to force, a compartment saved, the focus kept", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const { held, gpu, vault } = seed(app.hub);
    const by = { kind: "thread", thread: held };
    const took = cmd(app.hub, "resource.take", { resource: gpu, by });
    assert.equal(took.ok, true, J(took));

    step("General lists the resources: how much is held, low stock in words, and who uses them");
    await app.run(`(location.hash = '#/settings/general', true)`);
    await app.until(`!!${rowOf("GPU box")} && !!${rowOf("Render farm")} && !!${rowOf("Scratch disk")}`, 20_000);
    await app.until(`${said("GPU box")}?.line === '1 of 2 in use'`, 10_000);
    assert.deepEqual(await app.run(said("GPU box")), { line: "1 of 2 in use", used: "Used by Everywhere" }, "no reach of its own: everywhere");
    assert.deepEqual(await app.run(said("Render farm")), { line: "Free", used: "Used by Vault" }, "a sealed compartment's: by its name");
    assert.deepEqual(await app.run(said("Scratch disk")), { line: "Free, 5 GB left, running low", used: "Used by Everywhere" }, "low, in words");
    const words = await app.run(`${section}.textContent`);
    assert.ok(!RAW_ID.test(words), words);
    assert.ok(!/Default/.test(words), words);

    step("the row opens its sheet under its own row, now no button, the focus on its first control");
    await app.run(`${rowOf("GPU box")}.querySelector('button.us-row').focus(), ${rowOf("GPU box")}.querySelector('button.us-row').click(), true`);
    const form = formOf("GPU box");
    await app.until(`!!${form}`);
    // The resource's own row names what the sheet sets: the only row drawn, no button, right above the form.
    assert.deepEqual(await app.run(said("GPU box")), { line: "1 of 2 in use", used: "Used by Everywhere" });
    assert.equal(await app.run(`${section}.querySelectorAll('.us-rows > li').length`), 1, "only the resource being set");
    assert.equal(await app.run(`!!${rowOf("GPU box")}.querySelector('button')`), false, "its row is no button while its sheet is open");
    assert.equal(await app.run(`${rowOf("GPU box")}.closest('ul').nextElementSibling?.contains(${form})`), true, "the sheet right under it");
    assert.equal(await app.run(`!!${form}.querySelector('h3')`), false, "no heading of its own");
    await app.until(focusIn(form), 5_000);

    step("narrowed away from the thread that holds it: a conflict, said by name, nothing offered to force");
    await app.run(choose(form, "Projects", "none"));
    await app.run(choose(form, "Personal & Home", "none"));
    await app.run(`${form}.requestSubmit()`);
    const why = await app.until(`${form}?.querySelector('.why')?.textContent.trim() || false`, 15_000);
    assert.match(why, /used by .*Held work/i, why);
    assert.ok(!RAW_ID.test(why), why);
    assert.equal(await app.run(`!!${button(form, "Unbind them and save")}`), false, "a conflict offers no unbind");
    assert.equal(rows(app.hub, "resource").find((r) => r.id === gpu).reach?.projects?.kind ?? "all", "all", "nothing changed");

    step("Cancel: back to the list, as it was, the focus on the row");
    await app.run(`${button(form, "Cancel")}.click()`);
    await app.until(`!${form} && !!${rowOf("GPU box")}`);
    await app.until(focusOnRow("GPU box"), 5_000);

    step("given back, a compartment picked saves on the hub, the row says so, the focus on the row");
    assert.equal(cmd(app.hub, "resource.give_back", { resource: gpu, by }).ok, true);
    await app.until(`${said("GPU box")}?.line === 'Free'`, 10_000);
    await app.run(`${rowOf("GPU box")}.querySelector('button.us-row').click()`);
    await app.until(`!!${form}`);
    await app.run(choose(form, "Projects", "compartments"));
    const chip = `[...${form}.querySelectorAll('ul[aria-label="Compartments"] .chip')].find((c) => c.textContent.trim() === 'Vault')`;
    await app.until(`!!${chip}`);
    await app.run(`${chip}.click()`);
    await app.until(`${chip}.getAttribute('aria-pressed') === 'true'`);
    await app.run(`${form}.requestSubmit()`);
    await app.until(`!${form}`, 15_000);
    await app.until(`${said("GPU box")}?.used === 'Used by Vault, Personal & Home'`, 10_000);
    await app.until(focusOnRow("GPU box"), 5_000);
    const reach = rows(app.hub, "resource").find((r) => r.id === gpu).reach;
    assert.deepEqual(reach.projects, { kind: "compartments", compartments: [vault] }, J(reach));
    assert.equal(reach.threads.kind, "all_outside", J(reach));
  } finally {
    await app.close();
  }
});

test("on a phone, light, with a finger: the resources fit, every row and the sheet's controls 44 high at least", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    seed(app.hub);
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    // Reloaded after this answer, not during it: the page it runs in goes.
    await app.run(`(localStorage.setItem('pill.theme', 'light'), location.hash = '#/settings/general', setTimeout(() => location.reload(), 50), true)`);
    await new Promise((r) => setTimeout(r, 500));
    await app.until(`document.documentElement.dataset.mode === 'paper' && !!${rowOf("GPU box")}`, 20_000);
    assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), true, "a finger: (pointer: coarse)");
    const fit = await app.run(`(() => {
      const sec = ${section};
      sec.scrollIntoView({ block: 'center' });
      const r = sec.getBoundingClientRect();
      const rows = [...sec.querySelectorAll('button.us-row')].map((b) => Math.round(b.getBoundingClientRect().height));
      const values = [...sec.querySelectorAll('.us-row-v')].map((v) => { const b = v.getBoundingClientRect(); return { left: b.left, right: b.right }; });
      return { left: r.left, right: r.right, width: innerWidth, spill: document.documentElement.scrollWidth - innerWidth, rows, values };
    })()`);
    assert.ok(fit.left >= 0 && fit.right <= fit.width, J(fit));
    assert.ok(fit.spill <= 0, `spills sideways: ${J(fit)}`);
    assert.equal(fit.rows.length, 3, J(fit));
    for (const h of fit.rows) assert.ok(h >= 44, `a row under 44: ${J(fit)}`);
    for (const v of fit.values) assert.ok(v.left >= 0 && v.right <= fit.width, `"Used by" cut off: ${J(fit)}`);

    await app.run(`${rowOf("GPU box")}.querySelector('button.us-row').click()`);
    const form = formOf("GPU box");
    await app.until(`!!${form}`);
    const sheet = await app.run(`(() => {
      const f = ${form};
      const r = f.getBoundingClientRect();
      // The help marks beside labels are the kit's (a hit area wider than the mark): the sheet's own controls only.
      const controls = [...f.querySelectorAll('select, button:not(.inf)')].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height));
      return { left: r.left, right: r.right, width: innerWidth, spill: document.documentElement.scrollWidth - innerWidth, controls };
    })()`);
    assert.ok(sheet.left >= 0 && sheet.right <= sheet.width && sheet.spill <= 0, J(sheet));
    assert.ok(sheet.controls.length >= 3, J(sheet));
    for (const h of sheet.controls) assert.ok(h >= 44, `a control under 44 for a finger: ${J(sheet)}`);
  } finally {
    await app.close();
  }
});
