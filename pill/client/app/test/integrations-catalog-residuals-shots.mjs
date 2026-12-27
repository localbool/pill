// Pictures of the integrations catalog residuals (#19691: M3, M4, N1; Review 1 #22073: m2, m3, m6) for looking at
// by eye: the UI quality gate's Layer 3 (engineering/ui-quality-gate). Each state at desktop (1440x900, a mouse), tablet
// (834x1194, a finger) and phone (390x844, a finger), in Ink and Paper, against the branch's own hub and stand-in nodes.
// Not a test: it says what it could not reach, and what each picture says, and goes on.
//
//   CHROME=… node test/integrations-catalog-residuals-shots.mjs <folder>     (SHOTS_VIEWS=desktop,tablet,phone)
//
// The states, each reached the way it is met, through the hub's own commands, with the sync worker stood in only
// where the state is a moment (as integrations-wave-b-shots.mjs stands in the catalog's answer):
// - cold: Docker's page before the workspace's health has come (the health row held back, the catalog silent on its
//   machine): "Pill has not heard yet whether …", never "offline", "Not answering" or "a machine that is gone".
// - gone-page: FFmpeg kept on the Linux build box, then the box revoked: "A machine that keeps it is gone, so other
//   machines cannot be let in.", with no "Only threads on …" after it (m6).
// - gone-away: FFmpeg's sheet opened from the Integrations list: "Open Audio & Video Converter" leads to its page, where
//   Runs on draws Move off the gone machine (Review 1 #24427 P2-2: one live machine is enough).
// - gone-sheet: FFmpeg's sheet from a thread on another machine on that connection, opened on its own page (m2b): "The
//   machine that keeps Audio & Video Converter is gone. Move it to another machine on its page first." in the sign-in's
//   place, no Runs on or way choice under it, and its foot Cancel and "Show machine", never an Add the hub would refuse
//   nor a move of the address (M1). Show machine closes it and puts the focus on Move's choice in Runs on.
// - move-confirm: a machine still here chosen there asks "Move"; in Paper it is moved, and Runs on names it.
// - flip-before / flip-after: DuckDB's sheet from a thread on another machine, "Other machines and sandboxes" on;
//   then a machine comes up, the catalog is read again, and Mac Studio's word turns to no (N1): the switch gives way
//   to "… cannot hold calls from other machines in a sandbox of its own …". The switch has the focus as it goes, and
//   the focus lands on the sheet's primary, else the sheet, never the page (Layer 4).
// Every sheet picture also says whether its body's last line is clear of the 24px fade at its foot, scrolled to its end
// (the phone fade, #22465 follow-up).
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "integrations-catalog-residuals-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const QUALITY = Number(process.env.SHOTS_QUALITY ?? 60);
const missed = [];
const notes = [];

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    try {
      return JSON.parse(String(e.stdout || "{}") || "{}");
    } catch {
      return { ok: false, error: String(e.stderr || e.message).slice(0, 300) };
    }
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const said = (o) => (o?.ok === false || o?.result?.ok === false ? `refused: ${J(o).slice(0, 300)}` : "ok");

/**
 * The sync worker, stood in where a state is a moment. Read from the address at the document's start (`hold`: the
 * health row held back; `hide`: a machine left out of the catalog's answer; `fake`: one more machine in the health,
 * down; `yes`: a machine said to hold calls from elsewhere), and changed later through `window.__shots` (`no`: a machine
 * said not to; `release()`: the health let through, that one more machine come up, the last health row given again, so
 * the catalog is read again as it is when a machine comes back).
 */
const STUB = `(() => {
  const q = new URLSearchParams(location.search);
  const S = (window.__shots = { hold: q.has("hold"), hide: q.get("hide") || "", fake: q.has("fake") ? "down" : "", yes: q.get("yes") || "", no: "", last: null, worker: null, reads: [] });
  const healthSubs = new Set();
  const catalogReqs = new Set();
  const downed = (row) => (!row || !S.fake ? row : { ...row, places: [...(row.places || []), { kind: "node", id: "nod_shots_elsewhere", name: "Elsewhere", up: S.fake === "up" }] });
  const Real = globalThis.Worker;
  globalThis.Worker = class extends Real {
    constructor(...a) {
      super(...a);
      S.worker = this;
      this.addEventListener("message", (ev) => {
        try {
          const d = ev.data;
          if (!d) return;
          if (d.op === "values" && Array.isArray(d.values)) {
            S.rev = d.rev;
            const kept = [];
            for (const v of d.values) {
              if (!healthSubs.has(v.sub)) kept.push(v);
              else {
                S.last = v;
                if (!S.hold) kept.push({ ...v, value: downed(v.value) });
              }
            }
            d.values = kept;
          }
          if (d.op === "reply" && catalogReqs.has(d.req)) {
            catalogReqs.delete(d.req);
            const caps = d.value && d.value.node_capabilities;
            if (caps) {
              if (S.hide) delete caps[S.hide];
              for (const [id, holds] of [[S.yes, true], [S.no, false]]) if (id) caps[id] = { ...(caps[id] || { profiles_v2: true, custom_plugins: false, os: "macos" }), sandboxes_integrations: holds, online: true };
            }
          }
        } catch {}
      });
    }
    postMessage(m, ...rest) {
      try {
        const subs = m && m.op === "sub" ? [m] : m && m.op === "subs" ? m.subs || [] : [];
        for (const s of subs) if (s && s.what && s.what.row && s.what.row.kind === "health") healthSubs.add(s.sub);
        if (m && m.op === "get" && m.ask && m.ask.what === "read" && m.ask.name === "integration.catalog") {
          catalogReqs.add(m.req);
          S.reads.push(m.ask.args && m.ask.args.only ? "caps" : "full");
        }
      } catch {}
      return super.postMessage(m, ...rest);
    }
  };
  S.release = () => {
    S.hold = false;
    if (S.fake) S.fake = "up";
    if (S.last && S.worker) S.worker.dispatchEvent(new MessageEvent("message", { data: { op: "values", values: [S.last], rev: S.rev } }));
  };
})();`;

/** Seeds what the pictures show, as a member makes it; the build box revoked last. */
function seed(app) {
  const hub = app.hub;
  const own = rows(hub, "node").filter((n) => !n.revoked && !n.sandbox);
  const studio = own.find((n) => /studio/i.test(String(n.name))) ?? own[0];
  const box = own.find((n) => /build box/i.test(String(n.name))) ?? own.find((n) => n.id !== studio?.id);
  const log = (what, o) => notes.push(`seed: ${what}: ${said(o)}`);
  log("connect docker", cmd(hub, "integration.connect", { integration_id: "docker", default_node: studio?.id }));
  log("docker profile", cmd(hub, "integration.profile_add", { integration_id: "docker", name: studio?.name ?? "Mac Studio", node: studio?.id, capability_tier: "standard" }));
  notes.push(`seed: signed in: ${J(signInSeeded(HUB, hub))}`);
  log("connect ffmpeg on the build box", cmd(hub, "integration.connect", { integration_id: "ffmpeg", default_node: box?.id }));
  log("revoke the build box", cmd(hub, "node.revoke", { node: box?.id }));
  notes.push(`seed: machines: studio ${studio?.name ?? "-"}, box ${box?.name ?? "-"} (revoked)`);
  return { studio, box };
}

const go = (app, screen) => app.run(`__pill.go({ project: null, screen: ${J(screen)} })`);
const settings = (app, area, ...path) => go(app, { kind: "settings-page", area, ...(path.length ? { path } : {}) });
const PAGE = `!!document.querySelector('.us-page #us-t')?.textContent`;
const SHEET = `!!document.querySelector('.u-sheet')`;
const text = (scope) => `(document.querySelector(${J(scope)})?.innerText ?? '')`;

async function open(app, mode, query) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  const q = new URLSearchParams(query);
  if (mode === "paper") q.set("mode", "paper");
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?${q}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(400);
}

/**
 * The sheet body's last line, scrolled to its end, against the fade at its foot: the gap between them in px (24 or
 * more is clear), and whether the body scrolls at all. Measured after the picture, so the picture is as it was met.
 */
const FADE = `(() => {
  const b = document.querySelector('.u-sheet .u-sheet-b');
  if (!b) return null;
  const top = b.scrollTop;
  b.scrollTop = b.scrollHeight;
  const r = document.createRange();
  r.selectNodeContents(b);
  const lines = [...r.getClientRects()].filter((x) => x.height > 0 && x.width > 0);
  const last = Math.max(...lines.map((x) => x.bottom));
  const gap = Math.round(b.getBoundingClientRect().bottom - last);
  const scrolls = b.scrollHeight > b.clientHeight + 1;
  b.scrollTop = top;
  return JSON.stringify({ gap, scrolls });
})()`;
const FADE_PX = 24;

/** One picture, at 1x, as WebP; with what the page says of the state and anything it must never say. */
async function shot(app, name, tag, { ready, scope, must = [], never = [], also }) {
  try {
    // Not ready in time is said, and the picture still taken: it shows what was there instead.
    const late = ready ? await app.until(ready, 15_000).then(() => "", () => "not ready in 15s") : "";
    await wait(450);
    const words = String(await app.run(text(scope)));
    const sideways = await app.run(`document.documentElement.scrollWidth - innerWidth`);
    const g = await app.send("Page.captureScreenshot", { format: "webp", quality: QUALITY });
    const file = `${name}-${tag}.webp`;
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    const bad = [...(late ? [late] : []), ...must.filter((m) => !words.includes(m)).map((m) => `missing "${m}"`), ...never.filter((n) => words.includes(n)).map((n) => `says "${n}"`), ...(sideways > 0 ? [`sideways ${sideways}px`] : [])];
    if (scope === ".u-sheet") {
      const f = JSON.parse(String((await app.run(FADE)) ?? "null"));
      if (!f) bad.push("no sheet body");
      else {
        notes.push(`${file}: fade gap ${f.gap}px${f.scrolls ? " (scrolls)" : ""}`);
        if (f.gap < FADE_PX) bad.push(`last line under the fade (${f.gap}px < ${FADE_PX}px)`);
      }
    }
    if (also) bad.push(...(await also()));
    const line = words.split("\n").find((l) => must.some((m) => l.includes(m))) ?? "";
    notes.push(`${file}: ${bad.length ? `FAIL ${bad.join("; ")}` : "ok"}${line ? ` | ${line.trim().slice(0, 220)}` : ""}`);
    if (bad.length) notes.push(`  it said: ${words.replace(/\s+/g, " ").slice(0, 900)}`);
    if (bad.length) missed.push(`${file}: ${bad.join("; ")}`);
  } catch (e) {
    missed.push(`${name}-${tag}: ${String(e.message ?? e).slice(0, 200)}`);
  }
}

const toHost = (app) => app.run(`(() => { const s = document.getElementById('int-host'); s?.scrollIntoView({ block: 'center' }); return !!s; })()`);
const toSay = (app) => app.run(`(() => { const p = [...document.querySelectorAll('.u-sheet .um-int-say, .u-sheet [role=switch], .u-sheet input[type=checkbox]')].pop(); p?.scrollIntoView({ block: 'center' }); return !!p; })()`);
const closeSheets = async (app) => {
  await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
};
const AWAY = ["offline", "Not answering", "Not connected", "a machine that is gone"];

async function walk(app, tag, w) {
  // cold: Docker's page before the health has come, the catalog silent on Mac Studio.
  await open(app, w.mode, { hold: "1", hide: w.studio.id });
  await settings(app, "integrations", "docker");
  await app.until(`${PAGE} && !!document.getElementById('int-host')`, 15_000).catch(() => {});
  await toHost(app);
  await shot(app, "cold-page", tag, { ready: `${text(".us-page")}.includes('Pill has not heard yet')`, scope: ".us-page", must: [`Pill has not heard yet whether ${w.studio.name} can hold calls from other machines.`], never: AWAY });

  // gone-page: FFmpeg, its one machine revoked.
  await open(app, w.mode, {});
  await settings(app, "integrations", "ffmpeg");
  await app.until(`${PAGE} && !!document.getElementById('int-host')`, 15_000).catch(() => {});
  await toHost(app);
  await shot(app, "gone-page", tag, { ready: `${text(".us-page")}.includes('is gone')`, scope: ".us-page", must: ["A machine that keeps it is gone, so other machines cannot be let in."], never: ["whether a machine that is gone", "Only threads on a profile's own machine", "Only threads on a machine that is gone"] });

  // gone-away: FFmpeg's sheet from the Integrations list: Open leads to its page, where Move is drawn.
  await settings(app, "integrations");
  await app.until(PAGE, 15_000).catch(() => {});
  await app.run(`__pill.integrations.openSetup({ integration: "ffmpeg", remote: true })`);
  await app.until(`${SHEET} && ${text(".u-sheet")}.includes('is gone')`, 10_000).catch(() => {});
  const awayPri = String(await app.run(`document.querySelector('.u-sheet .u-sheet-f .u-btn.pri')?.textContent?.trim() ?? ''`));
  await app.run(`document.querySelector('.u-sheet .u-sheet-f .u-btn.pri')?.click()`);
  await app.until(`!${SHEET} && !!document.querySelector('section[aria-labelledby=int-host] select')`, 15_000).catch(() => {});
  await toHost(app);
  await shot(app, "gone-away", tag, {
    ready: `!!document.querySelector('section[aria-labelledby=int-host] select')`,
    scope: ".us-page",
    must: ["A machine that is gone"],
    never: [],
    also: async () => {
      const opts = JSON.parse(String(await app.run(`JSON.stringify([...(document.querySelector('section[aria-labelledby=int-host] select')?.options ?? [])].map((o) => ({ name: o.textContent.trim(), off: o.disabled })))`)));
      notes.push(`gone-away-${tag}: primary "${awayPri}"; Move options ${J(opts)}`);
      const bad = [];
      if (awayPri !== "Open Audio & Video Converter") bad.push(`primary "${awayPri}"`);
      if (!opts.some((o) => o.off && o.name === "A machine that is gone")) bad.push("no gone placeholder in Move");
      if (!opts.some((o) => !o.off)) bad.push("no machine to move to");
      return bad;
    },
  });

  // gone-sheet: FFmpeg's sheet from a thread on another machine, opened on its own page.
  await app.run(`__pill.integrations.openSetup({ integration: "ffmpeg", remote: true })`);
  await app.until(SHEET, 10_000).catch(() => {});
  await shot(app, "gone-sheet", tag, {
    ready: `${text(".u-sheet")}.includes('is gone')`,
    scope: ".u-sheet",
    must: ["is gone. Move it to another machine on its page first.", "Show machine", "Cancel"],
    never: ["whether a machine that is gone", "so other machines cannot be let in", "Runs on", "A machine that is gone"],
    also: async () => {
      const pri = String(await app.run(`document.querySelector('.u-sheet .u-sheet-f .u-btn.pri')?.textContent?.trim() ?? ''`));
      notes.push(`gone-sheet-${tag}: primary "${pri}"`);
      return pri === "Show machine" ? [] : [`primary is "${pri}", not Show machine`];
    },
  });
  // Show machine: the sheet closes, the address stays, and the focus is on Move's choice.
  const hashBefore = String(await app.run(`location.hash`));
  await app.run(`document.querySelector('.u-sheet .u-sheet-f .u-btn.pri')?.click()`);
  await app.until(`!${SHEET} && document.activeElement === document.querySelector('section[aria-labelledby=int-host] select')`, 5000).catch(() => {});
  const landed = JSON.parse(String(await app.run(`JSON.stringify({ sheet: !!document.querySelector('.u-sheet'), focus: document.activeElement === document.querySelector('section[aria-labelledby=int-host] select'), hash: location.hash })`)));
  notes.push(`show-machine-${tag}: ${J(landed)}`);
  if (landed.sheet || !landed.focus || landed.hash !== hashBefore) missed.push(`show-machine-${tag}: ${J(landed)} (hash before ${hashBefore})`);
  // A machine still here chosen: Move asks first.
  const to = String(await app.run(`(() => { const s = document.querySelector('section[aria-labelledby=int-host] select'); const o = [...(s?.options ?? [])].find((x) => !x.disabled && x.value !== s.value); if (!o) return ''; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return o.textContent.trim(); })()`));
  await toHost(app);
  await shot(app, "move-confirm", tag, { ready: `!!document.querySelector('.u-confirm')`, scope: ".u-confirm", must: ["Move"], never: [] });
  if (w.mode === "paper" && to) {
    await app.run(`(() => { const b = [...document.querySelectorAll('.u-confirm button')].find((b) => b.textContent.trim() === 'Move'); b?.click(); return !!b; })()`);
    await app.until(`!document.querySelector('.u-confirm') && ${text("section[aria-labelledby=int-host]")}.includes(${J(to)}) && !${text("section[aria-labelledby=int-host]")}.includes('A machine that is gone')`, 10_000).catch(() => {});
    const moved = String(await app.run(text("section[aria-labelledby=int-host]")));
    const ok = moved.includes(to) && !moved.includes("A machine that is gone");
    notes.push(`moved-${tag}: to ${J(to)} ${ok ? "ok" : "FAIL"} | ${moved.replace(/\s+/g, " ").slice(0, 200)}`);
    if (!ok) missed.push(`moved-${tag}: Runs on still says ${moved.replace(/\s+/g, " ").slice(0, 200)}`);
  } else {
    await app.run(`(() => { const b = [...document.querySelectorAll('.u-confirm button')].find((b) => b.textContent.trim() === 'Cancel'); b?.click(); return !!b; })()`);
    await app.until(`!document.querySelector('.u-confirm')`, 5000).catch(() => {});
  }
  await closeSheets(app);

  // flip: DuckDB's sheet on Mac Studio, which says it holds calls from elsewhere; another machine said down meanwhile.
  await open(app, w.mode, { yes: w.studio.id, fake: "1" });
  await settings(app, "integrations", "duckdb");
  await app.until(PAGE, 15_000).catch(() => {});
  await app.run(`__pill.integrations.openSetup({ integration: "duckdb", remote: true, node: ${J(w.studio.id)} })`);
  await app.until(`${SHEET} && ${text(".u-sheet")}.includes('Other machines and sandboxes')`, 10_000).catch(() => {});
  // On: by default now (#26009); where it is not, as the member turns it on: the switch, then its confirm's Allow.
  const flipped = await app.run(`(() => { const t = [...document.querySelectorAll('.u-sheet .u-toggle')].find((x) => /Other machines and sandboxes/.test(x.textContent)); const s = t?.querySelector('[role=switch], button, input'); if (s?.getAttribute('aria-checked') === 'true' || s?.hasAttribute('data-checked')) return 'already on'; (s ?? t)?.click(); return !!t; })()`);
  await app.until(`!!document.querySelector('.u-confirm')`, 5000).catch(() => {});
  const allowed = await app.run(`(() => { const b = [...document.querySelectorAll('.u-confirm button')].find((b) => b.textContent.trim() === 'Allow'); b?.click(); return !!b; })()`);
  await app.until(`!document.querySelector('.u-confirm')`, 5000).catch(() => {});
  notes.push(`flip-${tag}: switch pressed ${flipped}, Allow pressed ${allowed}`);
  await toSay(app);
  await shot(app, "flip-before", tag, { ready: `${text(".u-sheet")}.includes('Other machines and sandboxes') && !!document.querySelector('.u-sheet .u-toggle [aria-checked=true], .u-sheet .u-toggle [data-checked]')`, scope: ".u-sheet", must: ["Other machines and sandboxes"], never: ["cannot hold calls"] });
  const before = await app.run(`JSON.stringify(window.__shots.reads)`).catch(() => "");
  // Layer 4: the switch holds the focus as its machine's word turns to no.
  const held = await app.run(`(() => { const s = [...document.querySelectorAll('.u-sheet .u-toggle')].find((x) => /Other machines and sandboxes/.test(x.textContent))?.querySelector('[role=switch], button, input'); s?.focus(); return !!s && document.activeElement === s; })()`);
  // Mac Studio's word turns to no; the machine said down comes up, so the catalog is read again.
  await app.run(`(() => { window.__shots.no = ${J(w.studio.id)}; window.__shots.yes = ""; window.__shots.release(); return true; })()`);
  await toSay(app);
  await shot(app, "flip-after", tag, {
    ready: `${text(".u-sheet")}.includes('cannot hold calls')`,
    scope: ".u-sheet",
    must: [`${w.studio.name} cannot hold calls from other machines in a sandbox of its own, so only threads on it can use`],
    never: [],
    also: async () => {
      const f = JSON.parse(String(await app.run(`JSON.stringify((() => { const a = document.activeElement; const s = document.querySelector('.u-sheet .u-sheet-in, .u-sheet.u-sheet-in'); return { body: !a || a === document.body, inSheet: !!s && s.contains(a), pri: !!a?.matches?.('.u-sheet-f .u-btn.pri'), sheet: a === s, what: a ? (a.className || a.tagName) + ' ' + (a.textContent || '').trim().slice(0, 40) : '' }; })())`)));
      notes.push(`flip-${tag}: focus held on the switch ${held}; after the flip on ${J(f.what)} (primary ${f.pri}, sheet ${f.sheet})`);
      return !held ? ["the switch never held the focus"] : f.body || !f.inSheet ? [`focus lost to the page (${f.what})`] : [];
    },
  });
  const after = await app.run(`JSON.stringify(window.__shots.reads)`).catch(() => "");
  notes.push(`flip-${tag}: catalog reads before ${before} after ${after}`);
  await closeSheets(app);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true, ...(process.env.SHOTS_DIST ? { dist: process.env.SHOTS_DIST } : {}) });
  try {
    const w = seed(app);
    if (!w.studio || !w.box) throw new Error("no Mac Studio or build box in the demo");
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m))) await walk(app, `${view}-${mode === "ink" ? "dark" : "light"}`, { ...w, mode });
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}\n` : "\nevery picture as asked\n"}`);
console.log(notes.join("\n"));
console.log(missed.length ? `shots: not as asked:\n  ${missed.join("\n  ")}` : "shots: every picture as asked");
