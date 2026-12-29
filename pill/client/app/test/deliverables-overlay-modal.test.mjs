// The Deliverable Overlay is a modal dialog (`#26567` P1-1, P2-4): `role="dialog" aria-modal="true"`, focus in it as
// it opens, what is behind it inert. So the keys of the screen behind are never its: over a queued ask, J, K and A
// neither step nor answer; over the Inbox list, the cursor stays and nothing is answered. Escape closes the overlay
// alone (never the ask behind it), as a system Back does. A gallery
// steps with the arrow keys and with Previous and Next, focus staying on the one pressed, and once it closes focus
// goes back to the picture first opened, however many were stepped through. An ask's Markdown file (real bytes) is
// drawn over the ask and a note made on it goes with the answer by Send notes; on a phone, a gallery on the ask's own
// screen steps by Previous, Next and the arrows, and Done, Back and Escape each close the overlay alone, giving
// pinch-zoom while it is open and taking it back once it closes (`allowZoom`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { cmd, rows, uploadKept } from "./deliverables-seed.mjs";
import { reportPdf } from "./pdf-fixture.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const COARSE = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];

const KEYS = {
  j: { key: "j", code: "KeyJ", text: "j", windowsVirtualKeyCode: 74 },
  k: { key: "k", code: "KeyK", text: "k", windowsVirtualKeyCode: 75 },
  a: { key: "a", code: "KeyA", text: "a", windowsVirtualKeyCode: 65 },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
};
/** A key pressed and let go by the browser's own keyboard, at what has the focus. */
const key = async (app, name) => {
  const k = KEYS[name];
  await app.send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...k });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
};
/** Presses the middle of an element with the mouse, as a person does: hit-tested, focusing what it presses. */
async function press(app, expr) {
  const r = await app.run(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
}

const DLO = `document.querySelector('.dlo')`;
/** The overlay as a modal: its role, and whether the focus is in it. */
const MODAL = `(() => { const o = ${DLO}; return o ? { role: o.getAttribute('role'), modal: o.getAttribute('aria-modal'), label: o.getAttribute('aria-label'), focusIn: !!document.activeElement?.closest?.('.dlo') } : null; })()`;
const NAV = `(document.querySelector('.dlo .dlv-sibs-n')?.textContent ?? '').trim()`;
const TITLE = `(document.querySelector('.dlo .dlv-title')?.textContent ?? '').trim()`;
const view = (id) => `document.querySelector(${J(`.main.akv[data-ask="${id}"]`)})`;
const li = (id) => `document.querySelector(${J(`.main .akrl > li[data-ask-id="${id}"]`)})`;
const SHOWN = `(() => { const m = [...document.querySelectorAll('.main.akv[data-ask]')].find((e) => e.getClientRects().length > 0); return m ? m.dataset.ask : null; })()`;
const CURSOR = `(document.querySelector('.main .akrl > li.akr.cur[data-ask-id]')?.dataset.askId ?? null)`;
const askState = (app, id) => rows(app.hub, "ask").find((a) => a.id === id)?.state;
const dump = (app) => app.run(`JSON.stringify({ hash: location.hash, dlo: ${MODAL}, active: document.activeElement?.outerHTML?.slice(0, 160) ?? null, inert: [...document.querySelectorAll('[inert]')].length })`);

function world(app, name) {
  const project = made(cmd(app.hub, "project.create", { name }));
  assert.ok(project, "the project");
  const thread = made(cmd(app.hub, "thread.create", { project, title: `${name}: the thread` }));
  assert.ok(thread, "the thread");
  return { project, thread };
}

/** An ask on `thread`, by the thread; by the member when it brings a file he uploaded, never carried to the thread. */
function raise(app, thread, title, extra = {}) {
  cmd(
    app.hub,
    "ask.raise",
    {
      thread,
      title,
      blocking: false,
      context: "The launch needs a day before Friday.",
      parts: [{ id: "day", kind: "choice", question: "Which day do we ship?", options: [{ id: "fri", label: "Friday", consequence: "Before the weekend." }, { id: "mon", label: "Monday", consequence: "A quieter start." }], recommended: "fri" }],
      ...extra,
    },
    extra.attachments ? undefined : thread,
  );
  const id = rows(app.hub, "ask").find((a) => a.title === title)?.id;
  assert.ok(id, `${title} raised`);
  return id;
}

async function openFromList(app, project, id) {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs" } })`);
  await app.until(`!!${li(id)}?.querySelector('.ar')`, 20_000);
  await app.until(`__pillFocus.pressCounts(${J(`row:${id}`)}, performance.now())`, 10_000);
  await app.run(`${li(id)}.querySelector('.ar').click()`);
  await app.until(`!!${view(id)} && __pillFocus.openedFromList() === ${J(id)}`, 20_000);
}

const noErrors = (app) => {
  const errors = app.said.filter((s) => s.level === "error" && !s.text.startsWith("[network]")).map((s) => s.text.slice(0, 300));
  assert.deepEqual(errors, [], "no errors on the console");
};

test("over a queued ask: the overlay is a modal; J, K and A are never the ask's; Escape and a system Back close the overlay alone", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  await app.listen();
  try {
    const { project, thread } = world(app, "Overlay over a queued ask");
    const NAME = "Launch report.pdf";
    const att = uploadKept(app.hub, NAME, "application/pdf", reportPdf({ pages: 3, pad: 64 }));
    const id = raise(app, thread, "Sign off the launch report", { attachments: [{ kind: "file", at: `pill-att://${att}`, title: NAME, media_type: "application/pdf" }] });
    const other = raise(app, thread, "Pick the release day");
    await openFromList(app, project, id);

    const FILE = `[...${view(id)}.querySelectorAll('.lge li button.ln')].find((b) => b.textContent.trim() === ${J(NAME)})`;
    const open = async () => {
      await app.until(`!!${FILE}`, 20_000);
      await app.run(`(${FILE}.focus({ preventScroll: true }), ${FILE}.click(), true)`);
      await app.until(`!!${DLO}?.querySelector('.dla-pdf-canvas')`, 30_000).catch(async (e) => {
        throw new Error(`${e.message}: ${await dump(app)}`);
      });
      await app.until(`${MODAL}?.focusIn === true`, 5_000).catch(async (e) => {
        throw new Error(`${e.message}: focus never came into the overlay: ${await dump(app)}`);
      });
    };

    step("the ask's file opens in the overlay: a modal dialog named by the file, the focus in it");
    await open();
    const m = await app.run(MODAL);
    assert.deepEqual([m.role, m.modal, m.label], ["dialog", "true", NAME], J(m));
    assert.equal(await app.run(`!!${view(id)}.closest('[inert]')`), true, "the ask behind is inert");

    step("J, K and A, with the focus in the overlay and on the body: the ask neither steps nor answers");
    for (const where of ["overlay", "body"]) {
      for (const k of ["j", "k", "a"]) {
        if (where === "body") await app.run(`(document.activeElement?.blur?.(), true)`);
        await key(app, k);
        await sleep(250);
        assert.equal(await app.run(SHOWN), id, `${where}: ${k} leaves the ask where it is`);
        assert.equal(askState(app, id), "open", `${where}: ${k} answers nothing`);
        assert.equal(askState(app, other), "open", `${where}: ${k} answers nothing else either`);
        assert.ok(await app.run(`!!${DLO}`), `${where}: ${k} leaves the overlay open`);
      }
    }

    step("Escape closes the overlay alone: the ask stays, and the focus goes back to the file's row");
    await app.run(`(${DLO}.focus({ preventScroll: true }), true)`);
    await key(app, "Escape");
    await app.until(`!${DLO}`, 5_000);
    await sleep(300);
    assert.equal(await app.run(SHOWN), id, "Escape closed the overlay, not the ask");
    assert.equal(await app.run(`!!${view(id)}.closest('[inert]')`), false, "the ask is live again");
    await app.until(`document.activeElement === ${FILE}`, 3_000).catch(async (e) => {
      throw new Error(`${e.message}: focus is not back on the opener: ${await dump(app)}`);
    });

    step("a system Back (Android's, the shells') closes the overlay alone too");
    await open();
    assert.equal(await app.run(`typeof window.pillNativeBack`), "function", "the app takes a system Back");
    assert.equal(await app.run(`window.pillNativeBack()`), true, "the Back was the app's");
    await app.until(`!${DLO}`, 5_000);
    await sleep(300);
    assert.equal(await app.run(SHOWN), id, "the Back closed the overlay, not the ask");

    step("with nothing over it, J steps the queue again");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await key(app, "j");
    await sleep(600);
    if ((await app.run(SHOWN)) === id) {
      await app.run(`(document.activeElement?.blur?.(), true)`);
      await key(app, "k");
    }
    await app.until(`${SHOWN} === ${J(other)}`, 10_000);
    noErrors(app);
  } finally {
    await app.close();
  }
});

test("over the Inbox list: the cursor stays and nothing is answered; Escape closes the overlay, the list stays", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  await app.listen();
  try {
    const { project, thread } = world(app, "Overlay over the list");
    const first = raise(app, thread, "Pick the launch day");
    const second = raise(app, thread, "Pick the release day");
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs" } })`);
    await app.until(`!!${li(first)}?.querySelector('.ar') && !!${li(second)}?.querySelector('.ar')`, 20_000);

    step("J puts the list's cursor on a row");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await key(app, "j");
    await app.until(`!!${CURSOR}`, 5_000);
    const at = await app.run(CURSOR);

    step("a file opened over the list, as a picture in a page opens");
    await app.run(`__pill.canvas.overlay({ bytes: ${J(PNG)}, mime: "image/png", name: "shot.png", title: "shot.png" })`);
    await app.until(`!!${DLO}?.querySelector('.dla-img') && ${MODAL}?.focusIn === true`, 15_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await dump(app)}`);
    });

    for (const where of ["overlay", "body"]) {
      for (const k of ["j", "k", "j", "a"]) {
        if (where === "body") await app.run(`(document.activeElement?.blur?.(), true)`);
        await key(app, k);
        await sleep(200);
        assert.equal(await app.run(CURSOR), at, `${where}: ${k} leaves the cursor where it was`);
      }
    }
    assert.deepEqual([askState(app, first), askState(app, second)], ["open", "open"], "nothing answered");

    step("Escape closes the overlay alone: the list is still on screen, its cursor where it was");
    await key(app, "Escape");
    await app.until(`!${DLO}`, 5_000);
    await sleep(300);
    assert.equal(await app.run(`!!document.querySelector('.main .akrl') && document.querySelector('.main .akrl').getClientRects().length > 0`), true, "the list stays");
    assert.equal(await app.run(CURSOR), at);
    noErrors(app);
  } finally {
    await app.close();
  }
});

for (const d of [
  { name: "desktop", width: 1440, height: 900, coarse: false },
  { name: "phone", width: 390, height: 844, coarse: true },
]) {
  test(`${d.name}: a gallery opened from the ask read in full steps by the arrow keys and Next; Escape closes the overlay alone and focus goes back to the first picture`, async (t) => {
    const app = await openApp({ width: d.width, height: d.height, chrome: d.coarse ? COARSE : [], hover: !d.coarse, signal: t.signal });
    await app.listen();
    try {
      const { thread } = world(app, `Gallery ${d.name}`);
      const kept = cmd(app.hub, "picture.upload", { data: PNG });
      const src = kept?.result?.output?.at ?? kept?.output?.at ?? kept?.result?.at ?? null;
      assert.ok(src, J(kept).slice(0, 300));
      const TITLE_ASK = `Pick a take ${d.name}`;
      const id = raise(app, thread, TITLE_ASK, {
        blocks: [{ kind: "gallery", title: "Takes", items: [{ src, title: "First take" }, { src, title: "Second take" }, { src, title: "Third take" }] }],
      });

      step(`${d.name}: read in full from its card in the thread`);
      const card = `[...document.querySelectorAll('article.ask')].find((a) => a.querySelector('h3 span')?.textContent === ${J(TITLE_ASK)})`;
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
      await app.until(`(() => { const c = ${card}; if (c) c.scrollIntoView({ block: 'center' }); return !!c?.querySelector('.rbk-sum'); })()`, 20_000);
      await app.run(`${card}.querySelector('.rbk-sum').click()`);
      const pane = `document.querySelector(${J(`.main.akv[data-ask="${id}"]`)})`;
      const THUMB = `${pane}?.querySelector('.rbk-grid li button')`;
      await app.until(`!!${THUMB}`, 20_000);

      step(`${d.name}: the first picture opens in the overlay, the focus in it`);
      await app.run(`(${THUMB}.focus({ preventScroll: true }), ${THUMB}.click(), true)`);
      await app.until(`${NAV} === '1 / 3' && ${TITLE} === 'First take' && ${MODAL}?.focusIn === true`, 15_000).catch(async (e) => {
        throw new Error(`${e.message}: ${await dump(app)}`);
      });

      step(`${d.name}: the arrow keys step, the overlay (a dialog itself) never taken for one in their way`);
      await key(app, "ArrowRight");
      await app.until(`${NAV} === '2 / 3' && ${TITLE} === 'Second take'`, 5_000);
      await app.until(`${MODAL}?.focusIn === true`, 3_000);
      await key(app, "ArrowLeft");
      await app.until(`${NAV} === '1 / 3' && ${TITLE} === 'First take'`, 5_000);

      step(`${d.name}: Next pressed by a pointer puts the focus on the next file's name; by a key it stays on Next, and at the end there is no more`);
      const NEXT = `document.querySelector('.dlo .dlv-sibs [data-step="1"]')`;
      await app.until(`${MODAL}?.focusIn === true && !!${NEXT}`, 3_000);
      await press(app, NEXT);
      await app.until(`${NAV} === '2 / 3'`, 5_000);
      const NAME = `document.querySelector('.dlo .dlv-title')`;
      await app.until(`document.activeElement === ${NAME}`, 3_000).catch(async (e) => {
        throw new Error(`${e.message}: focus not on the name: ${await dump(app)}`);
      });
      await key(app, "ArrowLeft");
      await app.until(`${NAV} === '1 / 3' && document.activeElement === ${NEXT}`, 5_000);
      await app.run(`(${NEXT}.click(), true)`);
      await app.until(`${NAV} === '2 / 3' && document.activeElement === ${NEXT}`, 5_000);
      await app.run(`(${NEXT}.click(), true)`);
      await app.until(`${NAV} === '3 / 3' && ${TITLE} === 'Third take' && ${NEXT}.disabled`, 5_000);
      await app.until(`document.activeElement === document.querySelector('.dlo .dlv-sibs [data-step="-1"]')`, 3_000);
      await key(app, "ArrowRight");
      await sleep(400);
      assert.equal(await app.run(NAV), "3 / 3", "the end is the end: no wrap");

      step(`${d.name}: Escape closes the overlay alone: the ask stays, focus back on the first picture`);
      await key(app, "Escape");
      await app.until(`!${DLO}`, 5_000);
      await sleep(400);
      assert.equal(await app.run(`!!${pane} && ${pane}.getClientRects().length > 0`), true, "the ask is still open");
      await app.until(`document.activeElement === ${THUMB}`, 3_000).catch(async (e) => {
        throw new Error(`${e.message}: focus is not back on the first picture: ${await dump(app)}`);
      });
      noErrors(app);
    } finally {
      await app.close();
    }
  });
}

/** A routine's run: a thread that takes no messages, so notes made on what its ask brings go with the answer. */
function routineRun(app, title) {
  const project = app.world.projects[0];
  const routines = rows(app.hub, "routine");
  const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
  assert.ok(routine, "the seed has a routine");
  const ran = made(cmd(app.hub, "thread.create", { project, title, origin: { kind: "routine", routine: routine.id } }));
  assert.ok(ran, "the run");
  return { project, ran };
}

test("an ask's Markdown file, real bytes: drawn in the overlay over the ask, a note made there goes with the answer by Send notes", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  await app.listen();
  try {
    const { project, ran } = routineRun(app, "Release notes run");
    const NAME = "release-notes.md";
    const WORDS = "Ships Friday at ten, with the new Inbox.";
    const att = uploadKept(app.hub, NAME, "text/markdown", Buffer.from(`# Release notes\n\n${WORDS}\n\n- Three screens\n- One fix\n`, "utf8"));
    const TITLE_ASK = "Approve the release notes";
    cmd(app.hub, "ask.raise", {
      thread: ran,
      title: TITLE_ASK,
      blocking: false,
      attachments: [{ kind: "file", at: `pill-att://${att}`, title: NAME, media_type: "text/markdown" }],
      parts: [{ kind: "approve", action: "Publish the notes", does: "Publishes them.", where: "the site", undo: "Take them down" }],
    });
    const ask = rows(app.hub, "ask").find((a) => a.title === TITLE_ASK && a.state === "open");
    assert.ok(ask, "the ask is open");

    step("opened from the ask: the overlay over it, its Back the ask's");
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(ask.id)} } })`);
    const FILE = `[...document.querySelectorAll('.main.akv .lge li button.ln')].find((b) => b.textContent.trim() === ${J(NAME)})`;
    await app.until(`!!${FILE}`, 20_000);
    await app.run(`(${FILE}.focus({ preventScroll: true }), ${FILE}.click(), true)`);
    const DRAWN = `(() => { const o = ${DLO}; const v = o?.querySelector('.dlv[data-context]'); return o && v ? { over: o.dataset.context, ctx: v.dataset.context, back: o.querySelector('.dlv-bar .dlv-close')?.getAttribute('aria-label') ?? null, heading: [...o.querySelectorAll('h1, h2, h3')].some((h) => h.textContent.trim() === 'Release notes'), words: o.textContent.includes(${J(WORDS)}), raw: o.textContent.includes('# Release notes') } : null; })()`;
    const shown = await app.until(`(() => { const d = ${DRAWN}; return d && d.words ? d : null; })()`, 20_000).catch(async (e) => {
      throw new Error(`${e.message}: never drawn: ${await app.run(`JSON.stringify({ dlo: ${MODAL}, title: document.querySelector('.dlo .dlv-title')?.textContent ?? null, opening: !!document.querySelector('.dlo .dlv-skel'), trouble: document.querySelector('.dlo .dlv-trouble, .dlo [role=alert]')?.textContent ?? null })`)}`);
    });
    assert.deepEqual([shown.over, shown.ctx, !!shown.back], ["ask", "ask", true], J(shown));
    assert.equal(shown.heading, true, `the Markdown drawn, its heading a heading: ${J(shown)}`);
    assert.equal(shown.raw, false, "never its source");

    step("a note on the file, counted in the overlay's foot");
    const NOTE = "Say which week the Inbox ships";
    const field = `document.querySelector('.dlo .dlv-notes-field textarea')`;
    if (!(await app.run(`!!${field}`))) await app.run(`document.querySelector('.dlo .dlv-notes-btn').click()`);
    await app.until(`!!${field}`, 10_000);
    await app.run(`(() => { const t = ${field}; t.value = ${J(NOTE)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await app.run(`document.querySelector('.dlo .dlv-notes-field button[type=submit]').click()`);
    await app.until(`(document.querySelector('.dlo .dlo-count')?.textContent ?? '').trim() === '1 note'`, 10_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await app.run(`JSON.stringify({ count: document.querySelector('.dlo .dlo-count')?.textContent ?? null, notes: document.querySelector('.dlo .dlv-notes')?.textContent?.slice(0, 300) ?? null })`)}`);
    });

    step("Done goes back to the ask, focus on the file's row; Send notes sends the note with the answer");
    await app.run(`document.querySelector('.dlo .dlo-done').click()`);
    await app.until(`!${DLO} && !document.querySelector('.main.akv')?.closest('[inert]')`, 10_000);
    await app.until(`document.activeElement === ${FILE}`, 3_000);
    const SEND = `[...document.querySelectorAll('.main.akv button')].find((b) => /^Send notes/.test(b.textContent.trim()))`;
    await app.until(`!!${SEND}`, 10_000);
    assert.equal(await app.run(`${SEND}.textContent.trim()`), "Send notes", "one note: Send notes");
    await app.run(`${SEND}.click()`);
    const end = Date.now() + 15_000;
    let answer = null;
    while (!answer && Date.now() < end) {
      answer = rows(app.hub, "ask").find((a) => a.id === ask.id)?.parts?.[0]?.answer ?? null;
      if (!answer) await sleep(150);
    }
    assert.ok(answer, "the ask answered");
    assert.ok(J(answer).includes(NOTE), `the note went with the answer: ${J(answer).slice(0, 400)}`);
    assert.ok(J(answer).includes(NAME), `named by the file it is on: ${J(answer).slice(0, 400)}`);
    noErrors(app);
  } finally {
    await app.close();
  }
});

test("phone 390: a gallery on the ask's own screen steps by Previous, Next and the arrows; Done, Back and Escape each close the overlay alone, pinch-zoom given and taken back", async (t) => {
  const app = await openApp({ width: 390, height: 844, chrome: COARSE, signal: t.signal });
  await app.listen();
  try {
    const { project, ran } = routineRun(app, "Gallery on a phone");
    const kept = cmd(app.hub, "picture.upload", { data: PNG });
    const src = kept?.result?.output?.at ?? kept?.output?.at ?? kept?.result?.at ?? null;
    assert.ok(src, J(kept).slice(0, 300));
    const TITLE_ASK = "Pick a take on the phone";
    cmd(app.hub, "ask.raise", {
      thread: ran,
      title: TITLE_ASK,
      blocking: false,
      blocks: [{ kind: "gallery", title: "Takes", items: [{ src, title: "First take" }, { src, title: "Second take" }, { src, title: "Third take" }] }],
      parts: [{ kind: "approve", action: "Use the first take", does: "Uses it.", where: "the site", undo: "Swap it back" }],
    });
    const ask = rows(app.hub, "ask").find((a) => a.title === TITLE_ASK && a.state === "open");
    assert.ok(ask, "the ask is open");
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(ask.id)} } })`);
    const THUMB = `document.querySelector('.main.akv .rbk-grid li button')`;
    await app.until(`!!${THUMB}`, 20_000);
    const ZOOM = `(document.querySelector('meta[name=viewport]')?.content ?? '')`;
    const zoomable = (z) => /user-scalable=yes/.test(z) && /maximum-scale=5/.test(z);
    const fixed = (z) => /user-scalable=no/.test(z) && /maximum-scale=1\b/.test(z);
    assert.ok(fixed(await app.run(ZOOM)), `the ask's screen never zooms: ${await app.run(ZOOM)}`);
    const NEXT = `document.querySelector('.dlo .dlv-sibs [data-step="1"]')`;
    const PREV = `document.querySelector('.dlo .dlv-sibs [data-step="-1"]')`;
    const open = async () => {
      await app.run(`(${THUMB}.focus({ preventScroll: true }), ${THUMB}.click(), true)`);
      await app.until(`${NAV} === '1 / 3' && ${TITLE} === 'First take' && ${MODAL}?.focusIn === true`, 15_000).catch(async (e) => {
        throw new Error(`${e.message}: ${await dump(app)}`);
      });
      const z = await app.run(ZOOM);
      assert.ok(zoomable(z), `open: a picture may be pinched closer: ${z}`);
    };
    const closed = async (how) => {
      await app.until(`!${DLO}`, 5_000);
      await sleep(300);
      const z = await app.run(ZOOM);
      assert.ok(fixed(z), `${how}: the page back at its own size: ${z}`);
      assert.equal(await app.run(SHOWN), ask.id, `${how}: the ask stays`);
      await app.until(`document.activeElement === ${THUMB}`, 3_000).catch(async (e) => {
        throw new Error(`${e.message}: ${how}: focus not back on the first picture: ${await dump(app)}`);
      });
    };

    step("phone: Next, then Previous: the focus goes to the name of the file come to");
    await open();
    await app.until(`!!${NEXT} && !!${PREV}`, 5_000);
    const box = await app.run(`[${NEXT}, ${PREV}, document.querySelector('.dlo .dlo-done')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), r.bottom <= innerHeight]; })`);
    for (const [w, h, inside] of box) assert.ok(w >= 44 && h >= 44 && inside, `a finger's target, on screen: ${J(box)}`);
    await press(app, NEXT);
    await app.until(`${NAV} === '2 / 3' && ${TITLE} === 'Second take'`, 5_000);
    const NAME = `document.querySelector('.dlo .dlv-title')`;
    await app.until(`document.activeElement === ${NAME}`, 3_000);
    await press(app, PREV);
    await app.until(`${NAV} === '1 / 3' && ${TITLE} === 'First take'`, 5_000);
    await app.until(`document.activeElement === ${NAME}`, 3_000);

    step("phone: the arrows step from the overlay itself, and stop at the ends");
    await app.run(`(${DLO}.focus({ preventScroll: true }), true)`);
    await key(app, "ArrowLeft");
    await sleep(400);
    assert.equal(await app.run(NAV), "1 / 3", "nothing before the first");
    await app.run(`(${DLO}.focus({ preventScroll: true }), true)`);
    await key(app, "ArrowRight");
    await app.until(`${NAV} === '2 / 3' && ${TITLE} === 'Second take'`, 5_000);
    await app.until(`${MODAL}?.focusIn === true`, 3_000);
    await app.run(`(${DLO}.focus({ preventScroll: true }), true)`);
    await key(app, "ArrowLeft");
    await app.until(`${NAV} === '1 / 3'`, 5_000);
    assert.ok(zoomable(await app.run(ZOOM)), "still zoomable while stepping");

    step("phone: Done closes it, pinch-zoom taken back, focus on the first picture");
    await press(app, `document.querySelector('.dlo .dlo-done')`);
    await closed("Done");

    step("phone: Close closes it the same way");
    await open();
    await press(app, `document.querySelector('.dlo .dlv-bar .dlv-close')`);
    await closed("Close");

    step("phone: Escape (a keyboard's, or a system Back's) closes it the same way");
    await open();
    await key(app, "Escape");
    await closed("Escape");
    assert.equal(askState(app, ask.id), "open", "nothing answered on the way");
    noErrors(app);
  } finally {
    await app.close();
  }
});
