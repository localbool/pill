// Pictures of what Settings → Integrations says of the program an integration runs (who makes it, its version), for the
// UI quality gate's Layer 3 (engineering/ui-quality-gate): at desktop (1440x900, a mouse), tablet (834x1194, a finger)
// and phone (390x844, a finger), in Ink (dark) and Paper (light), on the running app and its own hub.
//
//   1-comes-with-pill-<id>     "What runs" of a helper of Pill's own (Zoho Cliq): By Pill, Comes with Pill
//   2-own-install-<id>         "What runs" of a program the member installs (Tailscale, Google Cloud): Your own install
//   3-add-sheet-<id>           the Add sheet of one with no sign-in: KiCad (the same), FFmpeg (Homebrew's) and CoinGecko
//                              (a hosted server: its address and who runs it, no tool nor version)
//   4-pinned-<id>              "What runs" of a program of Pill's it downloads (Dia Browser, UK Legislation): Pinned, checked
//   5-homebrew-<id>            "What runs" of one Homebrew installs (FFmpeg): Homebrew or your own install
//
// Each picture is held to what it must say and must not, and to no words cut off. Exits 1 where one was not taken as asked.
//
//   CHROME=… node test/integrations-what-runs-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/what-runs-shots)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/what-runs-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const CHECKED = "The download is checked before it runs.";
const HELD = "Your own install";
const BREW = "Homebrew or your own install";
const notes = [];
const missed = [];
let taken = 0;

const RUNS = `document.getElementById('int-runs')?.closest('section')`;
const SHEET = `document.querySelector('.um-int-setup-sheet')`;
const PAGES = [
  { name: "1-comes-with-pill", id: "zoho-cliq", must: ["By Pill", "Comes with Pill"], never: [CHECKED, "Pinned", "pill-tech"] },
  { name: "2-own-install", id: "tailscale", must: ["By Tailscale", HELD], never: [CHECKED, "Pinned"] },
  { name: "2-own-install", id: "gcp", must: [HELD], never: [CHECKED, "Pinned"] },
  { name: "3-add-sheet", id: "kicad", sheet: true, must: ["by KiCad", HELD], never: [CHECKED, "Pinned", "Homebrew"] },
  { name: "3-add-sheet", id: "ffmpeg", sheet: true, must: ["by FFmpeg", BREW], never: [CHECKED, "Pinned"] },
  { name: "3-add-sheet", id: "coingecko", sheet: true, must: ["Server mcp.api.coingecko.com", "Run by CoinGecko", "Closed", "Pill cannot inspect it."], never: [CHECKED, "Pinned", "Tool", "Version"] },
  { name: "4-pinned", id: "dia", must: ["By Pill", "Pinned", CHECKED], never: [HELD, "pill-tech"] },
  { name: "4-pinned", id: "uk-legislation", must: ["By Pill", "Pinned", CHECKED], never: [HELD, "pill-tech"] },
  { name: "5-homebrew", id: "ffmpeg", must: ["By FFmpeg", BREW], never: [CHECKED, "Pinned"] },
];

/** The words in `part` that are cut off, with an ellipsis or by their box's edge. */
const CUT = (part) => `[...${part}.querySelectorAll('*')].filter((e) => e.childNodes.length && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && e.getClientRects().length && !e.closest('.u-sr') && getComputedStyle(e).overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim().slice(0, 60))`;

async function shot(app, p, tag) {
  const file = `${p.name}-${p.id}-${tag}.png`;
  const part = p.sheet ? SHEET : RUNS;
  try {
    await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [p.id] })} }), true)`);
    await app.until(`!!${RUNS} && /\\S/.test(document.querySelector('.us-page #us-t')?.textContent ?? '')`, 15_000);
    if (p.sheet) {
      await app.run(`document.querySelector('.us-page .um-int-intro .um-int-connect').click()`);
      await app.until(`!!${SHEET}`, 10_000);
    } else await app.run(`${RUNS}.scrollIntoView({ block: 'center' })`);
    await wait(500);
    const said = String(await app.run(`${part}.innerText`)).replace(/\s+/g, " ");
    const sideways = await app.run(`document.documentElement.scrollWidth - innerWidth`);
    const cut = await app.run(CUT(part));
    const version = await app.run(`(() => { const row = [...${part}.querySelectorAll('li, dl > div')].find((r) => /^Version/.test(r.innerText.trim())); const v = row?.querySelector('.us-row-v, dd'); if (!v) return null; const r = document.createRange(); r.selectNodeContents(v); return { words: Math.round(r.getBoundingClientRect().width), box: Math.round(v.getBoundingClientRect().width), lines: new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size }; })()`);
    await app.shot(join(out, file));
    taken++;
    const bad = [...p.must.filter((m) => !said.includes(m)).map((m) => `missing "${m}"`), ...p.never.filter((n) => said.includes(n)).map((n) => `says "${n}"`), ...(sideways > 0 ? [`sideways ${sideways}px`] : []), ...cut.map((w) => `cut off "${w}"`)];
    notes.push(`${file}: ${bad.length ? `FAIL ${bad.join("; ")}` : "ok"} · version ${J(version)} · ${said.slice(0, 400)}`);
    if (bad.length) missed.push(`${file}: ${bad.join("; ")}`);
  } catch (e) {
    missed.push(`${file}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    if (p.sheet) {
      await app.run(`(document.querySelector('.um-int-sheet .u-sheet-x')?.click(), true)`).catch(() => {});
      await app.until(`!${SHEET}`, 5_000).catch(() => {});
    }
  }
}

for (const [view, width, height, finger] of [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]]) {
  const app = await openApp({ width, height, plugins: true, hover: !finger });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode, word] of [["ink", "dark"], ["paper", "light"]]) {
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(300);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await wait(400);
      if ((await app.run(`matchMedia('(pointer: coarse)').matches`)) !== finger) missed.push(`${view}-${word}: the pointer is not the one asked for`);
      for (const p of PAGES) await shot(app, p, `${view}-${word}`);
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
