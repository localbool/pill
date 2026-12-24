// A Settings page's picks and selects paint from their column's edge (Control Start-Edge Alignment), against a real
// hub. A phone's chip takes a 6px clear border as a tap edge and hangs -6 so its paint sits on the line (board9c.css);
// a Settings page (`.us-page`) draws its picks with no border (detail-pages.css), so it must take the hang off too,
// else every pick there paints from 6 left of the label over it. Measured in a Who uses it sheet (General >
// Resources), whose fields are Access's (Reach: Projects, Personal & Home, Which, Channels), at a phone (390x844, a
// finger), a tablet (834x1194, a finger) and a desktop (1440x900, a mouse), in Ink and Paper. Picks to a finger stay
// 44 tall. With SHOTS set to a folder, each is pictured there too (the UI gate's Layer 3).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.SHOTS ? resolve(process.env.SHOTS) : "";
// png by default; SHOTS_FMT=webp for a small pack (a job's output carries it home).
const FMT = process.env.SHOTS_FMT === "webp" ? "webp" : "png";


const section = `[...document.querySelectorAll('.us-page section')].find((s) => s.querySelector('h2')?.textContent.trim() === 'Resources')`;
const rowOf = (name) => `[...(${section}?.querySelectorAll('.us-rows > li') ?? [])].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === ${J(name)})`;
const FORM = `document.querySelector('form[aria-label="Who uses GPU box"]')`;
const choose = (label, value) => `(() => {
  const row = [...${FORM}.querySelectorAll('.stfr')].find((r) => r.querySelector('.kl')?.textContent === ${J(label)});
  const s = row.querySelector('select');
  s.value = ${J(value)};
  s.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;
/** Each row of the sheet whose field starts with a select or a pick: the label's, the field column's (its content box)
 *  and the control's edges. */
const edges = `(() => [...${FORM}.querySelectorAll('.stfr')].map((r) => {
  const v = r.querySelector(':scope>.stfv');
  const c = v?.querySelector(':scope>.sel select, :scope>.pks .chip');
  if (!c || !c.getClientRects().length) return null;
  const kl = r.querySelector('.kl').getBoundingClientRect(), vr = v.getBoundingClientRect(), cs = getComputedStyle(v), cr = c.getBoundingClientRect();
  const n = (x) => Math.round(x * 10) / 10;
  // Its paint: a chip's clear edge is a transparent border under a padding-box background, so the pill a member sees
  // starts inside its border box by that border; the start-edge rule holds the paint on the line, not the clear edge.
  const ccs = getComputedStyle(c), clip = ccs.backgroundClip.split(',')[0].trim(), bl = parseFloat(ccs.borderLeftWidth), br = parseFloat(ccs.borderRightWidth);
  const inset = clip === 'border-box' ? [0, 0] : clip === 'content-box' ? [bl + parseFloat(ccs.paddingLeft), br + parseFloat(ccs.paddingRight)] : [bl, br];
  return { label: r.querySelector('.kl').textContent.trim(), kind: c.matches('select') ? 'select' : 'pick', kl: n(kl.left), col: n(vr.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft)), colEnd: n(vr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight)), box: n(cr.left), left: n(cr.left + inset[0]), right: n(cr.right - inset[1]), h: n(cr.height), stacked: kl.bottom <= cr.top + 0.5, margin: ccs.marginLeft, border: ccs.borderLeftWidth, clip };
}).filter(Boolean))()`;

const SIZES = [
  { name: "phone-390", width: 390, height: 844, finger: true },
  { name: "tablet-834", width: 834, height: 1194, finger: true },
  { name: "desktop-1440", width: 1440, height: 900, finger: false },
];

test("a Settings page's picks and selects start on their column's edge at a phone, a tablet and a desktop, in Ink and Paper", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  const shot = (opts) => app.send("Page.captureScreenshot", { format: FMT, ...(FMT === "webp" ? { quality: 80 } : {}), ...opts });
  try {
    assert.equal(cmd(app.hub, "compartment.create", { name: "Vault", sealed: true }).ok, true);
    assert.ok(madeId(cmd(app.hub, "resource.add", { name: "GPU box", at_once: 2 })), "the resource");
    assert.ok(rows(app.hub, "compartment").some((c) => c.name === "Vault"));
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
    const report = [];
    const wrong = [];
    for (const size of SIZES) {
      for (const mode of ["ink", "paper"]) {
        const at = `${size.name} ${mode}`;
        await app.send("Emulation.setTouchEmulationEnabled", size.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await app.send("Emulation.setEmulatedMedia", { features: size.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
        await app.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 0, mobile: false });
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/settings/general` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!${rowOf("GPU box")}`, 30_000);
        assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), size.finger, `${at}: pointer`);
        await app.run(`${rowOf("GPU box")}.querySelector('button.us-row').click(), true`);
        await app.until(`!!${FORM}`, 10_000);
        // Every kind of row Access draws: two selects, the compartments' picks and the threads' picks.
        await app.run(choose("Projects", "compartments"));
        await app.until(`!!${FORM}.querySelector('ul[aria-label="Compartments"] .chip')`, 10_000);
        await app.run(choose("Personal & Home", "only"));
        await app.until(`!!${FORM}.querySelector('ul[aria-label="Threads"] .chip')`, 10_000);
        await app.run(`${FORM}.scrollIntoView({ block: 'start' }), true`);
        await sleep(150);
        const got = await app.run(edges);
        report.push({ at, phone: await app.run(`!!document.querySelector('.phn')`), rows: got });
        assert.ok(got.filter((r) => r.kind === "select").length >= 2, `${at}: the selects (${J(got)})`);
        assert.ok(got.filter((r) => r.kind === "pick").length >= 2, `${at}: the picks (${J(got)})`);
        if (SHOTS) {
          const view = await shot({});
          writeFileSync(join(SHOTS, `${size.name}-${mode}.${FMT}`), Buffer.from(view.data, "base64"));
          const box = await app.run(`(() => { const r = ${FORM}.getBoundingClientRect(); return { x: Math.max(0, r.left - 24), y: Math.max(0, r.top - 8), width: Math.min(r.width + 48, innerWidth), height: Math.min(r.height + 16, innerHeight - Math.max(0, r.top - 8)) }; })()`);
          const zoom = await shot({ clip: { ...box, scale: 2 } });
          writeFileSync(join(SHOTS, `${size.name}-${mode}-sheet@2x.${FMT}`), Buffer.from(zoom.data, "base64"));
        }
        // Every size and mode is measured (and pictured) before any is failed: the pack shows each.
        for (const r of got) {
          if (Math.abs(r.left - r.col) >= 0.5) wrong.push(`${at}: ${r.label}'s ${r.kind} paints from ${r.left}, its column from ${r.col} (${J(r)})`);
          if (r.stacked && Math.abs(r.left - r.kl) >= 0.5) wrong.push(`${at}: ${r.label}'s ${r.kind} paints from ${r.left}, the label over it from ${r.kl} (${J(r)})`);
          if (r.right > r.colEnd + 0.5) wrong.push(`${at}: ${r.label}'s ${r.kind} paints to ${r.right}, past its column's ${r.colEnd} (${J(r)})`);
          if (size.finger && r.kind === "pick" && r.h < 44) wrong.push(`${at}: ${r.label}'s pick is ${r.h} tall to a finger`);
        }
        await app.run(`[...${FORM}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel').click(), true`);
        await app.until(`!${FORM}`, 10_000);
      }
    }
    console.log(`edges: ${J(report)}`);
    if (SHOTS) writeFileSync(join(SHOTS, "edges.json"), J(report, null, 2));
    assert.deepEqual(wrong, [], wrong.join("\n"));
  } finally {
    await app.close();
  }
});
