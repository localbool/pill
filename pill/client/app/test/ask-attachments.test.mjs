// What a thing an ask brings is, as it is drawn (B66, `asks/attachmentKind.ts`): a file by its path shown in place as
// a picture, a clip or a recording, by its name's ending or else by the type the asker gave; a PDF or any other file as
// a card that opens it; a picture the hub keeps, read in place; another file the hub keeps, a card; a web address never
// read here; and what names nothing, its words. A link or a picture reads as it did before files were brought (B65).

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const k = await load("asks/attachmentKind");
const links = await load("files/fileLinks");
const HASH = `sha256:${"ab".repeat(32)}`;
const ATT = "att_01M98Y1Y9GG2TKC4C0RK5FWGDM";

test("a file by its path is shown in place by its kind; a PDF and anything else is a card", () => {
  const cases = [
    [{ kind: "file", at: "shots/hero.png" }, { as: "media", media: "image", src: "shots/hero.png", path: "shots/hero.png" }],
    [{ kind: "file", at: "/tmp/take.MP3" }, { as: "media", media: "audio", src: "/tmp/take.MP3", path: "/tmp/take.MP3" }],
    [{ kind: "file", at: "out/voice.opus" }, { as: "media", media: "audio", src: "out/voice.opus", path: "out/voice.opus" }],
    [{ kind: "file", at: "out/launch.mov" }, { as: "media", media: "video", src: "out/launch.mov", path: "out/launch.mov" }],
    [{ kind: "file", at: "docs/brief.pdf" }, { as: "file", path: "docs/brief.pdf", kind: "pdf" }],
    [{ kind: "file", at: "out/report.md" }, { as: "file", path: "out/report.md", kind: "text" }],
    [{ kind: "file", at: "out/page.html" }, { as: "file", path: "out/page.html", kind: "html" }],
    [{ kind: "file", at: "photos/IMG_1.HEIC" }, { as: "file", path: "photos/IMG_1.HEIC", kind: "binary" }],
    // A file says it is one: no extension needed, and none is guessed.
    [{ kind: "file", at: "build/output" }, { as: "file", path: "build/output", kind: "text" }],
    // With no ending, the type the asker gave says what it is.
    // ...and is carried on, so it is read, played and opened as that type (Safari plays no untyped recording).
    [{ kind: "file", at: "/tmp/voiceover", media_type: "audio/mpeg" }, { as: "media", media: "audio", src: "/tmp/voiceover", path: "/tmp/voiceover", type: "audio/mpeg" }],
    [{ kind: "file", at: "/tmp/scan", media_type: "Application/PDF; q=1" }, { as: "file", path: "/tmp/scan", kind: "pdf", type: "application/pdf" }],
    [{ kind: "file", at: "/tmp/clip", media_type: "video/mp4" }, { as: "media", media: "video", src: "/tmp/clip", path: "/tmp/clip", type: "video/mp4" }],
    [{ kind: "file", at: "/tmp/shot", media_type: "image/webp" }, { as: "media", media: "image", src: "/tmp/shot", path: "/tmp/shot", type: "image/webp" }],
    [{ kind: "file", at: "file:///tmp/take", media_type: "audio/ogg" }, { as: "file", path: "/tmp/take", kind: "audio", type: "audio/ogg" }],
    // Never a page or a script by what the asker says.
    [{ kind: "file", at: "/tmp/page", media_type: "text/html" }, { as: "file", path: "/tmp/page", kind: "text" }],
    [{ kind: "file", at: "/tmp/page", media_type: "application/xhtml+xml" }, { as: "file", path: "/tmp/page", kind: "text" }],
    // An ending wins over the type the asker gave; an SVG is drawn only when its name says so.
    [{ kind: "file", at: "notes.txt", media_type: "image/png" }, { as: "file", path: "notes.txt", kind: "text" }],
    [{ kind: "file", at: "/tmp/logo", media_type: "image/svg+xml" }, { as: "file", path: "/tmp/logo", kind: "text" }],
    // A `file://` address is opened from its card, never read in place.
    [{ kind: "file", at: "file:///tmp/shot.png" }, { as: "file", path: "/tmp/shot.png", kind: "picture" }],
    // What the hub keeps.
    [{ kind: "file", at: HASH }, { as: "media", media: "image", src: HASH, path: null }],
    [{ kind: "file", at: `pill-att://${ATT}`, title: "mock.png" }, { as: "media", media: "image", src: `pill-att://${ATT}`, path: null }],
    [{ kind: "file", at: `pill-att://${ATT}`, title: "contract.pdf" }, { as: "kept", id: ATT }],
    // A clip, a recording or an SVG the hub keeps (an ask's file kept by its path): shown in place, read as the type the
    // hub found it is, never a card to download.
    [{ kind: "file", at: ATT, media_type: "audio/mp4" }, { as: "media", media: "audio", src: `pill-att://${ATT}`, path: null, type: "audio/mp4" }],
    [{ kind: "file", at: `pill-att://${ATT}`, title: "walk", media_type: "video/mp4" }, { as: "media", media: "video", src: `pill-att://${ATT}`, path: null, type: "video/mp4" }],
    [{ kind: "file", at: `pill-att://${ATT}`, title: "logo.svg", media_type: "image/svg+xml" }, { as: "media", media: "image", src: `pill-att://${ATT}`, path: null, type: "image/svg+xml" }],
    [{ kind: "file", at: `pill-att://${ATT}`, title: "002-form.png", media_type: "image/png" }, { as: "media", media: "image", src: `pill-att://${ATT}`, path: null, type: "image/png" }],
    [{ kind: "file", at: `pill-att://${ATT}`, title: "report", media_type: "application/pdf" }, { as: "kept", id: ATT }],
    [{ kind: "file", at: `pill-att://${ATT}`, title: "page", media_type: "text/html" }, { as: "kept", id: ATT }],
    // Never the web, never another machine, never a script.
    [{ kind: "file", at: "https://example.com/a.png" }, { as: "web", href: "https://example.com/a.png" }],
    [{ kind: "file", at: "//host/share/a.png" }, { as: "words" }],
    [{ kind: "file", at: "file://server/share/a.png" }, { as: "words" }],
    [{ kind: "file", at: "javascript:alert(1)" }, { as: "words" }],
    [{ kind: "file", at: "data:image/png;base64,AA" }, { as: "words" }],
    [{ kind: "file", at: "  " }, { as: "words" }],
  ];
  for (const [item, want] of cases) assert.deepEqual(k.shownAs(item), want, JSON.stringify(item));
});

test("a link or a picture reads as before: a path is a file, a picture or a recording shown in place, anything else words", () => {
  const cases = [
    [{ kind: "link", at: "/Users/a/icons/option-a.png", title: "option-a.png" }, { as: "media", media: "image", src: "/Users/a/icons/option-a.png", path: "/Users/a/icons/option-a.png" }],
    [{ kind: "link", at: "out/take.m4a" }, { as: "media", media: "audio", src: "out/take.m4a", path: "out/take.m4a" }],
    [{ kind: "link", at: "out/report.md" }, { as: "file", path: "out/report.md", kind: "text" }],
    [{ kind: "link", at: "docs/brief.pdf" }, { as: "file", path: "docs/brief.pdf", kind: "pdf" }],
    [{ kind: "link", at: "file:///tmp/out/notes%20v2.md" }, { as: "file", path: "/tmp/out/notes v2.md", kind: "text" }],
    [{ kind: "link", at: "HTTPS://example.com/upper" }, { as: "web", href: "HTTPS://example.com/upper" }],
    [{ kind: "link", at: "ABC-123" }, { as: "words" }],
    [{ kind: "link", at: "v1.2.3" }, { as: "words" }],
    [{ kind: "link", at: "pill.dev" }, { as: "words" }],
    [{ kind: "link", at: "icon@2x.png" }, { as: "words" }],
    [{ kind: "link", at: "build/output" }, { as: "words" }],
    [{ kind: "picture", at: "shots/chart.png" }, { as: "media", media: "image", src: "shots/chart.png", path: "shots/chart.png" }],
    [{ kind: "picture", at: HASH }, { as: "media", media: "image", src: HASH, path: null }],
    [{ kind: "picture", at: ATT }, { as: "media", media: "image", src: `pill-att://${ATT}`, path: null }],
    [{ kind: "picture", at: "file:///tmp/out/shot.png" }, { as: "file", path: "/tmp/out/shot.png", kind: "picture" }],
    [{ kind: "picture", at: "Figure 3" }, { as: "words" }],
    [{ kind: "picture", at: "https://example.com/a.png" }, { as: "words" }],
    [{ kind: "page", page: "pag_01M98Y1Y9GG2TKC4C0RK5FWGDM" }, { as: "page", page: "pag_01M98Y1Y9GG2TKC4C0RK5FWGDM" }],
    [{ kind: "page" }, { as: "words" }],
    [{ kind: "something_new", at: "a.png" }, { as: "words" }],
  ];
  for (const [item, want] of cases) assert.deepEqual(k.shownAs(item), want, JSON.stringify(item));
});

test("what it is called: its title, else its file's name, never a hash or an id; and its kind in a word", () => {
  assert.equal(k.attachmentName({ kind: "file", at: "out/launch.mov", title: "Launch cut" }), "Launch cut");
  assert.equal(k.attachmentName({ kind: "file", at: "/tmp/out/launch.mov" }), "launch.mov");
  assert.equal(k.attachmentName({ kind: "file", at: HASH }), "Picture");
  assert.equal(k.attachmentName({ kind: "file", at: `pill-att://${ATT}` }), "File");
  assert.equal(k.attachmentName({ kind: "picture", at: ATT }), "Picture");
  assert.equal(k.kindWord(k.shownAs({ kind: "file", at: "a.pdf" })), "PDF");
  assert.equal(k.kindWord(k.shownAs({ kind: "file", at: "a.wav" })), "Recording");
  assert.equal(k.kindWord(k.shownAs({ kind: "file", at: "a.webm" })), "Clip");
  assert.equal(k.kindWord(k.shownAs({ kind: "file", at: "a.html" })), "Web page");
  // A word that only says again what its name does is left out.
  assert.equal(k.kindWord(k.shownAs({ kind: "file", at: "a.tiff" })), "");
  assert.equal(k.kindWord(k.shownAs({ kind: "file", at: "a.md" })), "");
  assert.equal(k.kindWord(k.shownAs({ kind: "file", at: `pill-att://${ATT}`, title: "contract.docx" })), "");
  assert.equal(k.kindWord(k.shownAs({ kind: "file", at: "/tmp/scan", media_type: "application/pdf" })), "PDF");
  assert.equal(k.iconOf(k.shownAs({ kind: "file", at: "a.wav" }), "file"), "i-mic");
  assert.equal(k.iconOf(k.shownAs({ kind: "file", at: "a.pdf" }), "file"), "i-doc");
  assert.equal(k.iconOf(k.shownAs({ kind: "link", at: "a.md" }), "link"), "i-link");
});

test("the type an asker gives is one shown here, or none: never a page, an SVG or a script", () => {
  const cases = [
    ["audio/mpeg", { media: "audio", mime: "audio/mpeg" }],
    ["AUDIO/MP4; codecs=mp4a.40.2", { media: "audio", mime: "audio/mp4" }],
    ["video/webm", { media: "video", mime: "video/webm" }],
    ["image/png", { media: "image", mime: "image/png" }],
    ["application/pdf", { media: "pdf", mime: "application/pdf" }],
    ["image/svg+xml", null],
    ["text/html", null],
    ["application/javascript", null],
    ["audio/", null],
    ["audio/mpeg\u0000", null],
    ["audio/mp eg", null],
    ["", null],
    [undefined, null],
  ];
  for (const [said, want] of cases) assert.deepEqual(links.safeMediaType(said), want, String(said));
});

// B66 Step 4: a task's or a routine's ask has no thread; a picture the hub keeps by its hash is still drawn (B65).
test("with no thread, a page, a web address and a kept picture are still shown; a file where a thread runs is not", () => {
  assert.equal(k.needsNoThread(k.shownAs({ kind: "picture", at: HASH })), true);
  assert.equal(k.needsNoThread(k.shownAs({ kind: "file", at: HASH })), true);
  assert.equal(k.needsNoThread(k.shownAs({ kind: "page", page: "pag_01M98Y1Y9GG2TKC4C0RK5FWGDM" })), true);
  assert.equal(k.needsNoThread(k.shownAs({ kind: "link", at: "https://example.com" })), true);
  assert.equal(k.needsNoThread(k.shownAs({ kind: "picture", at: ATT })), false, "an attachment is read with its thread");
  assert.equal(k.needsNoThread(k.shownAs({ kind: "file", at: "shots/hero.png" })), false);
  assert.equal(k.needsNoThread(k.shownAs({ kind: "file", at: "docs/brief.pdf" })), false);
});

test("each thing an ask brings keeps its key as the ask changes around it", () => {
  const a = [
    { kind: "file", at: "out/hero.png", note: "v1" },
    { kind: "page", page: "pag_1" },
    { kind: "file", at: "out/hero.png" },
  ];
  const keys = k.attachmentKeys(a).map((x) => x.key);
  assert.equal(new Set(keys).size, 3, "the same file twice, told apart");
  // A note changed, a thing added at the end: the others keep their keys.
  const b = [{ ...a[0], note: "v2" }, a[1], a[2], { kind: "link", at: "https://example.com" }];
  assert.deepEqual(k.attachmentKeys(b).map((x) => x.key).slice(0, 3), keys);
  assert.equal(k.attachmentKeys(b)[0].item, b[0]);
});
