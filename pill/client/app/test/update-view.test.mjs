// "Update available" → View, as the owner met it: Settings opens at Updates (`#/settings/updates`; UNIFIED_SPEC 7.1,
// 7.12), and nothing behind it moves. `scrollIntoView` used to scroll every box around Updates, the window's panel and
// the app's frame too (both `overflow: hidden`, which script can still scroll), and slid the whole window and the
// screen under it up and out of place. Settings is a page now: the page, the frame and the app stay at 0 and the page's
// bar stays where it stands through every frame of the opening. Then the release's notes, in What's new
// (`#/settings/updates/whats-new`, which leads with the release on offer), read into parts rather than flattened into
// lines: the headline, the summary
// (never the version line the release's section already says), section headings, items with a bold lead-in, and each
// folded group with how many it holds; nothing in the notes is ever drawn as markup; plain notes stay plain paragraphs.
// At the desktop's, an iPad's and a phone's widths, in Dark and in Light. `PILL_SHOTS=<dir>` keeps a screenshot of each.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);
const SHOTS = process.env.PILL_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// Settings is a place (UNIFIED_SPEC 7.12): Updates is its own area, the page's one column under the bar.
const UPD = `document.querySelector('.us-page .us-col[aria-label="Updates"]')`;
// The offered release's notes, in What's new (spec v2: its own page "Release notes" is gone).
const WHATS_NEW = `document.querySelector(${J(`.us-page .us-col[aria-label="What's new"]`)})`;
const NOTES = `${WHATS_NEW}?.querySelector('.upr')`;
/**
 * The hub's feed (`GET /whats-new.json`) stood in, read each time it is asked (`window.__feed`, its `current_version`
 * moved as the hub's update ends): the demo hub's own is empty, and What's new lists the releases installed under the
 * one on offer from it.
 */
const FEED_STAND_IN = (current) => `(() => {
  const rel = (version, title) => ({ version, released_at: '2026-12-09', title, summary: 'What ' + version + ' brings.', highlights: [{ id: 'h-' + version, title: 'Steadier', description: 'Words.' }], sections: [] });
  window.__feed = { schema: 1, channel: 'stable', current_version: ${J(current)}, releases: [rel('0.3.0', 'Calmer threads'), rel('0.2.4', 'Faster search'), rel('0.2.3', 'Steadier sign-in'), rel('0.2.2', 'Quieter banners')] };
  const f = window.__fetchReal ?? window.fetch;
  window.__fetchReal = f;
  window.fetch = (u, o) => String(u?.url ?? u).endsWith('/whats-new.json')
    ? Promise.resolve(new Response(JSON.stringify(window.__feed), { status: 200, headers: { 'content-type': 'application/json' } }))
    : f(u, o);
  return true;
})()`;

/** Every box that must never scroll, and where the Settings page and Updates stand. */
const SHIFT = `(() => {
  const app = document.querySelector('.app.r27');
  const scr = document.querySelector('.scr');
  const page = document.querySelector('.us-page:not(.us-root)');
  const body = page?.querySelector('.u-body');
  const u = document.querySelector('.us-page .us-col[aria-label="Updates"]');
  const br = body?.getBoundingClientRect();
  const ur = u?.getBoundingClientRect();
  return {
    window: window.scrollY,
    html: document.documentElement.scrollTop,
    body: document.body.scrollTop,
    scr: scr?.scrollTop ?? -1,
    app: app?.scrollTop ?? -1,
    pane: body?.scrollTop ?? -1,
    pageTop: page ? Math.round(page.querySelector('.u-bar').getBoundingClientRect().top) : null,
    inPane: !!(br && ur && ur.top >= br.top - 1 && ur.top < br.bottom && ur.bottom > br.top),
  };
})()`;

const MAL = [
  "## Safe notes <img src=x onerror=window.__pwned=1>",
  "",
  "_v0.3.0 — 2026-12-09_",
  "",
  "Plain words <script>window.__pwned=2</script> only.",
  "",
  "- **Bold <b>tag</b>**: An [inline link](javascript:alert(1)) and `code`.",
].join("\n");

for (const [width, height] of [
  [1440, 900],
  [834, 1112],
  [390, 844],
]) {
  test(`Update available → View at ${width}: only Settings' pane scrolls; the release notes in parts, in Dark and in Light`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    const phone = width < 640;
    try {
      for (const mode of ["ink", "paper"]) {
        step(`${width} ${mode}: a release found, the banner`);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .app.r27')`, 30_000);
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await app.run(`__pill.fleet.fixture({ state: "available", nodes: 24 })`);
        await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=available]')`, 15_000);
        assert.equal(await app.run(`getComputedStyle(document.querySelector('.app.r27')).overflowY`), "clip", "the app's frame can be scrolled by script");
        assert.equal(await app.run(`getComputedStyle(document.body).overflowY`), "clip", "the page's body can be scrolled by script");

        step(`${width} ${mode}: View, and every frame of the opening watched`);
        await app.run(`(() => {
          window.__shift = { window: 0, html: 0, body: 0, scr: 0, app: 0, bar: 0 };
          window.__barAt = null;
          const watch = () => {
            const s = ${SHIFT};
            const m = window.__shift;
            for (const k of ['window', 'html', 'body', 'scr', 'app']) m[k] = Math.max(m[k], Math.abs(s[k]));
            // The page's bar, from the frame it is first drawn: never slid up or down while Updates opens in it.
            if (s.pageTop !== null) {
              if (window.__barAt === null) window.__barAt = s.pageTop;
              m.bar = Math.max(m.bar, Math.abs(s.pageTop - window.__barAt));
            }
            if (!window.__shiftStop) requestAnimationFrame(watch);
          };
          window.__shiftStop = false;
          requestAnimationFrame(watch);
          document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=available] .u-toast-a').click();
        })()`);
        await app.until(`!!${UPD} && document.activeElement?.id === 'us-t'`, 15_000);
        // The page's name takes focus, and Updates' sections load in: watched through all of it.
        await sleep(1200);
        await app.run(`window.__shiftStop = true`);
        const most = await app.run(`window.__shift`);
        const now = await app.run(SHIFT);
        // Said every run, so a run on a build before the fix records how far things moved.
        console.log(`shift ${width} ${mode}: most=${J(most)} now=${J(now)}`);
        assert.deepEqual(most, { window: 0, html: 0, body: 0, scr: 0, app: 0, bar: 0 }, `something behind Settings moved while it opened: ${J(most)}`);
        assert.deepEqual(
          { window: now.window, html: now.html, body: now.body, scr: now.scr, app: now.app },
          { window: 0, html: 0, body: 0, scr: 0, app: 0 },
          `the page or the screen under it shifted: ${J(now)}`,
        );
        assert.equal(now.inPane, true, "Updates is not in view inside the page's own pane");
        assert.equal(await app.run(`document.querySelector('.us-page #us-t')?.textContent`), "Updates");
        assert.equal(await app.run(`location.hash`), "#/settings/updates");

        if (SHOTS) await app.shot(join(SHOTS, `update-view-${width}-${mode}.png`));

        step(`${width} ${mode}: the notes, in parts, in What's new`);
        // The row "What's new" names the release found and leads to its notes (spec v2): no fold on the page Updates,
        // and no row "Release notes".
        const notesRow = `document.querySelector('.us-page [data-detail-key=whats-new]')`;
        await app.until(`${notesRow}?.querySelector('[data-incoming]')?.textContent === '0.3.0'`, 10_000);
        assert.equal(await app.run(`[...document.querySelectorAll('.us-page .us-row-n')].some((n) => n.textContent === 'Release notes')`), false, "a Release notes row");
        await app.run(`${notesRow}.click()`);
        await app.until(`location.hash === '#/settings/updates/whats-new' && !!${NOTES}?.querySelector('.pfn-t')`, 10_000);
        assert.equal(await app.run(`document.querySelector('.us-page #us-t')?.textContent`), "What's new");
        assert.equal(await app.run(`${WHATS_NEW}.querySelector('[data-release-status]')?.textContent`), "Available");
        const notes = await app.run(`(() => {
          const n = ${NOTES}.querySelector('.pfnb');
          const t = (el) => el?.textContent.trim();
          return {
            title: t(n.querySelector(':scope > h3.pfn-t')),
            first: n.firstElementChild?.className,
            summary: [...n.querySelectorAll(':scope > p.pfn-p')].map(t),
            headings: [...n.querySelectorAll(':scope > h4.pfn-h')].map(t),
            items: [...n.querySelectorAll(':scope > ul.pfn-l > li')].map((li) => [t(li.querySelector('b')), t(li.querySelector('span'))]),
            groups: [...n.querySelectorAll(':scope > details.pfn-g')].map((d) => ({ title: t(d.querySelector('summary .pfn-gt')), count: t(d.querySelector('summary .pfn-n [aria-hidden]')), open: d.open })),
            text: n.textContent,
          };
        })()`);
        assert.equal(notes.title, "Calmer threads");
        assert.equal(notes.first, "pfn-t", "the headline is not first");
        assert.deepEqual(notes.summary, ["Threads switch faster & settle quietly after a hub update."]);
        assert.deepEqual(notes.headings, ["Highlights"]);
        assert.deepEqual(notes.items, [
          ["Faster switching", "Threads open at once, even with long histories."],
          ["Machines reconnect", "Machines come back on their own after a hub update."],
        ]);
        assert.deepEqual(notes.groups, [
          { title: "Improvements & Fixes", count: "2", open: false },
          { title: "Under the hood", count: "1", open: false },
        ]);
        assert.doesNotMatch(notes.text, /v0\.3\.0|2026-12-09|\*\*|##|&amp;|<|>|·/, "a mark, the version line or a mid-dot in the notes");

        step(`${width} ${mode}: a group opens to its items`);
        await app.run(`${NOTES}.querySelector('details.pfn-g summary').click()`);
        await app.until(`${NOTES}.querySelector('details.pfn-g').open`);
        assert.deepEqual(
          await app.run(`[...${NOTES}.querySelectorAll('details.pfn-g')[0].querySelectorAll('.pfn-gb li')].map((li) => [li.querySelector('b').textContent, li.querySelector('span').textContent])`),
          [
            ["Sandbox crash", "Fixed a crash when a sandbox stops mid-turn."],
            ["Quieter banners", "Update notices wait until a turn ends."],
          ],
        );
        const look = await app.run(`(() => {
          const n = ${NOTES};
          const px = (el, p) => parseFloat(getComputedStyle(el)[p]);
          const t = n.querySelector('.pfn-t');
          const h = n.querySelector('.pfn-h');
          const b = n.querySelector('.pfn-l b');
          const s = n.querySelector('.pfn-l span');
          const ul = n.querySelector('.pfn-l');
          return {
            titleSize: px(t, 'fontSize'), headingSize: px(h, 'fontSize'), itemSize: px(s, 'fontSize'),
            bold: Number(getComputedStyle(b).fontWeight), listGap: px(ul, 'rowGap'),
            headingRoom: Math.round(h.getBoundingClientRect().top - h.previousElementSibling.getBoundingClientRect().bottom),
            summaries: [...n.querySelectorAll('summary')].map((x) => Math.round(x.getBoundingClientRect().height)),
          };
        })()`);
        assert.ok(look.titleSize > look.itemSize, `the headline reads no larger than an item: ${J(look)}`);
        assert.ok(look.bold >= 600, `an item's lead-in is not bold: ${J(look)}`);
        assert.ok(look.listGap >= 12 && look.listGap <= 16, `items sit ${look.listGap}px apart`);
        assert.ok(look.headingRoom >= 16, `a section heading has ${look.headingRoom}px above it`);
        if (phone) for (const hgt of look.summaries) assert.ok(hgt >= 44, `a fold under 44px on a phone: ${J(look.summaries)}`);
        if (SHOTS) await app.shot(join(SHOTS, `update-notes-${width}-${mode}.png`));

        step(`${width} ${mode}: notes that try markup are drawn as words, nothing runs`);
        await app.run(`__pill.fleet.fixture({ state: "available", nodes: 24, notes: ${J(MAL)} })`);
        await app.until(`${NOTES}?.querySelector('.pfn-t')?.textContent === 'Safe notes'`);
        await sleep(200);
        const mal = await app.run(`(() => {
          const n = ${NOTES}.querySelector('.pfnb');
          return { tags: n.querySelectorAll('img, script, a, iframe').length, pwned: window.__pwned ?? null, text: n.textContent.replace(/\\s+/g, ' ').trim() };
        })()`);
        assert.deepEqual({ tags: mal.tags, pwned: mal.pwned }, { tags: 0, pwned: null }, `markup in the notes ran: ${J(mal)}`);
        assert.match(mal.text, /^Safe notesPlain words only\.Bold tagAn inline link and code\.$/);

        step(`${width} ${mode}: plain notes stay plain paragraphs`);
        await app.run(`__pill.fleet.fixture({ state: "available", nodes: 24, notes: "plain" })`);
        await app.until(`${NOTES}?.querySelectorAll('.pfnb > p.pfn-p').length === 3`);
        assert.equal(await app.run(`${NOTES}.querySelectorAll('.pfnb :is(h3, h4, ul, details)').length`), 0);
        if (SHOTS) await app.shot(join(SHOTS, `update-notes-plain-${width}-${mode}.png`));

        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await app.run(`__pill.fleet.clear()`);
      }
    } finally {
      await app.close();
    }
  });
}

// A catch-up of the machines alone (the hub on 0.3.1, half its machines on the 0.3.0 build that release certifies, the
// rest behind): at a desktop's width with a mouse, an iPad's and a phone's with a finger, in Dark and in Light.
// Updates says it applies to the machines and lists them, each certified one shown on 0.3.1; the confirm asks to update
// the machines; Places' table and a machine's own page show the same version. `PILL_SHOTS` keeps a JPEG of each.
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const known = (hub) =>
  JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind: "node" }), "--data", hub]).toString())
    .result.map((r) => r.row)
    .filter((n) => !n.revoked && !n.sandbox)
    .map((n) => ({ node: n.id, name: n.name }));
const jpeg = async (app, name) => {
  if (!SHOTS) return;
  await sleep(250);
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 70 });
  writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from(g.data, "base64"));
};

for (const [width, height, coarse] of [
  [1440, 900, false],
  [834, 1194, true],
  [390, 844, true],
]) {
  test(`a catch-up of the machines alone at ${width}: applies to the machines, one version shown, in Dark and in Light`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      const machines = known(app.hub);
      for (const mode of ["ink", "paper"]) {
        const at = `${width} ${mode}`;
        step(`${at}: the hub runs 0.3.1, the machines behind are offered it`);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .app.r27')`, 30_000);
        if (coarse) {
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), true, "no finger");
        }
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await app.run(`__pill.fleet.fixture({ state: "available", scope: "catchup", nodes: 6, away: false, known: ${J(machines)} })`);
        await app.run(`(location.hash = '#/settings/updates', true)`);
        const avail = `document.querySelector('.us-page section.upv')`;
        const applies = `[...(${avail}?.querySelectorAll('li') ?? [])].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === 'Applies to')?.querySelector('[data-scope]')`;
        await app.until(`(${applies})?.dataset.scope === 'machines'`, 15_000);
        assert.match(await app.run(`(${applies}).textContent`), /^\d+ machines?$/);
        assert.equal(await app.run(`${avail}.querySelector('.us-sec-h h2').textContent`), "0.3.1 for machines");
        const list = `document.querySelector('.us-page section.us-sec[data-sec-name="Machines"]')`;
        await app.until(`!!${list} && /0\\.3\\.1/.test(${list}.textContent)`, 10_000);
        assert.doesNotMatch(await app.run(`${list}.textContent`), /0\.3\.0/, "a certified machine shown on its build");
        const now = await app.run(SHIFT);
        assert.deepEqual({ window: now.window, html: now.html, body: now.body, scr: now.scr, app: now.app }, { window: 0, html: 0, body: 0, scr: 0, app: 0 }, `the page or the screen under it shifted: ${J(now)}`);
        await jpeg(app, `updates-catchup-${width}-${mode}`);
        if (width < 640) {
          step(`${at}: the machine list scrolls clear of the dock and the update banner`);
          // Scrolled to its end, the last machine stands above whatever floats over the page's foot.
          const clear = await app.run(`(async () => {
            const rows = [...${list}.querySelectorAll('li, tr')];
            // The box that scrolls the list, as a finger scrolls it: to its very end.
            let pane = rows[rows.length - 1];
            while (pane && pane !== document.body) {
              if (/(auto|scroll)/.test(getComputedStyle(pane).overflowY) && pane.scrollHeight > pane.clientHeight + 1) break;
              pane = pane.parentElement;
            }
            if (!pane || pane === document.body) pane = document.scrollingElement;
            pane.scrollTop = pane.scrollHeight;
            await new Promise((r) => setTimeout(r, 300));
            const last = rows[rows.length - 1].getBoundingClientRect();
            const over = [...document.querySelectorAll('.u-dock, .upd')].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0);
            const top = Math.min(innerHeight, ...over.map((r) => r.top));
            return { last: Math.round(last.bottom), top: Math.round(top), scrolled: pane.scrollTop > 0, pane: pane.className };
          })()`);
          assert.ok(clear.last <= clear.top + 1, `the last machine sits under the dock or the banner: ${J(clear)}`);
          await jpeg(app, `updates-catchup-end-${width}-${mode}`);
        }

        step(`${at}: the confirm asks to update the machines`);
        await app.run(`[...${avail}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Update').click()`);
        await app.until(`!!document.querySelector('.pcf')`);
        assert.equal(await app.run(`document.querySelector('.pcf h2').textContent`), "Update machines to 0.3.1?");
        await jpeg(app, `updates-confirm-${width}-${mode}`);
        await app.run(`[...document.querySelectorAll('.pcf button')].find((b) => b.textContent.trim() === 'Cancel').click()`);
        await app.until(`!document.querySelector('.pcf')`);

        step(`${at}: Places' machines and a machine's own page show the same version`);
        await app.run(`(location.hash = '#/settings/places', true)`);
        await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'Places'`, 15_000);
        await app.until(`[...document.querySelectorAll('.us-page .pver')].some((v) => v.textContent === '0.3.1')`, 10_000);
        assert.equal(await app.run(`[...document.querySelectorAll('.us-page .pver')].some((v) => v.textContent === '0.3.0')`), false, "a certified machine shown on its build in Places");
        await jpeg(app, `places-catchup-${width}-${mode}`);
        if (machines[0]) {
          await app.run(`(location.hash = ${J(`#/settings/places/${machines[0].node}`)}, true)`);
          // The machine's page is a ledger now: its "Version" row's value, read as Places' table reads it.
          const ver = `[...document.querySelectorAll('.us-page .us-rows > li')].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === 'Version')?.querySelector('.us-row-v .num')?.textContent`;
          await app.until(`${ver} === '0.3.1'`, 15_000).catch(async () => assert.fail(`the machine's page shows ${J(await app.run(ver))}, not 0.3.1`));
          await jpeg(app, `machine-catchup-${width}-${mode}`);
        }
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await app.run(`__pill.fleet.clear()`);
      }
    } finally {
      await app.close();
    }
  });
}

// The page open with nothing offered, then Check for updates finds machines behind the release the hub runs: the page
// shows it at once (it reads the status again), never "Up to date" for what the toast just said is there.
test("a catch-up found by Check for updates on an open page is shown at once, never under \"Up to date\"", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const machines = known(app.hub);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.run(`__pill.fleet.fixture({ state: "none", scope: "catchup", check: "found", checkMs: 50, nodes: 6, away: false, known: ${J(machines)} })`);
    await app.run(`(location.hash = '#/settings/updates', true)`);
    const page = `document.querySelector('.us-page .us-col[aria-label="Updates"]')`;
    const run = `${page}?.querySelector('li.upr-run')?.textContent`;
    await app.until(`${run} === 'RunningUp to date0.3.1'`, 15_000);
    assert.equal(await app.run(`!!${page}.querySelector('section.upv')`), false, "offered before the look");

    step("Check for updates: the hub finds the machines behind");
    await app.run(`${page}.querySelector('[data-check]').click()`);
    const avail = `${page}?.querySelector('section.upv .us-sec-h h2')?.textContent`;
    await app.until(`${avail} === '0.3.1 for machines'`, 10_000).catch(async () => assert.fail(`not shown: ${await app.run(`${page}.textContent`)}`));
    await app.until(`!!${page}.querySelector('section.us-sec[data-sec-name="Machines"]')`, 10_000);
    assert.doesNotMatch(await app.run(run), /Up to date/, "\"Up to date\" beside the catch-up just found");
    await app.until(`document.querySelector('.us-page').dataset.layout === 'wide'`);
    await app.run(`__pill.fleet.clear()`);
  } finally {
    await app.close();
  }
});

test("Settings search never lands on a release note: a setting's words in the release's notes reveal the setting itself", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    step("a release whose notes name a setting of another area");
    await app.run(`__pill.fleet.fixture({ state: "available", nodes: 24, notes: ${J("## Faster sandboxes\n\n### Highlights\n\n- **Cloud sandboxes**: Start in half the time.\n")} })`);
    // The notes are What's new's (spec v2), and the note naming the setting is drawn there.
    await app.run(`(location.hash = '#/settings/updates/whats-new', true)`);
    await app.until(`[...document.querySelectorAll('.us-page .upr .pfn-l b')].some((b) => b.textContent === 'Cloud sandboxes')`, 15_000);

    step("searched from another area: Places opens at Cloud sandboxes, never at the note");
    await app.run(`(location.hash = '#/settings/general', true)`);
    await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'General'`, 15_000);
    await app.run(`(() => { const i = document.querySelector('.us-side .u-search-in'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Cloud sandboxes'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const find = `[...([...document.querySelectorAll('.us-side .us-side-g')].find((g) => g.querySelector('.us-side-h')?.textContent === 'Places')?.querySelectorAll('.us-side-row') ?? [])].find((b) => b.textContent.trim() === 'Cloud sandboxes')`;
    await app.until(`!!${find}`);
    // Settings' search reads each area's own index, never a release's notes: Updates finds nothing of it.
    assert.equal(await app.run(`[...document.querySelectorAll('.us-side .us-side-h')].some((h) => h.textContent === 'Updates')`), false, "Updates found for a word only its notes hold");
    // The line found is marked a moment (1.6 s): what it was is kept as the mark goes on, whatever the round's pace.
    await app.run(`(() => {
      window.__found = null;
      new MutationObserver((ms) => {
        for (const m of ms) {
          const f = m.target;
          if (window.__found || !(f instanceof Element) || !f.hasAttribute('data-found') || !f.closest('.us-page')) continue;
          const r = f.getBoundingClientRect();
          window.__found = { inNotes: !!f.closest('.pfn, .upr, .pfnb'), isSetting: (f.textContent ?? '').includes('Cloud sandboxes'), shown: r.height > 0 && r.bottom > 0 && r.top < innerHeight };
        }
      }).observe(document.body, { attributes: true, attributeFilter: ['data-found'], subtree: true });
      return true;
    })()`);
    await app.run(`${find}.click()`);
    const landed = `location.hash === '#/settings/places/sandboxes' && document.querySelector('.us-page #us-t')?.textContent === 'Cloud sandboxes' && !!window.__found`;
    await app.until(landed, 15_000).catch(async (e) => {
      const at = await app.run(`({ hash: location.hash, title: document.querySelector('.us-page #us-t')?.textContent, found: window.__found })`);
      throw new Error(`search did not land on Cloud sandboxes: ${J(at)}: ${e.message}`);
    });
    const found = { ...(await app.run(`window.__found`)), app: await app.run(`document.querySelector('.scr.app')?.scrollTop ?? 0`), window: await app.run(`window.scrollY`) };
    console.log(`search reveal: ${J(found)}`);
    assert.deepEqual(found, { inNotes: false, isSetting: true, shown: true, app: 0, window: 0 }, `search landed on the wrong line or moved the page: ${J(found)}`);
  } finally {
    await app.close();
  }
});

/** In the page: the box an element scrolls in (the page's pane), never the app's frame round it, which only clips. */
const PANE = (el) => `(() => { for (let e = (${el}).parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1) return e; return null; })()`;

/** Notes as long as a real release's: a headline of some 150 letters, a summary and nine highlights of a few lines. */
const LONG = [
  "## Keyboard-first Inbox review, an actionable Command Palette, Find & Replace in Documents, swipe gestures on touch screens, and calmer updates",
  "",
  "_v0.3.0 — 2026-12-09_",
  "",
  "Clear waiting Asks from the keyboard, run workspace actions straight from the Command Palette, and search, replace and move through tables naturally in Documents. Touch screens gain a swipe back that follows the finger, and an update keeps its release notes open while it rolls out.",
  "",
  "### Highlights",
  "",
  ...["Quick review for the Inbox", "Actions in the Command Palette", "Find & Replace in Documents", "Swipe back that follows the finger", "Release notes while updating", "Calmer notices", "Shared drafts", "Faster search", "Steadier sign-in"].map(
    (t) => `- **${t}**: Step through what waits one after another, with progress as you go. Use the arrows to move, Enter to answer, and Esc to leave, and finish on a short summary of what you cleared and what arrived meanwhile.`,
  ),
  "",
  ...["New", "Improved", "Fixed"].flatMap((g) => ["<details>", `<summary>${g}</summary>`, "", "- **Faster hub startup**: Busy workspaces start sooner and answer faster.", "- **Steadier updates**: A machine that drops mid-update picks it up again.", "", "</details>", ""]),
].join("\n");

/** In the page: the way an element's words are drawn, by where its first and its last letter stand on their line. */
const ORDER = (el) => `(() => {
  const w = document.createTreeWalker(${el}, NodeFilter.SHOW_TEXT);
  const t = []; while (w.nextNode()) if (w.currentNode.data.trim()) t.push(w.currentNode);
  const at = (n, i) => { const g = document.createRange(); g.setStart(n, i); g.setEnd(n, i + 1); return g.getBoundingClientRect().left; };
  const last = t[t.length - 1];
  return at(t[0], 0) < at(last, last.data.trimEnd().length - 1) ? 'ltr' : 'rtl';
})()`;

// Release notes in What's new (spec v2, the owner's "just add it to whats new"): while an update rolls, the row
// "What's new" names the release it takes under the one that runs, and What's new leads with that release: how its
// update stands ("Status": Updating) over its notes, on screen as it opens however long they are, the release that runs
// first among "Earlier updates" under them; its folded parts are rows, never boxes; once installed it is the release
// that runs, as ever; offered and not started, "Available". At a desktop's width with a mouse (Dark, Light, and right to
// left), an iPad's and a phone's with a finger (Dark and Light). `PILL_SHOTS` keeps a PNG of each.
for (const [width, height, coarse, looks] of [
  [1440, 900, false, ["ink", "paper", "rtl"]],
  [834, 1194, true, ["ink", "paper"]],
  [390, 844, true, ["ink", "paper"]],
]) {
  test(`What's new while updating at ${width}: the row names the release, What's new leads with its notes and says it is updating`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      const machines = known(app.hub);
      for (const look of looks) {
        const at = `${width} ${look}`;
        const mode = look === "paper" ? "paper" : "ink";
        step(`${at}: an update of 0.3.0 rolling`);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .app.r27')`, 30_000);
        if (coarse) {
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), true, "no finger");
        }
        if (look === "rtl") await app.run(`(document.documentElement.dir = 'rtl', true)`);
        await app.run(FEED_STAND_IN("0.2.4"));
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await app.run(`__pill.fleet.fixture({ state: "rolling", nodes: 12, away: false, progress: true, known: ${J(machines)} })`);
        await app.run(`(location.hash = '#/settings/updates', true)`);
        const roll = `${UPD}?.querySelector('section.upu')`;
        const wnRow = `${UPD}?.querySelector('[data-detail-key=whats-new]')`;
        await app.until(`!!${roll}?.querySelector('[data-progress]') && ${wnRow}?.querySelector('[data-incoming]')?.textContent === '0.3.0'`, 15_000).catch(async () => assert.fail(`${at}: What's new does not name 0.3.0: ${await app.run(`${UPD}?.textContent`)}`));
        assert.equal(await app.run(`!!${UPD}.querySelector('section.upv')`), false, "the offer beside its update");
        assert.equal(await app.run(`[...${UPD}.querySelectorAll('.us-row-n')].some((n) => n.textContent.trim() === 'Release notes')`), false, `${at}: a Release notes row`);
        assert.doesNotMatch(await app.run(`${UPD}.textContent`), /·/, "a mid-dot");
        // The row whole on screen and as tall as a finger needs on a touch screen; its version under Running's, by the
        // same end of the row.
        const box = await app.run(`(() => {
          const b = ${wnRow}, r = b.getBoundingClientRect(), v = b.querySelector('[data-incoming]').getBoundingClientRect(), run = ${UPD}.querySelector('li.upr-run .us-row-v .num').getBoundingClientRect(), rtl = getComputedStyle(b).direction === 'rtl';
          return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), w: Math.round(r.width), vw: innerWidth, vh: innerHeight, edge: Math.round(rtl ? v.left - run.left : run.right - v.right) };
        })()`);
        assert.ok(box.h >= (coarse ? 44 : 28) && box.w > 0 && box.w <= box.vw && box.bottom <= box.vh, `${at}: the row's box ${J(box)}`);
        // The bar fills from where the words start, and the count's words keep their own order either way.
        const drawn = await app.run(`(() => {
          const r = ${roll}, t = r.querySelector('.pfm').getBoundingClientRect(), f = r.querySelector('.pfm > span').getBoundingClientRect();
          return { left: Math.round(f.left - t.left), right: Math.round(t.right - f.right), count: ${ORDER(`${roll}.querySelector('.upu-n .us-row-v')`)}, line: ${ORDER(`${roll}.querySelector('.upu-n .us-row-s')`)} };
        })()`);
        assert.equal(look === "rtl" ? drawn.right : drawn.left, 0, `${at}: the bar's fill off its start: ${J(drawn)}`);
        assert.ok((look === "rtl" ? drawn.left : drawn.right) > 0, `${at}: the bar full: ${J(drawn)}`);
        assert.deepEqual([drawn.count, drawn.line], ["ltr", "ltr"], `${at}: "2 of 11 machines" out of order`);
        // The progress block is ruled off on no frame (settings-surfaces.css), and on the phone the machines' filter
        // stands clear of their section's name: 8 under its words, as whatever a name stands over does.
        const near = await app.run(`(() => {
          const g = ${roll}.querySelector('.upg'), s = ${UPD}.querySelector('section.us-sec[data-sec-name="Machines"]'), h = s?.querySelector('.us-sec-h > h2'), p = s?.querySelector('.upf .sel');
          return { rule: getComputedStyle(g).borderBottomWidth, filter: h && p ? Math.round(p.getBoundingClientRect().top - h.getBoundingClientRect().bottom) : null };
        })()`);
        assert.equal(near.rule, "0px", `${at}: ${J(near)}`);
        assert.ok(near.filter === null || width >= 640 || near.filter >= 8, `${at}: the filter against the name: ${J(near)}`);
        console.log(`${at}: the machines' filter ${near.filter}px under its section's name`);
        console.log(`${at}: What's new's version stands ${box.edge}px in from Running's (the chevron's room)`);
        await sleep(300);
        if (SHOTS) await app.shot(join(SHOTS, `whats-new-updating-row-${width}-${look}.png`));

        step(`${at}: What's new: the notes, and the update said Updating`);
        await app.run(`${wnRow}.click()`);
        const page = WHATS_NEW;
        const rel = `${page}?.querySelector('section.us-sec[data-sec-name="Release"]')`;
        const status = `${page}?.querySelector('[data-release-status]')?.textContent`;
        await app.until(`location.hash === '#/settings/updates/whats-new' && !!${NOTES}?.querySelector('.pfn-t') && ${status} === 'Updating'`, 10_000);
        assert.equal(await app.run(`${NOTES}.querySelector('.pfn-t').textContent.trim()`), "Calmer threads");
        assert.doesNotMatch(await app.run(`${page}.textContent`), /·|Updated to|is now installed/, "a mid-dot, \"Updated to\" or a dead end");
        const scroll = await app.run(`({ w: document.documentElement.scrollWidth, vw: innerWidth })`);
        assert.ok(scroll.w <= scroll.vw, `${at}: the page is wider than the screen: ${J(scroll)}`);
        // Every part of the notes starts on the column's own start edge, as the Release section's rows do (on the phone
        // those stand 16 inside their panel), and a sentence ends in its full stop, whichever way the page reads.
        const parts = await app.run(`(() => {
          const n = ${NOTES}, col = n.getBoundingClientRect(), rtl = getComputedStyle(n).direction === 'rtl';
          const off = (el) => { const g = document.createRange(); g.selectNodeContents(el); const r = g.getBoundingClientRect(); return Math.round(rtl ? col.right - r.right : r.left - col.left); };
          const all = [...n.querySelectorAll('.pfn-t, .pfn-h, .pfn-p, .pfnb > .pfn-l b, .pfnb > .pfn-l span')], names = [...${rel}.querySelectorAll('.us-row-n')];
          return { off: all.filter((el) => Math.abs(off(el)) > 1).map((el) => [el.textContent.slice(0, 24), off(el)]), names: names.map(off), order: ${ORDER(`n.querySelector('.pfn-p')`)}, cv: getComputedStyle(n.querySelector('.pfn-cv')).transform };
        })()`);
        assert.deepEqual(parts.off, [], `${at}: words off the column's start`);
        assert.ok(parts.names.length >= 3 && parts.names.every((x) => Math.abs(x - (width < 640 ? 16 : 0)) <= 1), `${at}: the facts' names stand ${J(parts.names)} in`);
        assert.equal(parts.order, "ltr", `${at}: the summary's full stop before its words`);
        assert.equal(parts.cv, look === "rtl" ? "matrix(-1, 0, 0, -1, 0, 0)" : "none", `${at}: a closed part's chevron points the wrong way`);
        // Earlier updates under the notes, the release that runs first, said so.
        const earlier = `[...(${page}?.querySelector('section.us-sec[data-sec-name="Earlier updates"]')?.querySelectorAll('.us-rows > li') ?? [])].map((li) => [li.querySelector('.us-row-n')?.textContent.trim(), li.querySelector('.us-row-v')?.textContent.trim() ?? ''])`;
        await app.until(`(${earlier})?.[0]?.[0] === 'v0.2.4'`, 10_000).catch(async () => assert.fail(`${at}: Earlier updates: ${J(await app.run(earlier))}`));
        assert.deepEqual((await app.run(earlier)).map(([n, v]) => [n, v === "Running" ? v : ""]), [["v0.2.4", "Running"], ["v0.2.3", ""], ["v0.2.2", ""]]);
        // Folded parts and Earlier updates are one column of rows: their chevrons stand one under another and point the
        // same way, and a part's count ends where the values do.
        const ends = await app.run(`(() => {
          const rtl = getComputedStyle(${page}).direction === 'rtl', col = ${NOTES}.getBoundingClientRect();
          const from = (r) => Math.round((rtl ? r.left - col.left : col.right - r.right) * 10) / 10;
          const row = (box, end) => {
            const svg = box.querySelector('svg.ic'), use = svg.querySelector('use'), m = new DOMMatrix(getComputedStyle(svg).transform), s = getComputedStyle(use).scale;
            return { ink: from(use.getBoundingClientRect()), end: from(end.getBoundingClientRect()), turned: m.a < 0 || s.startsWith('-1') };
          };
          return [
            ...[...${NOTES}.querySelectorAll('details.pfn-g > summary')].map((x) => row(x, x.querySelector('.pfn-n'))),
            ...[...${page}.querySelectorAll('section.us-sec[data-sec-name="Earlier updates"] button.us-row')].map((x) => row(x, x.querySelector('.us-row-v'))),
          ];
        })()`);
        assert.ok(ends.length === 5 && ends.every((e) => Math.abs(e.ink - ends[0].ink) <= 1), `${at}: chevrons off one column: ${J(ends)}`);
        assert.ok(width < 640 || ends.every((e) => Math.abs(e.end - ends[0].end) <= 1), `${at}: a count off the values' column: ${J(ends)}`);
        assert.ok(ends.every((e) => e.turned === (look === "rtl")), `${at}: a chevron points against the words: ${J(ends)}`);
        await sleep(300);
        if (SHOTS) await app.shot(join(SHOTS, `whats-new-updating-page-${width}-${look}.png`));

        step(`${at}: a folded part opens in place, a flat row (on the phone a soft panel, as the lists there); Earlier updates at the foot`);
        const fold = `${NOTES}.querySelector('details.pfn-g')`;
        await app.run(`${fold}.querySelector('summary').click()`);
        await app.until(`${fold}.open`);
        const row = await app.run(`(() => {
          const d = ${fold}, col = ${NOTES}.getBoundingClientRect(), rtl = getComputedStyle(d).direction === 'rtl', c = getComputedStyle(d);
          const off = (el) => { const g = document.createRange(); g.selectNodeContents(el); const r = g.getBoundingClientRect(); return Math.abs(Math.round(rtl ? col.right - r.right : r.left - col.left)); };
          const list = getComputedStyle(${rel}.querySelector('.us-rows'));
          return { sides: [c.borderTopWidth, c.borderLeftWidth, c.borderRightWidth, c.borderBottomWidth], list: [list.backgroundColor, list.borderTopLeftRadius], fill: c.backgroundColor, corner: c.borderTopLeftRadius, name: off(d.querySelector('.pfn-gt')), item: off(d.querySelector('.pfn-gb b')), h: Math.round(d.querySelector('summary').getBoundingClientRect().height) };
        })()`);
        const panel = width < 640, inset = panel ? 16 : 0;
        assert.deepEqual(row.sides, ["0px", "0px", "0px", "0px"], `${at}: a line round a folded part: ${J(row)}`);
        assert.deepEqual([row.fill, row.corner], panel ? row.list : ["rgba(0, 0, 0, 0)", "0px"], `${at}: a folded part is not as the lists are: ${J(row)}`);
        assert.ok(!panel || row.fill !== "rgba(0, 0, 0, 0)", `${at}: no panel: ${J(row)}`);
        assert.ok(Math.abs(row.name - inset) <= 1 && Math.abs(row.item - inset) <= 1, `${at}: a folded part's words off their start: ${J(row)}`);
        // The first part stands 24 under the highlights; the next 8 under an open one, whose own words end 16 over its foot.
        const gaps = await app.run(`(() => {
          const [a, b] = ${NOTES}.querySelectorAll('details.pfn-g'), top = (el) => el.getBoundingClientRect().top, end = (el) => el.getBoundingClientRect().bottom;
          return [Math.round(top(a) - end(a.previousElementSibling)), Math.round(top(b) - end(a.querySelector('.pfn-gb > :last-child')))];
        })()`);
        assert.deepEqual(gaps, [24, 24], `${at}: the room over a folded part`);
        assert.ok(row.h >= (coarse ? 44 : 40), `${at}: a fold too low to press: ${J(row)}`);
        await app.run(`(() => { const pane = ${PANE(NOTES)}; if (pane) pane.scrollTop = pane.scrollHeight; return true; })()`);
        await sleep(300);
        if (SHOTS) await app.shot(join(SHOTS, `whats-new-updating-earlier-${width}-${look}.png`));

        step(`${at}: installed while What's new is open: the release that runs now, as ever`);
        await app.run(`(window.__feed.current_version = '0.3.0', true)`);
        await app.run(`__pill.fleet.finish()`);
        await app.until(`!${page}?.querySelector('[data-release-status], .upr') && ${page}?.querySelector('section.upw')?.dataset.secName === 'Calmer threads'`, 10_000).catch(async () => assert.fail(`${at}: the page says: ${await app.run(`${page}?.textContent`)}`));
        assert.doesNotMatch(await app.run(`${page}.textContent`), /is now installed|No release is on offer|·/);
        await app.run(`(() => { const pane = ${PANE(`${page}.querySelector('section.us-sec')`)}; if (pane) pane.scrollTop = 0; return true; })()`);
        await sleep(300);
        if (SHOTS) await app.shot(join(SHOTS, `whats-new-updating-done-${width}-${look}.png`));

        step(`${at}: notes as long as a release writes them: how it stands is on screen as they open`);
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await app.run(`__pill.fleet.clear()`);
        await app.run(`(window.__feed.current_version = '0.2.4', true)`);
        await app.run(`__pill.fleet.fixture({ state: "rolling", nodes: 12, away: false, progress: true, notes: ${J(LONG)}, known: ${J(machines)} })`);
        await app.run(`(location.hash = '#/settings/updates/whats-new', true)`);
        await app.until(`${NOTES}?.querySelectorAll('.pfn-l b').length > 5 && ${status} === 'Updating'`, 10_000);
        const long = await app.run(`(() => {
          const n = ${NOTES}, r = ${rel}, st = r.querySelector('[data-release-status]').getBoundingClientRect(), t = n.querySelector('.pfn-t').getBoundingClientRect(), pane = ${PANE(NOTES)};
          return { first: !!(r.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING), scrolled: pane?.scrollTop ?? 0, runs: !!pane, status: Math.round(st.bottom), title: Math.round(t.top), vh: innerHeight };
        })()`);
        assert.ok(long.first && long.runs && long.scrolled === 0, `${at}: ${J(long)}`);
        assert.ok(long.status < long.vh / 2 && long.title < long.vh / 2, `${at}: the status or the headline below the top half as the notes open: ${J(long)}`);
        await sleep(300);
        if (SHOTS) await app.shot(join(SHOTS, `whats-new-updating-long-${width}-${look}.png`));

        step(`${at}: offered, not started: What's new leads with it, Available`);
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await app.run(`__pill.fleet.clear()`);
        await app.run(`__pill.fleet.fixture({ state: "available", nodes: 12, away: false, known: ${J(machines)} })`);
        await app.run(`(location.hash = '#/settings/updates/whats-new', true)`);
        await app.until(`!!${NOTES}?.querySelector('.pfn-t') && ${status} === 'Available'`, 10_000).catch(async () => assert.fail(`${at}: the page says: ${await app.run(`${page}?.textContent`)}`));
        await app.until(`(${earlier})?.[0]?.[0] === 'v0.2.4'`, 10_000);
        await sleep(300);
        // The page says it itself: nothing lies over its facts, the "is available" toast least of all.
        assert.equal(await app.run(`!!document.querySelector('.u-toast-item .u-toast-card[data-update]')`), false, `${at}: the update's toast over the page`);
        const covered = await app.run(`[...${rel}.querySelectorAll('.us-row')].filter((r) => { const b = r.getBoundingClientRect(); return [0.1, 0.5, 0.9].some((x) => !r.contains(document.elementFromPoint(b.left + b.width * x, b.top + b.height / 2))); }).map((r) => r.textContent)`);
        assert.deepEqual(covered, [], `${at}: a fact under something else`);
        if (SHOTS) await app.shot(join(SHOTS, `whats-new-available-page-${width}-${look}.png`));

        if (look === "rtl") await app.run(`(document.documentElement.removeAttribute('dir'), true)`);
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await app.run(`__pill.fleet.clear()`);
      }
    } finally {
      await app.close();
    }
  });
}
