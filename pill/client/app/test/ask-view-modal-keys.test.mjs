// An open ask's own keys (`asks/AskView.tsx`: J and K step, A answers, Escape goes back to the list) stay out of what
// is over the ask or beside it (#24965, Review 1 P2-1 and Minor 1):
//
// - Escape on a toast is the toast's. With a pinned file Expanded over the ask (`asks/PinFrame.tsx`) and the page's
//   first toast raised after the ask opened, the ask's key listener was put on the window before the toasts' (the toast
//   host is put on the page by its first toast), so it took Escape first: back to the list, the file still open, the
//   toast still up. Now the toast goes, and the ask and its file stay.
// - A modal over the ask (a view's full screen, any `aria-modal` dialog) has J, K, A and Escape even when the focus is
//   on the page's body, not in it: the ask neither steps, nor answers, nor leaves. With the modal gone, J steps again.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;

const view = (id) => `document.querySelector(${J(`.main.akv[data-ask="${id}"]`)})`;
const li = (id) => `document.querySelector(${J(`.main .akrl > li[data-ask-id="${id}"]`)})`;
/** The ask on screen: the one open ask view drawn, by its id. */
const SHOWN = `(() => { const m = [...document.querySelectorAll('.main.akv[data-ask]')].find((e) => e.getClientRects().length > 0); return m ? m.dataset.ask : null; })()`;

const KEYS = {
  j: { key: "j", code: "KeyJ", text: "j", windowsVirtualKeyCode: 74 },
  k: { key: "k", code: "KeyK", text: "k", windowsVirtualKeyCode: 75 },
  a: { key: "a", code: "KeyA", text: "a", windowsVirtualKeyCode: 65 },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
};
/** A key pressed and let go by the browser's own keyboard, at what has the focus. */
const press = async (app, name) => {
  const k = KEYS[name];
  await app.send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...k });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
};

/** A project of the test's own (the demo's hold asks enough that a group shows only its first few), and its thread. */
function world(app, name) {
  const project = made(cmd(app.hub, "project.create", { name }));
  assert.ok(project, "the project");
  const thread = made(cmd(app.hub, "thread.create", { project, title: `${name}: the thread` }));
  assert.ok(thread, "the thread");
  return { project, thread };
}

function raise(app, thread, title, extra = {}) {
  cmd(
    app.hub,
    "ask.raise",
    {
      title,
      context: "The launch needs a day before Friday.",
      parts: [{ id: "day", kind: "choice", question: "Which day do we ship?", options: [{ id: "fri", label: "Friday", consequence: "Before the weekend." }, { id: "mon", label: "Monday", consequence: "A quieter start." }], recommended: "fri" }],
      ...extra,
    },
    thread,
  );
  const id = rows(app.hub, "ask").find((a) => a.title === title)?.id;
  assert.ok(id, `${title} raised`);
  return id;
}

/** Opened from the Inbox list, as the member opens one: the ask is then one of a queue, with its keys. */
async function openFromList(app, project, id) {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs" } })`);
  await app.until(`!!${li(id)}?.querySelector('.ar')`, 20_000);
  await app.until(`__pillFocus.pressCounts(${J(`row:${id}`)}, performance.now())`, 10_000);
  await app.run(`${li(id)}.querySelector('.ar').click()`);
  await app.until(`!!${view(id)} && __pillFocus.openedFromList() === ${J(id)}`, 20_000);
}

const askState = (app, id) => rows(app.hub, "ask").find((a) => a.id === id)?.state;

test("P2-1: Escape on the page's first toast, raised over a pinned file Expanded on an open ask, takes the toast down; the ask and the file stay", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  await app.listen();
  try {
    const { project, thread } = world(app, "Toast over a pin");
    const deliverable = registerKept(app.hub, { project, thread, name: "Launch note.md", mime: "text/markdown", bytes: Buffer.from("# Launch note\n\n- Ships Friday at 10:00\n- Three new screens, one fix\n", "utf8") });
    const d = hubRead(app.hub, "deliverables.get", { deliverable });
    const head = d?.head?.id ?? d?.deliverable?.head_revision ?? null;
    assert.ok(head, `the deliverable's head: ${J(d).slice(0, 400)}`);
    const id = raise(app, thread, "Sign off the launch note");
    raise(app, thread, "Pick the release day");
    cmd(app.hub, "deliverable.pin", { ask: id, deliverables: [{ deliverable, revision: head }] });

    step("the ask opened from the list, before any toast on the page");
    await openFromList(app, project, id);
    const PIN = `${view(id)}.querySelector('.akpin')`;
    await app.until(`!!${PIN}?.querySelector('.akp-file[data-placement="panel"] .dlv-expand')`, 30_000);

    step("the pinned file Expanded over the ask");
    await app.run(`${PIN}.querySelector('.dlv-expand').click()`);
    const OPEN = `!!${PIN}?.querySelector('.akp-file[data-placement="fullpage"]')`;
    await app.until(OPEN, 10_000);
    await sleep(300);
    // The case Review 1 found: the toasts' key listener is put on the window by the page's first toast, after the ask's.
    assert.equal(await app.run(`!!document.querySelector('.u-toasts')`), false, "no toast has been on the page yet");

    step("the page's first toast raised now, its action focused");
    await app.run(`(__pill.toast({ id: "over-pin", text: "Saved", action: { label: "Undo", run: () => {} } }), true)`);
    const A = `document.querySelector('.u-toast-item[data-toast="over-pin"]:not([data-leaving]) .u-toast-a')`;
    await app.until(`!!${A} && !${A}.closest('[inert]') && !document.querySelector('.u-toast-item[data-toast="over-pin"]').dataset.entering && !document.querySelector('.u-toast-item[data-toast="over-pin"]').getAnimations().length`, 5_000);
    await app.run(`(${A}.focus({ preventScroll: true }), true)`);
    assert.equal(await app.run(`document.activeElement === ${A}`), true, "the toast's action has the focus");

    step("Escape: the toast's, not the ask's nor the file's");
    await press(app, "Escape");
    await app.until(`!document.querySelector('.u-toast-item[data-toast="over-pin"]:not([data-leaving])')`, 5_000);
    await sleep(400);
    const after = await app.run(`({ shown: ${SHOWN}, open: ${OPEN}, list: !!document.querySelector('.main .akrl') && document.querySelector('.main .akrl').getClientRects().length > 0 })`);
    assert.equal(after.shown, id, `the ask is still on screen: ${J(after)}`);
    assert.equal(after.open, true, `its file is still Expanded: ${J(after)}`);
    assert.equal(askState(app, id), "open", "nothing answered");

    const errors = app.said.filter((s) => s.level === "error" && !s.text.startsWith("[network]")).map((s) => s.text.slice(0, 300));
    assert.deepEqual(errors, [], "no errors on the console");
  } finally {
    await app.close();
  }
});

test("Minor 1: under a view's full screen or any aria-modal dialog, with the focus on the body, J, K, A and Escape are never the ask's", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  await app.listen();
  try {
    const { project, thread } = world(app, "Keys under a modal");
    const id = raise(app, thread, "Pick the overview direction", {
      blocks: [{ kind: "html_view", title: "Direction A", html: `<div style="padding:16px"><h2 style="margin:0 0 6px">Overview</h2><p style="margin:0">Two columns of cards.</p></div>` }],
    });
    const other = raise(app, thread, "Pick the release day");

    await openFromList(app, project, id);
    const FULL_BTN = `${view(id)}?.querySelector('.vhv .vtb button[aria-label="Full screen"]')`;
    await app.until(`!!${FULL_BTN}`, 20_000);

    /** Every key with the focus on the body: the ask never moves, never answers, never leaves. */
    const keysHeld = async (what, keys) => {
      for (const k of keys) {
        await app.run(`(document.activeElement?.blur?.(), true)`);
        assert.equal(await app.run(`document.activeElement === document.body`), true, `${what}: the focus is on the body`);
        await press(app, k);
        await sleep(250);
        assert.equal(await app.run(SHOWN), id, `${what}: ${k} leaves the ask where it is`);
        assert.equal(askState(app, id), "open", `${what}: ${k} answers nothing`);
      }
    };

    step("a view's full screen over the ask");
    await app.run(`${FULL_BTN}.click()`);
    const FULL = `document.querySelector('.vhv-scrim > .vhv.vfull[aria-modal="true"]')`;
    await app.until(`!!${FULL}`, 10_000);
    await sleep(300);
    await keysHeld("under full screen", ["j", "k", "a"]);
    step("Escape under full screen is full screen's: it goes, the ask stays");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await press(app, "Escape");
    await app.until(`!${FULL}`, 5_000);
    await sleep(250);
    assert.equal(await app.run(SHOWN), id, "Escape left full screen, not the ask");

    step("an aria-modal dialog over the ask");
    await app.run(`(() => { const d = document.createElement('div'); d.id = 'modal-over'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-label', 'Over the ask'); d.style.cssText = 'position:fixed;inset:30%;background:#333;z-index:9999'; d.textContent = 'Over the ask'; document.body.append(d); return true; })()`);
    await keysHeld("under a dialog", ["j", "k", "a", "Escape"]);
    await app.run(`(document.getElementById('modal-over').remove(), true)`);

    step("the dialog gone: J (or K, from the queue's end) steps to the other ask again");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await press(app, "j");
    await sleep(600);
    if ((await app.run(SHOWN)) === id) {
      await app.run(`(document.activeElement?.blur?.(), true)`);
      await press(app, "k");
    }
    await app.until(`${SHOWN} === ${J(other)}`, 10_000);
    assert.equal(askState(app, id), "open", "and nothing was answered on the way");

    const errors = app.said.filter((s) => s.level === "error" && !s.text.startsWith("[network]")).map((s) => s.text.slice(0, 300));
    assert.deepEqual(errors, [], "no errors on the console");
  } finally {
    await app.close();
  }
});
