// The cybersecurity `Findings` built-in View, the gold-standard Kit 2 + SDK View the other Built-In Views follow:
// Direction A (achromatic ledger), owner-approved (`ask_01MACV7RZE1WK9RT3BNSTRB4FA`). Its one source of truth is its
// stock package, `pill/crates/hub/stock_views/cybersecurity/findings/` (manifest.json, index.html, sample.json), which
// the hub embeds (`build.rs`); this file reads that package for the live-app shots and the tests, and keeps nothing of
// its own. Edit the package, never a copy.
//
// The bundle shows sample.json (also inlined in index.html between `/*sample:begin*/` and `/*sample:end*/`, held equal
// by builtin-views-kit2.test.mjs) until a source fills its `findings` slot (`security.findings@1`), then that source's
// rows. It finds the discussion and outcome it belongs to by title in its own project (`pill.data`), opens a discussion
// about a finding (`pill.discuss`), assigns and moves it with the app's pickers, menus and confirms, and keeps what the
// member did (`pill.store`).

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The package's folder. */
export const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../crates/hub/stock_views/cybersecurity/findings");
const read = (name) => readFileSync(resolve(PACKAGE, name), "utf8");

/** Its manifest. */
export const MANIFEST = JSON.parse(read("manifest.json"));
/** What it shows until a source fills its slot. */
export const SAMPLE = JSON.parse(read("sample.json"));
/** The clusters, their detail and the owners a finding can be assigned to, from the sample. */
export const FINDINGS = SAMPLE.findings;
export const DETAIL = SAMPLE.detail;
export const OWNERS = SAMPLE.owners;

/** The suggestion's version note the offer card reads (`offerOf`): the mark, then its one signal line. */
export const OFFER_NOTE = "Built-in view | 13 clusters · 2 scanners · 1 disputed";

/** The View's bundle, as the hub ships it. */
export function findingsHtml() {
  return read("index.html");
}
