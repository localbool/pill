// The Deliverable chips in Safari's engine (Playwright WebKit), for waves/active #38404 (review #38775 P2-2): the probe
// deliverables-chip-geometry.test.mjs measures in Chrome (deliverables-chip-probe.mjs), built the same way, measured
// by the same checks, under a finger, on an iPad upright (834 by 1194) and a phone (390 by 844), in Dark, Light and
// right to left:
//
//   - `Whole file`, `Region ×`, `Pin ×` and a long name cut by its ellipsis paint a 28px face (the Steer bar and its
//     `1 note` are gone, #38561);
//   - `Whole file`'s face, read from WebKit's own shot, 28px through its middle with round 14px ends;
//   - a chip's × a 44 by 44 press inside its pill, its mark 10px from the chip's end, every point of its square its own,
//     a PDF's wrapped hint below it (under a long name and under `Region ×`, the iPad's wrapped); nothing meets a field;
//   - a finger's tap 6px above the face, on the ×'s square, goes back to `Whole file`;
//   - on the iPad, a note's pin (adapters.css `.dla-pin`, the probe's pinsProbe, as the iPad's surface and a phone's) a 44 by 44 press on its 22px number and on a small box,
//     its reach painting nothing, and a tap on a painted number or box its own note's where notes stand close (two
//     18px lines, two points 16px apart), left to right and right to left.
//
// Playwright's WebKit on Linux, with no mobile userAgent (as here), says it is under no pointer it knows: `report.native`
// is `{coarse:false, fine:false, hover:false}`, whatever `hasTouch`/`isMobile` the context asks for. So the app's CSS is
// built as a finger's engine reads it (serveProbe's `forceCoarse`, `rewriteMediaForCoarse`: every pointer and hover
// feature answered as a finger's, wherever in a media query it stands), and the page's matchMedia answers as a
// finger's (`FINGER`: the same evaluator, FINGER_MEDIA_SOURCE, run in the page: a boolean where a finger decides,
// WebKit asked only what is left, a width), as an iPad's WebKit reads them. What WebKit itself said is in report.json.
//
// Shots: webkit-{whole,region,pdf-long,pdf-region}-{tablet,phone}-{dark,light}.png. Exit 0: every check passed; 1: one
// failed; 2: it could not start (no Playwright, no WebKit).
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/webkit-qa/chip-geometry.mjs --out <dir>

import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DRAFT, FINGER_MEDIA_SOURCE, MEASURE, PIN_HITS, SETTLED, faceProfile, faceShot, holdsPinHits, holds, holdsFace, near, pinsProbe, serveProbe, WORDS } from "../deliverables-chip-probe.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const OUT = resolve(arg("out", join(tmpdir(), "pill-webkit-chips")));
mkdirSync(OUT, { recursive: true });

const report = { browser: null, native: null, forced: null, reach: null, checks: [], measures: [], faces: [], errors: [] };
const check = (name, fn) => {
  try {
    fn();
    report.checks.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (e) {
    report.checks.push({ name, ok: false, detail: String(e?.message ?? e).slice(0, 1500) });
    console.log(`FAIL ${name} ${String(e?.message ?? e).slice(0, 600)}`);
  }
};
const done = (code) => {
  writeFileSync(join(OUT, "report.json"), J(report, null, 1));
  const failed = report.checks.filter((c) => !c.ok).length;
  console.log(`WEBKIT_CHIPS ${failed ? "FAIL" : code === 0 ? "PASS" : "ERROR"} checks=${report.checks.length} failed=${failed} out=${OUT}`);
  process.exit(failed ? 1 : code);
};

/**
 * A finger's matchMedia, as an iPad's WebKit answers: coarse, no hover, wherever in the query a pointer or hover
 * feature stands (`not (pointer:coarse)` false; `(max-width:600px) and (pointer:coarse)` WebKit's own answer to
 * `(max-width:600px)`). The probe's evaluator itself, run in the page. What WebKit itself said is kept.
 */
const FINGER = `(() => {
  const own = window.matchMedia.bind(window);
  window.__native = { coarse: own("(pointer: coarse)").matches, fine: own("(pointer: fine)").matches, hover: own("(hover: hover)").matches };
  const finger = (${FINGER_MEDIA_SOURCE})();
  window.matchMedia = (q) => {
    const s = String(q);
    if (!finger.NAMES.test(s)) return own(q);
    const left = finger.mediaList(s);
    if (left !== "all" && left !== "not all") return own(left);
    const m = own(q);
    return { matches: left === "all", media: m.media, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false };
  };
})();`;

const DEVICES = [
  { name: "tablet", width: 834, height: 1194, placement: "fullpage" },
  { name: "phone", width: 390, height: 844, placement: "mobile" },
];
const MODES = [
  { name: "dark", mode: "ink", theme: "dark", dir: "ltr" },
  { name: "light", mode: "paper", theme: "light", dir: "ltr" },
  { name: "rtl", mode: "ink", theme: "dark", dir: "rtl" },
];

let pw;
try {
  const dir = process.env.PLAYWRIGHT_DIR;
  pw = dir ? createRequire(join(resolve(dir), "package.json"))("playwright") : await import("playwright");
} catch (e) {
  report.errors.push(`no Playwright: ${String(e?.message ?? e).slice(0, 300)}`);
  done(2);
}

const served = await serveProbe({ forceCoarse: true });
report.forced = served.forced;
let browser;
try {
  browser = await pw.webkit.launch();
} catch (e) {
  report.errors.push(`WebKit did not start: ${String(e?.message ?? e).slice(0, 600)}`);
  await served.close();
  done(2);
}
report.browser = `WebKit ${browser.version()} (Playwright)`;
console.log(`${report.browser}; forced ${J(served.forced)}`);

try {
  for (const d of DEVICES) {
    for (const m of MODES) {
      const ctx = await browser.newContext({ viewport: { width: d.width, height: d.height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: m.theme });
      await ctx.addInitScript(FINGER);
      const page = await ctx.newPage();
      page.on("pageerror", (e) => report.errors.push(`${d.name} ${m.name}: page error: ${String(e?.message ?? e).slice(0, 400)}`));
      await page.goto(served.url);
      await page.waitForFunction("window.__ready === true", null, { timeout: 30_000 });
      report.native ??= await page.evaluate("window.__native");
      await page.evaluate(`(document.documentElement.dataset.mode = ${J(m.mode)}, document.documentElement.dir = ${J(m.dir)}, true)`);
      const run = (e) => page.evaluate(e);
      const until = (e, ms = 15_000) => page.waitForFunction(e, null, { timeout: ms });
      const mount = (o) => run(`(window.__m?.dispose(), window.__m = __t.mount(${J({ placement: d.placement, theme: m.theme, notes: [DRAFT], ...o })}), true)`);
      const at = (state) => `${d.name} ${m.name} ${state}`;
      const measure = async (state) => {
        await sleep(300);
        await until(SETTLED, 5_000).catch(() => report.errors.push(`${at(state)}: still moving after 5s`));
        const got = await run(MEASURE);
        report.measures.push({ at: at(state), got });
        check(`${at(state)}: every chip 28px, its × a 44 square inside it, nothing met`, () => holds(got, at(state)));
        return got;
      };
      const snap = async (state) => {
        if (m.name !== "rtl") await page.screenshot({ path: join(OUT, `webkit-${state}-${d.name}-${m.name}.png`), animations: "disabled" });
      };
      const targetText = `document.querySelector(".dlv-compose-at .dlv-target .dlv-chip-text")?.textContent.trim()`;
      try {
        await mount({ notesOpen: true });
        await until(`!!document.querySelector(".dlv-compose-at .dlv-target")`);
        const whole = await measure("whole");
        const target = whole.chips.find((c) => c.where === "notes");
        check(`${at("whole")}: Whole file, no ×`, () => {
          if (target?.text !== "Whole file" || target.x) throw new Error(J(target));
        });
        const fs = faceShot(target);
        const face = faceProfile(await page.screenshot({ clip: { x: fs.clip.l, y: fs.clip.t, width: fs.clip.w, height: fs.clip.h }, animations: "disabled" }), fs.at);
        report.faces.push({ at: at("whole"), face });
        check(`${at("whole")}: Whole file's face as WebKit paints it, 28px with round ends`, () => holdsFace(face, at("whole")));
        await snap("whole");

        await run(`(document.querySelector(".t-region").click(), true)`);
        await until(`${targetText} === ${J(WORDS.region)}`);
        const region = await measure("region");
        const rt = region.chips.find((c) => c.where === "notes");
        check(`${at("region")}: Region × is Whole file's height, its mark 10px from the end`, () => {
          if (!rt?.x || !near(rt.faceH, target.faceH, 0.5) || !near(rt.iconFromEnd, 10, 0.5)) throw new Error(J(rt));
        });
        await snap("region");

        // How far above its own box WebKit takes a press as the note field's (observed, for the record).
        report.reach ??= {};
        report.reach[at("region")] = await run(`(() => { const t = document.querySelector(".dlv-notes-field textarea"); if (!t) return null; const r = t.getBoundingClientRect(); const x = r.left + Math.min(40, r.width / 2); let first = null; for (let d = 4; d >= 0; d -= 0.25) { const h = document.elementFromPoint(x, r.top - d); if (h === t || t.contains(h)) { first = d; break; } } return { top: r.top, takenFrom: first }; })()`);
        await run(`(document.querySelector(".t-pin").click(), true)`);
        await until(`${targetText} === ${J(WORDS.pin)}`);
        await measure("pin");

        // A finger's tap 6px above the face, where only the ×'s 44 square reaches.
        const p = await run(`(() => { const el = document.querySelector(".dlv-compose-at .dlv-target > .dlv-chip-x"); const x = el.getBoundingClientRect(); const c = el.closest(".dlv-chip").getBoundingClientRect(); return { x: x.left + x.width / 2, y: c.top - 6 }; })()`);
        await page.touchscreen.tap(p.x, p.y);
        const back = await until(`${targetText} === "Whole file"`, 5_000).then(() => true, () => false);
        check(`${at("tap")}: a tap 6px above the face lets go, back to Whole file`, () => {
          if (!back) throw new Error("still anchored");
        });

        await mount({ notesOpen: true, kind: "pdf" });
        await until(`!!document.querySelector(".t-long") && !!document.querySelector(".dlv-compose-at .dlv-compose-hint")`);
        await run(`(document.querySelector(".t-long").click(), true)`);
        await until(`${targetText}?.startsWith("Storefront")`);
        const long = await measure("pdf-long");
        const lt = long.chips.find((c) => c.where === "notes");
        check(`${at("pdf-long")}: the long name (cut by its ellipsis on the iPad), the PDF's hint wrapped below the ×'s square`, () => {
          // Cut where the field is narrower than the name (the iPad's 320px Notes column), whole on a phone.
          if (lt?.text !== WORDS.long || (d.name === "tablet" && !lt.cut) || !long.hint?.wrapped || long.hint.box.t < lt.x.b - 0.5) throw new Error(J({ lt, hint: long.hint }));
        });
        await snap("pdf-long");

        // Region × with the PDF's hint: wrapped under the chip on the iPad (P2-1), and never reaching into the ×'s
        // square on either device (holds; checked here by name too, so the wrapped case cannot go unread).
        await run(`(document.querySelector(".t-region").click(), true)`);
        await until(`${targetText} === ${J(WORDS.region)}`);
        const regPdf = await measure("pdf-region");
        check(`${at("pdf-region")}: the PDF's hint beside Region × (wrapped under it on the iPad), clear of the ×'s square`, () => {
          if (!regPdf.hint || regPdf.hint.meetsX || (d.name === "tablet" && !regPdf.hint.wrapped)) throw new Error(J(regPdf.hint));
        });
        await snap("pdf-region");

        // A note's pins (the probe's pinsProbe), under WebKit's own hit testing: each lone one's 44 square its own, a
        // close neighbour's reach never over a painted number or box, the number painted 22 by 22 where it should stand.
        // On the iPad (the board is 770px wide), as the iPad's surface and as a phone's (`mobile`: its pins paint 22px).
        if (d.name === "tablet") {
          for (const placement of [null, "mobile"]) {
            const where = at(placement ? `pins-${placement}` : "pins");
            await run(pinsProbe(placement));
            await until(`!!document.querySelector(".t-pins .t-zpoint")`);
            await sleep(150);
            const pins = await run(PIN_HITS);
            report.pins ??= {};
            report.pins[where] = pins;
            check(`${where}: a note's pin a 44 by 44 press, a close neighbour never taking its tap, its number 22px`, () => {
              if (!pins.coarse) throw new Error("matchMedia says no finger");
              holdsPinHits(pins, where);
            });
            await run(`(document.querySelector(".t-pins")?.remove(), true)`);
          }
        }
      } catch (e) {
        check(`${at("run")}: the cell ran to its end`, () => {
          throw e;
        });
      }
      await ctx.close();
    }
  }
  check("the pages threw nothing", () => {
    if (report.errors.length) throw new Error(report.errors.join("\n"));
  });
} finally {
  await browser.close();
  await served.close();
}
done(0);
