// What the checks and the pictures of a file's navigation stand on (wiki ux/deliverable-navigation): the File Format
// Showcase's thread, an ask and a notice that pin several of its files, an ask with a gallery and attachments, a folder on
// the Studio machine, a thread whose second file is on a machine that is away, two signed files, and a pinned View. All of
// it made up. `openWorld` opens the running app (a demo hub, a real Chrome) on it.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows, uploadKept } from "./deliverables-seed.mjs";
import { seedShowcase, showcaseFiles } from "../demo/deliverables-showcase.mjs";

const J = JSON.stringify;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
/** The file over its screen or beside it, never a thread's card. */
export const DLV = "section.dlv:not([data-placement=inline])";
export const BAR = `${DLV}>.dlv-bar`;

/** The folder's files, by size: enough of them for a filter, which "plan" narrows to three and the folder. */
export const FOLDER = { "plan-large.txt": 900, "plan-small.txt": 30, "plan-middle.txt": 300, ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`take-${String(i + 1).padStart(2, "0")}.txt`, 400 + i])) };
/** Those the filter leaves, largest first. */
export const LARGEST = ["plan-large.txt", "plan-middle.txt", "plan-small.txt"];

export function seedNavigation(hub, w) {
  const at = w.project ? { project: w.project } : {};
  const thread = (title) => {
    cmd(hub, "thread.create", { ...(w.project ? at : { project: null }), title, harness: "claude-code" });
    return rows(hub, "thread").find((t) => t.title === title).id;
  };
  const pins = (keys) => keys.map((k) => ({ deliverable: w.files[k].deliverable, revision: w.files[k].head }));
  const raise = (title, extra, by = w.thread) => {
    cmd(hub, "ask.raise", { thread: w.thread, title, blocking: false, parts: [{ id: "ok", kind: "approve", action: "Approve the launch pack", does: "Sends it to the board.", where: "The board pack", undo: "Ask for changes before Friday." }], ...extra }, by);
    return rows(hub, "ask").find((a) => a.title === title).id;
  };
  const ask = raise("Sign off the launch pack", { context: "Four files go to the board on Friday." });
  cmd(hub, "deliverable.pin", { ask, deliverables: pins(["md", "xlsx", "pdf", "docx"]) });
  raise("Pick the closing slide", { context: "The launch film ends on one of two slides. The first is the safer choice; the second needs a new licence." });
  cmd(hub, "notice.post", { text: "The launch pack is ready.", key: "nav-pack", ...at, thread: w.thread }, w.thread);
  const notice = rows(hub, "notice").find((n) => n.text === "The launch pack is ready.").id;
  cmd(hub, "deliverable.pin", { notice, deliverables: pins(["docx", "md", "xlsx"]) });

  const art = w.art.toString("base64");
  const kept = cmd(hub, "picture.upload", { data: art });
  const src = kept?.result?.output?.at ?? kept?.output?.at;
  const brief = uploadKept(hub, "Shot brief.md", "text/markdown", Buffer.from("# Shot brief\n\nThree takes, one light.\n"));
  const list = uploadKept(hub, "Shot list.md", "text/markdown", Buffer.from("# Shot list\n\nHarbour, market, roof.\n"));
  const gallery = raise("Pick a take", {
    context: "The launch film needs one opening shot out of three. The first take has the best light; the others are steadier.",
    blocks: [{ kind: "gallery", title: "Takes", items: ["First take", "Second take", "Third take"].map((title) => ({ src, title })) }],
    attachments: [
      { kind: "file", at: `pill-att://${brief}`, title: "Shot brief.md", media_type: "text/markdown" },
      { kind: "link", at: "https://example.com/reference", title: "Reference" },
      { kind: "file", at: `pill-att://${list}`, title: "Shot list.md", media_type: "text/markdown" },
    ],
  }, null); // The member's own files: the thread was never sent them, so it may not show them.

  const dir = join(dirname(hub), "files", "Film", "Plans");
  mkdirSync(join(dir, "plan-folder"), { recursive: true });
  for (const [name, bytes] of Object.entries(FOLDER)) writeFileSync(join(dir, name), `${name}\n${"Scene, place and who is on it.\n".repeat(40)}`.slice(0, bytes));
  const nodes = rows(hub, "node");
  const node = (nodes.find((n) => /studio/i.test(String(n.name ?? ""))) ?? nodes[0]).id;

  const awayThread = thread("Files on two machines");
  const near = registerKept(hub, { project: w.project, thread: awayThread, name: "Near.md", mime: "text/markdown", bytes: Buffer.from("# Near\n") });
  cmd(hub, "deliverable.register", { ...at, thread: awayThread, name: "Far away brief.docx", media_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", source: { kind: "node", node: nodes.find((n) => /home server/i.test(String(n.name ?? ""))).id, path: "/home/user/Far away brief.docx" } });
  const far = rows(hub, "deliverable").find((d) => d.name === "Far away brief.docx").id;

  const signedThread = thread("Contracts to sign");
  const pdf = w.pdf;
  const signed = ["Northfield order form.pdf", "Mutual NDA.pdf"].map((name) => registerKept(hub, { project: w.project, thread: signedThread, name, mime: "application/pdf", bytes: pdf }));

  cmd(hub, "sidebar_page.upsert", { deliverable: w.files.md.deliverable, ...at });
  return { ask, notice, gallery, dir, node, near, far, awayThread, signed, signedThread };
}

/** The hub's DocuSign ledger for the two signed files: one waits for its second signer, one is signed. */
function ledger(hub, n) {
  const now = Date.now();
  const entry = (id, deliverable, status, second) => ({
    envelope_id: id, integration: "docusign", profile_id: null, thread: n.signedThread, ask: n.ask, outward_action_id: null, deliverables: [deliverable], status,
    signers: [["Dana Ruiz", "dana@northfield.example", "Client", "completed"], ["Lee Park", "lee@northfield.example", "Counter-signer", second]].map(([name, email, role, st], i) => ({ name, email, role, order: i + 1, status: st })),
    created_at: now - 7_200_000, updated_at: now - 3_600_000, next_poll_at: now + 86_400_000, attempts: 0, terminal_at: status === "signed" ? now - 3_600_000 : null, last_refresh_at: null,
  });
  writeFileSync(join(hub, "docusign-envelopes.json"), J({ version: 1, envelopes: [entry("8f2c1d9a-4b6e-4c1a-9d3e-2b7f0c5a1e01", n.signed[0], "sent", "sent"), entry("1a7e3b5c-9d2f-4e8a-b6c4-0f1d2e3a4b02", n.signed[1], "signed", "completed")] }, null, 2));
}

/** The app on that world, and hands to use it with. `finger`: a finger's Chrome. `signed`: the hub restarted with the envelopes. */
export async function openWorld({ width = 1440, height = 900, finger = false, signed = false, signal } = {}) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "redpill,deliverable_signature_status" });
  let app;
  try {
    app = await openApp({ width, height, hover: !finger, chrome: finger ? FINGER : [], restartable: signed, listen: true, signal });
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
  try {
    const files = await showcaseFiles();
    const w = await seedShowcase(app.hub);
    w.art = files.find((f) => f.key === "png").revisions[0].bytes;
    w.pdf = files.find((f) => f.key === "pdf").revisions[0].bytes;
    const n = seedNavigation(app.hub, w);
    if (signed) {
      ledger(app.hub, n);
      await app.restartHub();
      await sleep(1_500);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col, .main')", 60_000);
    }
    await sleep(600);
    const go = (screen, project = w.project) => app.run(`(__pill.go({ project: ${J(project)}, screen: ${J(screen)} }), true)`);
    // (A pinned file whose tab is not shown keeps its box and is only hidden: never the one meant.)
    const el = (sel) => `[...document.querySelectorAll(${J(sel)})].find((e) => e.checkVisibility({ visibilityProperty: true }))`;
    const mouse = async (x, y) => {
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
    };
    /** Pressed where it stands, as a pointer does: what is over it takes the press. */
    const press = async (sel) => {
      const p = await app.run(`(() => { const e = ${el(sel)}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      if (!p) throw new Error(`nothing to press: ${sel}`);
      await mouse(p.x, p.y);
    };
    const KEYS = { ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27 };
    const key = async (k) => {
      await app.send("Input.dispatchKeyEvent", { type: k === "Enter" ? "keyDown" : "rawKeyDown", key: k, code: k, windowsVirtualKeyCode: KEYS[k], ...(k === "Enter" ? { text: "\r" } : {}) });
      await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: KEYS[k] });
    };
    const size = async (width_, height_, mobile = false) => {
      await app.send("Emulation.setDeviceMetricsOverride", { width: width_, height: height_, deviceScaleFactor: 0, mobile });
      await sleep(350);
    };
    /** The file shown over or beside its screen is `name`, drawn, at `placement`. */
    const shows = (name, placement) => app.until(`(() => { const s = ${el(DLV)}; return !!s && s.getAttribute("aria-label") === ${J(name)}${placement ? ` && s.dataset.placement === ${J(placement)}` : ""} && !s.querySelector(".dlv-canvas .dlv-skel"); })()`, 45_000);
    return { app, w, n, go, el, press, key, size, shows, revise: (deliverable, name, mime, bytes, { propose = false } = {}) => {
      const head = hubRead(app.hub, "deliverables.get", { deliverable }).deliverable.head_revision;
      cmd(app.hub, "deliverable.commit_revision", { deliverable, ...(propose ? { state: "proposed" } : {}), content_ref: { kind: "attachment", attachment: uploadKept(app.hub, name, mime, bytes) }, sha256: createHash("sha256").update(bytes).digest("hex"), byte_size: bytes.length, summary: propose ? "Another way to put it" : "Second cut", expect_head: head }, w.thread);
    } };
  } catch (e) {
    await app.close();
    throw e;
  }
}

/**
 * The bar as it is drawn: each control's target, whether a press at its middle reaches it, what lies over what, how wide the
 * name is, how far the first glyph stands from the edge, and any trail.
 */
export const MEASURE = `(() => {
  const bar = [...document.querySelectorAll(${J(`${BAR}, .dlv-state-shell>.dlv-bar`)})].find((e) => e.checkVisibility({ visibilityProperty: true }) && !e.closest("[inert]"));
  if (!bar) return null;
  const R = (v) => Math.round(v * 10) / 10, rtl = getComputedStyle(bar).direction === "rtl", b = bar.getBoundingClientRect();
  const drawn = (e) => { const r = e.getBoundingClientRect(); return e.getClientRects().length > 0 && r.width > 2 && r.height > 2; };
  const said = (e) => e.dataset.step ? "step" + e.dataset.step : e.classList.contains("dlv-close") ? "close" : e.classList.contains("dlv-rev-btn") ? "revision" : e.getAttribute("aria-label") ?? e.className;
  const press = [...bar.querySelectorAll("button")].filter((e) => drawn(e) && !e.closest(".pop, .dlv-bar-slot[data-slot=center]"));
  const all = press.map((e) => { const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { is: said(e), l: R(r.left), r: R(r.right), t: R(r.top), b: R(r.bottom), w: R(r.width), h: R(r.height), hit: e.disabled || (!!hit && (e === hit || e.contains(hit))) }; });
  const title = bar.querySelector(".dlv-title"), t = title.getBoundingClientRect(), at = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2);
  const boxes = [...all.filter((x) => x.is !== "revision"), ...(drawn(title) ? [{ is: "name", l: t.left, r: t.right, t: t.top, b: t.bottom }] : [])];
  const over = boxes.flatMap((x, i) => boxes.slice(i + 1).filter((y) => x.l < y.r - 0.5 && y.l < x.r - 0.5 && x.t < y.b - 0.5 && y.t < x.b - 0.5).map((y) => x.is + " over " + y.is));
  const glyph = bar.querySelector(".dlv-lead .ic")?.getBoundingClientRect();
  const lead = bar.querySelector(".dlv-lead")?.getBoundingClientRect();
  return {
    rtl, trail: bar.querySelectorAll("nav.u-cr").length, buttons: all, over, name: R(drawn(title) ? t.width : 0), revOverName: !!at?.closest?.(".dlv-rev-btn"),
    room: R((() => { const s = bar.querySelector(".dlv-bar-slot[data-slot=left]").getBoundingClientRect(); return lead ? (rtl ? lead.left - s.left : s.right - lead.right) : s.width; })()),
    lead: lead ? R(rtl ? b.right - lead.right : lead.left - b.left) : null, glyph: glyph ? R(rtl ? b.right - glyph.right : glyph.left - b.left) : null,
    height: R(b.height), wide: R(b.width), past: R(Math.max(0, bar.scrollWidth - bar.clientWidth)), page: document.documentElement.scrollWidth - innerWidth,
    count: [...bar.querySelectorAll(".dlv-sibs-n, .dlv-at")].filter(drawn).map((e) => e.textContent), two: [...bar.querySelectorAll(".dlv-rev, .dlv-at")].filter(drawn).some((e) => e.getBoundingClientRect().top >= t.bottom - 1),
  };
})()`;

/**
 * The bar's parts where they are drawn, for what must stay where it was from one file to the next: each one's edges from the
 * bar's own start and top (null: not drawn), what the revision's chip says on screen, and what it is called.
 */
export const PLACES = `(() => {
  const bar = [...document.querySelectorAll(${J(BAR)})].find((e) => e.checkVisibility({ visibilityProperty: true }) && !e.closest("[inert]"));
  if (!bar) return null;
  const b = bar.getBoundingClientRect(), R = (v) => Math.round(v * 10) / 10;
  const at = (e) => { const r = e?.getClientRects().length ? e.getBoundingClientRect() : null; return r && r.width > 2 ? { l: R(r.left - b.left), r: R(r.right - b.left), t: R(r.top - b.top) } : null; };
  const rev = bar.querySelector(".dlv-rev"), word = rev && ([...rev.querySelectorAll(":scope>span")].find((e) => e.getClientRects().length) ?? rev);
  // How far the chip's words are painted, not how wide their box is: words let past it are drawn past it.
  const painted = (e) => { if (!e?.getClientRects().length) return null; const g = document.createRange(); g.selectNodeContents(e); const t = g.getBoundingClientRect(), k = e.getBoundingClientRect(), held = getComputedStyle(e).overflowX !== "visible"; return { l: R((held ? Math.max(t.left, k.left) : t.left) - b.left), r: R((held ? Math.min(t.right, k.right) : t.right) - b.left) }; };
  return {
    back: at(bar.querySelector('[data-step="-1"]')), close: at(bar.querySelector(".dlv-close")), name: at(bar.querySelector(".dlv-title")), more: at(bar.querySelector("[data-does=more]")),
    count: at(bar.querySelector(".dlv-at")), rev: at(rev), word: at(word), words: painted(word), chevron: at(rev?.querySelector(":scope>.ic")), cut: !!word && word.scrollWidth > word.clientWidth + 1, chip: word?.textContent.trim() ?? null, called: rev?.getAttribute("aria-label") ?? null,
    save: at(bar.querySelector(".dlv-save")), actions: Math.min(...[...bar.querySelectorAll(".dlv-bar-slot[data-slot=right] button")].map(at).filter(Boolean).map((x) => x.l)), wide: R(b.width), height: R(b.height),
  };
})()`;
