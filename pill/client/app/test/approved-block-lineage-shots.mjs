// Pictures for the Layer 3 visual audit of board waves/active #19083: an Approved contact's page with Block beside
// Remove at the foot of Settings (nothing above Settings | Chat), Remove's confirmation, a blocked contact's Unblock
// beside its notice, your own page (none of Block, Unblock, Remove); and a thread's Lineage with "Started from here" in
// two groups, Running and then Idle (the panel beside at 1440, over the pane at 834, the pushed screen at 390). At a
// computer's 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a finger, in Ink (dark) and Paper
// (light). On the last mode, focus is put on a Running row and the row then made to leave: its thread interrupted (it
// goes Idle) and archived (it goes), and where focus landed is read (m1). Each picture's page is read for what it must
// and must not hold, and for sideways overflow: anything found is noted in notes.json and the script exits 1. A step
// that fails is noted and its picture taken as the screen stands.
// Beside each PNG, a compact WebP of the same frame at one CSS pixel a pixel (`webp/`, quality 60 and 40), small enough
// to hand off from a sandbox that keeps only its job's printed output. `SHOTS_DEVICES=desktop,phone` takes only those.
// CHROME=… node test/approved-block-lineage-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { contactWikis } from "../demo/seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub) => (name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const hubRows = (hub) => (kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const out = resolve(process.argv[2] ?? "approved-block-lineage-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];
/** The model nothing serves (demo/realistic.mjs): a thread sent a message on it waits in the queue, so it is live. */
const UNSERVED = "Opus 5.5";

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !ONLY.length || ONLY.includes(d.name));
mkdirSync(join(out, "webp"), { recursive: true });

const OVERFLOW = `(() => { const d = document.documentElement; const bad = []; if (d.scrollWidth > innerWidth + 1) bad.push('page ' + d.scrollWidth + '>' + innerWidth); for (const e of document.querySelectorAll('.asx .adp, .lnb, .lnp-bd, .lns-bd')) if (e.scrollWidth > e.clientWidth + 1) bad.push(e.className + ' ' + e.scrollWidth + '>' + e.clientWidth); return bad; })()`;
const BUTTONS = (scope) => `[...document.querySelectorAll(${J(scope)})].map((b) => b.textContent.trim())`;

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  const cmd = hubCmd(app.hub);
  const rows = hubRows(app.hub);
  const ids = contactWikis({ cmd: (n, a) => cmd(n, a), rows });
  if (!ids) notes.push(`${d.name}: contacts not seeded`);

  // A thread that started six: two waiting in the queue (Running), three idle (Idle) and one settled (archived, so not
  // listed). Started one after another, so their start order reads in the rows.
  const start = (args) => {
    const o = cmd("thread.create", args);
    const id = madeId(o);
    if (!id) notes.push(`${d.name}: thread.create refused: ${J(o).slice(0, 240)}`);
    return id;
  };
  const parent = start({ title: "Ship the billing export" });
  const kids = [
    ["Draft the CSV schema", "idle"],
    ["Backfill last quarter's invoices", "queued"],
    ["Check the totals against Stripe", "settled"],
    ["Review the export PR", "idle"],
    ["Load test the export job", "queued"],
    ["Write the release note", "idle"],
  ];
  for (const [title, want] of kids) {
    if (!parent) break;
    const id = start({ title, parent: { thread: parent, as: "helper" }, ...(want === "queued" ? { harness: "claude-code", model: UNSERVED } : {}) });
    if (!id) continue;
    if (want === "queued") cmd("thread.send", { thread: id, text: `${title}.` });
    if (want === "settled") cmd("thread.archive", { thread: id });
    await wait(60);
  }
  await wait(1500);
  const states = rows("thread").filter((t) => t.parent?.thread === parent).map((t) => `${t.title}: ${t.state}`);
  notes.push(`${d.name} lineage seed: ${states.join(", ")}`);

  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${d.name} ${what}: ${String(e?.message ?? e).slice(0, 240)}`);
    }
  };
  const shot = async (name, mode, checks = []) => {
    await wait(500);
    const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${name}.png`;
    await app.shot(join(out, file));
    for (const quality of [60, 40]) {
      const g = await app.send("Page.captureScreenshot", { format: "webp", quality, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: 0.5 } });
      writeFileSync(join(out, "webp", file.replace(/\.png$/, `.q${quality}.webp`)), Buffer.from(g.data, "base64"));
    }
    const found = [...(await app.run(OVERFLOW)).map((x) => `overflow: ${x}`)];
    for (const [what, expr] of checks) if (!(await app.run(expr))) found.push(what);
    screens.push({ file, hash: await app.run("location.hash"), found });
    if (found.length) notes.push(`${file}: ${found.join("; ")}`);
  };
  const go = async (place, ready) => {
    await app.run(`__pill.go(${J(place)})`);
    await app.until(ready, 20_000);
    await wait(600);
  };
  const approved = (sel) => ({ project: null, screen: { kind: "assistant", tab: "approved", sel } });
  const into = (sel) => app.run(`document.querySelector(${J(sel)})?.scrollIntoView({ block: "center" })`);
  const DETAIL = `!!document.querySelector('.asx .adh')`;
  // Nothing of Block above Settings | Chat: every [data-sec=block] and Block button comes after the view switch.
  const NOTHING_ABOVE = `(() => { const seg = document.querySelector('.asx .adp .aviewh'); if (!seg) return false; return [...document.querySelectorAll('.asx .adp [data-sec=block], .asx .adp button.bad')].every((e) => seg.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING); })()`;
  const BESIDE = `(() => { const row = [...document.querySelectorAll('.asx .adp .aacts')].find((r) => [...r.children].some((b) => b.textContent.trim() === 'Remove')); return !!row && ${BUTTONS(".asx .adp .aacts[data-sec=block] > button")}.join('|') === 'Block|Remove' && row.matches('[data-sec=block]'); })()`;
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });

      if (ids) {
        // 1. A Trusted contact: the top flows from Channels and Wiki straight into Settings | Chat.
        await tryStep(`${mode} unblocked top`, async () => {
          await go(approved(ids.trusted), `${DETAIL} && !!document.querySelector('.asx .adp .aviewh')`);
          await into(".asx .adp .aviewh");
          await shot("01-approved-top", mode, [["no Block above Settings | Chat", NOTHING_ABOVE]]);
        });
        // 2. Its foot: Block beside Remove, under Changes.
        await tryStep(`${mode} unblocked foot`, async () => {
          await into(`.asx .adp button[aria-label="Remove Noor"]`);
          await shot("02-approved-block-beside-remove", mode, [["Block beside Remove", BESIDE], ["nothing above", NOTHING_ABOVE]]);
        });
        // 3. Remove asks once more, in place of the row.
        await tryStep(`${mode} remove confirm`, async () => {
          await app.run(`document.querySelector('.asx .adp button[aria-label="Remove Noor"]')?.click()`);
          await app.until(`!!document.querySelector('.asx .adp .arm .arw')`, 10_000);
          await into(".asx .adp .arm");
          await shot("03-approved-remove-confirm", mode, [["Remove contact and Cancel", `${BUTTONS(".asx .adp .arm button")}.join('|') === 'Remove contact|Cancel'`], ["no Block while confirming", `!document.querySelector('.asx .adp button.bad:not(.arm button)') || ${BUTTONS(".asx .adp button.bad")}.every((t) => t === 'Remove contact')`]]);
          await app.run(`[...document.querySelectorAll('.asx .adp .arm button')].find((b) => b.textContent.trim() === 'Cancel')?.click()`);
          await app.until(`!document.querySelector('.asx .adp .arm')`, 10_000);
        });
        // 4. A blocked contact: Unblock with its notice, no Settings | Chat, Remove at the foot.
        await tryStep(`${mode} blocked`, async () => {
          cmd("assistant.contact.block", { contact: ids.readOnly });
          try {
            await go(approved(ids.readOnly), `${DETAIL} && !!document.querySelector('.asx .adp .alocked')`);
            await into(".asx .adp .alocked");
            await shot("04-approved-blocked-unblock", mode, [
              ["Unblock beside the notice", `!!document.querySelector('.asx .adp [data-sec=block] .alocked') && ${BUTTONS(".asx .adp [data-sec=block] .aacts button")}.join('|') === 'Unblock'`],
              ["no Settings | Chat", `!document.querySelector('.asx .adp .aviewh')`],
              ["no Block", `!${BUTTONS(".asx .adp button")}.includes('Block')`],
              ["Remove at the foot", `!!document.querySelector('.asx .adp button[aria-label="Remove Jordan Lee"]')`],
            ]);
          } finally {
            cmd("assistant.contact.set_tier", { contact: ids.readOnly, access: { tier: "read_only" } });
          }
        });
        // 5. Your own page: none of Block, Unblock, Remove.
        await tryStep(`${mode} owner`, async () => {
          await go(approved("you-0"), `${DETAIL} && !!document.querySelector('.asx .adp .aviewh')`);
          await app.run(`document.querySelector('.asx .adp')?.closest('[class*=scroll], .asx')?.scrollTo?.(0, 1e6)`);
          await into(".asx .adp > :last-child");
          await shot("05-approved-owner-foot", mode, [["none of Block, Unblock, Remove", `!${BUTTONS(".asx .adp button")}.some((t) => ['Block', 'Unblock', 'Remove'].includes(t))`]]);
        });
      }

      // 6. The lineage: Running (count 2), a hairline, Idle (count 3).
      if (parent)
        await tryStep(`${mode} lineage`, async () => {
          await go({ project: null, screen: { kind: "thread", id: parent, lineage: true } }, `document.querySelectorAll('.lnb-grp').length >= 1`);
          await wait(800);
          await shot("06-lineage-running-idle", mode, [
            ["Running then Idle", `[...document.querySelectorAll('.lnb-grp')].map((g) => g.dataset.group).join('|') === 'running|idle'`],
            // An archived thread is not in "Started from here" (as before the split): Running 2, Idle the rest drawn.
            ["Running counts 2", `document.querySelector('.lnb-grp[data-group=running] .lnb-gn')?.textContent.trim() === '2'`],
            ["each count its rows", `[...document.querySelectorAll('.lnb-grp')].every((g) => Number(g.querySelector('.lnb-gn').textContent) === g.querySelectorAll(':scope > .lnl > .lnr').length)`],
            ["Running rows live", `[...document.querySelectorAll('.lnb-grp[data-group=running] .lnr')].every((r) => ['running', 'queued', 'starting', 'stopping', 'stuck', 'waiting'].includes(r.dataset.state))`],
            // UX-35 (F2b): the live group's head says Running only while each of its rows runs; Active once one waits.
            ["live head says Running or Active by its rows", `(() => { const g = document.querySelector('.lnb-grp[data-group=running]'); const rows = [...g.querySelectorAll(':scope > .lnl > .lnr')]; const runs = rows.every((r) => ['running', 'starting', 'stopping'].includes(r.dataset.state)); return g.querySelector('.lnb-gh > span[id]')?.textContent.trim() === (runs ? 'Running' : 'Active'); })()`],
          ]);
        });

      // 7 and 8. Focus kept when its row leaves the page (m1), on the last mode only: the threads are changed for good.
      if (parent && mode === "paper")
        await tryStep(`${mode} lineage focus`, async () => {
          const RUN_ROW = `.lnb-grp[data-group=running] li.lnr > .lnr-r > a.lnr-b`;
          const focusFirst = async () => {
            const key = await app.run(`(() => { const a = document.querySelector(${J(RUN_ROW)}); if (!a) return null; a.focus(); return document.activeElement === a ? a.closest('li.lnr').dataset.key : null; })()`);
            if (!key) throw new Error("no Running row took focus");
            return key;
          };
          const onKey = (key) => `document.activeElement?.closest?.('li.lnr')?.dataset.key === ${J(key)}`;
          const onHead = (g) => `document.activeElement?.matches?.('.lnb-grp[data-group=${g}] > .lnb-gh') === true`;
          const NOT_BODY = `!!document.activeElement && document.activeElement !== document.body`;
          // 7. A Running row goes Idle: its thread interrupted. Its queued message starts a turn again at once, so it may come
          // straight back to Running: a watcher in the page notes, after each change settles, which group the row is drawn
          // in and where focus is. The row must be drawn in Idle at least once, and focus never left on the body.
          const moved = await focusFirst();
          await app.run(`(() => {
            const key = ${J(moved)};
            const log = (window.__lnbLog = []);
            let t;
            const note = () => {
              clearTimeout(t);
              t = setTimeout(() => {
                const li = document.querySelector('.lnb-grp li.lnr[data-key=' + JSON.stringify(key) + ']');
                const a = document.activeElement;
                log.push({ group: (li && li.closest('.lnb-grp') && li.closest('.lnb-grp').dataset.group) || null, body: !a || a === document.body, row: !!(a && a.closest && a.closest('li.lnr') && a.closest('li.lnr').dataset.key === key), head: !!(a && a.matches && a.matches('.lnb-gh')) });
              }, 60);
            };
            window.__lnbObs = new MutationObserver(note);
            // The lineage the focused row is in: on a phone a hidden panel's .lnb may come first in the page.
            const lnb = (document.activeElement && document.activeElement.closest && document.activeElement.closest('.lnb')) || document.querySelector('.lnb');
            window.__lnbObs.observe(lnb, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] });
            return true;
          })()`);
          const LOG = `(window.__lnbLog || [])`;
          let left = true;
          try {
            const said = cmd("thread.interrupt", { thread: moved.replace(/^thr:/, "") });
            notes.push(`focus probe: ${d.name} thread.interrupt ${moved}: ${J(said).slice(0, 160)}`);
            await app.until(`${LOG}.some((r) => r.group === 'idle')`, 15_000);
            await wait(1500);
          } catch (e) {
            left = false;
            notes.push(`focus probe skipped: ${d.name} ${moved} never drawn in Idle after thread.interrupt (${String(e?.message ?? e).slice(0, 160)})`);
          }
          notes.push(`focus probe: ${d.name} log ${J(await app.run(`${LOG}.map((r) => (r.group || '-') + ':' + (r.body ? 'BODY' : r.row ? 'row' : r.head ? 'head' : 'other')).join(' ')`)).slice(0, 300)}`);
          if (left)
            await shot("07-lineage-focus-running-to-idle", mode, [
              ["the row was drawn in Idle", `${LOG}.some((r) => r.group === 'idle')`],
              ["focus never left on the body, at any change", `${LOG}.length > 0 && ${LOG}.every((r) => !r.body)`],
              ["focus ends on the same row, else a group head", `${onKey(moved)} || document.activeElement?.matches?.('.lnb-gh') === true`],
              ["focus never on the body", NOT_BODY],
            ]);
          await app.run(`window.__lnbObs?.disconnect(), true`);
          // 8. A Running row goes: its thread archived. Focus on the first head still drawn (Idle's, once Running is empty).
          const gone = await focusFirst();
          cmd("thread.archive", { thread: gone.replace(/^thr:/, "") });
          await app.until(`!document.querySelector('li.lnr[data-key=${J(gone)}]')`, 15_000);
          await shot("08-lineage-focus-row-gone", mode, [
            ["focus on the first head still drawn", `document.querySelector('.lnb-grp[data-group=running]') ? ${onHead("running")} : ${onHead("idle")}`],
            ["focus never on the body", NOT_BODY],
          ]);
        });
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), JSON.stringify({ notes, screens }, null, 2));
console.log(JSON.stringify({ notes, shots: screens.length }, null, 2));
const failed = screens.some((s) => s.found.length) || notes.some((n) => !/lineage seed:|^focus probe:/.test(n));
process.exit(failed ? 1 : 0);
