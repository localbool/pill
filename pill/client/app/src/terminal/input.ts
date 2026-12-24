// What a screen types into a terminal, as Wave 1's wire takes it: bytes in base64, numbered from 1 by the screen's own
// `viewer_id`, each piece at most 64 KiB of base64 (48 KiB of bytes), sent in order.

/** The most bytes one input carries: 48 KiB is exactly 64 KiB once in base64. */
export const INPUT_BYTES_MOST = 48 * 1024;

/** A fresh `viewer_id` for one screen of a terminal, for as long as it types into it. */
export function newViewerId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return `v-${c.randomUUID()}`;
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * One screen's numbering: `next()` is 1 first, then 2, 3… never 0 (`TERMINAL_INPUT_SEQ_ZERO`), never the same twice.
 * A screen that numbers again from 1 takes a new id (`renew`).
 */
export class ViewerInput {
  id: string;
  private seq = 0;
  constructor(id: string = newViewerId()) {
    this.id = id;
  }
  next(): number {
    return ++this.seq;
  }
  /** The last number given (0 before the first). */
  last(): number {
    return this.seq;
  }
  renew(): void {
    this.id = newViewerId();
    this.seq = 0;
  }
}

const enc = new TextEncoder();

/** `onData`'s text as its UTF-8 bytes. */
export function textBytes(data: string): Uint8Array {
  return enc.encode(data);
}

/** `onBinary`'s string (one byte a character, as xterm.js gives mouse reports in X10 mode) as its bytes. */
export function binaryBytes(data: string): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data.charCodeAt(i) & 0xff;
  return out;
}

/** Bytes as base64, in pieces of at most `INPUT_BYTES_MOST` bytes each. */
export function inputPieces(bytes: Uint8Array, most = INPUT_BYTES_MOST): string[] {
  const out: string[] = [];
  for (let at = 0; at < bytes.length; at += most) out.push(toBase64(bytes.subarray(at, Math.min(bytes.length, at + most))));
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + STEP)));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** The size a pane asks for, when it changed and can be drawn at all (a hidden pane is 0 wide): else null. */
export function sizeToSend(was: { cols: number; rows: number } | null, now: { cols: number; rows: number }): { cols: number; rows: number } | null {
  if (!(now.cols > 0 && now.rows > 0)) return null;
  if (was && was.cols === now.cols && was.rows === now.rows) return null;
  return { cols: now.cols, rows: now.rows };
}

/** What a touch key sends: Ctrl folds a letter to its control character, Alt leads with Escape. */
export function withModifiers(key: string, mods: { ctrl: boolean; alt: boolean }): string {
  let out = key;
  if (mods.ctrl && key.length === 1) {
    const c = key.toUpperCase().charCodeAt(0);
    if (c >= 64 && c <= 95) out = String.fromCharCode(c - 64);
    else if (key === " ") out = "\x00";
    else if (key === "?") out = "\x7f";
    else if (key === "/") out = "\x1f";
  }
  if (mods.alt) out = `\x1b${out}`;
  return out;
}

const ARROW = { Up: "A", Down: "B", Right: "C", Left: "D" } as const;
/**
 * An arrow as a hardware keyboard sends it: `CSI A`, `SS3 A` in application cursor mode (`DECCKM`, as `less` and `vim`
 * set it), and with Ctrl or Alt held `CSI 1 ; <modifiers> A` in either.
 */
export function arrowKey(name: keyof typeof ARROW, app: boolean, mods: { ctrl: boolean; alt: boolean }): string {
  const held = 1 + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
  return held > 1 ? `\x1b[1;${held}${ARROW[name]}` : `\x1b${app ? "O" : "["}${ARROW[name]}`;
}
