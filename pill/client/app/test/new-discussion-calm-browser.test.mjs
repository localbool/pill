// New discussion as one composition in the middle of the pane (design/new-start.css): what must not break it, and what it
// must give way to. A value shown once (a join command) is on screen while it is held, never a hidden stop for Tab; the
// sync's words and the live sessions' pill stand at the pane's end corner and leave the title centred,
// left to right and right to left; and a short window with chips on the draft keeps the title in the pane.
// The real app on a hub: a desktop with a mouse and an iPad under a finger. `CALM_SHOTS=<folder>` keeps pictures.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const SHOTS = process.env.CALM_SHOTS ?? "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const NEW = `!!document.querySelector('.app>.th.fresh>.cmp .comp')`;
const CALM = `!!document.querySelector('.app>.th.fresh[data-calm]')`;
const JOIN = "pill-node join https://hub.example/once#5ecret";
const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;

async function foldSidebar(app) {
  for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
    if (await app.run(`document.querySelector('.scr.app').classList.contains('sb-off')`)) return;
    await app.run(`(document.activeElement?.blur?.(), window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', bubbles: true, ...${J(mod)} })), true)`);
    await new Promise((r) => setTimeout(r, 350));
  }
  assert.ok(await app.run(`document.querySelector('.scr.app').classList.contains('sb-off')`), "the sidebar did not fold");
}

for (const [name, width, height, finger] of [["desktop", 1440, 900, false], ["iPad", 1194, 834, true]]) {
  test(`${name}: New discussion shows a value held once, and keeps its title centred beside the sync's words and the sessions' pill`, { timeout: 240_000 }, async (t) => {
    const app = await openApp({ width, height, hover: !finger, signal: t.signal });
    try {
      if (finger) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      }
      await app.until(`__pill.the().status.caughtUp`, 30_000);
      const project = app.world.projects[0];
      const thread = rows(app.hub, "thread").find((t) => t.project === project && t.state !== "archived").id;
      const goNew = async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "new" } })`);
        await app.until(NEW, 15_000);
      };

      // ---- a value shown once
      const TITLE = "Add the studio machine";
      cmd(app.hub, "ask.raise", { thread, title: TITLE, context: "The studio machine is ready to join.", parts: [{ id: "ok", kind: "approve", action: "Add the machine", does: "Makes its join command.", where: "Machines", undo: "Remove the machine." }] });
      const ask = rows(app.hub, "ask").find((a) => a.title === TITLE).id;
      // The yes is answered here as the hub answers one that made a join command; it never reaches the hub.
      await app.run(`(() => {
        const c = __pill.the(), send = c.send.bind(c);
        c.send = (n, a, o) => (/^ask\\.answer/.test(n) ? { id: c.newId('cmd_'), answer: Promise.resolve({ ok: true, output: { kind: 'enrollment', what: 'node', enrollment: 'enr_1', join: ${J(JOIN)} } }) } : send(n, a, o));
        return true;
      })()`);
      await goNew();
      await app.until(CALM, 5_000);
      await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } })`);
      const approve = `[...document.querySelectorAll('.main.akv .akb .acts > button')].find((b) => b.textContent.trim() === 'Approve')`;
      await app.until(`!!${approve}`, 20_000);
      await app.run(`(${approve}.click(), true)`);
      await new Promise((r) => setTimeout(r, 300));
      await goNew();
      await app.until(`!!document.querySelector('.th.fresh .once')`, 5_000);
      // The answer's own toast (Undo) stands in the window's corner for its few seconds, as on every screen: put away, so
      // that what is asked below is whether anything of this screen's covers the value.
      await app.run(`__pill.toasts.dismissAll().then(() => true)`);
      await app.until(`!document.querySelector('.u-toasts .u-toast-item')`, 5_000);
      const held = await app.run(`${frames}.then(() => {
        const box = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
        const once = document.querySelector('.th.fresh .once');
        const seen = (e) => { const r = e.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return at && (e === at || e.contains(at)) ? '' : \`\${e.getAttribute('aria-label') ?? e.textContent} under \${at?.tagName}.\${at?.getAttribute('class')}\`; };
        return { calm: ${CALM}, says: once.textContent, once: box(once), msgs: box(once.closest('.msgs')), buttons: [...once.querySelectorAll('button')].map(seen) };
      })`);
      if (SHOTS) await app.shot(join(SHOTS, `${name}-once.png`));
      assert.equal(held.calm, false, `not the bare composition ${J(held)}`);
      assert.ok(held.says.includes(JOIN), J(held));
      assert.ok(held.once.bottom - held.once.top > 40 && held.once.top >= held.msgs.top - 1 && held.once.bottom <= held.msgs.bottom + 1, `whole on screen ${J(held)}`);
      assert.ok(held.buttons.length >= 2 && held.buttons.every((b) => b === ""), `Copy and Done under the pointer, never hidden stops ${J(held)}`);
      await app.run(`(document.querySelector('.th.fresh .once .once-h .ib').click(), true)`);
      await app.until(`!document.querySelector('.th.fresh .once') && ${CALM}`, 5_000);

      // ---- the sync's words and the sessions' pill
      await foldSidebar(app);
      const at = () => app.run(`${frames}.then(() => {
        const box = (e) => { if (!e || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
        const th = document.querySelector('.app>.th.fresh');
        return { pane: box(th), title: box(th.querySelector('.nt-who')), words: box(th.querySelector('.thh>.sy-st')), pill: box(th.querySelector('.thh .scp')), back: th.querySelectorAll('.thh>.ib.bk').length };
      })`);
      const apart = (a, b) => !a || !b || a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
      const sync = (p) => app.run(`window.__pill.showSync(${J(p)}).then(() => true)`);
      const SYNCING = { phase: "history", initial: false, rows: 6512, totalRows: 10175 };
      for (const dir of ["ltr", "rtl"]) {
        await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
        for (const [what, words, pill] of [["settled", false, false], ["syncing", true, false], ["a session", false, true], ["both", true, true]]) {
          const where = `${name} ${dir} ${what}`;
          await sync(words ? SYNCING : null);
          await app.run(pill ? `__pill.sessions.fixture("ios", { thread: ${J(thread)}, other: ${J(thread)}, frames: 4 }).then(() => true)` : `__pill.sessions.clear().then(() => true)`);
          await app.until(`(!!document.querySelector('.th.fresh>.thh>.sy-st:not([hidden])')) === ${words} && (!!document.querySelector('.th.fresh>.thh .scp')) === ${pill}`, 10_000).catch(async () => assert.fail(`${where}: ${J(await at())}`));
          await new Promise((r) => setTimeout(r, 400));
          const m = await at();
          if (SHOTS) await app.shot(join(SHOTS, `${name}-${dir}-${what.replace(" ", "-")}.png`));
          assert.ok(Math.abs((m.title.left + m.title.right) / 2 - (m.pane.left + m.pane.right) / 2) <= 1.5, `${where}: the title centred ${J(m)}`);
          for (const [k, b] of [["words", m.words], ["pill", m.pill]]) {
            if (!b) continue;
            const end = dir === "rtl" ? b.left - m.pane.left : m.pane.right - b.right;
            assert.ok(end >= 8 && end <= 24, `${where}: the ${k} at the pane's end ${J(m)}`);
            assert.ok(b.top >= m.pane.top && b.bottom <= m.pane.top + 110, `${where}: the ${k} at the pane's top ${J(m)}`);
            assert.ok(apart(b, m.title), `${where}: the ${k} over nothing ${J(m)}`);
          }
          assert.equal(m.back, 0, `${where}: no Back of its own, the sidebar folded (#53300)`);
          assert.ok(apart(m.words, m.pill), `${where}: the words clear of the pill ${J(m)}`);
        }
      }
      await app.run(`(document.documentElement.removeAttribute('dir'), true)`);
      await sync(null);
      await app.run(`__pill.sessions.clear().then(() => true)`);

      // ---- a short window, chips on a long draft
      if (!finger) {
        const some = rows(app.hub, "thread").filter((t) => t.state !== "archived").slice(0, 12);
        assert.ok(some.length >= 6, "threads to refer to");
        for (const t of some) await app.run(`__pill.drafts.ref(${J(`new:${project}`)}, { kind: 'thread', id: ${J(t.id)}, title: ${J(`${t.title || "A thread"} and what it came to in the end`)} })`);
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 330, deviceScaleFactor: 0, mobile: false });
        await app.until(`${CALM} && !!document.querySelector('.th.fresh>.cmp>.acs')`, 10_000);
        await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); t.value = Array(12).fill('A line of the draft').join('\\n'); t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
        await new Promise((r) => setTimeout(r, 400));
        const m = await app.run(`(() => { const y = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.top, r.bottom]; }; return { pane: y('.app>.th.fresh'), title: y('#nt-t'), strip: y('.th.fresh>.cmp>.acs'), box: y('.th.fresh>.cmp .comp') }; })()`);
        if (SHOTS) await app.shot(join(SHOTS, `${name}-short-chips.png`));
        assert.ok(m.title[0] >= m.pane[0] - 0.5, `the title in the pane ${J(m)}`);
        assert.ok(m.box[1] <= m.pane[1] + 0.5, `the box in the pane ${J(m)}`);
        assert.ok(m.strip[1] - m.strip[0] >= 32, `the chips keep a row ${J(m)}`);
      }
    } finally {
      await app.close();
    }
  });
}
