// How a diagram looks in the app (src/wiki/diagramLook.ts), read against Mermaid's own bundle: a pie of many slices in
// the app's colours, a flowchart no wider than it was, every kind in the app's own colours and readable in both modes, and
// the parts of a drawing `finish` puts right still named as it looks for them. What the app itself then shows is `wiki-render.test.mjs`'s.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { existsSync, readFileSync } from "node:fs";
import { load } from "./ts.mjs";

const L = await load("wiki/diagramLook");
const D = await load("wiki/diagram");
const BUNDLE = new URL("../node_modules/mermaid/dist/mermaid.min.js", import.meta.url);
const skip = existsSync(BUNDLE) ? false : "no node_modules (npm ci)";

const DARK = { surf: "#1d1e1b", fill: "#2a2b27", text: "#f4f4f1", text2: "#9fa197", line: "#2a2b27", fault: "#ff5c6c", series: ["#3987e5", "#ec4c22", "#1baf7a", "#bb7f00", "#7d6ae6", "#d2648f"] };
const LIGHT = { surf: "#e7e7e2", fill: "#deded9", text: "#121311", text2: "#5a5c54", line: "#d6d6d0", fault: "#c0182a", series: ["#2a78d6", "#e0461a", "#14966a", "#a87200", "#6250d6", "#c05289"] };
const MODES = [["Dark", true, DARK], ["Light", false, LIGHT]];

let mermaid;
/** `source` as Mermaid draws it with the app's settings, `over` its theme. */
async function draw(source, dark = true, over = {}) {
  if (!mermaid) {
    const realm = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, performance, queueMicrotask, structuredClone });
    vm.runInContext(readFileSync(BUNDLE, "utf8"), realm);
    mermaid = realm.mermaid;
  }
  mermaid.initialize({ startOnLoad: false, securityLevel: "stricter", imageLabels: false, secure: [...D.SECURE], maxEdges: D.EDGES_MOST, theme: "base", darkMode: dark, themeVariables: { ...L.themeFor(dark ? DARK : LIGHT, dark, D.diagramKind(source)), ...over }, fontFamily: "sans-serif", ...L.LAYOUT, journey: { actorColours: [...(dark ? DARK : LIGHT).series] }, output: { cssVariables: false }, suppressErrorRendering: true });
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
    assert.match(await draw(source), /<g class="edgeLabel"[^>]*><rect [^>]*height="[\d.]+"[^>]*stroke="#9fa197"/, kind);
  const chart = await draw("xychart-beta\n  x-axis [a, b]\n  y-axis 0 --> 10\n  bar [1, 5]\n  line [2, 4]\n  line [3, 6]");
  assert.match(chart, /<rect [^>]*class="background" fill="#1d1e1b"/);
  assert.equal(chart.match(/<g class="line-plot-\d+"[^>]*><path /g).length, 2);
});

const KINDS = {
  radar: 'radar-beta\n  axis a["Speed"], b["Safety"], c["Craft"]\n  curve x["Now"]{8, 9, 6}\n  curve y["Then"]{6, 7, 9}\n  curve z["Goal"]{9, 8, 7}\n  max 10',
  mindmap: "mindmap\n  root((Release))\n    Build\n      Sign\n    Check\n    Ship",
  timeline: "timeline\n  title Growth\n  section First\n    January : Threads : Inbox\n  section Then\n    March : Board",
  kanban: "kanban\n  ready[Ready]\n    a[Write]@{ priority: 'Very High' }\n    b[Check]@{ priority: 'High' }\n  doing[Doing]\n    c[Draw]@{ priority: 'Low' }\n    d[Read]@{ priority: 'Very Low' }",
  gantt: "gantt\n  title Plan\n  dateFormat YYYY-MM-DD\n  excludes weekends\n  section Build\n  Up :done, a1, 2026-01-05, 5d\n  Fix :active, a2, after a1, 4d\n  Look :crit, a3, after a2, 2d\n  Hot :crit, active, a4, 2026-01-08, 4d\n  Old :crit, done, a5, 2026-01-05, 3d\n  section Ship\n  Merge :milestone, m1, after a3, 0d\n  Out :a6, after a3, 4d\n  Stop :vert, v1, 2026-01-14, 0d",
  ganttToday: "gantt\n  dateFormat YYYY-MM-DD\n  section Now\n  This :active, a1, 2020-01-01, 20000d",
  journey: `journey\n  title Reading\n  section Find\n    Search: 4: ${Array.from({ length: 8 }, (_, i) => `P${i}`).join(", ")}\n  section Read\n    Follow: 3: P1\n    Leave: 1: P2`,
  treeView: 'treeView-beta\n  "app"\n    "a.ts" ## draws\n    "b.ts" :::highlight ## its colours\n    "test" icon(folder)',
  packet: 'packet\n  title Wire\n  0-15: "Source"\n  16-31: "Destination"',
  venn: 'venn-beta\n  title Who\n  set A["Design"]\n  set B["Build"]\n  set C["Review"]\n  union A,B["Craft"]',
  eventmodeling: "eventmodeling\n  tf 01 ui Screen\n  tf 02 cmd Add\n  tf 03 evt Added\n  tf 04 rmo View\n  tf 05 pcr Check",
  cynefin: 'cynefin-beta\n  title Decide\n  complex\n    "Research"\n  complicated\n    "Compare"\n  chaotic\n    "Outage"\n  clear\n    "Pricing"\n  confusion\n    "New"\n  clear --> chaotic : "Slip"',
  treemap: 'treemap-beta\n"Work"\n    "Build": 30\n    "Review": 20\n"Rest"\n    "Docs": 10',
};

/** What an attribute says, as a parsed drawing has it. */
const said = (v) => v.replace(/&(gt|lt|quot|amp);/g, (_, n) => ({ gt: ">", lt: "<", quot: '"', amp: "&" })[n]);
/** A drawing's elements in order, each with its own attributes and its parent: as much of a page as `finish` and these tests read. */
function parts(svg) {
  const all = [];
  const open = [];
  for (const [, end, tag, rest, alone] of svg.replace(/<style[\s\S]*?<\/style>/g, "").matchAll(/<(\/?)([a-zA-Z]+)\b([^>]*?)(\/?)>/g)) {
    if (end) {
      open.pop();
      continue;
    }
    const e = { tag, parent: open.at(-1), ...el(Object.fromEntries([...rest.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], said(m[2])]))) };
    all.push(e);
    if (!alone) open.push(e);
  }
  // `tag.class` or `.class`, and either inside another by `>`: the selectors `finish` uses, but for those said here.
  const one = (e, s) => {
    const [tag, cls] = s.split(".");
    return Boolean(e) && (!tag || e.tag === tag) && (e.attrs.class ?? "").split(" ").includes(cls);
  };
  const find = (s) => {
    if (s === "[fill], [stroke]") return all.filter((e) => e.attrs.fill || e.attrs.stroke);
    if (!/^[a-z]*\.[\w-]+( > [a-z]*\.[\w-]+)?$/i.test(s)) return [];
    const [self, parent] = s.split(" > ").reverse();
    return all.filter((e) => one(e, self) && (!parent || one(e.parent, parent)));
  };
  return { all, root: { getAttribute: (n) => all[0].getAttribute(n), querySelector: () => null, querySelectorAll: find } };
}
/** `source` drawn and finished, as its elements. */
async function finished(source, dark) {
  const { all, root } = parts(await draw(source, dark));
  L.finish(root, dark ? DARK : LIGHT);
  return all;
}
const light = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** Every paint in a drawing; `currentColor` is its group's `color`, which is among them. */
const paintsOf = (all) => new Set(all.flatMap((e) => [e.attrs.fill, e.attrs.stroke, e.attrs.color]).filter((v) => v && !["none", "transparent", "currentColor"].includes(v)));

test("every kind is drawn in the app's own colours alone: none of Mermaid's, no black, no raw red, no neon", { skip }, async () => {
  for (const [mode, dark, c] of MODES) {
    const base = [c.surf, c.fill, c.text, c.text2, c.fault, ...c.series];
    // The app's colours, and any of them laid over the surface by hundredths: what `mix` makes.
    const ours = new Set(base.flatMap((hex) => Array.from({ length: 101 }, (_, i) => L.mix(c.surf, hex, i / 100))));
    for (const [kind, source] of Object.entries(KINDS)) {
      const all = await finished(source, dark);
      // A Venn's own names are its circles' colours, lighter in Dark and darker in Light: read for contrast below.
      const strays = [...paintsOf(kind === "venn" ? all.filter((e) => e.tag !== "text") : all)].filter((v) => !ours.has(v.toLowerCase()));
      assert.deepEqual(strays, [], `${kind}, ${mode}`);
    }
  }
});

test("every kind's words read on whatever they may sit on, and its outlines show", { skip }, async () => {
  for (const [mode, dark, c] of MODES) {
    const tints = [...c.series, c.fault].map((hex) => L.mix(c.surf, hex, 0.16));
    for (const [kind, source] of Object.entries(KINDS)) {
      const all = await finished(source, dark);
      // Words with no paint of their own take their group's, which is checked as it is met.
      for (const e of all.filter((x) => x.tag === "text" && x.attrs.fill)) {
        const ink = e.attrs.fill;
        for (const on of ink === c.text ? [c.surf, c.fill, ...tints, L.mix(c.surf, c.text, 0.24)] : [c.surf, ...(ink === c.text2 ? [c.fill] : [])])
          assert.ok(contrast(ink, on) >= 4.5, `${kind}, ${mode}: ${ink} on ${on} is ${contrast(ink, on).toFixed(2)}`);
      }
      const shapes = all.filter((e) => ["rect", "path", "circle", "line", "polygon"].includes(e.tag) && e.attrs.stroke && e.attrs.stroke !== "none");
      // Not outlines: a step's own edge, the ring that parts two dots, and the rules and rings behind a chart.
      const quiet = new Set([c.surf, c.fill, L.mix(c.surf, c.text, 0.2), L.mix(c.surf, c.text, 0.24)]);
      for (const { attrs } of shapes) if (!quiet.has(attrs.stroke)) assert.ok(contrast(attrs.stroke, c.surf) >= 3, `${kind}, ${mode}: ${attrs.stroke} on ${c.surf} is ${contrast(attrs.stroke, c.surf).toFixed(2)}`);
    }
  }
});

test("a radar's curves are each a series of their own, and so is each person on a journey", { skip }, async () => {
  for (const [mode, dark, c] of MODES) {
    const curves = (await finished(KINDS.radar, dark)).filter((e) => /^radarCurve-/.test(e.attrs.class ?? ""));
    assert.deepEqual(curves.map((e) => e.attrs.stroke), c.series.slice(0, 3), mode);
    const people = new Map((await finished(KINDS.journey, dark)).flatMap((e) => (/^actor-\d/.test(e.attrs.class ?? "") ? [[e.attrs.class, e.attrs.fill]] : [])));
    assert.deepEqual([...people.values()].sort(), [...c.series, ...c.series.slice(0, 2)].sort(), mode);
  }
});

test("a critical task is the fault's tint in its outline, and a done or active one keeps the outline alone", { skip }, async () => {
  for (const [mode, dark, c] of MODES) {
    const bars = Object.fromEntries((await finished(KINDS.gantt, dark)).filter((e) => /^task /.test(e.attrs.class ?? "")).map((e) => [e.attrs["data-id"], [e.attrs.fill, e.attrs.stroke]]));
    assert.deepEqual(bars.a3, [L.mix(c.surf, c.fault, 0.16), c.fault], mode);
    assert.deepEqual([bars.a4[1], bars.a5[1]], [c.fault, c.fault], mode);
    assert.equal(new Set([bars.a1, bars.a2, bars.a3, bars.a6].map(String)).size, 4, `${mode}: done, active, critical and to do each look their own`);
  }
});

test("a kind's own palette is given to that kind alone, and one not known is never Mermaid's near black", () => {
  for (const [, dark, c] of MODES) {
    for (const kind of ["", "flowchart", "classdiagram", "erdiagram", "sequencediagram", "statediagram-v2", "gitgraph"]) assert.equal(L.themeFor(c, dark, kind).borderColorArray, undefined, kind);
    assert.deepEqual(L.themeFor(c, dark, "mindmap").borderColorArray, c.series);
    for (const kind of ["", "whatever", "constructor", "__proto__"]) assert.deepEqual(new Set(L.themeFor(c, dark, kind).cScale), new Set(c.series.map((hex) => L.mix(c.surf, hex, 0.16))));
  }
});

test("a sequence's message to oneself keeps the ground round its words, over the side of an activation, and no other does", { skip }, async () => {
  for (const [mode, dark, c] of MODES) {
    const words = (await finished("sequenceDiagram\n  participant W as Web App\n  A->>+B: x\n  B->>B: keep it\n  B->>B: and again\n  W->>W: hi\n  B-->>-A: y", dark)).filter((e) => e.attrs.class === "messageText");
    const halo = [c.surf, "4", "stroke"];
    const none = [undefined, undefined, undefined];
    assert.deepEqual(words.map(({ attrs }) => [attrs["data-id"], attrs.fill, attrs.stroke, attrs["stroke-width"], attrs["paint-order"]]), [["m:A>B", c.text, ...none], ["m:B>B", c.text, ...halo], ["m:B>B#2", c.text, ...halo], ["m:W>W", c.text, ...halo], ["m:B>A", c.text, ...none]], mode);
  }
});

test("a timeline's boxes are closed, round at all four corners, in a thin outline", { skip }, async () => {
  for (const [mode, dark, c] of MODES) {
    const boxes = (await finished(KINDS.timeline, dark)).filter((e) => e.tag === "path" && e.attrs.class === "node-bkg");
    assert.equal(boxes.length, 7, mode);
    for (const { attrs } of boxes) {
      assert.equal(attrs["stroke-width"], "1", mode);
      assert.ok(c.series.includes(attrs.stroke), mode);
      const [, x, y, right, bottom] = /^M([\d.]+),([\d.]+)L[\d.]+,\2Q([\d.]+),\2 \3,[\d.]+L\3,[\d.]+Q\3,([\d.]+) /.exec(attrs.d).map(Number);
      const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${mode}: ${attrs.d}`);
      assert.equal(attrs.d.match(/Q/g).length, 4, mode);
      assert.ok(attrs.d.endsWith("Z") && right > x && bottom > y, attrs.d);
      // Each corner is five across and five down.
      const n = attrs.d.match(/[\d.]+/g).map(Number);
      [[n[2], right - 5], [n[7], y + 5], [n[9], bottom - 5], [n[12], right - 5], [n[14], x], [n[19], bottom - 5], [n[21], y + 5]].forEach(([a, b]) => near(a, b));
    }
  }
});

test("a timeline's box of any other path is left as it is", () => {
  const paths = [el({ d: "M0,0L10,10Z", "stroke-width": "2" }), el({ "stroke-width": "2" })];
  L.finish({ ...drawing([], null, []), querySelectorAll: (s) => (s === ".timeline-node > path.node-bkg" ? paths : []) }, DARK);
  assert.deepEqual(paths.map((p) => [p.attrs.d, p.attrs["stroke-width"]]), [["M0,0L10,10Z", "2"], [undefined, "2"]]);
});

test("a treemap's rooms are round with no outline, and its leaves round in a thin one", { skip }, async () => {
  for (const [mode, dark, c] of MODES) {
    const all = await finished(KINDS.treemap, dark);
    const of = (name) => all.filter((e) => e.tag === "rect" && (e.attrs.class ?? "").split(" ").includes(name));
    assert.deepEqual(of("treemapSection").map(({ attrs }) => [attrs.rx, attrs["stroke-width"]]), [["8", "0"], ["8", "0"]], mode);
    assert.deepEqual(of("treemapLeaf").map(({ attrs }) => [attrs.rx, attrs["stroke-width"], c.series.includes(attrs.stroke)]), Array(3).fill(["5", "1", true]), mode);
  }
});

test("a journey's axis is as quiet as a timeline's, and a Cynefin's cliff a boundary, no fault", { skip }, async () => {
  for (const [mode, dark, c] of MODES) {
    const journey = await finished(KINDS.journey, dark);
    const by = (all, name) => all.filter((e) => (e.attrs.class ?? "").split(" ").includes(name)).map((e) => e.attrs);
    assert.deepEqual(by(journey, "activity-line").map((a) => [a.stroke, a["stroke-width"]]), [[c.text2, "2"]], mode);
    assert.deepEqual(by(journey, "arrowhead").map((a) => a.fill), [c.text2], mode);
    assert.deepEqual(by(journey, "task-line").map((a) => a.stroke), Array(3).fill(c.text2), mode);
    const cynefin = await finished(KINDS.cynefin, dark);
    assert.deepEqual(by(cynefin, "cynefinCliff").map((a) => [a.stroke, a["stroke-width"], a["stroke-dasharray"]]), [[c.text, "4", undefined]], mode);
    assert.ok(!paintsOf(cynefin).has(c.fault), mode);
  }
});

test("finish: a flowchart's box with a class named like a journey's line is left as it was drawn", { skip }, async () => {
  const flow = "flowchart TD\n  A[Plan]:::task-line --> B[Do]:::activity-line\n  classDef task-line font-weight:bold\n  classDef activity-line font-weight:bold";
  for (const [mode, dark, c] of MODES) {
    const { all, root } = parts(await draw(flow, dark));
    const named = ["task-line", "activity-line"].map((name) => all.filter((e) => (e.attrs.class ?? "").split(" ").includes(name)));
    assert.ok(named.every((of) => of.length), mode);
    const before = named.flat().map((e) => ({ ...e.attrs }));
    L.finish(root, c);
    assert.deepEqual(named.flat().map((e) => e.attrs), before, mode);
  }
});

test("mix lays a share of one colour over another", () => {
  assert.deepEqual([L.mix("#000000", "#ffffff", 0), L.mix("#000000", "#ffffff", 0.5), L.mix("#102030", "#ffffff", 1)], ["#000000", "#808080", "#ffffff"]);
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
  getAttribute: () => null,
  querySelector: (s) => (s === "rect.background" ? ground : null),
  querySelectorAll: (s) => (s === ".edgeLabel > rect" ? labels : s === '[class^="line-plot"] > path' ? lines : []),
});

test("finish: a label loses its outline and is a capsule, two lines of words no oval, one of no height left square", () => {
  const labels = [el({ height: "20", rx: "6", stroke: "#9fa197" }), el({ height: "52.8", rx: "6", stroke: "#9fa197" }), el({ rx: "6", stroke: "#9fa197" })];
  L.finish(drawing(labels, null, []), DARK);
  assert.deepEqual(labels.map((l) => [l.attrs.stroke, l.attrs.rx]), [["none", "10"], ["none", "13.2"], ["none", "6"]]);
});

test("finish: a chart's line has the ground's edge under it, and with no ground is left as it is", () => {
  const line = () => el({ d: "M0,0L1,1", stroke: "#ec4c22", "stroke-width": "2", "data-id": "plot:2" });
  const a = line();
  L.finish(drawing([], el({ fill: "#1d1e1b" }), [a]), DARK);
  assert.deepEqual(a.before_.map((e) => e.attrs), [{ d: "M0,0L1,1", stroke: "#1d1e1b", "stroke-width": "6" }]);
  assert.deepEqual([a.attrs.stroke, a.attrs["stroke-width"], a.attrs["data-id"]], ["#ec4c22", "2.5", "plot:2"]);
  const b = line();
  L.finish(drawing([], null, [b]), DARK);
  assert.deepEqual([b.before_.length, b.attrs["stroke-width"]], [0, "2"]);
});
