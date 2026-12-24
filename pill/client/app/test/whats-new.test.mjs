// What's New as a person meets it, on a real hub (demo/run.mjs). The demo's feed is empty and names no running
// release, so the page stays quiet on load; a stand-in feed (`__pill.whatsNew.auto`, `__pill.openWhatsNew`) walks the rest. A first start
// is marked seen without a word; a jump across five releases brings up the kit's sheet "What's new" once, read as one
// update (UNIFIED_SPEC 7.1, S10: the release's title, its summary and its first four highlights, and one action, "See all
// changes", to the page `#/settings/updates/whats-new`, which holds the rest folded by part with Expand all and Collapse
// all). Closing it or opening the page marks it on this device and syncs `member.whats_new_seen`, so a reload does not
// show it again. The reload's handoff (`pill:updated-from`) is read once on start. Settings > Updates opens the page
// (the app's own notes for the track when the hub has none, a 404 stood in for its feed), and, on a hub that offers
// Redpill, switches the release track between Stable and Redpill. Opened by hand, the sheet holds the rest of the notes
// and the releases before it, folded. It never comes up under a held press, nor straight after a press or a key.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { openApp } from "./browser.mjs";

const item = (id, title, description) => ({ id, title, description });
const release = (version, over = {}) => ({ version, released_at: "2026-12-09", title: `Release ${version}`, summary: `What ${version} brings.`, highlights: [], sections: [], ...over });

/** Five releases past 1.1.0, newest first: seven highlights in all, one repeated, and sections that overlap. */
const RELEASES = [
  release("1.6.0", {
    title: "Calmer threads",
    summary: "Threads switch faster and settle quietly when work is done.",
    highlights: [item("fast-switch", "Faster switching", "Threads open at once."), item("quiet-settle", "Quiet settle", "Finished threads step aside.")],
    sections: [{ id: "fixes", title: "Improvements & Fixes", items: [item("sandbox-crash", "Sandbox crash", "Fixed a crash when a sandbox stops mid-turn."), item("reconnect", "Reconnect", "Nodes come back on their own.")] }],
  }),
  release("1.5.0", {
    highlights: [item("roles-page", "Roles page", "Every role on one page."), item("fast-switch", "Faster switching (older words)", "Older.")],
    sections: [
      { id: "agents", title: "Agents", items: [item("steer", "Steer", "Steer a running turn.")] },
      { id: "fixes", title: "Fixes", items: [item("reconnect", "Reconnect (older words)", "Older."), item("drafts", "Drafts", "Drafts survive a reload.")] },
    ],
  }),
  release("1.4.0", { highlights: [item("files", "Files", "Browse every machine's files.")] }),
  release("1.3.0", { highlights: [item("usage", "Usage", "Costs by project.")] }),
  release("1.2.0", { highlights: [item("dictation", "Dictation", "Speak to the composer.")] }),
  release("1.1.0", { highlights: [item("old", "Old", "Already seen.")] }),
];
const feedAt = (current, channel = "stable") => ({ schema: 1, channel, current_version: current, releases: RELEASES.filter((r) => r.version <= current) });

// The kit's sheet "What's new" (`shell/WhatsNew.tsx`, `.wnx-*` inside the kit's `.u-sheet`), and the page under Settings.
const SHEET = ".u-sheet.wnx-sheet";
const shown = `!!document.querySelector(${JSON.stringify(SHEET)})`;
const gone = `!document.querySelector(${JSON.stringify(SHEET)})`;
const PAGE = "#/settings/updates/whats-new";

const view = `(() => {
  const d = document.querySelector(${JSON.stringify(SHEET)});
  if (!d) return null;
  const w = d.querySelector('.wnx');
  return {
    dialogs: document.querySelectorAll(${JSON.stringify(SHEET)}).length,
    role: d.getAttribute('role'),
    modal: d.getAttribute('aria-modal'),
    labelled: d.getAttribute('aria-labelledby') && document.getElementById(d.getAttribute('aria-labelledby'))?.textContent,
    auto: w?.hasAttribute('data-auto') ?? null,
    version: d.querySelector('.wnx-v')?.textContent,
    track: d.querySelector('.wnx-track')?.textContent ?? null,
    headings: [...d.querySelectorAll('.wnx-h')].map((h) => h.textContent),
    sub: d.querySelector('.wnx-sub')?.textContent ?? null,
    summary: d.querySelector('.wnx-sum')?.textContent ?? null,
    highlights: [...(w?.querySelectorAll(':scope > .wnx-is > li > b') ?? [])].map((b) => b.textContent),
    sections: [...d.querySelectorAll('details.wnx-s')].map((s) => ({ title: s.querySelector('.wnx-st').textContent, count: s.querySelector('.wnx-n [aria-hidden]').textContent, said: s.querySelector('.wnx-n .u-sr')?.textContent, open: s.open, inner: s.lastElementChild?.className })),
    items: [...d.querySelectorAll('[data-item]')].map((li) => li.dataset.item),
    foot: [...d.querySelectorAll('.u-sheet-f a, .u-sheet-f button')].map((b) => b.textContent.trim()),
    text: d.textContent,
  };
})()`;

/** The page "What's new" (`settings/Updates.tsx` WhatsNewPage): its sections, and the parts under "Changes". */
const pageView = `(() => {
  const col = document.querySelector('.us-page .us-col');
  if (!col) return null;
  return {
    title: document.querySelector('.us-page #us-t')?.textContent,
    sections: [...col.querySelectorAll(':scope > section.us-sec')].map((s) => s.dataset.secName),
    summary: col.querySelector('section.upw .us-lead')?.textContent ?? null,
    highlights: [...col.querySelectorAll('section.upw:not([data-sec-name=Changes]) .upw-is > li > b')].map((b) => b.textContent),
    changes: [...col.querySelectorAll('details.upw-c')].map((s) => [s.dataset.section, s.querySelector('.pfn-gt').textContent, s.querySelector('.pfn-n [aria-hidden]').textContent, s.querySelector('.pfn-n .sr')?.textContent, s.open, s.lastElementChild?.className]),
    none: col.querySelector('.us-none')?.textContent ?? null,
    text: col.textContent,
  };
})()`;
const ALL = `document.querySelector('.us-page section[data-sec-name=Changes] .us-sec-a')`;

/** A real pointer press on an element's middle, as a person's click lands. */
async function press(app, selector) {
  const at = await app.run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
}

/** A real press on the scrim, beside the sheet: a person's press outside it. */
async function pressScrim(app) {
  const at = await app.run(`(() => {
    const r = document.querySelector(${JSON.stringify(SHEET)}).getBoundingClientRect();
    for (const p of [{ x: 8, y: innerHeight / 2 }, { x: innerWidth - 8, y: innerHeight / 2 }, { x: innerWidth / 2, y: 8 }]) {
      const inSheet = p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
      if (!inSheet) return p;
    }
    return null;
  })()`);
  assert.ok(at, "no spot beside the sheet");
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
}

async function escape(app) {
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
}

/** The app's own Stable notes, as the build bundles them (`whats-new-stable.json`): what the sheet says of the newest. */
const STABLE = JSON.parse(readFileSync(new URL("../../../changelog/stable.json", import.meta.url), "utf8"));
const STABLE_SUMMARY = STABLE.releases[0]?.summary ?? "No release notes yet for this track.";

/**
 * The hub's feed (`GET /whats-new.json`) stood in by `feed`, or by a 404 with none; what the page reads, counted. With
 * `own`, the app's own Stable notes are stood in too, so what they hold is the test's, not the last release's.
 */
const standIn = (feed, own) => `(() => {
  const f = window.__fetchReal ?? window.fetch;
  window.__fetchReal = f;
  window.__feedAsked = 0;
  window.__ownAsked = 0;
  window.fetch = (u, o) => ${own ? `String(u?.url ?? u).endsWith('/whats-new-stable.json') ? (window.__ownAsked++, Promise.resolve(Response.json(${JSON.stringify(own)}))) : ` : ""}String(u?.url ?? u).endsWith('/whats-new.json')
    ? (window.__feedAsked++, Promise.resolve(${feed ? `new Response(${JSON.stringify(JSON.stringify(feed))}, { status: 200, headers: { 'content-type': 'application/json' } })` : "new Response('', { status: 404 })"}))
    : f(u, o);
  return true;
})()`;
const realFetch = `(() => { if (window.__fetchReal) window.fetch = window.__fetchReal; return true; })()`;

/** A feed one release ahead of what the hub says it runs (1.7.0 found, 1.6.0 installed). */
const AHEAD = { schema: 1, channel: "stable", current_version: "1.6.0", releases: [release("1.7.0", { title: "Not installed yet", highlights: [item("ahead", "Ahead", "Not here yet.")] }), ...RELEASES] };

/** One release that runs with six highlights and two parts: what the page folds, past one row. */
const RICH = {
  schema: 1,
  channel: "stable",
  current_version: "1.6.0",
  releases: [
    release("1.6.0", {
      title: "Calmer threads",
      highlights: ["One", "Two", "Three", "Four", "Five", "Six"].map((t) => item(`h-${t.toLowerCase()}`, t, `${t} words.`)),
      sections: [
        { id: "fixes", title: "Improvements & Fixes", items: [item("sandbox-crash", "Sandbox crash", "Fixed."), item("h-two", "Two (said again)", "Once."), item("reconnect", "Reconnect", "Back on their own.")] },
        { id: "agents", title: "Agents", items: [item("steer", "Steer", "Steer a running turn.")] },
      ],
    }),
  ],
};

async function home(app) {
  await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
  // Home can draw from the local copy before the hub identifies the member.
  // The first version must be seeded against the member who will see the next.
  await app.until(`!!document.querySelector('#msg') && !!__pill.the().status.member && __pill.the().status.caughtUp`, 20_000);
  // The member is not typing: the sheet waits while a field has the focus (S10), and Home may start in the composer.
  await app.run(`(document.activeElement?.blur?.(), true)`);
}

test("What's new on a phone: its Changes are soft panels as every list there is, with no line, and its summary stands clear of the highlights", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    // The phone's Home has no composer to wait for (`home`): the hub knowing the member is enough.
    await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status.member && __pill.the().status.caughtUp`, 20_000);
    await app.run(standIn(RICH));
    await app.run(`(location.hash = ${JSON.stringify(PAGE)}, true)`);
    await app.until(`(${pageView})?.changes.length === 3`, 15_000);
    const p = await app.run(`(() => {
      const col = document.querySelector('.us-page .us-col').getBoundingClientRect(), sec = document.querySelector('.us-page section.upw-changes');
      const at = (el) => el.getBoundingClientRect();
      const start = (el) => { const g = document.createRange(); g.selectNodeContents(el); return Math.round(g.getBoundingClientRect().left - col.left); };
      const parts = [...sec.querySelectorAll('details.upw-c')], all = sec.querySelector(':scope > .us-sec-h > .us-sec-a');
      const top = document.querySelector('.us-page section.upw:not(.upw-changes)'), lead = top.querySelector(':scope > .us-lead'), is = top.querySelector(':scope > .upw-is');
      return {
        parts: parts.map((d) => { const c = getComputedStyle(d); return [c.borderTopWidth, c.borderRightWidth, c.borderBottomWidth, c.borderLeftWidth, c.backgroundColor, c.borderTopLeftRadius].join(' '); }),
        between: parts.slice(1).map((d, i) => Math.round(at(d).top - at(parts[i]).bottom)),
        heights: parts.map((d) => Math.round(at(d.querySelector('summary')).height)),
        names: parts.map((d) => start(d.querySelector('.pfn-gt'))),
        list: (() => { const c = getComputedStyle(document.querySelector('.us-page section[data-sec-name=Release] .us-rows')); return ['0px 0px 0px 0px', c.backgroundColor, c.borderTopLeftRadius].join(' '); })(),
        // Expand all adds nothing: a pill at the end of the section's head, never a bare row under the parts.
        all: [all.textContent.trim(), at(all).height, getComputedStyle(all).backgroundColor !== 'rgba(0, 0, 0, 0)', at(all).bottom <= at(parts[0]).top, Math.round(at(sec).right - at(all).right)],
        foot: sec.querySelector(':scope > .us-row.us-add').getClientRects().length,
        under: [Math.round(at(lead).top - at(top.querySelector(':scope > .us-sec-h')).bottom), Math.round(at(is).top - at(lead).bottom)],
        wide: document.documentElement.scrollWidth > innerWidth,
      };
    })()`);
    const said = JSON.stringify(p);
    assert.deepEqual(new Set(p.parts), new Set([p.list]), `a part not drawn as the lists are: ${said}`);
    assert.doesNotMatch(p.list, /rgba\(0, 0, 0, 0\)/, `no panel: ${said}`);
    assert.deepEqual(p.between, [8, 8], said);
    assert.ok(p.heights.every((h) => h >= 44), `a part under 44px: ${said}`);
    assert.ok(p.names.every((x) => Math.abs(x - 16) <= 1), `a part's name not 16 inside its panel: ${said}`);
    assert.deepEqual(p.all, ["Expand all", 44, true, true, 0], said);
    assert.equal(p.foot, 0, `Expand all again under the parts: ${said}`);
    assert.deepEqual(p.under, [8, 24], `the summary against the headline or the highlights: ${said}`);
    assert.equal(p.wide, false, "the page scrolls sideways");
  } finally {
    await app.close();
  }
});

test("a first start is quiet; a jump across five releases brings up one update; See all changes opens the page, syncs and stays dismissed", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await home(app);
    // The demo hub's feed: empty, naming no running release. Nothing on load, nothing sent.
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await app.run(shown), false, "opened with no feed");
    assert.deepEqual(await app.run(`__pill.whatsNew.sent()`), []);

    // The first feed this member meets: marked seen silently, never shown.
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(feedAt("1.1.0"))}, { updatedFrom: null })`), "seed_silent");
    assert.equal(await app.run(shown), false, "a first start was shown an update");
    await app.until(`__pill.whatsNew.seen().synced === "1.1.0"`, 10_000);
    assert.equal(await app.run(`__pill.whatsNew.seen().local`), "1.1.0");

    // Five releases later: one sheet, "What's new", one headline, the jump said once.
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(feedAt("1.6.0"))}, { updatedFrom: null })`), "show");
    await app.until(shown);
    const v = await app.run(view);
    assert.equal(v.dialogs, 1);
    assert.equal(v.role, "dialog");
    assert.equal(v.labelled, "What's new");
    assert.equal(v.auto, true);
    assert.deepEqual(v.headings, ["Calmer threads"]);
    assert.equal(v.version, "v1.6.0");
    assert.equal(v.track, null, "a Redpill badge on Stable");
    assert.equal(v.sub, "Updated from v1.1.0 to v1.6.0");
    assert.equal(v.summary, "Threads switch faster and settle quietly when work is done.");
    assert.deepEqual(v.highlights, ["Faster switching", "Quiet settle", "Roles page", "Files"]);
    // By itself it holds what the page starts with, no more (S10): the rest is the page's, behind one action.
    assert.deepEqual(v.sections, [], "the rest of the notes in the sheet that came up by itself");
    assert.deepEqual(v.items, ["fast-switch", "quiet-settle", "roles-page", "files"]);
    assert.ok(!v.items.includes("old"), "a release already seen is in the update");
    assert.deepEqual(v.foot, ["See all changes"]);
    assert.equal(await app.run(`document.querySelector('${SHEET} .wnx-go').getAttribute('href')`), PAGE);
    assert.ok(!/·/.test(v.text), "a mid-dot on screen");
    // Focus lands on the kit's own Close (M-2): an Enter meant for something else never leaves the page.
    assert.equal(await app.run(`document.activeElement?.getAttribute('aria-label')`), "Close");
    assert.ok(await app.run(`!!document.activeElement?.closest(${JSON.stringify(SHEET)})`), "focus outside the sheet");

    // See all changes: closed at once, the page opened, marked here, synced to the member's row.
    await app.run(standIn(feedAt("1.6.0")));
    await press(app, `${SHEET} .wnx-go`);
    await app.until(gone);
    await app.until(`location.hash === ${JSON.stringify(PAGE)}`, 10_000);
    assert.equal(await app.run(`__pill.whatsNew.seen().local`), "1.6.0");
    assert.deepEqual(await app.run(`__pill.whatsNew.sent()`), ["1.1.0", "1.6.0"]);
    await app.until(`__pill.whatsNew.seen().synced === "1.6.0"`, 10_000);

    // The page: the newest release that runs (spec 7.12, the page "What's new"): its own section (summary, highlights),
    // "Changes" folded by part, "Release", then the releases before it, each to its page.
    await app.until(`(${pageView})?.changes.length === 1`, 15_000);
    const p = await app.run(pageView);
    assert.equal(p.title, "What's new");
    assert.deepEqual(p.sections, ["Calmer threads", "Changes", "Release", "Earlier updates"]);
    assert.equal(p.summary, "Threads switch faster and settle quietly when work is done.");
    assert.deepEqual(p.highlights, ["Faster switching", "Quiet settle"]);
    assert.deepEqual(p.changes, [["fixes", "Improvements & Fixes", "2", ", 2 items", false, "pfn-gb"]]);
    assert.equal(await app.run(`!!${ALL}`), false, "Expand all over one row");
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.us-page section[data-sec-name="Earlier updates"] .us-row-n')].map((n) => n.textContent)`), ["v1.5.0", "v1.4.0", "v1.3.0", "v1.2.0", "v1.1.0"]);
    assert.ok(!/·/.test(p.text), "a mid-dot on screen");

    // A release with more than four highlights and two parts: the rest of the highlights fold first, each item said once.
    await app.run(standIn(RICH));
    await home(app);
    await app.run(`(location.hash = ${JSON.stringify(PAGE)}, true)`);
    await app.until(`(${pageView})?.changes.length === 3`, 15_000);
    const rich = await app.run(pageView);
    assert.deepEqual(rich.highlights, ["One", "Two", "Three", "Four"]);
    assert.deepEqual(rich.changes, [
      [":more-highlights", "More highlights", "2", ", 2 items", false, "pfn-gb"],
      ["fixes", "Improvements & Fixes", "2", ", 2 items", false, "pfn-gb"],
      ["agents", "Agents", "1", ", 1 item", false, "pfn-gb"],
    ]);
    const said = await app.run(`[...document.querySelectorAll('.us-page details.upw-c li')].map((li) => li.querySelector('b').textContent)`);
    assert.equal(new Set(said).size, said.length, "an item said twice");
    // Changes: no rule under its head, 10px below it, 8px between its parts, and no rule under a part.
    const room = await app.run(`(() => {
      const sec = document.querySelector('.us-page section.upw-changes');
      const h = sec.querySelector(':scope > .us-sec-h'), cs = sec.querySelector('.upw-cs'), cards = [...cs.querySelectorAll(':scope > details.upw-c')];
      const g = getComputedStyle(cs), c = getComputedStyle(cards[0]);
      return { rule: getComputedStyle(h).borderBottomWidth, below: Math.round(cs.getBoundingClientRect().top - h.getBoundingClientRect().bottom), gap: g.rowGap,
        between: Math.round(cards[1].getBoundingClientRect().top - cards[0].getBoundingClientRect().bottom), radius: c.borderTopLeftRadius, edge: c.borderBottomWidth === c.borderTopWidth, border: c.borderTopWidth, fill: c.backgroundColor,
        release: getComputedStyle(document.querySelector('.us-page section[data-sec-name="Release"] > .us-sec-h')).borderBottomWidth };
    })()`);
    assert.equal(room.rule, "0px", `no hairline under Changes: ${JSON.stringify(room)}`);
    assert.ok(room.below >= 10 && room.below <= 12, `room under Changes: ${JSON.stringify(room)}`);
    assert.equal(room.gap, "8px");
    assert.equal(room.between, 8, `8px between cards: ${JSON.stringify(room)}`);
    // On the desktop's lineless canvas (waves/active #19777) each part lies flat: no box, no corners, no edge.
    assert.ok(room.radius === "0px" && room.edge && room.border === "0px" && room.fill === "rgba(0, 0, 0, 0)", `each part flat on the ground: ${JSON.stringify(room)}`);
    assert.equal(room.release, "0px", "the desktop's Settings are a lineless canvas (waves/active #19777): Release has no rule either");

    // Past one row, Expand all opens every part; Collapse all folds them again; one summary opens one.
    assert.equal(await app.run(`${ALL}.textContent.trim()`), "Expand all");
    await app.run(`${ALL}.click()`);
    await app.until(`[...document.querySelectorAll('.us-page details.upw-c')].every((d) => d.open)`);
    assert.equal(await app.run(`${ALL}.textContent.trim()`), "Collapse all");
    // (No aria-expanded: it is the section's own action button, spec 7.12 Updates, the page "What's new".)
    await app.run(`${ALL}.click()`);
    await app.until(`[...document.querySelectorAll('.us-page details.upw-c')].every((d) => !d.open)`);
    await app.run(`document.querySelector('.us-page details.upw-c[data-section=fixes] > summary').click()`);
    await app.until(`document.querySelector('.us-page details.upw-c[data-section=fixes]').open`);
    assert.equal(await app.run(`${ALL}.textContent.trim()`), "Expand all");
    await app.run(`${ALL}.click()`);
    await app.until(`${ALL}.textContent.trim() === 'Collapse all'`);
    await app.run(realFetch);
    await home(app);
    assert.deepEqual(await app.run(`__pill.whatsNew.sent()`), ["1.1.0", "1.6.0"]);

    // Opened by hand with a release found and not installed (1.7.0): 1.6.0 shown, 1.7.0 neither shown, listed nor marked.
    // By hand the sheet holds the rest of the notes too, and the releases before it, each folded.
    await app.run(`__pill.openWhatsNew(${JSON.stringify(AHEAD)})`);
    await app.until(shown);
    const ahead = await app.run(view);
    assert.equal(ahead.version, "v1.6.0");
    assert.equal(ahead.auto, false);
    assert.deepEqual(ahead.highlights, ["Faster switching", "Quiet settle"]);
    assert.ok(!/1\.7\.0|Not installed yet|Ahead/.test(ahead.text), "a release not installed is on screen");
    assert.deepEqual(
      ahead.sections.map((s) => [s.title, s.count, s.said, s.open, s.inner]),
      [
        ["Improvements & Fixes", "2", ", 2 items", false, "wnx-sb"],
        ["Earlier updates", "5", ", 5 releases", false, "wnx-sb"],
      ],
    );
    assert.deepEqual(ahead.foot, ["Done"]);
    await app.run(`document.querySelector('${SHEET} .wnx-ok').click()`);
    await app.until(gone);
    // A feed naming no running version, only a release ahead of the hub: nothing of it marked either.
    await app.run(`__pill.openWhatsNew(${JSON.stringify({ schema: 1, channel: "stable", releases: [AHEAD.releases[0]] })})`);
    await app.until(shown);
    await app.run(`document.querySelector('${SHEET} .wnx-ok').click()`);
    await app.until(gone);
    await new Promise((r) => setTimeout(r, 500));
    assert.ok(!(await app.run(`__pill.whatsNew.sent()`)).includes("1.7.0"), "a release not installed was marked seen");
    assert.equal(await app.run(`__pill.whatsNew.seen().synced`), "1.6.0");
    assert.equal(await app.run(`__pill.whatsNew.seen().local`), "1.6.0");

    // A mark this device kept that never reached the row (a send refused or dropped) is sent again on the next start.
    await app.run(`window.__before = true; Object.keys(localStorage).filter((k) => k.startsWith('pill:whats-new-seen:')).forEach((k) => localStorage.setItem(k, '1.6.5')); location.reload(); true`);
    await app.until(`!window.__before && typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
    await home(app);
    await app.until(`__pill.whatsNew.seen().synced === "1.6.5"`, 15_000);
    assert.deepEqual(await app.run(`__pill.whatsNew.sent()`), ["1.6.5"]);
    // With this device's own mark gone (another device), the synced row keeps it dismissed.
    await app.run(`Object.keys(localStorage).filter((k) => k.startsWith('pill:whats-new-seen:')).forEach((k) => localStorage.removeItem(k)); true`);
    assert.equal(await app.run(`__pill.whatsNew.seen().local`), null);
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(feedAt("1.6.0"))}, { updatedFrom: null })`), "none");
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await app.run(shown), false, "a dismissed update came back");
  } finally {
    await app.close();
  }
});

/** What a hub on 0.2.4 says, two releases after the one last seen (0.2.2): the stand-in fleet offers it 0.3.0. */
const RUNNING = (current) => ({
  schema: 1,
  channel: "stable",
  current_version: current,
  releases: [
    release("0.2.4", { title: "Faster search", highlights: [item("search", "Faster search", "Answers as you type.")], sections: [{ id: "fixes", title: "Fixes", items: [item("signin", "Sign-in", "Kept through a restart.")] }] }),
    release("0.2.3", { title: "Steadier sign-in", highlights: [item("steady", "Steadier", "Words.")] }),
    release("0.2.2", { title: "Quieter banners", highlights: [item("quiet", "Quieter", "Words.")] }),
  ].filter((r) => r.version <= current),
});

test("See all changes with a newer release on offer: the sheet's own release opens, its earlier updates under it, never the one on offer", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await home(app);
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(RUNNING("0.2.2"))}, { updatedFrom: null })`), "seed_silent");
    await app.until(`__pill.whatsNew.seen().synced === "0.2.2"`, 10_000);
    await app.run(standIn(RUNNING("0.2.4")));
    await app.run(`__pill.fleet.fixture({ state: "available" })`);
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(RUNNING("0.2.4"))}, { updatedFrom: null })`), "show");
    await app.until(shown);
    const v = await app.run(view);
    assert.deepEqual([v.version, v.sub, v.foot], ["v0.2.4", "Updated from v0.2.2 to v0.2.4", ["See all changes"]]);
    assert.equal(await app.run(`document.querySelector('${SHEET} .wnx-go').getAttribute('href')`), `${PAGE}/0.2.4`);

    await press(app, `${SHEET} .wnx-go`);
    await app.until(gone);
    await app.until(`location.hash === ${JSON.stringify(`${PAGE}/0.2.4`)} && (${pageView})?.sections.includes('Earlier updates')`, 15_000).catch(async () => assert.fail(`the page: ${JSON.stringify(await app.run(pageView))}`));
    const p = await app.run(pageView);
    assert.equal(p.title, "v0.2.4");
    assert.deepEqual(p.sections, ["Faster search", "Changes", "Release", "Earlier updates"]);
    assert.ok(!/0\.3\.0|Available|·/.test(p.text), `the release on offer on the sheet's page: ${p.text}`);
    const earlier = `[...document.querySelectorAll('.us-page section[data-sec-name="Earlier updates"] .us-row-n')].map((n) => n.textContent)`;
    assert.deepEqual(await app.run(earlier), ["v0.2.3", "v0.2.2"]);
    assert.equal(await app.run(`__pill.whatsNew.seen().local`), "0.2.4");

    // An earlier one's page has none; the page itself still leads with the release on offer.
    await app.run(`(location.hash = ${JSON.stringify(`${PAGE}/0.2.3`)}, true)`);
    await app.until(`(${pageView})?.title === 'v0.2.3' && (${pageView}).sections.includes('Release')`, 10_000);
    // (A headline's hyphens carry a word joiner, `releaseHeadline`: no glyph.)
    assert.deepEqual((await app.run(pageView)).sections.map((n) => n.replaceAll("\u2060", "")), ["Steadier sign-in", "Release"]);
    await app.run(`(location.hash = ${JSON.stringify(PAGE)}, true)`);
    await app.until(`document.querySelector('.us-page [data-release-status]')?.textContent === 'Available'`, 10_000);
    assert.equal(await app.run(`__pill.whatsNew.seen().local`), "0.2.4", "the release on offer marked read");
    await app.run(`__pill.fleet.clear()`);
  } finally {
    await app.close();
  }
});

test("the reload's handoff is read once on start; Escape and the scrim close it; Redpill shows its badge", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await home(app);
    // A page that reloads after an update says the version it ran; the page that comes back reads it, once.
    await app.run(`window.__before = true; sessionStorage.setItem('pill:updated-from', '1.4.0'); location.reload(); true`);
    await app.until(`!window.__before && typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
    await home(app);
    assert.equal(await app.run(`sessionStorage.getItem('pill:updated-from')`), null, "the handoff stayed");
    // Nothing seen on this member, but updated from 1.4.0: what came since, as one update.
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(feedAt("1.6.0"))})`), "show");
    await app.until(shown);
    assert.equal((await app.run(view)).sub, "Updated from v1.4.0 to v1.6.0");
    // Escape closes it, and marks it seen.
    await escape(app);
    await app.until(gone);
    assert.equal(await app.run(`__pill.whatsNew.seen().local`), "1.6.0");
    await app.until(`__pill.whatsNew.seen().synced === "1.6.0"`, 10_000);

    // Open on load here, dismissed in another tab or on another device: it closes here too, and this tab sends nothing.
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(AHEAD)}, { currentVersion: "1.7.0" })`), "show");
    await app.until(`document.querySelector('${SHEET} .wnx-v')?.textContent === 'v1.7.0'`);
    const before = (await app.run(`__pill.whatsNew.sent()`)).length;
    await app.run(`__pill.the().send("member.whats_new_seen", { version: "1.7.0" }); true`);
    await app.until(gone, 10_000);
    assert.equal((await app.run(`__pill.whatsNew.sent()`)).length, before, "the other tab's dismissal was sent again");

    // A Redpill feed opened by hand: its badge, its version, the earlier releases folded; a press on the scrim closes it.
    const redpill = { schema: 1, channel: "redpill", current_version: "0.1.0-redpill.6", releases: [6, 5, 4].map((n) => release(`0.1.0-redpill.${n}`, { highlights: [item(`r${n}`, `Redpill ${n}`, "Words.")] })) };
    await app.run(`__pill.openWhatsNew(${JSON.stringify(redpill)})`);
    await app.until(shown);
    const r = await app.run(view);
    assert.equal(r.track, "Redpill");
    assert.equal(r.version, "v0.1.0-redpill.6");
    assert.equal(r.sub, "December 9, 2026");
    assert.deepEqual(r.sections.map((s) => [s.title, s.count, s.said, s.open, s.inner]), [["Earlier updates", "2", ", 2 releases", false, "wnx-sb"]]);
    await app.run(`document.querySelector('${SHEET} details.wnx-s > summary').click()`);
    await app.until(`document.querySelectorAll('${SHEET} .wnx-er').length === 2`);
    assert.ok(!/·/.test(await app.run(`document.querySelector('${SHEET}').textContent`)));
    await pressScrim(app);
    await app.until(gone);
    // The closed manual view marks its version too, never a step back; the other tab's 1.7.0 is the row's alone.
    assert.equal(await app.run(`__pill.whatsNew.seen().local`), "1.6.0");
    assert.equal(await app.run(`__pill.whatsNew.seen().synced`), "1.7.0");
  } finally {
    await app.close();
  }
});

test("Settings > Updates: What's new opens its page, the sheet opened by hand closes alone, and the release track switches", async (t) => {
  const app = await openApp({ signal: t.signal });
  // Updates is an area of Settings (UNIFIED_SPEC 7.12, Settings 15): its page at `#/settings/updates`, a row "What's new".
  const ROW = `document.querySelector('.us-page [data-detail-key=whats-new]')`;
  try {
    await home(app);
    // A hub that offers the Redpill track (`PILL_HUB_REDPILL=1`): the switcher is hidden on one that does not
    // (fleet.test.mjs, the Redpill track).
    // Nothing on offer yet: What's new is the release that runs (with a release on offer it leads with that one, below).
    await app.run(`__pill.fleet.fixture({ state: "none", redpill: true })`);
    await app.run(`(location.hash = '#/settings/updates', true)`);
    await app.until(`!!${ROW}`, 15_000);

    // A hub with no feed (one from before it: a 404, stood in here): the page reads the app's own notes for Stable, and
    // with none in them (stood in empty: the real ones grow with each release) says so plainly.
    await app.run(standIn(null, { schema: 1, channel: "stable", releases: [] }));
    await app.run(`${ROW}.focus(); ${ROW}.click(); true`);
    await app.until(`location.hash === ${JSON.stringify(PAGE)} && (${pageView})?.none === 'No release notes yet for this track.'`, 10_000);
    assert.equal(await app.run(`window.__feedAsked`), 1, "the hub's feed was not asked for");
    assert.equal(await app.run(`window.__ownAsked`), 1, "the app's own Stable notes were not read");
    await app.run(realFetch);
    assert.equal((await app.run(pageView)).title, "What's new");
    assert.equal(await app.run(shown), false, "the row opened the sheet, not the page");
    // Back to Updates.
    await app.run(`history.back(); true`);
    await app.until(`location.hash === '#/settings/updates' && !!${ROW}`, 10_000);

    // The sheet opened by hand over Settings: Escape closes it alone, Settings stays, and focus comes back to the row.
    await app.run(`${ROW}.focus(); true`);
    await app.run(`__pill.openWhatsNew(${JSON.stringify(feedAt("1.6.0"))}, ${ROW})`);
    await app.until(shown, 10_000);
    await escape(app);
    await app.until(gone);
    await app.until(`document.activeElement?.getAttribute('data-detail-key') === 'whats-new'`, 5_000);
    assert.equal(await app.run(`location.hash`), "#/settings/updates", "Escape left Settings");
    // A person's own press on Done closes it, and Settings stays.
    await app.run(`__pill.openWhatsNew(${JSON.stringify(feedAt("1.6.0"))}, ${ROW})`);
    await app.until(shown, 10_000);
    await press(app, `${SHEET} .wnx-ok`);
    await app.until(gone);
    assert.equal(await app.run(`location.hash`), "#/settings/updates", "Done left Settings");
    await app.until(`!!${ROW} && document.activeElement?.getAttribute('data-detail-key') === 'whats-new'`, 5_000);

    // A release found: the row What's new names it, and What's new leads with its notes (read into parts, never its
    // Markdown's tags as words) and "Status: Available", at once, the hub's feed still the 404 above; nothing of the
    // release on offer is marked read, and no row "Release notes" is left on Updates.
    await app.run(`__pill.fleet.fixture({ state: "available", redpill: true })`);
    await app.until(`document.querySelector('.us-page [data-detail-key=whats-new] [data-incoming]')?.textContent === '0.3.0'`, 10_000);
    assert.equal(await app.run(`[...document.querySelectorAll('.us-page .us-row-n')].some((n) => n.textContent === 'Release notes')`), false, "a Release notes row");
    await app.run(standIn(null));
    const seenBefore = await app.run(`(() => { try { return localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('pill:whats-new-seen:')) ?? '') ?? null; } catch { return null; } })()`);
    await app.run(`${ROW}.click()`);
    await app.until(`location.hash === ${JSON.stringify(PAGE)} && !!document.querySelector('.us-page .upr > .pfnb') && document.querySelector('.us-page [data-release-status]')?.textContent === 'Available'`, 10_000);
    assert.ok(!/<\/?details|<summary/.test(await app.run(`document.querySelector('.us-page .upr').textContent`)));
    assert.equal(await app.run(`document.querySelector('.us-page #us-t')?.textContent`), "What's new");
    await new Promise((r) => setTimeout(r, 400));
    const seenAfter = await app.run(`(() => { try { return localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('pill:whats-new-seen:')) ?? '') ?? null; } catch { return null; } })()`);
    assert.equal(seenAfter, seenBefore, "the release on offer marked read before it is installed");
    await app.run(realFetch);
    await app.run(`(location.hash = '#/settings/updates', true)`);
    await app.until(`!!${ROW}`, 10_000);

    // The track: Stable, then Redpill, kept by the hub, then Stable again. The system's own select (ruling 41).
    const TRACK = `document.querySelector('.us-page [data-row=track]')`;
    const track = `(() => { const r = ${TRACK}; const s = r?.querySelector('select'); return r && { checked: s?.selectedOptions[0]?.textContent, said: r.querySelector('.us-row-s')?.textContent, disabled: !!s?.disabled }; })()`;
    const pick = (name) => app.run(`(() => { const s = ${TRACK}.querySelector('select'); s.value = [...s.options].find((o) => o.textContent === ${JSON.stringify(name)}).value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await app.until(`!!${TRACK}`, 10_000);
    assert.deepEqual(await app.run(track), { checked: "Stable", said: "Public releases", disabled: false });
    await pick("Redpill");
    await app.until(`(${track})?.checked === 'Redpill' && !(${track}).disabled`, 10_000);
    // Held, not just shown: still Redpill once the hub has answered.
    await new Promise((r) => setTimeout(r, 800));
    assert.deepEqual(await app.run(track), { checked: "Redpill", said: "Internal builds, ahead of Stable", disabled: false });
    assert.equal(await app.run(`!!document.querySelector('.us-page .why')?.textContent`), false, "the hub refused the track");

    // What's new on Redpill: its badge, from the hub's feed of the track it now follows (empty in the demo).
    await app.run(`${ROW}.focus(); __pill.openWhatsNew(); true`);
    await app.until(shown, 10_000);
    assert.equal((await app.run(view)).track, "Redpill");
    await press(app, `${SHEET} .wnx-ok`);
    await app.until(gone);

    await pick("Stable");
    await app.until(`(${track})?.checked === 'Stable' && !(${track}).disabled`, 10_000);
    await new Promise((r) => setTimeout(r, 800));
    assert.equal((await app.run(track)).checked, "Stable");

    // A rollout under way (on the same hub, which still offers Redpill): the track is not changed under it.
    await app.run(`__pill.fleet.fixture({ state: "rolling", redpill: true })`);
    await app.until(`(${track})?.disabled === true`, 10_000);
    await app.run(`__pill.fleet.clear()`);
  } finally {
    await app.close();
  }
});

test("through a pill.link relay, the feed is the line's release.whats_new read, else the app's own notes", async (t) => {
  const app = await openApp({ signal: t.signal });
  const releaseReads = `window.__reads.filter((name) => name.startsWith('release.'))`;
  try {
    await home(app);
    // The page as a relay holds it: no hub address to fetch from. Every fetch and every read of the line is noted.
    await app.run(`(() => {
      window.__hubWas = localStorage.getItem('pill.hub');
      localStorage.setItem('pill.hub', JSON.stringify({ mode: 'relay' }));
      window.__fetched = [];
      window.__fetchWas = window.fetch;
      window.fetch = (at, init) => (window.__fetched.push(String(at instanceof Request ? at.url : at)), window.__fetchWas(at, init));
      const pill = __pill.the();
      window.__reads = [];
      window.__readWas = pill.read;
      pill.read = function (name, args) { window.__reads.push(name); return window.__readWas.call(this, name, args); };
      return true;
    })()`);
    try {
      // The hub answers the read over the line, a feed as GET /whats-new.json serves it; no HTTP to the hub is tried.
      const feed = await app.run(`__pill.the().read('release.whats_new', {}).then((f) => f, (e) => ({ error: String(e?.message ?? e) }))`);
      assert.equal(feed.error, undefined, `release.whats_new refused: ${feed.error}`);
      assert.equal(feed.schema, 1);
      assert.ok(Array.isArray(feed.releases));
      assert.equal(typeof feed.current_version, "string");
      await app.run(`window.__reads.length = 0; window.__fetched.length = 0; __pill.openWhatsNew(); true`);
      await app.until(shown, 10_000);
      // Only release reads count: the app's own background reads (places.targets and the like) can land meanwhile.
      assert.deepEqual(await app.run(releaseReads), ["release.whats_new"]);
      assert.ok(!(await app.run(`window.__fetched`)).some((u) => u.includes("/whats-new.json")), "fetched the hub's feed over HTTP through a relay");
      await app.run(`document.querySelector('${SHEET} .wnx-ok').click()`);
      await app.until(gone);

      // A hub that refuses the read (one from before it): silently, the app's own notes for the track.
      await app.run(`(() => { __pill.the().read = function (name, args) { window.__reads.push(name); return name === 'release.whats_new' ? Promise.reject(new Error('no such read')) : window.__readWas.call(this, name, args); }; window.__reads.length = 0; window.__fetched.length = 0; return true; })()`);
      await app.run(`__pill.openWhatsNew(); true`);
      await app.until(shown, 10_000);
      assert.deepEqual(await app.run(releaseReads), ["release.whats_new"]);
      assert.ok((await app.run(`window.__fetched`)).some((u) => /whats-new-stable\.json$/.test(u)), "the app's own notes were not read");
      assert.equal((await app.run(view)).summary, STABLE_SUMMARY);
      await app.run(`document.querySelector('${SHEET} .wnx-ok').click()`);
      await app.until(gone);
    } finally {
      await app.run(`(() => {
        if (window.__hubWas === null) localStorage.removeItem('pill.hub'); else localStorage.setItem('pill.hub', window.__hubWas);
        window.fetch = window.__fetchWas;
        __pill.the().read = window.__readWas;
        return true;
      })()`);
    }
  } finally {
    await app.close();
  }
});

test("a press or a key holds the update that comes up by itself: never under a finger, shown a moment after the hand rests", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await home(app);
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(feedAt("1.1.0"))}, { updatedFrom: null })`), "seed_silent");
    assert.equal(await app.run(`__pill.whatsNew.seen().local`), "1.1.0", "first start kept the member's mark");
    // Somewhere on the page with nothing under it to open: the press is the member's, not a control's.
    const at = await app.run(`(() => {
      document.activeElement?.blur?.();
      const busy = 'a,button,input,textarea,select,summary,label,[contenteditable],[role=button],[role=textbox],[role=link],[tabindex]';
      for (let y = 60; y < innerHeight - 20; y += 23)
        for (let x = innerWidth - 40; x > 20; x -= 37) {
          const e = document.elementFromPoint(x, y);
          if (e && e !== document.documentElement && !e.closest(busy)) return { x, y };
        }
      return null;
    })()`);
    assert.ok(at, "a quiet spot on the page");
    // When the last press was let go or the last key went down, and when the sheet came up, as the page saw them.
    await app.run(`(() => {
      window.__upAt = window.__keyAt = window.__wnAt = 0;
      document.addEventListener('pointerup', () => { window.__upAt = performance.now(); }, true);
      document.addEventListener('keydown', () => { window.__keyAt = performance.now(); }, true);
      new MutationObserver(() => {
        const on = !!document.querySelector(${JSON.stringify(SHEET)});
        if (on && !window.__wnAt) window.__wnAt = performance.now();
        if (!on) window.__wnAt = 0;
      }).observe(document.documentElement, { childList: true, subtree: true });
      return true;
    })()`);
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 });
    // Held down: the update waits, however long the press lasts.
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(feedAt("1.6.0"))}, { updatedFrom: null })`), "show");
    await new Promise((r) => setTimeout(r, 2_500));
    assert.equal(await app.run(shown), false, "it came up under a held press");
    // Released: not on the release itself, but a moment after it.
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 });
    assert.equal(await app.run(shown), false, "it came up on the release");
    await app.until(shown, 5_000);
    // About a second of a hand at rest (INPUT_QUIET_MS), timed in the page: never sooner.
    const rest = await app.run(`window.__wnAt - window.__upAt`);
    assert.ok(rest >= 900, `it came up ${Math.round(rest)} ms after the release`);
    await escape(app);
    await app.until(gone);

    // A key just pressed holds it too, a moment; then it comes up by itself.
    await app.until(`__pill.whatsNew.seen().local === "1.6.0"`, 10_000);
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(AHEAD)}, { currentVersion: "1.7.0" })`), "show");
    assert.equal(await app.run(shown), false, "it came up straight after a key");
    await app.until(`document.querySelector('${SHEET} .wnx-v')?.textContent === 'v1.7.0'`, 5_000);
    const after = await app.run(`window.__wnAt - window.__keyAt`);
    assert.ok(after >= 900, `it came up ${Math.round(after)} ms after a key`);
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------ the release's title heads the page (#52217)

/** One release whose headline runs over several words, as the Redpill notes do, with a release before it. */
const HEADLINE = "Calmer threads, faster cloud sandboxes and a quieter Inbox on every device";
const TITLED = {
  schema: 1,
  channel: "stable",
  current_version: "1.6.0",
  releases: [
    release("1.6.0", {
      title: HEADLINE,
      summary: "Threads switch faster, sandboxes start warm, and the Inbox only speaks up when something needs you.",
      highlights: [item("fast-switch", "Faster switching", "Threads open at once, even with long histories."), item("warm", "Warm sandboxes", "Cloud sandboxes boot from a warm base.")],
      sections: [{ id: "fixes", title: "Improvements & Fixes", items: [item("sandbox-crash", "Sandbox crash", "Fixed."), item("reconnect", "Reconnect", "Back on their own.")] }],
    }),
    release("1.5.0", { highlights: [item("roles-page", "Roles page", "Every role on one page.")] }),
  ],
};

/** The page's release section as drawn: its title against its summary, its first highlight and the eyebrows below. */
const headLook = `(() => {
  const col = document.querySelector('.us-page .us-col');
  const sec = col?.querySelector(':scope > section.us-sec.upw.upw-head');
  if (!sec) return null;
  const h = sec.querySelector(':scope > .us-sec-h'), t = h.querySelector(':scope > h2'), lead = sec.querySelector(':scope > .us-lead');
  const list = sec.querySelector(':scope > .upw-is'), li = list.querySelector(':scope > li'), b = li.querySelector('b');
  const probe = document.createElement('span');
  probe.style.color = 'var(--u-text)';
  sec.append(probe);
  const ink = getComputedStyle(probe).color;
  probe.remove();
  const s = getComputedStyle(t), hs = getComputedStyle(h), px = (el) => parseFloat(getComputedStyle(el).fontSize);
  const r = (el) => el.getBoundingClientRect();
  const starts = (rtl) => [t, lead, li].map((el) => Math.round(rtl ? r(el).right : r(el).left));
  const ltr = starts(false);
  col.dir = 'rtl';
  const rtl = starts(true);
  // The words' own edge, not their box's: a box can end flush while its lines still stand on the left.
  const words = (el) => { const g = document.createRange(); g.selectNodeContents(el); return Math.round(Math.max(...[...g.getClientRects()].map((q) => q.right))); };
  const rtlWords = [words(t), words(lead), words(b)];
  col.removeAttribute('dir');
  return {
    uAt: document.documentElement.dataset.uAt,
    text: t.textContent, name: sec.dataset.secName,
    transform: s.textTransform, size: parseFloat(s.fontSize), weight: Number(s.fontWeight), color: s.color, ink,
    spacing: s.letterSpacing, wrap: s.textWrap || s.textWrapStyle || null, lines: Math.round(r(t).height / parseFloat(s.lineHeight)),
    rule: hs.borderBottomWidth, minHeight: hs.minHeight,
    line: parseFloat(s.lineHeight), leadSize: px(lead), leadColor: getComputedStyle(lead).color, itemSize: px(b), itemGap: parseFloat(getComputedStyle(list).rowGap),
    barSize: px(document.querySelector('.us-page #us-t')),
    titleToLead: Math.round(r(lead).top - r(t).bottom), leadToList: Math.round(r(list).top - r(lead).bottom),
    ltr, rtl, rtlWords,
    eyebrows: [...col.querySelectorAll(':scope > section.us-sec:not(.upw-head) > .us-sec-h > h2')].map((e) => [e.textContent, getComputedStyle(e).textTransform, parseFloat(getComputedStyle(e).fontSize)]),
  };
})()`;

/** A headline's type, ink and start, from its column's top: what must hold still when one replaces the other in place. */
const headline = (sel) => `(() => {
  const t = document.querySelector(${JSON.stringify(sel)});
  if (!t) return null;
  const s = getComputedStyle(t), r = t.getBoundingClientRect(), c = t.closest('.us-col').getBoundingClientRect();
  return { font: [s.fontWeight, s.fontSize, s.lineHeight, s.fontFamily].join(' '), letters: s.letterSpacing, words: s.wordSpacing, color: s.color, wrap: s.textWrap || s.textWrapStyle || null, top: Math.round(r.top - c.top), start: Math.round(r.left - c.left) };
})()`;
const INSTALLED = ".us-page .us-col > section.upw-head > .us-sec-h > h2";
const OFFERED = ".us-page .upr .pfn-t";

/** Ink (the default) or Paper, swapped in place so the stand-in feed stays. */
const swapMode = (m) => `(() => { document.documentElement.dataset.mode = ${JSON.stringify(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${JSON.stringify(m)})); return true; })()`;

test("What's new: the release's own title heads the page as its headline, over the bar's title and its lead, never an eyebrow, on the desktop, a tablet and a phone", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await home(app);
    await app.run(standIn(TITLED));
    await app.run(`(location.hash = ${JSON.stringify(PAGE)}, true)`);
    await app.until(`(${headLook})?.text === ${JSON.stringify(HEADLINE)}`, 15_000);
    const bad = [];
    const check = (at, k, frame) => {
      const J = JSON.stringify;
      if (k.uAt !== frame) bad.push(`${at}: the ${k.uAt} frame, want ${frame}`);
      if (k.name !== HEADLINE) bad.push(`${at}: data-sec-name ${J(k.name)}`);
      if (k.transform !== "none") bad.push(`${at}: the title in ${k.transform}`);
      const [size, line] = frame === "phone" ? [20, 26] : [22, 28];
      if (k.size !== size || k.line !== line) bad.push(`${at}: the title ${k.size}/${k.line}, want ${size}/${line}`);
      if (!(k.size > k.barSize)) bad.push(`${at}: the title ${k.size}px, not over the bar's own (${k.barSize}): the page reads as titled twice`);
      if (k.leadSize !== 15 || k.leadColor !== k.ink) bad.push(`${at}: the summary ${k.leadSize}px in ${k.leadColor}, want the lead: 15 in ${k.ink}`);
      if (!(k.leadSize > k.itemSize)) bad.push(`${at}: the summary ${k.leadSize}px not over the highlights (${k.itemSize})`);
      if (!(k.weight >= 600)) bad.push(`${at}: the title's weight ${k.weight}`);
      if (k.color !== k.ink) bad.push(`${at}: the title in ${k.color}, not the primary ink ${k.ink}`);
      if (k.rule !== "0px") bad.push(`${at}: a ${k.rule} rule under the title`);
      if (k.minHeight !== "0px") bad.push(`${at}: the head's min-height ${k.minHeight}`);
      if (k.wrap && !/balance/.test(k.wrap)) bad.push(`${at}: text-wrap ${k.wrap}`);
      if (Math.abs(k.titleToLead - 8) > 1) bad.push(`${at}: ${k.titleToLead}px from the title to its summary, want 8`);
      if (Math.abs(k.leadToList - 24) > 1) bad.push(`${at}: ${k.leadToList}px from the summary to the highlights, want 24`);
      if (k.itemGap !== 16) bad.push(`${at}: highlights ${k.itemGap}px apart, want 16`);
      if (new Set(k.ltr).size !== 1) bad.push(`${at}: title, summary and highlights not flush (left to right): ${J(k.ltr)}`);
      if (new Set(k.rtl).size !== 1) bad.push(`${at}: title, summary and highlights not flush (right to left): ${J(k.rtl)}`);
      if (k.rtlWords.some((x) => Math.abs(x - k.rtl[0]) > 1)) bad.push(`${at}: right to left, the words end at ${J(k.rtlWords)}, their column at ${k.rtl[0]}`);
      const names = k.eyebrows.map((e) => e[0]);
      for (const n of ["Changes", "Release"]) if (!names.includes(n)) bad.push(`${at}: no ${n} section: ${J(names)}`);
      if (frame === "desk") for (const [n, tt, sz] of k.eyebrows) if (tt !== "uppercase" || sz !== 11.5) bad.push(`${at}: ${n} no longer the desktop's eyebrow: ${tt} ${sz}px`);
      for (const [n, , sz] of k.eyebrows) if (!(sz < k.size)) bad.push(`${at}: ${n} (${sz}px) as large as the title`);
    };
    const views = [
      ["desktop 1440", 1440, 900, false, "desk"],
      ["tablet 1194 landscape", 1194, 834, true, "desk"],
      ["tablet 834 portrait", 834, 1194, true, "desk"],
      ["phone 390", 390, 844, true, "phone"],
    ];
    for (const [name, width, height, finger, frame] of views) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: finger, maxTouchPoints: finger ? 5 : 1 });
      await app.until(`document.documentElement.dataset.uAt === ${JSON.stringify(frame)} && !!(${headLook})`, 15_000);
      for (const m of ["ink", "paper"]) {
        await app.run(swapMode(m));
        await new Promise((r) => setTimeout(r, 150));
        const k = await app.run(headLook);
        console.log(`what's new head ${name} ${m}: ${JSON.stringify(k)}`);
        check(`${name} ${m}`, k, frame);
      }
    }
    await app.run(swapMode("ink"));
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await app.until(`document.documentElement.dataset.uAt === 'desk'`, 10_000);

    // An earlier release's own page heads it the same way.
    await app.run(`(location.hash = ${JSON.stringify(`${PAGE}/1.5.0`)}, true)`);
    await app.until(`(${headLook})?.text === 'Release 1.5.0'`, 15_000);
    const early = await app.run(headLook);
    if (early.transform !== "none" || early.size !== 22 || early.rule !== "0px" || early.color !== early.ink) bad.push(`earlier release: ${JSON.stringify(early)}`);

    // The release on offer's notes, which lead the page (#50168), read as the installed one's do: the same headline,
    // lead, steps and ink.
    const desk = await app.run(`(location.hash = ${JSON.stringify(PAGE)}, true)`).then(() => app.until(`(${headLook})?.text === ${JSON.stringify(HEADLINE)}`, 15_000)).then(() => app.run(headLook));
    await app.run(`__pill.fleet.fixture({ state: "available" })`);
    await app.until(`!!document.querySelector('.us-page .upr .pfn-t')`, 15_000);
    for (const m of ["ink", "paper"]) {
      await app.run(swapMode(m));
      await new Promise((r) => setTimeout(r, 150));
      const notes = await app.run(`(() => {
        const n = document.querySelector('.us-page .upr');
        const probe = (v) => { const s = document.createElement('span'); s.style.color = 'var(' + v + ')'; n.append(s); const c = getComputedStyle(s).color; s.remove(); return c; };
        const st = (sel) => { const e = n.querySelector(sel); if (!e) return null; const s = getComputedStyle(e); return { size: parseFloat(s.fontSize), weight: Number(s.fontWeight), color: s.color }; };
        const at = (sel) => n.querySelector(sel).getBoundingClientRect();
        return {
          ink: probe('--u-text'), ink2: probe('--u-text-2'), t: st('.pfn-t'), p: st('.pfn-p'), h: st('.pfn-h'), b: st('.pfn-l b'), s: st('.pfn-l span'),
          titleToLead: Math.round(at('.pfn-p').top - at('.pfn-t').bottom), leadToNext: Math.round(at('.pfn-h').top - at('.pfn-p').bottom),
          itemGap: parseFloat(getComputedStyle(n.querySelector('.upnb > .pfn-l')).rowGap), eyebrow: getComputedStyle(n.querySelector('.pfn-h')).textTransform,
        };
      })()`);
      console.log(`release notes ${m}: ${JSON.stringify(notes)}`);
      if (!notes.t || notes.t.size !== desk.size || notes.t.color !== notes.ink) bad.push(`release notes ${m}: the headline ${JSON.stringify(notes.t)} vs What's new's ${desk.size}px in ${notes.ink}`);
      if (notes.p.size !== desk.leadSize) bad.push(`release notes ${m}: the lead ${notes.p.size}px vs What's new's ${desk.leadSize}`);
      for (const [k, want] of [["titleToLead", desk.titleToLead], ["leadToNext", desk.leadToList], ["itemGap", desk.itemGap]]) if (Math.abs(notes[k] - want) > 1) bad.push(`release notes ${m}: ${k} ${notes[k]}, What's new's ${want}`);
      if (notes.h.size !== 11.5 || notes.eyebrow !== "uppercase") bad.push(`release notes ${m}: "Highlights" ${notes.h.size}px ${notes.eyebrow}, not the page's eyebrow`);
      for (const k of ["p", "b"]) if (notes[k] && notes[k].color !== notes.ink) bad.push(`release notes ${m}: .${k} in ${notes[k].color}, not ${notes.ink}`);
      for (const k of ["h", "s"]) if (notes[k] && notes[k].color !== notes.ink2) bad.push(`release notes ${m}: .${k} in ${notes[k].color}, not ${notes.ink2}`);
    }
    await app.run(swapMode("ink"));

    // The offered release's headline and the installed one's are one headline: when an update ends with the notes open
    // the one takes the other's place (#50168), so neither its type nor where it starts may move, on either frame. (Only
    // how far down it stands does: the release on offer's facts come first.)
    for (const [frame, width, height, finger] of [["desk", 1440, 900, false], ["phone", 390, 844, true]]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: finger, maxTouchPoints: finger ? 5 : 1 });
      await app.until(`document.documentElement.dataset.uAt === ${JSON.stringify(frame)} && !!${headline(OFFERED)}`, 10_000);
      const { top: under, ...offered } = await app.run(headline(OFFERED));
      await app.run(`__pill.fleet.clear()`);
      await app.until(`!!${headline(INSTALLED)}`, 15_000);
      const { top: first, ...installed } = await app.run(headline(INSTALLED));
      if (!(under > first)) bad.push(`${frame}: the offered release's headline ${under}px down, over its facts`);
      console.log(`one headline, ${frame}: ${JSON.stringify({ offered, installed })}`);
      if (JSON.stringify(offered) !== JSON.stringify(installed)) bad.push(`${frame}: the offered release's headline ${JSON.stringify(offered)}, the installed one's ${JSON.stringify(installed)}`);
      await app.run(`__pill.fleet.fixture({ state: "available" })`);
    }
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await app.until(`document.documentElement.dataset.uAt === 'desk'`, 10_000);
    await app.run(`__pill.fleet.clear()`);

    // The sheet tells it in the same voices, its headline a step over the sheet's own title.
    await app.run(`(__pill.openWhatsNew(${JSON.stringify(TITLED)}), true)`);
    await app.until(`document.querySelector('${SHEET} .wnx-h')?.textContent === ${JSON.stringify(HEADLINE)}`, 10_000);
    const sheet = await app.run(`(() => {
      const d = document.querySelector('${SHEET}'), q = (s) => d.querySelector(s), px = (s) => parseFloat(getComputedStyle(q(s)).fontSize);
      return { title: px('.u-sheet-h > h2'), head: px('.wnx-h'), lead: px('.wnx-sum'), item: px('.wnx-is b'), headToLead: Math.round(q('.wnx-sum').getBoundingClientRect().top - q('.wnx-h').getBoundingClientRect().bottom) };
    })()`);
    console.log(`what's new sheet: ${JSON.stringify(sheet)}`);
    if (sheet.head !== 20 || !(sheet.head > sheet.title) || sheet.lead !== desk.leadSize || sheet.item !== desk.itemSize || Math.abs(sheet.headToLead - desk.titleToLead) > 1) bad.push(`the sheet: ${JSON.stringify(sheet)}`);
    await app.run(`document.querySelector('${SHEET} .wnx-ok').click()`);
    await app.run(realFetch);
    assert.deepEqual(bad, [], bad.join("\n"));
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------ its follow-ups (#53568, m1 to m5)

test("the headline's two sizes stand by the other type tokens, so the sheet never falls back to its own title's size", () => {
  const src = new URL("../src/", import.meta.url);
  const css = readdirSync(src, { recursive: true }).filter((f) => f.endsWith(".css")).map((f) => [f.replaceAll("\\", "/"), readFileSync(new URL(f, src), "utf8")]);
  const says = css.filter(([, text]) => /--upn-title(?:-s)?\s*:/.test(text)).map(([f]) => f);
  assert.deepEqual(says, ["design/unified.css"]);
  assert.match(css.find(([f]) => f === "shell/sync.css")[1], /\.wnx-h\{[^}]*font:var\(--upn-title-s\);/);
});

/** Headlines of hyphenated words, which a phone's measure would part at a hyphen. */
const HYPHENED = "Full-color integration logos, multi-thread Deliverables, one-tap sign-in and built-in add-on updates";
const HYPHENED_FEED = { schema: 1, channel: "stable", current_version: "1.6.0", releases: [release("1.6.0", { title: HYPHENED, highlights: [item("logos", "Logos", "In color.")] }), release("1.5.0", { title: HYPHENED })] };
/** A release's title where it is listed: the page's "Earlier updates", under what runs or under the release on offer, and the sheet's. */
const EARLIER_ROW = `section.us-sec[data-sec-name="Earlier updates"] .us-row-s`;
const EARLIER_FOLD = `${SHEET} details.wnx-s:has(.wnx-ers)`;

/**
 * A headline's hyphenated words as drawn: those parted at their hyphen (`split`), those that would be without the word
 * joiners (`bare`, the same element with them taken out and put back), what one joiner adds to a word's width, and how
 * far the headline's height is off whole lines (a joiner drawn in another face must not stretch one).
 */
const hyphenLook = (sel) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const WJ = '\\u2060';
  const nodes = [];
  for (const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); w.nextNode(); ) nodes.push(w.currentNode);
  const parted = () => {
    const chars = nodes.flatMap((n) => [...n.data].map((ch, i) => ({ n, i, ch }))).filter((c) => c.ch !== WJ);
    const top = ({ n, i }) => { const g = document.createRange(); g.setStart(n, i); g.setEnd(n, i + 1); return g.getBoundingClientRect().top; };
    const out = [];
    chars.forEach((c, k) => {
      const next = chars[k + 1];
      if (c.ch === '-' && next && /\\S/.test(next.ch) && Math.abs(top(c) - top(next)) > 2) out.push(chars.slice(Math.max(0, k - 5), k + 6).map((x) => x.ch).join(''));
    });
    return out;
  };
  const was = nodes.map((n) => n.data);
  const split = parted();
  nodes.forEach((n) => (n.data = n.data.replaceAll(WJ, '')));
  const bare = parted();
  nodes.forEach((n, i) => (n.data = was[i]));
  const wide = (t) => { const s = document.createElement('span'); s.style.cssText = 'position:absolute;white-space:nowrap'; s.textContent = t; el.append(s); const w = s.getBoundingClientRect().width; s.remove(); return w; };
  const h = el.getBoundingClientRect().height, type = getComputedStyle(el), line = parseFloat(type.lineHeight);
  // Its longhands: the font shorthand reads empty where one of them has no place in it.
  return { joiners: was.join('').split(WJ).length - 1, split, bare, adds: wide('multi-' + WJ + 'thread') - wide('multi-thread'), off: Math.abs(h - Math.round(h / line) * line), lines: Math.round(h / line), face: document.fonts.check([type.fontWeight, type.fontSize, type.fontFamily].join(' ')) };
})()`;

/**
 * Every surface's headline, and the titles under its "Earlier updates" (the sheet's opened), over a phone's widths and a
 * tablet's: no word parted at its hyphen, at any of them.
 */
async function hyphensHold(engine, { run, until, size }) {
  const bad = [];
  await run(standIn(HYPHENED_FEED));
  const surfaces = [
    ["the page", { headline: INSTALLED, "earlier updates": `.us-page .upw-head ~ ${EARLIER_ROW}` }, `(location.hash = ${JSON.stringify(PAGE)}, true)`, `(location.hash = '#/settings/updates', true)`],
    ["the release on offer", { headline: OFFERED, "earlier updates": `.us-page .upr ~ ${EARLIER_ROW}` }, `(async () => { await __pill.fleet.fixture({ state: "available", notes: ${JSON.stringify(`## ${HYPHENED}\n\nWhat it brings.\n\n- **Logos**: In color.`)} }); location.hash = ${JSON.stringify(PAGE)}; return true; })()`, `(async () => { await __pill.fleet.clear(); location.hash = '#/settings/updates'; return true; })()`],
    ["the sheet", { headline: `${SHEET} .wnx-h`, "earlier updates": `${EARLIER_FOLD} .wnx-ert` }, `(__pill.openWhatsNew(${JSON.stringify(HYPHENED_FEED)}), true)`, `(document.querySelector('${SHEET} .wnx-ok').click(), true)`],
  ];
  for (const [name, titles, open, close] of surfaces) {
    const sels = Object.values(titles);
    const drawn = `${JSON.stringify(sels)}.every((s) => document.querySelector(s)?.textContent.replaceAll('\u2060', '') === ${JSON.stringify(HYPHENED)})`;
    await run(open);
    await until(drawn, 15_000);
    await run(`document.fonts.ready.then(() => true)`);
    const parts = Object.fromEntries(Object.keys(titles).map((t) => [t, []]));
    for (const width of [320, 330, 340, 350, 360, 370, 380, 390, 400, 410, 420, 430, 744, 834]) {
      await size(width, width < 600 ? 844 : 1112);
      await until(`innerWidth === ${width} && document.documentElement.dataset.uAt === ${JSON.stringify(width < 600 ? "phone" : "desk")} && ${drawn}`, 10_000);
      // The sheet's part is opened at each width: a frame that draws the sheet anew folds it again.
      await run(`(document.querySelectorAll(${JSON.stringify(EARLIER_FOLD)}).forEach((d) => (d.open = true)), true)`);
      await run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
      for (const [title, sel] of Object.entries(titles)) {
        const k = await run(hyphenLook(sel));
        const at = `${engine}, ${name}, ${title} at ${width}`;
        parts[title].push(...k.bare);
        // Folded away, nothing of it could part.
        if (!(k.lines >= 1)) bad.push(`${at}: not on screen`);
        if (k.joiners !== 6) bad.push(`${at}: ${k.joiners} joiners, want one after each of the 6 hyphens`);
        if (k.split.length) bad.push(`${at}: parted at a hyphen: ${JSON.stringify(k.split)}`);
        if (Math.abs(k.adds) > 1) bad.push(`${at}: a joiner adds ${k.adds}px to its word: something is drawn for it`);
        if (k.off > 1) bad.push(`${at}: ${k.off}px off whole lines`);
        if (!k.face) bad.push(`${at}: its face is not loaded`);
      }
    }
    console.log(`hyphens, ${engine}, ${name}: ${JSON.stringify({ withoutJoiners: parts })}`);
    // Else nothing was shown: these widths would part none of its words with no joiner either.
    for (const [title, parted] of Object.entries(parts)) if (!parted.length) bad.push(`${engine}, ${name}, ${title}: no width here parts a word even without the joiners`);
    await run(close);
    await until(`!${JSON.stringify(sels)}.some((s) => document.querySelector(s))`, 10_000);
  }
  return bad;
}

const WEBKIT = process.env.PILL_WEBKIT === "1";
test(`a release's title never parts a word at its hyphen, as the headline or under "Earlier updates", on the page, a release on offer and the sheet${WEBKIT ? ", in Chrome and in WebKit" : ""}`, async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await home(app);
    const bad = await hyphensHold("Chrome", { run: app.run, until: app.until, size: (width, height) => app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width < 600 }) });
    // Safari's engine (the iPad, the iPhone, the apps): the shipped face has no glyph for the joiner, so each engine
    // draws it its own way. `npx playwright-core install --with-deps webkit`, then PILL_WEBKIT=1.
    if (WEBKIT) {
      const { webkit } = await import("playwright-core");
      const browser = await webkit.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 834, height: 1112 }, deviceScaleFactor: 2, hasTouch: true });
        await page.addInitScript("globalThis.__PILL_TEST__ = true;");
        await page.goto(`http://127.0.0.1:${app.port}/`);
        const run = (expr) => page.evaluate(expr);
        const until = (expr, ms) => page.waitForFunction(expr, null, { timeout: ms, polling: 50 });
        await until(`typeof __pill !== 'undefined' && !!__pill.the().status?.member && __pill.the().status.caughtUp`, 45_000);
        bad.push(...(await hyphensHold(`WebKit ${browser.version()}`, { run, until, size: (width, height) => page.setViewportSize({ width, height }) })));
      } finally {
        await browser.close();
      }
    }
    assert.deepEqual(bad, [], bad.join("\n"));
  } finally {
    await app.close();
  }
});

test("notes with no summary keep one step from headline to highlights everywhere; notes that start with a heading have no room over it; an opened part's items stand flush, 12 apart", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await home(app);
    const items = [item("one", "One", "First."), item("two", "Two", "Second.")];
    const feed = { schema: 1, channel: "stable", current_version: "1.6.0", releases: [release("1.6.0", { title: "Calmer threads", summary: "", highlights: items, sections: [{ id: "fixes", title: "Fixes", items: items.map((i) => ({ ...i, id: `f-${i.id}`, title: `${i.title} fixed` })) }] })] };
    await app.run(standIn(feed));
    const gap = (over, under) => `(() => { const a = document.querySelector(${JSON.stringify(over)}), b = document.querySelector(${JSON.stringify(under)}); return a && b ? Math.round(b.getBoundingClientRect().top - a.getBoundingClientRect().bottom) : null; })()`;
    const offer = (notes) => app.run(`(async () => { await __pill.fleet.fixture({ state: "available", notes: ${JSON.stringify(notes)} }); return true; })()`);
    const list = "- **One**: First.\n- **Two**: Second.";
    for (const [frame, width, height] of [["desk", 1440, 900], ["phone", 390, 844]]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: frame === "phone" });
      await app.until(`document.documentElement.dataset.uAt === '${frame}'`, 10_000);
      const got = {};
      await app.run(`(location.hash = ${JSON.stringify(PAGE)}, true)`);
      await app.until(`document.querySelector(${JSON.stringify(INSTALLED)})?.textContent === 'Calmer threads' && !document.querySelector('.us-page .us-lead')`, 15_000);
      got.page = await app.run(gap(INSTALLED, ".us-page .upw-head > .upw-is"));
      await app.run(`(document.querySelector('.us-page details.upw-c').open = true, true)`);
      const fold = await app.run(`(() => { const d = document.querySelector('.us-page details.upw-c'), x = (s) => Math.round(d.querySelector(s).getBoundingClientRect().left); return { flush: x('.pfn-gt') === x('.upw-is > li > b'), gap: getComputedStyle(d.querySelector('.upw-is')).rowGap }; })()`);
      assert.deepEqual(fold, { flush: true, gap: "12px" }, `${frame}: an opened part`);

      await offer(`## Calmer threads\n\n${list}`);
      await app.until(`!!document.querySelector('.us-page .upr .pfn-t + .pfn-l')`, 10_000);
      got.offered = await app.run(gap(OFFERED, ".us-page .upr .pfn-t + .pfn-l"));

      await offer(`### Highlights\n\n${list}\n\n### Fixes\n\n${list}\n\n<details>\n<summary>More</summary>\n\n### Inside\n\n${list}\n\n</details>`);
      await app.until(`document.querySelector('.us-page .upr .upnb')?.firstElementChild?.matches('.pfn-h')`, 10_000);
      const heads = await app.run(`(() => { const n = document.querySelector('.us-page .upr .upnb'), h = n.querySelectorAll(':scope > .pfn-h'); return { over: Math.round(h[0].getBoundingClientRect().top - n.getBoundingClientRect().top), next: Math.round(h[1].getBoundingClientRect().top - h[1].previousElementSibling.getBoundingClientRect().bottom), inside: getComputedStyle(n.querySelector('.pfn-gb > .pfn-h')).marginTop }; })()`);
      assert.deepEqual(heads, { over: 0, next: 24, inside: "0px" }, `${frame}: the headings' room`);
      await app.run(`(async () => { await __pill.fleet.clear(); return true; })()`);

      await app.run(`(__pill.openWhatsNew(${JSON.stringify(feed)}), true)`);
      await app.until(`!!document.querySelector('${SHEET} .wnx-h + .wnx-is')`, 10_000);
      got.sheet = await app.run(gap(`${SHEET} .wnx-h`, `${SHEET} .wnx-h + .wnx-is`));
      await app.run(`(document.querySelector('${SHEET} .wnx-ok').click(), true)`);
      await app.until(gone, 10_000);
      await app.run(`(location.hash = '#/settings/updates', true)`);
      assert.deepEqual(got, { page: 16, offered: 16, sheet: 16 }, `${frame}: from the headline to its highlights`);
    }
  } finally {
    await app.close();
  }
});
