// Pictures of what the web packages draw (`@pierre/diffs`, `@pierre/words`, `@pierre/highlights`, `@ui-sdk/*`), for the
// 4-layer UI gate's layer 3 when one of them is upgraded: run it on the build before and the build after, and compare.
// Files (a folder, a code file in the reader), a change Expanded (unified, and split on a desktop), a thread's reply
// (nested lists, a table, code), Search (a dialog and its list), a project's menu, a segmented control and switches
// (Settings, Appearance), and toasts. Office files are office-shots.mjs's. On a desktop (1440 by 900), a tablet (834 by
// 1194, a finger) and a phone (390 by 844, a finger), in Dark and in Light. Not a test: a view that does not open is
// still shot, and named in manifest.json.
//
//   CHROME=… [SHOT_DEVICES=desktop,tablet] [SHOT_SURFACES=…] node test/web-packages-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { registerKept, seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "web-packages-shots");
mkdirSync(out, { recursive: true });

const named = (list, all) => {
  const only = (list ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return only.length ? all.filter((x) => only.includes(x.name)) : all;
};
const DEVICES = named(process.env.SHOT_DEVICES, [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
]);

const CODE = `import { readFile } from "node:fs/promises";

/** A region's budget for the quarter. */
export interface Region {
  name: string;
  budget: number;
  spent?: number;
}

const KNOWN = new Map<string, Region>();

export async function load(path: string): Promise<Region[]> {
  const rows = JSON.parse(await readFile(path, "utf8")) as Region[];
  for (const row of rows) {
    if (row.budget < 0) throw new RangeError(\`\${row.name}: a budget is never below 0\`);
    KNOWN.set(row.name.toLowerCase(), row); // the last one of a name wins, as the sheet has it, however many times it is written there
  }
  return rows.filter((r) => (r.spent ?? 0) <= r.budget);
}

export const left = (r: Region): number => r.budget - (r.spent ?? 0);
`;

const DIFF = `diff --git a/src/budget.rs b/src/budget.rs
--- a/src/budget.rs
+++ b/src/budget.rs
@@ -1,9 +1,11 @@
 /// The quarter's budget, by region.
 pub struct Budget {
     pub gulf: u64,
+    pub maghreb: u64,
     pub levant: u64,
 }
 impl Budget {
-    pub fn total(&self) -> u64 { self.gulf + self.levant }
+    pub fn total(&self) -> u64 { self.gulf + self.levant + self.maghreb }
+    pub fn left(&self, spent: u64) -> u64 { self.total().saturating_sub(spent) }
 }
 // The sheet has the rest.
diff --git a/src/report.ts b/src/report.ts
--- a/src/report.ts
+++ b/src/report.ts
@@ -10,5 +10,5 @@ export function title(region: string) {
   const quarter = "Q4";
-  return region + " " + quarter;
+  return \`\${region}, \${quarter}\`;
 }
 
 export const sheets = ["Summary", "Detail"];
`;

const REPLY = `The release is **ready**. What is in it:

- The budget now has a line for each region
  - Gulf, as before
  - Maghreb, new this quarter
    - moved out of the Levant line
- \`budget.rs\` adds them up

1. Check the figures

   They are in [the sheet](https://example.com/sheet).

2. Sign it off

> Nothing goes out before Friday.

| Region | Budget | Spent |
|---|--:|--:|
| Gulf | 42,000 | 31,500 |
| Levant | 23,000 | 14,980 |

\`\`\`ts
const left = (r: Region): number => r.budget - (r.spent ?? 0);
\`\`\`

It costs $5 a seat, or $50 for the team.
`;

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const w = seedDeliverables(app.hub, { plain: true });
  w.diff = registerKept(app.hub, { project: w.project, thread: w.thread, name: "budget.diff", mime: "text/x-diff", bytes: Buffer.from(DIFF) });
  const dir = join(dirname(w.filePath), "Budget");
  mkdirSync(join(dir, "Reports"), { recursive: true });
  for (const [name, text] of [["budget.ts", CODE], ["README.md", "# Budget\n"], ["regions.json", "[]\n"], ["styles.css", "a{}\n"], ["Reports/q4.md", "# Q4\n"]]) writeFileSync(join(dir, name), text);

  const has = (sel) => `!!document.querySelector(${J(sel)})`;
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  const go = (screen, project = w.project) => app.run(`(__pill.go({ project: ${J(project)}, screen: ${J(screen)} }), true)`);
  const SURFACE = "section.dlv:not([data-placement=inline])";
  /** Something the packages draw in a shadow root is there, highlighted. */
  const drawn = `[...document.querySelectorAll(${J(`${SURFACE} *`)})].some((e) => e.shadowRoot?.querySelector("[data-line] span"))`;
  const press = (label) =>
    app.run(`(() => { const b = [...document.querySelectorAll(${J(`${SURFACE} button, ${SURFACE} [role=radio]`)})].find((x) => x.textContent.trim() === ${J(label)} || x.getAttribute("aria-label") === ${J(label)}); b?.click(); return !!b; })()`);

  await app.until(`!!__pill.the().status?.member`, 30_000);
  const member = { kind: "member", member: await app.run(`__pill.the().status.member`) };
  const made = await app.run(`__pill.the().send("thread.create", { project: ${J(w.project)}, title: "Roll out the budget", harness: "claude-code" }).answer`);
  if (!made.ok) throw new Error(`thread.create: ${J(made)}`);
  const reply = made.output.row.id;
  const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", headers: { "content-type": "application/json" }, body: J({ thread: reply, entries: [{ kind: "message", from: member, text: "Is it ready?" }, { kind: "text", text: REPLY }] }) }).then((r) => r.json());
  if (!said.ok) throw new Error(`say: ${J(said)}`);

  const change = async () => {
    await go({ kind: "deliverable", id: w.diff });
    if (!(await wait(has(SURFACE)))) return "the change did not open";
    const placement = await app.run(`document.querySelector(${J(SURFACE)}).dataset.placement`);
    if (!["fullpage", "mobile"].includes(placement) && !(await press("Expand"))) return "no Expand";
    return (await wait(drawn)) ? null : "the change was not drawn";
  };
  const SURFACES = named(process.env.SHOT_SURFACES, [
    {
      name: "files-folder",
      async open() {
        await go({ kind: "files", node: w.node, path: dir }, null);
        return (await wait(`[...document.querySelectorAll(".main *")].some((e) => !e.children.length && e.textContent.trim() === "regions.json")`)) ? null : "the folder was not listed";
      },
    },
    {
      name: "files-code",
      async open() {
        await go({ kind: "files", node: w.node, path: join(dir, "budget.ts") }, null);
        return (await wait(drawn)) ? null : "the file was not drawn";
      },
    },
    { name: "change-unified", open: change },
    {
      name: "change-split",
      on: ["desktop"],
      async open() {
        const missing = await change();
        if (missing) return missing;
        if (!(await press("Split"))) return "no Split";
        return (await wait(`[...document.querySelectorAll(${J(`${SURFACE} *`)})].some((e) => e.shadowRoot?.querySelector("[data-diff-type=split]"))`)) ? null : "Split was not drawn";
      },
    },
    {
      name: "reply",
      async open() {
        await go({ kind: "thread", id: reply });
        return (await wait(`!!document.querySelector(".th .msgs [data-markdown=code-block] pre span[style]")`)) ? null : "the reply was not drawn";
      },
    },
    {
      name: "search-dialog",
      async open() {
        await go({ kind: "none" }, null);
        await app.run(`(window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })), true)`);
        if (!(await wait(has("[role=dialog] input, .srw input")))) return "Search did not open";
        await app.run(`(() => { const i = document.querySelector("[role=dialog] input, .srw input"); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "budget"); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
        await sleep(1_200);
        return null;
      },
    },
    {
      name: "menu",
      async open() {
        await go({ kind: "none" });
        if (!(await wait(has(".pj [data-slot=menu-trigger], .pj .ib")))) return "no project menu";
        await app.run(`(document.querySelector(".pj [data-slot=menu-trigger], .pj .ib").click(), true)`);
        return (await wait(has("[role=menu] [role=menuitem], [role=menu] .mi"))) ? null : "the menu did not open";
      },
    },
    {
      name: "settings-controls",
      async open() {
        await app.run(`(location.hash = "#/settings/appearance", true)`);
        return (await wait(has("[role=radiogroup] [role=radio]"))) ? null : "Appearance did not open";
      },
    },
    {
      name: "toasts",
      async open() {
        await go({ kind: "none" }, null);
        await sleep(500);
        await app.run(`(__pill.toast({ id: "shot-copy", text: "Thread ID copied", icon: "i-copy", duration: 600000 }), __pill.toast({ id: "shot-fail", text: "Couldn't upload report.pdf", subtitle: "The machine went away before it finished.", tone: "fault", duration: 600000, actions: [{ label: "Retry", primary: true, run: () => {} }] }), true)`);
        return (await wait(has(".u-toasts .u-toast-item"))) ? null : "no toast";
      },
    },
  ]);

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    const media = device.touch ? [["hover", "none"], ["any-hover", "none"], ["pointer", "coarse"], ["any-pointer", "coarse"]] : [];
    await app.send("Emulation.setEmulatedMedia", { features: media.map(([name, value]) => ({ name, value })) });
    for (const [mode, param] of [["dark", "ink"], ["light", "paper"]]) {
      for (const s of SURFACES) {
        if (s.on && !s.on.includes(device.name)) continue;
        const file = `${s.name}-${device.name}-${mode}.png`;
        let missing = null;
        try {
          // A fresh page each: nothing an earlier view left open is in the picture.
          await app.send("Page.navigate", { url: "about:blank" });
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${param}` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(param)} && !!document.querySelector('.col') && __pill.the().status.caughtUp`, 30_000);
          missing = await s.open();
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        await sleep(900);
        const errors = app.said.splice(0).filter((x) => x.level === "error").map((x) => x.text.slice(0, 300));
        await app.shot(join(out, file));
        manifest.push({ file, surface: s.name, device: device.name, mode, missing, errors });
        console.log(`${missing ? `SHOT (missing: ${missing})` : "SHOT"} ${file}${errors.length ? ` errors ${J(errors)}` : ""}`);
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
console.log(`${manifest.length} pictures in ${out}; ${manifest.filter((m) => m.missing).length} with something missing, ${manifest.filter((m) => m.errors.length).length} with an error said`);
