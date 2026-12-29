#!/usr/bin/env node
// A rollout over thirteen projects and the workspace on the real app (`seedRollout`), for the UI gate's visual pass:
// Desktop (1440x900, a mouse), Tablet (834x1194, a finger) and Phone (390x844, a finger), in Dark and Light. Each frame
// is measured too: nothing wider than its box, a finger's 44px, pills alone, numbers in reading order, answers on one
// line where there is room, no line or shadow at rest but the one between two places. Findings go to audit.json beside the shots; any is a failure.
//
//   CHROME=… node test/asks-cross-project-bundle-shots.mjs --out <folder> [--frames desktop,tablet,phone] [--modes ink,paper]

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOVER_FLAGS, openApp } from "./browser.mjs";
import { J, cmd, rows, seedAsks, seedRollout, sleep } from "./asks-interactive-world.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = flag("out", "/tmp/xps-shots");
const MODES = flag("modes", "ink,paper").split(",");
const FRAMES = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([name]) => flag("frames", "desktop,tablet,phone").split(",").includes(name));
const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
mkdirSync(OUT, { recursive: true });
process.env.PILL_DEMO_HUB_ENV = J({ ...JSON.parse(process.env.PILL_DEMO_HUB_ENV || "{}"), PILL_HUB_FEATURES: "cross_project_settings_propose" });

const audit = [];
let taken = 0;
for (const [frame, width, height, finger] of FRAMES) {
  const app = await openApp({ width, height, webgl: true, chrome: finger ? FINGER : HOVER_FLAGS });
  try {
    const project = app.world.projects[0];
    const asks = seedAsks(app.hub, project);
    const lead = rows(app.hub, "ask").find((a) => a.id === asks.bundle.id).thread;
    const s = seedRollout(app.hub, project, lead);
    // One answered, some of each, to read back; its last part's no goes with twelve yeses.
    const past = seedRollout(app.hub, project, lead, " (last week)").rollout;
    cmd(app.hub, "ask.answer_many", { answers: past.parts.map((p, i) => ({ ask: past.id, part: p.id, value: { kind: i === 2 ? "no" : "yes" } })), through: "web" });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width < 600 });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const page = (ask) => `document.querySelector(${J(`.main.akv[data-ask="${ask.id}"]`)})`;
    const v = page(s.rollout);
    const open = async (ask) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(ask.id)} } })`);
      await app.until(`${page(ask)}?.querySelectorAll('.abn-h').length > 0`, 20_000);
      // The page is the one kept from the shot before: its index folded again.
      await app.run(`(() => { const d = ${page(ask)}.querySelector('.abn-ix'); if (d) d.open = false; return true; })()`);
    };
    const card = (ask) => `[...document.querySelectorAll('article.ask')].find((c) => c.querySelector('h3 span')?.textContent === ${J(ask.title)})`;
    const inThread = async (ask, ready) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(lead)} } })`);
      await app.until(`!!${card(ask)}?.querySelector(${J(ready)})`, 20_000);
      await atTop(ask);
    };
    // The thread still fills in above it: the card counts as brought up once it stayed there.
    const atTop = async (ask) => {
      for (let i = 0, held = 0; i < 40 && held < 4; i++) {
        const off = await app.run(`(() => { const c = ${card(ask)}; const was = c.getBoundingClientRect().top; c.scrollIntoView({ block: "start" }); return Math.abs(c.getBoundingClientRect().top - was); })()`);
        held = off < 1 ? held + 1 : 0;
        await sleep(150);
      }
    };
    const act = (label) => `(() => { const b = [...${v}.querySelectorAll('.akb-acts > .btn')].find((x) => x.textContent.trim() === ${J(label)}); b?.click(); return !!b; })()`;
    const pick = (part, value) => `(${v}.querySelector('.akq[data-part="${part}"] input[value="${value}"]').click(), true)`;
    const reads = (label) => app.until(`[...${v}.querySelectorAll('.akb-acts > .btn')].some((b) => b.textContent.trim() === ${J(label)})`, 5_000);
    const load = async (mode) => {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
    };
    const SHOTS = [
      ["ask", () => open(s.rollout)],
      [
        "ask-groups",
        async () => {
          await open(s.rollout);
          await app.run(`(${v}.querySelectorAll('.abn-h')[2].scrollIntoView({ block: "start" }), true)`);
        },
      ],
      [
        "ask-index",
        async () => {
          await open(s.rollout);
          await app.run(`(() => { const d = ${v}.querySelector('.abn-ix'); d.open = true; d.scrollIntoView({ block: "center" }); return true; })()`);
        },
      ],
      ["thread-card", () => inThread(s.rollout, ".abn-c"), s.rollout],
      ["thread-card-few", () => inThread(s.few, ".aki-card"), s.few],
      [
        "inbox-row",
        async () => {
          await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
          await app.until("document.querySelectorAll('li.akr, li.mbi-ask').length > 0", 20_000);
        },
      ],
      [
        "ask-edit",
        async () => {
          await open(s.rollout);
          await app.run(`(${v}.querySelector('.akq[data-part="c1"] .aki-edit').click(), true)`);
          await app.until(`!!${v}.querySelector('.akq[data-part="c1"] .aki-ed-box')`, 5_000);
          await app.run(`(${v}.querySelectorAll('.abn-h')[1].scrollIntoView({ block: "start" }), true)`);
        },
      ],
      // Quick review, where a mouse has 1 to 9 on the answers the keys pick.
      ...(finger
        ? []
        : [
            [
              "ask-review",
              async () => {
                const at = `document.querySelector('.main.akv[data-review-queue]')?.dataset.ask`;
                await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs" } })`);
                await app.until("!!document.querySelector('.main.akn .rq-go')", 20_000);
                await app.run("(document.querySelector('.main.akn .rq-go').click(), true)");
                await app.until(`!!${at}`, 20_000);
                for (let i = 0; i < 40 && (await app.run(at)) !== s.rollout.id; i++) {
                  await app.run("(document.activeElement?.blur(), window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })), true)");
                  await sleep(400);
                }
                await app.until(`${at} === ${J(s.rollout.id)} && !!${v}.querySelector('.akq[data-rq-opt-target] .aop-o')`, 10_000);
                const key = await app.run(`getComputedStyle(${v}.querySelector('.akq[data-rq-opt-target] .aop-o'), "::after").content`);
                if (!key || key === "none") throw new Error("no key on the answers");
              },
            ],
          ]),
      [
        "ask-some",
        async (mode) => {
          // Read afresh: the fields opened for the shot before are closed.
          await load(mode);
          await open(s.rollout);
          await app.run(pick("c14", "yes"));
          await reads("Approve the rest");
          await app.run(`(${v}.querySelector(${J(width < 600 ? ".akb" : '.akq[data-part="c14"]')}).scrollIntoView({ block: ${J(width < 600 ? "end" : "center")} }), true)`);
        },
      ],
      [
        "ask-mixed",
        async () => {
          await open(s.rollout);
          await app.run(act("Approve the rest"));
          await reads("Undo");
          for (const part of ["c1", "c14"]) await app.run(pick(part, "no"));
          await reads("Send 14 answers");
          await app.run(`(${v}.querySelector(${J(width < 600 ? ".akb" : '.akq[data-part="c14"]')}).scrollIntoView({ block: ${J(width < 600 ? "end" : "start")} }), true)`);
        },
      ],
      ["ask-answered", () => open(past)],
    ];
    for (const mode of MODES) {
      await load(mode);
      for (const [name, prep, carded] of SHOTS) {
        const at = `${frame}-${mode === "ink" ? "dark" : "light"}-${name}`;
        const found = [];
        try {
          await prep(mode);
        } catch (e) {
          found.push(`prep: ${String(e?.message ?? e).slice(0, 300)}`);
        }
        await app.run("document.fonts.ready.then(() => true)");
        await sleep(1_200);
        if (carded) {
          await atTop(carded);
          const top = await app.run(`${card(carded)}.getBoundingClientRect().top`);
          if (top < -1 || top > height / 4) found.push(`the card is not in sight: its top at ${Math.round(top)}`);
        }
        found.push(
          ...(await app.run(`(() => {
            const out = [];
            const seen = (e) => e.getClientRects().length > 0;
            const de = document.documentElement;
            if (de.scrollWidth > innerWidth + 1) out.push("sideways scroll: " + de.scrollWidth);
            for (const e of document.querySelectorAll(".abn, .abn-c, .abn-h, .akb, .akb-acts, .akl")) if (seen(e) && e.scrollWidth > e.clientWidth + 1) out.push("overflow inside " + e.className + ": " + e.scrollWidth + " > " + e.clientWidth);
            for (const e of document.querySelectorAll(".abn-acts > .btn, .akb-acts > .btn")) if (seen(e)) {
              const r = e.getBoundingClientRect(), c = getComputedStyle(e);
              if (r.left < 7 || r.right > innerWidth - 7) out.push("at the edge: " + e.textContent.trim());
              if (e.scrollWidth > e.clientWidth + 1) out.push("cut: " + e.textContent.trim());
              if (parseFloat(c.borderTopLeftRadius) < Math.min(r.height / 2, 22) - 1) out.push("not a pill: " + e.textContent.trim() + " " + c.borderTopLeftRadius);
              if (c.boxShadow !== "none" || (parseFloat(c.borderTopWidth) > 0 && !/, 0\\)$|transparent/.test(c.borderTopColor))) out.push("a line or a shadow: " + e.textContent.trim());
            }
            for (const q of document.querySelectorAll(".akq")) if (seen(q)) {
              const w = q.getBoundingClientRect(), h = q.querySelector(":scope > .akq-h").getBoundingClientRect(), b = q.querySelector(":scope > .akq-b").getBoundingClientRect();
              if (Math.abs(h.left - w.left) > 1 || w.width - b.width > 1) out.push("a question off its column: " + q.dataset.part);
            }
            for (const e of document.querySelectorAll(".abn-i")) if (seen(e)) {
              const r = e.getBoundingClientRect();
              if (Math.abs(r.width - 20) > 0.5 || Math.abs(r.height - 20) > 0.5) out.push("a mark of another size: " + r.width + " by " + r.height + " beside " + e.parentElement.textContent.trim().slice(0, 40));
            }
            const page = document.querySelector(".main.akv .akv-parts[data-bundle]");
            if (page && seen(page)) {
              const ns = [...page.querySelectorAll(".akq > .akq-h > .n")].map((e) => Number(e.textContent));
              if (ns.some((n, i) => n !== i + 1)) out.push("numbers out of reading order: " + ns.join(" "));
              if (innerWidth >= 600) for (const l of page.querySelectorAll(".aop-list")) if (new Set([...l.children].map((o) => Math.round(o.getBoundingClientRect().top))).size > 1) out.push("answers over two lines: " + l.closest(".akq").dataset.part);
              if ([...page.querySelectorAll(".aki-pal")].some(seen)) out.push("a harness drawn twice");
            }
            const ws = [...document.querySelectorAll(".abn-r > .abn-w")].filter(seen).map((e) => Math.round(e.getBoundingClientRect().left));
            if (new Set(ws).size > 1) out.push("what changes on ragged edges: " + ws.join(" "));
            for (const e of document.querySelectorAll(".abn-r > .abn-n")) if (seen(e) && e.scrollWidth > e.clientWidth + 1) out.push("a place cut: " + e.textContent.trim());
            if (${finger}) for (const e of document.querySelectorAll(".abn-k")) if (seen(e) && e.getBoundingClientRect().height < 43.5) out.push("an index line under 44px: " + e.getBoundingClientRect().height);
            if (${finger}) for (const e of document.querySelectorAll(".abn-acts > .btn, .abn-ix > summary, .akv-parts[data-bundle] :is(.abn-cm, .aop-o), .akb button, article.ask .abn-c ~ .acts > :is(.btn, .lk)")) if (seen(e) && e.getBoundingClientRect().height < 43.5) out.push("under 44px: " + e.textContent.trim() + " " + e.getBoundingClientRect().height);
            for (const e of document.querySelectorAll(".abn, .abn-c, .abn-h, .akb-rb, .akb-acts, .akl-qi")) if (e.textContent.includes("\\u00b7")) out.push("a mid-dot in " + e.className);
            return out;
          })()`)),
        );
        await app.shot(join(OUT, `${at}.png`));
        taken++;
        if (found.length) audit.push({ at, found });
      }
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(OUT, "audit.json"), J(audit, null, 2));
console.log(`shots: ${taken}, with findings: ${audit.length}`);
for (const a of audit) console.log(`${a.at}: ${a.found.join("; ")}`);
process.exit(audit.length ? 1 : 0);
