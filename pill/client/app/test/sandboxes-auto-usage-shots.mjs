// Pictures of cloud sandbox providers with threads and jobs running (itm_01MA4WR7899877CGHXGD59H3AK, after
// itm_01MA0E2BKC0NXY0MBT0CWCRMDZ), for the UI Quality Gate's Step 3. Each provider's row says what runs there now and
// nothing else: "83 threads and 45 jobs running", "57 threads running", "4 jobs running", "Nothing running" (and
// singular, "1 thread and 1 job running"), never who uses it, "active", "Heavy jobs" or "(auto)". Eleven projects start
// their runs on `sandbox:auto`; that, heavy jobs and pins stay on each provider's page, in its "Used by" row. Live counts
// are stood in (`__pill.sandboxJobs.fixture`, by the providers' order). Pictured: Settings, Places (its Cloud sandboxes
// section), Places, Cloud sandboxes (Providers), each provider's page with its "Used by" row, and "Remove Jobs Cloud?"
// (its Threads and Jobs counted as its row counts them; still no project), at the desktop (1440x900, a mouse), a tablet
// (834x1194, a finger) and a phone (390x844, a finger), each in Ink and Paper. Each picture's words are checked too: it
// exits 1 when they are wrong.
// CHROME=… node test/sandboxes-auto-usage-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const rows = (hub, kind) => {
  const o = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString());
  return (Array.isArray(o) ? o : (o?.result ?? [])).map((r) => r?.row ?? r);
};
const madeId = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? null;

// A stand-in provider: its describe, list and count are files the harness writes beside it.
const PLUGIN = `#!/bin/sh
here=$(dirname "$0")
case "$1" in
  describe) cat "$here/describe.json" ;;
  list) cat "$here/items.json" ;;
  count) cat "$here/count.json" ;;
  warm) printf '%s\\n' '{"bases":[],"next":null}' ;;
  status) printf '{"id":"%s","state":"running"}\\n' "$3" ;;
  create) printf '%s\\n' '{"error":{"code":"unavailable","message":"no room now"}}'; exit 1 ;;
  endpoint) printf '%s\\n' '{"error":{"code":"unavailable","message":"not reachable from here"}}'; exit 1 ;;
  *) printf '%s\\n' '{"error":{"code":"unsupported"}}'; exit 3 ;;
esac
`;

const THREADS = { active_count: true, live_sandboxes: true, image: true, age: true, resources: true };
const PROVIDERS = [
  { name: "Home Sandbox", active: 57, fields: THREADS, capabilities: { endpoint: true }, heavy: false },
  { name: "Jobs Cloud", active: 97, fields: THREADS, capabilities: { endpoint: true }, heavy: true },
  { name: "Job Pool", active: 4, fields: { active_count: true }, capabilities: {}, heavy: false },
];
const PROJECTS = ["Atlas", "Birch", "Cedar", "Dune", "Elm", "Fjord", "Grove", "Harbor", "Iris", "Juniper", "Kestrel", "Linden"];
// A project pinned to Home Sandbox whose name alone is wider than a phone's line (#20653 P2-1): its part wraps inside
// its column, in the row and in Used by, never past it and never cut.
const LONG = "Unified Desktop and Mobile Web UX Redesign Wave Two";
// What runs on each provider now, stood in in the providers' order (the three added, then the stand-in's two), and
// each row's one line from it.
const RUNNING = {
  "Home Sandbox": { threads_running: 83, running: 45 },
  "Jobs Cloud": { threads_running: 57, running: 0 },
  "Job Pool": { threads_running: 0, running: 4 },
  "Spare pool": { threads_running: 0, running: 0 },
  "Burst pool": { threads_running: 1, running: 1 },
};
const WANT_ROW = {
  "Home Sandbox": "83 threads and 45 jobs running",
  "Jobs Cloud": "57 threads running",
  "Job Pool": "4 jobs running",
  "Spare pool": "Nothing running",
  "Burst pool": "1 thread and 1 job running",
};
const WANT_USED = { "Home Sandbox": `${LONG}, 11 projects (auto)`, "Jobs Cloud": "Heavy jobs, 11 projects (auto)", "Job Pool": "4 active" };

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];

let failed = 0;
const check = (what, got, want) => {
  const ok = want instanceof RegExp ? want.test(got) : got === want;
  console.log(`${ok ? "ok" : "FAIL"} ${what}: ${J(got)}${ok ? "" : ` (want ${want})`}`);
  if (!ok) failed++;
};

// SHOTS_FORMAT=webp (SHOTS_QUALITY, 0-100) for small pictures to hand on; png by default.
const FORMAT = process.env.SHOTS_FORMAT === "webp" ? "webp" : "png";
const QUALITY = Number(process.env.SHOTS_QUALITY ?? 80);
// SHOTS_VIEWS=desktop,phone: only those views (one job each, side by side).
const ONLY = (process.env.SHOTS_VIEWS ?? "").split(",").map((v) => v.trim()).filter(Boolean);

async function shoot(app, name) {
  await wait(400);
  const { data } = await app.send("Page.captureScreenshot", { format: FORMAT, ...(FORMAT === "webp" ? { quality: QUALITY } : {}), captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.${FORMAT}`), Buffer.from(data, "base64"));
  console.log(`shot ${name}`);
}

async function mode(app, m) {
  await app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);
  await wait(250);
}

async function openSettings(app, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places", path: ${J(path)} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 15_000);
}

const row = (name) => `[...document.querySelectorAll('.us-page .us-rows > li')].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === ${J(name)})`;
const text = (el) => `((${el})?.textContent ?? '').replace(/\\s+/g, ' ').trim()`;
const line = (name) => text(`${row(name)}?.querySelector('.us-row-s')`);
const pageText = text(`document.querySelector('.us-page')`);
const NEVER = /Not used yet|Nothing yet|Used by \S|\u00b7/;
// Never under a provider's name on a list (itm_01MA4WR7899877CGHXGD59H3AK).
const NEVER_ROW = /active|Unused|Heavy jobs|projects?\b|\(auto\)|role|discussions/i;
const partsOf = (el) => `[...((${el})?.querySelectorAll('.sbx-part') ?? [])].map((x) => x.textContent.trim())`;
// How a row's parts sit (#20653 P2-1), in Used by: in their box with nothing past either edge and nothing cut (start
// clipping included), none over another; the short parts each on one line, and how tall the long one is (two lines or
// more where it wraps).
const fitOf = (el) => `(() => {
  const li = ${el};
  const holder = li?.querySelector('.us-row-v');
  const box = holder?.getBoundingClientRect();
  const ps = [...(li?.querySelectorAll('.sbx-part') ?? [])].map((x) => ({ t: x.textContent.trim(), r: x.getBoundingClientRect() }));
  const over = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const cut = [holder, ...(li?.querySelectorAll('.sbx-parts, .us-row-v') ?? [])].filter(Boolean).map((v) => v.scrollWidth - v.clientWidth);
  return {
    n: ps.length,
    inBox: !!box && ps.every(({ r }) => r.left >= box.left - 1 && r.right <= box.right + 1),
    apart: ps.every((a, i) => ps.every((b, j) => j <= i || !over(a.r, b.r))),
    shortOneLine: ps.filter(({ t }) => t !== ${J(LONG)}).every(({ r }) => r.height <= 24),
    longH: Math.round(ps.find(({ t }) => t === ${J(LONG)})?.r.height ?? 0),
    cut: Math.max(0, ...cut),
  };
})()`;
async function fits(app, what, el, wraps) {
  const f = await app.run(fitOf(el));
  const ok = f.n > 0 && f.inBox && f.apart && f.shortOneLine && f.cut <= 1 && (!wraps || f.longH > 24);
  check(`${what} parts in their box, apart, never cut${wraps ? ", the long one wrapped" : ""}`, ok ? "ok" : J(f), "ok");
}
// A row's status line: in its column, never cut, clear of the row's end ("#1 Primary") by 8px or more, no parts.
const lineFitOf = (el) => `(() => {
  const li = ${el};
  const s = li?.querySelector('.us-row-s');
  const r = s?.getBoundingClientRect();
  const end = li?.querySelector('.us-row-v')?.getBoundingClientRect();
  const holder = s?.parentElement?.getBoundingClientRect();
  return {
    has: !!r,
    parts: li?.querySelectorAll('.sbx-part').length ?? 0,
    inBox: !!r && !!holder && r.left >= holder.left - 1 && r.right <= holder.right + 1,
    clearEnd: !r || !end || r.right + 8 <= end.left || r.bottom <= end.top || r.top >= end.bottom,
    cut: s ? Math.max(0, s.scrollWidth - s.clientWidth) : 0,
  };
})()`;
async function lineFits(app, what, el) {
  const f = await app.run(lineFitOf(el));
  check(`${what} line in its column, clear of the rank, never cut, no parts`, f.has && f.parts === 0 && f.inBox && f.clearEnd && f.cut <= 1 ? "ok" : J(f), "ok");
}
// The row's end says its rank among several.
const endOf = (el) => `((${el})?.querySelector('.us-row-v')?.textContent ?? '').trim()`;
const overflow = `document.documentElement.scrollWidth - innerWidth`;

const dir = mkdtempSync(join(tmpdir(), "pill-sbx-auto-"));
const plugins = PROVIDERS.map((p, i) => {
  const at = join(dir, `p${i}`, `pill-sandbox-p${i}`);
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, PLUGIN);
  chmodSync(at, 0o755);
  writeFileSync(join(dirname(at), "describe.json"), J({ api: 1, name: p.name, secrets: [], fields: p.fields, capabilities: p.capabilities }));
  const items = p.fields.live_sandboxes
    ? Array.from({ length: p.active }, (_, k) => ({ id: `bx_${i}${String(k).padStart(3, "0")}`, name: `pill-run-${String(k + 1).padStart(3, "0")}`, vcpu: 2, mem_gb: 4, image: "ubuntu-24.04", up_s: 300 + k * 60 }))
    : [];
  writeFileSync(join(dirname(at), "items.json"), J({ sandboxes: items, next: null }));
  writeFileSync(join(dirname(at), "count.json"), J({ active: p.active }));
  return at;
});

for (const [view, width, height, finger] of VIEWS.filter(([v]) => !ONLY.length || ONLY.includes(v))) {
  const app = await openApp({ width, height, hover: !finger, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    PROVIDERS.forEach((p, i) => {
      const added = cmd(app.hub, "sandbox_provider.add", { kind: "custom", name: p.name, plugin: plugins[i], use_for_heavy_jobs: p.heavy });
      if (added.ok !== true) throw new Error(`${p.name} not added: ${J(added)}`);
    });
    const ws = rows(app.hub, "workspace")[0];
    const ids = Object.fromEntries(PROVIDERS.map((p) => [p.name, ws.sandbox_providers.find((x) => x.name === p.name)?.id]));
    for (const p of PROVIDERS) {
      const got = ws.sandbox_providers.find((x) => x.id === ids[p.name]);
      if (!!got?.use_for_heavy_jobs !== p.heavy) {
        const set = cmd(app.hub, "sandbox_provider.update", { provider: ids[p.name], use_for_heavy_jobs: p.heavy });
        if (set.ok !== true) throw new Error(`${p.name} heavy jobs not set: ${J(set)}`);
      }
    }
    // Eleven live projects, each starting its runs on `sandbox:auto` (one archived, left out).
    let live = rows(app.hub, "project").filter((x) => x.state !== "archived");
    for (const name of PROJECTS) {
      if (live.length >= 11) break;
      if (live.some((x) => x.name === name)) continue;
      const id = madeId(cmd(app.hub, "project.create", { name }));
      if (!id) throw new Error(`project ${name} not made`);
      live = rows(app.hub, "project").filter((x) => x.state !== "archived");
    }
    const auto = live.slice(0, 11);
    const rest = live.slice(11);
    for (const x of auto) {
      const set = cmd(app.hub, "project.set_target", { project: x.id, target: "sandbox:auto" });
      if (set.ok !== true && !/already/.test(J(set))) throw new Error(`${x.name} not on auto: ${J(set)}`);
    }
    // Any seeded past eleven run on the machine, so the count is the one pictured.
    for (const x of rest) cmd(app.hub, "project.set_target", { project: x.id, target: null });
    check(`${view} projects on auto`, auto.length, 11);
    // The long-named project, pinned to Home Sandbox alone (not on auto: the eleven stay eleven).
    const long = madeId(cmd(app.hub, "project.create", { name: LONG }));
    if (!long) throw new Error("long project not made");
    const pin = cmd(app.hub, "project.set_target", { project: long, target: `sandbox:${ids["Home Sandbox"]}` });
    if (pin.ok !== true) throw new Error(`long project not pinned: ${J(pin)}`);
    const phone = view === "phone";
    // Live counts stood in, by the providers' order: the three added, then the stand-in's two.
    const order = rows(app.hub, "workspace")[0].sandbox_providers.map((x) => x.name);
    const counts = [...order, "Spare pool", "Burst pool"].map((name) => ({ max: 8, queued: 0, cap_blocked: 0, overflow: "never", overflow_wait_s: 90, ...(RUNNING[name] ?? { threads_running: 0, running: 0 }) }));
    await app.run(`window.__pill.sandboxJobs.fixture(${J(counts)})`);

    // Settings, Places: its Cloud sandboxes section.
    await openSettings(app);
    await app.until(`!!document.querySelector('.us-page .sbxs') && ${line("Home Sandbox")} === ${J(WANT_ROW["Home Sandbox"])} && ${line("Spare pool")} === 'Nothing running'`, 60_000);
    for (const name of Object.keys(WANT_ROW)) {
      check(`${view} places row ${name}`, await app.run(line(name)), WANT_ROW[name]);
      check(`${view} places row ${name} never who uses it`, await app.run(line(name)), new RegExp(`^(?![\\s\\S]*(${NEVER_ROW.source}))`, "i"));
      check(`${view} places row ${name} parts`, J(await app.run(partsOf(row(name)))), J([]));
      await lineFits(app, `${view} places row ${name}`, row(name));
    }
    check(`${view} places never "Not used yet, N"`, await app.run(pageText), new RegExp(`^(?![\\s\\S]*(${NEVER.source}))`));
    check(`${view} places nothing past the screen`, (await app.run(overflow)) <= 1, true);
    for (const m of ["ink", "paper"]) {
      await mode(app, m);
      await app.run(`document.querySelector('.us-page .sbxs').scrollIntoView({ block: 'center' }); true`);
      await shoot(app, `${view}-${m}-places`);
    }

    // Places, Cloud sandboxes: the Providers.
    await openSettings(app, "sandboxes");
    await app.until(`${line("Home Sandbox")}.startsWith(${J(WANT_ROW["Home Sandbox"])}) && ${line("Spare pool")}.startsWith('Nothing running')`, 30_000);
    for (const name of Object.keys(WANT_ROW)) {
      // Its status, then its size chips (SP-0b), if it has any.
      const said = text(`${row(name)}?.querySelector('.us-row-s .sbx-line')?.firstChild`);
      check(`${view} providers row ${name}`, await app.run(said), WANT_ROW[name]);
      check(`${view} providers row ${name} never who uses it`, await app.run(said), new RegExp(`^(?![\\s\\S]*(${NEVER_ROW.source}))`, "i"));
      check(`${view} providers row ${name} parts`, J(await app.run(partsOf(row(name)))), J([]));
      await lineFits(app, `${view} providers row ${name}`, row(name));
    }
    check(`${view} providers ranks`, J(await app.run(`[...document.querySelectorAll('.us-page .us-rows[aria-label=Providers] > li')].map((li) => ${endOf("li")})`)), /#1 Primary.*#2 Failover/);
    check(`${view} providers never "Not used yet, N"`, await app.run(pageText), new RegExp(`^(?![\\s\\S]*(${NEVER.source}))`));
    check(`${view} providers nothing past the screen`, (await app.run(overflow)) <= 1, true);
    for (const m of ["ink", "paper"]) {
      await mode(app, m);
      await app.run(`${row("Home Sandbox")}.scrollIntoView({ block: 'center' }); true`);
      await shoot(app, `${view}-${m}-providers`);
    }

    // Each provider's page: "Used by".
    for (const name of Object.keys(WANT_USED)) {
      const slug = name.toLowerCase().replace(/\W+/g, "-");
      await openSettings(app, "sandboxes", ids[name]);
      await app.until(`document.querySelector('.us-page #us-t')?.textContent === ${J(name)} && !!${row("Used by")}`, 20_000);
      const used = text(`${row("Used by")}?.querySelector('.us-row-v')`);
      await app.until(`${used} === ${J(WANT_USED[name])}`, 20_000).catch(() => {});
      check(`${view} ${name} used by`, await app.run(used), WANT_USED[name]);
      check(`${view} ${name} page never "Nothing yet" or "None" beside active ones`, await app.run(used), /^(?!(Nothing yet|None)$)/);
      check(`${view} ${name} page no mid-dot`, await app.run(pageText), /^(?![\s\S]*\u00b7)/);
      check(`${view} ${name} page nothing past the screen`, (await app.run(overflow)) <= 1, true);
      if (name !== "Job Pool") await fits(app, `${view} ${name} used by`, row("Used by"), phone && name === "Home Sandbox");
      for (const m of ["ink", "paper"]) {
        await mode(app, m);
        await app.run(`${row("Used by")}.scrollIntoView({ block: 'center' }); true`);
        await shoot(app, `${view}-${m}-page-${slug}`);
      }
    }

    // "Remove Jobs Cloud?": what runs there stops, its Threads counted as its row counts them; no project is listed, as
    // `sandbox_provider_gone` leaves auto alone.
    await openSettings(app, "sandboxes", ids["Jobs Cloud"]);
    await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'Jobs Cloud' && !!document.querySelector('.us-page .us-danger button')`, 20_000);
    for (const m of ["ink", "paper"]) {
      await mode(app, m);
      await app.run(`document.querySelector('.us-page .us-danger button').click()`);
      await app.until(`!!document.querySelector('.pcf .us-stops, .pcf .us-none')`, 10_000);
      if (m === "ink") {
        check(`${view} remove lead`, await app.run(text(`document.querySelector('.pcf p.q')`)), "These stop.");
        const stops = await app.run(`[...document.querySelectorAll('.pcf .us-stops > li')].map((li) => ${text("li")})`);
        check(`${view} remove lists no project, discussion or role`, stops.join(" | "), /^(?![\s\S]*(Projects|Discussions|Roles))/);
        check(`${view} remove counts its threads as its row does`, stops.join(" | "), /Threads\D*57\b/);
        check(`${view} remove no node word`, await app.run(text(`document.querySelector('.pcf')`)), /^(?![\s\S]*\bnodes?\b)/i);
      }
      await shoot(app, `${view}-${m}-remove`);
      await app.run(`document.querySelector('.pcf [data-cancel]').click()`);
      await app.until(`!document.querySelector('.pcf')`, 10_000);
    }
    await app.run(`window.__pill.sandboxJobs.clear()`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${view}: ${String(e.message).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
