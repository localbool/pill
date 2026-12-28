// Pictures of what Settings → Integrations says of the program an integration runs (who makes it, its version), for the
// UI quality gate's Layer 3 (engineering/ui-quality-gate): at desktop (1440x900, a mouse), tablet (834x1194, a finger)
// and phone (390x844, a finger), in Ink (dark) and Paper (light), on the running app and its own hub.
//
//   1-comes-with-pill-<id>     "What runs" of a helper of Pill's own (Zoho Cliq): By Pill, Comes with Pill
//   2-own-install-<id>         "What runs" of a program the member installs (Tailscale, Google Cloud): Your own install
//   3-add-sheet-<id>           the Add sheet of one with no sign-in: KiCad (the same), FFmpeg (Homebrew's), CoinGecko and
//                              Kiwi (a hosted server: its address, never who runs it, no tool nor version, no sign-in kept)
//                              and, beside them, Notion (hosted, signed in to: where its sign-in is kept)
//   4-pinned-<id>              "What runs" of a program Pill downloads (Your Browser, UK Legislation): Pinned, checked
//   5-homebrew-<id>            "What runs" of one Homebrew installs (FFmpeg): Homebrew or your own install
//   6-connected-<id>           "What runs" of CoinGecko and Notion once connected: where the sign-in is kept, Notion alone
//   7-profile-<id>             the first section of a profile of each: Health for CoinGecko, Sign-in for Notion
//   8-disconnect-<id>          Disconnect's confirm on each one's page: Notion's sign-in goes from the hub, CoinGecko has none
//   9-remove-<id>              the confirm that removes each one's only profile: the same
//
// Each picture is held to what it must say and must not (in any case: headings are drawn in capitals on a wide page), and
// to no words cut off. Exits 1 where one was not taken as asked.
//
//   CHROME=… node test/integrations-what-runs-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/what-runs-shots)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cmd, openApp, rows } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/what-runs-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const CHECKED = "The download is checked before it runs.";
const HELD = "Your own install";
const BREW = "Homebrew or your own install";
/** A hosted server's row for the hub that keeps its sign-in: never where there is none. */
const KEPT = "Sign-in kept on";
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const notes = [];
const missed = [];
let taken = 0;

const RUNS = `document.getElementById('int-runs')?.closest('section')`;
const SIGN_IN = `document.getElementById('int-sign-in')?.closest('section')`;
const SHEET = `document.querySelector('.um-int-setup-sheet')`;
const CONFIRM = `document.querySelector('.u-confirm')`;
/** Disconnect, or Remove: the page's last action. */
const LEAVE = `[...document.querySelectorAll('.us-page .us-danger .u-btn.danger')].at(-1)`;
const PAGES = [
  { name: "1-comes-with-pill", id: "zoho-cliq", must: ["By Pill", "Comes with Pill"], never: [CHECKED, "Pinned", "pill-tech"] },
  { name: "2-own-install", id: "tailscale", must: ["By Tailscale", HELD], never: [CHECKED, "Pinned"] },
  { name: "2-own-install", id: "gcp", must: [HELD], never: [CHECKED, "Pinned"] },
  { name: "3-add-sheet", id: "kicad", sheet: true, must: ["by KiCad", HELD], never: [CHECKED, "Pinned", "Homebrew"] },
  { name: "3-add-sheet", id: "ffmpeg", sheet: true, must: ["by FFmpeg", BREW], never: [CHECKED, "Pinned"] },
  { name: "3-add-sheet", id: "coingecko", sheet: true, must: ["Server mcp.api.coingecko.com", "Source Pill cannot inspect it"], never: ["Run by", "Closed", CHECKED, "Pinned", "Tool", "Version", KEPT] },
  { name: "3-add-sheet", id: "kiwi", sheet: true, must: ["Server mcp.kiwi.com", "Source Pill cannot inspect it"], never: ["Run by", CHECKED, "Pinned", "Version", KEPT] },
  { name: "3-add-sheet", id: "notion", sheet: true, must: ["mcp.notion.com", KEPT, "This hub"], never: [CHECKED, "Pinned"] },
  { name: "4-pinned", id: "your-browser", must: ["By Tencent", "Pinned", CHECKED], never: [HELD, "pill-tech"] },
  { name: "4-pinned", id: "uk-legislation", must: ["By Pill", "Pinned", CHECKED], never: [HELD, "pill-tech"] },
  { name: "5-homebrew", id: "ffmpeg", must: ["By FFmpeg", BREW], never: [CHECKED, "Pinned"] },
];
/** Taken last, once `connect` has made each a profile: a page that is connected has no Add sheet to open. */
const CONNECTED = [
  { name: "6-connected", id: "coingecko", must: ["Server mcp.api.coingecko.com", "Source Pill cannot inspect it"], never: [KEPT] },
  { name: "6-connected", id: "notion", must: ["Server mcp.notion.com", KEPT, "This hub"], never: [] },
  { name: "7-profile", id: "coingecko", slug: "personal", must: ["Health", "Status Connected"], never: ["Sign-in", "Machine"] },
  { name: "7-profile", id: "notion", slug: "personal", must: ["Sign-in", "Status Connected", KEPT, "This hub"], never: ["Machine"] },
  { name: "8-disconnect", id: "coingecko", confirm: true, must: ["Disconnect CoinGecko?"], never: ["sign-in", "removed from"] },
  { name: "8-disconnect", id: "notion", confirm: true, must: ["Disconnect Notion?", "Its sign-in is removed from this hub."], never: ["gone"] },
  { name: "9-remove", id: "coingecko", slug: "personal", confirm: true, must: ["Disconnect CoinGecko?", "Personal is its only profile."], never: ["sign-in", "removed from"] },
  { name: "9-remove", id: "notion", slug: "personal", confirm: true, must: ["Disconnect Notion?", "Personal is its only profile. Its sign-in is removed from this hub."], never: ["gone"] },
];

/** CoinGecko (no sign-in) and Notion (one), each connected with a profile found signed in: nothing reaches either server. */
function connect(app, view) {
  const said = (what, a) => (!a || a.ok === false || a.result?.ok === false ? missed.push(`${view}: seed ${what}: ${J(a).slice(0, 300)}`) : 0);
  for (const id of ["coingecko", "notion"]) {
    for (const k of rows(app.hub, "integration_connection").filter((c) => c.integration_id === id)) cmd(app.hub, "integration.disconnect", { connection: k.id });
    said(id, cmd(app.hub, "integration.connect", { integration_id: id }));
    said(`${id}/personal`, cmd(app.hub, "integration.profile_add", { integration_id: id, name: "Personal", slug: "personal", capability_tier: "read_only" }));
  }
  const { refused } = signInSeeded(HUB, app.hub);
  if (refused.length) missed.push(`${view}: not signed in: ${refused.join("; ")}`);
}

/** The words in `part` that are cut off, with an ellipsis or by their box's edge. */
const CUT = (part) => `[...${part}.querySelectorAll('*')].filter((e) => e.childNodes.length && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && e.getClientRects().length && !e.closest('.u-sr, .sr') && getComputedStyle(e).overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim().slice(0, 60))`;

async function shot(app, p, tag) {
  const file = `${p.name}-${p.id}-${tag}.png`;
  const part = p.sheet ? SHEET : p.confirm ? CONFIRM : p.slug ? SIGN_IN : RUNS;
  try {
    await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: p.slug ? [p.id, p.slug] : [p.id] })} }), true)`);
    await app.until(`!!${p.slug ? SIGN_IN : RUNS} && /\\S/.test(document.querySelector('.us-page #us-t')?.textContent ?? '')`, 15_000);
    if (p.sheet) {
      await app.run(`document.querySelector('.us-page .um-int-intro .um-int-connect').click()`);
      await app.until(`!!${SHEET}`, 10_000);
    } else if (p.confirm) {
      await app.until(`!!${LEAVE}`, 10_000);
      await app.run(`(${LEAVE}.scrollIntoView({ block: 'center' }), ${LEAVE}.click(), true)`);
      await app.until(`!!${CONFIRM}?.querySelector('.u-sheet-b')`, 10_000);
    } else await app.run(`${part}.scrollIntoView({ block: 'center' })`);
    await wait(500);
    const said = String(await app.run(`${part}.innerText`)).replace(/\s+/g, " ");
    const sideways = await app.run(`document.documentElement.scrollWidth - innerWidth`);
    const cut = await app.run(CUT(part));
    const version = await app.run(`(() => { const row = [...${part}.querySelectorAll('li, dl > div')].find((r) => /^Version/.test(r.innerText.trim())); const v = row?.querySelector('.us-row-v, dd'); if (!v) return null; const r = document.createRange(); r.selectNodeContents(v); return { words: Math.round(r.getBoundingClientRect().width), box: Math.round(v.getBoundingClientRect().width), lines: new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size }; })()`);
    // From a confirm's title to what is under it: with no lead, never closed up nor left open.
    const gap = p.confirm ? await app.run(`(() => { const t = ${CONFIRM}.querySelector('.u-sheet-h > *').getBoundingClientRect(); const b = ${CONFIRM}.querySelector('.u-sheet-b > *').getBoundingClientRect(); return Math.round(b.top - t.bottom); })()`) : null;
    await app.shot(join(out, file));
    taken++;
    const says = (words) => said.toLowerCase().includes(words.toLowerCase());
    const bad = [...p.must.filter((m) => !says(m)).map((m) => `missing "${m}"`), ...p.never.filter(says).map((n) => `says "${n}"`), ...(sideways > 0 ? [`sideways ${sideways}px`] : []), ...cut.map((w) => `cut off "${w}"`)];
    notes.push(`${file}: ${bad.length ? `FAIL ${bad.join("; ")}` : "ok"} · ${p.confirm ? `gap ${gap}px` : `version ${J(version)}`} · ${said.slice(0, 400)}`);
    if (bad.length) missed.push(`${file}: ${bad.join("; ")}`);
  } catch (e) {
    missed.push(`${file}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    if (p.sheet) {
      await app.run(`(document.querySelector('.um-int-sheet .u-sheet-x')?.click(), true)`).catch(() => {});
      await app.until(`!${SHEET}`, 5_000).catch(() => {});
    }
    // Cancel, the confirm's first button: nothing is disconnected.
    if (p.confirm) {
      await app.run(`(${CONFIRM}?.querySelector('.u-sheet-f .u-btn')?.click(), true)`).catch(() => {});
      await app.until(`!${CONFIRM}`, 5_000).catch(() => {});
    }
  }
}

for (const [view, width, height, finger] of [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]]) {
  const app = await openApp({ width, height, plugins: true, hover: !finger });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [pages, mode, word] of [[PAGES, "ink", "dark"], [PAGES, "paper", "light"], [CONNECTED, "ink", "dark"], [CONNECTED, "paper", "light"]]) {
      if (pages === CONNECTED && mode === "ink") connect(app, view);
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(300);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await wait(400);
      if ((await app.run(`matchMedia('(pointer: coarse)').matches`)) !== finger) missed.push(`${view}-${word}: the pointer is not the one asked for`);
      for (const p of pages) await shot(app, p, `${view}-${word}`);
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}\n` : "\nevery picture as asked\n"}`);
console.log(notes.join("\n"));
console.log(`shots: ${taken} taken in ${out}`);
console.log(missed.length ? `shots: not as asked:\n  ${missed.join("\n  ")}` : "shots: every picture as asked");
process.exitCode = missed.length ? 1 : 0;
