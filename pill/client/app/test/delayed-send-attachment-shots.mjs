// Pictures for #24966 (UI Quality Gate L2): a picture placed among formatted words and sent over a slow line, in a
// thread with an answer in it already, on the real app, a real hub and the stand-in node. The message's
// `thread.send_attached` and the hub's rows are held on the line (latency-proxy.mjs) as a 500 ms line holds them, for
// longer, so the picture is of that wait: the message drawn as sent, once, its words as written and the picture's chip
// in place, the composer empty and nothing in the Queued strip. Then, on the phone, its copy once the line caught up.
// Desktop 1440x900 (mouse), tablet 834x1194 and phone 390x844 (touch, coarse pointer), Ink (dark) and Paper (light).
// Each picture's checks go to <folder>/notes.txt, and a failed one fails the run.
// Not a test: each picture is written to <folder> as a PNG at twice the size. Needs target/release/pill-hub.
// CHROME=… node test/delayed-send-attachment-shots.mjs <folder> [--only=desktop|tablet|phone] [--mode=ink|paper]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { createLatencyProxy } from "./latency-proxy.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/delayed-send-attachment");
const asked = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = asked("only");
const modes = ["ink", "paper"].filter((m) => !asked("mode") || m === asked("mode"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];
let failed = 0;
/** How long the line holds the message: the picture is taken well inside it. */
const HELD_MS = 6_000;

const FIELD = `document.querySelector('.th #msg')`;
const MARK = "Launch card for the pricing page";
const type = (v) => `(() => { const t = ${FIELD}; t.focus(); t.value = ${J(v)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
/** A picture of its own drawn on the page and pasted into the composer. */
const PASTE = `(async () => {
  const c = Object.assign(document.createElement('canvas'), { width: 1200, height: 750 });
  const g = c.getContext('2d');
  g.fillStyle = '#e9dfcf'; g.fillRect(0, 0, 1200, 750);
  g.fillStyle = '#3c5a4c'; g.fillRect(80, 90, 1040, 360);
  g.fillStyle = '#c9b792'; g.fillRect(80, 500, 620, 48); g.fillRect(80, 580, 420, 48);
  const png = await new Promise((r) => c.toBlob(r, 'image/png'));
  const t = ${FIELD}; t.focus();
  const r = document.createRange(); r.selectNodeContents(t); r.collapse(false);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  const d = new DataTransfer(); d.items.add(new File([png], 'launch-card.png', { type: 'image/png' }));
  t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
  return true;
})()`;

/** What a picture is checked for, of the message that holds MARK. */
const LOOK = `(() => {
  const vw = document.documentElement.clientWidth;
  const mes = [...document.querySelectorAll('.th article.me')].filter((e) => e.textContent.includes(${J(MARK)}));
  const m = mes[0];
  const r = m?.querySelector('.me-b')?.getBoundingClientRect();
  const comp = document.querySelector('.th .comp')?.getBoundingClientRect();
  const chip = m?.querySelector('button.ech.file[data-file=picture]')?.getBoundingClientRect();
  return {
    bubbles: mes.length,
    pending: mes.filter((e) => e.hasAttribute('data-pending')).length,
    queued: document.querySelectorAll('.qs .qt').length,
    chip: !!chip && chip.width > 0 && chip.left >= -0.5 && chip.right <= vw + 0.5,
    bullets: !!m && /first look at the hero/i.test(m.textContent) && /copy still to come/i.test(m.textContent),
    raw: !!m && /Attached:|pill-attached|pill-att:|\\[\\[pill:/.test(m.textContent),
    inside: !!r && r.left >= -0.5 && r.right <= vw + 0.5 && r.top >= 0 && !!comp && r.bottom <= comp.top + 0.5,
    at: r && comp ? [Math.round(r.top), Math.round(r.bottom), Math.round(comp.top)] : null,
    empty: !(${FIELD}?.value ?? '').trim(),
    sideways: document.scrollingElement.scrollWidth > vw + 1,
    coarse: matchMedia('(pointer: coarse)').matches,
    mode: document.documentElement.dataset.mode,
    size: [innerWidth, innerHeight],
  };
})()`;

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
].filter(([d]) => !only || d === only)) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch, quiet: true });
  let proxy;
  try {
    const set = await app.run(`__pill.the().send("workspace.set_default_model", { model: "Sonnet 5.5", harness: "claude-code", effort: "Medium" }).answer`);
    if (!set.ok) throw new Error(J(set));
    proxy = await createLatencyProxy(app.port);
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: touch });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of modes) {
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      const shoot = async (name, want) => {
        const got = await app.run(LOOK);
        const g = await app.send("Page.captureScreenshot", { format: "png" });
        const still = await app.run(LOOK);
        writeFileSync(join(out, `${name}.png`), Buffer.from(g.data, "base64"));
        const ok = (l) => l.bubbles === 1 && l.pending === want.pending && l.queued === 0 && l.chip && l.bullets && !l.raw && l.inside && l.empty && !l.sideways && l.coarse === touch && l.mode === mode && l.size[0] === width && l.size[1] === height;
        const good = ok(got) && ok(still);
        if (!good) failed++;
        notes.push(`${good ? "ok  " : "FAIL"} ${name}: ${J(still)}`);
        console.log(notes.at(-1));
      };
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${proxy.port}/?mode=${mode}` });
      await app.until(`location.port === ${J(String(proxy.port))} && typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`, 60_000);

      // A thread with an answer in it already, no turn running.
      const thread = await app.run(`__pill.the().newId("thr_")`);
      const made = await app.run(`__pill.the().send("thread.create", { id: ${J(thread)}, project: null, title: "Pricing page launch" }).answer`);
      if (!made.ok) throw new Error(J(made));
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
      await app.until(`!!${FIELD} && !!document.querySelector('.th .comp .snd')`, 20_000);
      await app.run(type("Where does the pricing page stand?"));
      await app.run(`document.querySelector('.th .comp .snd').click()`);
      await app.until(`(() => { const r = __pill.the().row('thread', ${J(thread)}); return !!r && r.state !== 'running' && r.state !== 'queued' && !(r.queued ?? []).length && !document.querySelector('.th .me-snt') && Number(r.last_seq) > 1; })()`, 90_000);

      await app.run(type(`**${MARK}**, for review:\n\n- First look at the hero\n- Copy still to come\n\n`));
      await app.run(PASTE);
      await app.until(`document.querySelectorAll('#msg .ich[data-token-type=att]').length === 1 && !document.querySelector('#msg .ich[data-pending]') && ${FIELD}.value.includes('[[pill:att:')`, 30_000);
      proxy.hold("thread.send_attached", { delayMs: HELD_MS });
      proxy.holdRows();
      const sent = Date.now();
      await app.run(`(document.querySelector('.th .comp .snd').click(), document.activeElement?.blur(), true)`);
      await proxy.seen("thread.send_attached");
      // The arrival's own motion over: the wait as it stands.
      await sleep(700);
      await shoot(`${tag}-1-pending`, { pending: 1 });
      if (Date.now() - sent >= HELD_MS) (failed++, notes.push(`FAIL ${tag}: the picture came after the line let the message go`));
      proxy.releaseRows();
      await app.until(`(() => { const r = __pill.the().row('thread', ${J(thread)}); const m = [...document.querySelectorAll('.th article.me')].filter((e) => e.textContent.includes(${J(MARK)})); return m.length === 1 && m[0].hasAttribute('data-k') && !!r && r.state !== 'running' && r.state !== 'queued' && !(r.queued ?? []).length; })()`, 90_000);
      await sleep(1_000);
      if (device === "phone") {
        // The answer came in under it, and the thread follows its end: back up to the message, as its reader scrolls.
        console.log(`${tag} settled, at the thread's end: ${J(await app.run(LOOK))}`);
        await app.run(`([...document.querySelectorAll('.th article.me')].find((e) => e.textContent.includes(${J(MARK)}))?.scrollIntoView({ block: 'center' }), true)`);
        await sleep(600);
        await shoot(`${tag}-2-settled`, { pending: 0 });
      }
    }
  } finally {
    await proxy?.close().catch(() => {});
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n`);
if (failed) (console.error(`${failed} picture checks failed`), (process.exitCode = 1));
