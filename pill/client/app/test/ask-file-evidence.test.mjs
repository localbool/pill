// An ask's evidence that names a file where its thread runs, read in full (B65): a link to a path (absolute,
// `file://`, relative) is a button. While the ask is open, a text, data or code file it names opens in the Deliverable
// Overlay over the ask (`#26567` P2-1), its notes going with the answer, never in Files or beside the thread; Escape
// closes the overlay alone. While the ask is open, a picture it opens shows in the Deliverable
// Overlay over the ask (from the bytes already drawn, where it is), taking notes,
// and the notes go with the ask's answer (never on a draft), whatever thread raised it, a helper's included. Answered,
// they go on its thread's draft where that thread takes messages (a discussion), and a helper's only shows it. A picture
// the ask brings by its path is read with the ask's thread and drawn in place (Asks v2); one named by a `file://`
// address is never drawn in place, and is a button that opens it. A reference that is neither an address nor a file is
// its words, never drawn as a link; Escape in an open menu closes the menu alone.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const step = (what) => console.log(`step: ${what}`);
const J = JSON.stringify;

// One opaque pixel, a whole PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** The hub's `files` read stood in for: each file read is noted with its thread and path. */
const FAKE_FILES = `(() => {
  const W = (window.__ev = { calls: [], files: {} });
  const p = __pill.the();
  p.files = async (args) => {
    if (args.what === "file") W.calls.push({ thread: args.thread ?? null, path: args.path });
    const f = W.files[args.path];
    if (f === undefined) return { piece: { error: "No such file" } };
    return { piece: f };
  };
  return true;
})()`;

/** Opens an ask from the project's Needs you: in Focus it fills the column, whole, what it brings listed under Attached. */
async function readInFull(app, project, title) {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs" } })`);
  await app.until(`(() => { for (const b of document.querySelectorAll('.gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.gp .sa')) b.click(); return [...document.querySelectorAll('.ar')].some((r) => r.textContent.includes(${J(title)})); })()`, 20_000);
  await app.run(`[...document.querySelectorAll('.ar')].find((r) => r.textContent.includes(${J(title)})).click()`);
  await app.until(`document.querySelectorAll('.main.akv .lge li').length > 0`, 20_000);
}

/** The evidence as drawn: each row's control (a picture drawn in place is its button alone), its words, and whether it is drawn as a link. */
const evidence = `[...document.querySelectorAll('.main.akv .lge li')].map((li) => {
  const c = li.querySelector(':scope > .lge-pic') ?? li.children[1];
  return { tag: c.tagName.toLowerCase(), text: c.textContent.trim(), ln: c.classList.contains('ln'), type: c.getAttribute('type') };
})`;
/**
 * The Deliverable Overlay over the ask, once a file is open in it: its title, its context, whether it takes notes (its
 * foot counts them), and whether its picture is drawn. Null while nothing is open.
 */
const overlay = `(() => {
  const o = document.querySelector('.dlo');
  if (!o) return null;
  return { title: (o.querySelector('.dlv-title')?.textContent ?? '').trim(), context: o.querySelector('.dlv')?.dataset.context ?? null, notes: !!o.querySelector('.dlo-count'), img: !!o.querySelector('.dla-img'), rvx: !!document.querySelector('.rvx'),
    over: o.dataset.context ?? null, back: o.querySelector('.dlv-bar .u-cr-it[data-parent]>.u-cr-a')?.textContent.trim() ?? null, drawn: !!o.querySelector('.dlv[data-context]') };
})()`;
/** Waits for the overlay to show `title`, drawn: what it holds. */
const inOverlay = (app, title) => app.until(`(() => { const o = ${overlay}; return o && o.title === ${J(title)} && o.img ? o : null; })()`, 15_000);
/** Done (or the bar's Back, while the file still opens): back to the ask. */
async function closeOverlay(app) {
  await app.run(`(document.querySelector('.dlo .dlo-done') ?? document.querySelector('.dlo .dlv-bar .u-cr-it[data-parent]>.u-cr-a')).click()`);
  await app.until(`!document.querySelector('.dlo')`);
}
/** In the overlay: a note on the whole picture, with these words, in its Notes field. */
async function addNote(app, words) {
  const field = `document.querySelector('.dlo .dlv-notes-field textarea')`;
  if (!(await app.run(`!!${field}`))) await app.run(`document.querySelector('.dlo .dlv-notes-btn').click()`);
  await app.until(`!!${field}`);
  await app.run(`(() => { const t = ${field}; t.value = ${J(words)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await app.run(`document.querySelector('.dlo .dlv-notes-field button[type=submit]').click()`);
  await app.until(`(document.querySelector('.dlo .dlo-count')?.textContent ?? '').trim() === '1 note'`);
}
const button = (text) => `[...document.querySelectorAll('.main.akv .lge li button.ln')].find((b) => b.textContent.trim() === ${J(text)})`;

test("an ask's evidence that names a file opens it where its thread runs; a plain reference is its words", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await app.run(FAKE_FILES);
    await app.run(`(() => {
      const W = __ev, text = (t) => ({ size: t.length, text: t }), png = ${J(PNG)};
      W.files["/Users/a/plan.md"] = text("The plan, in full");
      W.files["/tmp/out/notes v2.md"] = text("Notes, second pass");
      W.files["out/report.md"] = text("The report");
      W.files["shots/chart.png"] = { size: atob(png).length, base64: png };
      W.files["/Users/a/icons/option-a.png"] = { size: atob(png).length, base64: png };
      W.files["/tmp/local.md"] = text("Read from this machine");
      W.files["/tmp/helper-log.md"] = text("What the helper saw");
      W.files["/tmp/helper-shot.png"] = { size: atob(png).length, base64: png };
      W.files["/tmp/out/shot.png"] = { size: atob(png).length, base64: png };
      W.files["assets/icon@2x.png"] = { size: atob(png).length, base64: png };
      W.files["node_modules/@scope/pkg/README.md"] = text("The package's readme");
      W.files["data/rows.jsonl"] = text('{"row":1}');
      return true;
    })()`);
    const project = app.world.projects[0];
    const hive = new Set(rows(app.hub, "role").filter((r) => r.project_role === "hive").map((r) => r.id));
    const discussion = rows(app.hub, "thread").find((t) => t.project === project && hive.has(t.role) && t.state !== "archived" && !(Number(t.snoozed_until ?? 0) > Date.now()) && t.origin?.kind !== "routine" && t.parent?.as !== "helper");
    assert.ok(discussion, "the seed has a discussion");
    const helper = madeId(cmd(app.hub, "thread.create", { project, title: "A helper with evidence", parent: { thread: discussion.id, as: "helper" } }));
    assert.ok(helper, "made a helper");

    const raise = (thread, title, attachments) => {
      const out = cmd(app.hub, "ask.raise", {
        thread,
        title,
        blocking: false,
        attachments,
        parts: [{ kind: "approve", action: "Ship it", does: "Ships the change.", where: "dev", undo: "Roll it back" }],
      });
      assert.ok(rows(app.hub, "ask").some((a) => a.title === title && a.state === "open"), J(out).slice(0, 600));
    };
    const DISCUSSED = "Does the plan hold up";
    raise(discussion.id, DISCUSSED, [
      { kind: "link", at: "/Users/a/plan.md", title: "Plan" },
      { kind: "link", at: "file:///tmp/out/notes%20v2.md" },
      { kind: "link", at: "out/report.md" },
      { kind: "picture", at: "shots/chart.png" },
      { kind: "link", at: "ABC-123", title: "Ticket ABC-123" },
      { kind: "link", at: "mailto:ops@example.com" },
      { kind: "link", at: "https://example.com/launch", title: "Launch plan" },
      // The owner's own case: a picture an agent made, linked by its absolute path, titled and noted.
      { kind: "link", at: "/Users/a/icons/option-a.png", title: "option-a.png", note: "Option A" },
      { kind: "link", at: "file://localhost/tmp/local.md" },
      { kind: "link", at: "file://server/share/x.md" },
      { kind: "link", at: "v1.2.3" },
      { kind: "link", at: "pill.dev" },
      { kind: "link", at: "javascript:alert(1)" },
      { kind: "link", at: "data:text/plain,hi" },
      { kind: "link", at: "HTTPS://example.com/upper", title: "Upper case" },
      // A picture that names no file: its words, never drawn as a link.
      { kind: "picture", at: "Figure 3" },
      // A picture by a `file://` address: never drawn in place (`mayShow`), so a button that opens it.
      { kind: "picture", at: "file:///tmp/out/shot.png" },
      // An `@` in a folder's or a file's name is a file; one in a bare name, an address.
      { kind: "link", at: "assets/icon@2x.png" },
      { kind: "link", at: "node_modules/@scope/pkg/README.md" },
      { kind: "link", at: "icon@2x.png" },
      // A text file named by an extension of the longer list.
      { kind: "link", at: "data/rows.jsonl" },
    ]);
    const HELPED = "Is the helper's finding right";
    raise(helper, HELPED, [
      { kind: "link", at: "/tmp/helper-log.md" },
      { kind: "picture", at: "/tmp/helper-shot.png" },
      { kind: "link", at: "/tmp/helper-shot.png", title: "The shot, by its path" },
    ]);

    step("from a discussion: files are buttons, a reference is words, a web address a link");
    await readInFull(app, project, DISCUSSED);
    await app.until(`${evidence}.length === 21 && !!document.querySelector('.main.akv .lge li .lge-pic img')`, 15_000);
    assert.deepEqual(await app.run(evidence), [
      { tag: "button", text: "Plan", ln: true, type: "button" },
      { tag: "button", text: "notes v2.md", ln: true, type: "button" },
      { tag: "button", text: "report.md", ln: true, type: "button" },
      { tag: "button", text: "chart.png", ln: true, type: "button" },
      { tag: "span", text: "Ticket ABC-123", ln: false, type: null },
      { tag: "span", text: "mailto:ops@example.com", ln: false, type: null },
      { tag: "a", text: "Launch plan", ln: true, type: null },
      { tag: "button", text: "option-a.png", ln: true, type: "button" },
      { tag: "button", text: "local.md", ln: true, type: "button" },
      { tag: "span", text: "file://server/share/x.md", ln: false, type: null },
      { tag: "span", text: "v1.2.3", ln: false, type: null },
      { tag: "span", text: "pill.dev", ln: false, type: null },
      { tag: "span", text: "javascript:alert(1)", ln: false, type: null },
      { tag: "span", text: "data:text/plain,hi", ln: false, type: null },
      { tag: "a", text: "Upper case", ln: true, type: null },
      { tag: "span", text: "Figure 3", ln: false, type: null },
      { tag: "button", text: "shot.png", ln: true, type: "button" },
      { tag: "button", text: "icon@2x.png", ln: true, type: "button" },
      { tag: "button", text: "README.md", ln: true, type: "button" },
      { tag: "span", text: "icon@2x.png", ln: false, type: null },
      { tag: "button", text: "rows.jsonl", ln: true, type: "button" },
    ]);
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.main.akv .lge li a.ln')].map((a) => a.getAttribute('target'))`), ["_blank", "_blank"]);
    assert.equal(await app.run(`${button("option-a.png")}.closest('li').querySelector('.q')?.textContent`), "Option A", "its note beside it");
    assert.ok(await app.run(`__ev.calls.some((c) => c.thread === ${J(discussion.id)} && c.path === "shots/chart.png")`), "the picture read with the ask's thread");

    step("an absolute path, a file:// address and a relative path open in the overlay over the ask, their notes going with its answer, never in Files or beside the thread");
    for (const [label, path] of [
      ["Plan", "/Users/a/plan.md"],
      ["notes v2.md", "/tmp/out/notes v2.md"],
      ["report.md", "out/report.md"],
      ["local.md", "/tmp/local.md"],
      ["README.md", "node_modules/@scope/pkg/README.md"],
      ["rows.jsonl", "data/rows.jsonl"],
    ]) {
      const hash = await app.run(`location.hash`);
      const base = path.split("/").pop();
      await app.run(`${button(label)}.click()`);
      // Called by its title, keeping the file's own ending (`withOverrides`), once drawn over the ask.
      const titles = [label, base, `${label}.${base.split(".").pop()}`];
      const at = await app
        .until(`(() => { const o = ${overlay}; return o && o.over === "ask" && ${J(titles)}.includes(o.title) ? o : null; })()`, 15_000)
        .catch(async (e) => {
          throw new Error(`${e.message}: ${await app.run(`JSON.stringify({ hash: location.hash, main: document.querySelector('.main')?.className, dlo: ${overlay}, dlp: !!document.querySelector('.dlp'), toast: document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-t, [role=status].toast, .toast')?.textContent ?? null })`)}`);
        });
      console.log(`opened ${label}: ${J(at)}`);
      // Over the ask, its notes for the answer (the overlay's own context, its Back the ask's), drawn or still opening.
      assert.deepEqual([at.over, !!at.back, at.rvx], ["ask", true, false], `over the ask, named in its trail: ${J(at)}`);
      if (at.drawn) assert.deepEqual([at.context, at.notes], ["ask", true], `taking notes for its answer: ${J(at)}`);
      assert.equal(await app.run(`location.hash`), hash, "the ask stays where it is: never Files, never the thread");
      assert.equal(await app.run(`!!document.querySelector('.dlp')`), false, "never beside the thread");
      await closeOverlay(app);
      assert.ok(await app.run(`!!document.querySelector('.main.akv .lge')`), "back on the ask");
    }

    step("a picture the ask brings by its path is read with the ask's thread, drawn in place, and opens in the overlay from those bytes, taking notes");
    assert.ok(await app.run(`[...document.querySelectorAll('.main.akv .lge li .lge-pic')].some((b) => b.textContent.trim() === "chart.png" && !!b.querySelector('img')?.getAttribute('src'))`), "drawn in place");
    await app.run(`__ev.calls.length = 0, ${button("chart.png")}.click()`);
    let shown = await inOverlay(app, "chart.png");
    assert.deepEqual([shown.context, shown.notes, shown.rvx], ["ask", true, false], J(shown));
    assert.deepEqual(await app.run(`__ev.calls`), [], "never read again: the bytes drawn in place");
    await closeOverlay(app);

    step("a picture by a file:// address is the clip-icon button beside \"A picture\", and opens in the overlay at once, taking notes");
    assert.equal(await app.run(`${button("shot.png")}.closest('li').querySelector('.q')?.textContent`), "A picture");
    assert.equal(await app.run(`!!${button("shot.png")}.closest('li').querySelector('.lge-pic')`), false, "not drawn in place");
    await app.run(`${button("shot.png")}.click()`);
    shown = await app.until(`(() => { const o = ${overlay}; return o && o.title === "shot.png" ? o : null; })()`, 15_000);
    // Read by the surface from where its thread runs (the stand-in machine holds none of these files: its trouble shows
    // in the overlay, never a popup).
    assert.equal(shown.rvx, false, J(shown));
    await closeOverlay(app);

    step("an @ in a folder's or a file's name opens the file");
    await app.run(`${button("icon@2x.png")}.click()`);
    await inOverlay(app, "icon@2x.png");
    await closeOverlay(app);

    step("the owner's case: a titled picture linked by its absolute path opens in the overlay; its notes go with the ask's open answer, never on a draft");
    const draftKeys = (thread) => `Object.keys(localStorage).filter((k) => k.startsWith('pill:') && k.endsWith(${J(`:${thread}`)})).sort()`;
    const keysBefore = await app.run(draftKeys(discussion.id));
    await app.run(`${button("option-a.png")}.click()`);
    await inOverlay(app, "option-a.png");
    await addNote(app, "Option A's corner is clipped");
    await closeOverlay(app);
    await app.until(`[...document.querySelectorAll('.main.akv .ank .ankc')].some((c) => c.textContent.includes("Option A's corner is clipped"))`, 15_000);
    assert.deepEqual(await app.run(draftKeys(discussion.id)), keysBefore, "no draft entry");
    assert.equal(await app.run(`Object.keys(localStorage).some((k) => k.startsWith('pill:notes:') && (localStorage.getItem(k) ?? '').includes("Option A's corner"))`), false, "the note is on no draft");

    step("what is no file here reads nothing when tapped: a reference, a version, a domain, another host, a script, data, a bare name with an @");
    for (const words of ["Ticket ABC-123", "v1.2.3", "pill.dev", "file://server/share/x.md", "javascript:alert(1)", "data:text/plain,hi", "Figure 3", "icon@2x.png"]) {
      await app.run(`__ev.calls.length = 0, [...document.querySelectorAll('.main.akv .lge li > span')].find((s) => s.textContent === ${J(words)}).click()`);
      assert.deepEqual(await app.run(`__ev.calls`), [], words);
      assert.equal(await app.run(`!!document.querySelector('.rvx, .dlo')`), false, words);
    }

    step("Escape (a system Back's) from a file opened from the evidence closes the overlay alone: the ask stays, read in full");
    await app.run(`${button("Plan")}.click()`);
    await app.until(`(() => { const o = ${overlay}; return o && o.over === "ask" ? o : null; })()`, 15_000);
    await app.run(`(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
    await app.until(`!document.querySelector('.dlo')`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await app.run(`!!document.querySelector('.main.akv .lge')`), true, "the ask is still read in full");

    step("Escape in an open menu closes the menu, and the ask stays open");
    await app.run(`(() => {
      const m = document.createElement('div');
      m.setAttribute('role', 'menu');
      m.id = 'probe-menu';
      m.textContent = 'A menu';
      document.body.append(m);
      m.addEventListener('keydown', (e) => e.key === 'Escape' && (e.preventDefault(), m.remove()));
      m.tabIndex = -1;
      m.focus();
      return true;
    })()`);
    await app.run(`document.getElementById('probe-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await app.run(`!!document.getElementById('probe-menu')`), false, "the menu closed");
    assert.equal(await app.run(`!!document.querySelector('.main.akv .lge')`), true, "the ask is still read in full");

    step("with nothing over it, Escape still closes the ask");
    await app.run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
    await app.until(`!document.querySelector('.main.akv .lge')`);

    step("from a helper, which takes no messages: a file still opens; while its ask is open, a picture's notes go with the answer");
    await readInFull(app, project, HELPED);
    await app.until(`${evidence}.length === 3 && ${evidence}.every((e) => e.tag === 'button') && !!document.querySelector('.main.akv .lge li .lge-pic img')`, 20_000);
    assert.deepEqual(await app.run(`${evidence}.map((e) => e.text)`), ["helper-log.md", "helper-shot.png", "The shot, by its path"]);
    await app.run(`${button("helper-log.md")}.click()`);
    const helperAt = await app.until(`(() => { const o = ${overlay}; return o && o.over === "ask" && o.title === "helper-log.md" ? o : null; })()`, 15_000);
    assert.deepEqual([helperAt.over, !!helperAt.back], ["ask", true], `over its ask, notes for the answer: ${J(helperAt)}`);
    await closeOverlay(app);
    const helperKeys = await app.run(draftKeys(helper));
    await app.run(`${button("The shot, by its path")}.click()`);
    await inOverlay(app, "The shot, by its path.png");
    await addNote(app, "The shot misses the footer");
    await closeOverlay(app);
    await app.until(`[...document.querySelectorAll('.main.akv .ank .ankc')].some((c) => c.textContent.includes('The shot misses the footer'))`, 15_000);
    assert.deepEqual(await app.run(draftKeys(helper)), helperKeys, "no draft entry for the helper");

    step("the helper's picture the ask brings: drawn in place, its notes go with the ask's open answer");
    await app.run(`${button("helper-shot.png")}.click()`);
    assert.equal((await inOverlay(app, "helper-shot.png")).notes, true, "takes notes for the answer");
    await closeOverlay(app);

    // Answered: an ask's own screen. Its evidence's notes go on its thread's draft where that thread takes messages.
    const answerAll = (title) => {
      const a = rows(app.hub, "ask").find((x) => x.title === title);
      for (const p of a.parts) {
        const out = cmd(app.hub, "ask.answer", { ask: a.id, part: p.id, value: { kind: "yes" } });
        assert.ok(out.ok !== false, J(out).slice(0, 400));
      }
      assert.ok(rows(app.hub, "ask").some((x) => x.id === a.id && x.state !== "open"), `${title} answered`);
      return a.id;
    };
    const ownButton = (text) => `[...document.querySelectorAll('.main.akv .lge li button.ln')].find((b) => b.textContent.trim() === ${J(text)})`;
    const openAnswered = async (id, text) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(id)} } })`);
      // The page has the answer too, not only the hub: an ask it still holds open takes notes with its answer.
      await app.until(`(document.querySelector(${J(`.main.akv[data-ask="${id}"]`)})?.dataset.state ?? 'open') !== 'open'`, 20_000);
      await app.until(`!!${ownButton(text)}`, 20_000);
      await app.run(`${ownButton(text)}.click()`);
      return app.until(`(() => { const o = ${overlay}; return o && o.img ? o : null; })()`, 15_000);
    };

    step("answered, from a helper: a picture its link opens is only shown, no Add notes");
    const helped = answerAll(HELPED);
    const viewOnly = await openAnswered(helped, "The shot, by its path");
    assert.equal(viewOnly.notes, false, `no notes: ${J(viewOnly)}`);
    await closeOverlay(app);

    step("answered, from a discussion: a picture its link opens takes notes, for the thread's next message");
    const discussed = answerAll(DISCUSSED);
    const drafted = await openAnswered(discussed, "option-a.png");
    assert.equal(drafted.notes, true, `takes notes: ${J(drafted)}`);
    assert.equal(drafted.context, "thread", "for the thread's next message");
    await closeOverlay(app);
  } finally {
    await app.close();
  }
});
