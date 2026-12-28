#!/usr/bin/env node
// A wiki doc's diagrams, drawn by the real app (UI Quality Gate, layer 3): a flowchart, a sequence, a state, a class, an
// entity relationship and a bar and line chart at Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone
// (390x844, finger), in Dark (ink) and Light (paper): each diagram in view, the doc whole, and one opened larger.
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
};
const NAMES = Object.keys(DIAGRAMS);
const BODY = `How the pieces fit together.\n\n${NAMES.map((n) => `## ${n[0].toUpperCase()}${n.slice(1)}\n\n\`\`\`mermaid\n${DIAGRAMS[n]}\n\`\`\``).join("\n\n")}\n`;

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
const manifest = { shots: [], states: {} };
try {
  const [project] = app.world.projects;
  const w = JSON.parse(execFileSync(HUB, ["cmd", "wiki.write", J({ project, slug: "how-it-fits", title: "How it fits together", summary: "Diagrams of the system", body: BODY, expected_version: 0, change_summary: "New page" }), "--data", app.hub]).toString());
  if (!w.ok) throw new Error(J(w));
  const states = `[...document.querySelectorAll('.wk .wk-body .wk-mmd')].map((f) => f.dataset.state)`;
  const size = (f, height = f.height) => app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height, deviceScaleFactor: 2, mobile: f.finger });
  const shot = async (file, f) => {
    await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
    await sleep(250);
    await app.shot(join(OUT, file));
    manifest.shots.push({ file, viewport: `${f.width}x${f.height}`, pointer: await app.run(`matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine'`) });
    console.log(`shot: ${file}`);
  };
  for (const f of FRAMES) {
    if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode, theme] of MODES) {
      await size(f);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "wiki", slug: "how-it-fits" } })`);
      await app.until(`(${states}).length === ${NAMES.length} && !(${states}).includes('wait')`, 60_000);
      const drawn = await app.run(states);
      manifest.states[`${f.name}-${theme}`] = drawn;
      if (!drawn.every((s) => s === "ok")) throw new Error(`${f.name} ${theme}: ${J(drawn)}`);
      if (ONLY !== "whole") {
        for (const [i, n] of NAMES.entries()) {
          await app.run(`(document.querySelectorAll('.wk .wk-body .wk-mmd')[${i}].scrollIntoView({ block: 'center' }), true)`);
          await shot(`${f.name}-${theme}-${i + 1}-${n}.png`, f);
        }
        await app.run(`(document.querySelector('.wk .wk-body .wk-mmd .wk-zoom').click(), true)`);
        await sleep(900);
        await shot(`${f.name}-${theme}-7-larger.png`, f);
        await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await sleep(400);
      }
      // The doc whole: the window made as tall as what its pane scrolls.
      const tall = await app.run(`(() => { const p = document.querySelector('.wk .wk-pane'); p.scrollTop = 0; return Math.ceil(innerHeight + p.scrollHeight - p.clientHeight); })()`);
      await size(f, Math.min(tall, 7000));
      await sleep(400);
      await shot(`${f.name}-${theme}-whole.png`, f);
    }
  }
  writeFileSync(join(OUT, "manifest.json"), `${JSON.stringify(manifest, null, 1)}\n`);
} finally {
  await app.close();
}
