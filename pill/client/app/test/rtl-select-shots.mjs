// Pictures of a Settings sheet's and a Models sheet's selects right to left (`dir="rtl"`), for looking at by eye: the
// UI quality gate's screenshot pack (engineering/ui-quality-gate, Layer 3) for itm_01MA9VA8YY2T7X4DETREA6YJ0B (#36738
// P2-1). General's "Who uses" sheet (detail-pages.css's `.us-page .stf .sel select`) and Models' custom Add a provider
// sheet (accounts.css's `.u-set-models .stf` select), at desktop (1440x900, a mouse), tablet (834x1194, a finger) and
// phone (390x844, a finger), in Ink and Paper. Beside each picture, what its selects measure: the words' room on each
// side and where the chevron sits, so "the chevron never over the words" is a number too. Not a test: it says what it
// could not reach and goes on, and exits 1 only when nothing at all was taken, a select's chevron sits on its words, or
// a finger's drawn words (`.sel-v`) do not start at the select's start edge.
//
//   CHROME=… node test/rtl-select-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const root = resolve(process.argv[2] ?? "rtl-select-shots");
mkdirSync(root, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["dark", "ink"],
  ["light", "paper"],
];

async function coarse(app, on) {
  await app.send("Emulation.setTouchEmulationEnabled", on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: on ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
}
async function at(app, view, mode, hash) {
  await coarse(app, view.finger);
  await app.send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 2, mobile: view.width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#${hash}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`(document.documentElement.dir = 'rtl', true)`);
}

/** Every select in the form: its words' room on each side, and its chevron's box against the select's. */
const measure = (form) => `(() => {
  const f = ${form};
  if (!f) return null;
  return [...f.querySelectorAll('.sel')].filter((s) => s.getClientRects().length).map((s) => {
    const sel = s.querySelector('select'), ic = s.querySelector('.ic');
    const r = sel.getBoundingClientRect(), i = ic?.getBoundingClientRect(), cs = getComputedStyle(sel);
    const pl = parseFloat(cs.paddingLeft), pr = parseFloat(cs.paddingRight);
    return {
      label: s.closest('.stfr')?.querySelector('.kl')?.textContent.trim() ?? '',
      direction: cs.direction,
      paddingLeft: pl,
      paddingRight: pr,
      chevronFromLeft: i ? Math.round((i.left - r.left) * 10) / 10 : null,
      chevronFromRight: i ? Math.round((r.right - i.right) * 10) / 10 : null,
      // Right to left the words start at the right (paddingRight) and end before the chevron's room (paddingLeft).
      chevronClearOfWords: i ? i.right <= r.left + pl + 0.5 : null,
      // Under a finger the words drawn are \`.sel-v\`'s: they start at the start edge (the right, right to left), never
      // flush left against the chevron on a pill wider than they are (#36738, itm_01MAA59Z).
      drawn: (() => {
        const v = s.querySelector(':scope > .sel-v');
        if (!v || !v.getClientRects().length || !v.firstChild) return null;
        const vs = getComputedStyle(v), vr = v.getBoundingClientRect(), range = document.createRange();
        range.selectNodeContents(v);
        const t = range.getBoundingClientRect();
        const start = vs.direction === 'rtl' ? vr.right - parseFloat(vs.paddingRight) : vr.left + parseFloat(vs.paddingLeft);
        const edge = vs.direction === 'rtl' ? t.right : t.left;
        return { textAlign: vs.textAlign, spare: Math.round(vr.width - t.width), fromStart: Math.round(Math.abs(edge - start) * 10) / 10, atStart: Math.abs(edge - start) <= 2 };
      })(),
    };
  });
})()`;

const SURFACES = [
  {
    name: "settings-who-uses",
    hash: "/settings/general",
    form: `document.querySelector('form[aria-label="Who uses GPU box"]')`,
    open: async (app) => {
      const row = `[...document.querySelectorAll('.us-page .us-rows > li')].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === 'GPU box')`;
      await app.until(`!!${row}?.querySelector('button.us-row')`, 20_000);
      await app.run(`${row}.querySelector('button.us-row').click(), true`);
    },
  },
  {
    name: "models-add-provider",
    hash: "/settings/models/provider/add",
    form: `document.querySelector('.acx-add form.stf')`,
    open: async (app) => {
      const custom = `[...document.querySelectorAll('.acx-add li.acx-preset')].find((li) => /Any base URL/.test(li.textContent)) ?? [...document.querySelectorAll('.acx-add li.acx-preset')].at(-1)`;
      await app.until(`!!(${custom})`, 20_000);
      await app.run(`(() => { const li = ${custom}; (li.querySelector('button, [role=button]') ?? li).click(); return true; })()`);
    },
  },
];

const app = await openApp();
const taken = [];
const missed = [];
const manifest = [];
try {
  cmd(app.hub, "resource.add", { name: "GPU box", at_once: 2 });
  for (const view of VIEWS)
    for (const [theme, mode] of MODES)
      for (const s of SURFACES) {
        const tag = `${s.name}-${view.name}-${theme}`;
        try {
          await at(app, view, mode, s.hash);
          await s.open(app);
          await app.until(`!!${s.form}?.querySelector('.sel select')`, 15_000);
          await app.run(`(document.documentElement.dir = 'rtl', ${s.form}.querySelector('.sel').scrollIntoView({ block: 'center' }), true)`);
          await wait(500);
          const selects = await app.run(measure(s.form));
          const file = join(root, `${tag}.png`);
          await app.shot(file);
          taken.push(file);
          manifest.push({ surface: s.name, viewport: `${view.name} ${view.width}x${view.height} ${view.finger ? "coarse" : "fine"}`, theme, file: `${tag}.png`, selects });
          console.log(`ok   ${tag} ${J(selects)}`);
        } catch (e) {
          missed.push(`${tag}: ${String(e.message ?? e).slice(0, 200)}`);
          console.log(`MISS ${tag}: ${String(e.message ?? e).slice(0, 200)}`);
        }
      }
} finally {
  await app.close?.();
}
writeFileSync(join(root, "manifest.json"), J({ taken: taken.length, missed, manifest }, null, 2));
const overlapping = manifest.flatMap((m) =>
  (m.selects ?? []).filter((x) => x.direction !== "rtl" || x.chevronClearOfWords === false || (x.drawn && (x.drawn.textAlign !== "start" || !x.drawn.atStart))).map((x) => `${m.file} ${x.label}`),
);
if (overlapping.length) console.log(`chevron on the words, words not at their start edge, or not right to left: ${overlapping.join(", ")}`);
console.log(`taken ${taken.length}, missed ${missed.length}`);
process.exit(taken.length && !overlapping.length ? 0 : 1);
