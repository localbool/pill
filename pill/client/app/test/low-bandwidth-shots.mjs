// Low-bandwidth mode on the real app, for looking at: Connections (Auto active, On), a reply's held pictures (dimensions and
// size, size alone, a long name, a caption), one loading beside one that failed, the word beside Health with its panel open
// (the phone: More, then Health), compact deliverable cards, the library's grid, an ask with review pictures, its card
// in a thread naming what it brings, and the In-app chat. Desktop 1440x900 (mouse), tablet 834x1194 and phone 390x844 (touch, coarse pointer), Ink (dark) and Paper
// (light), against a hub told to offer it (`PILL_HUB_FEATURES`). Every picture is a real file on the thread's machine or one
// the hub keeps, read through the hub; one read is held part way for its picture, and one is answered as a sandbox that
// sleeps is. The ask's pictures and the chat's are taken loading too, two compared in an ask, and the chat's once it is
// here: each stands where its tile stood. Not a test: what each frame measured goes to notes.txt beside it.
//
//   CHROME=/path/to/chrome node test/low-bandwidth-shots.mjs [<folder>]   (default test-results/low-bandwidth)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, rows, uploadKept } from "./deliverables-seed.mjs";
import { png, seedLibrary } from "./deliverables-library-seed.mjs";
import { HEALTH_WELL, homeServerUp } from "./home-server-up.mjs";
import { withHubEnv } from "./integrations-live-node.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const out = resolve(process.argv[2] ?? process.env.SHOTS_OUT ?? join(HERE, "../test-results/low-bandwidth"));
mkdirSync(out, { recursive: true });
const only = process.env.SHOTS_ONLY ? new RegExp(process.env.SHOTS_ONLY) : null;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const AUTO = { mode: "auto", slowLink: true, rttMs: 918 };
const ON = { mode: "on", rttMs: 918 };
const AWAY = "/workspace/qa/shots/";

/** A page as a browser draws one, with the grain of a photograph in its hero: a real screenshot's weight. */
function page(w, h, hue) {
  let s = 17 + hue;
  const grain = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 20) & 15;
  return png(w, h, (x, y) => {
    const [u, v] = [x / w, y / h];
    if (v < 0.07) return u > 0.05 && u < 0.14 && v > 0.025 && v < 0.045 ? [30, 32, 28] : [250, 250, 247];
    if (v < 0.55) {
      const g = grain();
      return [hue + 70 * v + g, 96 + 60 * u + g, 88 + 40 * v + g];
    }
    const card = [0.05, 0.36, 0.67].find((c) => u > c && u < c + 0.28 && v > 0.62 && v < 0.93);
    if (card === undefined) return [250, 250, 247];
    const line = Math.floor((v - 0.62) / 0.045);
    return line % 2 === 1 && u < card + 0.2 - line * 0.012 ? [120, 122, 114] : [238, 238, 232];
  });
}
const plot = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 400"><rect width="960" height="400" fill="#F4F4F1"/><g fill="#5A5C54">${Array.from({ length: 900 }, (_, i) => `<circle cx="${(i * 1.04 + 12).toFixed(2)}" cy="${(200 + 120 * Math.sin(i / 60) + (i % 17)).toFixed(2)}" r="1.8"/>`).join("")}</g></svg>`;

const PAGES = { "pricing-desktop.png": page(2880, 1800, 60), "checkout-ipad.png": page(1668, 2388, 40), "homepage-hero-second-round-with-the-warmer-ground-and-larger-type-desktop.png": page(1920, 1080, 90) };
const PHOTO = page(1600, 1200, 120);

const measure = `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  const doc = document.scrollingElement;
  const seen = (e) => e.getBoundingClientRect().width > 0;
  return {
    tiles: [...document.querySelectorAll('.limg-err')].filter(seen).map((t) => ({ at: box(t), words: t.innerText.replace(/\\n+/g, ' | '), over: t.scrollWidth > t.clientWidth, button: t.querySelector('button') ? box(t.querySelector('button')) : null })),
    photo: [...document.querySelectorAll('.iac-photo')].filter(seen).map(box), bubbles: [...document.querySelectorAll('.iac-run.out .iac-bub')].map(box),
    names: [...document.querySelectorAll('.limg-err-n, .dlc-name')].filter(seen).filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.textContent),
    figures: [...document.querySelectorAll('.limg-err-s')].filter(seen).filter((n) => { const r = n.getBoundingClientRect(), t = n.closest('.limg-err').getBoundingClientRect(), b = n.closest('.limg-err').querySelector('.limg-err-b')?.getBoundingClientRect(); return n.scrollWidth > n.clientWidth + 1 || r.right > t.right - 7 || (b && r.right > b.left && r.bottom > b.top && r.top < b.bottom); }).map((n) => n.textContent),
    cards: [...document.querySelectorAll('.dlc')].filter(seen).map((c) => ({ at: box(c), words: c.innerText.replace(/\\n+/g, ' | '), over: c.querySelector('.dlc-head').scrollWidth > c.querySelector('.dlc-head').clientWidth })),
    row: [...document.querySelectorAll('.dcx-lb .us-row')].map(box), foot: [...document.querySelectorAll('.sft')].map((f) => ({ at: box(f), mark: f.querySelector('.hm') ? box(f.querySelector('.hm')) : null, name: f.querySelector('.wsb .one') ? { at: box(f.querySelector('.wsb .one')), cut: f.querySelector('.wsb .one').scrollWidth > f.querySelector('.wsb .one').clientWidth } : null })),
    sideways: doc.scrollWidth > doc.clientWidth,
  };
})()`;

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  if (only && !only.test(device) && !/^(connections|thread|indicator|cards|library|ask|card|chat)/.test(process.env.SHOTS_ONLY)) continue;
  const touch = device !== "desktop";
  const app = await withHubEnv({ PILL_HUB_FEATURES: "low_bandwidth_mode,deliverables_library_v2" }, () => openApp({ width, height, hover: !touch, room: 8 }));
  let homeDown;
  try {
    homeDown = await homeServerUp(app);
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: device === "phone" });
    // A finger's scroll bars are drawn over the page and only while it scrolls: none in a picture of one.
    if (touch) await app.send("Emulation.setScrollbarsHidden", { hidden: true });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const lamp = join(dirname(app.hub), "files", "Film", "Lamp");
    mkdirSync(lamp, { recursive: true });
    for (const [name, bytes] of Object.entries(PAGES)) writeFileSync(join(lamp, name), bytes);
    writeFileSync(join(lamp, "weekly-signups.svg"), plot());
    const at = (name) => join(lamp, name);
    const world = await seedLibrary(app.hub);
    const project = world.project;
    const threadCalled = (title) => rows(app.hub, "thread").find((t) => t.title === title)?.id;
    const memberId = await app.run(`__pill.the().status.member`);
    const say = async (title, entries) => {
      const got = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: ${J(title)}, harness: "claude-code" }).answer`);
      if (!got.ok) throw new Error(J(got));
      const thread = got.output.row.id;
      const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread, entries: entries.map((e) => (e.me ? { kind: "message", from: { kind: "member", member: memberId }, text: e.me } : { kind: "text", text: e.it })) }) }).then((r) => r.json());
      if (!said.ok) throw new Error(J(said));
      return thread;
    };
    const held = await say("Pricing page captures", [
      { me: "Pull the pricing captures into one place." },
      { it: `The new page at desktop width:\n\n![](${at("pricing-desktop.png")})\n\nSignups since it went out:\n\n![](${at("weekly-signups.svg")})\n\nThe hero's second round:\n\n![](${at("homepage-hero-second-round-with-the-warmer-ground-and-larger-type-desktop.png")})\n\n![Checkout on an iPad, second round](${at("checkout-ipad.png")})` },
    ]);
    const mixed = await say("Checkout captures", [
      { me: "And last night's run?" },
      { it: `Two captures from it:\n\n![](${at("pricing-desktop.png")})\n\n![](${AWAY}checkout-phone.png)\n\nThe rest passed.` },
    ]);
    const photo = uploadKept(app.hub, "Alserkal table.jpg", "image/png", PHOTO);
    const first = uploadKept(app.hub, "checkout-ipad-first.png", "image/png", PHOTO);
    const asking = await say("Pricing page sign-off", [{ me: "Which one ships?" }, { it: "Both are ready to look at." }]);
    cmd(app.hub, "ask.raise", {
      thread: asking,
      title: "Which pricing page ships?",
      context: "Both are built and pass checks. The page goes out on Friday.",
      blocks: [
        { kind: "media", src: at("pricing-desktop.png"), title: "Pricing, desktop" },
        { kind: "gallery", title: "On an iPad", items: [{ src: at("checkout-ipad.png"), title: "Round two" }, { src: `pill-att://${first}`, title: "Round one" }] },
      ],
      parts: [{ kind: "choice", question: "Ship which?", options: [{ id: "two", label: "Round two", consequence: "Ships Friday." }, { id: "one", label: "Round one", consequence: "Ships today." }] }],
    });
    const ask = rows(app.hub, "ask").find((a) => a.title === "Which pricing page ships?");
    cmd(app.hub, "ask.raise", {
      thread: asking,
      title: "Keep the warmer hero?",
      context: "The two differ in their ground and type alone.",
      blocks: [{ kind: "compare", title: "The hero", items: [{ label: "Now", block: { kind: "media", src: at("pricing-desktop.png") } }, { label: "Warmer", block: { kind: "media", src: at("homepage-hero-second-round-with-the-warmer-ground-and-larger-type-desktop.png") } }] }],
      parts: [{ kind: "approve", action: "Keep the warmer hero", does: "Puts it on the pricing page.", where: "The pricing page", undo: "The first hero stays on file." }],
    });
    const compared = rows(app.hub, "ask").find((a) => a.title === "Keep the warmer hero?");
    const carded = await say("Hero sign-off", [{ me: "Is the hero ready?" }, { it: "Both widths are done. Say the word and it goes out." }]);
    cmd(app.hub, "ask.raise", {
      thread: carded,
      title: "Put the new hero live?",
      context: "It has passed every check at both widths.",
      attachments: [{ kind: "file", at: at("pricing-desktop.png") }, { kind: "file", at: at("checkout-ipad.png"), title: "On an iPad" }, { kind: "file", at: at("weekly-signups.svg") }],
      parts: [{ kind: "approve", action: "Put it live", does: "Puts the new hero on the pricing page.", where: "The pricing page", undo: "The first hero stays on file." }],
    });
    await wait(1500);

    const load = async (mode) => {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && __pill.whole !== false && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 45_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      // The sandbox that sleeps answers as the hub does for one; one of `slow` gives its first piece and waits for good.
      await app.run(`(() => { const p = __pill.the(), real = p.files; window.__slow = false; p.files = async (a) => {
        if (a?.what !== 'file') return real.call(p, a);
        if (String(a.path).startsWith(${J(AWAY)})) return { piece: { error: "the thread's sandbox is away" } };
        if (!window.__slow) return real.call(p, a);
        if (a.offset > 0) await new Promise(() => {});
        return real.call(p, a);
      };
      const read = p.read; p.read = async (name, a, ...more) => {
        if (!window.__slow || !a?.attachment) return read.call(p, name, a, ...more);
        // Straight to the hub a photo this small is one piece: a slow relay's (128 KiB) is what shows one on its way.
        if (a.offset > 0) await new Promise(() => {});
        return read.call(p, name, { ...a, length: Math.min(a.length, 128 * 1024) }, ...more);
      }; return true; })()`);
    };
    const show = (p) => app.run(`(__pill.showLowBandwidth(${J(p)}), true)`);
    const go = (place) => app.run(`(__pill.go(${J(place)}), true)`);
    const shot = async (mode, scene) => {
      const name = `${scene}--${device}-${mode === "ink" ? "dark" : "light"}`;
      await app.run(`(document.activeElement?.blur?.(), __pill.toasts.dismissAll(), true)`);
      await wait(700);
      await app.shot(join(out, `${name}.png`));
      notes.push(`${name}: ${J(await app.run(measure))}`);
      console.log(`shot ${name}`);
    };
    const scene = async (name, fn) => {
      if (only && !only.test(name) && !only.test(device)) return;
      try {
        await fn();
      } catch (e) {
        notes.push(`${name} ${device}: FAILED ${String(e.message ?? e).slice(0, 500)}`);
        console.log(notes.at(-1));
        process.exitCode = 1;
      }
    };
    const tiles = (n) => app.until(`[...document.querySelectorAll('.limg-err')].filter((t) => t.querySelector('.limg-err-s')?.textContent).length >= ${n}`, 30_000);

    for (const mode of ["ink", "paper"]) {
      await load(mode);
      await scene("connections", async () => {
        await show(AUTO);
        await go({ project: null, screen: { kind: "settings-page", area: "devices", path: ["connections"] } });
        await app.until(`!!document.querySelector('.dcx-lb .us-row-s')`, 20_000);
        await shot(mode, "connections-auto-active");
        await show(ON);
        await shot(mode, "connections-on");
      });
      await scene("thread", async () => {
        await show(AUTO);
        await go({ project, screen: { kind: "thread", id: held } });
        await tiles(4);
        await shot(mode, "thread-held");
        await go({ project, screen: { kind: "thread", id: mixed } });
        // This thread's own two, the last one's gone: one held, one whose sandbox is away.
        await app.until(`(() => { const t = [...document.querySelectorAll('.th .limg-err')]; return t.length === 2 && t[0].dataset.why === 'held' && !!t[0].querySelector('.limg-err-s bdi') && t[1].dataset.why === 'away'; })()`, 30_000);
        await app.run(`(window.__slow = true, document.querySelector('.th .limg-err .limg-err-b').click(), true)`);
        await app.until(`/^\\d.* MB \\/ /.test(document.querySelector('.th [data-loading] .limg-err-s')?.textContent ?? '')`, 20_000);
        await shot(mode, "thread-loading-failed");
        await app.run(`(window.__slow = false, true)`);
      });
      await scene("indicator", async () => {
        await show(AUTO);
        await app.until(HEALTH_WELL, 20_000);
        if (device === "phone") {
          await go({ project: null, screen: { kind: "none" } });
          await app.until(`!!document.querySelector('.u-dock-b[data-tab=more]')`, 20_000);
          await app.run(`(document.querySelector('.u-dock-b[data-tab=more]').click(), true)`);
          await app.until(`document.querySelector('.u-more-health .u-more-v')?.textContent === 'Low bandwidth'`, 20_000);
          await shot(mode, "indicator-more");
          await app.run(`(document.querySelector('.u-more .u-more-health').click(), true)`);
          await app.until(`!!document.querySelector('.u-more-hp [data-low-bandwidth]')`, 20_000);
          await shot(mode, "indicator-health");
          await app.run(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
          await load(mode);
        } else {
          await go({ project, screen: { kind: "thread", id: held } });
          await app.until(`document.querySelector('.sft .fw2')?.getBoundingClientRect().width > 0`, 20_000);
          await shot(mode, "indicator-foot");
          await app.run(`(document.querySelector('.sft .hm').click(), true)`);
          await app.until(`!!document.querySelector('.hp [data-low-bandwidth]')`, 20_000);
          await shot(mode, "indicator-health");
          await app.run(`(document.querySelector('.sft .hm').click(), true)`);
        }
      });
      await scene("cards", async () => {
        await show(AUTO);
        await go({ project, screen: { kind: "thread", id: threadCalled("Launch pack for the board") } });
        await app.until(`document.querySelectorAll('.th .dlc[data-compact] .dlc-size').length >= 2`, 30_000);
        await shot(mode, "cards-compact");
      });
      await scene("library", async () => {
        await show(AUTO);
        await go({ project, screen: { kind: "deliverables" } });
        await app.until(`document.querySelectorAll('.dlx-c').length >= 4`, 30_000);
        await wait(1200);
        await shot(mode, "library-grid");
      });
      await scene("ask", async () => {
        await show(AUTO);
        await go({ project, screen: { kind: "needs", ask: ask.id } });
        await tiles(3);
        await shot(mode, "ask-review");
        await app.run(`(window.__slow = true, [...document.querySelectorAll('.main.akv .limg-err-b')].slice(0, 2).forEach((b) => b.click()), true)`);
        await app.until(`document.querySelectorAll('.main.akv [data-loading] .limg-err-s').length === 2`, 20_000);
        await wait(1500);
        await shot(mode, "ask-loading");
        await app.run(`(window.__slow = false, true)`);
        await go({ project, screen: { kind: "needs", ask: compared.id } });
        await app.until(`document.querySelectorAll('.main.akv .rbk-ci .limg-err-s bdi').length === ${device === "phone" ? 1 : 2}`, 30_000);
        await shot(mode, "ask-compare");
      });
      await scene("card", async () => {
        await show(AUTO);
        await go({ project, screen: { kind: "thread", id: carded } });
        await app.until(`document.querySelectorAll('.th .ask-att-c').length === 3`, 30_000);
        await shot(mode, "ask-card");
      });
      await scene("chat", async () => {
        await show(AUTO);
        const now = Date.now();
        const min = (n) => now - n * 60_000;
        await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 7, thread: held, typing: false, reactions: {}, messages: [
          { message_id: "m1", side: "out", text: "Morning! Can you move my 2pm with Tariq to Thursday afternoon?", at: min(9), read_at: min(8.5) },
          { message_id: "m2", side: "in", text: "Done. Moved to Thursday 15:00, and Tariq confirmed.", at: min(8) },
          { message_id: "m3", side: "out", text: "", at: min(6), read_at: min(5.5), attachments: [{ id: photo, name: "Alserkal table.jpg", media_type: "image/jpeg", image: true }] },
          { message_id: "m4", side: "out", text: "Save this spot in Alserkal for next time Sam visits", at: min(5.9), read_at: min(5.5) },
          { message_id: "m5", side: "in", text: "Saved to your Dubai spots note with the photo.", at: min(5) },
        ] } })})`);
        await go({ project: null, screen: { kind: "in-app" } });
        await tiles(1);
        await shot(mode, "chat-held");
        await app.run(`(window.__slow = true, document.querySelector('.iac-held .limg-err-b').click(), true)`);
        await app.until(`/^\\d.* [KM]B \\/ /.test(document.querySelector('.iac-held [data-loading] .limg-err-s')?.textContent ?? '')`, 20_000);
        await shot(mode, "chat-loading");
        await app.run(`(window.__slow = false, document.querySelector('.iac-held .limg-err-b').click(), true)`);
        await wait(600);
        await app.run(`(document.querySelector('.iac-held .limg-err-b').click(), true)`);
        await app.until(`(() => { const i = document.querySelector('.iac-held .iac-photo img'); return !!i && i.complete && i.naturalWidth > 0; })()`, 30_000);
        await shot(mode, "chat-loaded");
        await app.run(`__pill.inApp.standIn(null)`);
      });
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.stack ?? e).slice(0, 800)}`);
    console.log(notes.at(-1));
    process.exitCode = 1;
  } finally {
    homeDown?.();
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
