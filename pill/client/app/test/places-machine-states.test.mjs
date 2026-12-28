// Settings' Places says a machine's state as Health does (itm_01MAVBQ3DT682QXE1FM56ZBYZF): one that restarts into its
// update is "Updating" and one not back yet just after the hub started is "Reconnecting", both calm; only a machine
// that is offline is a fault. Every state here is the real hub's, made as health-machine-rows.test.mjs makes it:
//
//  - Updating: a paired laptop that joined and said its storage, that the hub's rollout book (`fleet.json`) has
//    mid-swap, and that is away;
//  - Reconnecting, then Offline: the demo's Home server, away as the hub starts again and once its moments are over;
//  - Paused: the Studio server, up while the hub is paused, which its State says once.
//
// Read on the machines' list, a machine's own page (its Storage, Computer use and File access say the same word as its
// State, whose value ends on the line all of that group's do), its place's page (where the fault's red is), Remote commands,
// Computer use and File access.
//
// And the phone's More: a machine's long name in Health's row is cut with an ellipsis, never the "offline" after it, and
// nothing in the sheet reaches past its edge, at 320 and 390.
//
// PLACES_SHOTS=<dir> also takes every surface (Desktop 1440x900 mouse, Tablet 834x1194 and Phone 390x844 finger) in Dark
// (ink) and Light (paper); without it, one theme each on the desktop and the phone.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cmd, openApp, rows } from "./browser.mjs";

const J = JSON.stringify;
const SHOTS = process.env.PLACES_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const LAPTOP = "Rowan's laptop";
const HOME = "Home server";
const LONG_NAME = "Rowan's upstairs workshop build and media server";

const DARK = ["ink", "dark"];
const LIGHT = ["paper", "light"];
const SURFACES = [
  { name: "desktop", width: 1440, height: 900, coarse: false, themes: SHOTS ? [DARK, LIGHT] : [DARK] },
  { name: "tablet", width: 834, height: 1194, coarse: true, themes: SHOTS ? [DARK, LIGHT] : [] },
  { name: "phone", width: 390, height: 844, coarse: true, themes: SHOTS ? [DARK, LIGHT] : [LIGHT] },
].filter((s) => s.themes.length);

async function pointer(app, coarse) {
  const [hover, kind] = coarse ? ["none", "coarse"] : ["hover", "fine"];
  if (coarse) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: hover }, { name: "pointer", value: kind }, { name: "any-hover", value: hover }, { name: "any-pointer", value: kind }] });
}

async function load(app, mode) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.sft .hm, .u-dock-b[data-tab=more]')`, 30_000);
}

async function openPlaces(app, ...path) {
  await app.run(`(__pill.go({ project: null, screen: { kind: "settings-page", area: "places", path: ${J(path)} } }), true)`);
}

/** Reads `expr` until `ok` of it, or throws with the last read. */
async function read(app, what, expr, ok, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await app.run(expr).catch(() => null);
    if (got && ok(got)) return got;
    if (Date.now() > end) throw new Error(`not in time: ${what}: ${J(got)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The laptop on the hub's own line, as a machine joins it: what it is and holds is told, then it is gone. */
async function joinOnce(hub, { node, key }) {
  const ws = new WebSocket(`ws://${readFileSync(join(hub, "nodes.addr"), "utf8").trim()}/`);
  const send = (frame) => ws.send(J(frame));
  await new Promise((ok, no) => {
    const late = setTimeout(() => no(new Error("the laptop had no welcome")), 20_000);
    ws.addEventListener("close", (e) => no(new Error(`the laptop's line closed: ${e.code} ${e.reason}`)));
    ws.addEventListener("open", () =>
      send({ frame: "hello", wire: 1, protocol_version: 1, features: ["node_storage_gc"], node, key, engine: "stand-in", version: "0.1.0", binary_version: "0.1.0", os: "Ubuntu 24.04", carries: { harnesses: [{ name: "claude-code", installed: true, version: "1" }] } }),
    );
    ws.addEventListener("message", ({ data }) => JSON.parse(String(data)).frame === "welcome" && (clearTimeout(late), ok()));
  });
  const GB = 1024 ** 3;
  send({
    frame: "storage", measured_at: Date.now() - 4 * 60_000, automatic_enabled: true, reclaimable_bytes: 3 * GB, disk_free_bytes: 212 * GB, disk_total_bytes: 926 * GB, total_bytes: 24 * GB,
    threads_bytes: 2 * GB, thread_dirs: 148, worktrees_bytes: 16 * GB, worktrees: 23, engine_bytes: 2 * GB, database_bytes: 0, other_bytes: 0,
    harnesses: [{ harness: "claude-code", bytes: 4 * GB, sessions: 412, cap_bytes: 5 * GB, over_cap_bytes: 0, pinned_bytes: 3 * GB, reclaimable_bytes: GB }],
    last_sweep: { at: Date.now() - 2 * 3_600_000, dry_run: false, bytes_freed: GB, journals: 40, sessions: 12, thread_dirs: 6, worktrees: 3, packs: 0, docs_pruned: 9, errors: 0 }, last_error: null,
  });
  for (const end = Date.now() + 20_000; !rows(hub, "node").find((n) => n.id === node)?.storage?.measured_at; await new Promise((r) => setTimeout(r, 100))) if (Date.now() > end) throw new Error("the laptop's storage never reached its row");
  ws.close();
}

async function shot(app, name) {
  if (!SHOTS) return;
  await app.run(`document.fonts.ready.then(() => Promise.race([Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 1500))])).then(() => true)`);
  const { data } = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
}

/** The machines' list, by name: the state each row says (its own cell; on the phone, the row's end) and all its words. */
const LIST = `Object.fromEntries([...document.querySelectorAll('.us-page .nds li.ndr')].map((li) => [
  li.querySelector('.pnm .one')?.textContent.trim(),
  { state: li.querySelector('.pst-w')?.textContent.trim(), words: li.innerText.replace(/\\s+/g, ' ').trim() },
]))`;
/** The State row of the page on show (a machine's, or a place's) and whether it is drawn as a fault. */
const STATE = `(() => {
  const li = [...document.querySelectorAll('.us-page .us-rows > li')].find((x) => x.querySelector('.us-row-n')?.textContent.trim() === 'State');
  const v = li?.querySelector('.us-row-v');
  return v ? { title: document.querySelector('.us-page #us-t')?.textContent ?? '', state: v.textContent.trim(), fault: v.classList.contains('fault'), line: li.querySelector('.us-row-s')?.textContent.trim() ?? '' } : null;
})()`;
/** The rows of the page on show, by name: each value, its end edge, and Storage's chips. */
const PAGE = `(() => {
  const rows = Object.fromEntries([...document.querySelectorAll('.us-page .us-rows > li')].map((li) => [li.querySelector('.us-row-n')?.textContent.trim(), li.querySelector('.us-row-v')]).filter(([, v]) => v));
  return {
    title: document.querySelector('.us-page #us-t')?.textContent.trim() ?? '',
    values: Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.textContent.trim()])),
    ends: Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, Math.round(v.getBoundingClientRect().right)])),
    chips: [...document.querySelectorAll('.us-page [data-storage] .u-chip')].map((c) => c.textContent.trim()),
    words: document.querySelector('.us-page')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
  };
})()`;
/** A section of the page on show brought to the top of what scrolls. */
const toSection = (name) => `(document.querySelector('.us-page section[data-sec-name=${J(name)}]').scrollIntoView({ block: 'start' }), true)`;
/** Remote commands' list, by machine: its Connection. */
const CONNECTIONS = `Object.fromEntries([...document.querySelectorAll('.us-page .prl > li')].map((li) => [li.querySelector('.prl-n')?.textContent.trim(), li.querySelector('[data-f=connection] .prl-v')?.textContent.trim()]))`;

for (const s of SURFACES) {
  test(`Places at ${s.name} ${s.width}x${s.height}: updating and reconnecting are said calmly, only offline is a fault`, async (t) => {
    process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "disk_retention_ui" });
    const app = await openApp({ width: s.width, height: s.height, restartable: true, signal: t.signal });
    try {
      await pointer(app, s.coarse);
      const paired = JSON.parse(execFileSync(HUB, ["pair", LAPTOP, "--data", app.hub], { encoding: "utf8" }));
      const laptop = paired.node;
      assert.ok(laptop && paired.key, "the laptop is paired");
      await joinOnce(app.hub, paired);
      const placeOf = (node) => rows(app.hub, "place").find((p) => p.node === node)?.id;
      const home = rows(app.hub, "node").find((n) => n.name === HOME)?.id;
      assert.ok(home && placeOf(home) && placeOf(laptop), "each machine has its place");

      for (const [mode, theme] of s.themes) {
        await load(app, mode);
        await openPlaces(app);
        await read(app, "the machines", LIST, (g) => g[HOME] && g[LAPTOP]);

        // The laptop restarts into its update as the hub itself starts again.
        const now = Date.now();
        writeFileSync(join(app.hub, "fleet.json"), J({ target: "9.9.9", started_at: now, nodes: { [laptop]: { name: LAPTOP, state: "swapping", wave: 0, at: now } } }));
        await app.restartHub();
        const start = await read(app, "the list just after the hub's start", LIST, (g) => g[LAPTOP]?.state === "Updating" && g[HOME]?.state === "Reconnecting" && g["Studio server"]?.state === "Running", 14_000);
        for (const name of [LAPTOP, HOME]) assert.doesNotMatch(start[name].words, /offline/i, `never offline too: ${J(start)}`);
        // Its state is said once: beside it, only when it was last seen.
        for (const name of [LAPTOP, HOME]) assert.equal(start[name].words.match(/Updating|Reconnecting/g).length, 1, J(start));
        await shot(app, `${s.name}-${theme}-list-updating-reconnecting`);
        await openPlaces(app, placeOf(home));
        const back = await read(app, "the Home server's place, reconnecting", STATE, (g) => g.title === HOME && /^(Reconnecting|Offline)/.test(g.state));
        // The hub's 15 s may end between the two reads on a busy machine: then it is offline, and a fault.
        assert.equal(back.fault, back.state !== "Reconnecting", J(back));

        // The laptop still updates: its place's page and its own are calm, and Remote commands says the same.
        await openPlaces(app, placeOf(laptop));
        const place = await read(app, "the laptop's place", STATE, (g) => g.title === LAPTOP);
        assert.deepEqual([place.state, place.fault], ["Updating", false], J(place));
        await shot(app, `${s.name}-${theme}-place-updating`);
        await openPlaces(app, laptop);
        const page = await read(app, "the laptop's page", STATE, (g) => g.title === LAPTOP);
        assert.deepEqual([page.state, page.fault], ["Updating", false], J(page));
        assert.match(page.line, /^$|^Seen /, `its state is not said again under it: ${J(page)}`);
        await shot(app, `${s.name}-${theme}-machine-updating`);
        // Nothing else on its page says otherwise, and its State, with no button after it, ends where Threads does.
        const all = await read(app, "the laptop's page, whole", PAGE, (g) => g.title === LAPTOP && g.values["Computer use"] && g.chips.length);
        assert.deepEqual([all.values["Computer use"], all.values["File access"], all.chips], ["Updating", "Updating", ["Machine updating"]], J(all));
        assert.doesNotMatch(all.words, /offline/i, J(all));
        assert.equal(all.ends.State, all.ends.Threads, `State ends where the value under it does: ${J(all.ends)}`);
        // Its values read down one line, whether a chevron follows or none does (settings-row-ends.test.mjs has every page).
        for (const name of ["Name", "Threads", "System", "Isolated VMs"]) assert.equal(all.ends[name], all.ends.State, `${name} ends on the line State does: ${J(all.ends)}`);
        await app.run(toSection("Storage"));
        await shot(app, `${s.name}-${theme}-machine-updating-storage`);
        await app.run(toSection("Screen and files"));
        await shot(app, `${s.name}-${theme}-machine-updating-screen-and-files`);
        // Under "Drives and folders", the word names the machine, or it reads as those being read.
        for (const [part, word] of [["computer-use", /State Updating/], ["file-access", /drives and folders machine updating/i]]) {
          await openPlaces(app, laptop, part);
          const its = await read(app, `the laptop's ${part}`, PAGE, (g) => word.test(g.words));
          assert.doesNotMatch(its.words, /offline/i, J(its));
          await shot(app, `${s.name}-${theme}-${part}-updating`);
          await openPlaces(app, part);
          const list = await read(app, `the ${part} list`, PAGE, (g) => g.values[LAPTOP]);
          assert.match(list.values[LAPTOP], /^Updating/, J(list.values));
        }

        // The Home server's moments over, it is offline: a fault on its place's page, and the laptop's row as it was.
        await openPlaces(app);
        const over = await read(app, "the Home server offline", LIST, (g) => g[HOME]?.state === "Offline", 25_000);
        assert.equal(over[LAPTOP].state, "Updating", J(over));
        await shot(app, `${s.name}-${theme}-list-updating-offline`);
        await openPlaces(app, "remote-commands");
        const remote = await read(app, "Remote commands", CONNECTIONS, (g) => g[HOME] && g[LAPTOP]);
        assert.deepEqual([remote[HOME], remote[LAPTOP], remote["Studio server"]], ["Offline", "Updating", "Online"], J(remote));
        await openPlaces(app, placeOf(home));
        const gone = await read(app, "the Home server's place, offline", STATE, (g) => g.title === HOME);
        assert.match(gone.state, /^Offline( since \d\d:\d\d)?$/, J(gone));
        assert.equal(gone.fault, true, J(gone));
        await shot(app, `${s.name}-${theme}-place-offline`);
      }

      // The hub paused: a machine up waits for it, said once, its State ending where the value under it does.
      const studio = rows(app.hub, "node").find((n) => n.name === "Studio server")?.id;
      cmd(app.hub, "workspace.pause_hub", {});
      await openPlaces(app, studio);
      const paused = await read(app, "the Studio server's page, the hub paused", PAGE, (g) => g.title === "Studio server" && g.values.State === "Paused");
      assert.equal(paused.words.match(/Waits for the hub/g)?.length, 1, J(paused));
      assert.equal(paused.ends.State, paused.ends.Threads, J(paused.ends));
      await shot(app, `${s.name}-${s.themes.at(-1)[1]}-machine-hub-paused`);
    } finally {
      await app.close();
    }
  });
}

for (const [width, height] of [[320, 693], [390, 844]]) {
  test(`More at ${width}x${height}: a machine's long name is cut in Health's row, never its state, and nothing reaches past the sheet`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await pointer(app, true);
      const home = rows(app.hub, "node").find((n) => n.name === HOME)?.id;
      cmd(app.hub, "node.rename", { node: home, name: LONG_NAME });
      for (const [mode, theme] of SHOTS ? [DARK, LIGHT] : [LIGHT]) {
        await load(app, mode);
        await app.until(`(document.querySelector('.u-dock-b[data-tab=more]')?.getAttribute('aria-label') ?? '').includes(${J(`${LONG_NAME} offline`)})`, 30_000);
        await app.run(`(document.querySelector('.u-dock-b[data-tab=more]').click(), true)`);
        await app.until(`!!document.querySelector('.u-more .u-more-health')`, 10_000);
        await shot(app, `more-${width}-${theme}-long-name`);
        const got = await app.run(`(() => {
          const sheet = document.querySelector('.u-sheet-in:has(.u-more-b)'), body = sheet.querySelector('.u-sheet-b'), v = sheet.querySelector('.u-more-health .u-more-v'), name = v.querySelector('.u-more-vn'), end = v.querySelector('.u-more-ve');
          const box = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; };
          body.scrollLeft = 999;
          const scrolled = body.scrollLeft;
          body.scrollLeft = 0;
          return { sheet: box(sheet), scrolled, rows: [...sheet.querySelectorAll('.u-more-b')].map(box), chev: box(sheet.querySelector('.u-more-chv')), words: v.textContent.trim(), cut: name.scrollWidth > name.clientWidth, end: { words: end.textContent.trim(), whole: end.scrollWidth <= end.clientWidth && end.clientWidth > 0, box: box(end), row: box(v) }, name: v.closest('button').getAttribute('aria-label') };
        })()`);
        const at = J(got);
        assert.equal(got.scrolled, 0, `the sheet does not scroll across: ${at}`);
        for (const [left, right] of [...got.rows, got.chev]) assert.ok(left >= got.sheet[0] && right <= got.sheet[1], `inside the sheet: ${at}`);
        assert.equal(got.cut, true, `the name is cut, not the row widened: ${at}`);
        assert.equal(got.words, `${LONG_NAME} offline`, at);
        assert.deepEqual([got.end.words, got.end.whole, got.end.box[1] <= got.end.row[1]], ["offline", true, true], `what is wrong is read whole: ${at}`);
        assert.equal(got.name, `Health, ${LONG_NAME} offline`, "its whole name is in the row's name");
      }
    } finally {
      await app.close();
    }
  });
}
