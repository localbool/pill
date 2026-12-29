#!/usr/bin/env node
// Pictures of an agent's asks to add and to approve a plugin of the member's own (itm_01MAS5QZSG2Z8S3XJC2BGHJTWC), on the
// real app against a real hub (plugin-ask-world.mjs): the Inbox's list, the opened ask with its technical details shut,
// open and at its end (its answer buttons), one with all an agent may say of where a plugin came from (`claims`), and the
// ask's card in the thread, shut and open. At Desktop (1440x900, mouse),
// Tablet (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and Light (paper), each
// `<shot>-<frame>-<dark|light>.png`. With `--machine unconfined` the machine holds no call from elsewhere, and the opened
// asks alone are taken. Every frame is measured: no sideways scroll in the page or the ask, the details shut as they are
// met and nothing technical said while they are, one line to open and never two, that line at least 44px under a finger,
// no request header, each fact's label in the second colour and its value in the first, and no tick on a row that asks to
// approve. Findings go to `audit.json`; any is a failure.
//
//   CHROME=… node test/plugin-ask-shots.mjs --out <folder> [--frames desk,tablet,phone] [--modes ink,paper] [--machine unconfined] [--asks notedesk]
//
// `--asks` takes the opened asks and the cards of those alone. Notedesk's (what of its machine's own it uses) is also taken
// with that group at the top of what is seen (`ask-notedesk-uses`).
//
// Needs the release hub and the stand-in node (`npm -C ../sync run stand-in`), as every test that opens the app does.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOVER_FLAGS, openApp } from "./browser.mjs";
import { J, rows, sleep } from "./asks-interactive-world.mjs";
import { TICK, factsMisread, rowOf, rowsShown, seedPluginAsks } from "./plugin-ask-world.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = flag("out", "/tmp/plugin-asks");
const ONLY = flag("frames", "desk,tablet,phone").split(",");
const MODES = flag("modes", "ink,paper").split(",");
const ASKS = flag("asks", "").split(",").filter(Boolean);
const UNCONFINED = flag("machine", "") === "unconfined";
process.env.PILL_STAND_IN_PLUGINS = UNCONFINED ? "unconfined" : "1";
mkdirSync(OUT, { recursive: true });

const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
const FRAMES = [
  { name: "desk", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => ONLY.includes(f.name));

/** What holds the line's chevron, set 4px past its end so its strokes, not its box, stand where the values do. */
const CHEVRON = ".um-int-tech, .um-int-tech > .u-fold-t, .u-ic";

const audit = [];
let count = 0;
for (const frame of FRAMES) {
  const app = await openApp({ width: frame.width, height: frame.height, webgl: true, chrome: frame.finger ? FINGER : HOVER_FLAGS });
  try {
    await app.listen();
    const project = app.world.projects[0];
    const { asks } = seedPluginAsks(app.hub, project, UNCONFINED ? [] : ["regionbooks", "staffdesk", "loghouse", "notedesk"], !UNCONFINED);
    const where = rows(app.hub, "ask").find((a) => a.id === asks.add.id)?.project ?? null;
    for (const mode of MODES) {
      const tag = `${frame.name}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: "about:blank" });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
      await app.until(`typeof __pill !== 'undefined' && __pill.whole !== false && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col')`, 30_000);
      const find = (what) => audit.push(`${tag}: ${what}`);
      const shot = async (name) => {
        await app.run(`Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => true)`);
        await sleep(250);
        const wide = await app.run(`document.scrollingElement.scrollWidth - innerWidth`);
        if (wide > 1) find(`${name}: the page runs ${wide}px past the screen`);
        const { data } = await app.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(OUT, `${name}-${tag}.png`), Buffer.from(data, "base64"));
        count += 1;
      };
      const go = (to) => app.run(`__pill.go(${J(to)})`);
      /** What holds of an ask wherever it is drawn (`el`), its details `open` or shut. */
      const measure = async (name, el, open) => {
        const said = await app.run(`(() => {
          const e = ${el}, t = e?.querySelector('.um-int-tech > .u-fold-t');
          if (!e || !t) return { none: true };
          const box = e.getBoundingClientRect();
          const past = [...e.querySelectorAll('.rbk-plg *')].filter((n) => n.getClientRects().length && (n.getBoundingClientRect().right > box.right + 0.5 || (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== 'inline' && !n.closest('svg') && !n.matches(${J(CHEVRON)})))).map((n) => n.className || n.tagName).slice(0, 4);
          return { open: t.getAttribute('aria-expanded') === 'true', tall: t.getBoundingClientRect().height, text: e.innerText, folds: e.querySelectorAll('.um-int-tech > .u-fold-t, .ak-raw > summary').length, past };
        })()`);
        if (said.none) return find(`${name}: no Technical details`);
        if (said.open !== open) find(`${name}: its details are ${said.open ? "open" : "shut"}`);
        if (said.folds !== 1) find(`${name}: ${said.folds} lines to open`);
        if (frame.finger && said.tall < 44) find(`${name}: Technical details is ${said.tall}px tall`);
        if (said.past.length) find(`${name}: past its edge: ${said.past.join(", ")}`);
        for (const w of await app.run(factsMisread(el))) find(`${name}: ${w}`);
        if (/request header/i.test(said.text)) find(`${name}: a request header`);
        if (!open && /sha256|https?:\/\/|pill-plugin\.json|What it runs|Plugin file/.test(said.text)) find(`${name}: something technical stands unfolded`);
      };
      const unfold = async (el) => {
        await app.run(`${el}.querySelector('.um-int-tech > .u-fold-t').click()`);
        await app.until(`${el}.querySelector('.um-int-tech > .u-fold-t').getAttribute('aria-expanded') === 'true' && !!${el}.querySelector('.um-int-tech-g')`, 5000);
      };

      if (!UNCONFINED) {
        await go({ project: null, screen: { kind: "needs" } });
        await app.until(rowsShown([asks.add.id, asks.shipyard.id]), 20_000).catch(() => find("list: the asks are not listed"));
        await app.run(`${rowOf(asks.shipyard.id)}?.scrollIntoView({ block: 'center' })`);
        for (const [name, ask, want] of [["add", asks.add, "Add in test"], ["approve", asks.shipyard, null]]) {
          const r = await app.run(`(() => { const e = ${rowOf(ask.id)}; return e && { text: e.innerText.replace(/\\s+/g, ' '), tick: e.querySelector(${J(TICK)})?.getAttribute('aria-label')?.split(':')[0] ?? null }; })()`);
          console.log(`${tag} row ${name}: ${J(r)}`);
          if (r && r.tick !== want) find(`list: the row to ${name} ticks ${r.tick ?? "nothing"}`);
        }
        await shot("list");
      }
      for (const [name, ask] of Object.entries(asks)) {
        if (ASKS.length && !ASKS.includes(name)) continue;
        const el = `document.querySelector('.main.akv[data-ask=${J(ask.id)}]')`;
        await go({ project: where, screen: { kind: "needs", ask: ask.id } });
        await app.until(`!!${el}?.querySelector('.um-int-tech')`, 20_000).catch(() => find(`${name}: the opened ask has no details`));
        if (!(await app.run(`!!${el}?.querySelector('.um-int-tech')`))) continue;
        await app.until(`!${el}.querySelector('.rbk-plg').textContent.includes('Not known yet')`, 15_000).catch(() => find(`${name}: how its machine stands is never known`));
        await measure(name, el, false);
        await shot(`ask-${name}`);
        if (UNCONFINED || name === "claims" || name === "hosted") continue;
        await unfold(el);
        await measure(`${name} open`, el, true);
        await app.run(`${el}.querySelector('.um-int-tech').scrollIntoView({ block: 'start' })`);
        await shot(`ask-${name}-open`);
        const uses = `${el}.querySelector('.um-int-tech-g[aria-label="Machine access"]')`;
        if (await app.run(`!!${uses}`)) {
          await app.run(`${uses}.scrollIntoView({ block: 'center' })`);
          await shot(`ask-${name}-uses`);
        } else if (name === "notedesk") find("notedesk: nothing of its machine's own is said");
        await app.run(`[...${el}.querySelectorAll('.um-int-tech-g')].at(-1).scrollIntoView({ block: 'end' })`);
        await app.run(`(() => { for (const n of document.querySelectorAll('*')) if (n.scrollHeight > n.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(n).overflowY) && n.contains(${el}.querySelector('.um-int-tech'))) n.scrollTop = n.scrollHeight; scrollTo(0, document.scrollingElement.scrollHeight); return true; })()`);
        await shot(`ask-${name}-end`);
      }
      if (!UNCONFINED) {
        for (const [name, ask] of [["add", asks.add], ["shipyard", asks.shipyard], ["regionbooks", asks.regionbooks], ["notedesk", asks.notedesk]]) {
          if (ASKS.length && !ASKS.includes(name)) continue;
          const el = `[...document.querySelectorAll('article.ask')].find((c) => c.querySelector('h3 span')?.textContent === ${J(ask.title)})`;
          await go({ project: where, screen: { kind: "thread", id: ask.thread } });
          await app.until(`!!(${el})?.querySelector('.um-int-tech')`, 20_000).catch(() => find(`${name}: no card in its thread`));
          if (!(await app.run(`!!(${el})?.querySelector('.um-int-tech')`))) continue;
          const hold = async () => {
            for (let i = 0; i < 12; i += 1) {
              await app.run(`(${el}).scrollIntoView({ block: 'center' })`);
              await sleep(120);
            }
          };
          await hold();
          await measure(`card ${name}`, `(${el})`, false);
          await shot(`card-${name}`);
          await unfold(`(${el})`);
          await hold();
          await measure(`card ${name} open`, `(${el})`, true);
          await app.run(`(${el}).querySelector('.um-int-tech').scrollIntoView({ block: 'start' })`);
          await shot(`card-${name}-open`);
        }
      }
    }
  } catch (e) {
    audit.push(`${frame.name}: ${String(e.stack ?? e).slice(0, 900)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(OUT, "audit.json"), JSON.stringify(audit, null, 1));
console.log(`${count} pictures in ${OUT}; ${audit.length} findings`);
for (const a of audit) console.log(`- ${a}`);
if (audit.length) process.exitCode = 1;
