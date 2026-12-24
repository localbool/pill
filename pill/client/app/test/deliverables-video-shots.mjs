// Pictures of a video delivered in a notice (`#18047`) and played in Video.js 10 (`#19703`), for looking at by eye (the
// 4-layer UI gate's layer 2 visual audit): the thread's cards (no Inbox draws a file's crop since #19752) while the video
// loads (its stream held), then loaded
// (a 16:9 film and a 1:1 clip, bright from their first frame, and a voice note: bare frames, a play mark, no controls), Notice
// Focus playing the film, the Side Panel (Expanded on a tablet, Full screen on a phone), Expanded, Compare (two
// revisions of the film) and a video whose picture this browser can't decode (an audio-only MP4), on a desktop (1440 by
// 900), a tablet (834 by 1194, a finger) and a phone (390 by 844, a finger), in Dark and in Light. Each picture's facts
// say where the video's bytes came from (`stream`: the hub's `/files/stream/` by Range; `blob`: read whole over the
// line), how it sits in its crop or stage, whether a frame is really drawn (`maxRgb` > 0), and which of Video.js's
// controls show. Not a test: a surface that does not open is still shot, and named in manifest.json.
//
//   CHROME=… node test/deliverables-video-shots.mjs <folder>
//
// Videos come from ffmpeg when there is one (WebM, VP9, a real length); otherwise they are recorded in the page from a
// canvas (a WebM that says no length, so the play mark shows without one). The audio-only MP4 needs ffmpeg.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows, uploadKept } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-video-shots");
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

/** A film by ffmpeg: `seconds` long, bright from its first frame (a card's glimpse shows that frame), as WebM (VP9). Null without ffmpeg. */
function ffmpegFilm(w, h, seconds) {
  const dir = mkdtempSync(join(tmpdir(), "pill-film-"));
  const file = join(dir, "film.webm");
  try {
    for (const src of [`gradients=s=${w}x${h}:d=${seconds}:speed=0.015:c0=0x0f2a4a:c1=0x3a6ea5:c2=0xd9a441:nb_colors=3`, `testsrc2=s=${w}x${h}:r=30:d=${seconds}`]) {
      const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", src, "-vf", "format=yuv420p", "-r", "30", "-c:v", "libvpx-vp9", "-b:v", "600k", "-deadline", "realtime", "-cpu-used", "8", file], { timeout: 120_000 });
      if (r.status === 0) return readFileSync(file);
    }
    return null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** An MP4 holding only sound (AAC): played as a video, the browser decodes no picture. Null without ffmpeg. */
function ffmpegSoundOnlyMp4(seconds) {
  const dir = mkdtempSync(join(tmpdir(), "pill-film-"));
  const file = join(dir, "sound.mp4");
  try {
    const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=220:duration=${seconds}`, "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", file], { timeout: 120_000 });
    return r.status === 0 ? readFileSync(file) : null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A film recorded in the page from a canvas (no ffmpeg): WebM bytes. */
async function pageFilm(app, w, h, ms) {
  const b64 = await app.run(`(async () => {
    const c = document.createElement("canvas"); c.width = ${w}; c.height = ${h};
    const g = c.getContext("2d");
    const rec = new MediaRecorder(c.captureStream(30), { mimeType: "video/webm" });
    const parts = []; rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    const t0 = performance.now();
    const draw = () => { const k = 0.45 + 0.55 * Math.min(1, (performance.now() - t0) / 1500); const gr = g.createLinearGradient(0, 0, ${w}, ${h}); gr.addColorStop(0, "rgb(" + 15 * k + "," + 42 * k + "," + 74 * k + ")"); gr.addColorStop(1, "rgb(" + 217 * k + "," + 164 * k + "," + 65 * k + ")"); g.fillStyle = gr; g.fillRect(0, 0, ${w}, ${h}); };
    draw(); const t = setInterval(draw, 33); rec.start(100);
    await new Promise((r) => setTimeout(r, ${ms}));
    rec.stop(); await new Promise((r) => (rec.onstop = r)); clearInterval(t);
    const buf = new Uint8Array(await new Blob(parts).arrayBuffer());
    let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  })()`);
  return Buffer.from(b64, "base64");
}

/** A short voice note: a 16-bit mono WAV of a soft tone that swells and fades. */
function voiceNote(seconds = 6, rate = 16000) {
  const n = seconds * rate;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = Math.sin(Math.PI * (t / seconds)) * (0.45 + 0.35 * Math.sin(2 * Math.PI * 1.3 * t));
    data.writeInt16LE(Math.round(12000 * env * Math.sin(2 * Math.PI * 220 * t)), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const manifest = [];
const app = await openApp({ width: 1440, height: 900, listen: true });
try {
  // ---------------------------------------------------------------------------------------------------- seed
  const wide = ffmpegFilm(1280, 720, 8) ?? (await pageFilm(app, 1280, 720, 3000));
  // The film's second revision (Compare): a shorter cut.
  const wide2 = ffmpegFilm(1280, 720, 6) ?? (await pageFilm(app, 1280, 720, 2500));
  const soundOnly = ffmpegSoundOnlyMp4(4);
  const square = ffmpegFilm(720, 720, 5) ?? (await pageFilm(app, 720, 720, 2000));
  const source = spawnSync("ffmpeg", ["-version"]).status === 0 ? "ffmpeg" : "canvas";
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Launch films ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  if (!thread) throw new Error("the thread was not made");
  const files = [
    { key: "square", name: "Teaser 1x1.webm", mime: "video/webm", bytes: square, text: "The square teaser for the socials is ready." },
    { key: "audio", name: "Voice note.wav", mime: "audio/wav", bytes: voiceNote(), text: "A voice note with the narration take." },
    { key: "wide", name: "Launch film.webm", mime: "video/webm", bytes: wide, text: "The launch film is cut." },
    ...(soundOnly ? [{ key: "soundOnly", name: "Narration take.mp4", mime: "video/mp4", bytes: soundOnly, text: "The narration take, exported as an MP4 with no picture." }] : []),
  ];
  const seeded = {};
  for (const f of files) {
    const deliverable = registerKept(app.hub, { project, thread, name: f.name, mime: f.mime, bytes: f.bytes });
    const key = `v18047-${f.key}-${Date.now().toString(36)}`;
    const posted = cmd(app.hub, "notice.post", { text: f.text, key, ...(project ? { project } : {}), thread }, thread);
    // The notice's id as the command gave it (`ntc_…`), else its row by key or words.
    const notice = J(posted).match(/"(ntc_[0-9A-HJKMNP-TV-Z]{26})"/)?.[1] ?? rows(app.hub, "notice").find((n) => n.key === key || n.text === f.text)?.id ?? null;
    if (!notice) console.log(`notice.post gave no id: ${J(posted).slice(0, 400)}`);
    const head = hubRead(app.hub, "deliverables.get", { deliverable })?.deliverable?.head_revision ?? null;
    if (notice) cmd(app.hub, "deliverable.pin", { notice, deliverables: [{ deliverable, ...(head ? { revision: head } : {}) }] });
    seeded[f.key] = { deliverable, notice, bytes: f.bytes.length };
    await sleep(50);
  }
  // A second revision of the film, so Compare has two sides (a refusal is said, and the Compare shot names it missing).
  try {
    const att = uploadKept(app.hub, "Launch film.webm", "video/webm", wide2);
    // Built on the head: named, as the hub asks of a second revision.
    const got = hubRead(app.hub, "deliverables.get", { deliverable: seeded.wide.deliverable });
    const head = got?.head?.id ?? got?.deliverable?.head_revision ?? null;
    cmd(app.hub, "deliverable.commit_revision", { deliverable: seeded.wide.deliverable, content_ref: { kind: "attachment", attachment: att }, sha256: createHash("sha256").update(wide2).digest("hex"), byte_size: wide2.length, summary: "Shorter cut", ...(head ? { expect_head: head } : {}) }, thread);
  } catch (e) {
    console.log(`the film's second revision was refused: ${String(e?.message ?? e).slice(0, 400)}`);
  }
  console.log(`seeded (${source}) ${J(seeded)}`);
  await sleep(500);

  const go = (screen) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  /** Holds every read of a file's bytes by its ticket, so a video stays loading. */
  const hold = async (on) => {
    if (on) await app.send("Fetch.enable", { patterns: [{ urlPattern: "*/files/stream/*", requestStage: "Request" }] });
    else await app.send("Fetch.disable", {}).catch(() => {});
  };
  /** How each card's video sits, where its bytes came from, and what shows on it. */
  const cardFacts = `(() => [...document.querySelectorAll(".dlc")].filter((c) => c.querySelector(".dlc-crop")).map((c) => {
    const box = (e) => e ? (({ top, bottom, left, right, height, width }) => ({ top: Math.round(top), bottom: Math.round(bottom), left: Math.round(left), right: Math.round(right), h: Math.round(height), w: Math.round(width) }))(e.getBoundingClientRect()) : null;
    const v = c.querySelector("video, audio");
    const shown = (s) => { const e = c.querySelector(s); return !!e && getComputedStyle(e).display !== "none" && e.getBoundingClientRect().height > 0; };
    const src = v?.currentSrc || v?.src || "";
    return {
      name: c.querySelector(".dlc-name")?.textContent ?? "",
      srcKind: src.startsWith("blob:") ? "blob" : src.includes("/files/stream/") ? "stream" : src ? "other" : "none",
      crop: box(c.querySelector(".dlc-crop")),
      video: box(c.querySelector("video")),
      inside: (() => { const a = box(c.querySelector("video")), b = box(c.querySelector(".dlc-crop")); return a && b ? a.top >= b.top - 1 && a.bottom <= b.bottom + 1 : null; })(),
      skeleton: shown(".dlv-skel"),
      loading: shown(".dla-media-wait"),
      badge: shown(".dla-media-badge") ? c.querySelector(".dla-media-badge").textContent.trim() || "(play)" : null,
      track: shown(".dla-track"),
      tools: shown(".dla-tools"),
      player: !!c.querySelector("video-player"),
      review: shown(".dla-review"),
      bars: c.querySelectorAll(".dla-wave-bar").length,
      readyState: v?.readyState ?? null,
      videoBg: v ? getComputedStyle(v).backgroundColor : null,
      cantPlay: c.querySelector(".dla-notice-t")?.textContent ?? null,
    };
  }).concat([{ streams: performance.getEntriesByType("resource").filter((e) => e.name.includes("/files/stream/")).map((e) => ({ path: new URL(e.name).pathname.slice(0, 32), status: e.responseStatus, type: e.initiatorType, bytes: e.transferSize })).slice(-6) }]))()`;
  /** How an interactive video sits (any placement but a card's crop): its stage, frame, review row and Video.js. */
  const playerFacts = `(() => {
    const all = [...document.querySelectorAll("section.dlv:not([data-placement=inline])")];
    const s = all.at(-1);
    if (!s) return null;
    const box = (e) => e ? (({ top, bottom, left, right, height, width }) => ({ top: Math.round(top), bottom: Math.round(bottom), left: Math.round(left), right: Math.round(right), h: Math.round(height), w: Math.round(width) }))(e.getBoundingClientRect()) : null;
    const shown = (e) => !!e && getComputedStyle(e).display !== "none" && e.getBoundingClientRect().height > 0;
    const vs = [...s.querySelectorAll("video")].filter((v) => shown(v.closest(".dla-video-stage")));
    const v = vs[0] ?? null;
    const src = v?.currentSrc || v?.src || "";
    const rgb = (() => { try { if (!v || !v.videoWidth) return 0; const c = document.createElement("canvas"); c.width = 64; c.height = 36; const g = c.getContext("2d"); g.drawImage(v, 0, 0, 64, 36); return Math.max(...g.getImageData(0, 0, 64, 36).data.filter((_, i) => i % 4 !== 3)); } catch (e) { return "unreadable: " + e.message; } })();
    const skin = v?.closest("video-skin");
    const root = skin?.shadowRoot;
    const stage = v?.closest(".dla-video-stage");
    const media = v?.closest(".dla-media");
    const review = media?.querySelector(".dla-review");
    const g = {
      placement: s.dataset.placement,
      surfaces: all.length,
      players: s.querySelectorAll("video-player").length,
      shownVideos: vs.length,
      srcKind: src.startsWith("blob:") ? "blob" : src.includes("/files/stream/") ? "stream" : src ? "other" : "none",
      stage: box(stage),
      video: box(v),
      videoSize: v ? [v.videoWidth, v.videoHeight] : null,
      readyState: v?.readyState ?? null,
      maxRgb: rgb,
      skinDrawn: !!root?.querySelector("media-container"),
      controls: root ? ["media-play-button", "media-time-slider", "media-mute-button", "media-volume-slider", "media-playback-rate-radio-group", "media-pip-button", "media-fullscreen-button"].filter((t) => root.querySelector(t)) : [],
      nativeControls: v?.controls ?? null,
      // The skin's bar is up (started, and shown), and its buttons' smallest side: 44px or more under a finger.
      controlsShown: !!root?.querySelector(".video-controls-content[data-started][data-visible]"),
      minButton: root ? Math.min(...[...root.querySelectorAll(".media-button")].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(Math.min(r.width, r.height)))) : null,
      coarse: matchMedia("(pointer: coarse)").matches,
      remote: v ? { disabled: v.disableRemotePlayback, airplay: v.getAttribute("x-webkit-airplay") } : null,
      review: box(review),
      reviewWords: review ? [...review.querySelectorAll("button")].map((b) => b.textContent.replace(/\s+/g, " ").trim()) : [],
      legacy: { track: shown(media?.querySelector(".dla-track")), tools: shown(media?.querySelector(".dla-tools")) },
      loading: shown(media?.querySelector(".dla-media-wait")),
      audioOnly: shown(media?.querySelector(".dla-video-audio")) ? media.querySelector(".dla-video-audio").textContent.trim() : null,
      overflowX: document.scrollingElement.scrollWidth > innerWidth + 1,
    };
    // The bar's name and revision pill (#20466 m2): a short "Rev 2" is never cut, and a long "Viewing rev 1, latest is
    // 2" ellipsizes clear of the right-hand controls.
    const bar = s.querySelector(".dlv-bar");
    const rev = bar?.querySelector(".dlv-rev");
    const name = bar?.querySelector(".dlv-title");
    const right = bar?.querySelector("[data-slot=right]");
    g.bar = bar ? {
      title: name?.textContent ?? null,
      titleCut: name ? name.scrollWidth > name.clientWidth + 1 : null,
      rev: rev?.textContent ?? null,
      revCut: rev ? rev.scrollWidth > rev.clientWidth + 1 : null,
      revBox: box(rev),
      clearOfRight: rev && right && shown(right) ? box(rev).right <= box(right).left + 1 : null,
    } : null;
    const foot = box(document.querySelector(".akn-foot"));
    g.foot = foot;
    g.reviewClearOfFoot = g.review && foot ? g.review.bottom <= foot.top + 1 : null;
    g.ok = !!(g.video && g.stage) && g.video.h >= 150 && g.video.top >= g.stage.top - 1 && g.video.bottom <= g.stage.bottom + 1 && (!g.review || g.stage.bottom <= g.review.top + 1) && !g.legacy.track && !g.legacy.tools && !g.overflowX && (g.audioOnly ? true : typeof g.maxRgb === "number" && g.maxRgb > 0) && (g.skinDrawn || g.nativeControls === true);
    return g;
  })()`;
  /**
   * The film shown on a frame well into it, with the player's controls up: played a moment muted (a
   * started player keeps its controls while paused), paused, and sought into its third second. Every shown video in
   * the surface (Compare's two).
   */
  const showFrames = async () => {
    await app.run(`(async () => {
      const vs = [...document.querySelectorAll("section.dlv:not([data-placement=inline]) video")];
      for (const v of vs) {
        v.muted = true;
        await v.play().catch(() => {});
        await new Promise((r) => setTimeout(r, 300));
        v.pause();
        const d = Number.isFinite(v.duration) ? v.duration : 3;
        v.currentTime = Math.min(3, d * 0.6);
        await new Promise((r) => { const t = setTimeout(r, 3000); v.addEventListener("seeked", () => (clearTimeout(t), r()), { once: true }); });
      }
      return vs.length;
    })()`).catch(() => 0);
    await sleep(500);
  };
  /** Waits for an interactive video: its data, and Video.js's skin drawn (or the browser's own controls). */
  const playerReady = (ms = 20_000) => wait(`(() => { const v = document.querySelector("section.dlv:not([data-placement=inline]) .dla-video-stage video"); return !!v && v.readyState >= 2 && (!!v.closest("video-skin")?.shadowRoot || v.controls); })()`, ms);
  /** Scrolls a phone's pin up until its review row (or its stage) ends above the sticky footer. */
  const clearFoot = async () => {
    await app.run(`(() => {
      const pin = document.querySelector(".akpin");
      const foot = document.querySelector(".akn-foot");
      const last = pin?.querySelector(".dla-review") ?? pin?.querySelector(".dla-video-stage") ?? pin;
      if (!pin || !foot || !last) return false;
      let scroller = pin.parentElement;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      const by = last.getBoundingClientRect().bottom - foot.getBoundingClientRect().top + 12;
      if (by > 0) (scroller ?? document.scrollingElement).scrollBy(0, by);
      return true;
    })()`).catch(() => {});
  };

  const SURFACES = [
    {
      // The cards while the videos' bytes are held: their loading surface, never a blank crop. No Inbox draws a file's
      // crop (a notice's file is one line in its row, on every device: owner, 16 Dec 2026, #19752), so the thread's
      // cards are shot, on every device.
      name: "inbox-loading",
      async open() {
        await hold(true);
        await reload();
        await go({ kind: "thread", id: thread });
        if (!(await wait(`document.querySelectorAll(".dlc .dla-media").length >= 3`))) return "no media cards in the thread";
        await app.run(`(() => { const c = [...document.querySelectorAll(".dlc")].find((x) => /Launch film/.test(x.textContent)); c?.scrollIntoView({ block: "center" }); return true; })()`).catch(() => {});
        if (!(await wait(`!!document.querySelector(".dlc .dla-media-wait, .dlc .dlv-skel")`, 15_000))) return "no loading state shown";
        await sleep(400);
        return null;
      },
      facts: cardFacts,
      async after() {
        await hold(false);
      },
    },
    {
      // The thread's cards loaded: bare frames, a play mark and the length, no player, no tools.
      name: "inbox-loaded",
      async open(device) {
        await reload();
        await go({ kind: "thread", id: thread });
        if (!(await wait(`document.querySelectorAll(".dlc .dla-media").length >= 3`))) return "no media cards in the thread";
        await wait(`[...document.querySelectorAll(".dlc video")].length >= 1 && [...document.querySelectorAll(".dlc video")].every((v) => v.readyState >= 2)`, 20_000);
        // The 1:1 teaser's card in view (a phone shows about one card), so its containment in the crop is seen too.
        const block = device.name === "phone" ? "center" : "start";
        const found = await app.run(`(() => { const c = [...document.querySelectorAll(".dlc")].find((x) => /Teaser 1x1/.test(x.textContent)); if (!c) return false; c.scrollIntoView({ block: ${J(block)} }); return true; })()`);
        if (!found) return "no card for the square teaser";
        await sleep(800);
        return null;
      },
      facts: cardFacts,
    },
    {
      name: "inbox-loaded-wide",
      async open() {
        // The film's card in view.
        const found = await app.run(`(() => { const c = [...document.querySelectorAll(".dlc")].find((x) => /Launch film/.test(x.textContent)); if (!c) return false; c.scrollIntoView({ block: "center" }); return true; })()`);
        if (!found) return "no card for the launch film";
        await sleep(500);
        return null;
      },
      facts: cardFacts,
    },
    {
      // A Notice Focus pin while its video's bytes are held: the loading surface, and no black at its corners (M-3).
      name: "notice-focus-loading",
      async open(device) {
        if (!seeded.wide.notice) return "no notice was posted";
        await hold(true);
        await reload();
        await go({ kind: "needs", notice: seeded.wide.notice });
        if (!(await wait(`!!document.querySelector("section.dlv:not([data-placement=inline]) .dla-media-wait")`, 15_000))) return "no loading state shown";
        await app.run(`document.querySelector("section.dlv:not([data-placement=inline])")?.scrollIntoView({ block: "nearest" })`).catch(() => {});
        // Scrolled as the loaded shot is (its stage clear of the phone's sticky footer), so the two compare side by side.
        if (device.name === "phone") await clearFoot();
        await sleep(400);
        return null;
      },
      facts: playerFacts,
      async after() {
        await hold(false);
        await reload();
      },
    },
    {
      name: "notice-focus",
      async open(device) {
        if (!seeded.wide.notice) return "no notice was posted";
        await go({ kind: "needs", notice: seeded.wide.notice });
        if (!(await wait(`!!document.querySelector("section.dlv:not([data-placement=inline]) video")`))) return "Notice Focus shows no video";
        await playerReady();
        await app.run(`document.querySelector("section.dlv:not([data-placement=inline])")?.scrollIntoView({ block: "nearest" })`).catch(() => {});
        await showFrames();
        // A phone's sticky footer (the notice's actions) sits over the bottom of the page: the pin is scrolled up until its
        // review row ends above it, so the player and the row are seen whole.
        if (device.name === "phone") await clearFoot();
        await sleep(500);
        return null;
      },
      facts: playerFacts,
    },
    {
      // The film's card in its thread, opened beside it: the Side Panel on a desktop; Expanded under 900px of thread
      // (the tablet); Full screen on a phone (`mobile`).
      name: "side-panel",
      async open() {
        await go({ kind: "thread", id: thread });
        const card = `.dlc[data-deliverable="${seeded.wide.deliverable}"]`;
        if (!(await wait(`!!document.querySelector(${J(card)})`))) return "no card for the film in its thread";
        await sleep(1000);
        await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c).click(); return true; })()`);
        if (!(await wait(`!!document.querySelector("section.dlv:not([data-placement=inline]) .dla-video-stage")`))) return "the film did not open from its card";
        await playerReady();
        await showFrames();
        return null;
      },
      facts: playerFacts,
    },
    {
      name: "expanded",
      async open() {
        await go({ kind: "deliverable", id: seeded.wide.deliverable });
        if (!(await wait(`!!document.querySelector("section.dlv:not([data-placement=inline]) .dla-video-stage")`))) return "Expanded shows no film";
        await playerReady();
        await showFrames();
        return null;
      },
      facts: playerFacts,
    },
    {
      // Two revisions side by side (a desktop), or one at a time under its segmented control (narrow): two players, each
      // its own.
      name: "compare",
      async open() {
        await go({ kind: "deliverable", id: seeded.wide.deliverable, view: "compare" });
        if (!(await wait(`!!document.querySelector("section.dlv[data-placement=compare]")`))) return "no Compare";
        if (!(await wait(`document.querySelectorAll("section.dlv[data-placement=compare] video").length >= 2`, 15_000))) return "Compare drew one video only";
        await playerReady();
        await showFrames();
        return null;
      },
      facts: `(() => ({ ...${playerFacts}, sides: [...document.querySelectorAll("section.dlv[data-placement=compare] .dlv-side")].map((d) => ({ side: d.dataset.side, shown: getComputedStyle(d).display !== "none", w: Math.round(d.getBoundingClientRect().width), players: d.querySelectorAll("video-player").length, ready: d.querySelector("video")?.readyState ?? null })) }))()`,
    },
    {
      // A video whose picture can't be decoded here (an MP4 holding only sound): its notice over the player, and the
      // player's whole bar under it.
      name: "audio-only",
      async open() {
        if (!seeded.soundOnly) return "no ffmpeg: no audio-only MP4 was made";
        await go({ kind: "deliverable", id: seeded.soundOnly.deliverable });
        if (!(await wait(`!!document.querySelector("section.dlv:not([data-placement=inline]) .dla-video-audio")`, 20_000))) return "no audio-only notice shown";
        // Played a moment and paused, as the film is: the skin's whole bar (time, scrub, mute, speed) is up over no picture.
        await playerReady();
        await showFrames();
        if (!(await wait(`!!document.querySelector("section.dlv:not([data-placement=inline]) video-skin")?.shadowRoot?.querySelector(".video-controls-content[data-started][data-visible]")`, 5000))) return "the player's bar did not show";
        return null;
      },
      facts: playerFacts,
    },
  ];

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      for (const s of SURFACES) {
        const file = `${s.name}-${device.name}-${mode.name}.jpg`;
        let missing = null;
        try {
          missing = await s.open(device);
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        const facts = await app.run(s.facts).catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        const said = app.said.splice(0).filter((x) => x.level === "error").slice(-6).map((x) => x.text.slice(0, 300));
        const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 82 });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts, said });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}`);
        await s.after?.();
        await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
      }
    }
  }
  manifest.unshift({ seeded, source });
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length - 1} pictures in ${out}; ${missed.length} with something missing`);
process.exit(0);
