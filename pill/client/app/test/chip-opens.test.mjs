// What a composer's chips may be opening (`thread/chipOpens.ts`), by the keys `threadFile.ts` opens by: a chip taken
// off stops its own open; an upload's chip whose id changes to the hub's (`up_N` to `att_…`) is the same file, so its
// open goes on; the field closing stops every chip's, a file a thread names and a restored draft's kept chip included.
// `RichEditor.tsx` stops each key these give (read as source below).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const C = await load("thread/chipOpens");
const K = await load("files/openKey");
const ATT = "att_01ARZ3NDEKTSV4RRFFQ69G5FAY";
const OTHER = "att_01ARZ3NDEKTSV4RRFFQ69G5FB0";

test("an upload's chip turning into the hub's id is the same open: nothing stopped; taken off, its open stops", () => {
  const file = new Blob(["heic"], { type: "image/heic" });
  const local = new Map([["up_1", file]]);
  const get = (id) => local.get(id);
  const loading = [{ type: "att", value: "up_1", data: {} }];
  // Its upload done: held under the hub's id too, and the chip now stands under it.
  local.set(ATT, file);
  const uploaded = [{ type: "att", value: ATT, data: {} }];
  assert.deepEqual(C.goneOpenKeys(loading, uploaded, "thr_1", get), [], "the same file: its open goes on");
  // Taken off: both its bytes and its hub id stop.
  assert.deepEqual(C.goneOpenKeys(uploaded, [], "thr_1", get), [file, K.openKey.kept(ATT)]);
  // Another chip taken off leaves this one's open be.
  const both = [...uploaded, { type: "att", value: OTHER, data: {} }];
  assert.deepEqual(C.goneOpenKeys(both, uploaded, "thr_1", get), [K.openKey.kept(OTHER)]);
});

test("a file a thread names and a restored draft's kept chip are stopped by the keys their opens go by", () => {
  const chips = [
    { type: "file", value: "f1", data: { path: "/work/IMG_1.HEIC", node: "nod_1" } },
    { type: "file", value: "f2", data: { path: "/work/plan.md" } },
    { type: "att", value: ATT, data: {} },
    { type: "ref", value: "thr_9", data: { kind: "thread" } },
  ];
  const keys = [...C.chipOpenKeys(chips, "thr_1", () => undefined)];
  assert.deepEqual(keys, [K.openKey.path("thr_1", "/work/IMG_1.HEIC", "nod_1"), K.openKey.path("thr_1", "/work/plan.md", undefined), K.openKey.kept(ATT)]);
  // As `openThreadFile` keys them: the machine asked for, none when the chip names none.
  assert.equal(K.openKey.path("thr_1", "/work/plan.md", undefined), "file::thr_1:/work/plan.md");
  assert.equal(K.openKey.path(null, "/a", null), K.openKey.path(null, "/a", undefined));
});

test("RichEditor stops what a change took off before it lets go of the bytes, and every chip's open as it closes", () => {
  const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/thread/RichEditor.tsx"), "utf8");
  const change = src.indexOf("for (const key of goneOpenKeys(before.filter(isChip)");
  assert.ok(change > 0, "a change stops the opens of the chips it took off");
  assert.ok(change < src.indexOf("for (const id of attIds(before)) if (!kept.has(id)) letGo(id, kept);"), "while their bytes are still held");
  const close = src.indexOf("for (const key of chipOpenKeys(last.filter(isChip)");
  assert.ok(close > 0, "the field closing stops every chip's open");
  assert.ok(close < src.indexOf("for (const h of ownHandles.values()) if (h.owner === \"editor\") h.cancel();"), "before its uploads are let go");
  assert.doesNotMatch(src, /stopOpening\(file\)/, "never by a file alone: an upload's id change keeps its open");
  // threadFile keys a thread's file by the machine asked for, as the chip names it.
  const tf = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/files/threadFile.ts"), "utf8");
  assert.match(tf, /const open = begin\(openKey\.path\(thread \|\| null, path, opts\.node\), name\);/);
});
