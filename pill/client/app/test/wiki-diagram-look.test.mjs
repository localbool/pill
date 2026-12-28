// How a diagram looks in the app (src/wiki/diagramLook.ts), read against Mermaid's own bundle: a pie of many slices in
// the app's colours, a flowchart no wider than it was, and the parts of a drawing `finish` puts right still named as it
// looks for them. What the app itself then shows is `wiki-render.test.mjs`'s.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { existsSync, readFileSync } from "node:fs";
import { load } from "./ts.mjs";

const L = await load("wiki/diagramLook");
const D = await load("wiki/diagram");
const BUNDLE = new URL("../node_modules/mermaid/dist/mermaid.min.js", import.meta.url);
const skip = existsSync(BUNDLE) ? false : "no node_modules (npm ci)";

const DARK = { surf: "#1d1e1b", fill: "#2a2b27", text: "#ecebe6", text2: "#a3a29b", line: "#3a3b37", series: ["#3987e5", "#ec4c22", "#1baf7a", "#bb7f00", "#7d6ae6", "#d2648f"] };
const LIGHT = { surf: "#e7e7e2", fill: "#deded9", text: "#121311", text2: "#5f5e58", line: "#d9d8d2", series: ["#2a78d6", "#e0461a", "#14966a", "#a87200", "#6250d6", "#c05289"] };

let mermaid;
/** `source` as Mermaid draws it with the app's settings, `over` its theme. */
async function draw(source, dark = true, over = {}) {
  if (!mermaid) {
    const realm = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, performance, queueMicrotask, structuredClone });
    vm.runInContext(readFileSync(BUNDLE, "utf8"), realm);
    mermaid = realm.mermaid;
  }
  mermaid.initialize({ startOnLoad: false, securityLevel: "stricter", imageLabels: false, secure: [...D.SECURE], maxEdges: D.EDGES_MOST, theme: "base", darkMode: dark, themeVariables: { ...L.themeFor(dark ? DARK : LIGHT, dark), ...over }, fontFamily: "sans-serif", ...L.LAYOUT, output: { cssVariables: false }, suppressErrorRendering: true });
  return (await mermaid.render("d", source)).svg;
}
const widthOf = (svg) => Number(/viewBox="0 0 ([\d.]+) /.exec(svg)[1]);

const FLOW = "flowchart TD\n  A[Merge to main] --> B{Checks green?}\n  B -- yes --> C[Build and sign]\n  B -- no --> D[Fix and push]\n  D --> A";

test("a pie of up to fourteen slices is in the app's colours alone, Dark and Light", { skip }, async () => {
  for (const [dark, c] of [[true, DARK], [false, LIGHT]])
    for (const n of [7, 10, 12, 14]) {
      const svg = await draw(`pie title Time\n${Array.from({ length: n }, (_, i) => `  "s${i}" : ${30 - i}`).join("\n")}`, dark);
      const fills = [...svg.matchAll(/<path\b[^>]*\bfill="(#[0-9a-f]{6})"/gi)].map((m) => m[1].toLowerCase());
      assert.deepEqual(fills, Array.from({ length: n }, (_, i) => c.series[i % 6]), `${n} slices, ${dark ? "Dark" : "Light"}`);
    }
});

test("a flowchart's boxes are padded as the app says, not as wide as Mermaid's own", { skip }, async () => {
  const ours = widthOf(await draw(FLOW));
  const theirs = widthOf(await draw(FLOW, true, { nodePaddingX: undefined }));
  assert.ok(ours <= theirs - 28, `${ours} against ${theirs}`);
});

test("an entity's rows are on the ground, its name alone filled; an activation has an outline that shows", { skip }, async () => {
  for (const [dark, c] of [[true, DARK], [false, LIGHT]]) {
    const theme = L.themeFor(c, dark);
    assert.deepEqual([theme.rowOdd, theme.rowEven, theme.mainBkg], [c.surf, c.surf, c.fill]);
    assert.match(await draw("sequenceDiagram\n  A->>+B: x\n  B-->>-A: y", dark), new RegExp(`<rect class="activation0"[^>]*stroke="${c.text2}"`));
  }
});

test("what `finish` looks for is what Mermaid draws: a line's label, a chart's ground and its lines", { skip }, async () => {
  for (const [kind, source] of Object.entries({ flowchart: FLOW, state: "stateDiagram-v2\n  A --> B : go", class: "classDiagram\n  A --> B : keeps", er: "erDiagram\n  A ||--o{ B : has" }))
    assert.match(await draw(source), /<g class="edgeLabel"[^>]*><rect [^>]*height="[\d.]+"[^>]*stroke="#a3a29b"/, kind);
  const chart = await draw("xychart-beta\n  x-axis [a, b]\n  y-axis 0 --> 10\n  bar [1, 5]\n  line [2, 4]\n  line [3, 6]");
  assert.match(chart, /<rect [^>]*class="background" fill="#1d1e1b"/);
  assert.equal(chart.match(/<g class="line-plot-\d+"[^>]*><path /g).length, 2);
});

test("a diagram cannot move its groups' titles with its own settings", { skip }, async () => {
  const flow = "flowchart TD\n  subgraph Release\n    A --> B\n  end";
  const plain = await draw(flow);
  assert.equal(await draw(`---\nconfig:\n  groupTitlePosition: bottom-right\n---\n${flow}`), plain);
  assert.equal(await draw(`%%{init: {"groupTitlePosition": "bottom-right"}}%%\n${flow}`), plain);
});

/** An element with attributes, as far as `finish` uses one. */
const el = (attrs) => ({
  attrs: { ...attrs },
  before_: [],
  getAttribute(n) {
    return this.attrs[n] ?? null;
  },
  setAttribute(n, v) {
    this.attrs[n] = v;
  },
  removeAttribute(n) {
    delete this.attrs[n];
  },
  cloneNode() {
    return el(this.attrs);
  },
  before(e) {
    this.before_.push(e);
  },
});
const drawing = (labels, ground, lines) => ({
  querySelector: (s) => (s === "rect.background" ? ground : null),
  querySelectorAll: (s) => (s === ".edgeLabel > rect" ? labels : s === '[class^="line-plot"] > path' ? lines : []),
});

test("finish: a label loses its outline and is a capsule, two lines of words no oval, one of no height left square", () => {
  const labels = [el({ height: "20", rx: "6", stroke: "#a3a29b" }), el({ height: "52.8", rx: "6", stroke: "#a3a29b" }), el({ rx: "6", stroke: "#a3a29b" })];
  L.finish(drawing(labels, null, []));
  assert.deepEqual(labels.map((l) => [l.attrs.stroke, l.attrs.rx]), [["none", "10"], ["none", "13.2"], ["none", "6"]]);
});

test("finish: a chart's line has the ground's edge under it, and with no ground is left as it is", () => {
  const line = () => el({ d: "M0,0L1,1", stroke: "#ec4c22", "stroke-width": "2", "data-id": "plot:2" });
  const a = line();
  L.finish(drawing([], el({ fill: "#1d1e1b" }), [a]));
  assert.deepEqual(a.before_.map((e) => e.attrs), [{ d: "M0,0L1,1", stroke: "#1d1e1b", "stroke-width": "6" }]);
  assert.deepEqual([a.attrs.stroke, a.attrs["stroke-width"], a.attrs["data-id"]], ["#ec4c22", "2.5", "plot:2"]);
  const b = line();
  L.finish(drawing([], null, [b]));
  assert.deepEqual([b.before_.length, b.attrs["stroke-width"]], [0, "2"]);
});
