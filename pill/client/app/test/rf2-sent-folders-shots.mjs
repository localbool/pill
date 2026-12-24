// Screenshots of RF-2's surfaces, for a look (the UI Quality Gate's Layer 3): in Dark and in Light, at 1440x900
// (mouse), 834x1194 and 390x844 (finger). A project's settings with its Folders ledger (a folder bound to a machine, one
// on any machine, a long path that wraps), the Edit folder sheet on the bound one, the Add folder sheet, and Files' root
// on the machine the folders are bound to (bound and unbound shown) and on another (the unbound one alone).
//   node test/rf2-sent-folders-shots.mjs [out dir] [--modes ink,paper] [--widths 1440,834,390]
//   (a release pill-hub built, CHROME set).
import { mkdirSync, writeFileSync } from "node:fs";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const out = argv[0] && !argv[0].startsWith("--") ? argv[0] : "/tmp/rf2-screenshots";
mkdirSync(out, { recursive: true });
const MODES = (flag("--modes") ?? "ink,paper").split(",");
const widths = (flag("--widths") ?? "1440,834,390").split(",").map(Number);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWPORTS = [
  [1440, 900, false],
  [834, 1194, true],
  [390, 844, true],
].filter(([w]) => widths.includes(w));
const SEC = `document.querySelector('.pjp section[data-sec-name="Folders"]')`;
const ROWS = `[...(${SEC}?.querySelectorAll('.pjfo-r') ?? [])]`;
const SHEET = (title) => `[...document.querySelectorAll('.u-sheet')].find((s) => s.querySelector('.u-sheet-h > :first-child')?.textContent.trim() === ${J(title)})`;
const ADD = `[...(${SEC}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Add folder' && b.getClientRects().length)`;
const FILES = `[...document.querySelectorAll('.main .fx-root ul[aria-label="Project folders"] .u-row')]`;
const LONG = "~/work/harbor/releases/2026/winter-campaign/press-kit-and-launch-assets-final";
const shots = [];
const facts = {};

// The Folders section is on by name alone.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "sent_folder_machines" });
const app = await openApp({ realistic: true });
try {
  const base = `http://127.0.0.1:${app.port}/`;
  await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 60_000);
  // The list may answer at once, inside watchList itself: its stop is let go once it is given back.
  const keys = (kind) => app.run(`new Promise((done) => { let got = null; const off = __pill.the().watchList({ kind: ${J(kind)} }, (keys) => { if (keys.length && !got) { got = keys; done(keys); } }); if (got) off(); else setTimeout(() => (off(), done([])), 8000); })`);
  const [project] = await keys("project");
  if (!project) throw new Error("the demo needs a project");
  const nodes = await keys("node");
  const machines = [];
  for (const id of nodes) {
    const n = await app.run(`__pill.the().row("node", ${J(id)}) ?? null`);
    if (n && !n.revoked && !n.sandbox && !n.agent_managed) machines.push({ id, name: n.name });
  }
  const mac = machines[0]?.id;
  // Another machine, one that is up (the demo keeps one offline, whose Files root lists nothing).
  const other = machines.length > 1 ? machines[machines.length - 1].id : null;
  if (!mac) throw new Error(`no machine to bind a folder to: ${J(nodes)}`);
  facts.project = project;
  facts.machines = machines;
  const folders = [{ path: "~/work/harbor-site", node: mac }, "~/work/brand-kit", { path: LONG, node: mac }];
  const set = await app.run(`(async () => {
    const p = __pill.the();
    const row = p.row("project", ${J(project)});
    const sent = row?.settings?.sent ?? {};
    const a = await p.send("project.set_sent", { project: ${J(project)}, sent: { folders: ${J(folders)}, credentials: sent.credentials ?? [], connections: sent.connections ?? [] } }).answer;
    return { ok: !!a.ok, reason: a.reason ?? null };
  })()`);
  facts.set_sent = set;
  if (!set.ok) throw new Error(`project.set_sent refused: ${J(set)}`);
  const go = async (mode, hash, ready, ms = 20_000) => {
    await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}${hash}` });
    await app.until(ready, ms).catch(() => console.error(`not ready: ${hash} (${ready})`));
    await wait(900);
  };
  const shot = async (name) => {
    const path = `${out}/${name}.png`;
    await app.shot(path);
    shots.push(path);
  };
  const toFolders = () => app.run(`(${SEC}?.scrollIntoView({ block: "start" }), true)`);
  for (const mode of MODES) {
    for (const [w, h, finger] of VIEWPORTS) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 0, mobile: w <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      const at = `${mode === "ink" ? "dark" : "light"}-${w}x${h}`;
      await go(mode, `#/settings/projects/${project}`, `${ROWS}.length === 3`);
      await toFolders();
      await wait(300);
      await shot(`${at}-1-folders-ledger`);
      facts[`${at}-rows`] = await app.run(`${ROWS}.map((r) => r.getAttribute('aria-label') ?? r.querySelector('button')?.getAttribute('aria-label') ?? r.textContent.trim())`);
      facts[`${at}-overflow`] = await app.run(`document.documentElement.scrollWidth > document.documentElement.clientWidth`);
      await app.run(`(${ROWS}[0]?.querySelector('button') ?? ${ROWS}[0])?.click()`);
      await app.until(`!!${SHEET("Edit folder")}?.querySelector('.u-input')`, 10_000).catch(() => console.error(`${at}: no Edit folder sheet`));
      await wait(600);
      await shot(`${at}-2-edit-folder-sheet`);
      await app.run(`[...${SHEET("Edit folder")}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel')?.click()`);
      await wait(500);
      await app.run(`${ADD}?.click()`);
      await app.until(`!!${SHEET("Add folder")}?.querySelector('.u-input')`, 10_000).catch(() => console.error(`${at}: no Add folder sheet`));
      await wait(600);
      await shot(`${at}-3-add-folder-sheet`);
      await app.run(`[...(${SHEET("Add folder")}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Cancel')?.click()`);
      await wait(300);
      // Files on the folders' own machine: the bound ones and the unbound one; on another: the unbound one alone.
      await go(mode, `#/files/${encodeURIComponent(mac)}`, `${FILES}.length >= 3`);
      facts[`${at}-files-bound-machine`] = await app.run(`${FILES}.map((b) => b.getAttribute('aria-label') ?? b.textContent.trim())`);
      await shot(`${at}-4-files-on-bound-machine`);
      if (other) {
        await go(mode, `#/files/${encodeURIComponent(other)}`, `${FILES}.length >= 1`);
        facts[`${at}-files-other-machine`] = await app.run(`${FILES}.map((b) => b.getAttribute('aria-label') ?? b.textContent.trim())`);
        await shot(`${at}-5-files-on-other-machine`);
      }
    }
  }
} finally {
  writeFileSync(`${out}/facts.json`, JSON.stringify(facts, null, 2));
  console.log(JSON.stringify(facts, null, 2));
  for (const s of shots) console.log(`shot: ${s}`);
  await app.close();
}
