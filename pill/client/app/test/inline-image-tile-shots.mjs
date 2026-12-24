// Pictures a reply could not show, on the real app (md/LocalImage.tsx): a thread's reply, told as a node tells it
// (`/__demo/say`), with a picture drawn in place, a link to a PDF, and the tiles a picture that fails becomes: Source
// offline (twice), Preview unavailable, and Too large with Open file; and a picture inside a link that cannot be shown
// (only its words, in the link's ink and underline, its status token muted). Desktop 1440x900 (mouse), tablet 834x1194 and
// phone 390x844 (touch, coarse pointer), Ink (dark) and Paper (light). Every read is the hub's own through the node,
// but the two on the sandbox that slept: those are answered with the hub's own words for one
// (`crates/hub/src/files.rs` SANDBOX_AWAY), as the demo has no sandbox to put to sleep. Not a test: what each
// picture measured (each tile's box, its actions' sizes, any overflow) goes to notes.txt beside it.
//
//   CHROME=/path/to/chrome node test/inline-image-tile-shots.mjs [<folder>]   (default test-results/inline-image-tile)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const out = resolve(process.argv[2] ?? process.env.SHOTS_OUT ?? join(HERE, "../test-results/inline-image-tile"));
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

/** The hub's words for a thread's sandbox that slept (`crates/hub/src/files.rs` SANDBOX_AWAY). */
const SANDBOX_AWAY = "the thread's sandbox is away";
/** Where the pictures on the sandbox that slept were. */
const AWAY = "/workspace/qa/shots/";

const CHART = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 200" width="480" height="200"><rect width="480" height="200" fill="#F4F4F1"/><g fill="#5A5C54">${[62, 88, 74, 120, 104, 138, 150]
  .map((h, i) => `<rect x="${36 + i * 62}" y="${172 - h}" width="38" height="${h}" rx="3"/>`)
  .join("")}</g><rect x="36" y="172" width="410" height="1.5" fill="#121311"/></svg>`;

const measure = `(() => {
  const box = (e) => e.getBoundingClientRect();
  const doc = document.scrollingElement;
  const tiles = [...document.querySelectorAll('.th .limg-err')].map((t) => {
    const b = box(t), col = t.closest('.pz-w') ? box(t.closest('.pz-w')) : null;
    return {
      name: t.querySelector('.limg-err-n')?.textContent ?? '', status: t.querySelector('.limg-err-s')?.textContent ?? '',
      w: Math.round(b.width), h: Math.round(b.height), col: col ? Math.round(col.width) : null,
      over: t.scrollWidth > t.clientWidth || (col ? b.right > col.right + 0.5 : false),
      actions: [...t.querySelectorAll('button')].map((a) => { const r = box(a); return a.textContent + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + getComputedStyle(a).color; }),
      ink: { name: getComputedStyle(t.querySelector('.limg-err-n')).color, text: getComputedStyle(t).getPropertyValue('--u-text').trim() },
    };
  });
  const linked = [...document.querySelectorAll('.th a .limg-xl')].map((x) => {
    const a = x.closest('a'), n = x.querySelector('.limg-err-n'), s = x.querySelector('.limg-err-s'), cs = (e) => getComputedStyle(e);
    return { name: n.textContent, status: s.textContent, ink: cs(n).color === cs(a).color, underline: cs(n).textDecorationLine, underlineInk: cs(n).textDecorationColor === cs(a).textDecorationColor, statusInk: cs(s).color, statusLine: cs(s).textDecorationLine, buttons: a.querySelectorAll('button').length };
  });
  return { tiles, linked, pdf: [...document.querySelectorAll('.th button.limg-f')].map((b) => b.textContent), drawn: [...document.querySelectorAll('.th img.limg-i')].filter((i) => i.complete && i.naturalWidth > 0).length, docOverflow: doc.scrollWidth > doc.clientWidth };
})()`;

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    // The files the reply names, on the machine the thread runs on: a chart drawn in place, a picture too large to show
    // (over 16 MiB), and the PDF the demo writes; one it names is not there at all.
    const lamp = join(dirname(app.hub), "files", "Film", "Lamp");
    mkdirSync(lamp, { recursive: true });
    writeFileSync(join(lamp, "weekly-signups.svg"), CHART);
    const big = Buffer.alloc((16 << 20) + 4096);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(big);
    writeFileSync(join(lamp, "poster-8k.png"), big);
    const at = (name) => join(lamp, name);
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Checkout QA run", harness: "claude-code" }).answer`);
    if (!made.ok) throw new Error(J(made));
    const id = made.output.row.id;
    const memberId = await app.run(`__pill.the().status.member`);
    if (!/^mem_/.test(memberId ?? "")) throw new Error(`no member id: ${J(memberId)}`);
    const reply =
      `Signups climbed all week:\n\n![Weekly signups](${at("weekly-signups.svg")})\n\n` +
      `The checkout captures from last night's run:\n\n` +
      `![Checkout · iPad landscape](${AWAY}checkout-ipad.png)\n\n` +
      `![Checkout · phone](${AWAY}checkout-phone.png)\n\n` +
      `Full run log: [![Checkout · desktop](${AWAY}checkout-desktop.png)](${at("checkout-run.md")})\n\n` +
      `![Onboarding mockup v2](${at("onboarding-mockup-v2.png")})\n\n` +
      `![Launch poster](${at("poster-8k.png")})\n\n` +
      `Notes: ![Lamp notes](${at("lamp-notes.pdf")})`;
    const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, {
      method: "POST",
      body: J({ thread: id, entries: [{ kind: "message", from: { kind: "member", member: memberId }, text: "Pull last night's checkout captures into one place." }, { kind: "text", text: reply }] }),
    }).then((r) => r.json());
    if (!said.ok) throw new Error(J(said));
    await wait(1200);
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      // The sandbox that slept: its files answered as the hub answers them, every other read the hub's own.
      await app.run(`(() => { const p = __pill.the(); const real = p.files; p.files = (args) => args && args.what === 'file' && String(args.path ?? '').startsWith(${J(AWAY)}) ? Promise.resolve({ piece: { error: ${J(SANDBOX_AWAY)} } }) : real.call(p, args); return true; })()`);
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
      await app.until(`document.querySelectorAll('.th .limg-err').length === 4 && !!document.querySelector('.th a .limg-xl') && [...document.querySelectorAll('.th img.limg-i')].some((i) => i.complete && i.naturalWidth > 0)`, 30_000);
      await wait(800);
      // The tiles in view, the picture above them where the screen has room.
      await app.run(`(document.querySelector('.th .limg-err').scrollIntoView({ block: ${J(device === "phone" ? "start" : "center")} }), true)`);
      await wait(500);
      const m = await app.run(measure);
      const name = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      await app.shot(join(out, `${name}.png`));
      notes.push(`${name}: ${J(m)}`);
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 400)}`);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
