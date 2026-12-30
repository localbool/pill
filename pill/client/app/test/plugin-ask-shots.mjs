#!/usr/bin/env node
// Pictures of an agent's asks to add and to approve a plugin of the member's own (itm_01MAS5QZSG2Z8S3XJC2BGHJTWC), on the
// real app against a real hub (plugin-ask-world.mjs): the Inbox's list, the opened ask with its technical details shut,
// open and at its end (its answer buttons), one with all an agent may say of where a plugin came from (`claims`), and the
// ask's card in the thread, shut and open. At Desktop (1440x900, mouse),
// Tablet (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and Light (paper), each
// `<shot>-<frame>-<dark|light>.png`. Then the same where the machine lets no other in, which a yes may still be given on:
// one that holds no call from elsewhere (`<shot>-cannot`), and one that is offline (`<shot>-offline`: the stand-in node
// held until the hub finds it gone, and one that never said it holds such a call: the hub keeps a machine's last word on
// that while it is away, and one that said it does still reads "Can use it"). There the opened asks are taken shut, and Notedesk's at its Access and on its card too,
// each checked for its three lines in their order (`linesMisread`). Every frame is measured: no sideways scroll in the page or the ask, the details shut as they are
// met and nothing technical said while they are, one line to open and never two, that line at least 44px under a finger,
// no request header, each fact's label in the second colour and its value in the first, and no tick on a row that asks to
// approve. Findings go to `audit.json`; any is a failure.
//
//   CHROME=… node test/plugin-ask-shots.mjs --out <folder> [--frames desk,tablet,phone] [--modes ink,paper] [--machine open,unconfined,offline] [--asks notedesk]
//
// All three machines are taken unless `--machine` names some. `--asks` takes the opened asks and the cards of those alone. Notedesk's (what of its machine's own it uses) is also taken
// with that group at the top of what is seen (`ask-notedesk-uses`), and Pydesk's with what it installs in the middle of it
// (`ask-pydesk-installs`): a Python package, on the Python it pins.
//
// Needs the release hub and the stand-in node (`npm -C ../sync run stand-in`), as every test that opens the app does.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOVER_FLAGS, openApp } from "./browser.mjs";
import { HUB, J, rows, sleep } from "./asks-interactive-world.mjs";
import { NOT_HELD, PINNED_INSTALLS, SHUT, TICK, factsMisread, installsMisread, linesMisread, rowOf, rowsShown, seedPluginAsks } from "./plugin-ask-world.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = flag("out", "/tmp/plugin-asks");
const ONLY = flag("frames", "desk,tablet,phone").split(",");
const MODES = flag("modes", "ink,paper").split(",");
const ASKS = flag("asks", "").split(",").filter(Boolean);
/** How the machine stands, and why it lets no other in (`SHUT`), if it does not. */
const MACHINES = [["open", ""], ["unconfined", "cannot"], ["offline", "offline"]].filter(([name]) => flag("machine", "open,unconfined,offline").split(",").includes(name));
mkdirSync(OUT, { recursive: true });

const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
const FRAMES = [
  { name: "desk", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => ONLY.includes(f.name));

/** What holds the line's chevron, set 4px past its end so its strokes, not its box, stand where the values do. */
const CHEVRON = ".um-int-tech, .um-int-tech > .u-fold-t, .u-ic";

/** The stand-in node's process that is machine `id`, by its command line. */
const processOf = (id) =>
  readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(Number).find((pid) => {
    try {
      const said = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      return said.includes("stand_in_node") && said.includes(id);
    } catch {
      return false;
    }
  });

/** Whether the hub has machine `id` on its line now; one it does not list is an error, never offline. */
const connected = (hub, id) => {
  const node = JSON.parse(execFileSync(HUB, ["get", "nodes", "{}", "--data", hub]).toString()).result.nodes.find((n) => n.id === id);
  if (typeof node?.connected !== "boolean") throw new Error(`the hub does not say whether ${id} is connected`);
  return node.connected;
};

const audit = [];
let count = 0;
for (const [machineIs, shutBy] of MACHINES) for (const frame of FRAMES) {
  process.env.PILL_STAND_IN_PLUGINS = machineIs === "open" ? "1" : "unconfined";
  let held = 0;
  const app = await openApp({ width: frame.width, height: frame.height, webgl: true, chrome: frame.finger ? FINGER : HOVER_FLAGS });
  try {
    await app.listen();
    const project = app.world.projects[0];
    const { asks, machine } = seedPluginAsks(app.hub, project, shutBy ? ["notedesk"] : ["regionbooks", "staffdesk", "loghouse", "notedesk", "pydesk"], !shutBy);
    if (machineIs === "offline") {
      // Held, not stopped: the demo starts a stopped one again. The hub asks after 60s of silence and gives it 15s.
      const pid = processOf(machine.id);
      if (!pid) throw new Error("the stand-in node is not found");
      process.kill(pid, "SIGSTOP");
      held = pid;
      const gone = Date.now() + 150_000;
      while (connected(app.hub, machine.id)) {
        if (Date.now() > gone) throw new Error("the hub never finds the held machine offline");
        await sleep(1000);
      }
    }
    /** An ask's picture, by how its machine stands. */
    const as = (name) => (shutBy ? `${name}-${shutBy}` : name);
    const three = shutBy ? [...SHUT[shutBy](machine.name), NOT_HELD] : [];
    const where = rows(app.hub, "ask").find((a) => a.id === asks.add.id)?.project ?? null;
    for (const mode of MODES) {
      const tag = `${frame.name}-${mode === "ink" ? "dark" : "light"}`;
      /** Where its machine is a reason, that reason is on the screen before it is read: nothing is "not known yet" for want of time. */
      const stands = (el) => (shutBy ? `(${el}).querySelector('.rbk-plg').textContent.includes(${J(three[1])})` : `!(${el}).querySelector('.rbk-plg').textContent.includes('Not known yet')`);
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

      if (!shutBy) {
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
        // An MCP server on it, and a hosted one, wait on no sandbox: theirs is as a yes makes it.
        const waits = !shutBy || !["askdesk", "relaynotes"].includes(name);
        if (waits) await app.until(stands(el), 15_000).catch(() => find(`${as(name)}: how its machine stands is never known`));
        await measure(as(name), el, false);
        if (shutBy && name === "notedesk") for (const w of await app.run(linesMisread(el, "Other machines", three))) find(`${as(name)}: ${w}`);
        await shot(`ask-${as(name)}`);
        if (shutBy && name === "notedesk") {
          await unfold(el);
          await measure(`${as(name)} open`, el, true);
          for (const w of await app.run(linesMisread(el, "Access", three))) find(`${as(name)} open: ${w}`);
          await app.run(`[...${el}.querySelectorAll('.um-int-tech dt')].find((d) => d.textContent === 'Access')?.scrollIntoView({ block: 'center' })`);
          await shot(`ask-${as(name)}-access`);
        }
        if (shutBy || name === "claims" || name === "hosted") continue;
        await unfold(el);
        await measure(`${name} open`, el, true);
        await app.run(`${el}.querySelector('.um-int-tech').scrollIntoView({ block: 'start' })`);
        await shot(`ask-${name}-open`);
        if (name === "pydesk") {
          await app.run(`[...${el}.querySelectorAll('.um-int-tech dt')].find((d) => d.textContent === 'Installs')?.scrollIntoView({ block: 'center' })`);
          for (const w of await app.run(installsMisread(el, PINNED_INSTALLS))) find(`${name} open: ${w}`);
          await shot(`ask-${name}-installs`);
        }
        const uses = `${el}.querySelector('.um-int-tech-g[aria-label="Machine access"]')`;
        if (await app.run(`!!${uses}`)) {
          await app.run(`${uses}.scrollIntoView({ block: 'center' })`);
          await shot(`ask-${name}-uses`);
        } else if (name === "notedesk") find("notedesk: nothing of its machine's own is said");
        await app.run(`[...${el}.querySelectorAll('.um-int-tech-g')].at(-1).scrollIntoView({ block: 'end' })`);
        await app.run(`(() => { for (const n of document.querySelectorAll('*')) if (n.scrollHeight > n.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(n).overflowY) && n.contains(${el}.querySelector('.um-int-tech'))) n.scrollTop = n.scrollHeight; scrollTo(0, document.scrollingElement.scrollHeight); return true; })()`);
        await shot(`ask-${name}-end`);
      }
      {
        const cards = shutBy ? ["notedesk"] : ["add", "shipyard", "regionbooks", "notedesk"];
        for (const [name, ask] of cards.map((name) => [name, asks[name]])) {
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
          if (shutBy) await app.until(stands(el), 15_000).catch(() => find(`card ${as(name)}: how its machine stands is never known`));
          await hold();
          await measure(`card ${as(name)}`, `(${el})`, false);
          if (shutBy) for (const w of await app.run(linesMisread(`(${el})`, "Other machines", three))) find(`card ${as(name)}: ${w}`);
          await shot(`card-${as(name)}`);
          if (shutBy) continue;
          await unfold(`(${el})`);
          await hold();
          await measure(`card ${name} open`, `(${el})`, true);
          await app.run(`(${el}).querySelector('.um-int-tech').scrollIntoView({ block: 'start' })`);
          await shot(`card-${name}-open`);
        }
      }
    }
  } catch (e) {
    audit.push(`${frame.name}, ${machineIs}: ${String(e.stack ?? e).slice(0, 900)}`);
  } finally {
    // Let go first: held, it would not stop with the rest.
    if (held) process.kill(held, "SIGCONT");
    await app.close();
  }
}
writeFileSync(join(OUT, "audit.json"), JSON.stringify(audit, null, 1));
console.log(`${count} pictures in ${OUT}; ${audit.length} findings`);
for (const a of audit) console.log(`- ${a}`);
if (audit.length) process.exitCode = 1;
