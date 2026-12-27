// Capsules where the hub offers them (`feat:capsules`), in a real Chrome on a real hub, drawn in software: whatever
// becomes of a capsule on its way, what it was on its way to is on screen. Each of these once left something hidden
// until a reload (Review 1 and the audit, waves/active #55637).
//
//   1. A yes to a proposed project: its place on the rail and the head of its Project setup discussion are both shown
//      in the end; so too with less motion, and with the drawing taken away on the way.
//   2. The first sync: the app is on screen once it is over; so too in a browser that knows no `linear()` easing
//      (Safari before 17.2 throws at one), and with the drawing taken away. With less motion there is no capsule.
//   3. New project: a capsule picked from the icons after another icon is the one it is made with.
//   4. On a phone: with the keyboard up the capsule stands whole over the name typed onto it; and the first sync's comes
//      under its words, which stand at the top there.
//   5. What drawing takes is measured once the page is idle: one busy moment meanwhile turns no capsule off, and a
//      device as slow every time is shown pictures.

import { test } from "node:test";
import assert from "node:assert/strict";
import { APP_UP, openApp } from "./browser.mjs";
import { J, askOf, cmd, madeId, rows, sleep, waitFor } from "./asks-interactive-world.mjs";

// Software WebGL is WebGL here, the page's contexts are kept so a test can take them away, and nothing measures them.
const DRAWS = `(() => {
  for (const C of [HTMLCanvasElement, OffscreenCanvas]) {
    const own = C.prototype.getContext;
    C.prototype.getContext = function (kind, asked) {
      if (kind !== "webgl2") return own.call(this, kind, asked);
      if (globalThis.__noGl) return null;
      const gl = own.call(this, kind, { ...asked, failIfMajorPerformanceCaveat: false });
      if (gl) (globalThis.__gls ??= []).push(gl);
      return gl;
    };
  }
  globalThis.requestIdleCallback = () => 0;
  globalThis.__takeGl = () => { globalThis.__noGl = true; for (const gl of globalThis.__gls ?? []) gl.getExtension("WEBGL_lose_context")?.loseContext(); return (globalThis.__gls ?? []).length; };
})()`;
const NO_LINEAR = `(() => {
  const says = CSS.supports;
  CSS.supports = (...a) => (a.join(" ").includes("linear(") ? false : says.apply(CSS, a));
  const own = Element.prototype.animate;
  Element.prototype.animate = function (frames, how) {
    if (/linear\\(/.test(String(how?.easing ?? ""))) throw new TypeError("an easing this browser does not know");
    return own.call(this, frames, how);
  };
})()`;

/** The app on a hub that offers capsules. */
async function opened(t, { less = false, also = "", width = 1440, height = 900 } = {}) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "none,capsules" });
  const app = await openApp({ width, height, webgl: true, signal: t.signal }).finally(() => {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  });
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: `${DRAWS};${also}` });
  if (less) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await app.send("Page.reload");
  await sleep(500);
  // Whole, as `openApp` has it: New project's hook comes with its own part.
  await app.until(`${APP_UP} && document.documentElement.hasAttribute("data-capsule")`, 30_000);
  return app;
}
const page = (ask) => `document.querySelector(${J(`.main.akv[data-ask="${ask}"]`)})`;
/** The keyboard up as iOS has it: the visual viewport `h` tall, said with its resize, the window and the page as they were. */
const keyboardUp = (h) => `(Object.defineProperty(visualViewport, "height", { configurable: true, get: () => ${h} }), Object.defineProperty(visualViewport, "offsetTop", { configurable: true, get: () => 0 }), visualViewport.dispatchEvent(new Event("resize")), true)`;
const AT_REST = `!document.querySelector(".cft-flight") && !document.querySelector("[data-away]")`;

test("a proposed project said yes to is on show, on the rail and in its setup discussion", { timeout: 300_000 }, async (t) => {
  for (const [how, opts, taken] of [["as it is", {}, false], ["with less motion", { less: true }, false], ["with the drawing taken away on the way", {}, true]]) {
    await t.test(how, async (t) => {
      const app = await opened(t, opts);
      try {
        const thread = madeId(cmd(app.hub, "thread.create", { title: "A home for the launch" }));
        const ask = askOf(cmd(app.hub, "project.propose", { name: "Harbour", context: "Three threads on it and nowhere they meet." }, thread));
        await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask.id)} } })`);
        await app.until(`!!${page(ask.id)}?.querySelector(".aki-ps .cft-ring")`, 30_000);
        assert.ok(await app.run(`!!${page(ask.id)}.querySelector(".aki-icon .pic.cap")`), "the capsule it was given");
        await app.run(`${page(ask.id)}.querySelector(".akb .btn.pri").click()`);
        if (taken) {
          await app.until(`!!document.querySelector(".cft-flight")`, 20_000);
          assert.ok(await app.run(`__takeGl()`), "it was being drawn");
        }
        // Wherever the yes leaves the member: nothing is on its way any more, and its place on the rail is seen.
        const made = await waitFor("Harbour made", () => rows(app.hub, "project").find((p) => p.name === "Harbour"));
        const on = `document.querySelector('.rail button[data-project="${made.id}"] .pic.cap')`;
        await app.until(`!!${on}`, 20_000);
        await app.until(AT_REST, 30_000);
        await app.until(`getComputedStyle(${on}.parentElement).opacity === "1"`, 5_000);
        assert.ok(made.setup_thread, "it has a setup discussion");
        await app.run(`__pill.go({ project: ${J(made.id)}, screen: { kind: "thread", id: ${J(made.setup_thread)} } })`);
        await app.until(`document.querySelector(".th h1")?.textContent.trim() === "Project setup"`, 20_000);
        // With nothing left to draw it with there is no large one; else it is there, and seen.
        const head = `document.querySelector('.cft-setup[data-project="${made.id}"] > canvas')`;
        if (!taken) await app.until(`!!${head} && getComputedStyle(${head}).visibility === "visible"`, 20_000);
      } finally {
        await app.close();
      }
    });
  }
});

test("the app is on screen once the first sync is over", { timeout: 300_000 }, async (t) => {
  const seen = `document.documentElement.dataset.launch === undefined && !document.querySelector(".isg, .cft-launch, .cft-flight, .cft-gone") && getComputedStyle(document.querySelector(".scr.app")).visibility === "visible"`;
  for (const [how, opts, taken] of [["as it is", {}, false], ["in a browser with no linear()", { also: NO_LINEAR }, false], ["with the drawing taken away at the end", {}, true]]) {
    await t.test(how, async (t) => {
      const app = await opened(t, opts);
      try {
        await app.run(`__pill.showSync({ phase: "syncing", rows: 400, totalRows: 10240 })`);
        await app.until(`!!document.querySelector(".cft-launch")`, 30_000);
        await app.run(`__pill.showSync(null)`);
        await app.until(`document.documentElement.dataset.launch === "last" || ${seen}`, 10_000);
        if (taken) assert.ok(await app.run(`__takeGl()`), "it was being drawn");
        await app.until(seen, 20_000);
      } finally {
        await app.close();
      }
    });
  }
  await t.test("with less motion there is no capsule", async (t) => {
    const app = await opened(t, { less: true });
    try {
      await app.run(`__pill.showSync({ phase: "syncing", rows: 400, totalRows: 10240 })`);
      await sleep(2_500);
      assert.equal(await app.run(`!!document.querySelector(".isg") && !document.querySelector(".cft-launch") && document.documentElement.dataset.launch === undefined`), true);
      await app.run(`__pill.showSync(null)`);
      await app.until(seen, 10_000);
    } finally {
      await app.close();
    }
  });
});

test("New project is made with the capsule picked from the icons", { timeout: 120_000 }, async (t) => {
  const app = await opened(t);
  try {
    const pick = async (label) => {
      await app.run(`document.querySelector(".np-tile").click()`);
      await app.until(`!!document.querySelector('.np-ik .ikc[aria-label=${J(label)}]')`, 10_000);
      await app.run(`document.querySelector('.np-ik .ikc[aria-label=${J(label)}]').click()`);
      await app.until(`!document.querySelector(".np-ik .ikc")`, 10_000);
    };
    await app.run(`__pillNewProject.open()`);
    await app.until(`!!document.querySelector(".np-sh .cft-ring")`, 20_000);
    await pick("Anchor");
    await app.until(`!document.querySelector(".np-sh .cft-ring")`, 10_000);
    await pick("Cobalt capsule");
    await app.until(`!!document.querySelector(".np-sh .cft-ring")`, 10_000);
    // Its first frames are drawn: the ring says which is in front as it draws.
    await sleep(3_000);
    assert.equal(await app.run(`__pillNewProject.draft().capsule`), "cobalt");
  } finally {
    await app.close();
  }
});

test("on a phone, its keyboard up, the capsule stands whole over the name typed onto it", { timeout: 120_000 }, async (t) => {
  const app = await opened(t, { width: 390, height: 844 });
  try {
    await app.run(`__pillNewProject.open()`);
    await app.until(`!!document.querySelector(".np-sh .cft-ring")`, 20_000);
    await sleep(1_500);
    // The name takes the focus, the sheet left where Safari leaves it then: scrolled to the name.
    const left = await app.run(`(() => { const name = document.querySelector(".np-sh .np-name"), body = document.querySelector(".np-sh .u-sheet-b"); name.focus(); body.scrollTop = 120; return { named: document.activeElement === name, top: body.scrollTop }; })()`);
    assert.ok(left.named && left.top > 0, `the name has the focus, the sheet scrolled to it: ${J(left)}`);
    // The keys, as iOS brings them. What they leave is the app's own to read (shell/viewport.ts), never written here: it
    // takes a keyboard it cannot see off the root the next time it measures.
    await app.run(keyboardUp(443));
    await app.until(`(() => { const r = document.documentElement; return r.hasAttribute("data-u-kb") && r.style.getPropertyValue("--app-h") === "443px" && r.style.getPropertyValue("--kb") === "401px"; })()`, 10_000);
    await app.until(`document.querySelector(".np-sh .cft-ring").getBoundingClientRect().height < 170 && document.querySelector(".np-sh .u-sheet-b").scrollTop === 0`, 10_000);
    // Read on its way up as well as at rest: the keys' slide moves the sheet whole, and these are places within it.
    const at = await app.run(`(() => { const R = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.top, r.bottom]; }; return { body: R(".np-sh .u-sheet-b"), ring: R(".np-sh .cft-ring"), name: R(".np-name"), create: R(".np-create"), agent: R(".np-agent") }; })()`);
    assert.ok(at.ring[0] >= at.body[0] - 16, `its own head room alone is above: ${J(at)}`);
    assert.ok(at.ring[1] <= at.name[0] + 1 && at.name[1] <= at.body[1] + 1, `the name whole under it: ${J(at)}`);
    assert.equal(at.create[0], at.agent[0], "the actions on one row meanwhile");
  } finally {
    await app.close();
  }
});

test("on a phone the first sync's capsule comes under its words", { timeout: 120_000 }, async (t) => {
  const app = await opened(t, { width: 390, height: 844 });
  try {
    await app.run(`__pill.showSync({ phase: "syncing", rows: 400, totalRows: 10240 })`);
    await app.until(`!!document.querySelector(".cft-launch")`, 30_000);
    await sleep(1_000);
    // It is drawn in the middle of its stage, three fifths of its height at most.
    const [words, stage] = await app.run(`[".isg .isgc", ".cft-launch"].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.top, r.bottom]; })`);
    assert.ok(stage[0] + 0.2 * (stage[1] - stage[0]) >= words[1], `clear of the words: ${J({ words, stage })}`);
    assert.ok(stage[1] <= 844, "and on the screen");
    await app.run(`__pill.showSync(null)`);
    await app.until(`document.documentElement.dataset.launch === undefined && !document.querySelector(".isg, .cft-launch, .cft-flight")`, 20_000);
  } finally {
    await app.close();
  }
});

// The graphics chip answers at once, but for how long the page is held up as each answer is asked for (`__busy`).
const TIMED = `(() => {
  globalThis.requestIdleCallback = (f) => setTimeout(f, 0);
  globalThis.__asked = 0;
  const P = WebGL2RenderingContext.prototype;
  const own = P.getSyncParameter;
  P.getSyncParameter = function (sync, what) {
    if (what !== this.SYNC_STATUS) return own.call(this, sync, what);
    const end = performance.now() + globalThis.__busy(globalThis.__asked++);
    while (performance.now() < end);
    return this.SIGNALED;
  };
})()`;
test("one busy moment turns no capsule off; a device slow every time is shown pictures", { timeout: 240_000 }, async (t) => {
  const ring = `!!document.querySelector(".np-sh .cft-ring")`;
  await t.test("one busy moment, as it is measured", async (t) => {
    const app = await opened(t, { also: `${TIMED};globalThis.__busy = (n) => (n === 1 ? 90 : 0)` });
    try {
      // One for the chip to make ready, three small, two large.
      await app.until(`globalThis.__asked >= 6`, 30_000);
      await sleep(500);
      await app.run(`__pillNewProject.open()`);
      await app.until(ring, 20_000);
    } finally {
      await app.close();
    }
  });
  await t.test("slow every time", async (t) => {
    const app = await opened(t, { also: `${TIMED};globalThis.__busy = () => 90` });
    try {
      await app.until(`globalThis.__asked >= 4`, 30_000);
      // Not on the first word of it.
      assert.equal(await app.run(`(__pillNewProject.open(), true)`), true);
      await app.until(ring, 20_000);
      await app.run(`document.querySelector(".np-sh .u-sheet-x").click()`);
      await app.until(`!document.querySelector(".np-sh")`, 10_000);
      await app.until(`globalThis.__asked >= 8`, 40_000);
      await sleep(500);
      await app.run(`__pillNewProject.open()`);
      await app.until(`!!document.querySelector(".np-tile .pic.cap")`, 20_000);
      assert.equal(await app.run(ring), false, "its icon alone");
    } finally {
      await app.close();
    }
  });
});
