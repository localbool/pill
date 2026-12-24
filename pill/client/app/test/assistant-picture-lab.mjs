// What the assistant's picture tests and pictures share: a picture file made here (a real PNG, wider than tall, its
// corners transparent, so a square crop on white is seen), the hub's own program for rows and commands, and how a
// picture is chosen in the app (`DOM.setFileInputFiles` on the surface's own hidden chooser).

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

export const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
export const J = JSON.stringify;
export const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));

/** The record's rows of a kind, read by the hub's own program. */
export const hubRows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
/** The workspace's row, as the hub keeps it. */
export const workspaceOf = (hub) => hubRows(hub, "workspace")[0] ?? {};

/** A PNG of `w` by `h`, each pixel `[r, g, b, a]` from `at(x, y)`. */
export function png(w, h, at) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = at(x, y);
      const o = y * (w * 4 + 1) + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = a;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const mix = (a, b, t) => Math.round(a + (b - a) * t);
/**
 * A portrait-ish mark, 900x600: a disc in a cool teal-to-indigo light, a softer disc of light in it, the rest
 * transparent. Only its middle 600x600 survives a square crop; its transparent corners turn white.
 */
export function portrait(w = 900, h = 600, hue = 0) {
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.min(w, h) * 0.46;
  const from = hue ? [92, 70, 140] : [31, 111, 120];
  const to = hue ? [40, 120, 150] : [59, 74, 154];
  return png(w, h, (x, y) => {
    const d = Math.hypot(x - cx, y - cy);
    if (d > R) return [0, 0, 0, 0];
    const t = Math.min(1, Math.max(0, (x - cx + y - cy) / (2 * R) + 0.5));
    const lit = Math.max(0, 1 - Math.hypot(x - (cx - R * 0.28), y - (cy - R * 0.3)) / (R * 0.55));
    const edge = Math.min(1, (R - d) / 2);
    return [mix(mix(from[0], to[0], t), 245, lit * 0.55), mix(mix(from[1], to[1], t), 240, lit * 0.55), mix(mix(from[2], to[2], t), 230, lit * 0.55), Math.round(255 * edge)];
  });
}

/** A photo with no transparency, 900x600: the teal-to-indigo light across the whole frame, a softer light in it. */
export function photo(w = 900, h = 600) {
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.min(w, h) / 2;
  return png(w, h, (x, y) => {
    const t = Math.min(1, Math.max(0, (x - cx + y - cy) / (2 * R) + 0.5));
    const lit = Math.max(0, 1 - Math.hypot(x - (cx - R * 0.25), y - (cy - R * 0.28)) / (R * 0.75));
    return [mix(mix(31, 59, t), 236, lit * 0.6), mix(mix(111, 74, t), 232, lit * 0.6), mix(mix(120, 154, t), 222, lit * 0.6), 255];
  });
}

/** Written to a folder of its own: `{ wide, photo, second, notPicture }`, paths a file chooser can be given. */
export function pictureFiles() {
  const dir = mkdtempSync(join(tmpdir(), "assistant-picture-"));
  const wide = join(dir, "portrait.png");
  const second = join(dir, "second.png");
  const notPicture = join(dir, "notes.png");
  const full = join(dir, "photo.png");
  writeFileSync(full, photo());
  writeFileSync(wide, portrait());
  writeFileSync(second, portrait(600, 900, 1));
  writeFileSync(notPicture, "not a picture at all");
  return { dir, wide, photo: full, second, notPicture };
}

/** Chooses `file` in the first hidden file chooser under `within`, as a person picking it does. */
export async function choose(app, within, file) {
  const { result } = await app.send("Runtime.evaluate", { expression: `document.querySelector(${J(`${within} input[type=file]`)})` });
  if (!result?.objectId) throw new Error(`no file chooser in ${within}`);
  await app.send("DOM.setFileInputFiles", { files: [file], objectId: result.objectId });
}

/** The page's own words for whether it scrolls sideways (a layout defect at this width). */
export const SIDEWAYS = `(() => { const d = document.documentElement; return d.scrollWidth > innerWidth + 1 ? ['page ' + d.scrollWidth + '>' + innerWidth] : []; })()`;

/** Each visible control under `within` smaller than 44px on a side (for a finger), and any whose corners are not round. */
export const controlsUnder = (within) => `(() => [...document.querySelectorAll(${J(`${within} :is(button, .u-btn)`)})].filter((b) => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden').map((b) => { const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); const clear = (c) => /rgba\\(.*,\\s*0\\)$|transparent/.test(c); const bb = parseFloat(cs.borderTopWidth) || 0; const seen = cs.backgroundClip === 'padding-box' || clear(cs.borderTopColor) ? r.height - 2 * bb : r.height; return { t: (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height), seen: Math.round(seen), radius: cs.borderTopLeftRadius, outline: bb > 0 && cs.borderTopStyle !== 'none' && !clear(cs.borderTopColor) }; }))()`;

/**
 * Home's In-app card (`InAppEntry`), read off the page: its picture's circle and image, or the bubble's well, each `[w, h]`;
 * the figure's middle against the card's (`off`), whether it is whole inside it (`inside`), the order along the row, and
 * the card's own shadow (`edge`: none, a flat tone step).
 */
export const IN_APP_CARD = `(() => {
  const c = document.querySelector('.col .ia-card[data-in-app]');
  if (!c) return null;
  const a = c.querySelector(':scope>.aav'), i = a?.querySelector(':scope>img') ?? null, m = c.querySelector(':scope>.ia-mark'), f = a ?? m;
  const box = (e) => e.getBoundingClientRect(), size = (e) => (e ? [box(e).width, box(e).height].map((v) => Math.round(v * 10) / 10) : null);
  const cs = a ? getComputedStyle(a) : null, r = box(c), fr = box(f);
  return {
    state: a?.dataset.aav ?? null, size: size(a), img: size(i), fit: i ? getComputedStyle(i).objectFit : null, radius: cs?.borderTopLeftRadius ?? null,
    ring: cs ? [cs.boxShadow, cs.borderTopWidth, cs.outlineStyle].join(' ') : null, hidden: a?.getAttribute('aria-hidden') ?? null, mark: size(m),
    height: Math.round(r.height * 10) / 10, off: Math.round(Math.abs((fr.top + fr.bottom - r.top - r.bottom) / 2) * 10) / 10,
    inside: fr.left >= r.left && fr.right <= r.right && fr.top >= r.top && fr.bottom <= r.bottom,
    order: [f, c.querySelector('.ia-name'), c.querySelector('.np'), c.querySelector('.ia-chev')].filter(Boolean).map((e) => Math.round(box(e).left)),
    unread: c.querySelector('.np')?.firstChild?.textContent ?? null, current: c.getAttribute('aria-current'), edge: getComputedStyle(c).boxShadow,
  };
})()`;
