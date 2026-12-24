// A text too large to read whole, read a window at a time from its address (`deliverables/adapters/longText.ts`), with
// no page: a `Range` read of the hub's stream address (206 and its `Content-Range` total), a server that ignores `Range`
// read only as far as the window, past the end nothing, a ticket that ran out told apart (404, 410) and read once more
// from a fresh address, bytes held on this device sliced, a range read over pill.link read a window at a time and never
// fetched, a read stopped once its file is closed; and the windows
// themselves (`files/stream.ts`) laid end to end over such reads, every line once.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

// One load, so the adapter's reader and the test hold bytes in the same `localBytes` map.
const [L, B] = await loadMany(["deliverables/adapters/longText", "deliverables/localBytes"], {
  "../sync": "const the = () => ({ status: {} }), read = async () => null;",
});

const enc = new TextEncoder();
const dec = new TextDecoder();
const URL_ = "https://pill.example/files/stream/" + "a".repeat(64);

/** A hub that answers `Range` as `file_stream.rs` does (206, `Content-Range`), or ignores it (`ranges: false`: 200, whole). */
function hub(bytes, { ranges = true, status = null, length = true } = {}) {
  const asked = [];
  globalThis.fetch = async (url, init = {}) => {
    const range = new Headers(init.headers).get("range");
    asked.push({ url: String(url), range });
    if (status) return new Response("gone", { status });
    const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
    if (ranges && m) {
      const from = Number(m[1]);
      if (from >= bytes.length) return new Response(null, { status: 416, headers: { "content-range": `bytes */${bytes.length}` } });
      const to = Math.min(Number(m[2]), bytes.length - 1);
      return new Response(bytes.slice(from, to + 1), { status: 206, headers: { "content-range": `bytes ${from}-${to}/${bytes.length}` } });
    }
    return new Response(bytes, { status: 200, headers: length ? { "content-length": String(bytes.length) } : {} });
  };
  return asked;
}

const lines = (n) => Array.from({ length: n }, (_, i) => `line ${String(i).padStart(6, "0")} — words\n`).join("");

test("a window is asked for by Range, and the file's size is the Content-Range total", async () => {
  const bytes = enc.encode("0123456789abcdef");
  const asked = hub(bytes);
  const read = L.rangeReadOf(URL_, new AbortController().signal);
  const got = await read(4, 6);
  assert.equal(dec.decode(got.bytes), "456789");
  assert.equal(got.size, 16);
  assert.equal(asked[0].range, "bytes=4-9");
  // Past the end: nothing, and the file ends where it was asked.
  assert.deepEqual(await read(16, 6).then((r) => [r.bytes.length, r.size]), [0, 16]);
});

test("a server that ignores Range is read only as far as the window, from the right place", async () => {
  const bytes = enc.encode("0123456789abcdef");
  hub(bytes, { ranges: false });
  const read = L.rangeReadOf(URL_, new AbortController().signal);
  const got = await read(10, 4);
  assert.equal(dec.decode(got.bytes), "abcd");
  assert.equal(got.size, 16);
  // No length said: the size is what the read saw, and one more byte while it stopped short of the end.
  hub(bytes, { ranges: false, length: false });
  const short = await L.rangeReadOf(URL_, new AbortController().signal)(0, 4);
  assert.equal(dec.decode(short.bytes), "0123");
  assert.ok(short.size > 4, String(short.size));
  const end = await L.rangeReadOf(URL_, new AbortController().signal)(12, 10);
  assert.deepEqual([dec.decode(end.bytes), end.size], ["cdef", 16]);
});

test("a ticket that ran out (404, 410) is told apart, and read once more from a fresh address", async () => {
  for (const status of [404, 410]) {
    hub(enc.encode("x"), { status });
    await assert.rejects(L.rangeReadOf(URL_, new AbortController().signal)(0, 4), (e) => e instanceof L.AddressGone && e.status === status);
  }
  hub(enc.encode("x"), { status: 500 });
  await assert.rejects(L.rangeReadOf(URL_, new AbortController().signal)(0, 4), (e) => !(e instanceof L.AddressGone));
  // Said beside a Try again button: the words never say it again.
  assert.equal(L.whyNot(new L.AddressGone(404)), "The file’s address ran out");
  // A further window: the reason only where it says more, never "couldn’t be read: … couldn’t be read".
  assert.equal(L.whyNotMore(new Error("x")), "More of this file couldn’t be read");
  assert.equal(L.whyNotMore(new L.AddressGone(410)), "More of this file couldn’t be read: The file’s address ran out");
  assert.equal(L.whyNotMore(new L.NotText(9)), "More of this file couldn’t be read: This file isn’t text");
  assert.equal(L.whyNot(new L.NotText(9)), "This file isn’t text");

  // A fresh address once; a second refusal is the reader's.
  const FRESH = URL_.replace(/a{64}/, "b".repeat(64));
  const bytes = enc.encode("hello\nworld\n");
  globalThis.fetch = async (url, init) => (String(url) === FRESH ? new Response(bytes.slice(0, 6), { status: 206, headers: { "content-range": `bytes 0-5/${bytes.length}` } }) : new Response("", { status: 404 }));
  let minted = 0;
  const remint = async () => (minted++, FRESH);
  const got = await L.withFreshAddress(URL_, remint, (u) => L.rangeReadOf(u, new AbortController().signal)(0, 6));
  assert.equal(dec.decode(got.bytes), "hello\n");
  assert.equal(minted, 1);
  await assert.rejects(L.withFreshAddress(URL_, async () => URL_, (u) => L.rangeReadOf(u, new AbortController().signal)(0, 6)), L.AddressGone);
  await assert.rejects(L.withFreshAddress(URL_, undefined, (u) => L.rangeReadOf(u, new AbortController().signal)(0, 6)), L.AddressGone);
  await assert.rejects(L.withFreshAddress(URL_, async () => null, (u) => L.rangeReadOf(u, new AbortController().signal)(0, 6)), L.AddressGone);
});

test("bytes held on this device are sliced, never fetched; a closed file's read stops", async () => {
  globalThis.fetch = async () => assert.fail("held bytes are never fetched");
  const blob = new Blob([enc.encode("abcdefghij")], { type: "text/plain" });
  // A held address as `holdLocalFile` keeps it (a `blob:` one needs a page): taken by its own map.
  const url = B.holdLocalFile(new Blob([blob], { type: "image/svg+xml" }), { name: "x.svg" });
  const got = await L.rangeReadOf(url, new AbortController().signal)(3, 4);
  assert.deepEqual([dec.decode(got.bytes), got.size], ["defg", 10]);
  B.dropLocalFile(url);

  const stop = new AbortController();
  stop.abort();
  await assert.rejects(L.rangeReadOf(URL_, stop.signal)(0, 4), (e) => e.name === "AbortError");
});

test("windows laid end to end over Range reads show every line once, in order, up to 4 MiB on screen", async () => {
  const text = lines(120_000); // ~2.6 MiB of ASCII and a three-byte dash per line
  const bytes = enc.encode(text);
  hub(bytes);
  const read = L.rangeReadOf(URL_, new AbortController().signal);
  let view = await L.firstWindow(read);
  assert.ok(view.loaded <= L.TEXT_WINDOW && view.text.endsWith("\n"));
  assert.equal(view.size, bytes.length);
  while (L.moreToShow(view)) {
    const next = await L.nextWindow(view, read);
    assert.ok(next.loaded > view.loaded && next.text.endsWith("\n"));
    view = next;
  }
  assert.equal(view.text, text, "the whole file, every line once");

  // A server that ignores Range gives the same windows.
  hub(bytes, { ranges: false });
  const whole = L.rangeReadOf(URL_, new AbortController().signal);
  let v2 = await L.firstWindow(whole);
  while (L.moreToShow(v2)) v2 = await L.nextWindow(v2, whole);
  assert.equal(v2.text, text);
});

test("a stray byte that is not UTF-8 shows as U+FFFD and Load more reads on; a character cut by a window is never broken", async () => {
  const text = lines(30_000); // ~0.9 MiB: four windows, a three-byte dash in every line
  const bytes = enc.encode(text);
  // One stray byte in the second window, in place of a letter of a line (a log line written by something else).
  const at = L.TEXT_WINDOW + 1000 + text.slice(L.TEXT_WINDOW + 1000).indexOf("words");
  const byteAt = enc.encode(text.slice(0, at)).length;
  bytes[byteAt] = 0xff;
  hub(bytes);
  const read = L.rangeReadOf(URL_, new AbortController().signal);
  let view = await L.firstWindow(read);
  while (L.moreToShow(view)) {
    const next = await L.nextWindow(view, read);
    assert.ok(next.loaded > view.loaded, "always further on, past the stray byte");
    view = next;
  }
  assert.equal(view.loaded, bytes.length, "read to the end");
  assert.equal(view.text, `${text.slice(0, at)}�${text.slice(at + 1)}`, "the stray byte alone is U+FFFD; every dash split by a window is whole");
  assert.equal(view.text.split("�").length, 2, "one replacement only");
});

test("a short last window with one stray byte reads on (R1-M3); a NUL or dense binary there is still not text", async () => {
  // Exactly one window of whole lines, then a last window of a few bytes: the first window ends at its last line.
  const row = `${"x".repeat(99)}\n`;
  const head = enc.encode(row.repeat(Math.floor(L.TEXT_WINDOW / row.length)));
  const filler = enc.encode(`${"y".repeat(L.TEXT_WINDOW - head.length - 1)}\n`);
  const lastOf = (tail) => new Uint8Array([...head, ...filler, ...tail]);
  const open = async (bytes) => {
    hub(bytes);
    const read = L.rangeReadOf(URL_, new AbortController().signal);
    const first = await L.firstWindow(read);
    assert.equal(first.loaded, L.TEXT_WINDOW, "the first window is whole lines, up to the window's edge");
    return [first, read];
  };
  // One stray byte in a 15-byte tail: once in 15 bytes is "more than one in 64", but a last window is judged as at least
  // `BROKEN_FLOOR` bytes, so it shows as U+FFFD and the file reads to its end.
  const tail = new Uint8Array([...enc.encode("tail "), 0xff, ...enc.encode(" end.\n")]);
  assert.ok(tail.length < 64);
  const stray = lastOf(tail);
  let [view, read] = await open(stray);
  view = await L.nextWindow(view, read);
  assert.equal(view.loaded, stray.length, "read to the end, never NotText");
  assert.ok(view.text.endsWith("tail \uFFFD end.\n"), JSON.stringify(view.text.slice(-20)));
  assert.equal(view.text.split("\uFFFD").length, 2, "one replacement only");
  assert.equal(L.moreToShow(view), false);
  // A NUL among bytes that are not UTF-8 in that short tail: still not text.
  [view, read] = await open(lastOf(new Uint8Array([...enc.encode("tail "), 0xff, 0x00, ...enc.encode("\n")])));
  await assert.rejects(L.nextWindow(view, read), L.NotText);
  // Dense binary in the tail (no NUL, broken all through): still more than one in 64 of the floor.
  [view, read] = await open(lastOf(new Uint8Array(200).fill(0xff)));
  await assert.rejects(L.nextWindow(view, read), L.NotText);
});

test("a binary file named as text is still not text: a NUL among bytes that are not UTF-8, or too many broken ones", async () => {
  // A picture's start: not UTF-8, with NULs in it.
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, ...enc.encode("x".repeat(200))]);
  hub(png);
  await assert.rejects(L.firstWindow(L.rangeReadOf(URL_, new AbortController().signal)), (e) => e instanceof L.NotText && e.size === png.length);
  // No NUL, but broken all through (a Latin-1 or random file): more than one broken sequence in 64 bytes.
  const noisy = new Uint8Array(4096).map((_, i) => (i % 16 === 0 ? 0xff : 0x61));
  hub(noisy);
  await assert.rejects(L.firstWindow(L.rangeReadOf(URL_, new AbortController().signal)), L.NotText);
  // A text's own U+FFFD characters (valid UTF-8) are never counted as broken: thirty of them and one stray byte read on.
  const own = enc.encode(`${"�".repeat(30)} said ten times\n`.repeat(4));
  const withStray = new Uint8Array([...own, 0xff, ...enc.encode("end\n")]);
  hub(withStray);
  const v = await L.firstWindow(L.rangeReadOf(URL_, new AbortController().signal));
  assert.equal(v.loaded, withStray.length);
  assert.equal(v.text, `${new TextDecoder().decode(own)}�end\n`);
  // Valid UTF-8 reads strictly as it did: a NUL in a text that is all UTF-8 is shown, never called binary.
  hub(enc.encode("a\u0000b\n"));
  assert.equal((await L.firstWindow(L.rangeReadOf(URL_, new AbortController().signal))).text, "a\u0000b\n");
});

/** A range read held here over `bytes`, as `RelayRangeSource` looks from an adapter: each read noted. */
function heldRange(bytes) {
  const asked = [];
  return {
    asked,
    probe: async () => ({ size: bytes.length, mime: "text/html", block0: bytes.slice(0, 16) }),
    readRange: async (from, to) => (asked.push([from, to]), bytes.slice(from, Math.min(to, bytes.length))),
    readAll: async () => (asked.push("all"), new Blob([bytes])),
  };
}

test("a range read held here (a file over pill.link) gives its windows, every line once, never fetched nor read whole", async () => {
  globalThis.fetch = async (url) => assert.fail(`fetched ${url}`);
  const text = Array.from({ length: 30_000 }, (_, i) => `line ${i} — steady\n`).join("");
  const bytes = enc.encode(text);
  const range = heldRange(bytes);
  let closed = 0;
  const url = B.holdLocalRange(range, () => closed++);
  const read = L.rangeReadOf(url, new AbortController().signal);
  let v = await L.firstWindow(read);
  assert.equal(v.size, bytes.length);
  assert.deepEqual(range.asked, [[0, L.TEXT_WINDOW]]);
  while (L.moreToShow(v)) v = await L.nextWindow(v, read);
  assert.equal(v.text, text);
  assert.ok(!range.asked.includes("all"));
  B.dropLocalFile(url);
  assert.equal(closed, 1);
});

test("a held range is read whole up to what its reader takes; a card's never past its own most", async () => {
  const bytes = enc.encode("x".repeat(1000));
  const signal = new AbortController().signal;
  const range = heldRange(bytes);
  const url = B.holdLocalRange(range, () => {});
  assert.equal((await B.readHeldBounded(url, 1000, signal)).s, "ok");
  assert.deepEqual(await B.readHeldBounded(url, 999, signal), { s: "big", size: 1000 });
  const card = heldRange(bytes);
  const inCard = B.holdLocalRange(card, () => {}, 500);
  assert.deepEqual(await B.readHeldBounded(inCard, 4 << 20, signal), { s: "big", size: 1000 });
  assert.deepEqual(card.asked, [], "nothing past its first block");
  B.dropLocalFile(url);
  B.dropLocalFile(inCard);
});
