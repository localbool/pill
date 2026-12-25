// Pictures for #64000 m3 (UI Quality Gate L2): a thread opened again never says where it last ran ("This Mac") on its
// place chip while where work may run is read (`places.targets`), only where it is set to run ("Any place"). The real
// app on the demo's hub, for each size and mode: a thread left and opened again with the hub live, every word its chip
// draws kept with the frames it stood for, its width and where it starts, and any frame the composer stood without it;
// then opened again with the hub stopped, so the picture is of that very moment (`-1-reading`), the list a press opens
// then (`-2-open-reading`), the same list left open as the hub answers (`-3-open-answered`), and the chip after
// (`-4-answered`); `-close` is the composer or the list alone. The thread is at rest first, so pictures of two builds
// differ in the chip alone. Desktop 1440x900 (a mouse), tablet 834x1194 and phone 390x844 (a finger), Ink (dark) and
// Paper (light). Not a test: exits 1 when a chip said more than one word, moved, or its list changed with the answer.
// Then the same thread set to run at a machine, that machine's name throughout (`-machine-`), and at
// cloud sandboxes tried in order, the first and its count throughout (`-chain-`).
// CHROME=… node test/place-chip-steady-shots.mjs <folder> [--dist=<a build of the app>] [--only=desktop|tablet|phone]

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { addChain, must } from "./failover-world.mjs";

const J = JSON.stringify;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = resolve(process.argv[2] ?? "shots/place-chip-steady");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { timeout: 30_000 }).toString()).result.map((r) => r.row);
const notes = [];
const bad = [];

const CHIP = `document.querySelector('.comp .pkc.plc')`;
const WORD = `(${CHIP}?.textContent.trim() ?? '')`;
const LIST = `document.querySelector('.pkp.plp')`;
// The open list as it is read: its head, its groups, each choice (ticked, unavailable), and whether the focus is in it.
const LISTED = `(() => {
  const p = ${LIST};
  if (!p) return null;
  const w = (e) => e.textContent.trim();
  return { head: w(p.querySelector('.pkh')), groups: [...p.querySelectorAll('.pkgl')].map(w), options: [...p.querySelectorAll('[role=option]')].map((o) => (o.getAttribute('aria-selected') === 'true' ? '✓ ' : '') + w(o)), focus: p.contains(document.activeElement) };
})()`;
// Every word the chip draws, its width and where it starts, and how many frames each stood for, from now until asked.
const WATCH = `(() => {
  const seen = (window.__chip = []);
  window.__chipStop = false;
  const tick = () => {
    const c = ${CHIP}, b = c?.getBoundingClientRect();
    const at = c ? Math.round(b.width) + ' wide at ' + Math.round(b.left) : '';
    const w = c ? ${WORD} : document.querySelector('.comp') ? 'no chip' : '';
    if (w) seen.at(-1)?.[0] === w && seen.at(-1)[2] === at ? seen.at(-1)[1]++ : seen.push([w, 1, at]);
    if (!window.__chipStop) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;

/** The screen, and `box` (an element) alone beside it with 12 round it, twice as large. */
async function shot(app, name, box) {
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, `${name}.png`), Buffer.from(g.data, "base64"));
  const r = await app.run(`(() => { const r = (${box})?.getBoundingClientRect(); return r && { x: r.left, y: r.top, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }; })()`);
  if (!r) return;
  const x = Math.max(0, r.x - 12), y = Math.max(0, r.y - 12);
  const clip = { x, y, width: Math.min(r.vw, r.x + r.w + 12) - x, height: Math.min(r.vh, r.y + r.h + 12) - y, scale: 2 };
  const c = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, clip });
  writeFileSync(join(out, `${name}-close.png`), Buffer.from(c.data, "base64"));
}

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
].filter(([d]) => !arg("only") || d === arg("only"))) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch, quiet: true, dist: arg("dist") ? resolve(arg("dist")) : "" });
  let paused = 0;
  let chain = null;
  try {
    const mac = rows(app.hub, "place").find((p) => p.name === "This Mac");
    const threads = rows(app.hub, "thread").filter((t) => t.place === mac.id && !t.target && !t.assistant && !t.parent && t.state !== "running");
    notes.push(`${device}: ${threads.length} threads that last ran at This Mac and name no target`);
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      const tag = `${device}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      const open = (t) => app.run(`__pill.go({ project: ${J(t.project ?? null)}, screen: { kind: "thread", id: ${J(t.id)} } })`);
      const leave = async () => {
        await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
        await wait(700);
      };
      // The first of them whose chip rests at Any place: nothing set, nothing inherited.
      let thread = null;
      for (const t of threads.slice(0, 12)) {
        await open(t);
        await app.until(`!!${CHIP}`, 8_000).catch(() => null);
        await wait(700);
        if ((await app.run(WORD)) === "Any place") {
          thread = t;
          break;
        }
      }
      if (!thread) throw new Error("no thread whose chip rests at Any place");
      // At rest: the demo's own first turn told, so each picture shows the same thread.
      const busy = () => ["running", "queued", "starting"].includes(rows(app.hub, "thread").find((t) => t.id === thread.id)?.state);
      for (let i = 0; i < 120 && busy(); i++) await wait(1000);
      if (busy()) notes.push(`${tag}: its thread still works`);

      const machine = rows(app.hub, "node").find((n) => n.name === "Studio server");
      for (const [more, rests, target] of [["", "Any place", null], ["-machine", machine.name, `node:${machine.id}`], ["-chain", "Home Sandbox+3 failovers", "sandbox:auto"]]) {
        if (more) {
          if (more === "-chain") chain ??= addChain(app.hub);
          must(app.hub, "thread.set_target", { thread: thread.id, target });
          await app.until(`${WORD} === ${J(rests)}`, 15_000);
        }
        // Left and opened again, the hub live: what a person sees.
        await leave();
        await app.run(`__pill.go({ project: ${J(thread.project ?? null)}, screen: { kind: "thread", id: ${J(thread.id)} } }); ${WATCH}`);
        await wait(1200);
        const seen = await app.run(`(window.__chipStop = true, window.__chip)`);
        notes.push(`${tag}${more}: opened again, live: ${seen.map(([w, n, at]) => `${w} (${n} frames${at ? `, ${at}` : ""})`).join(" -> ")}`);
        // The composer's first frame may come before the rows do, so with no chip yet: noted above, not a fault.
        const drawn = seen[0]?.[0] === "no chip" ? seen.slice(1) : seen;
        if (drawn.length !== 1 || drawn[0][0] !== rests) bad.push(`${tag}${more}: live ${J(seen)}`);

        // Opened again with the hub stopped: the pictures are of the moment before its answer.
        await leave();
        paused = Number(execFileSync("pgrep", ["-f", `${HUB} run`]).toString().trim().split("\n")[0]);
        process.kill(paused, "SIGSTOP");
        await open(thread);
        await app.until(`!!${CHIP}`, 10_000);
        await wait(600);
        const reading = await app.run(`({ word: ${WORD}, name: ${CHIP}.getAttribute('aria-label') })`);
        await shot(app, `${tag}${more}-1-reading`, `document.querySelector('.comp')`);
        await app.run(`(${CHIP}.click(), true)`);
        await app.until(`!!${LIST}?.querySelector('[role=option]')`, 10_000);
        await wait(500);
        const list = await app.run(LISTED);
        await shot(app, `${tag}${more}-2-open-reading`, LIST);
        process.kill(paused, "SIGCONT");
        paused = 0;
        await wait(1500);
        const after = await app.run(LISTED);
        await shot(app, `${tag}${more}-3-open-answered`, LIST);
        if (after) await app.run(`(${CHIP}.click(), true)`);
        await app.until(`!${LIST}`, 5_000);
        await wait(300);
        const answered = await app.run(`({ word: ${WORD}, name: ${CHIP}.getAttribute('aria-label') })`);
        await shot(app, `${tag}${more}-4-answered`, `document.querySelector('.comp')`);
        notes.push(`${tag}${more}: before the answer ${J(reading)}, after it ${J(answered)}`);
        notes.push(`${tag}${more}: its list before the answer ${J(list)}, after it ${J(after)}`);
        if (J(reading) !== J(answered)) bad.push(`${tag}${more}: before the answer ${J(reading)}, after it ${J(answered)}`);
        if (J(list) !== J(after)) bad.push(`${tag}${more}: its list before the answer ${J(list)}, after it ${J(after)}`);
      }
      must(app.hub, "thread.set_target", { thread: thread.id, target: null });
      await wait(700);
    }
  } catch (e) {
    bad.push(`${device}: ${String(e?.message ?? e).slice(0, 400)}`);
  } finally {
    if (paused) process.kill(paused, "SIGCONT");
    chain?.done();
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), [...notes, ...bad.map((b) => `BAD ${b}`)].join("\n") + "\n");
console.log(notes.join("\n"));
if (bad.length) {
  console.error(`\nNot steady:\n${bad.join("\n")}`);
  process.exit(1);
}
