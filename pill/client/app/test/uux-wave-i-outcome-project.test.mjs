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
import { dirname, resolve } from "node:path";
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
