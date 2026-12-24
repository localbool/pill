// Pictures of a task placed on a machine in a project whose runs start on `sandbox:auto` (itm_01MA5N6BG79FPC64P5SSFZ44KS),
// for the UI Quality Gate's Step 3: its Outcome row and its Task panel ("Runs on") say the machine, never "Cloud
// sandbox". At the desktop (1440x900, a mouse), a tablet (834x1194, a finger), a phone (390x844, a finger) and the
// phone as an installed app (display-mode standalone), each in Ink and Paper. Each picture's words are checked too: it
// exits 1 when they are wrong.
// CHROME=… node test/task-place-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots/task-place");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const rows = (hub, kind) => {
  const o = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString());
  return (Array.isArray(o) ? o : (o?.result ?? [])).map((r) => r?.row ?? r);
};

const TITLE = "Sign the release build on the machine";
const VIEWS = [
  ["desktop", 1440, 900, false, false],
  ["tablet", 834, 1194, true, false],
  ["phone", 390, 844, true, false],
  ["pwa", 390, 844, true, true],
];
const ONLY = (process.env.SHOTS_VIEWS ?? "").split(",").map((v) => v.trim()).filter(Boolean);

let failed = 0;
const check = (what, got, want) => {
  const ok = want instanceof RegExp ? want.test(got) : got === want;
  console.log(`${ok ? "ok" : "FAIL"} ${what}: ${J(got)}${ok ? "" : ` (want ${want})`}`);
  if (!ok) failed++;
};

async function shoot(app, name) {
  await wait(400);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`shot ${name}`);
}

async function mode(app, m) {
  await app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);
  await wait(250);
}

// The badge in the task's Outcome row, and in its Task panel: its words, its name, its icon; and whether either says a
// cloud sandbox anywhere.
const rowBadge = `(() => {
  const li = [...document.querySelectorAll('li')].find((x) => x.textContent.includes(${J(TITLE)}) && x.querySelector('.exl'));
  const b = li?.querySelector('.exl');
  return b ? { label: b.querySelector('.exl-t')?.textContent.trim() ?? '', name: b.getAttribute('aria-label') ?? '', kind: b.dataset.exec ?? '', cloud: /cloud sandbox/i.test(li.textContent + (b.getAttribute('aria-label') ?? '')) } : null;
})()`;
const panelBadge = `(() => {
  const p = document.querySelector('.main .itm');
  if (!p) return null;
  const f = [...p.querySelectorAll('*')].find((x) => x.children.length === 0 && x.textContent.trim() === 'Runs on');
  const holder = f?.closest('li, div, dl, section');
  const b = holder?.querySelector('.exl') ?? p.querySelector('.exl');
  return b ? { field: !!f, label: b.querySelector('.exl-t')?.textContent.trim() ?? '', name: b.getAttribute('aria-label') ?? '', kind: b.dataset.exec ?? '', cloud: /cloud sandbox/i.test(p.textContent) } : { field: !!f };
})()`;
const overflow = `document.documentElement.scrollWidth - innerWidth`;

for (const [view, width, height, finger, standalone] of VIEWS.filter(([v]) => !ONLY.length || ONLY.includes(v))) {
  const app = await openApp({ width, height, hover: !finger });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: view === "phone" || view === "pwa" });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const features = [
      ...(finger ? [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] : []),
    ];
    if (features.length) await app.send("Emulation.setEmulatedMedia", { features });
    // Headless Chrome cannot emulate display-mode; the app reads an installed app by navigator.standalone (swipeBack.ts).
    if (standalone) await app.send("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'standalone', { get: () => true })" });

    // A machine that is not this one, and its place; the project's runs start on `sandbox:auto`.
    const ws = rows(app.hub, "workspace")[0];
    const nodes = rows(app.hub, "node").filter((n) => !n.revoked && !n.sandbox);
    const machine = nodes.find((n) => n.id !== ws.local_node) ?? nodes[0];
    const place = rows(app.hub, "place").find((p) => p.node === machine?.id && p.kind !== "hub");
    if (!machine || !place) throw new Error(`no machine with a place: ${J({ machine: machine?.name, place: place?.name })}`);
    const word = machine.id === ws.local_node ? "Local" : machine.name;
    // An outcome the seed is working on (an open task its role's thread claimed), in a live project, as
    // exec-location.test.mjs opens one.
    const live = new Set(rows(app.hub, "project").filter((x) => x.state !== "archived").map((x) => x.id));
    const busy = rows(app.hub, "item").find((i) => i.state === "open" && i.claim?.thread && i.outcome && live.has(i.project));
    const outcome = rows(app.hub, "outcome").find((o) => o.id === busy?.outcome);
    if (!outcome) throw new Error("no open outcome");
    const set = cmd(app.hub, "project.set_target", { project: outcome.project, target: "sandbox:auto" });
    if (set.ok !== true && !/already/.test(J(set))) throw new Error(`project not on auto: ${J(set)}`);
    const filed = cmd(app.hub, "item.file", { project: outcome.project, outcome: outcome.id, title: TITLE, closes_on: { kind: "manual" }, place: place.id, auto_dispatch: false });
    const item = filed?.result?.output?.item ?? rows(app.hub, "item").find((i) => i.title === TITLE)?.id;
    if (!item) throw new Error(`task not filed: ${J(filed)}`);
    const tag = `${view}-${width}x${height}${finger ? "-coarse" : ""}${standalone ? "-standalone" : ""}`;
    const filedRow = rows(app.hub, "item").find((i) => i.id === item);
    console.log(`seed ${tag}: ${J({ set: set.ok, machine: machine.name, place: place.id, project: rows(app.hub, "project").find((x) => x.id === outcome.project)?.target ?? null, item: { place: filedRow?.place ?? null, target: filedRow?.target ?? null, holder: filedRow?.holder ?? null, state: filedRow?.state, waits: filedRow?.waits_on?.length ?? 0, claim: filedRow?.claim ?? null } })}`);

    for (const m of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${m}` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await mode(app, m);
      if (standalone) check(`${tag} standalone`, await app.run(`navigator.standalone === true`), true);

      // The Outcome list: the task's row says the machine.
      await app.run(`__pill.go({ project: ${J(outcome.project)}, screen: { kind: "outcome", id: ${J(outcome.id)} } })`);
      // A task no one holds yet is under Queued, drawn folded: opened, as a person opens it.
      await app.until(`!!document.querySelector('#og-next-b')`, 30_000);
      await app.run(`(() => { const b = document.querySelector('#og-next-b'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
      try {
        await app.until(`[...document.querySelectorAll('.al li .l1')].some((e) => e.textContent.includes(${J(TITLE)}))`, 30_000);
        await app.until(`!!(${rowBadge})`, 15_000);
      } catch (e) {
        console.log(`diag ${tag}-${m}: ${J(await app.run(`({ rows: [...document.querySelectorAll('.al li')].map((li) => [li.querySelector('.l1')?.textContent ?? '', !!li.querySelector('.exl')]).slice(0, 30), exl: [...document.querySelectorAll('.exl')].map((x) => x.getAttribute('aria-label')), screen: location.hash, main: (document.querySelector('.main')?.className ?? '') })`))}`);
        await shoot(app, `${tag}-${m}-FAILED-outcome-row`);
        throw e;
      }
      const r = await app.run(rowBadge);
      check(`${tag}-${m} row label`, r.label, word);
      check(`${tag}-${m} row name`, r.name, word === "Local" ? /^Local/ : `Runs on ${word}`);
      check(`${tag}-${m} row never a cloud sandbox`, r.cloud, false);
      check(`${tag}-${m} row no sideways scroll`, await app.run(overflow), 0);
      await app.run(`[...document.querySelectorAll('li')].find((x) => x.textContent.includes(${J(TITLE)}))?.scrollIntoView({ block: 'center' })`);
      await shoot(app, `${tag}-${m}-outcome-row`);

      // The Task panel: Runs on the machine.
      await app.run(`__pill.go({ project: ${J(outcome.project)}, screen: { kind: "outcome", id: ${J(outcome.id)}, item: ${J(item)} } })`);
      await app.until(`(${panelBadge})?.label`, 15_000);
      const p = await app.run(panelBadge);
      check(`${tag}-${m} panel Runs on`, p.field, true);
      check(`${tag}-${m} panel label`, p.label, word);
      check(`${tag}-${m} panel never a cloud sandbox`, p.cloud, false);
      check(`${tag}-${m} panel no sideways scroll`, await app.run(overflow), 0);
      await shoot(app, `${tag}-${m}-task-panel`);
    }
  } catch (e) {
    console.log(`FAIL ${view}: ${String(e?.message ?? e).slice(0, 400)}`);
    failed++;
  } finally {
    await app.close();
  }
}
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
