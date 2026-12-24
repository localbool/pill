// The Deliverables screen's list (`src/deliverables/library.ts`): what each thing is, where it came from and which day
// it stands under. Pure; no page is opened.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const L = await load("deliverables/library");
const NOW = new Date(2026, 11, 22, 15, 0).getTime();
const HOUR = 3_600_000;
const rec = (over = {}) => ({ id: "del_1", scope: "owner", name: "plan.md", media_type: "text/markdown", source: { kind: "artifact" }, revision_count: 1, archived: false, created_at: NOW, updated_at: NOW, created_by: { kind: "member", member: "mem_1" }, rev: 1, created_rev: 1, ...over });

test("a file is what its name says first, then its type", () => {
  assert.equal(L.kindOf("plan.md", "text/markdown"), "document");
  assert.equal(L.kindOf("fix.diff", "text/plain"), "code", "an agent's diff is often sent as text");
  assert.equal(L.kindOf("page.HTML"), "page");
  assert.equal(L.kindOf("numbers.xlsx"), "data");
  assert.equal(L.kindOf("shot", "image/png"), "media");
  assert.equal(L.kindOf("archive.zip", "application/zip"), "file");
  for (const [name, type] of [["Bracket.step", "model/step"], ["Pin.stp", "text/plain"], ["Housing.iges", "model/iges"], ["Housing.igs", "text/plain"], ["Floor plan.dxf", "image/vnd.dxf"], ["Site.dwg", "image/vnd.dwg"]])
    assert.equal(L.kindOf(name, type), "file", `${name}: neither a picture nor a document`);
  // Titled for people, with no ending of its own: a drawing by its type is no picture, however the type is written.
  for (const name of ["Floor plan", "Site v1.2", "Site.final"])
    for (const type of ["image/vnd.dxf", "image/vnd.dwg", "image/x-dxf", "image/x-dwg", "application/dxf", "Image/Vnd.DXF; charset=utf-8"]) assert.equal(L.kindOf(name, type), "file", `${name}, ${type}`);
  assert.equal(L.ofRecord(rec({ name: "Floor plan", media_type: "image/vnd.dwg" })).kind, "file");
  assert.equal(L.kindOf("Floor plan", "image/vnd.adobe.photoshop"), "media", "another vendor's picture is still one");
  for (const k of L.KINDS) assert.match(L.iconFor(k.kind), /^i-/);
});

test("a deliverable keeps the thread it came from: its own, else the one that made it", () => {
  assert.equal(L.ofRecord(rec({ thread: "thr_1" })).thread, "thr_1");
  assert.equal(L.ofRecord(rec({ created_by: { kind: "thread", thread: "thr_2" } })).thread, "thr_2");
  assert.equal(L.ofRecord(rec()).thread, null);
});

test("a list cut at the newest says so, and a search that finds nothing in it never says there is none", () => {
  assert.equal(L.partialNote(0), "", "whole: nothing to say");
  assert.equal(L.partialNote(0, true, false), "");
  assert.equal(L.partialNote(500), "Showing the newest 500");
  assert.equal(L.partialNote(500, true, true), "From the newest 500");
  assert.equal(L.partialNote(500, true, false), "No match in the newest 500");
});

test("overlapping reads: an older answer never lands over a newer one, and a slow line's answers still land", () => {
  const sent = L.inOrder();
  const [a, b] = [sent(), sent()];
  assert.equal(b(), true, "the newer answer lands first");
  assert.equal(a(), false, "the older one, late, is dropped");
  const [c, d] = [sent(), sent()];
  assert.equal(c(), true, "in order, though a newer read is already out");
  assert.equal(d(), true);
});

test("newest first, under Today, This week and Earlier, none drawn empty; search and kind narrow it", () => {
  const all = [
    rec({ id: "a", name: "old.md", updated_at: NOW - 30 * 24 * HOUR }),
    rec({ id: "b", name: "morning.csv", updated_at: NOW - 6 * HOUR }),
    rec({ id: "c", name: "now.md", updated_at: NOW - HOUR }),
    rec({ id: "d", name: "sunday.md", updated_at: NOW - 2 * 24 * HOUR }),
  ].map(L.ofRecord);
  const said = (g) => g.map((s) => [s.name, s.items.map((d) => d.name)]);
  assert.deepEqual(said(L.spans(all, NOW)), [["Today", ["now.md", "morning.csv"]], ["This week", ["sunday.md"]], ["Earlier", ["old.md"]]]);
  assert.deepEqual(said(L.spans(all, NOW, "NOW")), [["Today", ["now.md"]]]);
  assert.deepEqual(said(L.spans(all, NOW, "", "data")), [["Today", ["morning.csv"]]]);
  assert.deepEqual(L.spans([], NOW), []);
});
