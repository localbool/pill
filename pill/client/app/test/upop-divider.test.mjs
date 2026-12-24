// A menu's divider (`.upop .mi.sep`, app.css) stands in the margin above its row, never inside it, so the row under it
// keeps the height of every other row and its words on its middle. Once a top padding of its own squeezed it. The rule's
// own numbers are upop-tone-step.test.mjs's; here the sidebar's project menu and a thread row's `···` menu are measured
// on the real app, and stand their groups the same way apart.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;

const MENU = `document.querySelector('.upop:popover-open, .upop[data-expanded]')`;
/** The open menu's first divided row beside its plain ones: heights, words off the middle, the gap over it and its rule. */
const measure = `(() => {
  const items = [...${MENU}.querySelectorAll('.mi')];
  const sep = items.find((i) => i.classList.contains('sep'));
  const plain = items.filter((i) => !i.classList.contains('sep'));
  const mid = (el) => { const r = el.getBoundingClientRect(); const t = document.createRange(); t.selectNodeContents(el); const w = [...t.getClientRects()].find((x) => x.height > 0); return { h: Math.round(r.height * 10) / 10, off: w ? Math.round(((w.top + w.bottom) / 2 - (r.top + r.bottom) / 2) * 10) / 10 : null, top: r.top }; };
  const s = mid(sep);
  const above = items[items.indexOf(sep) - 1].getBoundingClientRect().bottom;
  const rule = getComputedStyle(sep, '::before');
  return { sep: s, plain: plain.map(mid), gap: Math.round((s.top - above) * 10) / 10, rule: { top: parseFloat(rule.top), h: parseFloat(rule.height) } };
})()`;
const holds = (what, m) => {
  const other = m.plain.at(-1);
  assert.equal(m.sep.h, other.h, `${what}: the divider's row as tall as the rest: ${J(m)}`);
  assert.ok(Math.abs(m.sep.off - other.off) <= 0.5, `${what}: its words on its middle, as the rest's: ${J(m)}`);
  assert.ok(-m.rule.top >= m.rule.h && -m.rule.top <= m.gap, `${what}: the rule in the margin above it, in neither row: ${J(m)}`);
};

test("desktop: a divided row is as tall as the rest, its words on its middle, in the project menu and a row's `···` menu, one gap in both", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  /** Real mouse input, as a person's: moved to an element's middle, and pressed there. */
  const at = (el) => app.run(`(() => { const r = (${el}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const send = (type, [x, y]) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
  const click = async (el) => {
    const p = await at(el);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send(type, p);
  };
  try {
    const project = app.world.projects[0];
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    const trigger = `document.querySelector('.pj button[aria-label$=" menu"]')`;
    await app.until(`!!${trigger}`, 20_000);
    await click(trigger);
    await app.until(`!!${MENU}?.querySelector('.mi.sep')`, 5000);
    const head = await app.run(measure);
    holds("the project menu", head);
    for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.until(`!${MENU}`, 5000);

    const row = `document.querySelector('.col section[aria-label=Discussions] li.trw[data-thread-id]')`;
    await app.until(`!!${row}`, 20_000);
    await send("mouseMoved", await at(`${row}.querySelector(':scope > .row')`));
    const more = `${row}.querySelector(':scope > .ra > .row-more')`;
    await app.until(`!!${more}?.checkVisibility()`, 5000);
    await click(more);
    await app.until(`!!${MENU}?.matches('.rmn') && !!${MENU}.querySelector('.mi.sep')`, 5000);
    const own = await app.run(measure);
    holds("a row's menu", own);
    assert.equal(own.gap, head.gap, `the same gap in both menus: ${J({ own, head })}`);
    assert.equal(own.rule.top, head.rule.top, `the rule at the same height in it: ${J({ own, head })}`);
  } finally {
    await app.close();
  }
});
