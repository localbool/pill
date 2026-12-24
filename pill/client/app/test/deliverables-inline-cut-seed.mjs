// A thread's cards whose crops are cut at their foot or not (DL-2C polish, waves/active #21329), for the browser run and
// the pictures that look at them (deliverables-inline-cut-browser.test.mjs, deliverables-inline-cut-shots.mjs): a Markdown
// file whose words run on past a card's crop, one of four lines whose last line fits the crop while its body's bottom
// padding runs on past it (waves/active #33754 P2-1: not cut), one short enough to fit it whole, a voice note and a film
// (each with its play mark at the crop's foot). Registered as the thread, which has no turn, so the five cards stand
// together at its end.

import { cmd, registerKept, rows } from "./deliverables-seed.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A long Markdown file: a heading and paragraphs that wrap over many lines at any card's width. */
export const LONG_MD = Buffer.from(
  [
    "# Launch FAQ",
    "",
    "The launch ships on Friday at ten in the morning, after the last check of the store pages and the help centre articles that go with them.",
    "",
    "Support has the answers for the three new screens and the one fix, and the on-call rota covers the whole weekend in two shifts.",
    "",
    "Press gets the embargoed notes on Thursday evening, with the screenshots and the short film attached.",
    "",
  ].join("\n"),
  "utf8",
);

/**
 * A Markdown file of four short lines (hard breaks, one paragraph; each line short enough never to wrap on a phone):
 * at 24px a line under the body's 20px padding, its last line ends at 116px of a phone's 132px crop, while the body's
 * bottom padding runs on to 136px. Its reader runs on past the crop by padding alone: never cut, never faded.
 */
export const FIT_MD = Buffer.from(["Launch on Friday.  ", "Store pages checked.  ", "Support is briefed.  ", "Press notes Thursday."].join("\n") + "\n", "utf8");

/** A Markdown file of one short line: it fits every card's crop. */
export const SHORT_MD = Buffer.from("Ships Friday.\n", "utf8");

/** A short voice note: a 16-bit mono WAV of a soft tone that swells and fades. */
export function voiceNote(seconds = 6, rate = 16000) {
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

/** A film recorded in the page from a canvas: WebM bytes, bright from its first frame. */
export async function pageFilm(app, w = 640, h = 360, ms = 2000) {
  const b64 = await app.run(`(async () => {
    const c = document.createElement("canvas"); c.width = ${w}; c.height = ${h};
    const g = c.getContext("2d");
    const rec = new MediaRecorder(c.captureStream(30), { mimeType: "video/webm" });
    const parts = []; rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    const draw = () => { const gr = g.createLinearGradient(0, 0, ${w}, ${h}); gr.addColorStop(0, "rgb(15,42,74)"); gr.addColorStop(1, "rgb(217,164,65)"); g.fillStyle = gr; g.fillRect(0, 0, ${w}, ${h}); };
    draw(); const t = setInterval(draw, 33); rec.start(100);
    await new Promise((r) => setTimeout(r, ${ms}));
    rec.stop(); await new Promise((r) => (rec.onstop = r)); clearInterval(t);
    const buf = new Uint8Array(await new Blob(parts).arrayBuffer());
    let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  })()`);
  return Buffer.from(b64, "base64");
}

/** The thread and its five files: `{ thread, long, fit, short, audio, video }` (deliverable ids). */
export async function seedCut(app, project) {
  const title = `Launch cards ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  let thread = null;
  for (let i = 0; i < 60 && !thread; i++) {
    thread = rows(app.hub, "thread").find((t) => t.title === title)?.id ?? null;
    if (!thread) await sleep(250);
  }
  if (!thread) throw new Error("the thread was not made");
  const film = await pageFilm(app);
  const files = [
    ["long", "Launch FAQ.md", "text/markdown", LONG_MD],
    ["fit", "Fit note.md", "text/markdown", FIT_MD],
    ["short", "Short note.md", "text/markdown", SHORT_MD],
    ["audio", "Voice note.wav", "audio/wav", voiceNote()],
    ["video", "Launch film.webm", "video/webm", film],
  ];
  const out = { thread };
  for (const [key, name, mime, bytes] of files) {
    out[key] = registerKept(app.hub, { project, thread, name, mime, bytes });
    await sleep(50);
  }
  return out;
}

/**
 * A script that brings a card to the middle of the screen, so its crop opens its file (a crop opens near the screen).
 * A thread held at its end takes a scroll the page makes back to its end (Thread.tsx `stuck`), and a card five up from
 * the end is then never near the screen: a wheel up on the thread's own scroller (the nearest box above the card that
 * scrolls), as the reader's own, lets go of the end first.
 */
export const showCard = (selector) => `(() => {
  const c = document.querySelector(${JSON.stringify(selector)});
  if (!c) return false;
  let m = c.parentElement;
  while (m && !(/(auto|scroll)/.test(getComputedStyle(m).overflowY) && m.scrollHeight > m.clientHeight)) m = m.parentElement;
  m?.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true }));
  c.scrollIntoView({ block: "center" });
  return true;
})()`;

/**
 * Each card's crop as it is drawn: whether its canvas is marked cut, the mask it draws, whether its words run on past
 * the crop (`runsOn`, by its scroll: trailing padding counted) and by how much (`over`, px), where its last line of
 * words ends (`ink`, the reader's last block's foot less its padding), its canvas's box, and its play mark's box and
 * whether the mark is inside the crop and drawn whole (no mask on it or above it).
 */
export const CUT_FACTS = `(() => [...document.querySelectorAll('.th .dlc')].filter((c) => c.querySelector('.dlc-crop')).map((c) => {
  const crop = c.querySelector('.dlc-crop');
  const canvas = crop.querySelector('.dlv-canvas[data-side=main]');
  const md = crop.querySelector('.dla-md');
  const badge = crop.querySelector('.dla-media-badge');
  const masked = (el) => { for (let e = el; e && e !== crop; e = e.parentElement) { const m = getComputedStyle(e).maskImage || getComputedStyle(e).webkitMaskImage; if (m && m !== 'none') return true; } return false; };
  const cr = crop.getBoundingClientRect();
  const vr = canvas?.getBoundingClientRect();
  const br = badge?.getBoundingClientRect();
  const over = Math.max(md ? md.scrollHeight - md.scrollTop - md.clientHeight : 0, canvas ? canvas.scrollHeight - canvas.scrollTop - canvas.clientHeight : 0);
  let last = md?.querySelector('.dla-md-body');
  while (last && last.lastElementChild && getComputedStyle(last.lastElementChild).display !== 'inline') last = last.lastElementChild;
  const ink = last && last !== md ? last.getBoundingClientRect().bottom - parseFloat(getComputedStyle(last).paddingBottom || '0') - cr.top : null;
  return {
    deliverable: c.dataset.deliverable,
    name: c.querySelector('.dlc-name')?.textContent ?? null,
    drawn: !!canvas && !crop.querySelector('.dlv-state'),
    cut: canvas ? canvas.hasAttribute('data-cut') : null,
    mask: canvas ? (getComputedStyle(canvas).maskImage || getComputedStyle(canvas).webkitMaskImage || 'none') : null,
    runsOn: md ? md.scrollHeight - md.scrollTop - md.clientHeight > 1 || (canvas && canvas.scrollHeight - canvas.clientHeight > 1) : null,
    over: Math.round(over),
    ink: ink === null ? null : Math.round(ink),
    crop: { top: Math.round(cr.top), bottom: Math.round(cr.bottom), h: Math.round(cr.height) },
    canvas: vr ? { bottom: Math.round(vr.bottom), h: Math.round(vr.height) } : null,
    badge: br ? { bottom: Math.round(br.bottom), inside: br.bottom <= cr.bottom + 1 && br.top >= cr.top - 1, masked: masked(badge) } : null,
  };
}))()`;
