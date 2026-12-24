// Pictures and measurements of a code block's Wrap and Copy with Wrap on, in a wiki doc's plain block, a wiki callout's
// block, a thread reply's fenced block and a thread reply's command block (Play), at a computer's 1440x900 with a
// mouse, an iPad's 834x1194 and a phone's 390x844 with a finger, in Ink (dark) and Paper (light) (#41957 N2: a
// `background` shorthand on a Wrap-on fill put background-clip back to border-box, so under a finger Wrap on drew a
// 44px disc beside Copy's 32px: on a phone in a wiki callout (wiki.css), on an iPad in the wiki, a thread's fenced
// blocks (structured-content.css) and its Play blocks (canvas.css)). Each button's painted disc is read from the page
// (its box, less the clear border a padding-box fill keeps off): under a finger every Wrap and Copy must have its 6px
// clear edge and paint 32px, at rest and, in a Play block, while pressed (CDP's forced :active). "Before" crops put the
// old rules back, only where that is faithful (see OLD). A thread that cannot be made or asked is a miss, never a skip.
// Notes in notes.json; exits 1 on any miss.
// CHROME=… node test/wiki-wrap-clip-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const out = resolve(process.argv[2] ?? "wiki-wrap-clip-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const measures = [];
const failures = [];

const SLUG = "runbooks/wrap";
const TITLE = "Wrap runbook";
const LONG = "pill-hub cmd wiki.write '{\"project\":\"prj\",\"slug\":\"runbooks/wrap\",\"body\":\"a line long enough to want wrapping on every frame\"}' --data ~/.pill/hub";
const BODY = [
  "## A plain block",
  "",
  "```sh",
  LONG,
  "echo done",
  "```",
  "",
  "## In a callout",
  "",
  "> [!NOTE] Before you deploy",
  "> Run this first:",
  ">",
  "> ```sh",
  `> ${LONG}`,
  "> echo done",
  "> ```",
  "",
  "After.",
].join("\n");

// Each rule as it was (a \`background\` shorthand on a Wrap-on fill), put back for the "before" pictures. Put back at
// the sheet's end a rule also wins the ties it lost in place, so a "before" is taken only where the old rule outranked
// a finger's on weight alone, as it did in place: the wiki and a thread's reply on an iPad (coarse, not a phone's
// frame), a wiki callout on a phone, and a Play block on an iPad.
const OLD = {
  wikiCallout: ".wk .wk-co .wk-md.pz-w [data-markdown=code-header] button.u-wrap[data-on]{background:var(--u-surf)}",
  wikiOn: ".wk .wk-md.pz-w [data-markdown=code-header] button.u-wrap[data-on]{background:var(--u-step)}",
  shared: '.pz-w[data-markdown="root"] [data-markdown="code-header"] button.u-wrap[aria-pressed="true"]{background:var(--step, var(--control))}',
  play: '.cbhd .u-ib:active,.cbhd .u-ib[aria-pressed="true"]{color:var(--text);background:var(--step)}',
};
/**
 * Rules of today's to take out of the page for a "before" (CSSOM deleteRule, put back after): the clip Play's Wrap and
 * Copy say again above the kit's own .u-ib fills (#41957 R1), which would also cover the old rule put back.
 */
const DROP_PLAY = ".cbhd .u-ib:is(";
/** The member's words a demo thread answers with a command block (Play): demo/seed.mjs's CANVAS_ASK. */
const CANVAS_ASK = "Show me the canvas";

/** Each code header's Wrap and Copy as drawn: box, clear border, clip, fill, and the disc that paints. */
const MEASURE = (root, header = "[data-markdown=code-header]", label = null) => `(() => [...document.querySelectorAll('${root} ${header}')].filter((h) => h.getClientRects().length).map((h) => {
  const one = (b) => { if (!b) return null; const r = b.getBoundingClientRect(), c = getComputedStyle(b); const bw = parseFloat(c.borderTopWidth) || 0;
    return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, border: bw, clip: c.backgroundClip, fill: c.backgroundColor, on: b.hasAttribute('data-on') || b.getAttribute('aria-pressed') === 'true',
      painted: Math.round((c.backgroundClip === 'padding-box' ? r.height - 2 * bw : c.backgroundClip === 'content-box' ? r.height - 2 * bw - parseFloat(c.paddingTop) - parseFloat(c.paddingBottom) : r.height) * 10) / 10 }; };
  const co = h.closest('.wk-co');
  return { where: ${J(label)} ?? (co ? 'callout' : 'plain'), phoneFrame: !!h.closest('.wk.wk-ph'), coSurf: co ? getComputedStyle(co).getPropertyValue('--u-surf').trim() : null,
    wrap: one(h.querySelector('button.u-wrap')), copy: one(h.querySelector('button.u-copy')) };
}))()`;

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  const project = app.world.projects[0];
  // A thread with a real reply (the stand-in node answers with words, a table and a fenced block): the thread's own
  // markdown (structured-content.css) draws the same Wrap and Copy.
  const newThread = async (title) => {
    const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: ${J(title)}, harness: "claude-code" }).answer`);
    const id = made?.output?.row?.id;
    // No thread, no pass over it: a miss, never a quiet skip that exits 0.
    if (!id) failures.push(`${d.name}: thread.create "${title}" failed: ${J(made).slice(0, 300)}`);
    return id;
  };
  const T = await newThread("Gateway");
  // A second thread asked for the canvas: its reply holds a command block (Play, canvas.css's .cbk > .cbhd).
  const P = await newThread("Canvas");
  const asked = new Set();
  const w = hubCmd(app.hub, "wiki.write", { project, slug: SLUG, title: TITLE, summary: "Wrap and Copy in a plain block and a callout", body: BODY, expected_version: 0, change_summary: "New doc" });
  if (!w.ok) notes.push(`seed: ${J(w)}`);
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      const tag = `${d.name}-${mode === "ink" ? "dark" : "light"}`;
      try {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
        if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
        await app.run(`__pill.go({ project: ${J(project)}, screen: ${J({ kind: "wiki", slug: SLUG })} })`);
        await app.until(`document.querySelectorAll('.wk [data-markdown=code-header] button.u-wrap').length === 2 && !!document.querySelector('.wk .wk-co [data-markdown=code-header]')`, 20_000);
        await wait(600);
        // Wrap on in both blocks, then the callout's block brought to the middle of the screen.
        await app.run(`[...document.querySelectorAll('.wk [data-markdown=code-header] button.u-wrap')].forEach((b) => b.click())`);
        await app.until(`[...document.querySelectorAll('.wk [data-markdown=code-header] button.u-wrap')].every((b) => b.hasAttribute('data-on'))`, 5_000);
        await app.run(`document.activeElement?.blur()`);
        await app.run(`document.querySelector('.wk .wk-co [data-markdown=code-header]').scrollIntoView({ block: 'center' })`);
        await wait(500);
        const check = (shotName, m) => {
          measures.push({ shot: shotName, rows: m });
          for (const row of m) {
            for (const k of ["wrap", "copy"]) {
              const b = row[k];
              if (!b) failures.push(`${shotName} ${row.where} ${k}: missing`);
              // Under a finger every Wrap and Copy has its clear edge: a frame whose coarse rule went missing fails.
              else if (d.finger && b.border < 6) failures.push(`${shotName} ${row.where} ${k}: border ${b.border}px under a finger, want a 6px clear edge`);
              // A finger's target (a clear 6px edge round a 44px box) paints its 32px disc, whatever the frame.
              else if (b.border >= 6 && Math.abs(b.painted - 32) > 0.5) failures.push(`${shotName} ${row.where} ${k}${b.on ? " (on)" : ""}: painted ${b.painted}px, clip ${b.clip}, want 32px`);
            }
          }
        };
        check(tag, await app.run(MEASURE(".wk")));
        await app.shot(join(out, `${tag}-wrap-on.png`));
        // A close crop of the callout's code header (4x), where Wrap on and Copy sit side by side.
        const crop = async (file) => {
          const r = await app.run(`(() => { const h = document.querySelector('.wk .wk-co [data-markdown=code-header]'); const r = h.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; })()`);
          const g = await app.send("Page.captureScreenshot", { format: "png", clip: { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: r.w + 16, height: r.h + 16, scale: 2 } });
          writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        };
        await crop(`${tag}-callout-header.png`);
        const legacy = async (rules, drop = null) => {
          if (rules) {
            await app.run(`(() => { const st = document.createElement('style'); st.setAttribute('data-wrap-legacy', ''); st.textContent = ${J(rules.join("\n"))}; document.head.append(st); return true; })()`);
            // Today's rules that would still cover the old one, taken out of their sheets (kept to put back).
            if (drop) {
              const n = await app.run(`(() => { const kept = (window.__wrapDropped = []); const walk = (list, owner) => { for (let i = list.length - 1; i >= 0; i--) { const r = list[i]; if (r.cssRules && !r.selectorText) walk(r.cssRules, r); else if (r.selectorText?.startsWith(${J(drop)})) { kept.push({ owner, i, text: r.cssText }); owner.deleteRule(i); } } }; for (const sh of document.styleSheets) { try { walk(sh.cssRules, sh); } catch {} } return kept.length; })()`);
              if (!n) failures.push(`${tag}: the rule to take out for a faithful before (${drop}) is not in the page`);
            }
          } else {
            await app.run(`(() => { for (const k of (window.__wrapDropped ?? []).reverse()) k.owner.insertRule(k.text, k.i); window.__wrapDropped = []; document.querySelector('style[data-wrap-legacy]')?.remove(); return true; })()`);
          }
          await wait(300);
        };
        const tablet = d.name === "tablet";
        if (d.finger) {
          // On a phone only the callout's rule outranked the phone's; on an iPad every wiki Wrap-on rule did.
          await legacy(tablet ? [OLD.wikiCallout, OLD.wikiOn, OLD.shared] : [OLD.wikiCallout]);
          measures.push({ shot: `${tag}-before`, rows: await app.run(MEASURE(".wk")) });
          await crop(`${tag}-callout-header-before.png`);
          await legacy(null);
        }
        /** A thread's reply opened, asked once, its Wrap(s) put on, the first block's header in the middle. */
        const openReply = async (id, ask, header) => {
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`);
          await app.until(`!!__pill.the().row('thread', ${J(id)}) && !!document.querySelector('#th-title')`, 15_000);
          if (!asked.has(id)) {
            const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(id)}, text: ${J(ask)} }).answer`);
            if (!sent?.ok) failures.push(`${tag}: thread.send "${ask}": ${J(sent).slice(0, 300)}`);
            asked.add(id);
          }
          const wraps = `[...document.querySelectorAll('.th ${header} button.u-wrap')].filter((b) => b.getClientRects().length)`;
          await app.until(`${wraps}.length > 0`, 30_000);
          await wait(500);
          await app.run(`${wraps}.filter((b) => b.getAttribute('aria-pressed') !== 'true').forEach((b) => b.click())`);
          await app.until(`${wraps}.every((b) => b.getAttribute('aria-pressed') === 'true')`, 5_000);
          await app.run(`document.activeElement?.blur()`);
          await app.run(`[...document.querySelectorAll('.th ${header}')].find((h) => h.getClientRects().length)?.scrollIntoView({ block: 'center' })`);
          await wait(500);
        };
        const headCrop = (header) => async (file) => {
          const r = await app.run(`(() => { const h = [...document.querySelectorAll('.th ${header}')].find((h) => h.getClientRects().length); const r = h.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; })()`);
          const g = await app.send("Page.captureScreenshot", { format: "png", clip: { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: r.w + 16, height: r.h + 16, scale: 2 } });
          writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        };
        // The thread's reply: Wrap on in its block, measured and pictured the same way.
        if (T) {
          const HD = "[data-markdown=code-header]";
          await openReply(T, "Check the gateway logs", HD);
          check(`${tag}-thread`, await app.run(MEASURE(".th", HD, "thread")));
          await app.shot(join(out, `${tag}-thread-wrap-on.png`));
          await headCrop(HD)(`${tag}-thread-header.png`);
          // On a phone the phone's rule came after the shared Wrap-on rule and won the tie: no faithful "before" there.
          if (tablet) {
            await legacy([OLD.shared]);
            measures.push({ shot: `${tag}-thread-before`, rows: await app.run(MEASURE(".th", HD, "thread")) });
            await headCrop(HD)(`${tag}-thread-header-before.png`);
            await legacy(null);
          }
        }
        // A command block (Play): its Wrap and Copy are canvas.css's .cbhd .u-ib, not the markdown's.
        if (P) {
          const HD = ".cbk > .cbhd";
          await openReply(P, CANVAS_ASK, HD);
          check(`${tag}-play`, await app.run(MEASURE(".th", HD, "play")));
          await app.shot(join(out, `${tag}-play-wrap-on.png`));
          await headCrop(HD)(`${tag}-play-header.png`);
          if (tablet) {
            await legacy([OLD.play], DROP_PLAY);
            measures.push({ shot: `${tag}-play-before`, rows: await app.run(MEASURE(".th", HD, "play")) });
            await headCrop(HD)(`${tag}-play-header-before.png`);
            await legacy(null);
          }
          // Pressed under a finger (#41957 Review 2 R1): Wrap and Copy held down by CDP's forced :active, where the kit's
          // own .u-ib:active:not(:disabled) (unified.css) fills with the shorthand. The disc must stay 32 inside its
          // clear edge, and the press must show (Copy, clear at rest, takes the step).
          if (d.finger) {
            // Forced on the nodes one DOM.getDocument hands out, and cleared on those same ids: a second getDocument would
            // drop the front end's node bindings, and the press forced on the old ids would stay on.
            const force = async (classes) => {
              await app.send("DOM.enable", {});
              await app.send("CSS.enable", {});
              const { root } = await app.send("DOM.getDocument", { depth: 0 });
              const { nodeIds } = await app.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: `.th ${HD} button.u-wrap, .th ${HD} button.u-copy` });
              for (const nodeId of nodeIds) await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: classes });
              await wait(300);
              const clear = async () => {
                for (const nodeId of nodeIds) await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
                await wait(300);
              };
              return { n: nodeIds.length, clear };
            };
            const held = await force(["active"]);
            if (!held.n) failures.push(`${tag}-play-active: no Wrap or Copy to press`);
            const m = await app.run(MEASURE(".th", HD, "play-active"));
            check(`${tag}-play-active`, m);
            for (const row of m) {
              for (const k of ["wrap", "copy"]) {
                const b = row[k];
                if (b && b.clip !== "padding-box") failures.push(`${tag}-play-active ${k}: background-clip ${b.clip} while pressed, want padding-box`);
              }
              if (row.copy && /^rgba\(0, 0, 0, 0\)$|^transparent$/.test(row.copy.fill)) failures.push(`${tag}-play-active copy: no fill while pressed (the forced :active did not take)`);
            }
            await headCrop(HD)(`${tag}-play-header-active.png`);
            // Pressed, as it was (no clip said again above the kit's): the before of R1, on an iPad, where the kit's
            // .u-ib:active (0,3,0) outranked the coarse rule (0,2,0) on weight alone.
            if (tablet) {
              await legacy([OLD.play], DROP_PLAY);
              measures.push({ shot: `${tag}-play-active-before`, rows: await app.run(MEASURE(".th", HD, "play-active")) });
              await headCrop(HD)(`${tag}-play-header-active-before.png`);
              await legacy(null);
            }
            // Let go: the press cleared on the ids it was forced on, and seen gone (Copy, clear at rest, unfilled again).
            await held.clear();
            const released = await app.run(MEASURE(".th", HD, "play-released"));
            measures.push({ shot: `${tag}-play-released`, rows: released });
            if (!released.some((row) => row.copy)) failures.push(`${tag}-play-released: no Copy to read after the press was cleared`);
            for (const row of released) {
              if (row.copy && !/^rgba\(0, 0, 0, 0\)$|^transparent$/.test(row.copy.fill)) failures.push(`${tag}-play-released copy: still filled ${row.copy.fill} after the forced :active was cleared (the press stuck)`);
            }
          }
        }
      } catch (e) {
        notes.push(`${tag}: ${String(e?.message ?? e).slice(0, 300)}`);
        failures.push(`${tag}: step failed`);
        await app.shot(join(out, `${tag}-failed.png`)).catch(() => {});
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), J({ failures, notes, measures }, null, 2));
for (const s of measures) for (const r of s.rows) console.log(`${s.shot.padEnd(26)} ${r.where.padEnd(7)} phoneFrame=${r.phoneFrame} wrap=${r.wrap?.w}x${r.wrap?.h} b${r.wrap?.border} ${r.wrap?.clip} painted=${r.wrap?.painted} fill=${r.wrap?.fill} | copy=${r.copy?.w} b${r.copy?.border} ${r.copy?.clip} painted=${r.copy?.painted}`);
if (notes.length) console.log("notes:", notes.join("\n"));
if (failures.length) {
  console.error("FAIL:\n" + failures.join("\n"));
  process.exit(1);
}
console.log("ok: every finger-target Wrap/Copy disc paints 32px (wiki plain, wiki callout, thread, Play)");
