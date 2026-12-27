// Unified UX wave U6-W1 (Wiki 1 to 3) in the real app, against a real hub: what `uux-wave6-w1-wiki.test.mjs` reads
// from the sources, mounted.
//   - The kit's Copy in a wiki page's code: exactly one `button.u-copy` named "Copy code" in each block's header, as the
//     page is first drawn, once the highlighter has drawn it again, after its words change and after a block goes;
//     a bare fence headed and named "Code"; pressing Copy answers in the button (or, where the browser refuses the
//     clipboard, with the kit's one failure toast) and never with a "Copied" toast.
//   - The cascade: a chip made from a hub link is not underlined; a callout's own title keeps the name's voice; a
//     to-do item has no marker while a plain list keeps its disc.
//   - The reading column: 760px, centred in the pane beside the list, filling it when the pane is narrower, and Edit
//     in the same column. On a phone: chips still 24px with their press area, a callout with no panel, no sideways
//     scroll.
//   - A callout's code (#46432 M2): its own Copy and Wrap, Wrap on standing out of the callout's code on a computer and
//     a phone, and Wrap and Copy hovered by a mouse at 1440px and at 390px (a narrow window with a mouse), Dark and Light.
//   - Solid's development runtime (`npm run dev`): the same page drawn, its Copy pressed and the page left, and nothing
//     halts (Review 1's P1: a Copy mounted as a root of nobody's inside a paint's effect callback).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HUB = resolve(APP, "../../target/release/pill-hub");
const q = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, q(args), "--data", hub], { maxBuffer: 64 << 20 }).toString());
const hubRead = (hub, name, args) => JSON.parse(execFileSync(HUB, ["read", name, q(args), "--data", hub], { maxBuffer: 64 << 20 }).toString()).result;

/** Solid's development-build diagnostics that throw, and the halt one thrown while drawing causes. */
const HALTS = /CLEANUP_IN_FORBIDDEN_SCOPE|PRIMITIVE_IN_EFFECT_CALLBACK|PRIMITIVE_IN_FORBIDDEN_SCOPE|REACTIVITY_HALTED/;

/** A page written whole, at whatever version it is at. */
function write(hub, project, slug, title, body) {
  let version = 0;
  try {
    version = hubRead(hub, "wiki.read", { project, slug })?.page?.version ?? 0;
  } catch {
    version = 0;
  }
  const w = hubCmd(hub, "wiki.write", { project, slug, title, summary: `${title}, for the test`, body, expected_version: version, change_summary: version ? "Changed" : "New page" });
  assert.equal(w.ok, true, q(w));
}

/** Opens a page and waits for its words. Its title is `#wk-dt`: the page's heading on a computer, the bar's name on a phone (Wiki 6). */
async function open(app, project, slug, title) {
  await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", slug: ${q(slug)} } })`);
  await app.until(`document.getElementById('wk-dt')?.textContent === ${q(title)} && !!document.querySelector('.wk .wk-body')`, 20_000);
}

const settle = (app, ms) => app.until(`new Promise((r) => setTimeout(() => r(true), ${ms}))`, ms + 5_000);

const TASK = "itm_01JD0000000000000000000001";
const JS = "```js\nconst answer = 42;\nconsole.log(answer);\n```";
const BARE = "```\nplain words, no language\n```";
const BODY = [
  "Words before the code.",
  "",
  JS,
  "",
  BARE,
  "",
  `See [The queue task](pill-ref://item/${TASK}) for the rest, and [[not-written-yet]].`,
  "",
  "> [!WARNING] Back up first",
  "> Then restore.",
  ">",
  "> ```sh",
  "> pill backup --all",
  "> ```",
  "",
  "- [ ] Write the plan",
  "- [x] Ship it",
  "",
  "- A plain item",
].join("\n");

/** Each code block's header: how many kit Copy buttons it holds, named "Copy code", and what the header and `pre` say. */
const BLOCKS = `[...document.querySelectorAll('.wk .wk-body [data-markdown="code-block"]')].map((b) => {
  const h = b.querySelector(':scope > [data-markdown="code-header"]');
  return {
    copies: h ? h.querySelectorAll('button.u-copy').length : -1,
    named: h ? h.querySelectorAll('button.u-copy[aria-label="Copy code"]').length : -1,
    renderers: b.querySelectorAll('button[data-code-action]').length,
    head: h?.firstElementChild?.textContent ?? null,
    pre: b.querySelector(':scope > pre')?.getAttribute('aria-label') ?? null,
    stop: b.querySelector(':scope > pre')?.getAttribute('tabindex') ?? null,
  };
})`;

/** The callout's code block's Wrap and Copy (the page's first callout). */
const CO_WRAP = `document.querySelector('.wk .wk-body .wk-co [data-markdown="code-block"] button.u-wrap')`;
const CO_COPY = `document.querySelector('.wk .wk-body .wk-co [data-markdown="code-block"] button.u-copy')`;
/** The page's own first code block's Copy, outside any callout. */
const PAGE_COPY = `[...document.querySelectorAll('.wk .wk-body [data-markdown="code-block"] button.u-copy')].find((b) => !b.closest('.wk-co'))`;
/** A button's painted fill beside its code block's, and whether the mouse is over it. */
const fillOf = (button) =>
  `(() => { const b = ${button}; return { fill: getComputedStyle(b).backgroundColor, block: getComputedStyle(b.closest('[data-markdown="code-block"]')).backgroundColor, hovered: b.matches(':hover') }; })()`;
const CLEAR = /rgba\(0, 0, 0, 0\)|transparent/;
/** A fill of its own, never its block's colour nor none: a disc that shows. */
function standsOut(got, where) {
  assert.doesNotMatch(got.fill, CLEAR, `${where}: has a fill: ${q(got)}`);
  assert.notEqual(got.fill, got.block, `${where}: stands out of its block: ${q(got)}`);
}

test("U6-W1 mounted: one kit Copy a code block across repaints, the cascade, and the 760px centred column", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const [project] = app.world.projects;
    write(app.hub, project, "frames", "Frames", BODY);
    await open(app, project, "frames", "Frames");
    await app.until(`document.querySelectorAll('.wk .wk-body [data-markdown="code-block"] button.u-copy').length === 3`, 20_000);

    step("each header holds the kit's one Copy code, and the renderer's own none");
    const first = await app.run(BLOCKS);
    assert.deepEqual(first, [
      { copies: 1, named: 1, renderers: 0, head: "js", pre: "Code, js", stop: "0" },
      { copies: 1, named: 1, renderers: 0, head: "Code", pre: "Code", stop: "0" },
      { copies: 1, named: 1, renderers: 0, head: "sh", pre: "Code, sh", stop: "0" },
    ]);

    step("after the highlighter draws the blocks again, still one each");
    await app.until(`!!document.querySelector('.wk .wk-body [data-markdown="code-block"] pre code [style]')`, 20_000).catch(() => null);
    await settle(app, 800);
    assert.deepEqual(await app.run(BLOCKS), first);

    step("pressing Copy answers in the button, never with a Copied toast");
    await app.run(`(document.querySelector('.wk .wk-body button.u-copy').click(), true)`);
    const answer = await app.until(
      `(() => { const b = document.querySelector('.wk .wk-body button.u-copy'); const t = document.querySelector('.u-toasts')?.textContent ?? ''; return b.hasAttribute('data-done') ? 'done' : t.includes('Copying did not work') ? 'failed' : null; })()`,
      5_000,
    );
    assert.ok(answer === "done" || answer === "failed", answer);
    if (answer === "done") assert.equal(await app.run(`document.querySelector('.wk .wk-body button.u-copy [role=status]')?.textContent`), "Copied");
    assert.equal(await app.run(`/(^|\\s)Copied(\\s|$)/.test(document.querySelector('.u-toasts')?.textContent ?? '')`), false);

    step("the words change around the blocks: still one each");
    write(app.hub, project, "frames", "Frames", BODY.replace("Words before the code.", "Words before the code, changed."));
    await app.until(`document.querySelector('.wk .wk-body')?.textContent.includes('changed.')`, 20_000);
    await settle(app, 500);
    assert.deepEqual(await app.run(BLOCKS), first);

    step("Wrap on: the first block's pre leaves the tab order, still named, through a repaint; off, a tab stop again (#39198 n1)");
    const WRAP = `document.querySelector('.wk .wk-body [data-markdown="code-block"] button.u-wrap')`;
    await app.run(`(${WRAP}.click(), true)`);
    await app.until(`${WRAP}.getAttribute('aria-pressed') === 'true'`, 5_000);
    // On, it reads against its block: a page's code is the panel, and a disc of the root's step would be its own colour (#46133).
    const onFill = await app.run(`[getComputedStyle(${WRAP}).backgroundColor, getComputedStyle(${WRAP}.closest('[data-markdown="code-block"]')).backgroundColor]`);
    assert.notEqual(onFill[0], onFill[1], `Wrap on stands out of its block: ${q(onFill)}`);
    assert.doesNotMatch(onFill[0], /rgba\(0, 0, 0, 0\)|transparent/, `Wrap on has a fill: ${q(onFill)}`);
    const wrapped = [{ ...first[0], stop: null }, ...first.slice(1)];
    assert.deepEqual(await app.run(BLOCKS), wrapped);
    write(app.hub, project, "frames", "Frames", BODY.replace("Words before the code.", "Words before the code, wrapped."));
    await app.until(`document.querySelector('.wk .wk-body')?.textContent.includes('wrapped.')`, 20_000);
    await settle(app, 500);
    assert.deepEqual(await app.run(BLOCKS), wrapped);
    await app.run(`(${WRAP}.click(), true)`);
    await app.until(`${WRAP}.getAttribute('aria-pressed') === 'false'`, 5_000);
    assert.deepEqual(await app.run(BLOCKS), first);

    step("a callout's code: Wrap on stands out of it, the callout's code being on the step (#46432 M2)");
    await app.run(`(${CO_WRAP}.click(), true)`);
    await app.until(`${CO_WRAP}.getAttribute('aria-pressed') === 'true'`, 5_000);
    standsOut(await app.run(fillOf(CO_WRAP)), "a callout's Wrap on, 1440px");
    assert.deepEqual(await app.run(BLOCKS), [...first.slice(0, 2), { ...first[2], stop: null }]);
    await app.run(`(${CO_WRAP}.click(), true)`);
    await app.until(`${CO_WRAP}.getAttribute('aria-pressed') === 'false'`, 5_000);
    assert.deepEqual(await app.run(BLOCKS), first);

    step("the cascade: a hub link's chip, a callout's own title, a to-do item and a plain item");
    await app.until(`!!document.querySelector('.wk .wk-body a.ech[data-kind=item]') && !!document.querySelector('.wk .wk-body a.wk-lnk[data-missing]')`, 20_000);
    const looks = await app.run(`(() => {
      const chip = document.querySelector('.wk .wk-body a.ech[data-kind=item]');
      const title = document.querySelector('.wk .wk-body .wk-cot .wk-cotw');
      const items = [...document.querySelectorAll('.wk .wk-body [data-markdown=li]')];
      const todo = items.find((li) => li.querySelector('input[type=checkbox]'));
      const plain = items.find((li) => li.textContent.includes('A plain item'));
      const cs = (e) => getComputedStyle(e);
      const missing = document.querySelector('.wk .wk-body a.wk-lnk[data-missing]');
      return {
        chipLine: cs(chip).textDecorationLine, chipTitleLine: cs(chip.querySelector('.echt')).textDecorationLine, chipHeight: Math.round(chip.getBoundingClientRect().height),
        titleWeight: cs(title).fontWeight, titleSize: cs(title).fontSize, titleWords: cs(title.querySelector('p') ?? title).fontWeight,
        todo: cs(todo).listStyleType, plain: cs(plain).listStyleType,
        missing: missing ? cs(missing).textDecorationStyle : null,
      };
    })()`);
    assert.deepEqual(looks, { chipLine: "none", chipTitleLine: "none", chipHeight: 24, titleWeight: "600", titleSize: "13px", titleWords: "600", todo: "none", plain: "disc", missing: "dashed" });

    // In the pane whole, as the bar over it reckons its edge: a scrollbar the pane draws comes off the end margin and
    // never moves the words from under the bar's name (#80451 P2). `side` is what the pane leaves after the column.
    step("the reading column: 760px, centred in the pane beside the list");
    const geometry = `(() => {
      const pane = document.querySelector('.wk .wk-pane'), doc = document.querySelector('.wk .wk-doc, .wk .wk-ed');
      const p = pane.getBoundingClientRect(), d = doc.getBoundingClientRect(), inner = pane.clientWidth;
      return { width: Math.round(d.width), start: Math.round(d.left - p.left), end: Math.round(p.left + inner - d.right), side: Math.round(p.right - d.right), inner };
    })()`;
    const wide = await app.run(geometry);
    assert.equal(wide.width, 760, q(wide));
    assert.ok(Math.abs(wide.start - wide.side) <= 1, `centred: ${q(wide)}`);

    step("Edit keeps the same column (Split, as a window this wide opens it, too)");
    await app.run(`(document.querySelector('.wk .wk-bar .wk-edit').click(), true)`);
    await app.until(`!!document.querySelector('.wk .wk-ed')`, 10_000);
    const editing = await app.run(geometry);
    // The same 760px column at the same place: the taller editor may give the pane its scrollbar, and nothing moves.
    assert.equal(editing.width, wide.width, q({ editing, wide }));
    assert.equal(editing.start, wide.start, `the same column: ${q({ editing, wide })}`);
    await app.run(`([...document.querySelectorAll('.wk .wk-ed button')].find((b) => b.textContent.trim() === 'Cancel').click(), true)`);
    await app.until(`!document.querySelector('.wk .wk-ed') && !!document.querySelector('.wk .wk-doc')`, 10_000);

    step("a narrower pane: the column fills it, a gutter each side");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 900, deviceScaleFactor: 0, mobile: false });
    await app.until(`document.querySelector('.wk .wk-pane').clientWidth < 760 + 32`, 10_000);
    const narrow = await app.run(geometry);
    assert.equal(narrow.start, 16, q(narrow));
    assert.ok(Math.abs(narrow.end - 16) <= 1, q(narrow));
    await app.send("Emulation.clearDeviceMetricsOverride", {});

    step("a block taken out lets its Copy go");
    write(app.hub, project, "frames", "Frames", BODY.replace(BARE, ""));
    await app.until(`document.querySelectorAll('.wk .wk-body [data-markdown="code-block"]').length === 2`, 20_000);
    await settle(app, 300);
    assert.deepEqual(await app.run(BLOCKS), [first[0], first[2]]);
    assert.equal(await app.run(`document.querySelectorAll('.wk .wk-body button.u-copy').length`), 2);

    step("on a phone: a chip is still 24px, a callout has no panel but a rule over and under it");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await open(app, project, "frames", "Frames");
    await app.until(`!!document.querySelector('.wk.wk-ph .wk-body .wk-co') && !!document.querySelector('.wk.wk-ph .wk-body a.ech')`, 20_000);
    const phone = await app.run(`(() => {
      const co = getComputedStyle(document.querySelector('.wk.wk-ph .wk-body .wk-co'));
      const chip = document.querySelector('.wk.wk-ph .wk-body a.ech');
      const press = getComputedStyle(chip, '::before');
      return { coBg: co.backgroundColor, coTop: co.borderTopWidth, coBottom: co.borderBottomWidth, chip: Math.round(chip.getBoundingClientRect().height), press: press.content, scrollsSideways: document.querySelector('.wk .wk-pane').scrollWidth > document.querySelector('.wk .wk-pane').clientWidth + 1 };
    })()`);
    assert.deepEqual(phone, { coBg: "rgba(0, 0, 0, 0)", coTop: "1px", coBottom: "1px", chip: 24, press: '""', scrollsSideways: false });
    // A phone's callout has no panel, so its code is the panel again: Wrap on there takes the control step, not the ground.
    await app.run(`(${CO_WRAP}.click(), true)`);
    await app.until(`${CO_WRAP}.getAttribute('aria-pressed') === 'true'`, 5_000);
    standsOut(await app.run(fillOf(CO_WRAP)), "a callout's Wrap on, a phone");
    await app.run(`(${CO_WRAP}.click(), true)`);
    await app.send("Emulation.clearDeviceMetricsOverride", {});
  } finally {
    await app.close();
  }
});

/** Moves the mouse onto `button`'s middle (scrolled into view first) and waits for its hovered fill to stand out. */
async function hoverFill(app, button, where) {
  const at = await app.run(`(() => { const b = ${button}; b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  // A fill that eases in is read once it has settled on a colour of its own.
  await app
    .until(`(() => { const g = ${fillOf(button)}; return g.hovered && g.fill !== g.block && !${CLEAR}.test(g.fill); })()`, 3_000)
    .catch(() => null);
  const got = await app.run(fillOf(button));
  assert.equal(got.hovered, true, `${where}: the mouse is over it: ${q(got)}`);
  standsOut(got, where);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
}

test("U6-W1 hovered by a mouse: a page's and a callout's Wrap and Copy stand out of their code at 1440px and at a 390px window, Dark and Light (#46432 M2)", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(hover: hover)').matches && matchMedia('(pointer: fine)').matches`), true, "a mouse that hovers");
    const [project] = app.world.projects;
    write(app.hub, project, "hover-frames", "Hover frames", BODY);
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "Dark" : "Light";
      if (mode === "paper") {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=paper` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'paper' && !!document.querySelector('.col, .main')`, 30_000);
      }
      assert.equal(await app.run(`document.documentElement.dataset.mode`), mode, theme);
      for (const width of [1440, 390]) {
        step(`${theme}, ${width}px with a mouse: Copy hovered in the page's code and in the callout's`);
        await app.send("Emulation.setDeviceMetricsOverride", { width, height: width === 1440 ? 900 : 844, deviceScaleFactor: 0, mobile: false });
        await open(app, project, "hover-frames", "Hover frames");
        await app.until(`document.querySelectorAll('.wk .wk-body [data-markdown="code-block"] button.u-copy').length === 3`, 20_000);
        await app.until(width === 1440 ? `!document.querySelector('.wk.wk-ph')` : `!!document.querySelector('.wk.wk-ph')`, 10_000);
        assert.equal(await app.run(`matchMedia('(hover: hover)').matches`), true, `${theme} ${width}px: still a mouse that hovers`);
        await hoverFill(app, PAGE_COPY, `${theme} ${width}px: the page's Copy hovered`);
        await hoverFill(app, CO_COPY, `${theme} ${width}px: the callout's Copy hovered`);
        await hoverFill(app, CO_WRAP, `${theme} ${width}px: the callout's Wrap hovered`);
      }
    }
    await app.send("Emulation.clearDeviceMetricsOverride", {});
  } finally {
    await app.close();
  }
});

/** The app built as `npm run dev` serves it: Solid's development runtime, unminified. */
function devBuild() {
  const out = mkdtempSync(join(tmpdir(), "pill-app-dev-"));
  execFileSync(process.execPath, [resolve(APP, "node_modules/vite/bin/vite.js"), "build", "--mode", "development", "--outDir", out, "--emptyOutDir"], {
    cwd: APP,
    env: { ...process.env, NODE_ENV: "development" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  return out;
}

test("U6-W1 under Solid's development runtime: a wiki page with code draws its Copy, takes a press and is left, and nothing halts", { timeout: 480_000 }, async (t) => {
  let dist;
  let app;
  try {
    dist = devBuild();
    const js = readdirSync(join(dist, "assets")).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(dist, "assets", f), "utf8")).join("\n");
    assert.ok(js.includes("PRIMITIVE_IN_EFFECT_CALLBACK"), "the bundle carries Solid's development checks");
    app = await openApp({ dist, listen: true, signal: t.signal });
    const halted = () => app.said.filter((s) => HALTS.test(s.text));
    const check = (where) => assert.deepEqual(halted(), [], `${where}: ${q(app.said.filter((s) => s.level === "error").slice(0, 10), null, 1)}`);
    check("started");
    const [project] = app.world.projects;
    write(app.hub, project, "dev-frames", "Dev frames", BODY);
    await open(app, project, "dev-frames", "Dev frames");
    await app.until(`document.querySelectorAll('.wk .wk-body [data-markdown="code-block"] button.u-copy').length === 3`, 20_000);
    check("the page drawn");
    await app.run(`(document.querySelector('.wk .wk-body button.u-copy').click(), true)`);
    await settle(app, 500);
    write(app.hub, project, "dev-frames", "Dev frames", BODY.replace(BARE, ""));
    await app.until(`document.querySelectorAll('.wk .wk-body button.u-copy').length === 2`, 20_000);
    check("a block taken out");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "needs" } })`);
    await settle(app, 500);
    check("the page left");
  } finally {
    await app?.close();
    if (dist) rmSync(dist, { recursive: true, force: true });
  }
});
