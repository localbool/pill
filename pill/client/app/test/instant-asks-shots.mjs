// Wave Instant-Client's visual pass (waves/active #33256): Desktop (1440x900, a mouse), iPad portrait (834x1194) and
// landscape (1194x834) and Phone (390x844), each with a finger, in Ink and Paper. Each viewport shows the open ask, the
// Dismiss window, the screen in the instant after Dismiss ask and after Approve (the hub's answer held back: the next
// ask and the toast, drawn before the hub answered), and a notice's Comment field. Not a test (`instant-asks.test.mjs`
// is):
//
//   CHROME=… node test/instant-asks-shots.mjs <folder> [--dist <built app>]
//
// Writes <folder>/png/*.png and <folder>/notes.json (what each shot measured, and anything missed).

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PHONE_MAX, openApp } from "./browser.mjs";

const args = process.argv.slice(2);
const distAt = args.indexOf("--dist");
const dist = distAt >= 0 ? resolve(args[distAt + 1]) : "";
const root = resolve(args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dist") ?? "instant-asks-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, a, asThread) => JSON.parse(execFileSync(HUB, ["cmd", name, J(a), ...(asThread ? ["--as-thread-id", asThread] : []), "--data", hub]).toString());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["ipad-portrait", 834, 1194, true],
  ["ipad-landscape", 1194, 834, true],
  ["phone", 390, 844, true],
];

function freshProject(hub, name) {
  cmd(hub, "project.create", { name });
  return rows(hub, "project").find((p) => p.name === name).id;
}
function discussion(hub, project, title) {
  cmd(hub, "thread.create", { project, title, harness: "claude-code" });
  return rows(hub, "thread").find((t) => t.project === project && t.title === title).id;
}
function approval(hub, thread, title) {
  cmd(hub, "ask.raise", { thread, title, context: "The spring launch needs a yes before Friday, when the events team closes bookings.", blocking: false, parts: [{ id: "go", kind: "approve", action: `Ship ${title}`, does: "Puts it live for every customer.", where: "prod", undo: "Roll it back from the release page." }] });
  return rows(hub, "ask").find((a) => a.title === title).id;
}

/** The answers to `ask.*` held back from the page: what is drawn is what the page drew before the hub answered. */
const HOLD = `(() => { const t = __pill.the(); if (!t.__realSend) t.__realSend = t.send.bind(t); const o = t.__realSend; window.__held = []; t.send = (n, a, x) => { const s = o(n, a, x); if (!/^ask\\.(answer|answer_many|withdraw)$/.test(n)) return s; let go; const answer = new Promise((res, rej) => (go = () => s.answer.then(res, rej))); window.__held.push(go); return { id: s.id, answer }; }; window.__letGo = () => { for (const g of window.__held.splice(0)) g(); return true; }; return true; })()`;
const view = (id) => `document.querySelector(${J(`.main.akv[data-ask="${id}"]`)})`;
const TOAST = `document.querySelector('.u-toast-item[data-toast="asks-undo"]:not([data-leaving])')`;
const DIALOG = `document.querySelector('.akd')`;
const openGroups = `(() => { for (const b of document.querySelectorAll('.main .gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.main .gp .sa')) b.click(); return true; })()`;
const OPEN = `(() => { const d = ${DIALOG}; return !!d && !!d.querySelector('.akd-keep') && d.getBoundingClientRect().height > 0; })()`;
/** What a shot shows, measured: nothing wider than the screen, the toast and the dialog whole, a finger's targets. */
const MEASURE = (finger) => `(() => {
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  const whole = (e) => { if (!e) return true; const r = e.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1; };
  const t = ${TOAST}?.querySelector('.u-toast-card') ?? ${TOAST};
  const d = ${DIALOG};
  const small = ${finger} ? [...document.querySelectorAll('.u-toast-item:not([data-leaving]) button, .akd button, .nc-box button')].filter((b) => { const r = b.getBoundingClientRect(); return r.height > 0 && r.height < 36; }).map((b) => b.textContent.trim() + ':' + Math.round(b.getBoundingClientRect().height)) : [];
  return { overflow: document.documentElement.scrollWidth > innerWidth + 1, toast: box(t), toastWhole: whole(t), dialog: d && d.getBoundingClientRect().height > 0 ? box(d) : null, dialogWhole: whole(d), small, text: (t?.textContent ?? '').trim().slice(0, 120) };
})()`;

const taken = [];
const missed = [];
const notes = [];

for (const [name, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, dist });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const media = finger ? ["none", "coarse"] : ["hover", "fine"];
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
    for (const mode of ["ink", "paper"]) {
      // A project of its own: its few asks are drawn whole, never folded under a group's first five.
      const project = freshProject(app.hub, `Instant ${name} ${mode}`);
      const tag = (what) => `instant-${what}-${name}-${width}x${height}${finger ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      const shoot = async (what) => {
        await wait(450);
        const file = join(out, `${tag(what)}.png`);
        await app.shot(file);
        taken.push(file);
        const m = await app.run(MEASURE(finger));
        notes.push({ shot: tag(what), ...m });
        if (m.overflow) missed.push(`${tag(what)}: the page is wider than the screen`);
        if (!m.toastWhole) missed.push(`${tag(what)}: the toast runs off the screen ${J(m.toast)}`);
        if (!m.dialogWhole) missed.push(`${tag(what)}: the window runs off the screen ${J(m.dialog)}`);
        if (m.small.length) missed.push(`${tag(what)}: a finger's button under 36px ${J(m.small)}`);
      };
      const step = async (what, run) => {
        try {
          await run();
        } catch (e) {
          missed.push(`${tag(what)}: ${String(e.message ?? e).slice(0, 300)}`);
        }
      };
      const thread = discussion(app.hub, project, `Launch (${name}, ${mode})`);
      const c = approval(app.hub, thread, `Release C (${name} ${mode})`);
      const b = approval(app.hub, thread, `Release B (${name} ${mode})`);
      const a = approval(app.hub, thread, `Release A (${name} ${mode})`);
      const go = async (hash) => {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}${hash}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
        await app.run(`document.fonts.ready.then(() => true)`);
      };
      await step("inbox", async () => {
        await go(`#/p/${project}/needs`);
        await app.until(`!!document.querySelector(${J(`.main li[data-ask-id="${a}"]`)})`, 30_000);
        await app.run(openGroups);
        await shoot("inbox");
      });
      await step("ask", async () => {
        // Opened from the list, so an answer moves on to the next in its order.
        await app.run(`document.querySelector(${J(`.main li[data-ask-id="${a}"] > button.ar`)}).click()`);
        await app.until(`!!${view(a)}?.querySelector('.akb .btn.pri') && __pillFocus.openedFromList() === ${J(a)}`, 20_000);
        await shoot("ask");
      });
      await step("dismiss-window", async () => {
        await app.run(`(__pillDismiss.openDismiss({ ask: ${J(a)}, asker: "Hive", blocking: false, settled: false, from: null }), true)`);
        await app.until(OPEN, 10_000);
        await shoot("dismiss-window");
        await app.run(`(() => { const k = ${DIALOG}.querySelector('.akd-keep'); k.click(); return true; })()`);
        await app.until(`!${OPEN}`, 10_000);
      });
      await step("after-approve", async () => {
        await app.run(HOLD);
        await app.until(`__pillFocus.pressCounts(${J(`ask:${a}`)}, performance.now())`, 10_000);
        await app.run(`${view(a)}.querySelector('.akb .btn.pri').click()`);
        await app.until(`!!${view(b)} && (${TOAST}?.textContent ?? '').includes('Approved')`, 5_000);
        await shoot("after-approve");
        await app.run(`window.__letGo()`);
      });
      await step("after-dismiss", async () => {
        await app.until(`!!${view(b)}?.querySelector('.akd-more')`, 10_000);
        await app.run(HOLD);
        await app.run(`(__pillDismiss.openDismiss({ ask: ${J(b)}, asker: "Hive", blocking: false, settled: false, from: null, onDone: () => __pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(c)} } }) }), true)`);
        await app.until(OPEN, 10_000);
        await app.run(`${DIALOG}.querySelector('.akd-go').click()`);
        await app.until(`!${OPEN} && /dismissed/i.test(${TOAST}?.textContent ?? '')`, 8_000);
        await app.until(`!!${view(c)}`, 8_000).catch(() => {});
        await shoot("after-dismiss");
        await app.run(`window.__letGo()`);
      });
      await step("notice-comment", async () => {
        const text = `Weekly numbers are in (${name} ${mode})\n\nRevenue is up 4% on last week.`;
        const out = cmd(app.hub, "notice.post", { text, key: `instant-${name}-${mode}`, thread, project }, thread);
        const notice = J(out).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(app.hub, "notice").find((n) => n.text === text)?.id;
        await go(`#/p/${project}/needs`);
        const face = `document.querySelector(${J(`button[data-notice="${notice}"], .akno-face[data-notice="${notice}"]`)})`;
        await app.until(`!!${face}`, 30_000);
        await app.run(`${face}.click()`);
        await app.until(`[...document.querySelectorAll('.u-sheet button')].some((b) => b.textContent.trim() === 'Comment')`, 10_000);
        await app.run(`[...document.querySelectorAll('.u-sheet button')].find((b) => b.textContent.trim() === 'Comment').click()`);
        await app.until(`!!document.querySelector('.u-sheet .nc-input')`, 5_000);
        await app.run(`(() => { const f = document.querySelector('.u-sheet .nc-input'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(f, 'Please split this by region.'); f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await shoot("notice-comment");
      });
    }
  } catch (e) {
    missed.push(`${name}: ${String(e.stack ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, missed, notes }, null, 2));
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length ? 0 : 1);
