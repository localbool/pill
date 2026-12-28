#!/usr/bin/env node
// Two wiki docs' diagrams, drawn by the real app (UI Quality Gate, layer 3): a flowchart, a sequence, a state, a class,
// an entity relationship and a bar and line chart in one; a pie, a mind map, a gantt and a journey in the other. At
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
};
const DOCS = [
  { slug: "how-it-fits", title: "How it fits together", whole: "whole", names: ["flowchart", "sequence", "state", "class", "er", "xychart"] },
  { slug: "plans-and-shares", title: "Plans and shares", whole: "whole-more", names: ["pie", "mindmap", "gantt", "journey"] },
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
        await size(f, Math.min(tall, 7000));
        await sleep(400);
        await shot(`${at}-${whole}.png`, f);
      }
    }
  }
  writeFileSync(join(OUT, "manifest.json"), `${JSON.stringify(manifest, null, 1)}\n`);
} finally {
  await app.close();
}
