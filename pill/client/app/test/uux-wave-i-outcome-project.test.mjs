// Unified UX Wave I, the pages themselves (a hub and a headless browser; the markup and the stylesheet read as text
// are uux-wave-i-static, which CI runs): an outcome's task groups, the open task and a project's outcomes sit flat on
// the ground, never the old filled rounded .sec cards. No filled surface, no rounded box, no inset, each on the page
// title's start edge; hairlines between groups with the same space either side, Closed's and the check-ins fold's
// included; an outcome put off for later a row of the one list with its counts and a quiet "Later" (no fold of its
// own), alone under the column heads where Later is all a project has; a 16px gutter at the project page's end beside
// the column; a task's past threads open on the ground; and a finger's 44px on a coarse pointer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const live = !!process.env.CHROME;

const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const must = (hub, name, args) => {
  const r = cmd(hub, name, args);
  assert.ok(r.ok !== false && !r.error, `${name}: ${J(r).slice(0, 400)}`);
  return r;
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;

/**
 * An outcome with a task in progress (two threads before the one on it now), seven queued (five shown, then Show
 * more), one stuck, one waiting and two closed; a parked one for Later; an outcome with only a closed task; and a
 * project whose only outcome is in Later.
 */
function seed(app) {
  const base = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent);
  assert.ok(base, "the lean seed's outcome");
  const project = base.project;
  const mk = (title, p = project) => (must(app.hub, "outcome.create", { project: p, title }), rows(app.hub, "outcome").find((o) => o.title === title).id);
  const outcome = mk("Flat ledger outcome");
  must(app.hub, "outcome.park", { outcome: mk("A parked outcome"), wake: Date.now() + 7 * 24 * 3600_000 });
  const file = (title, o = outcome) => must(app.hub, "item.file", { project, outcome: o, title, closes_on: { kind: "manual" } }).result.output.item;
  const moving = file("Trace the caller header");
  const threads = rows(app.hub, "thread").filter((t) => t.project === project && !t.origin?.hidden && t.state !== "archived");
  const caller = threads.find((t) => t.title === "Client address in the dashboard");
  assert.ok(caller, "the lean seed's discussion");
  const others = threads.filter((t) => t.id !== caller.id);
  // A claim, taken back first if the hub handed the task on meanwhile (each release ends a claim: a past thread).
  const take = (thread) => {
    const took = (() => {
      try {
        const r = cmd(app.hub, "item.claim", { item: moving, thread, lease: 3_600_000 });
        return r.ok !== false && !r.error;
      } catch {
        return false;
      }
    })();
    if (took) return;
    must(app.hub, "item.release", { item: moving, note: "taken back" });
    must(app.hub, "item.claim", { item: moving, thread, lease: 3_600_000 });
  };
  // Two threads had it before the one on it now: its past threads.
  for (const t of [others[0] ?? caller, others[1] ?? others[0] ?? caller]) {
    take(t.id);
    must(app.hub, "item.release", { item: moving, note: "handing on" });
  }
  take(caller.id);
  for (let n = 1; n <= 7; n++) file(`Queued step ${n}`);
  // A stuck task tells Hive (HM-1), which opens a hidden check-in on it: the outcome's check-ins fold. Keep it.
  const stuck = file("Book the venue");
  must(app.hub, "item.stuck", { item: stuck, reason: "The venue has not answered." });
  const waits = file("Ship after the trace");
  must(app.hub, "item.wait", { item: waits, on: [{ on: { kind: "item", item: moving } }] });
  for (const t of ["Read the brief", "Draft the plan"]) must(app.hub, "item.close", { item: file(t), proof: { kind: "manual", note: "done" } });
  const closedOnly = mk("Only a closed task");
  must(app.hub, "item.close", { item: file("The one closed task", closedOnly), proof: { kind: "manual", note: "done" } });
  const laterOnly = madeId(must(app.hub, "project.create", { name: "Later only" }));
  assert.ok(laterOnly, "a second project");
  must(app.hub, "outcome.park", { outcome: mk("Parked in a quiet project", laterOnly), wake: Date.now() + 7 * 24 * 3600_000 });
  return { project, outcome, moving, closedOnly, laterOnly };
}

const CLEAR = "rgba(0, 0, 0, 0)";
/** A box's surface and its start edge against the page title's. */
const flat = (sel, title) => `(() => {
  const e = document.querySelector(${J(sel)});
  const t = document.querySelector(${J(title)});
  if (!e || !t) return null;
  const c = getComputedStyle(e);
  return { bg: c.backgroundColor, radius: c.borderTopLeftRadius, pad: [c.paddingTop, c.paddingLeft, c.paddingRight, c.paddingBottom].join(" "), border: c.borderLeftStyle, edge: Math.round(e.getBoundingClientRect().left - t.getBoundingClientRect().left) };
})()`;
const want = { bg: CLEAR, radius: "0px", pad: "0px 0px 0px 0px", border: "none", edge: 0 };
const boxed = `[...document.querySelectorAll('.main .sec')].filter((e) => e.getClientRects().length).map((e) => e.className)`;

async function at(app, { width, height, finger, mode }) {
  await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
}

const openGroups = `(async () => {
  for (const b of document.querySelectorAll('.main .gp .fw[aria-expanded=false], .main .wg > .fold[aria-expanded=false]')) { b.click(); await new Promise((r) => setTimeout(r, 30)); }
  return document.querySelectorAll('.main .ar.ot').length;
})()`;
const foldAll = `(async () => {
  for (const b of document.querySelectorAll('.main .gp .fw[aria-expanded=true]')) { b.click(); await new Promise((r) => setTimeout(r, 30)); }
  return true;
})()`;

/**
 * The check-ins fold under the groups: its one rule, and the space from what is over it (the last group's last line)
 * to the rule and from the rule to its own line, as between two groups (12px either side).
 */
const checkIns = `(() => {
  const f = document.querySelector('.main .oc-ng + .u-fold.tkci');
  if (!f) return null;
  const c = getComputedStyle(f), rule = f.getBoundingClientRect().top;
  const prev = f.previousElementSibling.querySelector(':scope > .gp:last-child').lastElementChild.getBoundingClientRect().bottom;
  const line = f.querySelector('.u-fold-t').getBoundingClientRect();
  return { rule: c.borderTopWidth + ' ' + c.borderTopStyle, pad: c.paddingTop, above: Math.round(rule - prev), below: Math.round(line.top - rule - parseFloat(c.borderTopWidth)) };
})()`;

/** The project's outcome rows: each one's tag, where its count stands, and any rule or box of its own (none). */
const ledger = `[...document.querySelectorAll('.main .gl-ro')].map((li) => {
  const b = li.querySelector(':scope > .gl-oc'), tag = b.querySelector('.gl-tag'), c = getComputedStyle(li);
  return { tag: tag ? tag.textContent : null, count: b.querySelector('.gl-of') ? Math.round(b.querySelector('.gl-of').getBoundingClientRect().left) : null, rule: c.borderTopWidth, bg: c.backgroundColor };
})`;

for (const mode of ["ink", "paper"]) {
  test(`wide (1440, mouse, ${mode}): the project's outcomes, Later, the outcome's groups, Closed, check-ins and the open task sit flat`, { skip: !live && "CHROME is not set" }, async (t) => {
    // A mouse that hovers (Blink's flags): this Chrome takes no any-hover emulation, and a finger's 44px is not a mouse's.
    const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
    try {
      const s = seed(app);
      await at(app, { width: 1440, height: 900, finger: false, mode });
      assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "a mouse");
      // The project: its outcomes on the title's edge, set apart by room alone (no box, no rule), the parked one among
      // them.
      await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "none" } })`);
      await app.until(`!!document.querySelector('.main.dk .gl-ro .gl-tag')`, 15_000);
      assert.deepEqual(await app.run(boxed), [], "no boxed card on the project page");
      assert.deepEqual(await app.run(flat(".main.dk .gl-p[aria-labelledby=gl-out]", ".main.dk > .mh h1")), want);
      assert.equal(await app.run(`document.querySelectorAll('.main .gl .fold, #pj-later').length`), 0, "no Later fold");
      const mixed = await app.run(ledger);
      const parked = mixed.filter((r) => r.tag === "Later");
      const put = rows(app.hub, "outcome").filter((o) => o.project === s.project && !o.parent && o.state === "later").length;
      assert.ok(put >= 1 && parked.length === put, `each parked outcome (the lean seed's too), tagged, in the one list: ${J(mixed)}`);
      // After the ranked ones, before "Other"; its count in every row's column.
      const firstLater = mixed.findIndex((r) => r.tag === "Later");
      assert.ok(mixed.slice(0, firstLater).every((r) => r.tag === null) && firstLater > 0, J(mixed));
      // One with nothing open says no count: the ones that do stand in one column.
      const counts = mixed.map((r) => r.count).filter((c) => c !== null);
      assert.ok(counts.length > 0 && counts.every((c) => Math.abs(c - counts[0]) <= 1), J(mixed));
      assert.ok(mixed.every((r) => r.rule === "0px" && r.bg === CLEAR), J(mixed));
      // A project with only Later: its outcome alone.
      await app.run(`__pill.go({ project: ${J(s.laterOnly)}, screen: { kind: "none" } })`);
      await app.until(`!!document.querySelector('.main.dk .gl-ro .gl-tag')`, 15_000);
      const only = await app.run(ledger);
      assert.deepEqual(only.map((r) => r.tag), ["Later"], `Later alone: ${J(only)}`);

      // The outcome, alone: its groups on the title's edge, Closed under a hairline, then the check-ins under theirs.
      await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)} } })`);
      await app.until(`!!document.querySelector('.main.ocl .oc-ng .gp') && !!document.querySelector('.main.ocl .oc-ng.ngc')`, 15_000);
      await app.until(`!!document.querySelector('.main.ocl .oc-ng + .u-fold.tkci')`, 30_000);
      await app.run(openGroups);
      assert.deepEqual(await app.run(boxed), [], "no boxed card on the outcome page");
      assert.deepEqual(await app.run(flat(".main.ocl .oc-ng", ".main.ocl .mh h1")), want);
      assert.deepEqual(await app.run(flat(".main.ocl .oc-ng.ngc", ".main.ocl .mh h1")), want);
      const oc = await app.run(`(() => {
        const ngc = getComputedStyle(document.querySelector('.oc-ng.ngc'));
        const t = document.querySelector('.main.ocl .mh h1').getBoundingClientRect().left;
        const fw = document.querySelector('.oc-ng .gp .fw').getBoundingClientRect().left;
        const al = [...document.querySelectorAll('.oc-ng .al')].map((e) => Math.round(e.getBoundingClientRect().left - t));
        return { ngc: ngc.borderTopWidth + ' ' + ngc.borderTopStyle, fw: Math.round(fw - t), al: [...new Set(al)], wide: document.documentElement.scrollWidth <= innerWidth };
      })()`);
      assert.deepEqual(oc, { ngc: "1px solid", fw: 0, al: [0], wide: true }, J(oc));
      // Under a mouse the rows keep the desktop's measure: a group head is not a finger's 44px.
      const heads = await app.run(`[...document.querySelectorAll('.oc-ng .gp .fw')].map((e) => Math.round(e.getBoundingClientRect().height))`);
      assert.ok(heads.length && heads.every((h) => h < 44), J(heads));
      await app.run(foldAll);
      const ci = await app.run(checkIns);
      assert.ok(ci, "the check-ins fold under the groups");
      assert.deepEqual([ci.rule, ci.pad, ci.above, ci.below], ["1px solid", "12px", 12, 12], `check-ins: 12px either side of its rule: ${J(ci)}`);

      // Nothing open, one closed: the word, then Closed with no rule over it.
      await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.closedOnly)} } })`);
      await app.until(`!!document.querySelector('.main.ocl .nil') && !!document.querySelector('.main.ocl .oc-ng.ngc')`, 15_000);
      const nil = await app.run(`[...document.querySelectorAll('.main.ocl :is(.nil, .nil + .oc-ng)')].map((e) => [e.className, getComputedStyle(e).borderTopWidth, getComputedStyle(e).borderBottomWidth])`);
      assert.equal(nil.length, 2, J(nil));
      assert.ok(nil.every(([, t, b]) => t === "0px" && b === "0px"), `no stray rule round the empty word: ${J(nil)}`);

      // A task open beside the list: the task flat in its pane, the pane's one rule on its start, its past threads
      // open on the ground.
      await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)}, item: ${J(s.moving)} } })`);
      await app.until(`!!document.querySelector('.main.tko .sp > .pn.it .itm.tkd .itt')`, 15_000);
      await app.until(`document.querySelectorAll('.pn.it .tkd .tkp li').length >= 2`, 15_000);
      assert.deepEqual(await app.run(boxed), [], "no boxed card around the task or its sections");
      const tk = await app.run(`(() => {
        const d = document.querySelector('.pn.it .itm.tkd'), c = getComputedStyle(d), p = document.querySelector('.sp > .pn.it'), pc = getComputedStyle(p);
        const ls = document.querySelector('.sp > .pn.ls'), ng = document.querySelector('.pn.ls .oc-ng'), past = getComputedStyle(document.querySelector('.tkd .tkp'));
        return { bg: c.backgroundColor, radius: c.borderTopLeftRadius, pad: c.paddingLeft, edge: Math.round(d.getBoundingClientRect().left - p.getBoundingClientRect().left), rule: pc.borderLeftWidth + ' ' + pc.borderLeftStyle, gutter: pc.paddingLeft, ng: getComputedStyle(ng).backgroundColor, clip: ls.scrollWidth <= ls.clientWidth, past: [past.backgroundColor, past.borderTopLeftRadius, past.paddingLeft] };
      })()`);
      assert.deepEqual(tk, { bg: CLEAR, radius: "0px", pad: "0px", edge: 25, rule: "1px solid", gutter: "24px", ng: CLEAR, clip: true, past: [CLEAR, "0px", "0px"] }, J(tk));
    } finally {
      await app.close();
    }
  });
}

test("a tablet's finger (834, coarse): 44px targets, Show more and the (i) too, and a 16px gutter at the project page's end", { skip: !live && "CHROME is not set" }, async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    const s = seed(app);
    await at(app, { width: 834, height: 1194, finger: true, mode: "ink" });
    assert.equal(await app.run(`matchMedia('(any-hover: none)').matches`), true, "a finger");
    await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('.main.dk .gl-ro .gl-tag') && !!document.querySelector('.main.dk > .cmp')`, 15_000);
    const pj = await app.run(`[...document.querySelectorAll('.gl-ro > .gl-oc')].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height))`);
    assert.ok(pj.length >= 2 && pj.every((h) => h >= 44), J(pj));
    const info = await app.run(`(() => { const r = document.querySelector('.gl-h .inf.pri-i').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()`);
    assert.deepEqual(info, [44, 44], "the (i) by the outcomes' name is a finger's 44px");
    const gutter = await app.run(`['.main.dk > .mh > .pj-nd', '.main.dk .gl-p[aria-labelledby=gl-out]', '.main.dk > .cmp form.comp'].map((s) => [s, Math.round(document.documentElement.clientWidth - document.querySelector(s).getBoundingClientRect().right)])`);
    assert.ok(gutter.every(([, g]) => g >= 16), `16px at the page's end: ${J(gutter)}`);
    await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)} } })`);
    await app.until(`!!document.querySelector('.main .oc-ng .gp .fw')`, 15_000);
    await app.run(openGroups);
    await app.until(`!!document.querySelector('.main .oc-ng .lk.sa')`, 5_000);
    const oc = await app.run(`[...document.querySelectorAll('.oc-ng .fw, .oc-ng .wg > .fold, .oc-ng .ar, .oc-ng .lk.sa')].filter((e) => e.getClientRects().length).map((e) => [e.className, Math.round(e.getBoundingClientRect().height)])`);
    assert.ok(oc.some(([c]) => /\blk\b/.test(c)), `Show more is drawn: ${J(oc)}`);
    assert.ok(oc.length >= 4 && oc.every(([, h]) => h >= 44), J(oc));
    assert.deepEqual(await app.run(boxed), []);
    // The column folded away (a reload reads it): the list beside the open task, and in that narrow list the open
    // task's title takes its row's whole first line, wide and never cut.
    await app.run(`localStorage.setItem('pill.sidebar.collapsed.v1', '1'), true`);
    await app.send("Page.reload", {});
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27.sb-off')`, 30_000);
    await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)}, item: ${J(s.moving)} } })`);
    await app.until(`!!document.querySelector('.main.tko .sp > .pn.ls .ar.ot[aria-current] .tkt')`, 15_000);
    const pick = await app.run(`(() => {
      // The title's room is its line (.l1): the title itself is only as wide as its words.
      const ls = document.querySelector('.sp > .pn.ls'), t = ls.querySelector('.ar.ot[aria-current] .tkt'), line = t.closest('.l1');
      return { list: Math.round(ls.getBoundingClientRect().width), w: Math.round(line.getBoundingClientRect().width), cut: t.scrollHeight > t.clientHeight + 1, text: t.textContent };
    })()`);
    assert.ok(pick.list > 0 && pick.list <= 380, `a narrow list beside the task: ${J(pick)}`);
    assert.ok(pick.w >= 200 && !pick.cut, `the open task's title spans its row and is not cut: ${J(pick)}`);
    await app.run(`localStorage.removeItem('pill.sidebar.collapsed.v1'), true`);
  } finally {
    await app.close();
  }
});

test("a phone (390): the list and the task take the screen flat, on the header's start edge, check-ins 12px under their rule", { skip: !live && "CHROME is not set" }, async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    const s = seed(app);
    await at(app, { width: 390, height: 844, finger: true, mode: "ink" });
    await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)} } })`);
    await app.until(`!!document.querySelector('.main .oc-ng .gp .fw')`, 15_000);
    const list = await app.run(`(() => {
      const m = document.querySelector('.main'), ng = document.querySelector('.main .oc-ng'), c = getComputedStyle(ng);
      return { bg: c.backgroundColor, radius: c.borderTopLeftRadius, edge: Math.round(ng.getBoundingClientRect().left - m.getBoundingClientRect().left - parseFloat(getComputedStyle(m).paddingLeft)), wide: document.documentElement.scrollWidth <= innerWidth };
    })()`);
    assert.deepEqual(list, { bg: CLEAR, radius: "0px", edge: 0, wide: true }, J(list));
    await app.until(`!!document.querySelector('.main .oc-ng + .u-fold.tkci')`, 30_000);
    await app.run(foldAll);
    const ci = await app.run(checkIns);
    assert.deepEqual([ci.rule, ci.pad, ci.above, ci.below], ["1px solid", "12px", 12, 12], `check-ins on a phone: ${J(ci)}`);
    await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)}, item: ${J(s.moving)} } })`);
    await app.until(`!!document.querySelector('.main .itm.tkd .itt')`, 15_000);
    const task = await app.run(`(() => {
      const m = document.querySelector('.main'), d = document.querySelector('.main .itm.tkd'), c = getComputedStyle(d);
      return { bg: c.backgroundColor, radius: c.borderTopLeftRadius, pad: c.paddingLeft, edge: Math.round(d.getBoundingClientRect().left - m.getBoundingClientRect().left - parseFloat(getComputedStyle(m).paddingLeft)), wide: document.documentElement.scrollWidth <= innerWidth };
    })()`);
    assert.deepEqual(task, { bg: CLEAR, radius: "0px", pad: "0px", edge: 0, wide: true }, J(task));
    assert.deepEqual(await app.run(boxed), []);
  } finally {
    await app.close();
  }
});

/** An outcome with more tasks than a pane holds, queued, waiting, stuck and closed, one whose title and brief both run long, and one whose title runs past any head. */
function seedTall(app) {
  const project = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent)?.project;
  assert.ok(project, "the lean seed's project");
  const name = "Companion app beta";
  must(app.hub, "outcome.create", { project, title: name });
  const outcome = rows(app.hub, "outcome").find((o) => o.title === name).id;
  const file = (title, extra = {}) => must(app.hub, "item.file", { project, outcome, title, closes_on: { kind: "manual" }, ...extra }).result.output.item;
  const steps = Array.from({ length: 24 }, (_, i) => `${i + 1}. Open screen ${i + 1} on the tablet, turn it both ways, and write down anything that moves, overlaps or is cut off.`);
  const body = ["Walk every screen of the beta on a tablet before it goes to the first testers.", "", "### Steps", ...steps, "", "### Done when", "Each screen has been seen both ways up, with a note for each fault."].join("\n");
  const long = file("Walk every screen of the companion app beta on a tablet, in both orientations, beside another app, with the keyboard up and with larger text, and write down each fault found on the way", { body });
  for (const what of ["sign-in", "home", "search", "settings", "the inbox", "a shared list", "the camera", "offline", "notifications", "the widget", "dark mode", "larger text", "the share sheet", "a slow network", "a full disk", "a first launch"]) file(`Check ${what} on the beta`);
  must(app.hub, "item.stuck", { item: file("Invite the first testers"), reason: "The tester list has not arrived." });
  must(app.hub, "item.wait", { item: file("Send the beta out"), on: [{ on: { kind: "item", item: long } }] });
  for (const t of ["Pick the beta's name", "Draw the beta's icon"]) must(app.hub, "item.close", { item: file(t), proof: { kind: "manual", note: "done" } });
  const endless = file(Array.from({ length: 40 }, (_, i) => `Walk screen ${i + 1} of the companion app beta on a tablet`).join(", then "), { body });
  return { project, outcome, long, endless };
}

/** The open task's head against the panes under it, each pane scrolled half its way. */
const splitHead = `(async () => {
  const shown = (e) => !!e && e.getClientRects().length > 0;
  const main = document.querySelector('.main.s10e.tko'), mh = main.querySelector(':scope > .mh.lh.omh'), sp = main.querySelector(':scope > .sp');
  const before = mh.getBoundingClientRect();
  const panes = {};
  for (const k of ['ls', 'it']) {
    const p = sp.querySelector(':scope > .pn.' + k);
    if (!shown(p)) { panes[k] = null; continue; }
    p.scrollTop = Math.round((p.scrollHeight - p.clientHeight) / 2);
    panes[k] = p.scrollTop;
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const m = mh.getBoundingClientRect(), s = sp.getBoundingClientRect(), strip = mh.querySelector('.cnt.oc-strip'), title = mh.querySelector('h1.tt');
  // What a tap on each count, and on the title's last line, meets: itself, never a pane's words.
  const own = (e, x, y) => e.contains(document.elementFromPoint(x, y));
  const t = title.getBoundingClientRect(), line = parseFloat(getComputedStyle(title).lineHeight);
  return {
    h: m.height, needs: mh.scrollHeight, rule: getComputedStyle(sp).backgroundImage.includes('linear-gradient'), bottom: m.bottom, top: s.top, room: s.height, moved: Math.abs(m.top - before.top) + Math.abs(m.height - before.height), panes, page: main.scrollTop,
    strip: shown(strip) ? { bottom: strip.getBoundingClientRect().bottom, cells: [...strip.querySelectorAll('.oc-cell')].map((c) => { const r = c.getBoundingClientRect(); return own(c, r.left + r.width / 2, r.bottom - 4); }) } : null,
    title: { bottom: t.bottom, lines: Math.round(t.height / line), own: own(title, t.left + 8, t.bottom - 8) },
  };
})()`;

/** A phone's page, which scrolls whole under its held bar. */
const phoneHead = `(async () => {
  const main = document.querySelector('.main.s10e'), bar = main.querySelector(':scope > .pgh.wrh');
  const strip = main.querySelector(':scope > .cnt.oc-strip');
  const under = strip?.nextElementSibling;
  const gap = under ? under.getBoundingClientRect().top - strip.getBoundingClientRect().bottom : null;
  const before = bar.getBoundingClientRect();
  main.scrollTop = Math.round((main.scrollHeight - main.clientHeight) / 2);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const b = bar.getBoundingClientRect();
  return { h: b.height, needs: bar.scrollHeight, moved: Math.abs(b.top - before.top) + Math.abs(b.height - before.height), scrolled: main.scrollTop, gap, own: bar.contains(document.elementFromPoint(b.left + b.width / 2, b.bottom - 6)) };
})()`;

test("an open task's head keeps its height over a tall list and a tall task, at every width, each side scrolled", { skip: !live && "CHROME is not set" }, async (t) => {
  const shots = process.env.SPLIT_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const s = seedTall(app);
    const go = (item) => app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)}${item ? `, item: ${J(item)}` : ""} } })`);
    // The sidebar's column folded away or open: a reload reads it.
    const column = async (shut) => {
      if ((await app.run(`!!document.querySelector('.app.r27.sb-off')`)) === shut) return;
      await app.run(`localStorage.${shut ? "setItem('pill.sidebar.collapsed.v1', '1')" : "removeItem('pill.sidebar.collapsed.v1')"}, true`);
      await app.send("Page.reload", {});
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27${shut ? ".sb-off" : ":not(.sb-off)"}')`, 30_000);
    };
    const openRename = async () => {
      await app.run(`(document.querySelector('.main.tko > .mh .omb.tam').click(), true)`);
      await app.until(`(() => { const mi = [...document.querySelectorAll('[data-slot=menu-content] .mi')].find((m) => m.textContent.trim() === 'Rename'); if (!mi) return false; mi.click(); return true; })()`, 5_000);
      await app.until(`!!document.querySelector('.main.tko > .omf textarea.omt')`, 5_000);
    };
    // `beside`: the list and the task side by side; else a pane under 600px, the task alone under its own long title.
    const wide = [
      { name: "desktop-1440x900", width: 1440, height: 900, beside: true },
      { name: "ipad-landscape-1376x1032", width: 1376, height: 1032, finger: true, beside: true },
      { name: "ipad-portrait-834x1194", width: 834, height: 1194, finger: true, beside: false },
      { name: "ipad-portrait-column-shut-834x1194", width: 834, height: 1194, finger: true, shut: true, beside: true },
    ];
    // 600px of window and under is the phone's page: its own bar, no split.
    const narrow = [
      { name: "ipad-split-560x900", width: 560, height: 900, finger: true },
      { name: "phone-390x844", width: 390, height: 844, finger: true },
    ];
    for (const mode of shots ? ["ink", "paper"] : ["ink"]) {
      for (const d of wide) {
        await t.test(`${d.name} ${mode}`, async () => {
          await at(app, { width: d.width, height: d.height, finger: !!d.finger, mode });
          await column(!!d.shut);
          await go(s.long);
          await app.until(`!!document.querySelector('.main.tko .pn.it .tkd .ibd .ltxm')`, 15_000);
          await app.run(openGroups);
          await app.run(`(document.querySelector('.pn.it .ibd .ltxm[aria-expanded=false]')?.click(), document.querySelectorAll('.pn.ls .lk.sa').forEach((b) => b.click()), true)`);
          await app.until(`!!document.querySelector('.pn.it .ibd .ltxm[aria-expanded=true]') && document.querySelectorAll('.pn.ls .ar.ot').length >= 17`, 5_000);
          const m = await app.run(splitHead);
          if (shots) await app.shot(join(shots, `${d.name}-${mode}.png`));
          assert.ok(m.h >= m.needs - 1, `the head is as tall as what it holds: ${J(m)}`);
          // Beside the list the panes start at the head's end, on the counts' rule; alone, 12px under the title on their own.
          assert.ok(Math.abs(m.top - m.bottom - (d.beside ? 0 : 12)) <= 1, `the panes run up to the rule over them: ${J(m)}`);
          assert.equal(m.rule, !d.beside, `one rule over the panes: ${J(m)}`);
          assert.ok(m.title.bottom <= m.top + 1 && m.title.own, `the title is clear of the panes: ${J(m)}`);
          assert.equal(!!m.strip, d.beside, `the counts stand with the list: ${J(m)}`);
          if (d.beside) assert.ok(m.strip.bottom <= m.top + 1 && m.strip.cells.length === 4 && m.strip.cells.every(Boolean), `the four counts are clear of the panes: ${J(m)}`);
          else assert.ok(m.title.lines >= 2, `a title of several lines: ${J(m)}`);
          assert.ok(m.panes.it > 0 && (d.beside ? m.panes.ls > 0 : m.panes.ls === null), `each side shown scrolls on its own: ${J(m)}`);
          assert.ok(m.moved <= 0.5 && m.page === 0 && m.room > 200, `the head holds still: ${J(m)}`);
        });
      }
      // What else can stand between the head and the panes, each at its own height over panes scrolled half way: the
      // offline bar, and the form that renames the outcome (its menu is the wide head's alone).
      const over = `(() => {
        const main = document.querySelector('.main.s10e.tko'), sp = main.querySelector(':scope > .sp').getBoundingClientRect(), mh = main.querySelector(':scope > .mh.lh').getBoundingClientRect();
        for (const p of main.querySelectorAll('.sp > .pn')) p.scrollTop = Math.round((p.scrollHeight - p.clientHeight) / 2);
        const e = [...main.querySelectorAll(':scope > :is(.sy-off,.omf)')].find((x) => x.getClientRects().length), r = e?.getBoundingClientRect();
        return e ? { top: r.top - mh.bottom, whole: e.scrollHeight <= e.clientHeight + 1, gap: sp.top - r.bottom, room: sp.height, own: e.contains(document.elementFromPoint(r.left + 12, r.bottom - 4)) } : null;
      })()`;
      for (const d of [wide[0], wide[2]]) {
        await t.test(`${d.name} ${mode}: the offline bar${d.beside ? " and the rename form" : " and a title past eight lines"}`, async () => {
          await column(false);
          await at(app, { width: d.width, height: d.height, finger: !!d.finger, mode });
          await go(s.long);
          await app.until(`!!document.querySelector('.main.tko .pn.it .tkd .ibd .ltxm')`, 15_000);
          await app.run(openGroups);
          await app.run(`(document.querySelector('.pn.it .ibd .ltxm[aria-expanded=false]')?.click(), true)`);
          await app.run(`__pill.showSync({ phase: "offline", initial: false }).then(() => true)`);
          await app.until(`!!document.querySelector('.main.tko > .sy-off:not([hidden])')`, 8_000);
          const bar = await app.run(over);
          if (shots) await app.shot(join(shots, `${d.name}-offline-${mode}.png`));
          assert.ok(bar.whole && bar.own && Math.abs(bar.top) <= 1 && Math.abs(bar.gap) <= 1 && bar.room > 200, `the bar whole, between the head and the panes: ${J(bar)}`);
          await app.run(`__pill.showSync(null).then(() => true)`);
          await app.until(`!document.querySelector('.main.tko > .sy-off:not([hidden])')`, 8_000);
          if (d.beside) {
            await openRename();
            const form = await app.run(over);
            if (shots) await app.shot(join(shots, `${d.name}-rename-${mode}.png`));
            // The page's 12px and the form's own 12px margin (app.css `.omf`): the panes run up to a rule, never to a form.
            assert.ok(form.whole && form.own && Math.abs(form.gap - 24) <= 1 && form.room > 200, `the form whole over the panes, its gap kept: ${J(form)}`);
            await app.run(`document.querySelector('.main .omf textarea.omt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
            return;
          }
          await go(s.endless);
          await app.until(`document.querySelector('.main.tko h1.tt .tb')?.textContent.startsWith('Walk screen 1 ')`, 15_000);
          const title = await app.run(`(() => {
            const h = document.querySelector('.main.tko h1.tt'), sp = document.querySelector('.main.tko > .sp').getBoundingClientRect();
            h.scrollTop = 1e6;
            const got = { h: h.getBoundingClientRect().height, scrolled: h.scrollTop, room: sp.height, clear: sp.top - h.getBoundingClientRect().bottom };
            h.scrollTop = 0;
            return got;
          })()`);
          if (shots) await app.shot(join(shots, `${d.name}-title-${mode}.png`));
          assert.ok(title.h <= 214.5 && title.scrolled > 0 && title.clear >= 0 && title.room > 600, `a title past eight lines scrolls, and the task keeps its room: ${J(title)}`);
        });
      }
      for (const d of narrow) {
        await t.test(`${d.name} ${mode}`, async () => {
          await at(app, { width: d.width, height: d.height, finger: true, mode });
          for (const item of [null, s.long]) {
            await go(item);
            await app.until(item ? `!!document.querySelector('.main.s10e:not(.nar) .tkd .ibd .ltxm')` : `!!document.querySelector('.main.nar.s10e .oc-ng .gp .fw')`, 15_000);
            await app.run(item ? `(document.querySelector('.ibd .ltxm[aria-expanded=false]')?.click(), true)` : openGroups);
            if (item) await app.until(`!!document.querySelector('.ibd .ltxm[aria-expanded=true]')`, 5_000);
            const m = await app.run(phoneHead);
            if (shots) await app.shot(join(shots, `${d.name}-${item ? "task" : "list"}-${mode}.png`));
            assert.ok(m.h >= m.needs - 1 && m.moved <= 0.5 && m.scrolled > 0 && m.own, `the bar holds still, whole, over the page: ${J(m)}`);
            assert.ok(item ? m.gap === null : m.gap >= -1, `the counts are clear of the list: ${J(m)}`);
          }
        });
      }
    }
  } finally {
    await app.close();
  }
});
