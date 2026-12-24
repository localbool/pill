// Pictures of a release's notes (waves/active #52217) on the real app, for the UI Quality Gate's visual audit and the
// owner's sign-off: the page What's new, an earlier release's page, What's new led by a release on offer (the same
// release, so the two compare word for word) and the sheet What's new; the same three with their folded parts open
// (`*-open`), with no summary (`*-bare`) and at their "Earlier updates" (`*-earlier`, the sheet's opened), and notes on
// offer that start with a heading (`notes-heading`); at the desktop (1440x900, a mouse), an iPad held either way
// (1194x834 and 834x1194, a finger) and a phone (390x844, a finger), each in Ink and Paper, at 2x.
// Not a test: a shot that fails is said and skipped, and the run exits 1 if any did.
// [ONLY=<pattern>] CHROME=… node test/update-notes-title-shots.mjs <folder> [<built app to serve instead of dist/>]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots");
const dist = process.argv[3] ? resolve(process.argv[3]) : "";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const item = (id, title, description) => ({ id, title, description });
// Redpill releases as the notes read: a headline of many words over a summary, four highlights and two parts; then one
// short enough for a line.
const LATEST = {
  version: "0.1.1-redpill.43",
  released_at: "2026-12-22",
  title: "Model speed tiers, 229 full-color integration logos, live WhatsApp QR setup, multi-thread Deliverables, and inline image notes",
  summary: "Pick how fast a model answers, connect WhatsApp by scanning a code, and keep one Deliverable open across every thread that works on it.",
  highlights: [
    item("speed", "Model speed tiers", "Choose Standard or Fast beside the model, for one thread or for a whole role."),
    item("logos", "Full-color integration logos", "All 229 built-in integrations carry their own mark, in Dark and in Light."),
    item("whatsapp", "Live WhatsApp QR setup", "The code refreshes in place until your phone has scanned it."),
    item("notes", "Notes on images", "Pin a comment to a spot on a picture, and the thread answers it there."),
  ],
  sections: [
    { id: "fixes", title: "Improvements & Fixes", items: [item("crash", "Sandbox crash", "Fixed a crash when a sandbox stops mid-turn."), item("reconnect", "Reconnect", "Machines come back on their own after an update.")] },
    { id: "agents", title: "Agents", items: [item("steer", "Steer a running turn", "Send a note to a turn while it works.")] },
  ],
};
const FEED = {
  schema: 1,
  channel: "redpill",
  current_version: LATEST.version,
  releases: [
    LATEST,
    {
      version: "0.1.1-redpill.41",
      released_at: "2026-12-21",
      title: "Side-by-side Deliverable revisions with full-screen drag-and-drop compare, one-tap pinning and multi-person notes",
      summary: "Open two revisions of a Deliverable next to each other.",
      highlights: [item("compare", "Compare revisions", "Two revisions side by side, changes marked."), item("pin", "Pin from a thread", "Pin a file as a Deliverable in one step.")],
      sections: [],
    },
  ],
};
/** The same release as the hub hands over one on offer: the Markdown `pill-release whats-new render` writes. */
const line = (i) => `- **${i.title}**: ${i.description}`;
const LIST = LATEST.highlights.map(line).join("\n");
const NOTES = [
  `## ${LATEST.title}`,
  `_v${LATEST.version} — ${LATEST.released_at}_`,
  LATEST.summary,
  "### Highlights",
  LIST,
  ...LATEST.sections.map((s) => `<details>\n<summary>${s.title.replace("&", "&amp;")}</summary>\n\n${s.items.map(line).join("\n")}\n\n</details>`),
].join("\n\n");
/** The same release told with no summary, as notes written by hand may be. */
const BARE = { ...FEED, releases: [{ ...LATEST, summary: "" }, ...FEED.releases.slice(1)] };
const standIn = (feed) => `(() => {
  const f = window.__fetchReal ?? window.fetch;
  window.__fetchReal = f;
  window.fetch = (u, o) => String(u?.url ?? u).endsWith('/whats-new.json')
    ? Promise.resolve(new Response(${J(J(feed))}, { status: 200, headers: { 'content-type': 'application/json' } }))
    : f(u, o);
  return true;
})()`;

const PAGE = "#/settings/updates/whats-new";
/** An element's words are the title's (its hyphens carry a word joiner, `releaseHeadline`). */
const SAYS = (el, t) => `${el}?.textContent.replaceAll('\\u2060', '') === ${J(t)}`;
const TITLE = (t) => SAYS("document.querySelector('.us-page .us-col > section.upw-head > .us-sec-h > h2')", t);
const SHEET = `document.querySelector('.u-sheet.wnx-sheet .wnx-h')`;
const offer = (notes) => `__pill.fleet.fixture({ state: "available", redpill: true, notes: ${J(notes)} })`;
const OFFERED = SAYS("document.querySelector('.us-page .upr .pfn-t')", LATEST.title);
const OK = `document.querySelector('.u-sheet.wnx-sheet .wnx-ok').click()`;
const EARLIER = `section.us-sec[data-sec-name="Earlier updates"]`;
const FOLD = ".u-sheet.wnx-sheet details.wnx-s:has(.wnx-ers)";
const unfold = (sel) => `document.querySelectorAll(${J(sel)}).forEach((d) => (d.open = true))`;
/**
 * Each surface: its address, the feed it reads (FEED), what it needs first, when it stands, what opens it, and what is
 * brought into view (else its top).
 */
const ROUTES = {
  latest: { hash: PAGE, ready: TITLE(FEED.releases[0].title) },
  earlier: { hash: `${PAGE}/${FEED.releases[1].version}`, ready: TITLE(FEED.releases[1].title) },
  // A release on offer: the page leads with it, its facts over its notes (waves/active #50168).
  notes: { hash: PAGE, before: offer(NOTES), ready: OFFERED, after: `__pill.fleet.clear()` },
  sheet: { hash: "#/settings/updates", before: `__pill.openWhatsNew(${J(FEED)})`, ready: SAYS(SHEET, LATEST.title), after: OK },
  "latest-open": { hash: PAGE, ready: TITLE(LATEST.title), open: unfold(".us-page details.upw-c"), show: ".us-page .upw-changes" },
  "notes-open": { hash: PAGE, before: offer(NOTES), ready: OFFERED, open: unfold(".us-page .upr details.pfn-g"), show: ".us-page .upr details.pfn-g", after: `__pill.fleet.clear()` },
  "sheet-open": { hash: "#/settings/updates", before: `__pill.openWhatsNew(${J(FEED)})`, ready: SAYS(SHEET, LATEST.title), open: unfold(".u-sheet.wnx-sheet .wnx-ss > details"), show: ".u-sheet.wnx-sheet .wnx-ss", after: OK },
  "latest-earlier": { hash: PAGE, ready: `${TITLE(LATEST.title)} && ${SAYS(`document.querySelector(${J(`.us-page .upw-head ~ ${EARLIER} .us-row-s`)})`, FEED.releases[1].title)}`, show: `.us-page ${EARLIER}` },
  "notes-earlier": { hash: PAGE, before: offer(NOTES), ready: `${OFFERED} && !!document.querySelector(${J(`.us-page .upr ~ ${EARLIER} .us-row-s`)})`, show: `.us-page ${EARLIER}`, after: `__pill.fleet.clear()` },
  "sheet-earlier": { hash: "#/settings/updates", before: `__pill.openWhatsNew(${J(FEED)})`, ready: SAYS(SHEET, LATEST.title), open: unfold(FOLD), show: `${FOLD} .wnx-ers`, after: OK },
  "latest-bare": { hash: PAGE, feed: BARE, ready: `${TITLE(LATEST.title)} && !document.querySelector('.us-page .us-lead')` },
  "notes-bare": { hash: PAGE, before: offer(`## ${LATEST.title}\n\n${LIST}`), ready: OFFERED, after: `__pill.fleet.clear()` },
  "sheet-bare": { hash: "#/settings/updates", before: `__pill.openWhatsNew(${J(BARE)})`, ready: SAYS(SHEET, LATEST.title), after: OK },
  "notes-heading": { hash: PAGE, before: offer(`### Highlights\n\n${LIST}`), ready: `!!document.querySelector('.us-page .upr .upnb > .pfn-h:first-child')`, after: `__pill.fleet.clear()` },
};
/** `ONLY`: a pattern the `<view>-<route>` pictures to take match (`ONLY='^phone.*-open$'`); left out, all of them. */
const ONLY = new RegExp(process.env.ONLY ?? "");
const VIEWS = [
  ["desktop-1440x900", 1440, 900, false],
  ["ipad-landscape-1194x834", 1194, 834, true],
  ["ipad-portrait-834x1194", 834, 1194, true],
  ["phone-390x844", 390, 844, true],
];

/**
 * An element brought to the middle of what scrolls it, and of that alone: `scrollIntoView` moves the frames round it that
 * only clip too, and a sheet's head then leaves the picture.
 */
const toMiddle = (sel) => `{
  const el = document.querySelector(${J(sel)});
  let box = el.parentElement;
  while (box && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
  if (box) { const a = el.getBoundingClientRect(), b = box.getBoundingClientRect(); box.scrollTop += a.top + a.height / 2 - b.top - b.height / 2; }
}`;

async function shoot(app, name) {
  await wait(400);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`shot ${name}`);
}

async function mode(app, m) {
  await app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);
  await wait(250);
}

let failed = 0;
for (const [view, width, height, finger] of VIEWS) {
  const routes = Object.keys(ROUTES).filter((route) => ONLY.test(`${view}-${route}`));
  if (!routes.length) continue;
  const app = await openApp({ width, height, hover: !finger, ...(dist ? { dist } : {}) });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.member`, 30_000);
    for (const route of routes) {
      const { hash, feed = FEED, before, ready, open, show, after } = ROUTES[route];
      const names = ["ink", "paper"].map((m) => [m, `${view}-${m === "ink" ? "dark" : "light"}-${route}`]);
      try {
        await app.run(standIn(feed));
        await app.run(`(location.hash = ${J(hash)}, true)`);
        if (before) await app.run(`(async () => { await ${before}; return true; })()`);
        await app.until(ready, 15_000);
        if (open) await app.run(`(${open}, true)`);
        for (const [m, name] of names) {
          await mode(app, m);
          await app.run(`(document.querySelectorAll('.u-toast-item .u-toast-x').forEach((b) => b.click()), true)`);
          await app.until(`!document.querySelector('.u-toast-item:not([data-leaving])')`, 5_000);
          await app.run(`(() => { for (let e = document.querySelector('.us-page .us-col'); e; e = e.parentElement) e.scrollTop = 0; document.activeElement?.blur?.(); ${show ? toMiddle(show) : ""} return true; })()`);
          await shoot(app, name);
        }
        if (after) await app.run(`(async () => { await ${after}; return true; })()`);
      } catch (e) {
        failed++;
        console.log(`failed ${view} ${route}: ${String(e.message).slice(0, 300)}`);
      }
      await app.run(`(location.hash = '#/settings/updates', true)`);
      await wait(300);
    }
  } finally {
    await app.close();
  }
}
console.log(failed ? `${failed} shots failed` : "all shots taken");
process.exit(failed ? 1 : 0);
