// Pictures of the board's channel tree on a wide board (UI Quality Gate L2): its rows 44px and Options 44x44 under a
// finger where the tree keeps its own column, 30px and 26x26 with a mouse. iPad landscape 1194x834 (Stream and
// Inspect) and 1366x1024 (Stream) by touch, desktop 1440x900 (Stream and Inspect) with a mouse, Ink (dark) and Paper
// (light). Each picture is the window's left part, the sidebar, the tree and the stream's edge (a JPEG at 1x, small
// enough to hand on); what each measured is written to notes.txt beside them. Not a test.
// CHROME=… node test/coarse-board-tree-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/coarse-board-tree");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

const measure = `(() => {
  const r1 = (v) => Math.round(v);
  const t = document.querySelector('.s10m .ab-tree'), tr = t.getBoundingClientRect();
  const li = [...t.querySelectorAll('.ab-li')].map((e) => r1(e.getBoundingClientRect().height));
  const mo = [...t.querySelectorAll('.ab-more')].map((e) => { const r = e.getBoundingClientRect(); return r1(r.width) + 'x' + r1(r.height); });
  return { board: r1(document.querySelector('.s10m').getBoundingClientRect().width), tree: [tr.left, tr.top, tr.right, tr.bottom].map(r1),
    rows: [...new Set(li)], more: [...new Set(mo)], overflowX: t.scrollWidth - t.clientWidth, vw: innerWidth, vh: innerHeight };
})()`;

for (const [device, width, height, touch, layouts] of [
  ["ipad", 1194, 834, true, ["stream", "inspect"]],
  ["ipad", 1366, 1024, true, ["stream"]],
  ["desktop", 1440, 900, false, ["stream", "inspect"]],
]) {
  const app = await openApp({ width, height, hover: !touch, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const project = app.world.projects[0];
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`localStorage.removeItem('pill.board.layout')`);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
      await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`, 15_000);
      for (const layout of layouts) {
        if (layout === "inspect") {
          await app.run(`[...document.querySelectorAll('.s10m .ab-seg [data-slot=segmented-control-item]')].find(e => e.textContent === 'Inspect').click()`);
          await app.until(`!!document.querySelector('.s10m.ab-b')`, 10_000);
        }
        await wait(450);
        const m = await app.run(measure);
        // The sidebar, the tree and 280px of the stream beside it, the window's full height.
        const w = Math.min(m.vw, m.tree[2] + 280);
        const name = `${device}-${width}x${height}${touch ? "-coarse" : "-mouse"}-${layout}-${mode}-tree.jpg`;
        const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 62, clip: { x: 0, y: 0, width: w, height: m.vh, scale: 1 } });
        writeFileSync(join(out, name), Buffer.from(g.data, "base64"));
        notes.push(`${name}: board=${m.board} tree=${J(m.tree)} rows=${J(m.rows)} more=${J(m.more)} overflowX=${m.overflowX} window=${m.vw}x${m.vh}`);
      }
    }
  } catch (e) {
    notes.push(`${device} ${width}x${height}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
