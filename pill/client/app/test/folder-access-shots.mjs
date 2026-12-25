// Pictures of folder access for a look (the UI Quality Gate's Layer 3), from the real app on a demo hub: File access
// (the workspace's switch and each machine), a machine's own (offline), a project's Folders, its Machine overrides
// sheet, and the ask an agent's change makes. Dark and Light at 1440x900 with a mouse, 834x1194 and 390x844 by touch;
// and one contact sheet of the six for each. What each measured (sideways overflow, small targets under a finger, raw
// ids, "node" on show) goes to facts.json. Not a test.
// The demo's machines answer no `files.volumes`, so the drives alone are stood in on the page (as in
// files-reveal-shots.mjs), on every surface but `2b-machine-drives-unread`, which shows the refusal they really give.
//   CHROME=… node test/folder-access-shots.mjs <out dir>   (a release pill-hub built)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "/tmp/folder-access-shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWPORTS = [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]];
const MODES = [["dark", "ink"], ["light", "paper"]];
const SEC = (name, page) => `document.querySelector(${J(`${page} section[data-sec-name="${name}"]`)})`;
const facts = {};
const shots = {};

process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "sent_folder_machines,folder_access_policy" });
const app = await openApp({ realistic: true, remoteCommands: true });
try {
  const { home, studio, cobalt } = app.world.remote;
  const machines = rows(app.hub, "node").filter((n) => !n.revoked && !n.sandbox && !n.agent_managed);
  cmd(app.hub, "project.set_sent", { project: cobalt, sent: { folders: [{ path: "~/work/cobalt-app", node: studio }, "~/work/brand-kit", { path: "/srv/releases/2027/winter-campaign/press-kit-and-launch-assets", node: studio }] } });
  cmd(app.hub, "node.set_folder_access", { node: home, mode: "fine_grained" });
  cmd(app.hub, "project.set_folder_access", { project: cobalt, node: studio, mode: "fine_grained" });
  const thread = rows(app.hub, "thread").find((t) => t.project === cobalt && t.state !== "archived")?.id;
  if (thread) cmd(app.hub, "project.set_folder_access", { project: cobalt, mode: "all_folders" }, thread);
  const ask = rows(app.hub, "ask").find((a) => a.state === "open" && a.parts?.[0]?.spec?.of?.command?.name === "project.set_folder_access")?.id;
  facts.machines = machines.map((n) => n.name);
  const settings = (path) => app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places", path: ${J(path)} } })`);
  const drive = (name, path, status = "ready") => ({ id: `vol:${path}`, name, path, kind: path === "/" ? "internal" : "external", status, index: "off" });
  const drives = { [studio]: [drive("Macintosh HD", "/"), drive("Footage", "/Volumes/Footage")] };
  const standIn = () => app.run(`(() => {
    const P = __pill.the(), real = P.read.bind(P), drives = ${J(drives)};
    P.read = async (name, args) => name === "files.volumes" ? { node: args.node, os: "macos", home: "/Users/sam", volumes: drives[args.node] ?? [${J(drive("Disk", "/"))}], volumes_rev: 1 } : real(name, args);
    return true;
  })()`);
  const read = async (id) => {
    await settings([id, "file-access"]);
    await app.until(`!!${SEC("Folder access", ".us-page")}?.querySelector('.fa-seg') && !!${SEC("Drives and folders", ".us-page")}?.querySelector('li')`, 20_000);
  };
  const STEPS = {
    "1-file-access": async () => {
      await standIn();
      // Each machine's drives are told in the list once its page has read them.
      for (const n of machines) if (n.id !== home) await read(n.id);
      await settings(["file-access"]);
      await app.until(`!!${SEC("Folder access", ".us-page")} && !!${SEC("Machines", ".us-page")}`, 20_000);
    },
    "2-machine": async () => {
      await standIn();
      await read(studio);
    },
    "2b-machine-drives-unread": async () => {
      await settings([studio, "file-access"]);
      await app.until(`!!${SEC("Folder access", ".us-page")}?.querySelector('.fa-seg') && !!${SEC("Drives and folders", ".us-page")}?.innerText.includes("Couldn't read")`, 20_000);
    },
    "3-machine-offline": async () => {
      await settings([home, "file-access"]);
      await app.until(`!!${SEC("Folder access", ".us-page")}?.querySelector('.fa-seg')`, 20_000);
    },
    "4-project-folders": async () => {
      await app.run(`(location.hash = ${J(`#/settings/projects/${cobalt}`)}, true)`);
      await app.until(`${SEC("Folders", ".pjp")}?.querySelectorAll('.pjfo-r').length === 3`, 20_000);
      await wait(300);
      await app.run(`(${SEC("Folders", ".pjp")}.scrollIntoView({ block: "center" }), true)`);
    },
    "5-machine-overrides": async () => {
      await STEPS["4-project-folders"]();
      await app.run(`([...${SEC("Folders", ".pjp")}.querySelectorAll('button.us-row')].find((b) => b.textContent.includes("Machine overrides")).click(), true)`);
      // Drawn whole, not on its way in: a picture taken in its fade shows the page with no sheet on it.
      await app.until(`!!document.querySelector('.fa-sh .fa-seg') && [...document.querySelectorAll('.fa-sh, .u-scrim')].every((e) => getComputedStyle(e).opacity === '1')`, 15_000);
    },
    ...(ask ? {
      "6-ask": async () => {
        await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } })`);
        await app.until(`[...document.querySelectorAll('button')].some((b) => b.getClientRects().length && b.textContent.trim() === "Allow all folders")`, 20_000);
      },
    } : {}),
  };
  const measure = `(() => {
    const seen = (e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible';
    const scope = document.querySelector('.fa-sh') ?? document.querySelector('.us-page, .pjp, .akv') ?? document.body;
    const small = [...scope.querySelectorAll('button, [role=switch], a[href], select')].filter(seen).map((e) => ({ h: Math.round(e.getBoundingClientRect().height), t: (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 40) })).filter((t) => t.h < 44);
    const cut = [...scope.querySelectorAll('.fa-seg > button')].filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent);
    return { overflow: document.documentElement.scrollWidth - innerWidth, small: small.slice(0, 6), cut, ids: (scope.innerText.match(/\\b(nod|prj|thr|ask)_[0-9A-Z]{6,}/g) ?? []).slice(0, 3), node: /\\bnodes?\\b/i.test(scope.innerText) };
  })()`;
  for (const [mode, theme] of MODES) {
    for (const [at, width, height, finger] of VIEWPORTS) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      for (const [name, step] of Object.entries(STEPS)) {
        // A page of its own each time: an address that differs by its hash alone keeps the page, and the drives stood in.
        await app.send("Page.navigate", { url: "about:blank" });
        await app.until("location.href === 'about:blank'", 10_000);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${theme === "paper" ? "?mode=paper" : ""}#/inbox` });
        await app.until("typeof __pill !== 'undefined' && __pill.the().status?.caughtUp === true", 60_000);
        await step();
        await wait(900);
        const file = join(out, `${name}-${at}-${mode}.png`);
        await app.shot(file);
        (shots[name] ??= []).push({ file, at, mode, width, height });
        facts[`${name}-${at}-${mode}`] = await app.run(measure);
      }
    }
  }
  // One sheet of the six for each surface: Dark over Light, desktop, tablet and phone side by side at one height.
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  for (const [name, all] of Object.entries(shots)) {
    const cell = (s) => `<figure><img src="data:image/png;base64,${readFileSync(s.file).toString("base64")}" height="780"><figcaption>${s.at} ${s.width}×${s.height} · ${s.mode}</figcaption></figure>`;
    const line = (mode) => `<div>${all.filter((s) => s.mode === mode).map(cell).join("")}</div>`;
    const html = `<body style="margin:0;padding:24px;background:#777;font:16px system-ui;color:#fff"><style>div{display:flex;gap:24px;margin-bottom:24px}figure{margin:0}img{display:block}figcaption{padding-top:6px}</style>${line("dark")}${line("light")}</body>`;
    await app.send("Emulation.setDeviceMetricsOverride", { width: 2260, height: 1680, deviceScaleFactor: 1, mobile: false });
    await app.send("Page.navigate", { url: "about:blank" });
    await wait(300);
    await app.run(`(document.open(), document.write(${J(html)}), document.close(), true)`);
    await app.until("[...document.images].length === 6 && [...document.images].every((i) => i.complete && i.naturalWidth)", 20_000);
    await app.shot(join(out, `sheet-${name}.png`));
  }
} finally {
  writeFileSync(join(out, "facts.json"), JSON.stringify(facts, null, 2));
  console.log(JSON.stringify(facts, null, 2));
  await app.close();
}
