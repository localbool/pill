// The hands on a project's redesigned Overview where the browser or someone else gets in the way, and what the page shows of
// them: a row let go the moment it arrives, an outcome closed while it is held, two that share a rank, one put off for later
// dragged by a finger, a second press on Resume; where the keyboard is, which row a menu is for, and what fades under the bar.
// Each step on its own, against a real hub.
//
//   CHROME=… node --test test/project-overview-v2-hands.test.mjs   (needs pill/target/release/pill-hub and a vite build)

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { media } from "./high-contrast-forced-colors-shots.mjs";
import { drag, finger, frame, mouse, point, press, settle, sleep } from "./outcome-ledger-hands.mjs";
import { cmd, outcomesWorld, rows } from "./outcome-ledger-world.mjs";

process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "project_overview_v2" });
const J = JSON.stringify;
const LI = (id) => `.led li[data-row-id="${id}"]`;
const RANKED = `[...document.querySelectorAll('.led li[data-ranked]')].map((li) => li.dataset.rowId)`;
const DESKTOP = { width: 1440, height: 900, finger: false };

test("hands on a project's Overview", { timeout: 900_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const { project, later } = await outcomesWorld(app.hub, { open: 16, loose: 3, now: app.port });
    const order = () => app.run(RANKED);
    const byRank = (a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.created_rev - b.created_rev);
    const onHub = async () => (await rows(app.hub, "outcome")).filter((o) => o.project === project && !o.parent && o.state === "open").sort(byRank).map((o) => o.id);
    const moved = (list, id, to) => (list = list.filter((x) => x !== id), list.splice(to, 0, id), list);
    const style = (sel, prop, pseudo = null) => app.run(`getComputedStyle(document.querySelector(${J(sel)}), ${J(pseudo)}).getPropertyValue(${J(prop)})`);
    const toPage = async () => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
      await app.until(`document.querySelectorAll('.led li[data-ranked]').length >= 14 && document.querySelectorAll('.nb .gl-r').length > 0`, 20_000);
      await app.run(`(document.querySelector('.po > .pj-gl').scrollTop = 0, document.activeElement?.blur?.(), true)`);
      await sleep(150);
    };
    await frame(app, DESKTOP);
    await toPage();

    await t.test("a row let go the moment it arrives stays where it is", async () => {
      for (let i = 0; i < 3; i++) {
        const was = await order(), id = was[6];
        const from = await point(app, LI(id), 0.4), to = await point(app, LI(was[1]), 0.4);
        // One move over the place, which slides the row under the pointer, and no other before it is let go.
        await drag(app, from, [{ x: to.x, y: to.y - 8 }]);
        const want = moved(was, id, 1);
        assert.deepEqual(await order(), want, `drawn, time ${i + 1}`);
        assert.ok(await settle(async () => J(await onHub()) === J(want)), "on the hub");
      }
    });

    await t.test("an outcome closed by someone else while it is held: nothing is held any more, and the keys go on", async () => {
      const made = (await cmd(app.hub, "outcome.create", { project, title: "Closed while it is held" })).result.output.row.id;
      await app.until(`!!document.querySelector(${J(LI(made))})`, 10_000);
      await app.run(`(document.querySelector(${J(LI(made))}).scrollIntoView({ block: 'center' }), true)`);
      await sleep(200);
      const from = await point(app, LI(made), 0.4), data = { items: [{ mimeType: "text/plain", data: "x" }], files: [], dragOperationsMask: 19 };
      await app.send("Input.setInterceptDrags", { enabled: true });
      await mouse(app, "mouseMoved", from);
      await mouse(app, "mousePressed", from, { button: "left", buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 6; i++) await mouse(app, "mouseMoved", { x: from.x + 3 * i, y: from.y + i }, { button: "left", buttons: 1 }), await sleep(16);
      await app.until(`document.documentElement.dataset.dragging === 'ref'`, 3_000);
      const up = { x: from.x, y: from.y - 90 };
      for (const type of ["dragEnter", "dragOver"]) await app.send("Input.dispatchDragEvent", { type, ...up, data });
      assert.equal(await app.run(`document.querySelector('.led li.lift')?.dataset.rowId`), made, "held");
      await cmd(app.hub, "outcome.close", { outcome: made });
      await app.until(`!document.querySelector(${J(LI(made))}) || !document.querySelector(${J(LI(made))}).matches('[data-ranked]')`, 10_000);
      await sleep(200);
      assert.deepEqual(await app.run(`[document.documentElement.dataset.dragging ?? null, !!document.querySelector('.led li.lift')]`), [null, false]);
      await app.send("Input.dispatchDragEvent", { type: "dragCancel", ...up, data }).catch(() => {});
      await mouse(app, "mouseReleased", up, { button: "left", buttons: 0, clickCount: 1 });
      await app.send("Input.setInterceptDrags", { enabled: false });
      const was = await order();
      await app.run(`(document.querySelector(${J(`${LI(was[3])} .led-grip`)}).focus(), true)`);
      await press(app, "ArrowUp");
      assert.deepEqual(await order(), moved(was, was[3], 2), "the keys on a handle move it");
      assert.ok(await settle(async () => J(await onHub()) === J(moved(was, was[3], 2))));
    });

    await t.test("two outcomes that share a rank stand in the order they were made, and are put in order as any two are", async () => {
      const list = (await rows(app.hub, "outcome")).filter((o) => o.project === project && !o.parent && o.state === "open").sort(byRank);
      const [a, b] = [list[4], list[8]];
      await cmd(app.hub, "outcome.rank", { outcome: b.id, rank: a.rank });
      const tied = (await rows(app.hub, "outcome")).filter((o) => [a.id, b.id].includes(o.id));
      assert.equal(new Set(tied.map((o) => o.rank)).size, 1, "they share it");
      const want = await onHub();
      assert.ok(await settle(async () => J(await order()) === J(want)), "drawn as the hub has them");
      const [first, second] = want.filter((id) => [a.id, b.id].includes(id));
      assert.equal(want.indexOf(second), want.indexOf(first) + 1, "beside each other");
      // The second above the first, by the keys; then back, by the mouse.
      await app.run(`(document.querySelector(${J(`${LI(second)} .led-grip`)}).focus(), true)`);
      await press(app, "ArrowUp");
      const up = moved(want, second, want.indexOf(first));
      assert.deepEqual(await order(), up);
      assert.ok(await settle(async () => J(await onHub()) === J(up)), `on the hub: ${J(await onHub())}`);
      await sleep(600);
      assert.deepEqual(await order(), up, "and so it stays");
      const from = await point(app, LI(first), 0.4), over = await point(app, LI(second), 0.4);
      await drag(app, from, [{ x: over.x, y: over.y - 8 }]);
      assert.deepEqual(await order(), want);
      assert.ok(await settle(async () => J(await onHub()) === J(want)), "and back");
    });

    await t.test("the outcomes stand at one height whatever list is open over them", async () => {
      await toPage();
      const tops = [];
      for (const k of ["Waiting on you", "Working now", "Notices"]) {
        await app.run(`([...document.querySelectorAll('.nb-seg button')].find((b) => b.getAttribute('aria-label').startsWith(${J(k)})).click(), true)`);
        await sleep(150);
        tops.push(await app.run(`document.querySelector('.led li').getBoundingClientRect().top`));
      }
      console.log(`first outcome at ${tops}`);
      assert.ok(Math.max(...tops) - Math.min(...tops) < 1, `${tops}`);
    });

    await t.test("what is under the bar fades out, once there is any", async () => {
      const mask = () => style(".po > .pj-gl", "mask-image");
      const rest = await mask();
      await app.run(`(document.querySelector('.po > .pj-gl').scrollTop = 200, true)`);
      await app.until(`document.querySelector('.po > .pj-gl').dataset.under === '1'`, 2_000);
      assert.notEqual(await mask(), rest);
      assert.match(await mask(), /rgba\(0, 0, 0, 0\)( 0(px|%))?, (rgb\(0, 0, 0\)|#000) 24px/);
      await app.run(`(document.querySelector('.po > .pj-gl').scrollTop = 0, true)`);
      await app.until(`document.querySelector('.po > .pj-gl').dataset.under === undefined`, 2_000);
      assert.equal(await mask(), rest);
    });

    await t.test("where the keyboard is shows: a step in tone, and in High Contrast a ring round the whole row", async () => {
      await toPage();
      await mouse(app, "mouseMoved", { x: 1430, y: 890 });
      const id = (await order())[4], clear = "rgba(0, 0, 0, 0)";
      const at = { name: `${LI(id)} .led-go`, grip: `${LI(id)} .led-grip`, copy: `${LI(id)} .led-c`, fold: ".led-fold", project: ".pjl > a" };
      /** Focused as the keyboard does it: a key pressed first, so the browser says it is one. */
      const focus = async (sel) => (await press(app, "ArrowDown"), app.run(`(document.querySelector(${J(sel)}).focus({ focusVisible: true }), document.querySelector(${J(sel)}).matches(':focus-visible'))`));
      await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "wiki" } }), true)`);
      await app.until(`!document.querySelector('.po') && !!document.querySelector('.pjl > a')`, 10_000);
      assert.equal(await style(at.project, "background-color"), clear);
      assert.ok(await focus(at.project));
      assert.notEqual(await style(at.project, "background-color"), clear, "the project's name");
      await toPage();
      assert.equal(await style(LI(id), "background-color"), clear);
      assert.ok(await focus(at.name));
      assert.notEqual(await style(LI(id), "background-color"), clear, "the row its name is focused in");
      for (const k of ["grip", "copy", "fold"]) {
        await app.run(`(document.activeElement.blur(), true)`);
        const was = await style(at[k], "background-color");
        assert.ok(await focus(at[k]), k);
        assert.ok(await settle(async () => (await style(at[k], "background-color")) !== was, 1_000), `${k}: a fill of its own`);
      }
      await app.send("Emulation.setEmulatedMedia", { features: media({ finger: false, mode: "ink", forced: true }) });
      assert.ok(await focus(at.name));
      assert.deepEqual([await style(LI(id), "outline-style"), await style(LI(id), "outline-width"), await style(LI(id), "outline-offset"), await style(at.name, "outline-style")], ["solid", "2px", "-2px", "none"], "round the row, inside it, and nothing cut off round the words");
      for (const k of ["grip", "copy", "fold", "project"]) assert.deepEqual([await focus(at[k]), await style(at[k], "outline-style"), await style(at[k], "outline-width")], [true, "solid", "2px"], k);
      await frame(app, DESKTOP);
    });

    await t.test("the row a Move menu is for stays filled while it is open", async () => {
      await toPage();
      const id = (await order())[5], grip = `${LI(id)} .led-grip`;
      const said = () => app.run(`document.querySelector(${J(grip)}).getAttribute('aria-expanded')`);
      assert.equal(await said(), "false");
      const g = await point(app, grip);
      await mouse(app, "mouseMoved", g);
      await mouse(app, "mousePressed", g, { button: "left", buttons: 1, clickCount: 1 });
      await mouse(app, "mouseReleased", g, { button: "left", buttons: 0, clickCount: 1 });
      await app.until(`!!document.querySelector('.u-menu:popover-open .u-menu-i')`, 5_000);
      await mouse(app, "mouseMoved", await point(app, ".u-menu:popover-open .u-menu-i:last-child"));
      assert.equal(await said(), "true");
      assert.notEqual(await style(LI(id), "background-color"), "rgba(0, 0, 0, 0)");
      await press(app, "Escape");
      assert.ok(await settle(async () => (await said()) === "false", 3_000), "and no more once it is closed");
    });

    await t.test("Resume pressed twice asks once, and says nothing went wrong", async () => {
      await cmd(app.hub, "project.pause", { project, reason: "" });
      await app.until(`!!document.querySelector('.po-off button')`, 10_000);
      await app.run(`(() => { const p = __pill.the(), send = p.send.bind(p); window.__asked = []; p.send = (name, args, opts) => (name.startsWith('project.') && __asked.push(name), send(name, args, opts)); const b = document.querySelector('.po-off button'); b.click(); b.click(); return true; })()`);
      await app.until(`!document.querySelector('.po-off')`, 10_000);
      await sleep(500);
      assert.deepEqual(await app.run(`[window.__asked, document.querySelectorAll('.u-toasts .u-toast-in').length]`), [["project.resume"], 0]);
    });

    await t.test("an iPad's finger drags one put off for later into the message, and puts nothing in order", async () => {
      await frame(app, { width: 834, height: 1194, finger: true });
      await toPage();
      const was = await order();
      await app.run(`(document.querySelector(${J(LI(later[0]))}).scrollIntoView({ block: 'center' }), true)`);
      await sleep(300);
      const chips = `document.querySelectorAll('form.comp .ich[data-kind=outcome]').length`, had = await app.run(chips);
      await finger(app, await point(app, `${LI(later[0])} .led-go`, 0.3), await point(app, "form.comp", 0.5), { hold: 600, steps: 16 });
      assert.ok(await settle(async () => (await app.run(chips)) === had + 1, 5_000), "attached to the message");
      assert.deepEqual(await order(), was);
      assert.deepEqual(await onHub(), was);
      await frame(app, DESKTOP);
    });
  } finally {
    await app.close();
  }
});
