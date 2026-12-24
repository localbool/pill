// Pictures, and the live check, of itm_01MAHPACYT0BJP16JV9WX4RZQV: the hub's own machine named by its container
// (`box-node-…`) reads "Pill hub" in a contact's Changes and in a channel's "Runs on". A real hub with a real node of
// its own (pill-node), named by the hub as a container names it, at a computer's 1440x900 with a mouse, a tablet's
// 834x1194 and a phone's 390x844 with a finger, in Ink (dark) and Paper (light).
//
//   contact-changes   A contact on the hub: Where it runs and the newest of Changes both read "Pill hub", over two entries
//                     kept from before (the raw hostname, as an older hub wrote it, still in the record) and a move to a
//                     machine a person named, made with the page open. (A move to the hub's own Isolated VM needs KVM:
//                     hub-label-changes-channels.test.mjs and pill-record's tests/assistant.rs hold its words.)
//
// Checked and not pictured: a channel on the hub (no Runs on) and set to the hub's own place, the contact set to it while it is called "This
// machine", and another machine's old hostname left as written once that machine is renamed.
//
// Each page is read for what it must say; anything found is in notes.json and the script exits 1.
//
//   CHROME=… PILL_NODE_BIN=…/pill-node node test/hub-label-changes-channels-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const J = JSON.stringify;
const RAW = "box-node-04518fd945048e5b";
const NODE_BIN = process.env.PILL_NODE_BIN;
if (!NODE_BIN) throw new Error("PILL_NODE_BIN is not set: the pill-node the hub runs on its own machine");
// Read by demo/run.mjs as openApp starts it: the hub's own node, named as its container's hostname names it.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_LOCAL_NODE: resolve(NODE_BIN), PILL_HUB_LOCAL_NODE_NAME: RAW });
const { openApp } = await import("./browser.mjs");
const { channelPlacedBefore } = await import("./channel-placed-before.mjs");
const { cmd, rows } = await import("./deliverables-seed.mjs");

const out = resolve(process.argv[2] ?? "hub-label-changes-channels-shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  { name: "dark", mode: "ink" },
  { name: "light", mode: "paper" },
];
const notes = [];
const screens = [];

async function until(what, ms, read) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) {
    const got = read();
    if (got) return got;
  }
  throw new Error(`${what}: not in ${ms} ms`);
}

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
    }
    const hub = app.hub;
    const local = await until("the hub's own node", 60_000, () => {
      const id = rows(hub, "workspace")[0]?.local_node;
      return id && rows(hub, "node").find((n) => n.id === id && !n.revoked);
    });
    if (local.name !== RAW) throw new Error(`the hub's own node is ${J(local.name)}, not ${RAW}`);
    const place = await until("the hub's own place", 20_000, () => rows(hub, "place").find((p) => p.node === local.id));
    cmd(hub, "place.update", { place: place.id, name: RAW });
    const studio = rows(hub, "node").find((n) => n.id !== local.id && !n.revoked && /studio/i.test(n.name));
    const jordan = rows(hub, "contact").find((c) => c.name === "Jordan Lee")?.id;
    if (!studio || !jordan) throw new Error(`the demo has no ${studio ? "Jordan Lee" : "Studio server"}`);
    const move = (runs_at) => cmd(hub, "assistant.contact.update", { contact: jordan, runs_at });
    const kept = () => rows(hub, "audit_entry").filter((e) => e.subject?.id === jordan).map((e) => e.summary);

    // Two entries as an older hub kept them, by the hostname the hub's machine still goes by: another machine is called
    // that while they are written, then has its own name back.
    cmd(hub, "assistant.contact.set_tier", { contact: jordan, access: { tier: "trusted" } }); // who may run on a machine directly
    await until("Studio server's Isolated VM", 20_000, () => rows(hub, "node").find((n) => n.id === studio.id)?.microvm?.available);
    cmd(hub, "node.rename", { node: studio.id, name: RAW });
    move(`node:${studio.id}`);
    move(`vm:${studio.id}`);
    cmd(hub, "node.rename", { node: studio.id, name: studio.name });
    const before = [`Jordan Lee: now runs on ${RAW}`, `Jordan Lee: now runs on ${RAW}, Isolated VM`];
    for (const text of before) if (!kept().includes(text)) throw new Error(`the record keeps no ${J(text)}: ${J(kept())}`);

    const said = () => app.run(`[...document.querySelectorAll('.aaud .aw')].map((e) => e.textContent.trim())`);
    const openContact = async () => {
      await app.run(`(__pill.go({ project: null, screen: { kind: 'assistant', tab: 'approved', sel: ${J(jordan)} } }), true)`);
      await app.until(`!!document.querySelector('.asx .aaud .aw')`, 20_000);
    };
    const shot = async (scene, mode, bad, seen) => {
      const file = `${scene}-${d.name}-${mode.name}.png`;
      await app.run(`(() => { document.documentElement.dataset.mode = ${J(mode.mode)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(mode.mode)})); return true; })()`);
      await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => r(true))))`);
      await wait(400);
      if (await app.run(`document.documentElement.scrollWidth > innerWidth + 1`)) bad.push("the page scrolls sideways");
      await app.shot(join(out, file));
      screens.push({ file, ...seen, bad });
      if (bad.length) notes.push(`${file}: ${bad.join("; ")}`);
      console.log(`SHOT ${file} ${J(seen)}${bad.length ? ` BAD ${J(bad)}` : ""}`);
    };

    // Changes: the kept ones as the page opens, then each move as it is made, with the page open.
    await openContact();
    const opened = await said();
    const wantOld = ["Jordan Lee: now runs on Pill hub, Isolated VM", "Jordan Lee: now runs on Pill hub"];
    if (J(opened.slice(0, 2)) !== J(wantOld)) notes.push(`${d.name}: kept changes read ${J(opened)}`);
    const moves = [
      [`node:${studio.id}`, `Jordan Lee: now runs on ${studio.name}`],
      [`node:${local.id}`, "Jordan Lee: now runs on Pill hub"],
    ];
    for (const [to, words] of moves) {
      const had = (await said()).length;
      move(to);
      if (!kept().includes(words)) notes.push(`${d.name}: the hub kept no ${J(words)}: ${J(kept())}`);
      await app.until(`document.querySelectorAll('.aaud .aw').length > ${had}`, 15_000);
      const first = (await said())[0];
      if (first !== words) notes.push(`${d.name}: moved to ${to}, Changes read ${J(first)}`);
    }
    const runs = () => app.run(`document.querySelector('.asx .ads[data-sec=place] select')?.selectedOptions[0]?.textContent.trim() ?? null`);
    // The lines of "…, Isolated VM" as drawn: "VM" is never left alone on the last.
    const LINES = `(() => {
      const e = [...document.querySelectorAll('.aaud .aw')].find((x) => /Isolated VM$/.test(x.textContent.trim()));
      const t = e.firstChild, lines = [];
      let top = null;
      for (const m of t.data.matchAll(/\\S+/g)) {
        const g = document.createRange(); g.setStart(t, m.index); g.setEnd(t, m.index + m[0].length);
        const y = Math.round(g.getBoundingClientRect().top);
        if (top === null || Math.abs(y - top) > 4) lines.push(m[0]); else lines[lines.length - 1] += ' ' + m[0];
        top = y;
      }
      return lines;
    })()`;
    for (const mode of MODES) {
      await app.run(`(document.querySelector('.asx .ads[data-sec=place]').scrollIntoView({ block: 'start' }), true)`);
      const changes = await said();
      const got = { runs: await runs(), changes, vm: await app.run(LINES) };
      const bad = [];
      if (changes.some((t) => /box-node/.test(t))) bad.push("a container's hostname in Changes");
      if (got.runs !== "Pill hub" || changes[0] !== "Jordan Lee: now runs on Pill hub") bad.push(`Where it runs reads ${J(got.runs)}, Changes ${J(changes[0])}`);
      if (!got.vm.at(-1).endsWith("Isolated VM")) bad.push(`Isolated VM is split: ${J(got.vm)}`);
      const seen = await app.run(`(() => { const at = (e) => { const b = e.getBoundingClientRect(); const x = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!x && (e.contains(x) || x.contains(e)); };
        return [at(document.querySelector('.asx .ads[data-sec=place] select')), at(document.querySelector('.aaud .aw'))]; })()`);
      if (seen.includes(false)) bad.push(`not both in the picture (Where it runs, the newest change): ${J(seen)}`);
      await shot("contact-changes", mode, bad, got);
    }

    // The contact set to the hub's own place, called what the hub calls it: both say its machine.
    cmd(hub, "place.update", { place: place.id, name: "This machine" });
    move(`node:${studio.id}`);
    move(`place:${place.id}`);
    await app.until(`document.querySelector('.asx .ads[data-sec=place] select')?.selectedOptions[0]?.textContent.trim() === 'Pill hub'`, 15_000).catch(() => {});
    if ((await runs()) !== "Pill hub" || (await said())[0] !== "Jordan Lee: now runs on Pill hub") notes.push(`${d.name}: set to This machine, Where it runs reads ${J(await runs())}, Changes ${J((await said())[0])}`);
    // Another machine's container hostname stays as it was written once that machine is renamed: never the hub's.
    const OTHER = "box-node-9c41d7e2ab30";
    cmd(hub, "node.rename", { node: studio.id, name: OTHER });
    move(`node:${studio.id}`);
    cmd(hub, "node.rename", { node: studio.id, name: studio.name });
    const other = `Jordan Lee: now runs on ${OTHER}`;
    await app.until(`document.querySelector('.asx .ads[data-sec=place] select')?.selectedOptions[0]?.textContent.trim() === ${J(studio.name)}`, 15_000).catch(() => {});
    if ((await said())[0] !== other) notes.push(`${d.name}: another machine renamed, its change reads ${J((await said())[0])}`);
    cmd(hub, "place.update", { place: place.id, name: RAW });

    // A channel's page: on the hub there is no Runs on; set to the hub's own place, that and "The hub" alone
    // (channel-runs-on-shots.mjs holds the rest of it).
    const picker = `document.querySelector('.asx select[aria-label$=" runs on"]')`;
    const read = () => app.run(`(() => { const s = ${picker}; return s && { chosen: s.selectedOptions[0]?.textContent.trim() ?? null, options: [...s.options].map((o) => o.textContent.trim()) }; })()`);
    const hubs = J({ chosen: "Pill hub", options: ["The hub", "Pill hub"] });
    await app.run(`(__pill.go({ project: null, screen: { kind: 'assistant', tab: 'lines', sel: 'line:iMessage' } }), true)`);
    await app.until(`!!document.querySelector('.asx [aria-label="Message your assistant on iMessage"]')`, 20_000);
    if (await read()) notes.push(`${d.name}: a channel on the hub offers ${J(await read())}`);
    channelPlacedBefore(hub, "iMessage", place.id);
    await app.until(`!!${picker}`, 15_000);
    if (J(await read()) !== hubs) notes.push(`${d.name}: set to the hub's own place, Runs on reads ${J(await read())}`);
    // The same place still called what the hub calls it: its machine's name, so "Pill hub" too.
    cmd(hub, "place.update", { place: place.id, name: "This machine" });
    await until("the place's name", 5_000, () => rows(hub, "place").find((p) => p.id === place.id)?.name === "This machine");
    await wait(1_000);
    if (J(await read()) !== hubs) notes.push(`${d.name}: This machine reads ${J(await read())}`);
  } catch (e) {
    notes.push(`${d.name}: ${String(e?.stack ?? e).slice(0, 1200)}`);
    await app.shot(join(out, `error-${d.name}.png`)).catch(() => {});
  } finally {
    await app.close();
  }
}
if (screens.length !== DEVICES.length * MODES.length) notes.push(`${screens.length} pictures, not ${DEVICES.length * MODES.length}`);
writeFileSync(join(out, "notes.json"), J({ notes, screens }, null, 2));
console.log(notes.length ? `NOTES ${J(notes, null, 2)}` : `${screens.length} pictures in ${out}, nothing found`);
process.exit(notes.length ? 1 : 0);
