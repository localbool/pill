// Pictures of the row a swipe back lights in the list under it (board waves/active #80910), on the running app over the
// demo's hub, each in Ink (dark) and Paper (light):
// - phone 390x844 (a finger), left to right and right to left: a swipe back 55% of the way, then landed, from a
//   discussion and from a ranked, a Later, a settled and the Other outcome; one let go short, its discussion back;
// - phone on its side, 844x390, a 59px cutout at each end: the same from a discussion and a ranked outcome;
// - tablet 834x1194 (a finger) and desktop 1440x900 (a mouse): the discussion and the outcome beside the list, and the
//   list come back to, where nothing slides and no row is lit.
// What each shows is checked beside it: a fault is said at the end, and the script exits 1. Beside the pictures, a sheet
// of each size (`<size>.html`, and `<size>.png` of it), captioned.
//
//   CHROME=… node test/swipe-row-light-shots.mjs <folder> [phone] [landscape] [tablet] [desktop]      (all four, by default)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LIT, fidelityApp, inView, leftRows, openLeft, openLeftRows, showRow, sleep } from "./swipe-fidelity.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/swipe-row-light");
mkdirSync(out, { recursive: true });
const only = process.argv.slice(3);
const faults = [];
let count = 0;

/**
 * What a swipe back from there writes while it is under the finger: the pane, the list's parts and, from a discussion
 * (which has none of its own), the dock, each moved; and the app's own marks.
 */
const carried = (name, dir) => {
  const talk = name === "Discussion";
  return [
    ...[talk ? "th" : "main", "sh", "rail", "col", ...(talk ? ["u-dock"] : [])].map((part) => [part, "transform"]),
    ...["swbPeek", ...(talk ? ["swbDock"] : []), "swbActive", ...(dir === "rtl" ? ["swbRtl"] : [])].map((mark) => ["app", mark]),
  ];
};

for (const [size, label, wide] of [["phone", "Phone 390×844, touch", 230], ["landscape", "Phone on its side 844×390, touch, 59px cutouts", 560], ["tablet", "Tablet 834×1194, touch", 400], ["desktop", "Desktop 1440×900, mouse", 640]]) {
  if (only.length && !only.includes(size)) continue;
  const { app, v, load, touch, drag } = await fidelityApp(size);
  const taken = [];
  try {
    const world = leftRows(app);
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "Dark" : "Light";
      await load(`?mode=${mode}`);
      await app.run(`document.fonts.ready.then(() => true)`);
      const shot = async (group, name, caption, want) => {
        const got = await app.run(`({ lit: ${LIT}, plate: Math.round(document.querySelector('.u-swb-plate')?.getBoundingClientRect().left ?? 0), layers: __f.layers(), styles: __f.styles() })`);
        if (J(got) !== J(want)) faults.push(`${size} ${theme}, ${group}, ${caption}: ${J(got)}, not ${J(want)}`);
        const { data } = await app.send("Page.captureScreenshot", { format: "png" });
        const file = `${size}-${theme.toLowerCase()}-${name}.png`;
        writeFileSync(join(out, file), Buffer.from(data, "base64"));
        taken.push({ group: `${theme}, ${group}`, caption, data });
        count++;
        console.log(`SHOT ${file} ${J(got)}`);
      };
      const clean = { lit: [], plate: 0, layers: 0, styles: [] };
      const slug = (name) => name.toLowerCase().replaceAll(" ", "-");
      if (size === "phone" || size === "landscape") {
        const y = Math.round(v.h / 2);
        const far = Math.round(v.w * 0.55);
        for (const dir of ["ltr", "rtl"]) {
          const way = dir === "rtl" ? -1 : 1;
          const from = dir === "rtl" ? v.w - 6 : 6;
          const group = dir === "rtl" ? "right to left" : "left to right";
          await app.run(`(document.documentElement.dir = ${J(dir)}, ${size === "landscape" ? `['--u-safe-l', '--u-safe-r'].forEach((k) => document.documentElement.style.setProperty(k, '59px')), ` : ""}true)`);
          for (const [name, { id, place }] of Object.entries(world.opened)) {
            if (size === "landscape" && name !== "Discussion" && name !== "Ranked outcome") continue;
            for (const short of name === "Discussion" && size === "phone" ? [true, false] : [false]) {
              await openLeftRows(app, world);
              await showRow(app, id);
              await openLeft(app, place);
              await drag(from + way * far, { from, y });
              await sleep(250);
              if (!(await app.run(inView(id)))) faults.push(`${size} ${theme}, ${group}, ${name}: its row is out of view`);
              if (!short) await shot(group, `${dir}-${slug(name)}-1-swipe`, `${name}, 55% of the way`, { lit: [id], plate: way * far, layers: 4, styles: carried(name, dir) });
              else await drag(from + way * 40, { from: from + way * far, y, begin: false });
              if (short) await sleep(200);
              await touch("touchEnd");
              await app.until(`!__f.app().dataset.swbActive && __f.app().classList.contains('side') === ${!short}`, 4000);
              await sleep(600);
              await shot(group, `${dir}-${slug(name)}-${short ? "0-let-go-short" : "2-landed"}`, `${name}, ${short ? "let go short" : "landed"}`, clean);
            }
          }
        }
        await app.run(`(document.documentElement.dir = "ltr", true)`);
      } else {
        for (const name of ["Discussion", "Ranked outcome"]) {
          await app.run(`(__pill.go(${J(world.list)}), true)`);
          await sleep(900);
          await app.run(`(__pill.go(${J(world.opened[name].place)}), true)`);
          await sleep(1500);
          await shot("beside its list", `${slug(name)}-1-open`, `${name} open`, clean);
          await app.run(`(__pill.nav.back(), true)`);
          await sleep(1200);
          await shot("beside its list", `${slug(name)}-2-back`, `Back from ${name}`, clean);
        }
      }
    }
    const groups = [...new Set(taken.map((s) => s.group))];
    const html = `<!doctype html><meta charset="utf-8"><title>${label}</title><style>body{width:max-content;margin:0;padding:32px;background:#d9d9d3;color:#121311;font:500 14px/20px system-ui,sans-serif}h1{margin:0;font-size:22px;line-height:28px}h2{margin:28px 0 12px;font-size:17px;line-height:24px}section{display:flex;gap:16px}figure{flex:none;width:${wide}px;margin:0}img{display:block;width:${wide}px;border-radius:14px}figcaption{margin-top:8px}</style><h1>${label}</h1>${groups
      .map((g) => `<h2>${g}</h2><section>${taken.filter((s) => s.group === g).map((s) => `<figure><img src="data:image/png;base64,${s.data}" alt="${s.caption}"><figcaption>${s.caption}</figcaption></figure>`).join("")}</section>`)
      .join("")}`;
    writeFileSync(join(out, `${size}.html`), html);
    // The sheet as one picture, drawn by the same browser.
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await app.send("Page.navigate", { url: "about:blank" });
    await sleep(500);
    const box = await app.run(`(async () => { document.open(); document.write(${J(html)}); document.close(); await Promise.all([...document.images].map((i) => i.decode())); const r = document.body.getBoundingClientRect(); return [Math.ceil(r.width), Math.ceil(r.height)]; })()`);
    await app.send("Emulation.setDeviceMetricsOverride", { width: box[0], height: box[1], deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: box[0], height: box[1], scale: 1 } });
    writeFileSync(join(out, `${size}.png`), Buffer.from(data, "base64"));
    console.log(`SHEET ${size}.png ${J(box)}`);
  } catch (e) {
    faults.push(`${size}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
console.log(`${count} pictures, ${faults.length ? `FAULTS:\n${faults.join("\n")}` : "no faults"}`);
process.exitCode = faults.length ? 1 : 0;
