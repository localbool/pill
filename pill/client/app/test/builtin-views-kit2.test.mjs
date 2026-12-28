// Built-In Views Kit 2 (`itm_01MABGG6M410DX0BEYPKBYRB9F`, `itm_01MACDPRQCW3VKR3GPX8XJNS24`): Kit 2's helpers (`pill.ui.filterBar`, `dataGrid`,
// `splitPane`, `diffViewer`, `timeline`) on the stand-in DOM, the offer a suggested built-in View carries (`offerOf`),
// and the Findings bundle the live shots publish passing the kit's lint.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";
import { Doc, FakeEvent } from "./sidebar-pages-dom.mjs";
import { findingsHtml, FINDINGS, MANIFEST, OFFER_NOTE, SAMPLE } from "./findings-view.mjs";

const { makeUi } = await load("sidebar-pages/ui");
const { lintPage } = await load("sidebar-pages/lint");
const M = await load("views/model");
const ui = makeUi();

/** A key pressed on `el`, heard where its listener is (`on`): the stand-in DOM does not bubble. */
const key = (el, k, on = el) => {
  const e = new FakeEvent("keydown", { key: k });
  e.target = el;
  on.dispatchEvent(e);
  return e;
};
const click = (el, on = el) => {
  const e = new FakeEvent("click");
  e.target = el;
  on.dispatchEvent(e);
};
const host = () => {
  const doc = new Doc();
  const el = doc.createElement("div");
  doc.body.append(el);
  return { doc, el };
};
const all = (el, cls) => el.querySelectorAll(`.${cls}`);
const ROWS = [
  { id: "a", title: "One", sev: "High" },
  { id: "b", title: "Two", sev: "Low" },
  { id: "c", title: "Three", sev: "Medium" },
];
const COLS = [
  { key: "id", label: "ID", prio: 1 },
  { key: "title", label: "Finding", prio: 1 },
  { key: "sev", label: "Severity", prio: 2 },
];

test("kit 2: the helpers are on pill.ui beside kit 1's, each refusing a call with no label", () => {
  // Kit 3's are named after them (sidebar-views-sdk-parity.test.mjs holds the seven).
  const kit3 = ["agentActivity", "ago", "checksLedger", "groupedList", "patchViewer", "splitButton", "tabs"];
  assert.deepEqual(Object.keys(ui).filter((name) => !kit3.includes(name)).sort(), ["dataGrid", "diffViewer", "filterBar", "kanban", "num", "shownColumns", "splitPane", "timeline", "virtualTable", "windowOf"]);
  const { el } = host();
  for (const name of ["filterBar", "dataGrid", "splitPane", "diffViewer", "timeline"]) assert.throws(() => ui[name](el, {}), /pill\.ui: /, name);
});

test("dataGrid: a labelled grid, one tab stop on the selected row, arrows move it, Enter and a click select", () => {
  const { el } = host();
  const picked = [];
  const g = ui.dataGrid(el, { label: "Findings", columns: COLS, rows: ROWS, selected: "b", onSelect: (r) => picked.push(r.id) });
  const table = el.querySelectorAll("table")[0];
  assert.equal(table.getAttribute("role"), "grid");
  assert.equal(table.getAttribute("aria-label"), "Findings");
  assert.equal(table.getAttribute("aria-rowcount"), "4");
  const trs = el.querySelectorAll("tr").filter((r) => r.hasAttribute("data-key"));
  assert.deepEqual(trs.map((r) => r.tabIndex), [-1, 0, -1], "one tab stop, on the selected row");
  assert.deepEqual(trs.map((r) => r.getAttribute("aria-selected")), ["false", "true", "false"]);
  assert.deepEqual(el.querySelectorAll("th").map((t) => t.getAttribute("data-prio")), ["1", "1", "2"], "priority columns");
  const body = el.querySelectorAll("tbody")[0];
  const ev = key(trs[1], "ArrowDown", body);
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(trs.map((r) => r.tabIndex), [-1, -1, 0]);
  key(trs[2], "Home", body);
  assert.deepEqual(trs.map((r) => r.tabIndex), [0, -1, -1]);
  key(trs[0], "Enter", body);
  assert.deepEqual(picked, ["a"]);
  assert.equal(trs[0].getAttribute("aria-selected"), "true");
  const cell = trs[2].children[1];
  click(cell, body);
  assert.deepEqual(picked, ["a", "c"]);
  g.update({ rows: [] });
  assert.match(el.textContent, /Nothing here/);
  g.destroy();
  assert.equal(el.children.length, 0);
});

test("dataGrid: words are text, never markup, and a sub field makes a two-line cell", () => {
  const { el } = host();
  ui.dataGrid(el, { label: "x", columns: [{ key: "title", label: "Finding", sub: "component" }], rows: [{ id: "1", title: "<img src=x onerror=alert(1)>", component: "openssl 3.0.13" }] });
  const td = el.querySelectorAll("td")[0];
  assert.ok(td.classList.contains("u-dgrid-two"));
  assert.equal(td.innerHTML, "", "nothing set as markup");
  assert.equal(td.textContent, "<img src=x onerror=alert(1)>openssl 3.0.13");
});

test("filterBar: a labelled search, state tabs with counts, arrows between tabs, a click and Clear tell onChange", () => {
  const { el } = host();
  const said = [];
  const b = ui.filterBar(el, { label: "Findings", tabs: [{ id: "all", label: "All", count: 13 }, { id: "open", label: "Open", count: 10 }], count: "13 clusters", onChange: (s) => said.push(s) });
  assert.equal(el.getAttribute("role"), "search");
  const input = el.querySelectorAll("input")[0];
  assert.equal(input.getAttribute("aria-label"), "Search Findings");
  assert.equal(input.getAttribute("type"), "search");
  const tabs = el.querySelectorAll("[data-tab]");
  assert.deepEqual(tabs.map((t) => [t.getAttribute("role"), t.getAttribute("aria-selected"), t.tabIndex]), [["tab", "true", 0], ["tab", "false", -1]]);
  assert.equal(all(el, "u-filterbar-count")[0].textContent, "13 clusters");
  assert.equal(all(el, "u-filterbar-count")[0].getAttribute("aria-live"), "polite");
  const list = all(el, "u-filterbar-tabs")[0];
  key(tabs[0], "ArrowRight", list);
  assert.equal(tabs[1].tabIndex, 0);
  click(tabs[1].children[0], list);
  assert.deepEqual(said.at(-1), { query: "", tab: "open" });
  input.value = "ssl";
  input.dispatchEvent(new FakeEvent("input"));
  assert.deepEqual(said.at(-1), { query: "ssl", tab: "open" });
  const clear = all(el, "u-filterbar-clear")[0];
  assert.equal(clear.hasAttribute("hidden"), false);
  clear.dispatchEvent(new FakeEvent("click"));
  assert.deepEqual(said.at(-1), { query: "", tab: "open" });
  b.update({ count: "10 clusters" });
  assert.equal(all(el, "u-filterbar-count")[0].textContent, "10 clusters");
});

test("splitPane: a named separator with its value; arrows, Home and End within the limits; a phone shows one with Back", () => {
  const { doc, el } = host();
  const list = doc.createElement("div");
  list.className = "u-split-list";
  const detail = doc.createElement("div");
  detail.className = "u-split-detail";
  el.append(list, detail);
  let backs = 0;
  const s = ui.splitPane(el, { label: "Findings register", size: 50, min: 30, max: 70, onBack: () => backs++ });
  assert.deepEqual(el.children.map((c) => c.className), ["u-split-list", "u-split-sep", "u-btn quiet u-split-back", "u-split-detail"]);
  const sep = el.children[1];
  assert.equal(sep.getAttribute("role"), "separator");
  assert.equal(sep.getAttribute("aria-label"), "Resize Findings register");
  assert.equal(sep.getAttribute("aria-valuenow"), "50");
  key(sep, "ArrowRight");
  assert.equal(sep.getAttribute("aria-valuenow"), "54");
  assert.equal(el.style.props["--u-split"], "54%");
  key(sep, "End");
  assert.equal(sep.getAttribute("aria-valuenow"), "70");
  key(sep, "Home");
  assert.equal(sep.getAttribute("aria-valuenow"), "30");
  assert.equal(el.children[2].textContent, "Back to list", "it says where it goes");
  s.update({ back: "All findings" });
  assert.equal(el.children[2].textContent, "All findings");
  s.show("detail");
  assert.equal(el.getAttribute("data-show"), "detail");
  el.children[2].dispatchEvent(new FakeEvent("click"));
  assert.equal(el.getAttribute("data-show"), "list");
  assert.equal(backs, 1);
  assert.throws(() => ui.splitPane(host().el, { label: "x" }), /u-split-list/);
});

test("diffViewer: escaped lines, a changed line beside its replacement, a gutter sign and Removed and Added in words", () => {
  const { el } = host();
  const d = ui.diffViewer(el, { label: "Receipts", before: { label: "Trivy", text: "alias CVE-1\npackage openssl\n<b>x</b>" }, after: { label: "SARIF", text: "alias GHSA-2\npackage openssl\n<b>x</b>\nfixed 3.0.15" } });
  assert.equal(d.changes(), 2);
  assert.equal(el.getAttribute("aria-label"), "Receipts");
  const rows = el.children.filter((r) => r.classList.contains("u-diff-row"));
  assert.deepEqual(rows.map((r) => r.getAttribute("data-kind")), ["change", "same", "same", "add"]);
  assert.equal(rows[0].textContent, "\u2212Removedalias CVE-1+Addedalias GHSA-2");
  assert.equal(rows[2].textContent, "\u00b7<b>x</b>\u00b7<b>x</b>", "markup is shown as text");
  assert.ok(rows[3].children[0].hasAttribute("data-blank"));
  const ev = key(rows[0], "ArrowDown", el);
  assert.equal(ev.defaultPrevented, true);
});

test("diffViewer: a run of removed lines pairs with the run added in their place, line by line", () => {
  const { el } = host();
  const d = ui.diffViewer(el, { label: "x", before: { label: "A", text: "a\nfixed 3.0.14\nseverity critical\nz" }, after: { label: "B", text: "a\nfixed 3.0.15\nseverity high\nz" } });
  const rows = el.children.filter((r) => r.classList.contains("u-diff-row"));
  assert.deepEqual(rows.map((r) => r.getAttribute("data-kind")), ["same", "change", "change", "same"]);
  assert.equal(rows[1].textContent, "\u2212Removedfixed 3.0.14+Addedfixed 3.0.15");
  assert.equal(rows[2].textContent, "\u2212Removedseverity critical+Addedseverity high");
  assert.equal(d.changes(), 2);
});

test("dataGrid: a column's plain width holds it and lays the table out fixed; a grid track is left to the table", () => {
  const { el } = host();
  const g = ui.dataGrid(el, { label: "x", columns: [{ key: "id", label: "ID", width: "88px" }, { key: "title", label: "Finding", width: "minmax(0, 1fr)" }], rows: ROWS });
  const table = el.querySelectorAll("table")[0];
  assert.equal(table.style.props["table-layout"], "fixed");
  const ths = el.querySelectorAll("th");
  assert.equal(ths[0].style.props.width, "88px");
  assert.equal(ths[1].style.props.width, undefined);
  g.update({ columns: COLS });
  assert.equal(el.querySelectorAll("table")[0].style.props["table-layout"], "auto");
});

test("timeline: an ordered list, each event its time and words", () => {
  const { el } = host();
  const t = ui.timeline(el, { label: "History", events: [{ id: "h1", at: "Dec 18 09:14", title: "Imported", detail: "rcpt-trivy-8a1f" }] });
  const ol = el.querySelectorAll("ol")[0];
  assert.equal(ol.getAttribute("aria-label"), "History");
  assert.equal(el.querySelectorAll("time")[0].textContent, "Dec 18 09:14");
  t.update({ events: [] });
  assert.equal(el.querySelectorAll("li").length, 0);
});

test("offerOf: only the registry's lineage makes an offer (origin built_in), its note's signal line when it has one", () => {
  const BUILT_IN = { template_id: "cybersecurity.findings", template_version: "1.0.0", state: "built_in" };
  const v = (note, more = {}) => ({ deliverable: null, wiki_page: null, version: 1, origin: BUILT_IN, versions: [{ version: 1, at: 0, by_thread: null, note, reverted_from: null }], ...more });
  assert.deepEqual(M.offerOf(v(OFFER_NOTE)), { signal: "13 clusters · 2 scanners · 1 disputed" });
  assert.ok(OFFER_NOTE.length <= 200, "a version's note holds 200 characters");
  // Built in, with no signal in its note: offered, with no signal line.
  assert.deepEqual(M.offerOf(v("Added a chart")), { signal: "" });
  assert.deepEqual(M.offerOf(v("Built-in view | ")), { signal: "" });
  assert.deepEqual(M.offerOf(v(null)), { signal: "" });
  assert.deepEqual(M.offerOf(v(OFFER_NOTE, { version: 2 })), { signal: "" }, "the live version's note, not an older one");
  // Never from a note alone: any thread can write one (Review 1 P2-2).
  assert.equal(M.offerOf(v(OFFER_NOTE, { origin: null })), null, "a free-text note confers nothing");
  assert.equal(M.offerOf(v(OFFER_NOTE, { origin: { ...BUILT_IN, state: "forked" } })), null, "a fork is the member's own");
  assert.equal(M.offerOf(v(OFFER_NOTE, { deliverable: "del_1" })), null);
  // A synced row's origin, held to its shape.
  const row = (origin) => M.viewOf ? M.viewOf({ id: "spg_1", origin }) : null;
  if (M.viewOf) {
    assert.deepEqual(row({ template_id: "cybersecurity.findings", template_version: "1.0.0", base_sha256: "sha256:x", state: "built_in" }).origin, BUILT_IN);
    assert.equal(row(null).origin, null);
    assert.equal(row({ state: "built_in" }).origin, null, "no template, no lineage");
  }
});

test("splitPane: a detail that is one padded wrapper of the Page's own is given what that leaves short of 24px; anything else, all of it", () => {
  const { doc, el } = host();
  const list = doc.createElement("div");
  list.className = "u-split-list";
  const detail = doc.createElement("div");
  detail.className = "u-split-detail";
  detail.style.removeProperty = (k) => delete detail.style.props[k];
  el.append(list, detail);
  const looks = new Map();
  const none = { paddingInlineStart: "0px", backgroundColor: "rgba(0, 0, 0, 0)", borderInlineStartWidth: "0px" };
  let redrawn;
  let watching = true;
  doc.defaultView = {
    getComputedStyle: (e) => ({ ...none, ...looks.get(e) }),
    MutationObserver: class { constructor(f) { redrawn = f; } observe(on) { assert.equal(on, detail); } disconnect() { watching = false; } },
  };
  const s = ui.splitPane(el, { label: "Findings" });
  /** What the pane is told to add, of `[tag, look, class]` each; undefined: its own 24px. `bare`: words beside them. */
  const lead = (parts, bare) => {
    detail.textContent = "";
    for (const [tag, look, cls] of parts) {
      const w = doc.createElement(tag);
      if (cls) w.className = cls;
      w.matches = (sel) => sel.split(", ").some((x) => (x.startsWith(".") ? w.classList.contains(x.slice(1)) : x === tag));
      looks.set(w, look);
      detail.append(w);
    }
    detail.childNodes = [...detail.children, ...(bare === undefined ? [] : [{ nodeType: 3, textContent: bare }])];
    redrawn();
    return detail.style.props["--_lead"];
  };
  const pad = (px, more = {}) => ({ paddingInlineStart: `${px}px`, ...more });
  assert.equal(detail.style.props["--_lead"], undefined, "empty, as it starts");
  // One wrapper: its own padding counts, and never less than 24px in all.
  assert.deepEqual([4, 20, 24, 40].map((px) => lead([["div", pad(px)]])), ["20px", "4px", "0px", "0px"]);
  assert.equal(lead([["div", pad(20)]], "\n  "), "4px", "white space beside it is no words");
  assert.equal(lead([["div", {}]]), undefined, "drawn again with none");
  // Beside anything else it says nothing of the rest: plain words after a padded header, a list or a quote (#67664 P2-2).
  assert.equal(lead([["header", pad(16)], ["p", {}]]), undefined);
  assert.equal(lead([["ul", pad(40)], ["p", {}]]), undefined);
  assert.equal(lead([["div", pad(20)]], "Seen 6 times"), undefined);
  // A card, a row and a button pad their own words.
  assert.equal(lead([["div", pad(12, { backgroundColor: "rgb(29, 30, 27)" }), "u-panel"]]), undefined);
  assert.equal(lead([["div", pad(12, { borderInlineStartWidth: "1px" })]]), undefined);
  assert.equal(lead([["div", pad(12), "u-row"]]), undefined);
  assert.equal(lead([["button", pad(14)]]), undefined);
  assert.equal(lead([["div", pad(20)]]), "4px");
  s.destroy();
  assert.deepEqual([detail.style.props["--_lead"], watching], [undefined, false], "left as it was found");
});

test("splitPane: a fixed inspector measures its own px, grows as the separator moves left, and can draw its own Back", () => {
  const { doc, el } = host();
  const list = doc.createElement("div");
  list.className = "u-split-list";
  const detail = doc.createElement("div");
  detail.className = "u-split-detail";
  el.append(list, detail);
  ui.splitPane(el, { label: "Findings register", detail: 440, fill: true, backButton: false });
  assert.deepEqual(el.children.map((c) => c.className), ["u-split-list", "u-split-sep", "u-split-detail"], "no kit Back");
  assert.ok(el.hasAttribute("data-detail") && el.hasAttribute("data-fill"));
  assert.equal(el.style.props["--u-split-detail"], "440px");
  const sep = el.children[1];
  assert.deepEqual([sep.getAttribute("aria-valuemin"), sep.getAttribute("aria-valuemax"), sep.getAttribute("aria-valuenow")], ["320", "560", "440"]);
  key(sep, "ArrowLeft");
  assert.equal(sep.getAttribute("aria-valuenow"), "456");
  key(sep, "End");
  assert.equal(el.style.props["--u-split-detail"], "560px");
});

test("filterBar: a shortcut key puts the search box in focus from anywhere but a field", () => {
  const { doc, el } = host();
  ui.filterBar(el, { label: "Findings", shortcut: "/" });
  const input = el.querySelectorAll("input")[0];
  let focused = 0;
  input.focus = () => focused++;
  assert.equal(input.getAttribute("aria-keyshortcuts"), "/");
  assert.equal(el.querySelectorAll("kbd")[0].textContent, "/");
  const e = new FakeEvent("keydown", { key: "/" });
  e.target = doc.body;
  doc.dispatchEvent(e);
  assert.equal(focused, 1);
  assert.equal(e.defaultPrevented, true);
  const inField = new FakeEvent("keydown", { key: "/" });
  inField.target = input;
  doc.dispatchEvent(inField);
  assert.equal(focused, 1, "typed in a field, the key is the field's");
});

test("the Findings bundle passes the kit's lint and holds the 13 clusters the spec names", () => {
  assert.deepEqual(lintPage(findingsHtml()), []);
  const by = (s) => FINDINGS.filter((r) => r.state === s).length;
  assert.equal(FINDINGS.length, 13);
  assert.equal(by("Open") + by("Disputed"), 10);
  assert.equal(by("Disputed"), 1);
  assert.equal(by("Unresolved"), 1);
  assert.equal(by("Refuted"), 2);
  assert.equal(FINDINGS.reduce((n, r) => n + r.sources, 0), 18, "18 observations");
  const f9 = FINDINGS.find((r) => r.id === "FND-009");
  assert.deepEqual([f9.sev, f9.impact], ["High", "Low"]);
  assert.doesNotMatch(findingsHtml(), /<h1|box-shadow|gradient|#[0-9a-f]{3,6}\b|https?:/i);
});

test("the Findings stock package: one source of truth, its manifest closed and its sample inlined word for word", () => {
  // The sample index.html shows unconnected is sample.json itself (parsed from between its markers).
  const html = findingsHtml();
  const m = /\/\*sample:begin\*\/([\s\S]*?)\/\*sample:end\*\//.exec(html);
  assert.ok(m, "index.html inlines its sample between /*sample:begin*/ and /*sample:end*/");
  assert.deepEqual(JSON.parse(m[1]), SAMPLE, "index.html's sample is sample.json");
  assert.deepEqual(Object.keys(MANIFEST).sort(), ["contracts", "icon", "kit", "layout", "niche", "scope", "spec", "summary", "template_id", "template_version", "title", "workflow_id"]);
  assert.equal(MANIFEST.template_id, "cybersecurity.findings");
  assert.deepEqual(MANIFEST.contracts, [{ slot: "findings", contract: "security.findings@1", mode: "read_write", optional: false, fallback: "project_store" }]);
  // Its only contract calls name the slot it declares; it reads its source first, writes only a triage.
  const calls = [...html.matchAll(/pill\.contract\.call\("([a-z_]+)", "([a-z_]+)"/g)].map((c) => `${c[1]}.${c[2]}`);
  assert.deepEqual([...new Set(calls)].sort(), ["findings.list", "findings.triage"]);
  // No record id is baked in: its discussion and outcome are found by title in its own project.
  assert.doesNotMatch(html, /\b(thr|out|prj|spg)_[0-9A-HJKMNP-TV-Z]{26}\b/);
  // How it behaves (paging, live purity, retries, triage answers, briefs) is run for real: findings-behaviour.test.mjs.
  assert.match(html, /fields: \["id", "title"\]/, "only id and title, so a long list is not cut short");
});
