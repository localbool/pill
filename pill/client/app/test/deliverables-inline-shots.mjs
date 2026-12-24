// Pictures of a thread's deliverable cards where they stand (waves/active #18911), for looking at by eye (the 4-layer
// UI gate's layer 3): a thread whose first turns made and revised files, with later turns under them, and its More
// menu open on the thread's files. A desktop (1440 by 900), a tablet upright (834 by 1194, a finger) and on its side
// (1194 by 834, a finger) and a phone (390 by 844, a finger), in Dark and in Light. Not a test: a scene that does not
// come is still shot, and named in manifest.json with what was missing, beside the facts of where each card stood.
//
// One scene is checked (`queued`, waves/active #16089 Review 2d): a thread tail holding both its last turn's cards and
// the queued rows drawn in the flow under them (Thread.tsx `inlineCurrent()`, while it waits for a slot). Each of its
// shots must show both, none overlapping another nor cut at the pane's sides, every queued row and at least one card
// whole in sight, cards above rows, no page-wide sideways scroll, no loose list, no scroll bars in a crop; each miss is
// a FAIL line and in manifest.json `fails`, and the run exits 1.
//
//   CHROME=… [SHOT_DEVICES=desktop,tablet] [SHOT_SCENES=queued] node test/deliverables-inline-shots.mjs <folder> [webp|png]
//
// Writes <scene>-<device>-<mode>.<ext> (scene: inline, end, more, queued; device: desktop, tablet, tablet-land, phone;
// mode: dark, light) and manifest.json. WebP by default (SHOT_QUALITY, 76): a cloud sandbox's job output carries them as text. Every device at
// 1x (the browser's launch scale, openApp `scale`), so that output stays small.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedInline, seedQueuedTail } from "./deliverables-inline-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-inline-shots");
const format = process.argv[3] === "png" ? "png" : "webp";
const QUALITY = Number(process.env.SHOT_QUALITY ?? 76);
mkdirSync(out, { recursive: true });

const ALL_DEVICES = [
  { name: "desktop", width: 1440, height: 900, scale: 1, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, scale: 1, touch: true, mobile: false },
  { name: "tablet-land", width: 1194, height: 834, scale: 1, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, scale: 1, touch: true, mobile: true },
];
// SHOT_DEVICES=desktop,phone shoots only those (a job whose output carries the pictures as text holds a few).
const only = (process.env.SHOT_DEVICES ?? "").split(",").filter(Boolean);
const DEVICES = only.length ? ALL_DEVICES.filter((d) => only.includes(d.name)) : ALL_DEVICES;
const MODES = ["dark", "light"];
// SHOT_SCENES=queued shoots only those scenes (and seeds only what they need).
const onlyScenes = (process.env.SHOT_SCENES ?? "").split(",").filter(Boolean);
const wants = (name) => !onlyScenes.length || onlyScenes.includes(name);

const manifest = [];
const fails = [];
const app = await openApp({ width: 1440, height: 900, hover: true, scale: 1 });
await app.listen();
try {
  const project = app.world.projects[0];
  const w = ["inline", "end", "more"].some(wants) ? await seedInline(app.hub, project) : null;
  if (w) console.log(`seeded ${J(w)}`);

  const card = (id) => `document.querySelector(${J(`.th .msgs .dlc[data-deliverable="${id}"]`)})`;
  const menuOpen = `document.querySelector('[data-slot=menu-content]:popover-open')`;
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const openThread = async () => {
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
    // At its end the thread draws turns 2 to 4 (virtual.ts): the budget's live card and its earlier revision's line.
    await app.until(`!!document.querySelector('.th .msgs > article.ag') && !!${card(w.budget)}`, 30_000);
    // The cards' crops read their files: a beat for them to draw.
    await sleep(1_800);
  };
  const facts = () =>
    app.run(`(() => {
      const m = document.querySelector('.th .msgs');
      const ags = [...m.querySelectorAll(':scope > article.ag')];
      const where = (el) => ags.indexOf(el.closest('article.ag'));
      return {
        cards: [...m.querySelectorAll('.dlc')].map((c) => ({ name: c.querySelector('.dlc-name')?.textContent, turn: where(c), act: c.querySelector('.dlc-act')?.textContent })),
        folded: [...m.querySelectorAll('.dlc-folded')].map((c) => { const r = c.getBoundingClientRect(); return { text: c.textContent.trim(), turn: where(c), top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(c.querySelector('button').getBoundingClientRect().height) }; }),
        cropBars: [...m.querySelectorAll('.dlc-crop *')].filter((e) => { const cs = getComputedStyle(e); return /(auto|scroll)/.test(cs.overflowY + cs.overflowX) && cs.scrollbarWidth !== 'none'; }).length,
        label: document.querySelector('[data-slot=menu-content]:popover-open .mi-lbl')?.textContent.trim() ?? null,
        loose: m.querySelectorAll(':scope > .dlc-list').length,
        menu: [...document.querySelectorAll('[data-slot=menu-content]:popover-open .dlmi')].map((r) => ({ text: r.textContent.trim(), h: Math.round(r.getBoundingClientRect().height) })),
        overflowX: document.documentElement.scrollWidth > innerWidth,
      };
    })()`);

  // The crops in sight drawn (their file read, not the bars that wait for it), or a beat more.
  const cropsDrawn = () => app.until(`[...document.querySelectorAll('.th .msgs .dlc-crop')].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).every((c) => !c.querySelector('.dlv-state'))`, 8_000).catch(() => null);
  const SCENES = [
    {
      name: "inline",
      async open(device) {
        await openThread();
        // Turn 2's two folded rows near the top of the pane, turn 3 and its live cards under them.
        const ok = await app.until(`!!document.querySelector('.th .msgs .dlc-folded')`, 10_000).then(() => true, () => false);
        await app.run(`(() => { const c = document.querySelector('.th .msgs .dlc-folded'); const m = document.querySelector('.th .msgs'); m.scrollTop += c.getBoundingClientRect().top - m.getBoundingClientRect().top - ${device.name === "phone" ? 24 : 40}; return true; })()`);
        await sleep(700);
        await cropsDrawn();
        return ok ? null : "no folded row";
      },
    },
    {
      name: "end",
      async open() {
        // Held at its end: turn 3's cards, the member's last message, turn 4, the composer; nothing between them and it.
        await openThread();
        await cropsDrawn();
        await sleep(400);
        return null;
      },
    },
    {
      name: "more",
      async open(device) {
        await openThread();
        if (device.name === "desktop") {
          // The budget beside the thread, so its row in More says Beside.
          await app.run(`${card(w.budget)}.querySelector('.dlc-act').click()`);
          await app.until(`${card(w.budget)}.querySelector('.dlc-act').getAttribute('aria-pressed') === 'true'`, 15_000).catch(() => null);
          await sleep(900);
        }
        await app.run(`document.querySelector('.thh [aria-label=More]').click()`);
        const ok = await app.until(`!!${menuOpen} && ${menuOpen}.querySelectorAll('.dlmi').length >= 3`, 10_000).then(() => true, () => false);
        await sleep(400);
        return ok ? null : "More shows no files";
      },
    },
  ];

  const shootAll = async (scenes) => {
  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: device.scale, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      for (const s of scenes) {
        await reload();
        const file = `${s.name}-${device.name}-${mode}.${format}`;
        let missing = null;
        try {
          missing = await s.open(device);
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        const f = await (s.facts ?? facts)().catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        const g = await app.send("Page.captureScreenshot", format === "png" ? { format: "png" } : { format: "webp", quality: QUALITY });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        const failed = s.check ? s.check(f, missing) : [];
        for (const m of failed) {
          fails.push(`${file}: ${m}`);
          console.log(`FAIL ${file}: ${m}`);
        }
        manifest.push({ file, scene: s.name, device: device.name, mode, missing, facts: f, ...(s.check ? { fails: failed } : {}) });
        console.log(`${file}: ${missing ?? "ok"} ${J(f)}`);
        await app.run(`${menuOpen} && document.querySelector('.thh [aria-label=More]').click(); true`).catch(() => null);
      }
    }
  }
  };
  await shootAll(SCENES.filter((s) => wants(s.name)));

  // The tail with both: the last turn's cards, then the queued rows in the flow (seeded once the scenes above are shot,
  // so their places stay on for them).
  const q = wants("queued") ? await seedQueuedTail(app.hub, project) : null;
  if (q) {
    console.log(`seeded queued ${J(q)}`);
    const qCard = (id) => `document.querySelector(${J(`.th .msgs .dlc[data-deliverable="${id}"]`)})`;
    const qRows = `document.querySelectorAll('.th .msgs > .sys[data-q]')`;
    await shootAll([
      {
        name: "queued",
        async open() {
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(q.thread)} } })`);
          const ok = await app.until(`!!${qCard(q.kit)} && !!${qCard(q.show)} && ${qRows}.length >= 2`, 30_000).then(() => true, () => false);
          await sleep(1_800);
          // Held at its end, as the thread opens: the wait line, the queued rows over it, the cards over them.
          await app.run(`new Promise((r) => { const m = document.querySelector('.th .msgs'); m.scrollTop = m.scrollHeight; requestAnimationFrame(() => requestAnimationFrame(() => r(true))); })`);
          await sleep(500);
          await cropsDrawn();
          return ok ? null : "the cards and two queued rows never stood together";
        },
        facts: () =>
          app.run(`(() => {
            const m = document.querySelector('.th .msgs');
            const mr = m.getBoundingClientRect();
            const box = (e, kind, name) => { const r = e.getBoundingClientRect(); return { kind, name, top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height) }; };
            const cards = [...m.querySelectorAll('.dlc')].map((c) => box(c, 'card', c.querySelector('.dlc-name')?.textContent ?? null));
            const queued = [...m.querySelectorAll(':scope > .sys[data-q]')].map((e) => ({ ...box(e, 'queued', e.dataset.q), wait: e.hasAttribute('data-q-wait'), agent: e.classList.contains('sys-ag') }));
            const lives = [...m.querySelectorAll(':scope > .live')];
            const live = lives.length ? { ...box(lives[lives.length - 1], 'live', 'live'), text: lives[lives.length - 1].textContent.replace(/\\s+/g, ' ').trim().slice(0, 100) } : null;
            const all = [...cards, ...queued, ...(live ? [live] : [])];
            const overlaps = [];
            for (let i = 0; i < all.length; i++) for (let k = i + 1; k < all.length; k++) {
              const a = all[i], b = all[k];
              if (a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5 && a.left < b.right - 0.5 && b.left < a.right - 0.5) overlaps.push(a.kind + ':' + a.name + ' x ' + b.kind + ':' + b.name);
            }
            const inside = (b) => b.top >= Math.round(mr.top) - 1 && b.bottom <= Math.round(mr.bottom) + 1;
            return {
              pane: { top: Math.round(mr.top), bottom: Math.round(mr.bottom), left: Math.round(mr.left), right: Math.round(mr.right) },
              cards, queued, live, overlaps,
              sideClipped: all.filter((b) => b.left < Math.round(mr.left) - 1 || b.right > Math.round(mr.right) + 1).map((b) => b.kind + ':' + b.name),
              cardsInSight: cards.filter(inside).length,
              queuedInSight: queued.filter(inside).length,
              cardsAboveRows: !cards.length || !queued.length || Math.max(...cards.map((c) => c.bottom)) <= Math.min(...queued.map((x) => x.top)) + 0.5,
              inFoot: document.querySelectorAll('.th .th-qnext').length,
              state: __pill.the().row('thread', ${J(q.thread)})?.state ?? null,
              cropBars: [...m.querySelectorAll('.dlc-crop *')].filter((e) => { const cs = getComputedStyle(e); return /(auto|scroll)/.test(cs.overflowY + cs.overflowX) && cs.scrollbarWidth !== 'none'; }).length,
              loose: m.querySelectorAll(':scope > .dlc-list').length,
              overflowX: document.documentElement.scrollWidth > innerWidth,
            };
          })()`),
        check(f, missing) {
          if (f.error) return [`no facts: ${f.error}`];
          const out = [];
          if (missing) out.push(missing);
          if (f.cards.length < 2) out.push(`${f.cards.length} cards in the thread, not 2`);
          if (f.queued.length < 2) out.push(`${f.queued.length} queued rows in the flow, not 2`);
          if (f.queued.some((x) => !x.wait)) out.push("a queued row not marked data-q-wait");
          if (!f.queued.some((x) => x.agent) || !f.queued.some((x) => !x.agent)) out.push("not both an agent's row and the hub's line");
          if (f.inFoot) out.push("a Queued section in the foot: no turn streams, the rows belong in the flow");
          if (f.overlaps.length) out.push(`overlapping: ${f.overlaps.join(", ")}`);
          if (f.sideClipped.length) out.push(`cut at the pane's sides: ${f.sideClipped.join(", ")}`);
          if (f.queuedInSight !== f.queued.length) out.push(`${f.queuedInSight} of ${f.queued.length} queued rows whole in sight`);
          if (f.cardsInSight < 1) out.push("no card whole in sight beside the queued rows");
          if (!f.cardsAboveRows) out.push("a card below a queued row");
          if (f.overflowX !== false) out.push("the page scrolls sideways");
          if (f.loose !== 0) out.push(`${f.loose} loose lists`);
          if (f.cropBars !== 0) out.push(`${f.cropBars} scroll bars in crops`);
          return out;
        },
      },
    ]);
  }
  const errors = app.said.filter((x) => x.level === "error").map((x) => x.text.slice(0, 300));
  writeFileSync(join(out, "manifest.json"), J({ seeded: w, queued: q, shots: manifest, fails, errors: errors.slice(0, 20) }, null, 2));
  console.log(`shots ${manifest.length}, missing ${manifest.filter((x) => x.missing).length}, fails ${fails.length}`);
} finally {
  await app.close();
}
process.exit(fails.length ? 1 : 0);
