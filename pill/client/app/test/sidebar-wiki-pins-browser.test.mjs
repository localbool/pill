// Sidebar-pinned Wiki docs in the app, against a real hub (waves/active #30646): a project doc pinned to the sidebar
// from its More ("Pin to sidebar") sits inline after Roles with the book-open icon, is the open row while its doc is,
// opens its doc from the sidebar, and is unpinned from the same More, the doc never prompt-pinned on the way; Rules'
// More offers it too (its own prompt pin off); a pin's own address leads on to its doc; All views counts it as a wiki
// doc with Open and Unpin from sidebar alone. A doc renamed in the Wiki renames its pin wherever it is shown (unless the
// member gave the pin a label of its own), and a thread's suggested pin of an archived doc offers no Pin to sidebar.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const hubRead = (hub, name, args) => JSON.parse(execFileSync(HUB, ["read", name, JSON.stringify(args), "--data", hub]).toString()).result;
const q = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const MENU_ITEMS = `[...document.querySelectorAll('.u-menu .u-menu-i')].map(m => { const l = m.querySelector('.u-menu-l'); return { label: (l?.firstChild?.textContent ?? m.textContent).trim(), off: m.getAttribute('aria-disabled') === 'true' || m.hasAttribute('data-disabled') }; })`;
const docTitle = `document.getElementById('wk-dt')?.textContent`;

/** The doc's More: its items, or `pick` picked. */
async function more(app, pick) {
  await app.until(`!document.querySelector('.u-menu .u-menu-i')`);
  await app.until(`!!document.querySelector('.wk .wk-bar .wk-more')`);
  await app.run(`document.querySelector('.wk .wk-bar .wk-more').click()`);
  const items = await app.until(`(() => { const i = ${MENU_ITEMS}; return i.length > 0 && i; })()`);
  if (pick) {
    assert.ok(items.some((i) => i.label === pick && !i.off), `"${pick}" under More: ${q(items)}`);
    await app.run(`[...document.querySelectorAll('.u-menu .u-menu-i')].find(m => (m.querySelector('.u-menu-l')?.firstChild?.textContent ?? m.textContent).trim() === ${q(pick)}).click()`);
  } else {
    await app.until(`!!document.activeElement?.closest('[role=menu]')`, 5_000).catch(() => {});
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  await app.until(`!document.querySelector('.u-menu .u-menu-i')`);
  return items;
}

test("a project doc pinned to the sidebar from its More: inline after Roles, the open row, opened, unpinned, never prompt-pinned", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const project = app.world.projects[0];
    hubCmd(app.hub, "wiki.write", { project, slug: "ops/launch-runbook", title: "Launch runbook", summary: "Steps for launch day", body: "## Before\n\n- Freeze the branch\n" });
    const row = `[...document.querySelectorAll('.col li.vw-li > [data-view]')].find(r => r.querySelector('.one')?.textContent === 'Launch runbook')`;
    const pins = () => hubRead(app.hub, "sidebar_page.list", { project }).pages.filter((p) => p.wiki_page);
    const promptPinned = (slug = "ops/launch-runbook") => hubRead(app.hub, "wiki.read", { project, slug }).page.pinned;

    step("pinned from its More: a row in the project's column with the book-open icon, the open one");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", slug: "ops/launch-runbook" } })`);
    await app.until(`${docTitle} === 'Launch runbook'`, 20_000);
    const before = await more(app);
    const labels = before.map((i) => i.label);
    assert.ok(labels.includes("Pin to top of Wiki") && labels.includes("Pin to sidebar") && !labels.includes("Pin to the top"), q(labels));
    await more(app, "Pin to sidebar");
    await app.until(`!!${row}`, 15_000);
    assert.equal(pins().length, 1, q(pins()));
    assert.equal(pins()[0].icon, "book-open");
    assert.equal(promptPinned(), false, "a sidebar pin is no prompt pin");
    await app.until(`${row}?.getAttribute('aria-current') === 'page'`);
    // One open row in the nav (a row says it by `aria-current`, the slot's `page`, the Wiki row's `true`): the pin, never
    // the Wiki row beside it.
    const current = await app.run(`[...document.querySelectorAll('.col [aria-current]')].map((e) => e.textContent.trim())`);
    assert.ok(current.includes("Launch runbook") && !current.some((t) => /^Wiki(\d|$)/.test(t)), q(current));
    // After Roles, among the project's rows: never under the Wiki row as a child.
    assert.equal(await app.run(`(() => { const li = ${row}.closest('li'); let p = li.previousElementSibling; while (p && p.classList.contains('vw-li')) p = p.previousElementSibling; return p?.textContent.trim().startsWith('Roles') ?? null; })()`), true);

    step("another doc open: the row is not the open one; picked, it opens its doc in the Wiki");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", slug: "rules" } })`);
    await app.until(`${docTitle} === 'Rules' && !${row}?.hasAttribute('aria-current')`);
    const onRules = await app.run(`[...document.querySelectorAll('.col [aria-current]')].map((e) => e.textContent.trim())`);
    assert.ok(onRules.some((t) => /^Wiki(\d|$)/.test(t)) && !onRules.includes("Launch runbook"), q(onRules));
    step("Rules' More: Pin to sidebar free, its prompt pin off");
    const rules = await more(app);
    assert.equal(rules.find((i) => i.label === "Unpin from top")?.off, true, q(rules));
    assert.equal(rules.find((i) => i.label === "Pin to sidebar")?.off, false, q(rules));
    await app.run(`${row}.click()`);
    await app.until(`${docTitle} === 'Launch runbook' && /\\/wiki\\/ops(%2F|\\/)launch-runbook$/.test(location.hash)`);

    step("moved in the Wiki: the pin keeps its doc and opens it at its new slug");
    hubCmd(app.hub, "wiki.move", { project, from: "ops/launch-runbook", to: "ops/runbook" });
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "none" } })`);
    await app.until(`!!${row}`);
    await app.run(`${row}.click()`);
    await app.until(`${docTitle} === 'Launch runbook' && /\\/wiki\\/ops(%2F|\\/)runbook$/.test(location.hash)`, 15_000);

    step("its own address leads on to its doc");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "view", slug: ${q(pins()[0].slug)} } })`);
    await app.until(`${docTitle} === 'Launch runbook' && /\\/wiki\\/ops(%2F|\\/)runbook$/.test(location.hash)`, 15_000);

    step("All views: named a wiki doc, Open and Unpin from sidebar alone");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "views" } })`);
    await app.until(`/Launch runbook\\s*Wiki doc/.test(document.querySelector('.vw-index')?.textContent ?? '')`, 15_000).catch(async (e) => {
      const at = await app.run(`({ hash: location.hash, bar: document.querySelector('.vw-index .u-bar')?.textContent ?? null, index: document.querySelector('.vw-index')?.textContent.slice(0, 300) ?? null })`);
      throw new Error(`${e.message}\n${q(at)}`);
    });
    await app.run(`document.querySelector('.vw-index [aria-label="Actions for Launch runbook"]').click()`);
    const ledger = await app.until(`(() => { const i = ${MENU_ITEMS}; return i.length > 0 && i.map((x) => x.label); })()`);
    assert.deepEqual(ledger, ["Open", "Unpin from sidebar"]);
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });

    step("unpinned from its More: the row goes, the doc stays as it was");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", slug: "ops/runbook" } })`);
    await app.until(`${docTitle} === 'Launch runbook'`);
    await more(app, "Unpin from sidebar");
    await app.until(`!${row}`, 15_000);
    assert.equal(pins().length, 0);
    assert.equal(promptPinned("ops/runbook"), false);
    assert.equal(hubRead(app.hub, "wiki.read", { project, slug: "ops/runbook" }).page.title, "Launch runbook", "the doc itself kept");
  } finally {
    await app.close();
  }
});

test("a doc renamed in the Wiki renames its pin on the sidebar and in All views; a pin with a label of its own keeps it", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const project = app.world.projects[0];
    const doc = (slug) => rows(app.hub, "wiki_page").find((p) => p.project === project && p.slug === slug);
    const rowTitled = (title) => `!![...document.querySelectorAll('.col li.vw-li > [data-view] .one')].find(e => e.textContent === ${q(title)})`;
    for (const [slug, title] of [["plans/q3", "Q3 plan"], ["plans/team", "Team plan"]]) hubCmd(app.hub, "wiki.write", { project, slug, title, summary: `About ${title}`, body: "Body.\n" });
    cmd(app.hub, "sidebar_page.upsert", { project, wiki_page: doc("plans/q3").id });
    cmd(app.hub, "sidebar_page.upsert", { project, wiki_page: doc("plans/team").id, title: "Our team" });
    const retitle = (slug, title) => {
      const d = doc(slug);
      cmd(app.hub, "wiki.write", { project, slug, title, body: d.body, expected_version: d.version, change_summary: "Renamed" });
    };

    step("both pins on the sidebar: one wearing its doc's title, one its own label");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "none" } })`);
    await app.until(`${rowTitled("Q3 plan")} && ${rowTitled("Our team")}`, 20_000);

    step("both docs renamed: the default-titled pin follows live, the labelled one stays");
    retitle("plans/q3", "Q3 roadmap");
    retitle("plans/team", "Team roadmap");
    await app.until(`${rowTitled("Q3 roadmap")} && !${rowTitled("Q3 plan")}`, 15_000);
    assert.equal(await app.run(rowTitled("Our team")), true);
    assert.equal(await app.run(rowTitled("Team roadmap")), false, "a label of the member's own is never replaced");
    const pins = hubRead(app.hub, "sidebar_page.list", { project }).pages.filter((p) => p.wiki_page);
    assert.deepEqual(pins.map((p) => p.title).sort(), ["Our team", "Q3 roadmap"], q(pins));

    step("All views shows the new title and the kept label");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "views" } })`);
    await app.until(`!!document.querySelector('.vw-index [aria-label="Actions for Q3 roadmap"]') && !!document.querySelector('.vw-index [aria-label="Actions for Our team"]')`, 15_000);
    assert.equal(await app.run(`!!document.querySelector('.vw-index [aria-label="Actions for Q3 plan"]')`), false);
    assert.equal(await app.run(`!!document.querySelector('.vw-index [aria-label="Actions for Team roadmap"]')`), false);

    step("renamed again (A -> B -> C) while All views is open: it follows there too");
    retitle("plans/q3", "Q3 launch roadmap");
    await app.until(`!!document.querySelector('.vw-index [aria-label="Actions for Q3 launch roadmap"]')`, 15_000);
  } finally {
    await app.close();
  }
});

test("a thread's suggested pin of an archived doc offers Dismiss and Open, never Pin to sidebar; a live doc's offers all three", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const project = app.world.projects[0];
    const doc = (slug) => rows(app.hub, "wiki_page").find((p) => p.project === project && p.slug === slug);
    for (const [slug, title] of [["ops/live-checklist", "Live checklist"], ["ops/legacy-rollout", "Legacy rollout"]]) hubCmd(app.hub, "wiki.write", { project, slug, title, summary: `About ${title}`, body: "Body.\n" });
    cmd(app.hub, "thread.create", { project, title: "Suggests docs", harness: "claude-code" });
    const thread = rows(app.hub, "thread").find((t) => t.title === "Suggests docs").id;
    cmd(app.hub, "sidebar_page.upsert", { wiki_page: doc("ops/live-checklist").id, status: "draft" }, thread);
    cmd(app.hub, "sidebar_page.upsert", { wiki_page: doc("ops/legacy-rollout").id, status: "draft" }, thread);
    cmd(app.hub, "wiki.archive", { project, slug: "ops/legacy-rollout" });
    const cards = `[...document.querySelectorAll('.vwd')].map(c => ({ title: c.querySelector('.vwd-n')?.textContent.trim(), buttons: [...c.querySelectorAll('.vwd-a button')].map(b => b.textContent.trim()), noPin: c.querySelector('.vwd-a')?.hasAttribute('data-no-pin') }))`;

    step("the thread shows both suggestions; only the live doc's offers Pin to sidebar, never once the archived one's");
    // Watched from before the thread opens (#36990): while the project's docs are still being read (a cold open), the
    // archived doc's card never flashes Pin to sidebar for a frame, however briefly, before its doc is known archived.
    await app.run(`(() => {
      window.__pinFlash = [];
      const look = () => {
        for (const c of document.querySelectorAll('.vwd')) {
          if (c.querySelector('.vwd-n')?.textContent.trim() !== 'Legacy rollout') continue;
          const b = [...c.querySelectorAll('.vwd-a button')].map(x => x.textContent.trim());
          if (b.includes('Pin to sidebar')) window.__pinFlash.push(b.join('|'));
        }
      };
      window.__pinWatch?.disconnect();
      window.__pinWatch = new MutationObserver(look);
      window.__pinWatch.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      look();
    })()`);
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "thread", id: ${q(thread)} } })`);
    const shown = await app.until(
      `(() => { const c = ${cards}; const live = c.find(x => x.title === 'Live checklist'); return c.length === 2 && c.every(x => x.buttons.length >= 2) && live?.buttons.join('|') === 'Dismiss|Open|Pin to sidebar' && c; })()`,
      20_000,
    );
    assert.deepEqual(await app.run(`(() => { window.__pinWatch.disconnect(); return window.__pinFlash; })()`), [], "the archived doc's card never offered Pin to sidebar");
    const by = Object.fromEntries(shown.map((c) => [c.title, c]));
    assert.deepEqual(by["Live checklist"]?.buttons, ["Dismiss", "Open", "Pin to sidebar"], q(shown));
    assert.equal(by["Live checklist"].noPin, false);
    assert.deepEqual(by["Legacy rollout"]?.buttons, ["Dismiss", "Open"], q(shown));
    assert.equal(by["Legacy rollout"].noPin, true);

    step("Open on the archived doc's suggestion opens the doc at its live slug");
    await app.run(`[...document.querySelectorAll('.vwd')].find(c => c.querySelector('.vwd-n')?.textContent.trim() === 'Legacy rollout').querySelectorAll('.vwd-a button')[1].click()`);
    await app.until(`/\\/wiki\\/ops(%2F|\\/)legacy-rollout$/.test(location.hash)`, 15_000);

    step("the doc unarchived: its suggestion offers Pin to sidebar again, live");
    cmd(app.hub, "wiki.unarchive", { project, slug: "ops/legacy-rollout" });
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "thread", id: ${q(thread)} } })`);
    await app.until(`(() => { const c = ${cards}.find(x => x.title === 'Legacy rollout'); return !!c && c.buttons.includes('Pin to sidebar') && !c.noPin; })()`, 15_000);
  } finally {
    await app.close();
  }
});
