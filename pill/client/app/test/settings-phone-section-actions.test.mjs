// A Settings section's one action on a phone (itm_01MAHKAQ42, waves/active #59744). One that adds (Add skill, New
// project) is the section's last row, behind a plus. One that adds nothing (Replace files, Choose another, Look again,
// Upload sessions, Update, Expand all) had no plus to lead that row with, and stood under the panel as bare words that
// read as the next section's name: it stays the button at the end of the section's head. Held in the running app on a
// phone (390x844, a finger), left to right and right to left; a tablet and a desktop draw every action in the head as
// they did, and Vault's "Reset to source default" keeps its pill at the section's foot, its words centred. Also what
// stands beside these sections on every frame: a skill's files inside their column, Add skill's form apart from its
// folder, Memory's Index as near its name as its siblings, and nothing over a skill page's first section.
//
// All but the first test need a browser and a hub (CHROME, target/release/pill-hub). Pictures of the same screens:
// settings-phone-section-actions-shots.mjs.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FILES, LONG_PATH, MODES, SCREENS, frame, leave, openWorld, probe, section, show } from "./settings-phone-section-actions-world.mjs";

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const J = JSON.stringify;
const CLEAR = /^(transparent|rgba\(\d+, \d+, \d+, 0\))$/;

test("the kit says which kind a section's action is, and the phone keeps one that adds nothing in the head", () => {
  const kit = src("settings/DetailParts.tsx");
  assert.match(kit, /data-sec-action=\{act\(\) \? \(showPlus\(act\(\)!\) \? "add" : "head"\) : undefined\}/);
  assert.match(kit, /class=\{\["u-btn us-sec-a", \{ pri: !!a\(\)\.primary \}\]\}[^\n]*\n\s*<span class="us-sec-al">\{a\(\)\.busy \|\| a\(\)\.label\}<\/span>/);
  const ledger = src("design/settings2.css");
  const phone = ledger.slice(ledger.indexOf('html[data-u-at="phone"] {'));
  const at = phone.indexOf('.us-sec[data-sec-action="head"]:not(.vt-sec) {');
  assert.ok(at > 0, "the phone's rule");
  const rule = phone.slice(at, phone.indexOf("\n  }\n", at));
  assert.match(rule, /> \.us-sec-h > \.us-sec-a \{\s*display: inline-flex;/);
  assert.match(rule, /> \.us-row\.us-add \{\s*display: none;/);
  assert.match(rule, /> \.us-sec-h > \.us-sec-note \{[^}]*margin-inline-start: 0;/, "the note beside its name, never adrift in the middle");
  assert.doesNotMatch(rule, /:has\(/);
});

describe("in the running app", { timeout: 170_000 }, () => {
  let app;
  // The app outlives `before`, whose own `t.signal` node:test never aborts, not even as the hook times out: the launch takes
  // this one, aborted by `after`, which runs even then (browser-launch-cleanup.test.mjs).
  const stop = new AbortController();
  before(async () => void (app = await openWorld({ signal: stop.signal })), { timeout: 90_000 });
  after(async () => {
    await app?.close();
    stop.abort();
  });

  /** What a screen's section measures as, the screen put away after. */
  const measured = async (name, also) => {
    const s = await show(app, name);
    try {
      return await app.run(probe(also ?? s.section));
    } finally {
      await leave(app, name);
    }
  };
  /** The head's button: a 36px pill in a 44px box, level with the name, ending on the section's edge, over the panel. */
  const inHead = (p, words, { panel = true } = {}) => {
    const said = J(p);
    assert.equal(p.action, "head", said);
    assert.equal(p.foot, null, `the same action again under the panel: ${said}`);
    assert.equal(p.head?.words, words, said);
    assert.equal(p.head.height, 44, said);
    assert.doesNotMatch(p.head.fill, CLEAR, `no pill: ${said}`);
    assert.match(p.head.radius, /^18px/, said);
    assert.ok(Math.abs(p.head.end) <= 0.5, `not on the section's end edge: ${said}`);
    assert.ok(Math.abs(p.head.middle) <= 1, `not level with the name: ${said}`);
    assert.ok(p.head.afterName >= 8, `against the name: ${said}`);
    assert.ok(p.head.pressed, `something lies over it: ${said}`);
    assert.equal(p.head.cut, false, `its words are cut: ${said}`);
    assert.ok(Math.abs(p.name.start) <= 0.5 && p.name.lines === 1, said);
    if (panel) assert.deepEqual([p.head.clear, p.head.gap], [4, 8], `not 8 over the panel, or its box in it: ${said}`);
    assert.equal(p.wide, false, `past the edge: ${said}`);
  };

  for (const dir of ["ltr", "rtl"])
    test(`a phone, ${dir}: an action that adds nothing is the head's button`, async () => {
      await frame(app, "phone", MODES.dark, dir);
      const files = await measured("skills-files");
      inHead(files, "Replace files");
      assert.match(files.note.words, /KB$/);
      assert.equal(files.note.after, 8, `the size not beside the name: ${J(files)}`);
      const folder = await measured("skills-add-folder");
      inHead(folder, "Choose another");
      assert.ok(Math.abs(folder.form.first - folder.form.next) <= 2, `the form against the folder's panel: ${J(folder.form)}`);
      inHead(await measured("memory"), "Look again");
      inHead(await measured("memory", "Imported"), "Upload sessions", { panel: false });
      inHead(await measured("updates-offer"), "Update");
      inHead(await measured("whats-new-changes"), "Expand all");
    });

  for (const mode of ["dark", "light"])
    test(`a phone, ${mode}: Integrations' Health, Sign-in and Wallet keep their action in the head too`, async () => {
      await frame(app, "phone", MODES[mode]);
      for (const name of Object.keys(SCREENS).filter((n) => n.startsWith("integrations-"))) inHead(await measured(name), SCREENS[name].label, { panel: name !== "integrations-wallet" });
    });

  test("a phone: Look again while it looks is quiet words on the section's edge, the focus still on it", async () => {
    await frame(app, "phone", MODES.light);
    const p = await measured("memory-looking");
    const said = J(p);
    assert.equal(p.foot, null, said);
    assert.deepEqual([p.head.words, p.head.busy, p.head.opacity, p.head.focused], ["Looking", "true", "1", true], said);
    assert.match(p.head.fill, CLEAR, `still a pill: ${said}`);
    assert.equal(p.head.ink, p.second, said);
    assert.ok(Math.abs(p.head.wordsEnd) <= 0.5, `off the panel's edge: ${said}`);
    assert.ok(Math.abs(p.head.middle) <= 1, said);
  });

  test("a phone: the head's button does what the row did", async () => {
    await frame(app, "phone", MODES.dark);
    await show(app, "whats-new-changes");
    const press = async () => {
      const at = await app.run(`(() => { const r = ${section("Changes")}.querySelector('.us-sec-a').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const open = `[...${section("Changes")}.querySelectorAll('details')].filter((d) => d.open).length`;
    await press();
    await app.until(`${open} === 3`);
    inHead(await app.run(probe("Changes")), "Collapse all");
    await press();
    await app.until(`${open} === 0`);
  });

  test("a phone: words too long for the line are cut in the button, never over the name or past the edge", async () => {
    await frame(app, "phone", MODES.dark);
    await show(app, "skills-files");
    await app.run(`(${section("Files")}.querySelector('.us-sec-al').textContent = 'Replace every file in this skill with those of another folder', true)`);
    const p = await app.run(probe("Files"));
    const said = J(p);
    assert.equal(p.head.cut, true, said);
    assert.equal(p.wide, false, said);
    assert.ok(Math.abs(p.head.end) <= 0.5, said);
    assert.ok(p.head.afterName >= 8, said);
    assert.equal(p.name.over, false, `the name is wider than its box: ${said}`);
    assert.ok(p.note.after >= 7.5, `the name over its note: ${said}`);
  });

  test("a phone: an action that adds keeps its row and plus; Vault's keeps its pill at the foot", async () => {
    await frame(app, "phone", MODES.dark);
    const add = await measured("skills-installed");
    assert.equal(add.action, "add", J(add));
    assert.equal(add.head, null, J(add));
    assert.deepEqual([add.foot?.words, add.foot?.plus], ["Add skill", true], J(add));
    assert.ok(add.foot.height >= 44, J(add));
    const vault = await measured("vault-access");
    assert.equal(vault.head, null, J(vault));
    assert.deepEqual([vault.foot?.words, vault.foot?.plus, vault.foot?.height], ["Reset to source default", false, 44], J(vault));
    assert.doesNotMatch(vault.foot.fill, CLEAR, J(vault));
    assert.match(vault.foot.radius, /^20px/, J(vault));
    assert.equal(vault.note?.words, "This login only", J(vault));
    assert.deepEqual([vault.foot.painted, vault.foot.over], [40, 14], `not 40 painted, 14 under the panel: ${J(vault)}`);
    assert.ok(Math.abs(vault.foot.centred) <= 0.5, `its words not centred: ${J(vault)}`);
  });

  for (const view of ["phone", "tablet", "desktop"])
    test(`a ${view}: nothing over a skill page's first section, and Add skill's form apart from its folder`, async () => {
      await frame(app, view, MODES.dark);
      const top = { skill: (await measured("skills-top")).top, updates: (await measured("updates-offer", "Version")).top, index: (await measured("memory", "Index")).top };
      const add = await measured("skills-add-folder");
      assert.equal(top.skill, top.updates, `the first section lower than another page's: ${J(top)}`);
      assert.equal(add.top, top.index, `the folder further from its sentence than another page's first section: ${J({ ...top, add: add.top })}`);
      assert.equal(add.form.gap, view === "phone" ? 16 : 24, J(add.form));
    });

  for (const view of ["tablet", "desktop"])
    test(`a ${view}: a skill's files stand inside their column; Memory's Index as near its name as its siblings`, async () => {
      await frame(app, view, MODES.dark);
      await show(app, "skills-files");
      const f = await app.run(FILES);
      const said = J(f);
      assert.deepEqual([f.scrolls, f.wide], [[], false], `scrolls sideways: ${said}`);
      assert.ok(f.past <= 0.5, `past the column: ${said}`);
      assert.equal(f.rows.length, 4, said);
      assert.ok(f.rows.some((r) => /^\d+(\.\d)? KB, executable$/.test(r.size)), `no executable: ${said}`);
      for (const r of f.rows) {
        assert.ok(Math.abs(r.sizeEnd - f.head) <= 0.5, `${r.path}: its size not under Size: ${said}`);
        assert.ok(Math.abs(r.offName) <= 0.5, `${r.path}: its chevron off the line of the rows' above: ${said}`);
        assert.ok(Math.abs(r.offLevel) <= 0.5, `${r.path}: its chevron not level with its name: ${said}`);
        assert.ok(r.offSize >= 4, `${r.path}: its chevron against its size: ${said}`);
        assert.ok(r.tail && r.apart >= 8, `${r.path}: its last part cut, or against its size: ${said}`);
      }
      assert.equal(f.rows.find((r) => r.path === LONG_PATH)?.cut, true, `the long path not cut in its middle: ${said}`);
      const index = await measured("memory", "Index"), search = await measured("memory", "Search");
      assert.ok(Math.abs(index.row - search.row) <= 1, `Index ${index.row} over its row, Search ${search.row}`);
    });

  for (const view of ["tablet", "desktop"])
    test(`a ${view}: every action is the head's button, one that adds too`, async () => {
      await frame(app, view, MODES.dark);
      for (const name of ["skills-files", "memory", "updates-offer", "whats-new-changes", "skills-installed", "vault-access"]) {
        const p = await measured(name);
        const said = `${name}: ${J(p)}`;
        assert.equal(p.foot, null, said);
        assert.equal(p.head?.words, SCREENS[name].label, said);
        assert.equal(p.head.height, view === "tablet" ? 44 : 32, said);
        assert.ok(Math.abs(p.head.end) <= 0.5, said);
        assert.equal(p.head.cut, false, said);
        assert.equal(p.wide, false, said);
      }
    });
});
