// Pictures for the Layer 3 visual audit of board waves/active #9130 (itm_01M9C1C5E0GJRT5M1G8NFTHKQN, Step 4): the
// Assistant's residuals M2/M5 and the #20687 fix, at a computer's 1440x900 with a mouse, an iPad's 834x1194 and a
// phone's 390x844 with a finger, in Ink (dark) and Paper (light).
//
//   preapprove     Pre-approve's sheet over five channels, two of them iMessage: "iMessage" and "iMessage (Sendblue)"
//                  each whole and told apart (#20687: both read "iMessa…" at 390), WhatsApp, Telegram, Email.
//   channels       Channels and routines: the same two lines told apart in the list.
//   requests-list  Requests (stacked screens only; side by side the list is in the two pictures after it).
//   someone-new    A request from a sender known only by an opaque id: "Someone new", no id anywhere.
//   named-opaque   A request from a named sender known only by an opaque id: their name and the line, no id.
//   chat-telegram  A Telegram chat with a contact reached by a numeric user_id (a real hub with the built-in plugins):
//                  the facts beside it leave the address out; no id on screen.
//
// Each picture's page is read for what it must show (names whole and apart, no opaque id, nothing sideways): anything
// found is noted in notes.json and the script exits 1. Beside each PNG, a WebP of the same frame (`webp/`, scaled by
// SHOTS_SCALE, default 0.75 for the computer and the iPad, 1 for the phone), small enough to hand off from a sandbox
// that keeps only its job's printed output; SHOTS_PRINT=1 prints each as `SHOT <file> <base64>` at the end.
// SHOTS_DEVICES=desktop,phone and SHOTS_MODES=ink take only those.
// CHROME=… node test/assistant-residuals-r3-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubRows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = resolve(process.argv[2] ?? "assistant-residuals-r3-shots");
mkdirSync(join(out, "webp"), { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];
const asId = (prefix, n) => `${prefix}_01JDAS${String(n).padStart(20, "0")}`;
const OPAQUE = /7123456789|5550777|5550001|user:\d/;

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false, scale: 0.75 },
  { name: "tablet", width: 834, height: 1194, finger: true, scale: 0.75 },
  { name: "phone", width: 390, height: 844, finger: true, scale: 1 },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

const SIDEWAYS = `(() => { const d = document.documentElement; return d.scrollWidth > innerWidth + 1 ? ['page ' + d.scrollWidth + '>' + innerWidth] : []; })()`;
/** Pre-approve's Channel parts: each name, whether it is cut short, its box; and the control's box. */
const PARTS = `(() => {
  const seg = document.querySelector('.apd .aseg[aria-labelledby=ap-ll]');
  const b = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  return { seg: b(seg), parts: [...seg.querySelectorAll(':scope > [data-slot=segmented-control-item]')].map((p) => { const n = p.querySelector('.asegl'); return { name: n.textContent, cut: n.scrollWidth > n.clientWidth + 0.5, box: b(p) }; }) };
})()`;

async function setup(app, d) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
  if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}
async function load(app, d, mode) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!__pill.assistant && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
}
async function go(app, tab, sel = null) {
  await app.run(`__pill.go({ project: null, screen: ${J({ kind: "assistant", tab, ...(sel ? { sel } : {}) })} })`);
  await app.until(`!!document.querySelector('.asx .alp')${sel ? " && !!document.querySelector('.asx .adp .adh h2')" : ""}`, 15_000);
  await wait(400);
}
async function shot(app, d, mode, scene, check) {
  const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${scene}.png`;
  await wait(500);
  await app.shot(join(out, file));
  const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 72, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: Number(process.env.SHOTS_SCALE ?? d.scale) } });
  writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
  const found = (await app.run(SIDEWAYS)).map((x) => `sideways: ${x}`);
  const seen = check ? await check(found) : {};
  screens.push({ file, ...seen, found });
  if (found.length) notes.push(`${file}: ${found.join("; ")}`);
}
const noOpaque = (app, within) => async (found) => {
  const text = await app.run(`document.querySelector(${J(within)})?.innerText ?? ''`);
  if (OPAQUE.test(text)) found.push(`an opaque id on screen: ${text.match(OPAQUE)[0]}`);
  return {};
};

for (const d of DEVICES) {
  // The Assistant's own stand-in (__pill.assistant.fixture, `opaque`): two iMessage lines and senders known by ids.
  let app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    await setup(app, d);
    for (const mode of MODES) {
      try {
        await load(app, d, mode);
        await app.run(`__pill.assistant.fixture({ opaque: true })`);
        const stacked = async () => app.run(`document.querySelector('main.asx').classList.contains('astk')`);

        await go(app, "lines");
        await shot(app, d, mode, "channels", async (found) => {
          const rows = await app.run(`[...document.querySelectorAll('.asx .alp .chrow[data-id^="line:"] .u-row-n')].map((e) => e.textContent.trim())`);
          if (!(rows.includes("iMessage") && rows.includes("iMessage (Sendblue)"))) found.push(`channels read ${J(rows)}`);
          if (new Set(rows).size !== rows.length) found.push(`two channels alike: ${J(rows)}`);
          return { rows };
        });

        await go(app, "requests");
        if (await stacked()) await shot(app, d, mode, "requests-list", noOpaque(app, ".asx"));
        await go(app, "requests", asId("arq", 10));
        await shot(app, d, mode, "someone-new", async (found) => {
          const title = await app.run(`document.querySelector('.asx .adp .adh h2')?.textContent.trim()`);
          if (title !== "Someone new") found.push(`title ${J(title)}`);
          await noOpaque(app, ".asx")(found);
          return { title };
        });
        await go(app, "requests", asId("arq", 11));
        await shot(app, d, mode, "named-opaque", async (found) => {
          const title = await app.run(`document.querySelector('.asx .adp .adh h2')?.textContent.trim()`);
          const meta = await app.run(`document.querySelector('.asx .adp .adh .ameta')?.innerText.trim() ?? ''`);
          if (title !== "Rami Haddad") found.push(`title ${J(title)}`);
          await noOpaque(app, ".asx")(found);
          return { title, meta };
        });

        await go(app, "requests");
        await app.run(`document.querySelector('.asx .apreb').click()`);
        await app.until(`!!document.querySelector('.apd form.apf .aseg[aria-labelledby=ap-ll] .asegl')`, 15_000);
        await shot(app, d, mode, "preapprove", async (found) => {
          const m = await app.run(PARTS);
          const names = m.parts.map((p) => p.name);
          if (!(names.includes("iMessage") && names.includes("iMessage (Sendblue)"))) found.push(`channels read ${J(names)}`);
          if (new Set(names).size !== names.length) found.push(`two channels alike: ${J(names)}`);
          const cut = m.parts.filter((p) => p.cut).map((p) => p.name);
          if (cut.length) found.push(`cut short: ${J(cut)}`);
          if (d.finger && m.parts.some((p) => p.box[3] < 44)) found.push(`a part under 44px: ${J(m.parts.map((p) => p.box))}`);
          return { parts: m };
        });
        await app.run(`document.querySelector('.apd button[aria-label="Close"]').click()`);
        await app.until(`!document.querySelector('.apd')`);
      } catch (e) {
        notes.push(`${d.name} ${mode} fixture: ${String(e?.message ?? e).slice(0, 300)}`);
      }
    }
  } finally {
    await app.close();
  }

  // A real hub with the built-in plugins: a Telegram chat with Sam, reached by a numeric user_id.
  app = await openApp({ bare: true, plugins: true, width: d.width, height: d.height, hover: !d.finger });
  try {
    await setup(app, d);
    const send = (name, args) => app.run(`__pill.the().send(${J(name)}, ${J(args)}).answer.then((a) => ({ ok: a.ok, reason: a.reason ?? '' }))`);
    let sam = null;
    for (const mode of MODES) {
      try {
        await load(app, d, mode);
        if (!sam) {
          for (const [n, a] of [
            ["channel.add", { name: "Telegram", plugin: "dev.pill.telegram", settings: { base_url: "http://127.0.0.1:9" }, secrets: [{ name: "bot_token", value: "1:tg-a" }], assistant: false }],
            ["channel.update", { channel: "Telegram", own_address: { kind: "user_id", address: "7123456789" } }],
            ["contact.add", { name: "Sam", addresses: [{ channel: "Telegram", address: "5550001", kind: "user_id" }] }],
          ]) {
            const r = await send(n, a);
            if (!r.ok) throw new Error(`${n}: ${r.reason}`);
          }
          for (let i = 0; i < 50 && !sam; i++, await wait(100)) sam = hubRows(app.hub, "contact").find((c) => c.name === "Sam")?.id ?? null;
          if (!sam) throw new Error("Sam never reached the record");
          const r = await send("assistant.contact.set_tier", { contact: sam, access: { tier: "trusted" } });
          if (!r.ok) throw new Error(`set_tier: ${r.reason}`);
        }
        await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "Telegram", contact: ${J(sam)} } })`);
        await app.until(`document.querySelector('.s10k #cc-t')?.textContent === 'Sam'`, 15_000);
        // The facts sit beside the chat on a wide screen; stacked, they open from the chat's header.
        const FACTS = `:is(.s10k .ccx, .ccsheet) .u-facts`;
        const facts = `!!document.querySelector(${J(FACTS + " dt")})`;
        await wait(400);
        if (!(await app.run(facts))) {
          // Stacked: the facts open in a sheet from the header's About button (the last of its tools).
          await app.run(`[...document.querySelectorAll('.s10k .ccbar .cctools button')].at(-1)?.click()`);
        }
        await app.until(facts, 10_000).catch(() => notes.push(`${d.name} ${mode}: the chat's facts never drew`));
        await shot(app, d, mode, "chat-telegram", async (found) => {
          const f = await app.run(`[...document.querySelectorAll(${J(FACTS + " div")})].map((x) => [x.querySelector('dt')?.textContent, x.querySelector('dd')?.textContent])`);
          if (!f.length) found.push("no facts drawn");
          if (f.some(([k]) => /address/i.test(k ?? ""))) found.push(`an address among the facts: ${J(f)}`);
          await noOpaque(app, ".s10k")(found);
          await noOpaque(app, ".ccsheet")(found);
          return { facts: f };
        });
      } catch (e) {
        notes.push(`${d.name} ${mode} chat: ${String(e?.message ?? e).slice(0, 300)}`);
        await app.shot(join(out, `${d.name}-${mode}-chat-error.png`)).catch(() => {});
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), J({ notes, screens }, null, 2));
console.log(J({ notes, screens }, null, 2));
if (process.env.SHOTS_PRINT === "1") {
  for (const s of screens) {
    const w = s.file.replace(/\.png$/, ".webp");
    console.log(`SHOT ${w} ${readFileSync(join(out, "webp", w)).toString("base64")}`);
  }
}
process.exit(notes.length ? 1 : 0);
