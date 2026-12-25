// Wave N9b (waves/active #41670), spatial transitions pictured in the real app (a demo hub, Chrome) for the UI quality
// gate's Layer 3 pack (engineering/ui-quality-gate), Ink (dark) and Paper (light): each move frozen part way (its Web
// Animations paused at a share of their time) and settled. Every check and each picture's measured geometry goes to
// notes.txt (FAIL lines first) and the console; the script exits 1 on a FAIL or a scene it could not reach.
//
// Mid frames are frozen at 20% of each move's time (about half its travel, the easing being front-loaded).
//
// - Phone 390x844 (a finger): Pillar 1, a list to its thread mid-push and settled, Back mid-pop (the silhouette leaving
//   over the dock) and settled; then strips of frames of one move each (`strip-…`): a push, Back, an edge swipe under a
//   finger, the Inbox to an ask, and the project list to Project settings; Pillar 2, a deliverable card to its Full screen mid-expansion; the Overlay; Pillar 3,
//   the Inbox mid-reflow after an ask is cleared, and settled.
// - Phone landscape 844x390 (a finger): Pillar 1 alone.
// - iPad 834x1194 and 1194x834 (a finger): Pillar 2, card to its next host mid-expansion and settled; the Overlay from
//   an attachment mid-expansion and its silhouette mid-close; Pillar 3, the Inbox mid-reflow and settled.
// - Desktop 1440x900: also a plain file's card into the Side Panel, then the Side Panel to Expanded (an iPad's thread
//   pane is under the 900px the Side Panel needs: its card opens Expanded, pictured above).
//
//   CHROME=… node test/n9b-spatial-transitions-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables, seedTextDeliverable, uploadKept } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/n9b-spatial-transitions");
mkdirSync(join(out, "jpg"), { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const checks = [];
const notes = [];
const missed = [];
let taken = 0;

/**
 * Freezes every transition animation the page starts from now on at `share` of its time (paused), until `thaw`:
 * a move pictured part way, exactly where the member sees it at that moment.
 */
const FREEZE = (share) => `(() => {
  window.__n9bFrozen = [];
  if (!window.__n9bOrig) {
    window.__n9bOrig = Element.prototype.animate;
    Element.prototype.animate = function (k, o) {
      const a = window.__n9bOrig.call(this, k, o);
      if (window.__n9bShare != null && o && o.id === 'n9b') {
        a.pause();
        a.currentTime = (Number(o && o.duration) || 0) * window.__n9bShare;
        window.__n9bFrozen.push(a);
      }
      return a;
    };
  }
  window.__n9bShare = ${share};
  globalThis.__PILL_MOTION__ = true;
  return true;
})()`;
const THAW = `(() => { window.__n9bShare = null; for (const a of window.__n9bFrozen || []) { try { a.play(); } catch {} } window.__n9bFrozen = []; return true; })()`;
/** The phone's list and the pane over it: whether the list is drawn, and how far aside the pane is. */
const LIST = `(() => { const app = document.querySelector('.app.r27.phn'); const pane = [...app.querySelectorAll(':scope > :is(.main, .th)')].find((e) => e.getClientRects().length); return { col: app.querySelector(':scope > .col').getClientRects().length > 0, pane: pane ? Math.round(pane.getBoundingClientRect().left) : null }; })()`;
const FROZEN = `(window.__n9bFrozen || []).length`;
/** What is on screen, measured: each layer and moving element's box, and any transition left on what stays. */
const GEOM = `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(','); };
  const layers = [...document.querySelectorAll('.u-tx-scrim, .u-tx-ghost, .u-tx-plate, .u-tx-still, .u-tx-dock, .u-swb-plate, .u-swb-scrim')].map((e) => e.className + '@' + box(e) + ' op=' + getComputedStyle(e).opacity);
  const moving = (window.__n9bFrozen || []).map((a) => { const t = a.effect && a.effect.target; const s = t ? getComputedStyle(t) : null; return (t ? (t.className || t.tagName) : '?') + ' transform=' + (s ? s.transform : '') + ' clip=' + (s ? s.clipPath : ''); });
  const left = [...document.querySelectorAll('.app.r27 > *, .dlv, .dlo, [data-reflow] > li')].filter((e) => e.style.transform || e.style.clipPath || e.style.willChange).length;
  return { layers, moving, left };
})()`;

for (const [device, width, height, kind] of [
  ["phone", 390, 844, "finger"],
  ["phone-landscape", 844, 390, "finger"],
  ["ipad-portrait", 834, 1194, "finger"],
  ["ipad-landscape", 1194, 834, "finger"],
  ["desktop", 1440, 900, "mouse"],
]) {
  const app = await openApp({ width, height, hover: kind === "mouse" });
  const check = (what, ok, got) => checks.push(`${ok ? "PASS" : "FAIL"} ${device}: ${what}${ok ? "" : ` (got ${J(got)})`}`);
  const shot = async (name, settle = 120) => {
    await wait(settle);
    const g = await app.run(GEOM);
    notes.push(`${name}: frozen=${g.moving.length} layers=${J(g.layers)} moving=${J(g.moving)}`);
    await app.shot(join(out, `${name}.png`));
    const j = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 45, clip: { x: 0, y: 0, width, height, scale: 0.5 } });
    writeFileSync(join(out, "jpg", `${name}.jpg`), Buffer.from(j.data, "base64"));
    taken++;
    return g;
  };
  const scene = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      missed.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 300)}`);
    } finally {
      await app.run(THAW).catch(() => null);
    }
  };
  /** Freezes the next move at `share`, makes it (`act`), waits until it is frozen and pictures it; then lets it run on. */
  // Frozen at 20% of its time: the app's easing is front-loaded (most of the way travelled early), so 20% of the time
  // is about half the travel, the move plainly part way. `probe`: read while still frozen.
  const mid = async (name, act, share = 0.2, probe = null) => {
    await app.run(FREEZE(share));
    await app.run(act);
    await app.until(`${FROZEN} > 0`, 5000);
    const g = await shot(name, 160);
    if (probe) g.probe = await app.run(probe);
    await app.run(THAW);
    return g;
  };
  const clean = async (what) => {
    await app.until(`!document.querySelector('.u-tx-scrim, .u-tx-ghost, .u-tx-plate, .u-tx-still, .u-tx-dock, .u-swb-plate, [data-tx-in], [data-tx-grow], [data-tx-left], [data-swb-active]')`, 3000).catch(() => null);
    const g = await app.run(GEOM);
    check(`${what}: nothing left once settled`, g.layers.length === 0 && g.left === 0, g);
  };
  try {
    if (kind === "finger") {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const m = (n, v) => ({ name: n, value: v });
      await app.send("Emulation.setEmulatedMedia", { features: [m("hover", "none"), m("pointer", "coarse"), m("any-hover", "none"), m("any-pointer", "coarse")] });
    }
    // One world for both modes: a thread with a deliverable, an ask with a picture, and asks to clear.
    await app.until(`typeof __pill !== 'undefined'`, 30_000);
    const s = seedDeliverables(app.hub);
    // A plain file with no proposal waiting: its card's action opens it beside the thread (the Side Panel).
    const doc = seedTextDeliverable(app.hub, { name: "Launch notes.md", mime: "text/markdown", text: "# Launch notes\n\n- Ship the dock polish\n- Sign the redpill build\n- Post What's New\n", title: "Launch notes review" });
    const att = uploadKept(app.hub, "Hero.png", "image/png", Buffer.from(PNG, "base64"));
    const reflowProject = made(cmd(app.hub, "project.create", { name: "Launch desk" }));
    const reflowThread = made(cmd(app.hub, "thread.create", { project: reflowProject, title: "Launch prep", harness: "claude-code" }));
    const raise = (title, extra = {}) => {
      // By the member when it brings the file he uploaded, never carried to the thread.
      cmd(app.hub, "ask.raise", { thread: reflowThread, title, blocking: false, context: "The launch waits on this before the notes go out.", parts: [{ kind: "approve", action: title, does: "Once, on staging.", where: "staging", undo: "Take it back." }], ...extra }, extra.attachments ? undefined : reflowThread);
      return rows(app.hub, "ask").find((a) => a.title === title)?.id;
    };
    const pictureAsk = raise("Check the hero picture", { attachments: [{ kind: "file", at: `pill-att://${att}`, title: "Hero.png", media_type: "image/png" }] });
    const listThread = rows(app.hub, "thread").find((t) => t.project === app.world.projects[0])?.id;

    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const tag = `${device}-${width}x${height}${kind === "finger" ? "-coarse" : ""}-${theme}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`document.documentElement.dataset.mode === ${J(mode)} && typeof __pill !== 'undefined' && !!__pill.nav && !!document.querySelector('.app.r27')`, 30_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      // The harness keeps the app still unless asked (`__PILL_MOTION__`): these pictures are of the motion.
      await app.run(`(globalThis.__PILL_MOTION__ = true)`);

      // Pillar 1: a phone's push and pop.
      if (device.startsWith("phone")) {
        await scene("push/pop", async () => {
          const project = app.world.projects[0];
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
          await app.until(`!!document.querySelector('.app.r27.phn.side')`, 15_000);
          await wait(500);
          await shot(`${tag}-p1-list`, 200);
          // The push's first frame: the list whole, no blank room and no full-size flash of the thread.
          const f = await mid(`${tag}-p1-push-first-frame`, `__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(listThread)} } })`, 0, LIST);
          check("the push's first frame: the thread off at the edge, the list still there", f.probe.col && f.probe.pane >= width - 1, f.probe);
          await clean("push, first frame");
          await app.run(`__pill.nav.back()`);
          await app.until(`!!document.querySelector('.app.r27.phn.side')`, 5000);
          await clean("back to the list");
          await wait(300);
          const g = await mid(`${tag}-p1-push-mid`, `__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(listThread)} } })`, 0.2, LIST);
          check("mid-push: the list it was picked from under the pane", g.probe.col, g.probe);
          check("mid-push: the pane slides over a dimmed room", g.moving.some((m) => /translate|matrix/.test(m)) && g.layers.some((l) => /u-tx-scrim/.test(l)), g);
          await app.until(`!!document.querySelector('.app.r27.phn:not(.side) > .th')`, 15_000);
          await clean("push");
          await shot(`${tag}-p1-push-settled`, 400);
          const p = await mid(`${tag}-p1-pop-mid`, `__pill.nav.back()`, 0.2, `(() => { const z = (s) => Number(getComputedStyle(document.querySelector(s)).zIndex) || 0; return { ghost: z('.u-tx-ghost.u-tx-pane'), scrim: z('.u-tx-scrim.u-tx-pop'), dock: document.querySelector('.u-dock') ? z('.u-dock') : null }; })()`);
          check("mid-pop: the silhouette leaves over the list", p.layers.some((l) => /u-tx-ghost/.test(l)), p);
          check("mid-pop: the silhouette and its room over the dock", p.probe && (p.probe.dock === null || (p.probe.ghost > p.probe.dock && p.probe.scrim > p.probe.dock)), p.probe);
          await app.until(`!!document.querySelector('.app.r27.phn.side')`, 5000);
          await clean("pop");
          await shot(`${tag}-p1-pop-settled`, 400);
        });
        await scene("strips", async () => {
          const project = app.world.projects[0];
          const home = { project, screen: { kind: "none" } };
          const thread = { project, screen: { kind: "thread", id: listThread } };
          const go = (to) => `(__pill.go(${J(to)}), true)`;
          const at = async (to) => {
            await app.run(go(to));
            await app.until(`document.querySelector('.app.r27.phn')?.dataset.screen === __pillRoute.hashOf(${J(to)})`, 15_000);
            await clean(`to ${to.screen.kind}`);
            await wait(500);
          };
          /** One move, pictured at each share of its time. */
          const strip = async (what, act, probe) => {
            const shares = [0.04, 0.12, 0.22, 0.4];
            await app.run(FREEZE(shares[0]));
            await app.run(act);
            await app.until(`${FROZEN} > 0`, 5000);
            for (const [i, share] of shares.entries()) {
              await app.run(`(window.__n9bFrozen.forEach((a) => (a.currentTime = a.effect.getTiming().duration * ${share})), true)`);
              const g = await shot(`${tag}-strip-${what}-${i + 1}`, 140);
              check(`${what}, frame ${i + 1}: something drawn under the sheet`, await app.run(probe), g);
            }
            await app.run(THAW);
            await clean(what);
          };
          const LISTED = `document.querySelector('.app.r27.phn > .col').getClientRects().length > 0`;
          await at(home);
          await strip("push", go(thread), LISTED);
          await wait(300);
          await strip("back", `(__pill.nav.back(), true)`, `${LISTED} && document.querySelector('.u-tx-ghost .th').textContent.length > 0`);
          // The finger's own Back: held part way, then let go.
          await at(thread);
          const touch = (type, x) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: Math.round(height / 2), id: 1 }] });
          await touch("touchStart", 6);
          let from = 6;
          for (const [i, share] of [0.12, 0.35, 0.6, 0.85].entries()) {
            const to = 6 + Math.round(width * share);
            for (let k = 1; k <= 6; k++) (await touch("touchMove", from + ((to - from) * k) / 6), await wait(16));
            from = to;
            const g = await shot(`${tag}-strip-swipe-${i + 1}`, 140);
            check(`swipe, frame ${i + 1}: the list and its dock under the finger`, await app.run(`${LISTED} && !!document.querySelector('.u-dock')?.getClientRects().length`), g);
          }
          await touch("touchEnd");
          await app.until(`!!document.querySelector('.app.r27.phn.side')`, 5000);
          await clean("swipe");
          const ask = rows(app.hub, "ask").find((a) => a.state === "open" && a.project === project)?.id ?? pictureAsk;
          await at({ project: null, screen: { kind: "needs" } });
          await strip("inbox-to-ask", go({ project: null, screen: { kind: "needs", ask } }), `!!document.querySelector('.u-tx-still .main')?.textContent.length`);
          await at(home);
          await strip("list-to-project-settings", go({ project: null, screen: { kind: "settings-page", area: "projects", path: [project] } }), `!!document.querySelector('.u-tx-still .col .row')`);
          await at(home);
        });
      }

      // Phone landscape pictures Pillar 1 alone.
      if (device === "phone-landscape") continue;

      // Pillar 2 on a roomy screen: a plain file's card into the Side Panel, then the Side Panel to Expanded.
      if (width >= 1400) {
        await scene("side panel", async () => {
          await app.run(`__pill.go({ project: ${J(doc.project)}, screen: { kind: "thread", id: ${J(doc.thread)} } })`);
          const CARD = `document.querySelector('.ue-card.dlc[data-deliverable=${J(doc.deliverable)}]')`;
          await app.until(`!!${CARD}?.querySelector('.dlc-act')`, 30_000);
          check("the plain file's card opens it (no proposal waits)", (await app.run(`${CARD}.querySelector('.dlc-act').textContent.trim()`)) === "Open", await app.run(`${CARD}.querySelector('.dlc-act').textContent.trim()`));
          await app.run(`${CARD}.scrollIntoView({ block: 'center' })`);
          await wait(600);
          const g = await mid(`${tag}-p2-side-panel-expand-mid`, `${CARD}.querySelector('.dlc-act').click()`);
          check("mid card -> Side Panel: clipped from the card, nothing scaled", g.moving.some((m) => /clip=inset/.test(m)) && !g.moving.some((m) => /scale/.test(m)), g);
          await app.until(`!!document.querySelector('.dlp .dlv-expand')`, 15_000);
          await clean("card -> Side Panel");
          await shot(`${tag}-p2-side-panel-settled`, 900);
          const e = await mid(`${tag}-p2-panel-to-expanded-mid`, `document.querySelector('.dlp .dlv-expand').click()`);
          check("mid Side Panel -> Expanded: grows from the panel", e.moving.some((m) => /clip=inset/.test(m)), e);
          await clean("Side Panel -> Expanded");
          await shot(`${tag}-p2-panel-to-expanded-settled`, 900);
        });
      }

      // Pillar 2: a card into its next host (Side Panel from 900px of host, Full screen under it).
      await scene("card expansion", async () => {
        await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "thread", id: ${J(s.thread)} } })`);
        const CARD = `document.querySelector('.ue-card.dlc[data-deliverable=${J(s.deliverable)}]')`;
        await app.until(`!!${CARD}?.querySelector('.dlc-act')`, 30_000);
        await app.run(`${CARD}.scrollIntoView({ block: 'center' })`);
        await wait(600);
        const g = await mid(`${tag}-p2-card-expand-mid`, `${CARD}.querySelector('.dlc-act').click()`, 0.2);
        check("mid-expansion: clipped from the card, nothing scaled", g.moving.some((m) => /clip=inset/.test(m)) && !g.moving.some((m) => /scale/.test(m)), g);
        await clean("card expansion");
        await shot(`${tag}-p2-card-expand-settled`, 900);
        const heights = await app.run(`[...document.querySelectorAll('.dlv button')].filter((b) => b.getClientRects().length).map((b) => Math.round(b.getBoundingClientRect().height))`);
        notes.push(`${tag} surface button heights settled: ${J(heights)}`);
        if (kind === "finger") check("44px targets in the surface (coarse)", heights.filter((h) => h > 0).every((h) => h >= 44), heights);
      });

      // Pillar 2: the Overlay from an attachment, and its silhouette as it closes.
      {
        await scene("overlay", async () => {
          await app.run(`__pill.go({ project: ${J(reflowProject)}, screen: { kind: "needs", ask: ${J(pictureAsk)} } })`);
          const FILE = `[...document.querySelectorAll('.lge li button.ln')].find((b) => b.textContent.trim() === 'Hero.png')`;
          await app.until(`!!${FILE}`, 20_000);
          await wait(500);
          const g = await mid(`${tag}-p2-overlay-expand-mid`, `(${FILE}.focus({ preventScroll: true }), ${FILE}.click(), true)`, 0.2);
          check("mid-expansion: the Overlay grows from the link", g.moving.some((m) => /dlo/.test(m) && /clip=inset/.test(m)), g);
          await app.until(`!!document.querySelector('.dlo')`, 10_000);
          await clean("overlay expansion");
          await shot(`${tag}-p2-overlay-settled`, 700);
          const c = await mid(`${tag}-p2-overlay-close-mid`, `document.querySelector('.dlo .dlo-done').click()`, 0.2);
          check("mid-close: unmounted at once, a silhouette shrinking", !(await app.run(`!!document.querySelector('.dlo')`)) && c.layers.some((l) => /u-tx-ghost/.test(l)), c);
          await clean("overlay close");
        });
      }

      // Pillar 3: the Inbox, an ask cleared and the rows under it closing the gap.
      await scene("reflow", async () => {
        const ids = [];
        for (const n of ["one", "two", "three", "four", "five"]) ids.push(raise(`Restart worker ${n} (${theme})`));
        await app.run(`__pill.go({ project: ${J(reflowProject)}, screen: { kind: "needs" } })`);
        const LI = (id) => `document.querySelector('[data-reflow] > li[data-ask-id=${J(id)}]')`;
        await app.until(ids.map((id) => `!!${LI(id)}`).join(" && "), 20_000);
        await wait(900);
        const order = await app.run(`[...document.querySelectorAll('[data-reflow] > li[data-ask-id]')].map((l) => l.dataset.askId).filter((id) => ${J(ids)}.includes(id))`);
        await app.run(FREEZE(0.2));
        cmd(app.hub, "ask.withdraw", { ask: order[1], note: "Done by hand." });
        await app.until(`!${LI(order[1])} && ${FROZEN} > 0`, 10_000);
        const g = await shot(`${tag}-p3-inbox-reflow-mid`, 160);
        check("mid-reflow: rows under it part way up, translate only", g.moving.length > 0 && g.moving.every((m) => /matrix/.test(m) && /clip=none/.test(m)), g);
        await app.run(THAW);
        await clean("reflow");
        await shot(`${tag}-p3-inbox-reflow-settled`, 500);
        for (const id of order.slice(2)) cmd(app.hub, "ask.withdraw", { ask: id, note: "Tidy." });
        cmd(app.hub, "ask.withdraw", { ask: order[0], note: "Tidy." });
      });
    }
  } catch (e) {
    missed.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

const fails = checks.filter((c) => c.startsWith("FAIL"));
const text = [...fails, ...missed.map((m) => `MISSED ${m}`), ...checks.filter((c) => c.startsWith("PASS")), "", "# geometry", ...notes, "", `pictures: ${taken}`].join("\n");
writeFileSync(join(out, "notes.txt"), text + "\n");
console.log(text);
process.exit(fails.length || missed.length ? 1 : 0);
