#!/usr/bin/env node
// Three wiki docs' diagrams, drawn by the real app (UI Quality Gate, layer 3): a flowchart, a sequence, a state, a
// class, an entity relationship and a bar and line chart in one; a pie, a mind map, a gantt, a journey, a timeline and a
// kanban in the next; a radar, a tree, a packet, a Venn, an event model, a Cynefin and a treemap in the last. At
// Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and Light (paper):
// each diagram in view and opened larger, and each doc whole. The manifest says which diagrams scroll sideways.
//
//   CHROME=/path/to/chrome node test/mermaid-shots.mjs --out /tmp/mermaid-shots [--dist <another build's dist>] [--only whole]
//
// `--dist`: the same pictures from another build, to set side by side with this one's.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/mermaid-shots");
const DIST = arg("--dist", "");
const ONLY = arg("--only", "");
mkdirSync(OUT, { recursive: true });
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DIAGRAMS = {
  flowchart: `flowchart TD
  accTitle: How a release goes out
  A[Merge to main] --> B{Checks green?}
  B -- yes --> C[Build and sign]
  B -- no --> D[Fix and push]
  D --> A
  subgraph Release
    C --> E[(Artifacts)]
    E --> F((Ship))
  end
  F -. watch .-> G[Health check]`,
  sequence: `sequenceDiagram
  accTitle: Sending a message
  participant App
  participant Hub
  participant Agent
  App->>+Hub: Send message
  Hub->>Hub: Save it first
  Hub-->>App: Saved
  Hub->>+Agent: Start turn
  loop Until done
    Agent->>Hub: Progress
  end
  Agent-->>-Hub: Reply
  Hub-->>-App: Show reply
  Note over Hub,Agent: One turn at a time`,
  state: `stateDiagram-v2
  accTitle: A task's life
  [*] --> Ready
  Ready --> Running : claim
  Running --> Review : hand over
  Review --> Running : changes asked
  Review --> Done : approve
  Done --> [*]`,
  class: `classDiagram
  accTitle: Deliverables
  class Deliverable {
    <<interface>>
    +String title
    +revise(change) Revision
  }
  class Revision {
    +int number
    +Date at
  }
  class Document
  class Sheet
  Deliverable <|-- Document
  Deliverable <|-- Sheet
  Deliverable "1" *-- "many" Revision : keeps`,
  er: `erDiagram
  accTitle: Projects and their work
  PROJECT ||--o{ OUTCOME : has
  OUTCOME ||--|{ TASK : contains
  PROJECT {
    string name
    date created
  }
  TASK {
    int number
    string title
    string state
    date due
  }`,
  xychart: `xychart-beta
  accTitle: Tasks closed a day
  title "Tasks closed a day"
  x-axis [Mon, Tue, Wed, Thu, Fri]
  y-axis "Tasks" 0 --> 30
  bar [8, 14, 21, 17, 26]
  line [6, 11, 16, 19, 23]`,
  pie: `pie showData
  accTitle: Where the week went
  title Where the week went
  "Reviews" : 26
  "Building" : 22
  "Tests" : 16
  "Design" : 12
  "Docs" : 9
  "Releases" : 7
  "Support" : 5
  "Planning" : 3`,
  mindmap: `mindmap
  root((Release))
    Build
      Compile
      Sign
    Check
      Unit tests
      Screenshots
    Ship
      Notes
      Rollout
    Watch
      Health`,
  gantt: `gantt
  accTitle: The release plan
  title The release plan
  dateFormat YYYY-MM-DD
  axisFormat %d %b
  excludes weekends
  todayMarker off
  section Build
  Upgrade :done, a1, 2026-01-05, 5d
  Fixes :active, a2, after a1, 4d
  section Check
  Review :a3, after a1, 3d
  Visual check :crit, a4, after a2, 2d
  section Ship
  Merge :milestone, m1, after a4, 0d
  Rollout :a5, after a4, 4d`,
  journey: `journey
  accTitle: Reading a doc
  title Reading a doc
  section Find
    Search: 4: Reader
    Open the doc: 5: Reader
  section Read
    Follow a diagram: 3: Reader, Writer
    Open it larger: 5: Reader
  section Reply
    Leave a note: 4: Reader, Writer`,
  timeline: `timeline
  accTitle: How the app grew
  title How the app grew
  section First
    January : Threads : Inbox
    February : Wiki
  section Then
    March : Board : Roles
    April : Phone app
  section Now
    May : Diagrams`,
  kanban: `kanban
  accTitle: The week's board
  ready[Ready]
    t1[Write the notes]@{ assigned: 'Sam', priority: 'Very High' }
    t2[Check the build]@{ priority: 'High' }
  doing[In progress]
    t3[Draw the diagrams]@{ ticket: 'T-12', priority: 'Low' }
  review[Review]
    t4[Read the change]@{ priority: 'Very Low' }
  done[Done]
    t5[Merge the fix]`,
  radar: `radar-beta
  accTitle: Review scores
  title Review scores
  axis speed["Speed"], safety["Safety"], craft["Craft"], clarity["Clarity"], cost["Cost"]
  curve a["This week"]{85, 90, 60, 70, 60}
  curve b["Last week"]{60, 70, 90, 85, 75}
  curve c["Goal"]{95, 80, 70, 90, 85}
  max 100
  min 0`,
  treeview: `treeView-beta
  accTitle: Where things are
  "app"
    "src"
      "wiki.ts" ## draws a page
      "look.ts" :::highlight ## its colours
    "test" icon(folder)
      "look.test.ts" icon(file)
    "README.md"`,
  packet: `packet
  accTitle: A message on the wire
  title A message on the wire
  0-15: "Source port"
  16-31: "Destination port"
  32-63: "Sequence number"
  64-67: "Offset"
  68-79: "Flags"
  80-95: "Window"
  96-127: "Data"`,
  venn: `venn-beta
  title Who does what
  set A["Design"]
  set B["Build"]
  set C["Review"]
  union A,B["Craft"]
  union B,C["Tests"]
  union A,C["Taste"]
  union A,B,C["Ship"]`,
  eventmodeling: `eventmodeling
  tf 01 ui CartScreen
  tf 02 cmd AddItem
  tf 03 evt ItemAdded
  tf 04 rmo CartView
  tf 05 pcr PriceCheck
  tf 06 cmd RemoveItem
  tf 07 evt ItemRemoved`,
  cynefin: `cynefin-beta
  accTitle: How to decide
  title How to decide
  complex
    "Market research"
  complicated
    "Compare options"
  chaotic
    "Handle an outage"
  clear
    "Standard pricing"
  confusion
    "New request"
  complex --> complicated : "Pattern found"
  clear --> chaotic : "Complacency"`,
  treemap: `treemap-beta
accTitle: Hours by kind of work
"Work"
    "Build": 30
    "Review": 20
"Rest"
    "Docs": 10
    "Talk": 8`,
};
const DOCS = [
  { slug: "how-it-fits", title: "How it fits together", whole: "whole", names: ["flowchart", "sequence", "state", "class", "er", "xychart"] },
  { slug: "plans-and-shares", title: "Plans and shares", whole: "whole-more", names: ["pie", "mindmap", "gantt", "journey", "timeline", "kanban"] },
  { slug: "scores-and-maps", title: "Scores and maps", whole: "whole-last", names: ["radar", "treeview", "packet", "venn", "eventmodeling", "cynefin", "treemap"] },
];
const NAMES = Object.keys(DIAGRAMS);
const bodyOf = (names) => `How the pieces fit together.\n\n${names.map((n) => `## ${n[0].toUpperCase()}${n.slice(1)}\n\n\`\`\`mermaid\n${DIAGRAMS[n]}\n\`\`\``).join("\n\n")}\n`;

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];

const app = await openApp({ quiet: true, hover: true, ...(DIST ? { dist: resolve(DIST) } : {}) });
const manifest = { shots: [], states: {}, widths: {} };
try {
  const [project] = app.world.projects;
  for (const { slug, title, names } of DOCS) {
    const w = JSON.parse(execFileSync(HUB, ["cmd", "wiki.write", J({ project, slug, title, summary: "Diagrams of the system", body: bodyOf(names), expected_version: 0, change_summary: "New page" }), "--data", app.hub]).toString());
    if (!w.ok) throw new Error(J(w));
  }
  const states = `[...document.querySelectorAll('.wk .wk-body .wk-mmd')].map((f) => f.dataset.state)`;
  const size = (f, height = f.height) => app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height, deviceScaleFactor: 2, mobile: f.finger });
  const shot = async (file, f) => {
    await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
    await sleep(250);
    await app.shot(join(OUT, file));
    manifest.shots.push({ file, viewport: `${f.width}x${f.height}`, pointer: await app.run(`matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine'`) });
    console.log(`shot: ${file}`);
  };
  const escape = async () => {
    for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(400);
  };
  for (const f of FRAMES) {
    if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode, theme] of MODES) {
      const at = `${f.name}-${theme}`;
      await size(f);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      for (const { slug, title, names, whole } of DOCS) {
        await size(f);
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "wiki", slug: ${J(slug)} } })`);
        // The doc's title: in the doc, or on a phone in the bar.
        await app.until(`document.getElementById('wk-dt')?.textContent.trim() === ${J(title)} && (${states}).length === ${names.length} && !(${states}).includes('wait')`, 60_000);
        const drawn = await app.run(states);
        manifest.states[`${at}-${slug}`] = drawn;
        if (!drawn.every((s) => s === "ok")) throw new Error(`${at} ${slug}: ${J(drawn)}`);
        const boxes = await app.run(`Promise.all([...document.querySelectorAll('.wk .wk-body .wk-mmd-x')].map(async (x) => { await x.querySelector('img').decode(); return { drawn: x.scrollWidth, room: x.clientWidth, scrolls: x.scrollWidth > x.clientWidth }; }))`);
        names.forEach((n, i) => ((manifest.widths[n] ??= {})[at] = boxes[i]));
        if (ONLY !== "whole") {
          for (const [i, n] of names.entries()) {
            const file = `${at}-${NAMES.indexOf(n) + 1}-${n}`;
            const box = `document.querySelectorAll('.wk .wk-body .wk-mmd')[${i}]`;
            await app.run(`(${box}.scrollIntoView({ block: 'center' }), true)`);
            await shot(`${file}.png`, f);
            await app.run(`(${box}.querySelector('.wk-zoom').click(), true)`);
            await sleep(900);
            await shot(`${file}-larger.png`, f);
            await escape();
          }
        }
        // The doc whole: the window made as tall as what its pane scrolls.
        const tall = await app.run(`(() => { const p = document.querySelector('.wk .wk-pane'); p.scrollTop = 0; return Math.ceil(innerHeight + p.scrollHeight - p.clientHeight); })()`);
        await size(f, Math.min(tall, 8000));
        await sleep(400);
        await shot(`${at}-${whole}.png`, f);
      }
    }
  }
  writeFileSync(join(OUT, "manifest.json"), `${JSON.stringify(manifest, null, 1)}\n`);
} finally {
  await app.close();
}
