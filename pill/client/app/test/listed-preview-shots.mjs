// Pictures of a message sent into a thread with a comment and a reference listed (UI Quality Gate L2), on the real app,
// a real hub and the stand-in node: drawn as sent with both from the moment it is sent (`previewAttached`), while the
// line holds it, then its copy, in the same place and as tall. Desktop 1440x900 (mouse), tablet 834x1194 and phone
// 390x844 (touch, coarse pointer), Ink (dark) and Paper (light). On the desktop in Paper and the phone in Ink, one with a
// reference and no comment too (`-3-chip-only`, on its way). Each picture's checks go to <folder>/notes.txt, and a
// failed one fails the run: the bubble's inset the same over what it carries and under its words, what it carries clear
// of the words (8px under comments, 6px under chips), a comment's place and words on one baseline where they share a
// line (message-actions.css), and the copy as tall as what was drawn at Send.
// Not a test: each picture is written to <folder> as a PNG at twice the size. Needs target/release/pill-hub.
// CHROME=… node test/listed-preview-shots.mjs <folder> [--only=desktop|tablet|phone] [--mode=ink|paper]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { createLatencyProxy } from "./latency-proxy.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/listed-preview");
const asked = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const modes = ["ink", "paper"].filter((m) => !asked("mode") || m === asked("mode"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];
let failed = 0;
/** How long the line holds the message: the picture is taken well inside it. */
const HELD_MS = 6_000;

const FIELD = `document.querySelector('.th #msg')`;
const MARK = "Tighten the retry window";
const CHIP_MARK = "Check this against";
/** The pictures of a message with a chip and no comment: the ones the owner is shown. */
const CHIP_ONLY = new Set(["desktop paper", "phone ink"]);
const type = (v) => `(() => { const t = ${FIELD}; t.focus(); t.value = ${J(v)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;

/** What a picture is checked for, of the message that holds `mark`. */
const LOOK = (mark) => `(() => {
  const vw = document.documentElement.clientWidth;
  const mes = [...document.querySelectorAll('.th article.me')].filter((e) => e.textContent.includes(${J(mark)}));
  const m = mes[0];
  const b = m?.querySelector('.me-b');
  const r = b?.getBoundingClientRect();
  const px = (n) => Math.round(n * 100) / 100;
  // Where the bubble's parts stand: what it carries first, then its words.
  const parts = [...(b?.children ?? [])].filter((e) => e.getBoundingClientRect().height > 0);
  const lists = parts.filter((e) => e.matches('.acs, .anl'));
  const words = parts[lists.length];
  const box = (e) => e.getBoundingClientRect();
  // A line's baseline: where an empty inline block stands on it, put in and taken out before anything is painted.
  const baseline = (e) => {
    const probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;width:0;height:0';
    e.prepend(probe);
    const y = probe.getBoundingClientRect().bottom;
    probe.remove();
    return y;
  };
  const place = m?.querySelector('.anl .anw code');
  const said = m?.querySelector('.anl .anx');
  const comp = document.querySelector('.th .comp')?.getBoundingClientRect();
  const chips = [...(m?.querySelectorAll('.acs.sent li, .anl li') ?? [])].map((c) => c.getBoundingClientRect());
  return {
    bubbles: mes.length,
    pending: mes.filter((e) => e.hasAttribute('data-pending')).length,
    queued: document.querySelectorAll('.qs .qt').length,
    refs: m?.querySelectorAll('.acs.sent[aria-label=References] li').length ?? 0,
    comments: m?.querySelectorAll('.anl[aria-label=Comments] li').length ?? 0,
    chipsInside: chips.every((c) => c.width > 0 && c.left >= -0.5 && c.right <= vw + 0.5),
    raw: !!m && /Attached:|pill-attached|pill-ref:|\\[\\[pill:/.test(m.textContent),
    inside: !!r && r.left >= -0.5 && r.right <= vw + 0.5 && r.top >= 0 && !!comp && r.bottom <= comp.top + 0.5,
    height: r ? px(r.height) : 0,
    listsFirst: lists.length > 0 && parts.slice(0, lists.length).every((e) => lists.includes(e)),
    top: r && parts.length ? px(box(parts[0]).top - r.top) : null,
    bottom: r && parts.length ? px(r.bottom - box(parts.at(-1)).bottom) : null,
    clear: lists.length && words ? px(box(words).top - box(lists.at(-1)).bottom) : null,
    // Apart by how much, where they share a line; on the phone the comment stands under its place.
    baselines: place && said ? (box(said).top >= box(place).bottom ? 'stacked' : px(baseline(said) - baseline(place))) : null,
    // One with a chip alone: as tall with the chip's 6px over it (where it stood before) as under it.
    chipOver: (() => {
      if (lists.length !== 1 || !lists[0].matches('.acs') || !words) return null;
      lists[0].style.margin = '6px 0 0';
      const h = px(box(b).height);
      lists[0].style.margin = '';
      return h;
    })(),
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
].filter(([d]) => !asked("only") || d === asked("only"))) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch, quiet: true });
  let proxy;
  try {
    const set = await app.run(`__pill.the().send("workspace.set_default_model", { model: "Sonnet 5.5", harness: "claude-code", effort: "Medium" }).answer`);
    if (!set.ok) throw new Error(J(set));
    proxy = await createLatencyProxy(app.port);
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: touch });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of modes) {
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      const inset = device === "phone" ? 8 : 12;
      const near = (a, b) => typeof a === "number" && Math.abs(a - b) <= 0.5;
      // `comment`: whether it has one; `picture` false: checked alone.
      const shoot = async (name, pending, { tall = 0, comment = true, picture = true } = {}) => {
        const look = LOOK(comment ? MARK : CHIP_MARK);
        const got = await app.run(look);
        if (picture) writeFileSync(join(out, `${name}.png`), Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
        const still = await app.run(look);
        const spaced = (l) => l.listsFirst && near(l.top, inset) && near(l.bottom, inset) && near(l.clear, comment ? 8 : 6) && (!comment ? l.baselines === null && near(l.chipOver, l.height) : device === "phone" ? l.baselines === "stacked" : near(l.baselines, 0));
        const ok = (l) => l.bubbles === 1 && l.pending === pending && l.queued === 0 && l.refs === 1 && l.comments === (comment ? 1 : 0) && spaced(l) && l.chipsInside && !l.raw && l.inside && l.empty && !l.sideways && l.coarse === touch && l.mode === mode && l.size[0] === width && l.size[1] === height && (!tall || Math.abs(l.height - tall) <= 1);
        const good = ok(got) && ok(still);
        if (!good) failed++;
        notes.push(`${good ? "ok  " : "FAIL"} ${name}: ${J(still)}`);
        console.log(notes.at(-1));
        return still.height;
      };
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${proxy.port}/?mode=${mode}` });
      await app.until(`location.port === ${J(String(proxy.port))} && typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`, 60_000);

      // The thread referred to, and one with an answer in it already, no turn running.
      const make = async (title) => {
        const id = await app.run(`__pill.the().newId("thr_")`);
        const made = await app.run(`__pill.the().send("thread.create", { id: ${J(id)}, project: null, title: ${J(title)} }).answer`);
        if (!made.ok) throw new Error(J(made));
        return id;
      };
      const other = await make("Billing retries, last quarter");
      const thread = await make("Payment retries");
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
      await app.until(`!!${FIELD} && !!document.querySelector('.th .comp .snd') && location.hash.includes(${J(thread)})`, 20_000);
      await app.run(type("Where do the payment retries stand?"));
      await app.run(`document.querySelector('.th .comp .snd').click()`);
      const REST = `(() => { const r = __pill.the().row('thread', ${J(thread)}); return !!r && r.state !== 'running' && r.state !== 'queued' && !(r.queued ?? []).length && !document.querySelector('.th .me-snt') && Number(r.last_seq) > 1; })()`;
      await app.until(REST, 90_000);

      const refer = () => app.run(`__pill.drafts.ref(${J(thread)}, { kind: 'thread', id: ${J(other)}, title: "Billing retries, last quarter" })`);
      await refer();
      await app.run(`__pill.drafts.note(${J(thread)}, 'Keep this under a minute', { path: 'src/billing/retry.ts', line: 42 })`);
      await app.run(type(`${MARK} as the comment says, and check it against what we decided before.`));
      /** Sends what the composer holds over a held line, shot on its way and once its copy is there. */
      const send = async (pendingName, settledName, opts) => {
        const mark = opts.comment ? MARK : CHIP_MARK;
        proxy.hold("thread.send_attached", { delayMs: HELD_MS });
        proxy.holdRows();
        const sent = Date.now();
        await app.run(`(document.querySelector('.th .comp .snd').click(), document.activeElement?.blur(), true)`);
        await proxy.seen("thread.send_attached");
        // The arrival's own motion over: the wait as it stands.
        await sleep(700);
        const tall = await shoot(pendingName, 1, opts);
        if (Date.now() - sent >= HELD_MS) (failed++, notes.push(`FAIL ${pendingName}: taken after the line let the message go`));
        proxy.releaseRows();
        await app.until(`${REST} && ${LOOK(mark)}.pending === 0 && ${LOOK(mark)}.bubbles === 1`, 90_000);
        await sleep(1_000);
        await app.run(`([...document.querySelectorAll('.th article.me')].find((e) => e.textContent.includes(${J(mark)}))?.scrollIntoView({ block: 'center' }), true)`);
        await sleep(600);
        await shoot(settledName, 0, { ...opts, tall, picture: opts.comment });
      };
      await send(`${tag}-1-pending`, `${tag}-2-settled`, { comment: true });
      if (CHIP_ONLY.has(`${device} ${mode}`)) {
        await refer();
        await app.run(type(`${CHIP_MARK} what we decided before, then tell me what is left.`));
        await send(`${tag}-3-chip-only`, `${tag}-3-chip-only, its copy (no picture)`, { comment: false });
      }
    }
  } finally {
    await proxy?.close().catch(() => {});
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n`);
if (failed) (console.error(`${failed} picture checks failed`), (process.exitCode = 1));
